import {describe, expect, it} from 'vitest';
import {activeInstalls, byMonth, daysBefore, latestPerInstall, parsePing, parsePings} from './usageLog';

const A = '0b6f2c1e-7d4a-4f3b-9a51-2c8e6d1f0a93';
const B = '9e1d3c2b-4a5f-4e6d-8c7b-1a2b3c4d5e6f';

function line(time: string, id: string, version = '2.8.0', platform = 'macos-arm64'): string {
	return [time, id, version, platform].join('\t');
}

describe('parsePing', () => {
	it('reads a ping, its day in UTC', () => {
		expect(parsePing(line('2026-12-02T23:30:00-02:00', A))).toEqual({
			day: '2026-12-03', installId: A, version: '2.8.0', platform: 'macos-arm64',
		});
	});

	it('drops lines that are not a ping from the app', () => {
		expect(parsePing(line('2026-12-02T10:00:00+01:00', 'test'))).toBeNull();
		expect(parsePing(line('2026-12-02T10:00:00+01:00', A, '0'))).toBeNull();
		expect(parsePing(line('2026-12-02T10:00:00+01:00', A, '2.8.0', ''))).toBeNull();
		expect(parsePing('')).toBeNull();
	});
});

describe('usage counts', () => {
	const pings = parsePings([
		line('2026-11-20T10:00:00Z', A, '2.6.0'),
		line('2026-12-01T10:00:00Z', A, '2.7.0'),
		line('2026-12-02T10:00:00Z', A, '2.7.0'),
		line('2026-12-02T11:00:00Z', B, '2.7.0', 'linux-x64'),
		'garbage',
	].join('\n'));

	it('counts each install once per window', () => {
		expect(activeInstalls(pings, '2026-12-02', 1)).toBe(2);
		expect(activeInstalls(pings, '2026-12-01', 1)).toBe(1);
		expect(activeInstalls(pings, '2026-12-02', 30)).toBe(2);
	});

	it('knows what each install runs now', () => {
		expect(latestPerInstall(pings, '2026-12-02', 30).map(p => [p.installId, p.version])).toEqual([[A, '2.7.0'], [B, '2.7.0']]);
	});

	it('counts active and new installs per month', () => {
		expect(byMonth(pings)).toEqual([
			{month: '2026-11', active: 1, new: 1},
			{month: '2026-12', active: 2, new: 1},
		]);
	});

	it('steps back over month ends', () => {
		expect(daysBefore('2026-12-02', 6)).toBe('2026-11-26');
	});
});
