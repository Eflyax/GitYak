/**
 * The anonymous daily ping of the desktop app: once a day (UTC), a random install ID, the app's
 * version and its release platform - nothing about repositories, paths or people. The server
 * (deploy/nginx-gityak.com.conf, `location = /ping`) answers 204 and logs it without the address.
 */

export const USAGE_PING_URL = 'https://gityak.com/ping';
export const PRIVACY_URL = 'https://gityak.com/privacy.html';

export interface IUsagePing {
	installId: string;
	version: string;
	/** The release platform (`macos-arm64`, `linux-x64-focal`…); empty when it is not known. */
	platform: string;
}

/** The UTC day of `now` as `YYYY-MM-DD`. */
export function todayUtc(now: Date): string {
	return now.toISOString().slice(0, 10);
}

/** Once a UTC day: due when nothing was sent yet today. */
export function isPingDue(lastPingDay: string | undefined, now: Date): boolean {
	return lastPingDay !== todayUtc(now);
}

export function pingUrl(base: string, ping: IUsagePing): string {
	const params = new URLSearchParams({i: ping.installId, v: ping.version, p: ping.platform});

	return `${base}?${params.toString()}`;
}
