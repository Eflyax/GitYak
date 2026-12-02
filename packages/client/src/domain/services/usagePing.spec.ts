import {describe, expect, it} from 'vitest';
import {isPingDue, pingUrl, todayUtc} from './usagePing';

describe('usagePing', () => {
	it('counts days in UTC', () => {
		expect(todayUtc(new Date('2026-12-02T23:30:00-02:00'))).toBe('2026-12-03');
	});

	it('is due once a day', () => {
		const now = new Date('2026-12-02T10:00:00Z');

		expect(isPingDue(undefined, now)).toBe(true);
		expect(isPingDue('2026-12-01', now)).toBe(true);
		expect(isPingDue('2026-12-02', now)).toBe(false);
	});

	it('sends the install ID, version and platform only', () => {
		expect(pingUrl('https://gityak.com/ping', {
			installId: '0b6f2c1e-7d4a-4f3b-9a51-2c8e6d1f0a93',
			version: '2.8.0',
			platform: 'macos-arm64',
		})).toBe('https://gityak.com/ping?i=0b6f2c1e-7d4a-4f3b-9a51-2c8e6d1f0a93&v=2.8.0&p=macos-arm64');
	});
});
