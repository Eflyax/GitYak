import {describe, expect, it} from 'vitest';
import {gzipSync} from 'node:zlib';
import {decodeLog, loadLog, logFiles} from './statsLogs';

const file = (name: string): {name: string; type: string} => ({name, type: 'file'});

describe('logFiles', () => {
	it('lists one log, oldest month first', () => {
		const listing = [
			file('ping.log'),
			file('downloads.log'),
			file('ping.log.10.gz'),
			file('ping.log.2.gz'),
			file('ping.log.1'),
			file('downloads.log.1'),
		];

		expect(logFiles(listing, 'ping')).toEqual(['ping.log.10.gz', 'ping.log.2.gz', 'ping.log.1', 'ping.log']);
		expect(logFiles(listing, 'downloads')).toEqual(['downloads.log.1', 'downloads.log']);
	});

	it('skips folders and other files', () => {
		const listing = [
			{name: 'ping.log', type: 'directory'},
			file('ping.log.bak'),
			file('ping.logx'),
			file('other.log'),
		];

		expect(logFiles(listing, 'ping')).toEqual([]);
	});
});

describe('decodeLog', () => {
	const text = 'line one\nline two\n';
	const bytes = (data: Uint8Array): ArrayBuffer => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;

	it('reads a plain log', async () => {
		expect(await decodeLog('ping.log', bytes(new TextEncoder().encode(text)))).toBe(text);
	});

	it('unpacks a rotated gzipped log', async () => {
		expect(await decodeLog('ping.log.2.gz', bytes(gzipSync(text)))).toBe(text);
	});
});

describe('loadLog', () => {
	it('joins every month of one log', async () => {
		const files: Record<string, string> = {
			'/stats/logs/': JSON.stringify([file('ping.log'), file('ping.log.1'), file('downloads.log')]),
			'/stats/logs/ping.log.1': 'old',
			'/stats/logs/ping.log': 'new\n',
		};
		const fakeFetch = (async (url: string) => files[url] === undefined
			? new Response('', {status: 404})
			: new Response(files[url])) as unknown as typeof fetch;

		expect(await loadLog('ping', fakeFetch)).toBe('old\nnew\n');
	});

	it('fails on a refused request', async () => {
		const fakeFetch = (async () => new Response('', {status: 401, statusText: 'Unauthorized'})) as unknown as typeof fetch;

		await expect(loadLog('ping', fakeFetch)).rejects.toThrow('401');
	});
});
