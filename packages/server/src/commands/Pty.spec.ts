import {describe, expect, it, vi} from 'vitest';
import {isEnabled, kill, spawn, stop} from './Pty';

function fakeWs() {
	return {send: vi.fn<(msg: string) => void>()};
}

describe('isEnabled', () => {
	it('refuses without the flag', () => {
		expect(isEnabled({}, 'darwin')).toEqual({ok: false, message: 'Terminal is not enabled on this server'});
	});

	it('refuses on Windows even with the flag', () => {
		expect(isEnabled({GITYAK_TERMINAL: '1'}, 'win32')).toEqual({ok: false, message: 'Terminal is not available on this server'});
	});

	it('allows POSIX with the flag', () => {
		expect(isEnabled({GITYAK_TERMINAL: '1'}, 'linux')).toEqual({ok: true});
	});
});

describe('Pty without the flag', () => {
	it('spawn answers with an error and starts nothing', () => {
		const ws = fakeWs();
		const saved = process.env['GITYAK_TERMINAL'];

		delete process.env['GITYAK_TERMINAL'];

		try {
			spawn(ws, {requestId: 'r1', command: 'ptySpawn' as never, repo_path: '/tmp', cols: 80, rows: 24});
		}
		finally {
			if (saved !== undefined) {
				process.env['GITYAK_TERMINAL'] = saved;
			}
		}

		expect(ws.send).toHaveBeenCalledTimes(1);
		expect(JSON.parse(ws.send.mock.calls[0]![0])).toEqual({requestId: 'r1', status: 'error', message: 'Terminal is not enabled on this server'});
	});

	it('kill of an unknown pty_id succeeds and stop is a no-op', () => {
		const ws = fakeWs();

		kill(ws, {requestId: 'r2', command: 'ptyKill' as never, pty_id: 'nope'});
		stop(ws);
		stop(ws);

		expect(ws.send).toHaveBeenCalledTimes(1);
		expect(JSON.parse(ws.send.mock.calls[0]![0])).toEqual({requestId: 'r2', status: 'success'});
	});
});
