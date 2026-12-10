import {describe, expect, it, vi} from 'vitest';
import {isEnabled, kill, shellEnv, spawn, stop} from './Pty';

function fakeWs() {
	return {send: vi.fn<(msg: string) => void>()};
}

describe('isEnabled', () => {
	it('refuses without the flag', () => {
		expect(isEnabled({}, 'darwin')).toEqual({ok: false, message: 'Terminal is not enabled on this server (start it with GITYAK_TERMINAL=1)'});
	});

	it('refuses on Windows even with the flag', () => {
		expect(isEnabled({GITYAK_TERMINAL: '1'}, 'win32')).toEqual({ok: false, message: 'Terminal is not available on this server'});
	});

	it('allows POSIX with the flag', () => {
		expect(isEnabled({GITYAK_TERMINAL: '1'}, 'linux')).toEqual({ok: true});
	});
});

describe('shellEnv', () => {
	it('drops the server settings and keeps the user environment', () => {
		const env = shellEnv({
			PORT: '3000', ONESHOT: '1', GITYAK_TOKEN: 'secret', GITYAK_TERMINAL: '1', GITYAK_HOST: '0.0.0.0',
			GITYAK_ALLOWED_ORIGINS: '*', SSH_AUTH_SOCK: '/agent', HOME: '/home/u', PATH: '/bin', TERM: 'dumb',
		});

		expect(env).toEqual({SSH_AUTH_SOCK: '/agent', HOME: '/home/u', PATH: '/bin', TERM: 'xterm-256color', COLORTERM: 'truecolor'});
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
		expect(JSON.parse(ws.send.mock.calls[0]![0])).toEqual({requestId: 'r1', status: 'error', message: 'Terminal is not enabled on this server (start it with GITYAK_TERMINAL=1)'});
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
