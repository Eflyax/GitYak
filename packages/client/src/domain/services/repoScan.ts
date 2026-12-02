import {joinRepoPath} from './repoArgs';

/** One entry of a folder listing, as the BrowseFiles command returns it. */
export interface IScanEntry {
	name: string;
	isDirectory: boolean;
}

/** Lists a folder; rejects when it cannot be read. */
export type TListFolder = (path: string) => Promise<ReadonlyArray<IScanEntry>>;

export interface IScanOptions {
	/** How many levels below the chosen folder are searched; the folder itself is level 0. */
	maxDepth?: number;
	/** Folders listed at once - over SSH every listing is a round trip. */
	concurrency?: number;
	/** Checked before each listing; true stops the scan with what it found so far. */
	isCancelled?: () => boolean;
	/** After each folder listed: how many so far, and which one. */
	onProgress?: (scanned: number, path: string) => void;
}

export const DEFAULT_SCAN_DEPTH = 5;
export const MAX_SCAN_DEPTH = 10;
const DEFAULT_CONCURRENCY = 8;

// Dependency folders hold other projects' checkouts (a composer package installed from source
// keeps its .git), and are large - neither is what someone scanning for their repositories wants.
const SKIPPED_FOLDERS = new Set(['node_modules', 'vendor', 'bower_components']);

/** Hidden folders (.git, .cache, .Trash…) and dependency folders are not searched. */
export function isSkippedFolder(name: string): boolean {
	return name.startsWith('.') || SKIPPED_FOLDERS.has(name);
}

/** `.git` is a folder in a normal repository and a file in a worktree or a submodule. */
function isRepository(entries: ReadonlyArray<IScanEntry>): boolean {
	return entries.some(entry => entry.name === '.git');
}

/**
 * Finds the git repositories in and under `root`, sorted by path. A repository is not searched
 * further: the folders inside it are its own (its submodules included), not more projects.
 * A subfolder that cannot be read is passed over; `root` itself has to be readable.
 */
export async function findRepositories(list: TListFolder, root: string, options: IScanOptions = {}): Promise<Array<string>> {
	const
		maxDepth = Math.max(0, Math.min(MAX_SCAN_DEPTH, options.maxDepth ?? DEFAULT_SCAN_DEPTH)),
		concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY),
		found: Array<string> = [],
		queue: Array<{path: string; depth: number}> = [],
		// A folder reached twice - through a symlink the server follows - is listed once.
		seen = new Set<string>();

	let scanned = 0;

	async function visit(path: string, depth: number): Promise<void> {
		const entries = await list(path);

		scanned++;
		options.onProgress?.(scanned, path);

		if (isRepository(entries)) {
			found.push(path);

			return;
		}

		if (depth >= maxDepth) return;

		for (const entry of entries) {
			if (!entry.isDirectory || isSkippedFolder(entry.name)) continue;

			const child = joinRepoPath(path, entry.name);

			if (seen.has(child)) continue;

			seen.add(child);
			queue.push({path: child, depth: depth + 1});
		}
	}

	seen.add(root);
	await visit(root, 0);

	async function worker(): Promise<void> {
		while (queue.length && !options.isCancelled?.()) {
			const next = queue.shift()!;

			try {
				await visit(next.path, next.depth);
			}
			catch {
				// No permission, or gone since its parent was listed: skip it, keep the rest.
			}
		}
	}

	// Workers drain the queue together; one that finds it empty while another is still
	// listing (and may add more) is restarted until nothing is left.
	while (queue.length && !options.isCancelled?.()) {
		await Promise.all(Array.from({length: concurrency}, worker));
	}

	return found.sort((a, b) => a.localeCompare(b));
}
