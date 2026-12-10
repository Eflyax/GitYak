import {ref} from 'vue';
import type {Ref} from 'vue';
import {ENetworkCommand, isPtyDataEvent, isPtyExitEvent} from '@git-yak/protocol';
import type {IPtySpawnResult, IWsEvent} from '@git-yak/protocol';
import {base64ToBytes, bytesToBase64} from '@/domain/services/base64';

/** Command id of the toggle shortcut; lives here (DOM-free) so the keyboard handler can import it without a cycle. */
export const TERMINAL_COMMAND_ID = 'toggle-terminal';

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

	constructor(
		private readonly surface: ITerminalSurface,
		private readonly transport: ITerminalTransport,
	) {}

	async open(repoPath: string): Promise<void> {
		const result = await this.transport.call(ENetworkCommand.PtySpawn, {
			repo_path: repoPath,
			cols: this.surface.cols,
			rows: this.surface.rows,
		}) as IPtySpawnResult;

		this.ptyId = result.pty_id;
		this.exitCode.value = null;
		this.exitMessage.value = null;
		this.unsubscribes = [
			this.transport.onEvent(e => this.handleEvent(e)),
			this.transport.onReconnect(() => this.handleReconnect()),
		];
		this.wireSurface();
		this.state.value = 'open';
		this.surface.focus();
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

		this.unsubscribe();
		this.ptyId = null;
		this.state.value = 'closed';

		if (alive && ptyId) {
			await this.transport.call(ENetworkCommand.PtyKill, {pty_id: ptyId}).catch(() => undefined);
		}
	}

	async restart(repoPath: string): Promise<void> {
		this.unsubscribe();
		this.surface.clear();
		await this.open(repoPath);
	}

	dispose(): void {
		void this.close();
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
		if (isPtyDataEvent(event) && event.ptyId === this.ptyId) {
			this.surface.write(base64ToBytes(event.data));
		} else if (isPtyExitEvent(event) && event.ptyId === this.ptyId) {
			this.exitCode.value = event.code;
			this.exitMessage.value = `Process exited with code ${event.code}`;
			this.ptyId = null;
			this.state.value = 'exited';
		}
	}

	private handleReconnect(): void {
		this.ptyId = null;
		this.exitCode.value = null;
		this.exitMessage.value = 'Terminal closed (connection was lost)';
		this.state.value = 'exited';
	}

	private unsubscribe(): void {
		this.unsubscribes.forEach(off => off());
		this.unsubscribes = [];
	}
}
