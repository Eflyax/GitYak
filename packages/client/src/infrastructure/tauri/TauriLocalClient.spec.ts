import {beforeEach, describe, expect, it, vi} from 'vitest';
import {ENetworkCommand} from '@git-yak/protocol';
import type {IWsEvent} from '@git-yak/protocol';
import {TauriLocalClient} from './TauriLocalClient';

// A stand-in for the Tauri IPC: invoke fails as it does outside Tauri unless a test says
// otherwise, and every Channel is kept so a test can play the Rust side of it.
const tauri = vi.hoisted(() => ({
	invoke: vi.fn(),
	channels: [] as Array<{onmessage: (message: unknown) => void}>,
}));

vi.mock('@tauri-apps/api/core', () => ({
	invoke: (...args: Array<unknown>) => tauri.invoke(...args),
	Channel: class {
		onmessage: (message: unknown) => void;

		constructor(onmessage: (message: unknown) => void) {
			this.onmessage = onmessage;
			tauri.channels.push(this);
		}
	},
}));

beforeEach(() => {
	tauri.invoke.mockReset();
	tauri.invoke.mockRejectedValue(new Error('invoke is not available outside Tauri'));
	tauri.channels.length = 0;
});

// TauriLocalClient is the third implementation of ITransportClient, alongside the Bun server
// and the Rust worker, and the only one the e2e suite (which runs in web mode) cannot reach.
// A command added to the protocol and to "both backends" but not here fails in the shipped
// desktop app only - so its coverage is pinned by a test instead.
const HANDLED = [
	ENetworkCommand.GitCall,
	ENetworkCommand.GitRebase,
	ENetworkCommand.ReadFile,
	ENetworkCommand.WriteFile,
	ENetworkCommand.BrowseFiles,
	ENetworkCommand.WatchRepo,
	ENetworkCommand.UnwatchRepo,
	ENetworkCommand.PtySpawn,
	ENetworkCommand.PtyWrite,
	ENetworkCommand.PtyResize,
	ENetworkCommand.PtyKill,
];

// Deliberately not handled: the agent socket and heartbeat are SSH-tunnel concerns.
const UNHANDLED = [
	ENetworkCommand.SshAgentInit,
	ENetworkCommand.Heartbeat,
];

async function messageOf(command: ENetworkCommand, payload: Record<string, unknown> = {}): Promise<string> {
	try {
		await new TauriLocalClient().call(command, payload);
	}
	catch (e: unknown) {
		return e instanceof Error ? e.message : String(e);
	}

	return '';
}

describe('TauriLocalClient command coverage', () => {
	it.each(HANDLED)('handles %s', async command => {
		// Outside Tauri the underlying invoke/shell call fails - what matters is that the
		// switch recognised the command instead of falling through to its default arm.
		expect(await messageOf(command)).not.toMatch(/^Unknown command:/);
	});

	it.each(UNHANDLED)('reports %s as unhandled', async command => {
		expect(await messageOf(command)).toBe(`Unknown command: ${command}`);
	});
});

describe('TauriLocalClient gitRebase validation', () => {
	it('enumerates the action', async () => {
		expect(await messageOf(ENetworkCommand.GitRebase, {repo_path: '/repo', action: 'abort'}))
			.toBe('Unknown rebase action: abort');
	});

	it('refuses an upstream that starts with "-"', async () => {
		expect(await messageOf(ENetworkCommand.GitRebase, {
			repo_path: '/repo',
			action: 'start',
			upstream: '--exec=touch /tmp/pwned',
			todo_path: '.git/gityak-rebase-todo',
		})).toBe('upstream must not start with "-"');
	});

	it('refuses a todo path with a single quote or one that escapes the repository', async () => {
		expect(await messageOf(ENetworkCommand.GitRebase, {
			repo_path: '/repo',
			action: 'start',
			upstream: 'main',
			todo_path: '.git/x\';touch /tmp/pwned;\'',
		})).toBe('todo_path must not contain a single quote');

		expect(await messageOf(ENetworkCommand.GitRebase, {
			repo_path: '/repo',
			action: 'start',
			upstream: 'main',
			todo_path: '../../etc/passwd',
		})).toBe('Access denied: todo path outside repository: /etc/passwd');
	});
});

describe('TauriLocalClient events', () => {
	it('watches the repository and hands every change to every listener as an event frame', async () => {
		tauri.invoke.mockResolvedValue(null);
		const
			client = new TauriLocalClient(),
			first: Array<IWsEvent> = [],
			second: Array<IWsEvent> = [];

		client.onEvent(event => first.push(event));
		const off = client.onEvent(event => second.push(event));

		await client.call(ENetworkCommand.WatchRepo, {repo_path: '/repo'});

		expect(tauri.invoke).toHaveBeenCalledWith('watch_repo', {repoPath: '/repo', onEvent: tauri.channels[0]});
		tauri.channels[0].onmessage({event: 'repoChanged', paths: ['/repo/.git/HEAD']});
		off();
		tauri.channels[0].onmessage({event: 'repoChanged', paths: []});

		expect(first).toEqual([
			{type: 'event', event: 'repoChanged', paths: ['/repo/.git/HEAD']},
			{type: 'event', event: 'repoChanged', paths: []},
		]);
		expect(second).toEqual([{type: 'event', event: 'repoChanged', paths: ['/repo/.git/HEAD']}]);
	});

	it('spawns a terminal and streams its output and exit', async () => {
		tauri.invoke.mockResolvedValue('pty-1');
		const
			client = new TauriLocalClient(),
			events: Array<IWsEvent> = [];

		client.onEvent(event => events.push(event));

		expect(await client.call(ENetworkCommand.PtySpawn, {repo_path: '/repo', cols: 100, rows: 30}))
			.toEqual({pty_id: 'pty-1'});
		expect(tauri.invoke).toHaveBeenCalledWith('pty_spawn', {
			repoPath: '/repo',
			cols: 100,
			rows: 30,
			onEvent: tauri.channels[0],
		});

		tauri.channels[0].onmessage({event: 'ptyData', ptyId: 'pty-1', data: 'aGk='});
		tauri.channels[0].onmessage({event: 'ptyExit', ptyId: 'pty-1', code: 0});

		expect(events).toEqual([
			{type: 'event', event: 'ptyData', ptyId: 'pty-1', data: 'aGk='},
			{type: 'event', event: 'ptyExit', ptyId: 'pty-1', code: 0},
		]);
	});

	it('maps terminal input, resize and kill to their commands', async () => {
		tauri.invoke.mockResolvedValue(null);
		const client = new TauriLocalClient();

		await client.call(ENetworkCommand.PtyWrite, {pty_id: 'pty-1', data: 'bHMK'});
		await client.call(ENetworkCommand.PtyResize, {pty_id: 'pty-1', cols: 120, rows: 40});
		await client.call(ENetworkCommand.PtyKill, {pty_id: 'pty-1'});

		expect(tauri.invoke.mock.calls).toEqual([
			['pty_write', {ptyId: 'pty-1', data: 'bHMK'}],
			['pty_resize', {ptyId: 'pty-1', cols: 120, rows: 40}],
			['pty_kill', {ptyId: 'pty-1'}],
		]);
	});

	it('sends writes to one pty one at a time, in order', async () => {
		const pending: Array<() => void> = [];

		tauri.invoke.mockImplementation(() => new Promise<void>(resolve => pending.push(resolve)));
		const
			client = new TauriLocalClient(),
			first = client.call(ENetworkCommand.PtyWrite, {pty_id: 'pty-1', data: 'YQ=='}),
			second = client.call(ENetworkCommand.PtyWrite, {pty_id: 'pty-1', data: 'Yg=='});

		await vi.waitFor(() => expect(tauri.invoke).toHaveBeenCalledTimes(1));
		expect(tauri.invoke).toHaveBeenLastCalledWith('pty_write', {ptyId: 'pty-1', data: 'YQ=='});

		pending[0]();
		await vi.waitFor(() => expect(tauri.invoke).toHaveBeenCalledTimes(2));
		expect(tauri.invoke).toHaveBeenLastCalledWith('pty_write', {ptyId: 'pty-1', data: 'Yg=='});

		pending[1]();
		await Promise.all([first, second]);
	});

	it('a failed write does not stop the ones queued behind it', async () => {
		tauri.invoke.mockRejectedValueOnce(new Error('gone')).mockResolvedValue(null);
		const client = new TauriLocalClient();

		await expect(client.call(ENetworkCommand.PtyWrite, {pty_id: 'pty-1', data: 'YQ=='})).rejects.toThrow('gone');
		await client.call(ENetworkCommand.PtyWrite, {pty_id: 'pty-1', data: 'Yg=='});

		expect(tauri.invoke).toHaveBeenLastCalledWith('pty_write', {ptyId: 'pty-1', data: 'Yg=='});
	});

	it('close() ends the terminals and the watch it started', async () => {
		const client = new TauriLocalClient();

		tauri.invoke.mockResolvedValueOnce('pty-1').mockResolvedValueOnce(7).mockResolvedValue(null);
		await client.call(ENetworkCommand.PtySpawn, {repo_path: '/repo', cols: 80, rows: 24});
		await client.call(ENetworkCommand.WatchRepo, {repo_path: '/repo'});
		tauri.invoke.mockClear();

		client.close();

		await vi.waitFor(() => expect(tauri.invoke).toHaveBeenCalledTimes(2));
		expect(tauri.invoke).toHaveBeenCalledWith('pty_kill', {ptyId: 'pty-1'});
		expect(tauri.invoke).toHaveBeenCalledWith('unwatch_repo', {watchId: 7});
	});

	it('close() leaves alone a terminal that has exited and a watch it already stopped', async () => {
		const client = new TauriLocalClient();

		tauri.invoke.mockResolvedValueOnce('pty-1').mockResolvedValueOnce(7).mockResolvedValue(null);
		await client.call(ENetworkCommand.PtySpawn, {repo_path: '/repo', cols: 80, rows: 24});
		await client.call(ENetworkCommand.WatchRepo, {repo_path: '/repo'});
		tauri.channels[0].onmessage({event: 'ptyExit', ptyId: 'pty-1', code: 0});
		await client.call(ENetworkCommand.UnwatchRepo, {});
		expect(tauri.invoke).toHaveBeenLastCalledWith('unwatch_repo', {watchId: 7});
		tauri.invoke.mockClear();

		client.close();
		await Promise.resolve();

		expect(tauri.invoke).not.toHaveBeenCalled();
	});

	it('ends a terminal whose spawn finishes after close()', async () => {
		let finishSpawn: (ptyId: string) => void = () => undefined;

		tauri.invoke.mockImplementationOnce(() => new Promise(resolve => {
			finishSpawn = resolve;
		})).mockResolvedValue(null);
		const
			client = new TauriLocalClient(),
			spawned = client.call(ENetworkCommand.PtySpawn, {repo_path: '/repo', cols: 80, rows: 24});

		client.close();
		finishSpawn('pty-late');
		await spawned;

		expect(tauri.invoke).toHaveBeenLastCalledWith('pty_kill', {ptyId: 'pty-late'});
	});

	it('never reports a reconnect: there is no connection to drop', () => {
		const off = new TauriLocalClient().onReconnect(() => {
			throw new Error('unexpected reconnect');
		});

		expect(off).toBeTypeOf('function');
		off();
	});
});
