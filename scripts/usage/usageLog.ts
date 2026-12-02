// Reads the usage ping log the gityak.com nginx writes (deploy/nginx-gityak.com.conf,
// log_format gityak_ping): one tab-separated line per daily ping of the desktop app,
//   time  install-id  version  platform
// No address is logged; the install ID is a random UUID the app made (useUsageStats.ts).
import {RELEASE_PLATFORMS} from '../../packages/protocol/src/releases';
import type {TReleasePlatform} from '../../packages/protocol/src/releases';

export interface IPing {
	/** The UTC day of the ping, `YYYY-MM-DD`. */
	day: string;
	installId: string;
	version: string;
	platform: TReleasePlatform;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** The ping a log line records, or null for anything else (a probe, a hand-made request). */
export function parsePing(line: string): IPing | null {
	const [time, installId, version, platform] = line.trim().split('\t');
	const date = new Date(time ?? '');

	if (Number.isNaN(date.getTime()) || !UUID.test(installId ?? '') || !VERSION.test(version ?? '')) {
		return null;
	}

	const known = RELEASE_PLATFORMS.find(p => p.platform === platform);

	if (!known) {
		return null;
	}

	return {day: date.toISOString().slice(0, 10), installId: installId!.toLowerCase(), version: version!, platform: known.platform};
}

export function parsePings(text: string): Array<IPing> {
	return text.split('\n').flatMap(line => {
		const ping = parsePing(line);

		return ping ? [ping] : [];
	});
}

/** The UTC day `days` before `day`. */
export function daysBefore(day: string, days: number): string {
	const date = new Date(`${day}T00:00:00Z`);

	date.setUTCDate(date.getUTCDate() - days);

	return date.toISOString().slice(0, 10);
}

/** How many installs pinged in the `days` days up to and including `today`. */
export function activeInstalls(pings: ReadonlyArray<IPing>, today: string, days: number): number {
	const from = daysBefore(today, days - 1);

	return new Set(pings.filter(p => p.day >= from && p.day <= today).map(p => p.installId)).size;
}

/** Each install's latest ping in the `days` days up to `today`: what it runs now. */
export function latestPerInstall(pings: ReadonlyArray<IPing>, today: string, days: number): Array<IPing> {
	const from = daysBefore(today, days - 1);
	const latest = new Map<string, IPing>();

	for (const ping of pings) {
		if (ping.day < from || ping.day > today) continue;

		const known = latest.get(ping.installId);

		if (!known || ping.day >= known.day) latest.set(ping.installId, ping);
	}

	return [...latest.values()];
}

/** Per month (`YYYY-MM`, oldest first): installs active in it, and installs first seen in it. */
export function byMonth(pings: ReadonlyArray<IPing>): Array<{month: string; active: number; new: number}> {
	const active = new Map<string, Set<string>>();
	const firstDay = new Map<string, string>();

	for (const ping of pings) {
		const month = ping.day.slice(0, 7);

		active.set(month, (active.get(month) ?? new Set()).add(ping.installId));

		const first = firstDay.get(ping.installId);

		if (!first || ping.day < first) firstDay.set(ping.installId, ping.day);
	}

	const firstMonths = [...firstDay.values()].map(day => day.slice(0, 7));

	return [...active.keys()].sort().map(month => ({
		month,
		active: active.get(month)!.size,
		new: firstMonths.filter(m => m === month).length,
	}));
}
