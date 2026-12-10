/**
 * A commit-hash fragment to match, or null when the query is not a hash search. The fragment is
 * matched as a substring of each commit's full hash (not just its prefix), so it can be any part
 * of a hash - caller scans the hashes, since git itself only resolves a hash by its prefix.
 *
 * Recognised two ways: an explicit `hash:<value>` prefix (3–40 hex chars, so short fragments work
 * on request), or a bare query that is a single 7+ hex-char token - the length git abbreviates to
 * by default, long enough that it is almost never a word someone meant to grep for. Lower-cased.
 */
export function parseHashQuery(query: string): string | null {
	const q = query.trim();

	const prefixed = /^hash:([0-9a-fA-F]{3,40})$/.exec(q);

	if (prefixed) {
		return prefixed[1]!.toLowerCase();
	}

	if (/^[0-9a-fA-F]{7,40}$/.test(q)) {
		return q.toLowerCase();
	}

	return null;
}

/** True when the query asks for any filtered subset (text, a prefix term, or a hash). */
export function isSearchQuery(query: string): boolean {
	return parseHashQuery(query) !== null || buildSearchArgs(query).length > 0;
}

/**
 * Translates a search box query into `git log` arguments.
 *
 * Free text searches commit messages. Three prefixes narrow the search instead:
 * `author:<name>`, `content:<text>` (the diff itself, git's `-S`) and `file:<path>`.
 * Hash lookups are handled separately (see `parseHashQuery`), not here.
 *
 * Every value is glued to its flag (`--grep=x`, not `--grep x`), so a value that starts
 * with a dash can never reach git as an argument of its own.
 */
export function buildSearchArgs(query: string): Array<string> {
	const
		terms: Array<string> = [],
		free: Array<string> = [];

	let path = '';

	for (const token of query.trim().split(/\s+/).filter(Boolean)) {
		const match = /^(author|content|file):(.*)$/.exec(token);

		if (!match) {
			free.push(token);
			continue;
		}

		const [, kind, value] = match;

		if (!value) {
			continue;
		}

		if (kind === 'author') {
			terms.push(`--author=${value}`);
		}
		else if (kind === 'content') {
			terms.push(`-S${value}`);
		}
		else {
			path = value;
		}
	}

	// The free words are one phrase, not one term each: "fix the login" should match a
	// message containing that phrase rather than any message mentioning "the".
	if (free.length) {
		terms.push(`--grep=${free.join(' ')}`);
	}

	if (!terms.length && !path) {
		return [];
	}

	// A pathspec is only a pathspec after `--`; before it git would try to resolve it as a
	// revision and fail on anything that is not also a ref.
	return ['--regexp-ignore-case', ...terms, ...(path ? ['--', path] : [])];
}
