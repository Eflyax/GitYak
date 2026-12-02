// Loads the gityak.com statistics logs for the password-protected /stats/ page. nginx serves
// /var/log/gityak/ at /stats/logs/ (deploy/nginx-gityak.com.conf) with a JSON directory
// listing; logrotate keeps every month there, the older ones gzipped (deploy/logrotate-gityak).

export type TLogBase = 'ping' | 'downloads';

/** One entry of nginx's `autoindex_format json` listing. */
export interface IListingEntry {
	name: string;
	type: string;
}

export const LOGS_ROOT = '/stats/logs/';

/**
 * The files of one log in the listing, oldest first: `ping.log.12.gz` … `ping.log.2.gz`,
 * `ping.log.1`, `ping.log`.
 */
export function logFiles(listing: ReadonlyArray<IListingEntry>, base: TLogBase): Array<string> {
	const pattern = new RegExp(`^${base}\\.log(?:\\.(\\d+))?(?:\\.gz)?$`);

	return listing
		.filter(entry => entry.type === 'file')
		.flatMap(entry => {
			const match = pattern.exec(entry.name);

			return match ? [{name: entry.name, age: Number(match[1] ?? 0)}] : [];
		})
		.sort((a, b) => b.age - a.age)
		.map(file => file.name);
}

/** The text of a log file; a rotated `.gz` one is unpacked. */
export async function decodeLog(name: string, body: ArrayBuffer): Promise<string> {
	if (!name.endsWith('.gz')) {
		return new TextDecoder().decode(body);
	}

	const stream = new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'));

	return new Response(stream).text();
}

async function fetchOk(url: string, fetchImpl: typeof fetch): Promise<Response> {
	const response = await fetchImpl(url, {cache: 'no-store'});

	if (!response.ok) {
		throw new Error(`${url}: ${response.status} ${response.statusText}`);
	}

	return response;
}

/** Every line of a log across all its monthly files, oldest first. */
export async function loadLog(base: TLogBase, fetchImpl: typeof fetch = fetch, root = LOGS_ROOT): Promise<string> {
	const listing = await (await fetchOk(root, fetchImpl)).json() as Array<IListingEntry>;
	const texts = await Promise.all(logFiles(listing, base).map(async name => {
		const response = await fetchOk(`${root}${encodeURIComponent(name)}`, fetchImpl);

		return decodeLog(name, await response.arrayBuffer());
	}));

	return texts.map(text => text.endsWith('\n') || !text ? text : `${text}\n`).join('');
}
