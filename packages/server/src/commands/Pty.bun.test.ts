// Live-shell tests: they need Bun.spawn, which vitest (node) lacks. Run with
// `bun test packages/server/src/commands/Pty.bun.test.ts`. The `.test.ts` suffix keeps
// vitest's `*.spec.ts` include from picking this file up.
import {afterAll, beforeAll, describe, expect, it} from 'bun:test';
import {tmpdir} from 'node:os';
import {spawn, stop, write, resize, kill} from './Pty';

type Frame = Record<string, unknown>;

function fakeWs() {
	const frames: Array<Frame> = [];

	return {frames, send: (msg: string) => { frames.push(JSON.parse(msg)); }};
}

async function waitFor(ws: {frames: Array<Frame>}, pred: (f: Frame) => boolean, ms = 5000): Promise<Frame> {
	const end = Date.now() + ms;

	while (Date.now() < end) {
		const found = ws.frames.find(pred);

		if (found) {
			return found;
		}

		await Bun.sleep(20);
	}

	throw new Error('timeout; frames: ' + JSON.stringify(ws.frames).slice(0, 500));
}

const b64 = (s: string) => Buffer.from(s).toString('base64');
const req = (command: string, extra: Frame = {}) => ({requestId: 'r', command, ...extra}) as never;

describe.skipIf(process.platform === 'win32')('Pty live shell', () => {
	const saved = process.env['GITYAK_TERMINAL'];

	beforeAll(() => { process.env['GITYAK_TERMINAL'] = '1'; });
	afterAll(() => {
		if (saved === undefined) {
			delete process.env['GITYAK_TERMINAL'];
		}
		else {
			process.env['GITYAK_TERMINAL'] = saved;
		}
	});

	it('spawns, echoes, resizes and exits with code 0', async () => {
		const ws = fakeWs();

		spawn(ws, req('ptySpawn', {repo_path: tmpdir(), cols: 80, rows: 24}));

		const first = ws.frames[0] as {status: string; data: {pty_id: string}};

		expect(first.status).toBe('success');
		expect(typeof first.data.pty_id).toBe('string');

		const ptyId = first.data.pty_id;

		write(ws, req('ptyWrite', {pty_id: ptyId, data: b64('echo gityak-ok\n')}));
		await waitFor(ws, f => f['event'] === 'ptyData' && Buffer.from(f['data'] as string, 'base64').toString().includes('gityak-ok'));

		resize(ws, req('ptyResize', {pty_id: ptyId, cols: 100, rows: 30}));
		write(ws, req('ptyWrite', {pty_id: ptyId, data: b64('exit\n')}));

		const exit = await waitFor(ws, f => f['event'] === 'ptyExit');

		expect(exit['code']).toBe(0);
		expect(exit['ptyId']).toBe(ptyId);
		await Bun.sleep(100);
		expect(ws.frames.filter(f => f['event'] === 'ptyExit')).toHaveLength(1);
	});

	it('stop kills every pty of the socket and is safe twice', async () => {
		const ws = fakeWs();

		spawn(ws, req('ptySpawn', {repo_path: tmpdir(), cols: 80, rows: 24}));
		spawn(ws, req('ptySpawn', {repo_path: tmpdir(), cols: 80, rows: 24}));
		stop(ws);
		await waitFor(ws, () => ws.frames.filter(f => f['event'] === 'ptyExit').length === 2);

		const before = ws.frames.length;

		stop(ws);
		await Bun.sleep(100);
		expect(ws.frames).toHaveLength(before);
		expect(ws.frames.filter(f => f['event'] === 'ptyExit')).toHaveLength(2);
	});

	it('delivers trailing output before ptyExit', async () => {
		const ws = fakeWs();

		spawn(ws, req('ptySpawn', {repo_path: tmpdir(), cols: 80, rows: 24}));

		const ptyId = (ws.frames[0] as {data: {pty_id: string}}).data.pty_id;

		write(ws, req('ptyWrite', {pty_id: ptyId, data: b64('echo last-line-marker; exit\n')}));
		await waitFor(ws, f => f['event'] === 'ptyExit');
		await Bun.sleep(100);

		const exitAt = ws.frames.findIndex(f => f['event'] === 'ptyExit');
		const lastAt = ws.frames.findIndex(f => f['event'] === 'ptyData'
			&& Buffer.from(f['data'] as string, 'base64').toString().includes('last-line-marker'));

		expect(lastAt).toBeGreaterThan(-1);
		expect(lastAt).toBeLessThan(exitAt);
		expect(ws.frames.slice(exitAt + 1).filter(f => f['event'] === 'ptyData')).toHaveLength(0);
	});

	it('write and resize right after kill succeed without throwing', async () => {
		const ws = fakeWs();

		spawn(ws, req('ptySpawn', {repo_path: tmpdir(), cols: 80, rows: 24}));

		const ptyId = (ws.frames[0] as {data: {pty_id: string}}).data.pty_id;

		kill(ws, req('ptyKill', {pty_id: ptyId}));
		write(ws, req('ptyWrite', {pty_id: ptyId, data: b64('x')}));
		resize(ws, req('ptyResize', {pty_id: ptyId, cols: 90, rows: 20}));

		expect(ws.frames.slice(1).map(f => f['status'])).toEqual(['success', 'success', 'success']);
		await waitFor(ws, f => f['event'] === 'ptyExit');
	});

	it('a throwing send does not leak the session or reject unhandled', async () => {
		let dead = false;
		const ws = {frames: [] as Array<Frame>, send(msg: string) {
			if (dead) {
				throw new Error('closed');
			}

			this.frames.push(JSON.parse(msg));
		}};

		spawn(ws, req('ptySpawn', {repo_path: tmpdir(), cols: 80, rows: 24}));
		dead = true;
		stop(ws);
		await Bun.sleep(700);
		stop(ws);
	});

	it('kill ends one pty, a second kill is still success', async () => {
		const ws = fakeWs();

		spawn(ws, req('ptySpawn', {repo_path: tmpdir(), cols: 80, rows: 24}));

		const ptyId = (ws.frames[0] as {data: {pty_id: string}}).data.pty_id;

		kill(ws, req('ptyKill', {pty_id: ptyId}));
		await waitFor(ws, f => f['event'] === 'ptyExit');
		kill(ws, req('ptyKill', {pty_id: ptyId}));
		expect(ws.frames.filter(f => f['status'] === 'success').length).toBeGreaterThanOrEqual(2);
	});

	it('keeps the server settings out of the shell', async () => {
		const saved = {PORT: process.env['PORT'], GITYAK_TOKEN: process.env['GITYAK_TOKEN']};
		const ws = fakeWs();

		process.env['PORT'] = '4321';
		process.env['GITYAK_TOKEN'] = 'secret';

		try {
			spawn(ws, req('ptySpawn', {repo_path: tmpdir(), cols: 80, rows: 24}));
		}
		finally {
			Object.entries(saved).forEach(([name, value]) => {
				if (value === undefined) {
					delete process.env[name];
				}
				else {
					process.env[name] = value;
				}
			});
		}

		const ptyId = (ws.frames[0] as {data: {pty_id: string}}).data.pty_id;
		const output = () => ws.frames
			.filter(f => f['event'] === 'ptyData')
			.map(f => Buffer.from(f['data'] as string, 'base64').toString())
			.join('');

		write(ws, req('ptyWrite', {pty_id: ptyId, data: b64('echo "env-probe port=[${PORT-unset}] token=[${GITYAK_TOKEN-unset}] terminal=[${GITYAK_TERMINAL-unset}]"; exit\n')}));
		await waitFor(ws, f => f['event'] === 'ptyExit');

		expect(output()).toContain('env-probe port=[unset] token=[unset] terminal=[unset]');
	});

	it('rejects a missing repo_path', () => {
		const ws = fakeWs();

		spawn(ws, req('ptySpawn', {repo_path: '/definitely/not/here', cols: 80, rows: 24}));
		expect(ws.frames[0]!['status']).toBe('error');
	});
});
