import {beforeEach, describe, expect, it, vi} from 'vitest';
import {nextTick, ref} from 'vue';
import type {Ref} from 'vue';
import {ENetworkCommand} from '@git-yak/protocol';
import type {IWsEvent} from '@git-yak/protocol';
import {TERMINAL_UNAVAILABLE_MESSAGE} from '@/domain/services/terminalError';

interface IFakeClient {
	call: ReturnType<typeof vi.fn<(command: ENetworkCommand, payload: Record<string, unknown>) => Promise<unknown>>>;
	onEvent(cb: (e: IWsEvent) => void): () => void;
	onReconnect(cb: () => void): () => void;
	emit(e: IWsEvent): void;
	close(): void;
}

// The module under test is a singleton wired to these at import; each test imports a fresh copy.
const h = vi.hoisted(() => ({
	client: null as unknown as Ref<IFakeClient | null>,
	project: null as unknown as Ref<{id: string; path: string} | null>,
	themeVersion: null as unknown as Ref<number>,
	notifyError: null as unknown as (message: string) => void,
	typed: null as ((text: string) => void) | null,
}));

vi.mock('@xterm/xterm', () => ({
	Terminal: class {
		cols = 80;
		rows = 24;
		options = {};
		loadAddon(): void {}
		attachCustomKeyEventHandler(): void {}
		onData(cb: (text: string) => void): void { h.typed = cb; }
		onResize(): void {}
		open(): void {}
		reset(): void {}
		write(): void {}
		focus(): void {}
	},
}));
vi.mock('@xterm/addon-fit', () => ({FitAddon: class { fit(): void {} }}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('@/composables/useWebSocket', () => ({useWebSocket: () => ({client: h.client})}));
vi.mock('@/composables/useProject', () => ({useProject: () => ({currentProject: h.project})}));
vi.mock('@/composables/useTheme', () => ({useTheme: () => ({themeVersion: h.themeVersion})}));
vi.mock('@/composables/useNotify', () => ({useNotify: () => ({error: (m: string) => h.notifyError(m)})}));

function fakeClient(ptyId: string): IFakeClient {
	const
		events = new Set<(e: IWsEvent) => void>(),
		reconnects = new Set<() => void>();

	return {
		call: vi.fn(async (command: ENetworkCommand) => command === ENetworkCommand.PtySpawn ? {pty_id: ptyId} : undefined),
		onEvent: cb => { events.add(cb); return () => { events.delete(cb); }; },
		onReconnect: cb => { reconnects.add(cb); return () => { reconnects.delete(cb); }; },
		emit: e => events.forEach(cb => cb(e)),
		close: () => {},
	};
}

const commandsOf = (client: IFakeClient) => client.call.mock.calls.map(([command]) => command);

async function load() {
	vi.resetModules();
	h.client = ref(null);
	h.project = ref({id: 'p1', path: '/repo'});
	h.themeVersion = ref(0);
	h.notifyError = vi.fn();
	h.typed = null;
	vi.stubGlobal('document', {createElement: () => ({className: ''}), documentElement: {}});
	vi.stubGlobal('getComputedStyle', () => ({getPropertyValue: () => ''}));

	const {useTerminal} = await import('./useTerminal');

	return useTerminal();
}

describe('useTerminal', () => {
	let terminal: Awaited<ReturnType<typeof load>>;

	beforeEach(async () => { terminal = await load(); });

	it('a replaced connection ends the terminal, and restart spawns over the new one', async () => {
		const first = fakeClient('a1'), second = fakeClient('b1');

		h.client.value = first;
		await terminal.open();
		expect(terminal.state.value).toBe('open');

		h.client.value = second;
		expect(terminal.state.value).toBe('exited');
		expect(terminal.exitMessage.value).toBe('Terminal closed (connection was replaced)');

		h.typed?.('x');
		expect(commandsOf(first)).not.toContain(ENetworkCommand.PtyWrite);
		expect(commandsOf(second)).not.toContain(ENetworkCommand.PtyWrite);

		await terminal.restart();
		expect(terminal.state.value).toBe('open');
		expect(commandsOf(second)).toContain(ENetworkCommand.PtySpawn);

		h.typed?.('y');
		expect(second.call).toHaveBeenCalledWith(ENetworkCommand.PtyWrite, {pty_id: 'b1', data: 'eQ=='});
		expect(commandsOf(first)).not.toContain(ENetworkCommand.PtyWrite);
	});

	it('a late frame of the replaced connection does not reach the new session', async () => {
		const first = fakeClient('a1'), second = fakeClient('b1');

		h.client.value = first;
		await terminal.open();
		h.client.value = second;
		first.emit({type: 'event', event: 'ptyExit', ptyId: 'a1', code: null});

		expect(terminal.exitMessage.value).toBe('Terminal closed (connection was replaced)');
	});

	it('switching to another project closes the terminal', async () => {
		h.client.value = fakeClient('a1');
		await terminal.open();
		h.project.value = {id: 'p2', path: '/other'};
		await nextTick();

		expect(terminal.state.value).toBe('closed');
	});

	it('toggle from exited closes the panel instead of restarting', async () => {
		const client = fakeClient('a1');

		h.client.value = client;
		await terminal.open();
		client.emit({type: 'event', event: 'ptyExit', ptyId: 'a1', code: 0});
		expect(terminal.state.value).toBe('exited');

		await terminal.toggle();

		expect(terminal.state.value).toBe('closed');
		expect(commandsOf(client).filter(c => c === ENetworkCommand.PtySpawn)).toHaveLength(1);
	});

	it('explains a backend that predates the terminal', async () => {
		const client = fakeClient('a1');

		client.call.mockRejectedValueOnce(new Error('Unknown command: ptySpawn'));
		h.client.value = client;
		await terminal.open();

		expect(h.notifyError).toHaveBeenCalledWith(TERMINAL_UNAVAILABLE_MESSAGE);
		expect(terminal.state.value).toBe('closed');
	});
});
