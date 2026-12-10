use std::sync::{Arc, Mutex};
use std::time::Instant;

use axum::Router;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::Response;
use axum::routing::get;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;

pub type WatcherHandle = notify_debouncer_mini::Debouncer<notify::RecommendedWatcher>;

#[derive(Clone)]
pub struct AppState {
	pub last_heartbeat: Arc<Mutex<Instant>>,
	pub watcher: Arc<Mutex<Option<WatcherHandle>>>,
	/// The per-session secret a client must present before any command is dispatched.
	pub token: Arc<String>,
	pub ptys: crate::commands::pty::PtyMap,
}

pub fn make_router(last_heartbeat: Arc<Mutex<Instant>>, token: String) -> Router {
	Router::new()
		.route("/", get(ws_handler))
		.with_state(AppState {
			last_heartbeat,
			watcher: Arc::new(Mutex::new(None)),
			token: Arc::new(token),
			ptys: Default::default(),
		})
}

async fn ws_handler(ws: WebSocketUpgrade, State(state): State<AppState>) -> Response {
	ws.on_upgrade(|socket| handle_socket(socket, state))
}

enum AuthResult {
	Ok,
	BadToken,
	NotAuthFrame,
}

/// Classifies the first frame on an unauthenticated socket: a well-formed auth frame whose token
/// matches, one whose token does not, or anything that is not an auth frame at all.
fn check_auth(text: &str, expected: &str) -> AuthResult {
	let value: serde_json::Value = match serde_json::from_str(text) {
		Ok(v) => v,
		Err(_) => return AuthResult::NotAuthFrame,
	};
	if value.get("type").and_then(|t| t.as_str()) != Some("auth") {
		return AuthResult::NotAuthFrame;
	}
	match value.get("token").and_then(|t| t.as_str()) {
		Some(token) if token == expected => AuthResult::Ok,
		_ => AuthResult::BadToken,
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn accepts_the_matching_token() {
		assert!(matches!(check_auth(r#"{"type":"auth","token":"abc"}"#, "abc"), AuthResult::Ok));
	}

	#[test]
	fn rejects_a_wrong_or_missing_token() {
		assert!(matches!(check_auth(r#"{"type":"auth","token":"nope"}"#, "abc"), AuthResult::BadToken));
		assert!(matches!(check_auth(r#"{"type":"auth"}"#, "abc"), AuthResult::BadToken));
	}

	#[test]
	fn a_command_frame_is_not_an_auth_frame() {
		assert!(matches!(
			check_auth(r#"{"requestId":"1","command":"gitCall","repo_path":"/","args":[]}"#, "abc"),
			AuthResult::NotAuthFrame
		));
		assert!(matches!(check_auth("not json", "abc"), AuthResult::NotAuthFrame));
	}
}

async fn handle_socket(socket: WebSocket, state: AppState) {
	// Each connection owns its own watcher slot and terminals. The AppState injected by axum is
	// shared across every socket, so writing them into it would let one client clobber another's
	// watch or reach its shells, and let any disconnect stop everyone's.
	let state = AppState {
		watcher: Arc::new(Mutex::new(None)),
		ptys: Default::default(),
		..state
	};

	eprintln!("[ws] client connected");

	let (mut sink, mut stream) = socket.split();
	// Events and responses share one outbound channel so only this task touches the sink.
	let (tx, mut rx) = mpsc::unbounded_channel::<String>();

	let hello = serde_json::json!({
		"type": "hello",
		"message": "git-yak remote-worker ready"
	});
	let _ = tx.send(hello.to_string());

	let writer = tokio::spawn(async move {
		while let Some(msg) = rx.recv().await {
			if sink.send(Message::Text(msg)).await.is_err() {
				break;
			}
		}
	});

	// The socket starts unauthenticated. The only frame accepted before the client presents the
	// session token is the auth frame; any command sent first is refused and the socket closed.
	let mut authenticated = false;
	let mut in_flight = tokio::task::JoinSet::new();

	while let Some(Ok(msg)) = stream.next().await {
		if let Message::Text(text) = msg {
			if !authenticated {
				match check_auth(&text, &state.token) {
					AuthResult::Ok => {
						authenticated = true;
						let _ = tx.send(serde_json::json!({"type": "auth", "status": "success"}).to_string());
						continue;
					}
					AuthResult::BadToken => {
						let _ = tx.send(
							serde_json::json!({"type": "auth", "status": "error", "message": "Invalid token"}).to_string(),
						);
						break;
					}
					AuthResult::NotAuthFrame => {
						let _ = tx.send(
							serde_json::json!({"status": "error", "message": "Not authenticated"}).to_string(),
						);
						break;
					}
				}
			}

			// Keystrokes and resizes, the busiest frames while a terminal is open, are answered
			// right here: no task, no await, no second parse in dispatch.
			if let Some(response) = crate::commands::pty::try_fast_path(&text, &state) {
				if tx.send(response).is_err() {
					break;
				}
				continue;
			}

			// Every other command runs in its own task, so a slow one (a long git call) never
			// holds up the frames behind it - keystrokes included. Responses carry their
			// requestId, so finishing out of order is fine, as with the Bun server.
			let (state, tx) = (state.clone(), tx.clone());
			in_flight.spawn(async move {
				if let Some(response) = crate::commands::dispatch(&text, &state, &tx).await {
					let _ = tx.send(response);
				}
			});
			while in_flight.try_join_next().is_some() {}
		}
	}

	// Stopped once now, so the shells hang up without waiting for a slow command, and once more
	// after the in-flight commands are done, in case one of them was a watchRepo or ptySpawn
	// that started something after the first stop.
	crate::commands::watch_repo::stop(&state);
	crate::commands::pty::stop_all(&state);
	while in_flight.join_next().await.is_some() {}
	crate::commands::watch_repo::stop(&state);
	crate::commands::pty::stop_all(&state);
	drop(tx);
	let _ = writer.await;

	eprintln!("[ws] client disconnected");
}
