//! The built-in terminal for local projects: a login shell on a pseudo-terminal (ConPTY on
//! Windows) per `pty_spawn`, its output streamed to the webview as `ptyData` and its end reported
//! once as `ptyExit`, always after the last `ptyData`. The semantics are those of the Rust remote
//! worker's commands/pty.rs, built on portable-pty instead of raw forkpty.
//!
//! Each session has three threads, so no command ever waits on the shell:
//! - the reader forwards output until the terminal closes or the session has ended;
//! - the writer owns the master's input end and drains a queue, so a shell that stops reading
//!   stalls only its own queue (never the main thread) and keystrokes stay in order;
//! - the waiter polls for the shell's exit, gives the reader a moment to forward what is left,
//!   retires the session and reports `ptyExit`.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use base64::Engine;
use portable_pty::{native_pty_system, Child, CommandBuilder, ExitStatus, MasterPty, PtySize};
use tauri::ipc::Channel;

const DEFAULT_COLS: u16 = 80;
const DEFAULT_ROWS: u16 = 24;
#[cfg(not(windows))]
const TERM_NAME: &str = "xterm-256color";
/// The locale a shell gets when the app has none: an app started from Finder or the Dock
/// inherits no LANG, and without one shells and git escape every non-ASCII character.
#[cfg(not(windows))]
const FALLBACK_LANG: &str = "en_US.UTF-8";
const CHUNK: usize = 4096;
/// How often the waiter checks whether the shell has exited.
const EXIT_CHECK: Duration = Duration::from_millis(100);
/// How long after the shell's exit the reader may still forward output before `ptyExit` goes out.
/// A background job holding the terminal open must not keep a dead shell's session alive, and on
/// Windows the output pipe only closes once the session is retired.
const DRAIN: Duration = Duration::from_millis(500);
/// Grace period between the hangup and SIGKILL for a shell that ignores SIGHUP.
#[cfg(unix)]
const KILL_GRACE: Duration = Duration::from_secs(2);

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(tag = "event", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PtyEvent {
    PtyData { pty_id: String, data: String },
    PtyExit { pty_id: String, code: Option<i32> },
}

pub struct PtyHandle {
    master: Box<dyn MasterPty + Send>,
    /// Input for the session's writer thread.
    writer: mpsc::Sender<Vec<u8>>,
    /// Only ever polled (try_wait), never waited on, and only under the map lock: so a signal
    /// sent under that lock after a try_wait that found it running cannot reach a recycled pid.
    child: Box<dyn Child + Send + Sync>,
    /// Set by kill: write and resize treat the session as gone while it winds down.
    closing: bool,
}

/// pty_id -> live session. Shared with each session's waiter, which retires it.
pub type PtyState = Arc<Mutex<HashMap<String, PtyHandle>>>;

type Sink = Box<dyn Fn(PtyEvent) + Send>;

/// A session's way out to the webview, shared by its reader and waiter. `exited` is set under
/// the same lock that sends `ptyExit`, so no `ptyData` can ever follow it.
struct Outlet {
    sink: Sink,
    exited: bool,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn dimension(n: u16, default: u16) -> u16 {
    if (1..=1000).contains(&n) {
        n
    } else {
        default
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }
}

/// The user's login shell: $SHELL (falling back to /bin/sh) with `-l`.
#[cfg(not(windows))]
fn shell_command() -> CommandBuilder {
    let shell = std::env::var_os("SHELL").filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/sh".into());
    let mut command = CommandBuilder::new(shell);
    command.arg("-l");
    command.env("TERM", TERM_NAME);
    command.env("COLORTERM", "truecolor");
    if let Some(lang) = missing_lang(std::env::var_os("LANG").as_deref()) {
        command.env("LANG", lang);
    }
    command
}

/// The LANG to give the shell when the app's own is unset or empty.
#[cfg(not(windows))]
fn missing_lang(current: Option<&std::ffi::OsStr>) -> Option<&'static str> {
    match current {
        Some(lang) if !lang.is_empty() => None,
        _ => Some(FALLBACK_LANG),
    }
}

/// Windows PowerShell, which every supported Windows ships; %COMSPEC% (cmd.exe) without it.
#[cfg(windows)]
fn shell_command() -> CommandBuilder {
    let powershell = std::env::var_os("SystemRoot")
        .map(|root| Path::new(&root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"))
        .filter(|path| path.is_file());
    match powershell {
        Some(path) => CommandBuilder::new(path),
        None => CommandBuilder::new(std::env::var_os("COMSPEC").unwrap_or_else(|| "cmd.exe".into())),
    }
}

/// Whether a variable is kept out of the shell's environment. The desktop app sets none of these
/// itself, but a GitYak server or worker started from a terminal would pass them on. Same rule as
/// `isPtyStrippedEnv` in packages/protocol/src/index.ts and `is_stripped_env` in the Rust worker's
/// commands/pty.rs; change all three together.
fn is_stripped_env(name: &str) -> bool {
    name == "PORT" || name == "ONESHOT" || name.starts_with("GITYAK_")
}

/// Removes every variable `is_stripped_env` names from the environment `command` would pass on.
fn strip_env(command: &mut CommandBuilder) {
    let stripped: Vec<std::ffi::OsString> = std::env::vars_os()
        .map(|(name, _)| name)
        .chain(command.iter_full_env_as_str().map(|(name, _)| std::ffi::OsString::from(name)))
        .filter(|name| name.to_str().is_some_and(is_stripped_env))
        .collect();
    for name in stripped {
        command.env_remove(name);
    }
}

/// The `ptyExit` code: the exit status, or None when a signal ended the shell.
fn exit_code(status: &ExitStatus) -> Option<i32> {
    match status.signal() {
        Some(_) => None,
        None => Some(status.exit_code() as i32),
    }
}

/// Starts the user's login shell in `repo_path`. Answers the new session's pty_id.
pub fn spawn(
    state: &PtyState,
    repo_path: &str,
    cols: u16,
    rows: u16,
    sink: impl Fn(PtyEvent) + Send + 'static,
) -> Result<String, String> {
    if repo_path.is_empty() {
        return Err("repo_path must be a non-empty string".into());
    }
    let cwd = Path::new(repo_path);
    if !cwd.is_dir() {
        return Err(format!("Repository path does not exist: {}", cwd.display()));
    }
    let mut command = shell_command();
    strip_env(&mut command);
    command.cwd(cwd);
    spawn_with(state, command, cols, rows, sink)
}

/// Runs `command` on a new pseudo-terminal of `cols` x `rows` (out-of-range sizes take the
/// defaults) and streams its session to `sink`. Answers the new session's pty_id.
pub fn spawn_with(
    state: &PtyState,
    command: CommandBuilder,
    cols: u16,
    rows: u16,
    sink: impl Fn(PtyEvent) + Send + 'static,
) -> Result<String, String> {
    let pair = native_pty_system()
        .openpty(size(dimension(cols, DEFAULT_COLS), dimension(rows, DEFAULT_ROWS)))
        .map_err(|e| format!("Failed to open terminal: {e}"))?;
    let reader = pair.master.try_clone_reader().map_err(|e| format!("Failed to open terminal: {e}"))?;
    let writer = pair.master.take_writer().map_err(|e| format!("Failed to open terminal: {e}"))?;
    let child = pair.slave.spawn_command(command).map_err(|e| format!("Failed to start terminal: {e}"))?;
    // The shell holds the terminal now; our copy of it would keep the reader from ever seeing
    // the end of its output.
    drop(pair.slave);

    let id = format!("pty-{}", NEXT_ID.fetch_add(1, Ordering::Relaxed));
    let (input, queue) = mpsc::channel::<Vec<u8>>();
    let outlet = Arc::new(Mutex::new(Outlet { sink: Box::new(sink), exited: false }));
    let (drained, reader_done) = mpsc::channel::<()>();

    // Registered before the waiter starts, so the waiter's removal always comes after this.
    lock(state).insert(
        id.clone(),
        PtyHandle { master: pair.master, writer: input, child, closing: false },
    );

    let started = std::thread::Builder::new()
        .name(format!("{id}-writer"))
        .spawn(move || pump_input(writer, queue))
        .and_then(|_| {
            let (id, outlet) = (id.clone(), outlet.clone());
            std::thread::Builder::new()
                .name(format!("{id}-reader"))
                .spawn(move || pump_output(&id, reader, &outlet, drained))
        })
        .and_then(|_| {
            let (id, ptys) = (id.clone(), state.clone());
            std::thread::Builder::new()
                .name(format!("{id}-waiter"))
                .spawn(move || await_exit(&id, &ptys, &outlet, reader_done))
        });

    if let Err(e) = started {
        // Nobody will reap this shell: end it here. Retiring the session also ends the writer
        // and lets the reader see the terminal close.
        // Bound first: in an `if let` scrutinee the guard would live through the kill and wait.
        let handle = lock(state).remove(&id);
        if let Some(mut handle) = handle {
            let _ = handle.child.kill();
            let _ = handle.child.wait();
        }
        return Err(format!("Failed to start terminal: {e}"));
    }

    Ok(id)
}

fn pump_input(mut writer: Box<dyn Write + Send>, queue: mpsc::Receiver<Vec<u8>>) {
    // Ends when the session is retired (the sender goes with it) or the terminal is gone.
    for bytes in queue {
        if writer.write_all(&bytes).and_then(|_| writer.flush()).is_err() {
            break;
        }
    }
}

fn pump_output(id: &str, mut reader: Box<dyn Read + Send>, outlet: &Mutex<Outlet>, drained: mpsc::Sender<()>) {
    let mut buf = [0u8; CHUNK];
    loop {
        match reader.read(&mut buf) {
            // EOF (portable-pty maps the closed slave's EIO to it): every copy of the terminal
            // is closed.
            Ok(0) => break,
            Ok(n) => {
                let out = lock(outlet);
                if out.exited {
                    break;
                }
                (out.sink)(PtyEvent::PtyData {
                    pty_id: id.to_string(),
                    data: base64::engine::general_purpose::STANDARD.encode(&buf[..n]),
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => break,
        }
    }
    let _ = drained.send(());
}

/// Polls for the shell's exit under the map lock. Some(code) once it has exited (or its session
/// is already gone), None while it runs.
fn exited(ptys: &PtyState, id: &str) -> Option<Option<i32>> {
    let mut sessions = lock(ptys);
    let handle = match sessions.get_mut(id) {
        Some(handle) => handle,
        None => return Some(None),
    };
    match handle.child.try_wait() {
        Ok(Some(status)) => Some(exit_code(&status)),
        Ok(None) => None,
        Err(_) => Some(None),
    }
}

fn await_exit(id: &str, ptys: &PtyState, outlet: &Mutex<Outlet>, reader_done: mpsc::Receiver<()>) {
    let code = loop {
        if let Some(code) = exited(ptys, id) {
            break code;
        }
        std::thread::sleep(EXIT_CHECK);
    };

    // What the shell wrote just before it exited is usually still on its way.
    let _ = reader_done.recv_timeout(DRAIN);

    // Retired before ptyExit goes out, as in the worker. Dropping the handle closes our master
    // (on Windows, the pseudo-console, which ends the reader) and ends the writer.
    let handle = lock(ptys).remove(id);
    {
        let mut out = lock(outlet);
        out.exited = true;
        (out.sink)(PtyEvent::PtyExit { pty_id: id.to_string(), code });
    }
    drop(handle);
}

/// The session a write or resize addresses, unless it is unknown or already being killed.
fn live<'a>(sessions: &'a HashMap<String, PtyHandle>, id: &str) -> Option<&'a PtyHandle> {
    sessions.get(id).filter(|handle| !handle.closing)
}

/// Queues base64 `data` as input. An unknown or closing session is not an error: its ptyExit is
/// on the way.
pub fn write(state: &PtyState, pty_id: &str, data: &str) -> Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| format!("data must be a base64 string: {e}"))?;
    if let Some(handle) = live(&lock(state), pty_id) {
        let _ = handle.writer.send(bytes);
    }
    Ok(())
}

/// Resizes the terminal. An out-of-range size is ignored rather than replaced by the defaults,
/// which would visibly reflow a terminal the client meant to keep.
pub fn resize(state: &PtyState, pty_id: &str, cols: u16, rows: u16) {
    if !(1..=1000).contains(&cols) || !(1..=1000).contains(&rows) {
        return;
    }
    if let Some(handle) = live(&lock(state), pty_id) {
        let _ = handle.master.resize(size(cols, rows));
    }
}

/// Sends `signal` to the shell's process group (portable-pty makes the shell a session leader),
/// or to the shell alone if there is no such group yet. The caller holds the map lock and has
/// just seen the shell running, so the pid cannot have been recycled.
#[cfg(unix)]
fn signal_group(pid: u32, signal: libc::c_int) {
    let pid = pid as libc::pid_t;
    if unsafe { libc::kill(-pid, signal) } != 0 {
        unsafe { libc::kill(pid, signal) };
    }
}

/// Hangs a session up: SIGHUP now (an interactive shell passes it on to its jobs), SIGKILL after
/// KILL_GRACE if the shell is still running. On Windows the shell is terminated outright. Only
/// signals: the waiter reaps and retires.
fn hang_up(ptys: &PtyState, id: &str, handle: &mut PtyHandle) {
    if handle.closing {
        return;
    }
    handle.closing = true;

    #[cfg(unix)]
    {
        if let (Ok(None), Some(pid)) = (handle.child.try_wait(), handle.child.process_id()) {
            signal_group(pid, libc::SIGHUP);
            let (ptys, id) = (ptys.clone(), id.to_string());
            let _ = std::thread::Builder::new().name(format!("{id}-kill")).spawn(move || {
                std::thread::sleep(KILL_GRACE);
                if let Some(handle) = lock(&ptys).get_mut(&id) {
                    if let (Ok(None), Some(pid)) = (handle.child.try_wait(), handle.child.process_id()) {
                        signal_group(pid, libc::SIGKILL);
                    }
                }
            });
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (ptys, id);
        let _ = handle.child.kill();
    }
}

/// Hangs up one session. An unknown id is not an error: it has already ended.
pub fn kill(state: &PtyState, pty_id: &str) {
    if let Some(handle) = lock(state).get_mut(pty_id) {
        hang_up(state, pty_id, handle);
    }
}

/// Hangs up every session, as the app exits. Safe to repeat.
pub fn kill_all(state: &PtyState) {
    let mut sessions = lock(state);
    for (id, handle) in sessions.iter_mut() {
        hang_up(state, id, handle);
    }
}

/// Async, so forking the shell happens off the main thread.
#[tauri::command(async)]
pub fn pty_spawn(
    state: tauri::State<'_, PtyState>,
    repo_path: String,
    cols: u16,
    rows: u16,
    on_event: Channel<PtyEvent>,
) -> Result<String, String> {
    spawn(&state, &repo_path, cols, rows, move |event| {
        let _ = on_event.send(event);
    })
}

// Write, resize and kill only queue, ioctl or signal, so they stay on the main thread, which
// also keeps keystrokes in the order they were typed.
#[tauri::command]
pub fn pty_write(state: tauri::State<'_, PtyState>, pty_id: String, data: String) -> Result<(), String> {
    write(&state, &pty_id, &data)
}

#[tauri::command]
pub fn pty_resize(state: tauri::State<'_, PtyState>, pty_id: String, cols: u16, rows: u16) -> Result<(), String> {
    resize(&state, &pty_id, cols, rows);
    Ok(())
}

#[tauri::command]
pub fn pty_kill(state: tauri::State<'_, PtyState>, pty_id: String) -> Result<(), String> {
    kill(&state, &pty_id);
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    use base64::Engine;

    use super::*;

    fn collect(rx: &mpsc::Receiver<PtyEvent>, within: Duration) -> (Vec<PtyEvent>, bool) {
        let deadline = Instant::now() + within;
        let mut events = Vec::new();
        while let Ok(event) = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            let exited = matches!(event, PtyEvent::PtyExit { .. });
            events.push(event);
            if exited {
                return (events, true);
            }
        }
        (events, false)
    }

    fn output_of(events: &[PtyEvent]) -> String {
        let bytes: Vec<u8> = events
            .iter()
            .filter_map(|e| match e {
                PtyEvent::PtyData { data, .. } => Some(base64::engine::general_purpose::STANDARD.decode(data).unwrap()),
                _ => None,
            })
            .flatten()
            .collect();
        String::from_utf8_lossy(&bytes).into_owned()
    }

    fn sh(script: &str) -> CommandBuilder {
        let mut command = CommandBuilder::new("/bin/sh");
        command.arg("-c");
        command.arg(script);
        command.cwd(std::env::temp_dir());
        command
    }

    fn spawn_sh(state: &PtyState, script: &str) -> (String, mpsc::Receiver<PtyEvent>) {
        let (tx, rx) = mpsc::channel();
        let id = spawn_with(state, sh(script), 80, 24, move |event| {
            let _ = tx.send(event);
        })
        .expect("terminal starts");
        (id, rx)
    }

    #[test]
    fn output_arrives_before_the_exit_code() {
        let state = PtyState::default();
        let (id, rx) = spawn_sh(&state, "echo hi");

        let (events, exited) = collect(&rx, Duration::from_secs(5));
        assert!(exited, "{events:?}");
        assert!(output_of(&events).contains("hi"), "{events:?}");
        assert_eq!(events.last(), Some(&PtyEvent::PtyExit { pty_id: id.clone(), code: Some(0) }));
        assert!(events.iter().all(|e| match e {
            PtyEvent::PtyData { pty_id, .. } | PtyEvent::PtyExit { pty_id, .. } => *pty_id == id,
        }));
        // Nothing follows ptyExit, and the session is retired.
        std::thread::sleep(Duration::from_millis(200));
        assert!(rx.try_recv().is_err());
        assert!(state.lock().unwrap().is_empty());
    }

    fn send_input(state: &PtyState, id: &str, input: &str) {
        write(state, id, &base64::engine::general_purpose::STANDARD.encode(input)).expect("input is queued");
    }

    #[test]
    fn input_reaches_the_shell_and_its_exit_code_is_reported() {
        let state = PtyState::default();
        let (id, rx) = spawn_sh(&state, "read line; echo \"got:$line\"; exit 3");

        send_input(&state, &id, "gityak\n");
        let (events, exited) = collect(&rx, Duration::from_secs(5));
        assert!(exited, "{events:?}");
        assert!(output_of(&events).contains("got:gityak"), "{events:?}");
        assert_eq!(events.last(), Some(&PtyEvent::PtyExit { pty_id: id, code: Some(3) }));
    }

    #[test]
    fn kill_hangs_the_shell_up() {
        let state = PtyState::default();
        let (id, rx) = spawn_sh(&state, "sleep 30");

        kill(&state, &id);
        // Safe to repeat while the session winds down.
        kill(&state, &id);
        let (events, exited) = collect(&rx, Duration::from_secs(1));
        assert!(exited, "{events:?}");
        assert_eq!(events.last(), Some(&PtyEvent::PtyExit { pty_id: id, code: None }));
        assert!(state.lock().unwrap().is_empty());
    }

    #[test]
    fn a_shell_ignoring_the_hangup_is_killed_after_the_grace_period() {
        let state = PtyState::default();
        let (_id, rx) = spawn_sh(&state, "trap '' HUP; echo armed; while :; do sleep 1; done");
        let (events, _) = collect_output(&rx, "armed", Duration::from_secs(5));
        assert!(output_of(&events).contains("armed"), "{events:?}");

        kill_all(&state);
        let (events, exited) = collect(&rx, Duration::from_secs(4));
        assert!(exited, "{events:?}");
        assert!(state.lock().unwrap().is_empty());
    }

    #[test]
    fn unknown_sessions_answer_success() {
        let state = PtyState::default();
        assert_eq!(write(&state, "nope", "Zm9v"), Ok(()));
        resize(&state, "nope", 100, 30);
        kill(&state, "nope");
        kill_all(&state);
    }

    #[test]
    fn write_refuses_input_that_is_not_base64() {
        let state = PtyState::default();
        assert!(write(&state, "nope", "not base64!").is_err());
    }

    #[test]
    fn resize_reaches_the_terminal_and_ignores_out_of_range_sizes() {
        let state = PtyState::default();
        let (id, _rx) = spawn_sh(&state, "sleep 30");
        let size_of = |state: &PtyState| {
            let size = state.lock().unwrap().get(&id).unwrap().master.get_size().unwrap();
            (size.cols, size.rows)
        };
        assert_eq!(size_of(&state), (80, 24));

        resize(&state, &id, 132, 43);
        assert_eq!(size_of(&state), (132, 43));
        resize(&state, &id, 0, 5000);
        assert_eq!(size_of(&state), (132, 43));

        kill(&state, &id);
    }

    #[test]
    fn the_login_shell_starts_in_the_repository() {
        let state = PtyState::default();
        let dir = std::env::temp_dir().join(format!("gityak-pty-cwd-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (tx, rx) = mpsc::channel();
        let id = spawn(&state, dir.to_str().unwrap(), 80, 24, move |event| {
            let _ = tx.send(event);
        })
        .expect("shell starts");

        send_input(&state, &id, "pwd; exit\n");
        let (events, exited) = collect(&rx, Duration::from_secs(10));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(exited, "{events:?}");
        let name = dir.file_name().unwrap().to_str().unwrap();
        assert!(output_of(&events).contains(name), "{events:?}");
        assert!(spawn(&state, "/nonexistent/gityak", 80, 24, |_| {}).is_err());
        assert!(spawn(&state, "", 80, 24, |_| {}).is_err());
    }

    #[test]
    fn events_serialize_as_the_protocol_frames() {
        let data = PtyEvent::PtyData { pty_id: "p".into(), data: "aGk=".into() };
        assert_eq!(
            serde_json::to_value(data).unwrap(),
            serde_json::json!({"event": "ptyData", "ptyId": "p", "data": "aGk="})
        );
        let exit = PtyEvent::PtyExit { pty_id: "p".into(), code: None };
        assert_eq!(
            serde_json::to_value(exit).unwrap(),
            serde_json::json!({"event": "ptyExit", "ptyId": "p", "code": null})
        );
    }

    /// Collects events until the output contains `needle` or the deadline passes.
    fn collect_output(rx: &mpsc::Receiver<PtyEvent>, needle: &str, within: Duration) -> (Vec<PtyEvent>, bool) {
        let deadline = Instant::now() + within;
        let mut events = Vec::new();
        while let Ok(event) = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            events.push(event);
            if output_of(&events).contains(needle) {
                return (events, true);
            }
        }
        (events, false)
    }

    #[test]
    fn the_shell_env_drops_the_server_settings() {
        let mut command = CommandBuilder::new("/bin/sh");
        for (name, value) in [("PORT", "0"), ("ONESHOT", "1"), ("GITYAK_TOKEN", "secret"), ("SSH_AUTH_SOCK", "/agent"), ("PATH", "/bin")] {
            command.env(name, value);
        }
        strip_env(&mut command);
        for name in ["PORT", "ONESHOT", "GITYAK_TOKEN"] {
            assert_eq!(command.get_env(name), None, "{name} must be stripped");
        }
        assert_eq!(command.get_env("SSH_AUTH_SOCK"), Some(std::ffi::OsStr::new("/agent")));
        assert_eq!(command.get_env("PATH"), Some(std::ffi::OsStr::new("/bin")));
    }

    #[test]
    fn a_missing_lang_defaults_to_utf8() {
        assert_eq!(missing_lang(None), Some("en_US.UTF-8"));
        assert_eq!(missing_lang(Some(std::ffi::OsStr::new(""))), Some("en_US.UTF-8"));
        assert_eq!(missing_lang(Some(std::ffi::OsStr::new("cs_CZ.UTF-8"))), None);
    }
}
