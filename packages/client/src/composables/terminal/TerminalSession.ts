import {ref} from 'vue';
import type {Ref} from 'vue';
import {ENetworkCommand, isPtyDataEvent, isPtyExitEvent} from '@git-yak/protocol';
import type {IPtySpawnResult, IWsEvent} from '@git-yak/protocol';
import {base64ToBytes, bytesToBase64} from '@/domain/services/base64';

/** Command id of the toggle shortcut; lives here (DOM-free) so the keyboard handler can import it without a cycle. */
export const TERMINAL_COMMAND_ID = 'toggle-terminal';

/** Frames kept for a pty whose id is not known yet; a shell's first prompt fits in a handful. */
const EARLY_FRAME_LIMIT = 256;

export type TTerminalState = 'closed' | 'open' | 'minimized' | 'exited';

export interface ITerminalSurface {
	cols: number;
	rows: number;
	write(bytes: Uint8Array): void;
	clear(): void;
	focus(): void;
	onData(cb: (text: string) => void): void;
	onResize(cb: (size: {cols: number; rows: number}) => void): void;
}

export interface ITerminalTransport {
	call(command: ENetworkCommand, payload: Record<string, unknown>): Promise<unknown>;
	onEvent(cb: (e: IWsEvent) => void): () => void;
	onReconnect(cb: () => void): () => void;
}

/**
 * State machine over the PTY protocol, independent of xterm and the DOM so it is unit-testable.
 * Never logs keystrokes: input goes straight to the transport, not through the activity log.
 */
export class TerminalSession {
	readonly state: Ref<TTerminalState> = ref('closed');
	readonly exitCode: Ref<number | null> = ref(null);
	readonly exitMessage: Ref<string | null> = ref(null);

	private ptyId: string | null = null;
	private unsubscribes: Array<() => void> = [];
	private surfaceWired = false;
	private opening: Promise<void> | null = null;
	private generation = 0;
	/** Pty frames that arrived while a spawn was in flight, before its id was known; null otherwise. */
	private early: Array<IWsEvent> | null = null;

	constructor(
		private readonly surface: ITerminalSurface,
		private readonly transport: ITerminalTransport,
	) {}

	/**
	 * Serialized: while a spawn is pending the same promise is returned, and while a pty is live
	 * (open/minimized) it is a no-op, so a second call can never orphan a pty or double-subscribe.
	 */
	open(repoPath: string): Promise<void> {
		if (this.opening) {
			return this.opening;
		}

		if (this.state.value !== 'closed' && this.state.value !== 'exited') {
			return Promise.resolve();
		}

		const token = ++this.generation;
		const pending = this.spawn(repoPath, token).finally(() => {
			if (this.opening === pending) {
				this.opening = null;
			}
		});

		this.opening = pending;

		return pending;
	}

	// Subscribed before the spawn: a backend may push the shell's first output (or, if it could
	// not exec, its ptyExit) ahead of the spawn's answer. Those frames are held until the id is
	// known, then the ones for this pty are replayed and the rest dropped.
	private async spawn(repoPath: string, token: number): Promise<void> {
		this.unsubscribe();
		this.early = [];
		this.unsubscribes = [this.transport.onEvent(e => this.handleEvent(e))];

		let result: IPtySpawnResult;

		try {
			result = await this.transport.call(ENetworkCommand.PtySpawn, {
				repo_path: repoPath,
				cols: this.surface.cols,
				rows: this.surface.rows,
			}) as IPtySpawnResult;
		}
		catch (err: unknown) {
			if (token === this.generation) {
				this.unsubscribe();
				this.early = null;
			}

			throw err;
		}

		if (token !== this.generation) {
			// close()/dispose() ran while the spawn was in flight (and already unsubscribed and
			// dropped what was held): nobody owns this pty, so do not leak it.
			void this.transport.call(ENetworkCommand.PtyKill, {pty_id: result.pty_id}).catch(() => undefined);

			return;
		}

		const early = this.early ?? [];

		this.early = null;
		this.ptyId = result.pty_id;
		this.exitCode.value = null;
		this.exitMessage.value = null;
		this.unsubscribes.push(this.transport.onReconnect(() => this.handleReconnect()));
		this.wireSurface();
		this.state.value = 'open';
		this.surface.focus();
		// After 'open', so a replayed ptyExit leaves the session exited.
		early.forEach(e => this.handleEvent(e));
	}

	minimize(): void {
		if (this.state.value === 'open') {
			this.state.value = 'minimized';
		}
	}

	restore(): void {
		if (this.state.value === 'minimized') {
			this.state.value = 'open';
			this.surface.focus();
		}
	}

	async close(): Promise<void> {
		const
			ptyId = this.ptyId,
			alive = this.state.value === 'open' || this.state.value === 'minimized';

		this.generation++;
		this.opening = null;
		this.early = null;
		this.unsubscribe();
		this.ptyId = null;
		this.state.value = 'closed';

		if (alive && ptyId) {
			await this.transport.call(ENetworkCommand.PtyKill, {pty_id: ptyId}).catch(() => undefined);
		}
	}

	/** Only acts from 'exited' (the pty is already gone); from any other state it is a no-op rather than killing a live shell. */
	async restart(repoPath: string): Promise<void> {
		if (this.state.value !== 'exited') {
			return;
		}

		this.surface.clear();
		await this.open(repoPath);
	}

	dispose(): void {
		void this.close();
	}

	/**
	 * The connection this session talks over was replaced by another one, and closing it ends
	 * the shell. A live (or still spawning) session shows `message` and offers a restart; a
	 * closed or exited one is left as it is. Nothing is sent: the old connection is going away.
	 */
	detach(message: string): void {
		const live = this.opening !== null || this.state.value === 'open' || this.state.value === 'minimized';

		if (!live) {
			return;
		}

		this.generation++;
		this.opening = null;
		this.early = null;
		this.unsubscribe();
		this.ptyId = null;
		this.exitCode.value = null;
		this.exitMessage.value = message;
		this.state.value = 'exited';
	}

	// xterm callbacks cannot be removed, so they are registered once and check the live ptyId.
	private wireSurface(): void {
		if (this.surfaceWired) {
			return;
		}

		this.surfaceWired = true;
		this.surface.onData(text => {
			if (this.ptyId) {
				void this.transport.call(ENetworkCommand.PtyWrite, {
					pty_id: this.ptyId,
					data: bytesToBase64(new TextEncoder().encode(text)),
				}).catch(() => undefined);
			}
		});
		this.surface.onResize(({cols, rows}) => {
			if (this.ptyId) {
				void this.transport.call(ENetworkCommand.PtyResize, {pty_id: this.ptyId, cols, rows}).catch(() => undefined);
			}
		});
	}

	private handleEvent(event: IWsEvent): void {
		if (this.early) {
			if ((isPtyDataEvent(event) || isPtyExitEvent(event)) && this.early.length < EARLY_FRAME_LIMIT) {
				this.early.push(event);
			}

			return;
		}

		if (isPtyDataEvent(event) && event.ptyId === this.ptyId) {
			this.surface.write(base64ToBytes(event.data));
		}
		else if (isPtyExitEvent(event) && event.ptyId === this.ptyId) {
			this.exitCode.value = event.code;
			this.exitMessage.value = event.code === null ? 'Process ended by a signal' : `Process exited with code ${event.code}`;
			this.ptyId = null;
			this.state.value = 'exited';
		}
	}

	private handleReconnect(): void {
		this.detach('Terminal closed (connection was lost)');
	}

	private unsubscribe(): void {
		this.unsubscribes.forEach(off => off());
		this.unsubscribes = [];
	}
}
