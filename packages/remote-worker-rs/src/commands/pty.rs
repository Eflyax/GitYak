//! Terminal sessions: a login shell on a pseudo-terminal per `ptySpawn`, its output streamed back
//! as `ptyData` events and its end reported once as `ptyExit`.
//!
//! Each session has one reader thread that owns the master fd for its whole life: it reads, it is
//! the only one that reaps the shell, and it alone closes the master. Nobody else closes the fd,
//! because closing it under a thread blocked on it neither hangs the terminal up (the in-flight
//! call keeps the file open) nor is safe (the number can be reused by the next open).

use std::collections::HashMap;
use std::ffi::{CString, OsString};
use std::os::raw::c_char;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::io::RawFd;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::Value;
use tokio::sync::mpsc::UnboundedSender;

use crate::protocol::{self, WsRequest};
use crate::server::AppState;

const DEFAULT_COLS: u16 = 80;
const DEFAULT_ROWS: u16 = 24;
const TERM_NAME: &str = "xterm-256color";
const CHUNK: usize = 4096;
/// How often the reader checks whether the shell has exited, with or without output. A background
/// job that keeps the terminal open (and maybe writing) would otherwise keep a dead shell unreaped.
const EXIT_CHECK: Duration = Duration::from_millis(200);
const POLL_MS: libc::c_int = EXIT_CHECK.as_millis() as libc::c_int;
/// Output still buffered once the shell has exited is forwarded, but only this many chunks of it:
/// a background job writing nonstop must not keep the session alive.
const DRAIN_CHUNKS: usize = 64;
const REAP_RETRY: Duration = Duration::from_millis(20);
/// Grace period between the hangup and SIGKILL for a shell that ignores SIGHUP.
const KILL_GRACE: Duration = Duration::from_secs(2);
/// The longest a write waits for a shell that has stopped reading its input before giving up.
/// It runs on the socket's read loop, so it must stay bounded.
const WRITE_STALL_MS: libc::c_int = 2000;

/// Serialises forkpty with the CLOEXEC fcntl that follows it, so a second terminal forked
/// concurrently from another socket cannot inherit this master into its shell.
static FORK_LOCK: Mutex<()> = Mutex::new(());

pub struct PtyHandle {
	master: RawFd,
	child: libc::pid_t,
	/// Set by kill: the shell is being hung up, so write and resize treat the session as gone
	/// (as the Bun server does) while the reader drains and reaps it.
	closing: bool,
	/// True once the reader has reaped the shell. The SIGKILL fallback signals only while it holds
	/// this lock and sees false, so it can never hit a pid the kernel has already recycled.
	reaped: Arc<Mutex<bool>>,
}

/// pty_id -> session. Fresh per socket, like the watcher: a socket's terminals never outlive it.
pub type PtyMap = Arc<Mutex<HashMap<String, PtyHandle>>>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
	mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn dimension(req: &WsRequest, key: &str) -> Option<u16> {
	match req.payload.get(key).and_then(Value::as_u64) {
		Some(n @ 1..=1000) => Some(n as u16),
		_ => None,
	}
}

fn winsize(cols: u16, rows: u16) -> libc::winsize {
	libc::winsize { ws_row: rows, ws_col: cols, ws_xpixel: 0, ws_ypixel: 0 }
}

fn pty_id(req: &WsRequest) -> Option<&str> {
	req.payload.get("pty_id").and_then(Value::as_str)
}

/// The session a write or resize addresses, unless it is unknown or already being killed.
fn live<'a>(ptys: &'a HashMap<String, PtyHandle>, req: &WsRequest) -> Option<&'a PtyHandle> {
	ptys.get(pty_id(req)?).filter(|handle| !handle.closing)
}

fn errno() -> i32 {
	std::io::Error::last_os_error().raw_os_error().unwrap_or(0)
}

fn cstring(bytes: &[u8]) -> Result<CString, String> {
	CString::new(bytes).map_err(|_| "Path or environment contains a NUL byte".to_string())
}

/// Whether a variable of the worker's own environment is kept out of the shell: it runs as
/// `ONESHOT=1 PORT=0`, which would otherwise make every dev server in the terminal bind a random
/// port. Same rule as `isPtyStrippedEnv` in packages/protocol/src/index.ts; change them together.
fn is_stripped_env(name: &[u8]) -> bool {
	name == b"PORT" || name == b"ONESHOT" || name.starts_with(b"GITYAK_")
}

/// The shell's environment as `KEY=value` entries: the worker's own minus its settings, with the
/// terminal type set.
fn shell_env(vars: impl Iterator<Item = (OsString, OsString)>) -> Result<Vec<CString>, String> {
	let mut env: Vec<CString> = vars
		.filter(|(key, _)| key != "TERM" && key != "COLORTERM" && !is_stripped_env(key.as_bytes()))
		.filter_map(|(key, value)| {
			let mut entry = key.as_bytes().to_vec();
			entry.push(b'=');
			entry.extend_from_slice(value.as_bytes());
			CString::new(entry).ok()
		})
		.collect();
	env.push(cstring(format!("TERM={TERM_NAME}").as_bytes())?);
	env.push(cstring(b"COLORTERM=truecolor")?);
	Ok(env)
}

/// Forks a login shell onto a new pseudo-terminal in `cwd`. Everything the child needs is built
/// before the fork: between fork and exec the child of a multi-threaded process may only make
/// async-signal-safe calls, so no allocation happens there.
fn fork_shell(cwd: &Path, mut size: libc::winsize) -> Result<(RawFd, libc::pid_t), String> {
	let shell = std::env::var_os("SHELL").filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/sh".into());
	let shell = cstring(shell.as_bytes())?;
	let login = cstring(b"-l")?;
	let argv: [*const c_char; 3] = [shell.as_ptr(), login.as_ptr(), std::ptr::null()];

	let env = shell_env(std::env::vars_os())?;
	let envp: Vec<*const c_char> = env.iter().map(|e| e.as_ptr()).chain([std::ptr::null()]).collect();

	let cwd = cstring(cwd.as_os_str().as_bytes())?;

	// The worker blocks no signals itself, but the forking thread's mask is inherited across exec;
	// and Rust ignores SIGPIPE, which exec would pass on to every pipeline the user runs.
	let mut unblocked: libc::sigset_t = unsafe { std::mem::zeroed() };
	unsafe { libc::sigemptyset(&mut unblocked) };

	let _fork = lock(&FORK_LOCK);
	let mut master: RawFd = -1;
	let pid = unsafe { libc::forkpty(&mut master, std::ptr::null_mut(), std::ptr::null_mut(), &mut size) };

	if pid == 0 {
		unsafe {
			libc::sigprocmask(libc::SIG_SETMASK, &unblocked, std::ptr::null_mut());
			libc::signal(libc::SIGPIPE, libc::SIG_DFL);
			if libc::chdir(cwd.as_ptr()) == 0 {
				libc::execve(shell.as_ptr(), argv.as_ptr(), envp.as_ptr());
			}
			libc::_exit(127);
		}
	}

	if pid < 0 {
		return Err(format!("Failed to start terminal: {}", std::io::Error::last_os_error()));
	}

	// CLOEXEC keeps the master out of every git the worker spawns, where it would hold the
	// terminal open; when the worker itself exits the kernel closes it and hangs the shell up.
	// Non-blocking so a write to a shell that stopped reading cannot wedge the socket. Without
	// either the session would misbehave in ways that are hard to see, so it is refused instead.
	let configured = unsafe {
		let flags = libc::fcntl(master, libc::F_GETFL);
		libc::fcntl(master, libc::F_SETFD, libc::FD_CLOEXEC) == 0
			&& flags >= 0
			&& libc::fcntl(master, libc::F_SETFL, flags | libc::O_NONBLOCK) == 0
	};
	if !configured {
		let e = std::io::Error::last_os_error();
		abandon(master, pid, &Mutex::new(false));
		return Err(format!("Failed to set up terminal: {e}"));
	}

	Ok((master, pid))
}

/// Ends a shell that no reader will ever own, because setup failed after the fork: SIGKILL (with
/// the same not-yet-a-group fallback and reaped guard as every other signal), reap, close.
fn abandon(master: RawFd, child: libc::pid_t, reaped: &Mutex<bool>) {
	signal_group(child, reaped, libc::SIGKILL);
	reap(child, reaped, true);
	unsafe { libc::close(master) };
}

pub fn spawn(req: &WsRequest, state: &AppState, tx: &UnboundedSender<String>) -> String {
	let request_id = &req.request_id;

	let repo_path = match req.payload.get("repo_path").and_then(Value::as_str) {
		Some(p) if !p.is_empty() => Path::new(p),
		_ => return protocol::error(request_id, "repo_path must be a non-empty string"),
	};

	if !repo_path.is_dir() {
		return protocol::error(
			request_id,
			&format!("Repository path does not exist: {}", repo_path.display()),
		);
	}

	let size = winsize(
		dimension(req, "cols").unwrap_or(DEFAULT_COLS),
		dimension(req, "rows").unwrap_or(DEFAULT_ROWS),
	);
	let (master, child) = match fork_shell(repo_path, size) {
		Ok(session) => session,
		Err(e) => return protocol::error(request_id, &e),
	};

	let id = crate::random_hex(16);
	let reaped = Arc::new(Mutex::new(false));

	// Registered before the reader starts, so the reader's removal always comes after this.
	lock(&state.ptys).insert(
		id.clone(),
		PtyHandle { master, child, closing: false, reaped: reaped.clone() },
	);

	let reader = {
		let (id, ptys, tx, reaped) = (id.clone(), state.ptys.clone(), tx.clone(), reaped.clone());
		std::thread::Builder::new().spawn(move || pump(&id, master, child, &reaped, &ptys, &tx))
	};

	if let Err(e) = reader {
		lock(&state.ptys).remove(&id);
		// The session's own reaped flag, so a SIGKILL fallback already started by a concurrent
		// stop_all sees the reap and stands down.
		abandon(master, child, &reaped);
		return protocol::error(request_id, &format!("Failed to start terminal: {e}"));
	}

	protocol::success(request_id, serde_json::json!({ "pty_id": id }))
}

/// Waits up to `timeout_ms` for `events` on `fd`. Hangups and errors count as ready, so the
/// following read or write sees them; a timeout or an interrupted wait is `false`.
fn ready(fd: RawFd, events: libc::c_short, timeout_ms: libc::c_int) -> bool {
	let mut pfd = libc::pollfd { fd, events, revents: 0 };
	unsafe { libc::poll(&mut pfd, 1, timeout_ms) > 0 && pfd.revents != 0 }
}

enum Chunk {
	Data(usize),
	Again,
	Closed,
}

fn read_chunk(fd: RawFd, buf: &mut [u8]) -> Chunk {
	let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), buf.len()) };
	if n > 0 {
		return Chunk::Data(n as usize);
	}
	// 0 or EIO: every slave fd is closed.
	match errno() {
		libc::EAGAIN | libc::EINTR if n < 0 => Chunk::Again,
		_ => Chunk::Closed,
	}
}

fn send_data(tx: &UnboundedSender<String>, id: &str, bytes: &[u8]) {
	let frame = serde_json::json!({
		"type": "event",
		"event": "ptyData",
		"ptyId": id,
		"data": crate::base64::encode(bytes)
	});
	// A closed socket is not a reason to stop: the shell still has to be reaped.
	let _ = tx.send(frame.to_string());
}

/// Reaps the shell if it has exited, returning its ptyExit code (the exit status, or null when a
/// signal ended it). With `wait`, retries until it has. The lock is held only around the
/// non-blocking waitpid, never across the retry sleep, so the SIGKILL fallback is never stuck
/// behind a reader waiting on a shell that only that SIGKILL will end.
fn reap(child: libc::pid_t, reaped: &Mutex<bool>, wait: bool) -> Option<Value> {
	loop {
		{
			let mut done = lock(reaped);
			let mut status: libc::c_int = 0;
			let r = unsafe { libc::waitpid(child, &mut status, libc::WNOHANG) };
			if r == child {
				*done = true;
				return Some(if libc::WIFEXITED(status) { libc::WEXITSTATUS(status).into() } else { Value::Null });
			}
			if r < 0 && errno() != libc::EINTR {
				// ECHILD: there is nothing left to reap, and so nothing left to signal either.
				*done = true;
				return Some(Value::Null);
			}
		}
		if !wait {
			return None;
		}
		std::thread::sleep(REAP_RETRY);
	}
}

/// The session's reader thread: forwards output until the terminal closes or the shell has exited
/// and been reaped, then retires the session and reports ptyExit - always after the last
/// ptyData, as both are sent from this one thread.
fn pump(id: &str, master: RawFd, child: libc::pid_t, reaped: &Mutex<bool>, ptys: &PtyMap, tx: &UnboundedSender<String>) {
	let mut buf = [0u8; CHUNK];
	let mut checked = Instant::now();

	let code = loop {
		if ready(master, libc::POLLIN, POLL_MS) {
			match read_chunk(master, &mut buf) {
				Chunk::Data(n) => send_data(tx, id, &buf[..n]),
				Chunk::Again => {}
				Chunk::Closed => break reap(child, reaped, true),
			}
			// Steady output must not postpone the exit check, or a background job writing more
			// often than the poll timeout would keep a dead shell unreaped forever.
			if checked.elapsed() < EXIT_CHECK {
				continue;
			}
		}
		checked = Instant::now();
		if let Some(code) = reap(child, reaped, false) {
			for _ in 0..DRAIN_CHUNKS {
				if !ready(master, libc::POLLIN, 0) {
					break;
				}
				match read_chunk(master, &mut buf) {
					Chunk::Data(n) => send_data(tx, id, &buf[..n]),
					Chunk::Again => {}
					Chunk::Closed => break,
				}
			}
			break Some(code);
		}
	};

	// Removed and closed under the map lock, so a write or resize holding that lock can never
	// reach a closed (or by then reused) fd number. Closing also hangs up any background job
	// still holding the terminal.
	{
		let mut sessions = lock(ptys);
		sessions.remove(id);
		unsafe { libc::close(master) };
	}

	let frame = serde_json::json!({
		"type": "event",
		"event": "ptyExit",
		"ptyId": id,
		"code": code.unwrap_or(Value::Null)
	});
	let _ = tx.send(frame.to_string());
}

/// Writes all of `bytes`, waiting out a full input queue for at most WRITE_STALL_MS.
fn write_all(fd: RawFd, mut bytes: &[u8]) -> Result<(), String> {
	while !bytes.is_empty() {
		let n = unsafe { libc::write(fd, bytes.as_ptr().cast(), bytes.len()) };
		if n > 0 {
			bytes = &bytes[n as usize..];
			continue;
		}
		match errno() {
			libc::EINTR if n < 0 => {}
			libc::EAGAIN if n < 0 => {
				if !ready(fd, libc::POLLOUT, WRITE_STALL_MS) {
					return Err("Terminal is not accepting input".into());
				}
			}
			// The shell is going away and its ptyExit is on the way; that is not the caller's error.
			_ => return Ok(()),
		}
	}
	Ok(())
}

pub fn write(req: &WsRequest, state: &AppState) -> String {
	let request_id = &req.request_id;

	let input = match req.payload.get("data").and_then(Value::as_str) {
		Some(d) => d,
		None => return protocol::error(request_id, "data must be a base64 string"),
	};
	let bytes = match crate::base64::decode(input) {
		Ok(b) => b,
		Err(e) => return protocol::error(request_id, &format!("data must be a base64 string: {e}")),
	};

	let ptys = lock(&state.ptys);
	if let Some(handle) = live(&ptys, req) {
		if let Err(e) = write_all(handle.master, &bytes) {
			return protocol::error(request_id, &e);
		}
	}

	protocol::success_no_data(request_id)
}

pub fn resize(req: &WsRequest, state: &AppState) -> String {
	// A size out of range is ignored rather than replaced by the defaults, which would visibly
	// reflow a terminal the client meant to keep.
	let size = dimension(req, "cols").zip(dimension(req, "rows"));
	let ptys = lock(&state.ptys);
	if let (Some((cols, rows)), Some(handle)) = (size, live(&ptys, req)) {
		// The kernel delivers SIGWINCH to the foreground job itself.
		unsafe { libc::ioctl(handle.master, libc::TIOCSWINSZ, &winsize(cols, rows)) };
	}

	protocol::success_no_data(&req.request_id)
}

/// Sends `signal` to the shell's process group (forkpty made the shell a session and group
/// leader), unless the reader has already reaped it. Right after the fork the child may not
/// have called setsid yet, so there is no such group; the child itself is signalled instead.
fn signal_group(child: libc::pid_t, reaped: &Mutex<bool>, signal: libc::c_int) {
	let reaped = lock(reaped);
	if !*reaped && unsafe { libc::kill(-child, signal) } != 0 {
		unsafe { libc::kill(child, signal) };
	}
}

/// Hangs a session up: SIGHUP now (an interactive shell passes it on to its jobs), SIGKILL after
/// KILL_GRACE if the shell has not exited. Only signals - the reader reaps and closes.
fn hang_up(handle: &mut PtyHandle) {
	if handle.closing {
		return;
	}
	handle.closing = true;

	let (child, reaped) = (handle.child, handle.reaped.clone());
	signal_group(child, &reaped, libc::SIGHUP);
	let _ = std::thread::Builder::new().spawn(move || {
		std::thread::sleep(KILL_GRACE);
		signal_group(child, &reaped, libc::SIGKILL);
	});
}

pub fn kill(req: &WsRequest, state: &AppState) -> String {
	if let Some(id) = pty_id(req) {
		if let Some(handle) = lock(&state.ptys).get_mut(id) {
			hang_up(handle);
		}
	}

	protocol::success_no_data(&req.request_id)
}

/// Hangs up every terminal of a closing socket. Safe to repeat.
pub fn stop_all(state: &AppState) {
	lock(&state.ptys).values_mut().for_each(hang_up);
}

#[derive(Deserialize)]
struct Peek {
	command: String,
}

/// Handles ptyWrite/ptyResize without awaiting anything; None for every other command.
pub fn try_fast_path(raw: &str, state: &AppState) -> Option<String> {
	// Only the command is read first, so other frames (a large writeFile) are not built twice.
	let peek: Peek = serde_json::from_str(raw).ok()?;
	if peek.command != "ptyWrite" && peek.command != "ptyResize" {
		return None;
	}
	// A malformed frame falls through to dispatch, which reports the parse error.
	let req: WsRequest = serde_json::from_str(raw).ok()?;

	Some(if req.command == "ptyWrite" { write(&req, state) } else { resize(&req, state) })
}

#[cfg(all(test, unix))]
mod tests {
	use std::sync::{Arc, Mutex};
	use std::time::{Duration, Instant};

	use tokio::sync::mpsc::{self, UnboundedReceiver};

	use super::*;

	fn state() -> AppState {
		AppState {
			last_heartbeat: Arc::new(Mutex::new(Instant::now())),
			watcher: Arc::new(Mutex::new(None)),
			token: Arc::new(String::new()),
			ptys: PtyMap::default(),
		}
	}

	fn request(raw: serde_json::Value) -> WsRequest {
		serde_json::from_value(raw).unwrap()
	}

	fn spawn_shell(state: &AppState) -> (String, UnboundedReceiver<String>) {
		std::env::set_var("SHELL", "/bin/sh");
		let (tx, rx) = mpsc::unbounded_channel();
		let response = spawn(
			&request(serde_json::json!({
				"requestId": "1",
				"command": "ptySpawn",
				"repo_path": std::env::temp_dir(),
				"cols": 80,
				"rows": 24
			})),
			state,
			&tx,
		);
		let response: serde_json::Value = serde_json::from_str(&response).unwrap();
		assert_eq!(response["status"], "success", "{response}");
		let pty_id = response["data"]["pty_id"].as_str().unwrap().to_string();
		(pty_id, rx)
	}

	fn send_input(state: &AppState, pty_id: &str, input: &str) {
		let response = write(
			&request(serde_json::json!({
				"requestId": "2",
				"command": "ptyWrite",
				"pty_id": pty_id,
				"data": crate::base64::encode(input.as_bytes())
			})),
			state,
		);
		assert!(response.contains("\"success\""), "{response}");
	}

	/// Collects frames until `done` accepts one or the deadline passes; returns everything seen.
	fn collect_until(
		rx: &mut UnboundedReceiver<String>,
		within: Duration,
		mut done: impl FnMut(&serde_json::Value) -> bool,
	) -> (Vec<serde_json::Value>, bool) {
		let deadline = Instant::now() + within;
		let mut frames = Vec::new();
		while Instant::now() < deadline {
			match rx.try_recv() {
				Ok(raw) => {
					let frame: serde_json::Value = serde_json::from_str(&raw).unwrap();
					let hit = done(&frame);
					frames.push(frame);
					if hit {
						return (frames, true);
					}
				}
				Err(_) => std::thread::sleep(Duration::from_millis(10)),
			}
		}
		(frames, false)
	}

	fn output_of(frames: &[serde_json::Value]) -> String {
		let bytes: Vec<u8> = frames
			.iter()
			.filter(|f| f["event"] == "ptyData")
			.flat_map(|f| crate::base64::decode(f["data"].as_str().unwrap()).unwrap())
			.collect();
		String::from_utf8_lossy(&bytes).into_owned()
	}

	#[test]
	fn the_shell_env_drops_the_worker_settings() {
		let vars = [
			("PORT", "0"), ("ONESHOT", "1"), ("GITYAK_TOKEN", "secret"), ("GITYAK_TERMINAL", "1"),
			("SSH_AUTH_SOCK", "/agent"), ("HOME", "/home/u"), ("PATH", "/bin"), ("LANG", "C.UTF-8"),
			("SHELL", "/bin/sh"), ("TERM", "dumb"), ("PORTAL", "kept"),
		]
		.map(|(k, v)| (OsString::from(k), OsString::from(v)));
		let env: Vec<String> = shell_env(vars.into_iter())
			.unwrap()
			.into_iter()
			.map(|e| e.into_string().unwrap())
			.collect();
		assert_eq!(
			env,
			[
				"SSH_AUTH_SOCK=/agent", "HOME=/home/u", "PATH=/bin", "LANG=C.UTF-8", "SHELL=/bin/sh",
				"PORTAL=kept", "TERM=xterm-256color", "COLORTERM=truecolor",
			]
		);
	}

	fn master_and_child(state: &AppState, pty_id: &str) -> (RawFd, libc::pid_t) {
		let ptys = state.ptys.lock().unwrap();
		let handle = ptys.get(pty_id).expect("session is registered");
		(handle.master, handle.child)
	}

	#[test]
	fn a_shell_echoes_output_and_reports_its_exit_code() {
		let state = state();
		let (pty_id, mut rx) = spawn_shell(&state);

		send_input(&state, &pty_id, "echo gityak-ok\n");
		// The terminal echoes the typed line too, so the output proper is the second sighting.
		let mut seen = String::new();
		let (frames, _) = collect_until(&mut rx, Duration::from_secs(5), |f| {
			seen += &output_of(std::slice::from_ref(f));
			seen.matches("gityak-ok").count() >= 2
		});
		assert!(output_of(&frames).contains("gityak-ok"), "{frames:?}");
		assert!(frames.iter().all(|f| f["ptyId"] == pty_id.as_str()));

		send_input(&state, &pty_id, "exit 3\n");
		let (frames, exited) = collect_until(&mut rx, Duration::from_secs(5), |f| f["event"] == "ptyExit");
		assert!(exited, "{frames:?}");
		let exit = frames.last().unwrap();
		assert_eq!(exit["type"], "event");
		assert_eq!(exit["ptyId"], pty_id.as_str());
		assert_eq!(exit["code"], 3);
		// Nothing follows ptyExit, and the session is gone.
		std::thread::sleep(Duration::from_millis(300));
		assert!(rx.try_recv().is_err());
		assert!(state.ptys.lock().unwrap().is_empty());
	}

	#[test]
	fn a_shell_is_reaped_even_while_a_background_job_keeps_writing() {
		let state = state();
		let (pty_id, mut rx) = spawn_shell(&state);

		// The job outlives the shell in its own process group, holding the terminal open and
		// writing more often than the reader's idle timeout.
		send_input(&state, &pty_id, "while :; do echo x; sleep 0.05; done &\necho job=$!\n");
		let mut seen = String::new();
		let mut job: libc::pid_t = 0;
		collect_until(&mut rx, Duration::from_secs(5), |f| {
			seen += &output_of(std::slice::from_ref(f));
			job = seen
				.match_indices("job=")
				.find_map(|(at, _)| {
					let digits: String = seen[at + 4..].chars().take_while(char::is_ascii_digit).collect();
					let rest = &seen[at + 4 + digits.len()..];
					(!digits.is_empty() && rest.starts_with(['\r', '\n'])).then(|| digits.parse().unwrap())
				})
				.unwrap_or(0);
			job != 0
		});
		assert_ne!(job, 0, "{seen}");

		send_input(&state, &pty_id, "exit\n");
		let (frames, exited) = collect_until(&mut rx, Duration::from_secs(3), |f| f["event"] == "ptyExit");
		let registered = !state.ptys.lock().unwrap().is_empty();

		// The job ignores the hangup of a terminal it only writes to, so end it before asserting.
		unsafe {
			if libc::kill(-job, libc::SIGKILL) != 0 {
				libc::kill(job, libc::SIGKILL);
			}
		}

		assert!(exited, "no ptyExit within 3 s; last frames: {:?}", frames.iter().rev().take(3).collect::<Vec<_>>());
		assert!(!registered, "the session (and so its master) is retired");
	}

	#[test]
	fn the_master_is_close_on_exec_and_non_blocking() {
		let state = state();
		let (pty_id, _rx) = spawn_shell(&state);
		let (master, _) = master_and_child(&state, &pty_id);

		let fd_flags = unsafe { libc::fcntl(master, libc::F_GETFD) };
		assert!(fd_flags & libc::FD_CLOEXEC != 0, "fd flags {fd_flags:#x}");
		let fl_flags = unsafe { libc::fcntl(master, libc::F_GETFL) };
		assert!(fl_flags & libc::O_NONBLOCK != 0, "fl flags {fl_flags:#x}");

		stop_all(&state);
	}

	#[test]
	fn stop_all_hangs_up_and_reaps_every_shell() {
		let state = state();
		let (first, mut first_rx) = spawn_shell(&state);
		let (second, mut second_rx) = spawn_shell(&state);
		let (_, first_child) = master_and_child(&state, &first);
		let (_, second_child) = master_and_child(&state, &second);

		stop_all(&state);
		// Safe to repeat: the sessions are already on their way out.
		stop_all(&state);

		for rx in [&mut first_rx, &mut second_rx] {
			let (frames, exited) = collect_until(rx, Duration::from_secs(3), |f| f["event"] == "ptyExit");
			assert!(exited, "{frames:?}");
		}
		// Reaped, not a zombie: a zombie still answers kill(pid, 0).
		for child in [first_child, second_child] {
			assert_eq!(unsafe { libc::kill(child, 0) }, -1);
			assert_eq!(std::io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
		}
		assert!(state.ptys.lock().unwrap().is_empty());
		stop_all(&state);
	}

	#[test]
	fn unknown_sessions_answer_success() {
		let state = state();
		let kill_response = kill(&request(serde_json::json!({"requestId": "k", "command": "ptyKill", "pty_id": "nope"})), &state);
		assert_eq!(kill_response, protocol::success_no_data("k"));
		let write_response = write(
			&request(serde_json::json!({"requestId": "w", "command": "ptyWrite", "pty_id": "nope", "data": "Zm9v"})),
			&state,
		);
		assert_eq!(write_response, protocol::success_no_data("w"));
	}

	#[test]
	fn write_refuses_input_that_is_not_base64() {
		let state = state();
		let response = write(
			&request(serde_json::json!({"requestId": "w", "command": "ptyWrite", "pty_id": "nope", "data": "not base64!"})),
			&state,
		);
		assert!(response.contains("\"error\""), "{response}");
	}

	#[test]
	fn the_fast_path_takes_only_write_and_resize() {
		let state = state();
		assert_eq!(try_fast_path(r#"{"command":"gitCall"}"#, &state), None);
		assert_eq!(try_fast_path("not json", &state), None);
		assert_eq!(
			try_fast_path(r#"{"requestId":"r","command":"ptyResize","pty_id":"nope","cols":100,"rows":30}"#, &state),
			Some(protocol::success_no_data("r"))
		);
		assert_eq!(
			try_fast_path(r#"{"requestId":"w","command":"ptyWrite","pty_id":"nope","data":""}"#, &state),
			Some(protocol::success_no_data("w"))
		);
	}

	#[test]
	fn resize_reaches_the_terminal() {
		let state = state();
		let (pty_id, _rx) = spawn_shell(&state);
		let (master, _) = master_and_child(&state, &pty_id);

		let response = resize(
			&request(serde_json::json!({"requestId": "r", "command": "ptyResize", "pty_id": pty_id, "cols": 132, "rows": 43})),
			&state,
		);
		assert_eq!(response, protocol::success_no_data("r"));
		let mut ws: libc::winsize = unsafe { std::mem::zeroed() };
		assert_eq!(unsafe { libc::ioctl(master, libc::TIOCGWINSZ, &mut ws) }, 0);
		assert_eq!((ws.ws_col, ws.ws_row), (132, 43));

		let response = resize(
			&request(serde_json::json!({"requestId": "r", "command": "ptyResize", "pty_id": pty_id, "cols": 0, "rows": 5000})),
			&state,
		);
		assert_eq!(response, protocol::success_no_data("r"));
		assert_eq!(unsafe { libc::ioctl(master, libc::TIOCGWINSZ, &mut ws) }, 0);
		assert_eq!((ws.ws_col, ws.ws_row), (132, 43), "an out-of-range size leaves the terminal alone");

		stop_all(&state);
	}
}
