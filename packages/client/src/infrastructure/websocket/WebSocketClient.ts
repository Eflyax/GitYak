import type {ENetworkCommand, IWsEvent} from '@git-yak/protocol';
import {isErrorResponse, isSuccessResponse, isWsEvent} from '@git-yak/protocol';
import type {ITransportClient} from '../ITransportClient';
import {nextBackoffDelay} from '../backoff';
import {connectionStatusSink} from '@/composables/useConnectionStatus';
import type {IConnectionStatusSink} from '@/composables/useConnectionStatus';

type PendingRequest = {
	resolve: (value: unknown) => void
	reject: (reason: unknown) => void
};

// A frame that matches neither guard is still routed back to its caller (and rejected),
// so a malformed error frame cannot leave a pending request hanging forever.
function extractRequestId(value: unknown): string | undefined {
	if (typeof value !== 'object' || value === null) {
		return undefined;
	}

	const requestId = (value as {requestId?: unknown}).requestId;

	return typeof requestId === 'string' ? requestId : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

export class WebSocketClient implements ITransportClient {
	private ws!: WebSocket;
	private readonly pending = new Map<string, PendingRequest>();
	private readonly queue: string[] = [];
	private connected = false;
	private authFailed = false;
	// Sets, not single slots: the repo watcher and the terminal both listen on one connection.
	private readonly eventListeners = new Set<(event: IWsEvent) => void>();
	private readonly reconnectListeners = new Set<() => void>();
	private attempt = 0;
	private closedByUser = false;
	private reconnectTimer?: ReturnType<typeof setTimeout>;
	private readonly url: string;
	// Whether retries light the global reconnecting indicator (see `connectionStatusSink`).
	private reportStatus: boolean;
	// Callers waiting for the socket to be usable. Kept as a list because the readiness of a
	// single connection can be awaited from more than one place.
	private readonly readyWaiters: Array<PendingRequest> = [];

	constructor(url: string, private readonly token = '', {reportStatus = true}: {reportStatus?: boolean} = {}) {
		this.url = url;
		this.reportStatus = reportStatus;
		this.open();
	}

	private get cs(): IConnectionStatusSink {
		return connectionStatusSink(this.reportStatus);
	}

	/** A pooled connection first made silently starts reporting once the open project uses it. */
	setReportStatus(report: boolean): void {
		this.reportStatus = report;
	}

	private open(): void {
		// A retry can still be in flight when close() runs; never resurrect a socket the
		// caller deliberately shut.
		if (this.closedByUser) {
			return;
		}

		this.ws = new WebSocket(this.url);

		this.ws.onopen = () => {
			// An empty token means this peer has no auth gate - e.g. an older remote worker
			// that printed no token on its SERVER_READY line. Sending an auth frame there would
			// wait forever for an ack that never comes. A worker that did print a token takes the
			// authenticated path below, like the Bun server.
			if (!this.token) {
				const wasReconnect = this.attempt > 0;

				this.attempt = 0;
				this.connected = true;
				this.queue.forEach(msg => this.ws.send(msg));
				this.queue.length = 0;
				this.settleReady();

				if (wasReconnect) {
					this.cs.setReconnecting(false);
					this.notifyReconnect();
				}

				return;
			}

			// Otherwise the auth frame goes first, alone. Queued calls are released only
			// once the server has accepted it.
			this.ws.send(JSON.stringify({type: 'auth', token: this.token}));
		};

		this.ws.onmessage = (event: MessageEvent) => {
			let data: unknown;

			try {
				data = JSON.parse(event.data as string);
			}
			catch {
				return;
			}

			if (isRecord(data) && data['type'] === 'auth') {
				if (data['status'] === 'success') {
					const wasReconnect = this.attempt > 0;

					this.attempt = 0;
					this.connected = true;
					this.queue.forEach(msg => this.ws.send(msg));
					this.queue.length = 0;
					this.settleReady();

					if (wasReconnect) {
						this.cs.setReconnecting(false);
						this.notifyReconnect();
					}

					return;
				}

				// Authentication failed: fail every queued and in-flight call with the real
				// reason, or the socket close below surfaces only "connection closed".
				const message = typeof data['message'] === 'string' ? data['message'] : 'Authentication failed';

				this.authFailed = true;
				this.pending.forEach(({reject}) => reject(new Error(message)));
				this.pending.clear();
				this.queue.length = 0;
				this.settleReady(new Error(message));

				return;
			}

			if (isWsEvent(data)) {
				for (const listener of [...this.eventListeners]) {
					listener(data);
				}

				return;
			}

			const requestId = extractRequestId(data);

			if (!requestId || !this.pending.has(requestId)) {
				return;
			}

			const entry = this.pending.get(requestId)!;

			if (isSuccessResponse(data)) {
				entry.resolve(data.data);
			}
			else if (isErrorResponse(data)) {
				entry.reject(new Error(data.message));
			}
			else {
				entry.reject(new Error('Server error'));
			}

			this.pending.delete(requestId);
		};

		this.ws.onclose = () => {
			this.connected = false;
			this.pending.forEach(({reject}) => reject(new Error('WebSocket connection closed')));
			this.pending.clear();

			// Anything still queued (calls waiting on the auth handshake) belongs to a
			// promise that was just rejected above - sending it on the next socket would
			// execute the command with nobody left to receive the response.
			this.queue.length = 0;

			if (this.closedByUser) {
				// The indicator belongs to the retry loop that is not going to run - leaving
				// it lit would keep "Reconnecting…" on screen between closeProject() and the
				// next connect().
				this.cs.setReconnecting(false);
				this.settleReady(new Error('WebSocket connection closed'));

				return;
			}

			// A rejected token is not retried: hammering the server every few seconds with
			// a credential it has already refused would never succeed and just adds noise.
			if (this.authFailed) {
				this.settleReady(new Error('Authentication failed'));

				return;
			}

			// In-flight requests are deliberately NOT retried: replaying a git command
			// risks applying it twice. They reject above; the socket alone comes back.
			this.cs.setReconnecting(true);
			this.reconnectTimer = setTimeout(() => this.open(), nextBackoffDelay(this.attempt++));
		};

		this.ws.onerror = () => {
			this.pending.forEach(({reject}) => reject(new Error('WebSocket error')));
			this.pending.clear();
			this.queue.length = 0;
		};
	}

	private settleReady(error?: Error): void {
		const waiters = this.readyWaiters.splice(0);

		for (const {resolve, reject} of waiters) {
			if (error) {
				reject(error);
			}
			else {
				resolve(undefined);
			}
		}
	}

	/**
	 * Resolves once the socket is open and - when there is an auth gate - authenticated, so a
	 * caller can hold off issuing commands until they will actually be delivered. A refused
	 * connection does NOT reject: the client retries on its own, and an SSH tunnel that is
	 * still coming up refuses the first attempts. Only the timeout, a rejected token or a
	 * deliberate close ends the wait early.
	 */
	waitUntilOpen(timeoutMs = 30_000): Promise<void> {
		if (this.connected) {
			return Promise.resolve();
		}

		if (this.authFailed) {
			return Promise.reject(new Error('Authentication failed'));
		}

		if (this.closedByUser) {
			return Promise.reject(new Error('WebSocket connection closed'));
		}

		return new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				const index = this.readyWaiters.indexOf(waiter);

				if (index !== -1) {
					this.readyWaiters.splice(index, 1);
				}

				reject(new Error('Timed out waiting for the connection'));
			}, timeoutMs);

			const waiter: PendingRequest = {
				resolve: () => {
					clearTimeout(timer);
					resolve();
				},
				reject: reason => {
					clearTimeout(timer);
					reject(reason);
				},
			};

			this.readyWaiters.push(waiter);
		});
	}

	call(command: ENetworkCommand, payload: Record<string, unknown>): Promise<unknown> {
		return new Promise((resolve, reject) => {
			if (this.authFailed) {
				reject(new Error('Authentication failed'));

				return;
			}

			// Nothing will ever flush the queue on a socket the caller has closed, so a call
			// made after close() would hang forever instead of failing.
			if (this.closedByUser) {
				reject(new Error('WebSocket connection closed'));

				return;
			}

			const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

			this.pending.set(requestId, {resolve, reject});

			const message = JSON.stringify({requestId, command, ...payload});

			if (this.connected) {
				this.ws.send(message);
			}
			else {
				this.queue.push(message);
			}
		});
	}

	private notifyReconnect(): void {
		for (const listener of [...this.reconnectListeners]) {
			listener();
		}
	}

	onEvent(callback: (event: IWsEvent) => void): () => void {
		this.eventListeners.add(callback);

		return () => {
			this.eventListeners.delete(callback);
		};
	}

	onReconnect(callback: () => void): () => void {
		this.reconnectListeners.add(callback);

		return () => {
			this.reconnectListeners.delete(callback);
		};
	}

	isOpen(): boolean {
		return this.ws.readyState === WebSocket.OPEN;
	}

	close(): void {
		this.closedByUser = true;
		this.settleReady(new Error('WebSocket connection closed'));
		clearTimeout(this.reconnectTimer);
		this.reconnectTimer = undefined;
		this.ws.close();
	}
}
