import {existsSync} from 'node:fs';
import {isAbsolute, resolve} from 'node:path';
import type {IWsRequest} from '@git-yak/protocol';

export const ENABLED_ENV = 'GITYAK_TERMINAL';

const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
const TERM_NAME = 'xterm-256color';

interface ISocket {
	send: (msg: string) => void;
}

interface IPtySession {
	proc: ReturnType<typeof Bun.spawn>;
	terminal: Bun.Terminal;
}

// pty_id -> session, per socket. A socket's PTYs never outlive it (see stop).
const sessions = new WeakMap<object, Map<string, IPtySession>>();

// The terminal is a full shell for anyone holding the server token, so it is opt-in.
export function isEnabled(
	env: Record<string, string | undefined> = process.env,
	platform: string = process.platform,
): {ok: true} | {ok: false; message: string} {
	if (env[ENABLED_ENV] !== '1') {
		return {ok: false, message: 'Terminal is not enabled on this server'};
	}

	if (platform === 'win32') {
		return {ok: false, message: 'Terminal is not available on this server'};
	}

	return {ok: true};
}

function fail(ws: ISocket, requestId: unknown, message: string): void {
	ws.send(JSON.stringify({requestId, status: 'error', message}));
}

function dimension(value: unknown, fallback: number): number {
	return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 1000 ? value : fallback;
}

function lookup(ws: object, data: IWsRequest): IPtySession | undefined {
	const ptyId = data['pty_id'];

	return typeof ptyId === 'string' ? sessions.get(ws)?.get(ptyId) : undefined;
}

export function spawn(ws: ISocket, data: IWsRequest): void {
	const {requestId} = data;
	const enabled = isEnabled();

	if (!enabled.ok) {
		fail(ws, requestId, enabled.message);

		return;
	}

	const repoPath = data['repo_path'];

	if (typeof repoPath !== 'string' || !repoPath) {
		fail(ws, requestId, 'repo_path must be a non-empty string');

		return;
	}

	const root = isAbsolute(repoPath) ? repoPath : resolve(repoPath);

	if (!existsSync(root)) {
		fail(ws, requestId, `Repository path does not exist: ${root}`);

		return;
	}

	const ptyId = crypto.randomUUID();
	const shell = process.env['SHELL'] || '/bin/sh';

	try {
		const proc = Bun.spawn([shell, '-l'], {
			cwd: root,
			env: {...process.env, TERM: TERM_NAME, COLORTERM: 'truecolor'},
			terminal: {
				cols: dimension(data['cols'], DEFAULT_COLS),
				rows: dimension(data['rows'], DEFAULT_ROWS),
				name: TERM_NAME,
				data: (_terminal, bytes) => {
					ws.send(JSON.stringify({type: 'event', event: 'ptyData', ptyId, data: Buffer.from(bytes).toString('base64')}));
				},
			},
		});

		let map = sessions.get(ws);

		if (!map) {
			map = new Map();
			sessions.set(ws, map);
		}

		const terminal = proc.terminal!;

		map.set(ptyId, {proc, terminal});

		// The real exit code comes from `exited`; the terminal's own `exit` callback only
		// reports the PTY stream state.
		void proc.exited.then(code => {
			ws.send(JSON.stringify({type: 'event', event: 'ptyExit', ptyId, code}));
			terminal.close();
			sessions.get(ws)?.delete(ptyId);
		});
	}
	catch (e: unknown) {
		fail(ws, requestId, e instanceof Error ? e.message : 'Failed to start terminal');

		return;
	}

	ws.send(JSON.stringify({requestId, status: 'success', data: {pty_id: ptyId}}));
}

export function write(ws: ISocket, data: IWsRequest): void {
	const input = data['data'];

	if (typeof input !== 'string') {
		fail(ws, data.requestId, 'data must be a base64 string');

		return;
	}

	lookup(ws, data)?.terminal.write(Buffer.from(input, 'base64'));
	ws.send(JSON.stringify({requestId: data.requestId, status: 'success'}));
}

export function resize(ws: ISocket, data: IWsRequest): void {
	const session = lookup(ws, data);

	if (session) {
		session.terminal.resize(dimension(data['cols'], DEFAULT_COLS), dimension(data['rows'], DEFAULT_ROWS));
	}

	ws.send(JSON.stringify({requestId: data.requestId, status: 'success'}));
}

function end(session: IPtySession): void {
	session.terminal.close();
	session.proc.kill('SIGHUP');
}

export function kill(ws: ISocket, data: IWsRequest): void {
	const session = lookup(ws, data);

	if (session) {
		end(session);
	}

	ws.send(JSON.stringify({requestId: data.requestId, status: 'success'}));
}

export function stop(ws: object): void {
	const map = sessions.get(ws);

	if (!map) {
		return;
	}

	[...map.values()].forEach(end);
}
