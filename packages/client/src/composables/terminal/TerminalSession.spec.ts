import {describe, it, expect, vi, beforeEach} from 'vitest';
import {ENetworkCommand} from '@git-yak/protocol';
import type {IWsEvent} from '@git-yak/protocol';
import {TerminalSession} from './TerminalSession';

function setup() {
	let eventCb: (e: IWsEvent) => void = () => {};
	let reconnectCb: () => void = () => {};
	let dataCb: (text: string) => void = () => {};
	let resizeCb: (size: {cols: number; rows: number}) => void = () => {};
	const
		unsubEvent = vi.fn(),
		unsubReconnect = vi.fn(),
		writes: Array<Array<number>> = [],
		surface = {
			cols: 80,
			rows: 24,
			write: vi.fn((bytes: Uint8Array) => { writes.push(Array.from(bytes)); }),
			clear: vi.fn(),
			focus: vi.fn(),
			onData: vi.fn((cb: typeof dataCb) => { dataCb = cb; }),
			onResize: vi.fn((cb: typeof resizeCb) => { resizeCb = cb; }),
		},
		transport = {
			call: vi.fn<(command: ENetworkCommand, payload: Record<string, unknown>) => Promise<unknown>>(
				async () => ({pty_id: 'p1'}),
			),
			onEvent: vi.fn((cb: typeof eventCb) => { eventCb = cb; return unsubEvent; }),
			onReconnect: vi.fn((cb: typeof reconnectCb) => { reconnectCb = cb; return unsubReconnect; }),
		},
		session = new TerminalSession(surface, transport);

	return {
		session, surface, transport, writes, unsubEvent, unsubReconnect,
		emit: (e: IWsEvent) => eventCb(e),
		reconnect: () => reconnectCb(),
		type: (t: string) => dataCb(t),
		resize: (s: {cols: number; rows: number}) => resizeCb(s),
	};
}

const data = (ptyId: string, bytes: Array<number>): IWsEvent => ({
	type: 'event', event: 'ptyData', ptyId, data: btoa(String.fromCharCode(...bytes)),
} as IWsEvent);
const exit = (ptyId: string, code: number | null): IWsEvent => ({type: 'event', event: 'ptyExit', ptyId, code} as IWsEvent);

describe('TerminalSession', () => {
	let t: ReturnType<typeof setup>;

	beforeEach(() => { t = setup(); });

	it('spawns with surface size and becomes open', async () => {
		await t.session.open('/repo');

		expect(t.transport.call).toHaveBeenCalledWith(ENetworkCommand.PtySpawn, {repo_path: '/repo', cols: 80, rows: 24});
		expect(t.session.state.value).toBe('open');
		expect(t.surface.focus).toHaveBeenCalled();
	});

	it('writes typed text as base64', async () => {
		await t.session.open('/repo');
		t.type('ls\n');

		expect(t.transport.call).toHaveBeenCalledWith(ENetworkCommand.PtyWrite, {pty_id: 'p1', data: 'bHMK'});
	});

	it('forwards resize', async () => {
		await t.session.open('/repo');
		t.resize({cols: 100, rows: 30});

		expect(t.transport.call).toHaveBeenCalledWith(ENetworkCommand.PtyResize, {pty_id: 'p1', cols: 100, rows: 30});
	});

	it('passes split UTF-8 frames through untouched and ignores foreign ptyId', async () => {
		await t.session.open('/repo');
		t.emit(data('p1', [0xC3]));
		t.emit(data('other', [1]));
		t.emit(data('p1', [0xA9]));

		expect(t.writes).toEqual([[0xC3], [0xA9]]);
	});

	it('ptyExit marks exited with message', async () => {
		await t.session.open('/repo');
		t.emit(exit('p1', 3));

		expect(t.session.state.value).toBe('exited');
		expect(t.session.exitCode.value).toBe(3);
		expect(t.session.exitMessage.value).toBe('Process exited with code 3');
	});

	it('ignores foreign ptyExit', async () => {
		await t.session.open('/repo');
		t.emit(exit('other', 1));

		expect(t.session.state.value).toBe('open');
	});

	it('close after exit sends no PtyKill', async () => {
		await t.session.open('/repo');
		t.emit(exit('p1', 0));
		await t.session.close();

		expect(t.transport.call).not.toHaveBeenCalledWith(ENetworkCommand.PtyKill, expect.anything());
		expect(t.session.state.value).toBe('closed');
	});

	it('close from open kills and unsubscribes', async () => {
		await t.session.open('/repo');
		await t.session.close();

		expect(t.transport.call).toHaveBeenCalledWith(ENetworkCommand.PtyKill, {pty_id: 'p1'});
		expect(t.unsubEvent).toHaveBeenCalled();
		expect(t.unsubReconnect).toHaveBeenCalled();
		expect(t.session.state.value).toBe('closed');
	});

	it('reconnect exits the session and stops writing', async () => {
		await t.session.open('/repo');
		t.reconnect();
		t.transport.call.mockClear();
		t.type('x');

		expect(t.session.state.value).toBe('exited');
		expect(t.session.exitMessage.value).toBe('Terminal closed (connection was lost)');
		expect(t.transport.call).not.toHaveBeenCalled();
	});

	it('minimize and restore toggle state; restore focuses', async () => {
		await t.session.open('/repo');
		t.surface.focus.mockClear();
		t.session.minimize();
		expect(t.session.state.value).toBe('minimized');
		t.session.restore();
		expect(t.session.state.value).toBe('open');
		expect(t.surface.focus).toHaveBeenCalledTimes(1);
	});

	it('restart after exit clears the surface and spawns again', async () => {
		await t.session.open('/repo');
		t.emit(exit('p1', 0));
		await t.session.restart('/repo');

		expect(t.surface.clear).toHaveBeenCalled();
		expect(t.transport.call.mock.calls.filter(([c]) => c === ENetworkCommand.PtySpawn)).toHaveLength(2);
		expect(t.session.state.value).toBe('open');
	});

	it('open rejects and stays closed when spawn fails', async () => {
		t.transport.call.mockRejectedValueOnce(new Error('nope'));

		await expect(t.session.open('/repo')).rejects.toThrow('nope');
		expect(t.session.state.value).toBe('closed');
	});

	it('ignores PtyWrite errors', async () => {
		await t.session.open('/repo');
		t.transport.call.mockRejectedValueOnce(new Error('gone'));

		expect(() => t.type('a')).not.toThrow();
		await Promise.resolve();
	});

	const spawnCalls = () => t.transport.call.mock.calls.filter(([c]) => c === ENetworkCommand.PtySpawn);

	it('dispose during a pending spawn kills the new pty and does not subscribe', async () => {
		let resolve: (v: unknown) => void = () => {};
		t.transport.call.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
		const opening = t.session.open('/repo');

		t.session.dispose();
		resolve({pty_id: 'late'});
		await opening;

		expect(t.transport.call).toHaveBeenCalledWith(ENetworkCommand.PtyKill, {pty_id: 'late'});
		expect(t.transport.onEvent).not.toHaveBeenCalled();
		expect(t.session.state.value).toBe('closed');
	});

	it('open twice while pending spawns once, and data is written once', async () => {
		let resolve: (v: unknown) => void = () => {};
		t.transport.call.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
		const first = t.session.open('/repo'), second = t.session.open('/repo');

		resolve({pty_id: 'p1'});
		await Promise.all([first, second]);
		t.emit(data('p1', [65]));

		expect(spawnCalls()).toHaveLength(1);
		expect(t.transport.onEvent).toHaveBeenCalledTimes(1);
		expect(t.writes).toEqual([[65]]);
	});

	it('open while open does not spawn again', async () => {
		await t.session.open('/repo');
		await t.session.open('/repo');

		expect(spawnCalls()).toHaveLength(1);
	});

	it('restart while open is a no-op', async () => {
		await t.session.open('/repo');
		await t.session.restart('/repo');

		expect(spawnCalls()).toHaveLength(1);
		expect(t.surface.clear).not.toHaveBeenCalled();
		expect(t.session.state.value).toBe('open');
	});

	it('ptyExit with null code says it was a signal', async () => {
		await t.session.open('/repo');
		t.emit(exit('p1', null));

		expect(t.session.exitMessage.value).toBe('Process ended by a signal');
	});
});
