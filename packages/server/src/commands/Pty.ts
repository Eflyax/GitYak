import {existsSync} from 'node:fs';
import {isAbsolute, resolve} from 'node:path';
import {isPtyStrippedEnv} from '@git-yak/protocol';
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
	closed: boolean;
}

// Upper bound on waiting for the terminal's `exit` callback (it fires after the last output
// has been delivered) once the process has exited. Closing the terminal ourselves may
// suppress that callback, so the wait must not be unbounded.
const DRAIN_MS = 500;

// pty_id -> session, per socket. A socket's PTYs never outlive it (see stop).
const sessions = new WeakMap<object, Map<string, IPtySession>>();

// The terminal is a full shell for anyone holding the server token, so it is opt-in.
export function isEnabled(
	env: Record<string, string | undefined> = process.env,
	platform: string = process.platform,
): {ok: true} | {ok: false; message: string} {
	if (env[ENABLED_ENV] !== '1') {
		return {ok: false, message: `Terminal is not enabled on this server (start it with ${ENABLED_ENV}=1)`};
	}

	if (platform === 'win32') {
		return {ok: false, message: 'Terminal is not available on this server'};
	}

	return {ok: true};
}

/** The shell's environment: the server's own, minus its settings (token, port), plus the terminal type. */
export function shellEnv(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
	const kept = Object.fromEntries(Object.entries(env).filter(([name]) => !isPtyStrippedEnv(name)));

	return {...kept, TERM: TERM_NAME, COLORTERM: 'truecolor'};
}

function fail(ws: ISocket, requestId: unknown, message: string): void {
	ws.send(JSON.stringify({requestId, status: 'error', message}));
}

function dimension(value: unknown, fallback: number): number {
	return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 1000 ? value : fallback;
}

// A session that was killed but has not reported its exit yet counts as gone: its terminal
// is closed, so write and resize must not touch it.
function lookup(ws: object, data: IWsRequest): IPtySession | undefined {
	const ptyId = data['pty_id'];
	const session = typeof ptyId === 'string' ? sessions.get(ws)?.get(ptyId) : undefined;

	return session && !session.closed ? session : undefined;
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

	let proc: ReturnType<typeof Bun.spawn> | undefined;

	try {
		let map = sessions.get(ws);

		if (!map) {
			map = new Map();
			sessions.set(ws, map);
		}

		const registry = map;
		let drained!: () => void;
		const drain = new Promise<void>(res => { drained = res; });

		proc = Bun.spawn([shell, '-l'], {
			cwd: root,
			env: shellEnv(),
			terminal: {
				cols: dimension(data['cols'], DEFAULT_COLS),
				rows: dimension(data['rows'], DEFAULT_ROWS),
				name: TERM_NAME,
				data: (_terminal, bytes) => {
					// Nothing may follow ptyExit, so output of an unregistered session is dropped.
					if (registry.has(ptyId)) {
						ws.send(JSON.stringify({type: 'event', event: 'ptyData', ptyId, data: Buffer.from(bytes).toString('base64')}));
					}
				},
				// Observed on Bun 1.3.10: this fires after the last `data` chunk and before
				// `exited` resolves, so waiting for it (bounded) keeps trailing output ahead of ptyExit.
				exit: () => drained(),
			},
		});

		const terminal = proc.terminal;

		if (!terminal) {
			throw new Error('Failed to allocate a terminal');
		}

		registry.set(ptyId, {proc, terminal, closed: false});

		// The real exit code comes from `exited`; the terminal's own `exit` callback only
		// reports the PTY stream state.
		void proc.exited.then(async code => {
			await Promise.race([drain, Bun.sleep(DRAIN_MS)]);

			try {
				ws.send(JSON.stringify({type: 'event', event: 'ptyExit', ptyId, code}));
			}
			catch {
				// The socket is gone; there is nobody to tell.
			}
			finally {
				registry.delete(ptyId);
				terminal.close();
			}
		});
	}
	catch (e: unknown) {
		proc?.kill('SIGKILL');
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
	if (session.closed) {
		return;
	}

	session.closed = true;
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
