//! Live refresh of the open local repository: a debounced, recursive watch of its root (the
//! `.git` directory included) reported to the webview as `repoChanged`. Mirrors the Rust remote
//! worker's commands/watch_repo.rs; there is one watcher at a time, as the worker keeps one per
//! socket. Each watch has an id, so the client that armed it can stop it without stopping a
//! newer project's watch that replaced it.

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, DebouncedEvent, Debouncer};
use tauri::ipc::Channel;

const DEBOUNCE: Duration = Duration::from_millis(300);

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum RepoEvent {
    RepoChanged { paths: Vec<String> },
}

static NEXT_WATCH_ID: AtomicU64 = AtomicU64::new(1);

/// A live watch. Dropping it stops it.
pub struct Watch {
    id: u64,
    _debouncer: Debouncer<RecommendedWatcher>,
}

/// The live watch, if any.
pub type WatchState = Mutex<Option<Watch>>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Watches `repo_path` recursively and reports every burst of changes, `debounce` after it
/// settles, to `sink`. The watch lasts as long as the returned debouncer.
pub fn start(
    repo_path: &Path,
    debounce: Duration,
    sink: impl Fn(RepoEvent) + Send + 'static,
) -> Result<Debouncer<RecommendedWatcher>, String> {
    if !repo_path.exists() {
        return Err(format!("Repository path does not exist: {}", repo_path.display()));
    }
    // As in the worker: requiring a `.git` entry (a directory, or a file in a worktree or
    // submodule) keeps a recursive watch from being pointed at an arbitrary directory tree.
    if !repo_path.join(".git").exists() {
        return Err(format!("Not a git repository (no .git entry): {}", repo_path.display()));
    }

    let mut debouncer = new_debouncer(debounce, move |res: DebounceEventResult| {
        let paths: Vec<String> = match res {
            // Deduplicated and ordered: a recursive watch can report the same path many times
            // inside one debounce window.
            Ok(events) => events
                .into_iter()
                .map(|e: DebouncedEvent| e.path.display().to_string())
                .collect::<BTreeSet<String>>()
                .into_iter()
                .collect(),
            Err(_) => Vec::new(),
        };
        sink(RepoEvent::RepoChanged { paths });
    })
    .map_err(|e| format!("Failed to create watcher: {e}"))?;

    debouncer
        .watcher()
        .watch(repo_path, RecursiveMode::Recursive)
        .map_err(|e| format!("Failed to watch repository: {e}"))?;

    Ok(debouncer)
}

/// Makes `debouncer` the live watch, stopping the previous one. Answers the new watch's id.
fn install(state: &WatchState, debouncer: Debouncer<RecommendedWatcher>) -> u64 {
    let id = NEXT_WATCH_ID.fetch_add(1, Ordering::Relaxed);
    *lock(state) = Some(Watch { id, _debouncer: debouncer });
    id
}

/// Stops the live watch if it is `id`. A watch that a newer one has already replaced is gone,
/// and the newer one is left alone.
fn stop(state: &WatchState, id: u64) {
    let mut watch = lock(state);
    if watch.as_ref().is_some_and(|w| w.id == id) {
        *watch = None;
    }
}

/// Watches `repo_path`, replacing any previous watch, and sends its changes to `on_event`.
/// Answers the watch's id for unwatch_repo. Async so that arming a large recursive watch does
/// not hold up the main thread.
#[tauri::command(async)]
pub fn watch_repo(
    state: tauri::State<'_, WatchState>,
    repo_path: String,
    on_event: Channel<RepoEvent>,
) -> Result<u64, String> {
    if repo_path.is_empty() {
        return Err("repo_path must be a non-empty string".into());
    }
    // The previous project's watch stops before the new one starts, and stays stopped if the
    // new one cannot start. Two overlapping calls each start one; the later install wins.
    *lock(&state) = None;
    let debouncer = start(Path::new(&repo_path), DEBOUNCE, move |event| {
        let _ = on_event.send(event);
    })?;
    Ok(install(&state, debouncer))
}

/// Stops watch `watch_id`, unless a newer watch has replaced it. Async like watch_repo, so it
/// never waits for that lock on the main thread.
#[tauri::command(async)]
pub fn unwatch_repo(state: tauri::State<'_, WatchState>, watch_id: u64) -> Result<(), String> {
    stop(&state, watch_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    use super::*;

    fn temp_repo(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("gityak-watch-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        dir
    }

    #[test]
    fn a_change_in_git_is_reported_after_the_debounce() {
        let repo = temp_repo("change");
        let (tx, rx) = mpsc::channel();
        let _watcher = start(&repo, Duration::from_millis(300), move |event| {
            let _ = tx.send(event);
        })
        .expect("watcher starts");

        // Give the backend (FSEvents on macOS) a moment to arm before the change.
        std::thread::sleep(Duration::from_millis(200));
        let started = Instant::now();
        std::fs::write(repo.join(".git").join("gityak-probe"), "x").unwrap();

        let deadline = Instant::now() + Duration::from_secs(2);
        let mut seen = Vec::new();
        let hit = loop {
            let left = deadline.saturating_duration_since(Instant::now());
            match rx.recv_timeout(left) {
                Ok(RepoEvent::RepoChanged { paths }) => {
                    let found = paths.iter().any(|p| p.ends_with("gityak-probe"));
                    seen.push(paths);
                    if found {
                        break true;
                    }
                }
                Err(_) => break false,
            }
        };
        let _ = std::fs::remove_dir_all(&repo);
        assert!(hit, "no repoChanged naming the touched file within 2 s; saw {seen:?}");
        assert!(started.elapsed() >= Duration::from_millis(300), "reported before the debounce");
    }

    #[test]
    fn only_a_repository_can_be_watched() {
        let dir = std::env::temp_dir().join(format!("gityak-watch-plain-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let result = start(&dir, Duration::from_millis(300), |_| {});
        let _ = std::fs::remove_dir_all(&dir);
        assert!(result.is_err());
        assert!(start(Path::new("/nonexistent/gityak"), Duration::from_millis(300), |_| {}).is_err());
    }

    #[test]
    fn the_event_serializes_as_the_protocol_frame() {
        let event = RepoEvent::RepoChanged { paths: vec!["/r/.git/HEAD".into()] };
        assert_eq!(
            serde_json::to_value(event).unwrap(),
            serde_json::json!({"event": "repoChanged", "paths": ["/r/.git/HEAD"]})
        );
    }

    #[test]
    fn unwatching_a_replaced_watch_leaves_the_newer_one_running() {
        let repo = temp_repo("replace");
        let state = WatchState::default();
        let first = install(&state, start(&repo, Duration::from_millis(300), |_| {}).unwrap());
        let second = install(&state, start(&repo, Duration::from_millis(300), |_| {}).unwrap());
        assert_ne!(first, second);

        stop(&state, first);
        assert_eq!(state.lock().unwrap().as_ref().map(|w| w.id), Some(second));

        stop(&state, second);
        assert!(state.lock().unwrap().is_none());
        let _ = std::fs::remove_dir_all(&repo);
    }
}
