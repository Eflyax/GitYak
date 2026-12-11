import type {ISnapshot} from '@/domain/services/undoSnapshot';
import {literal} from '@/domain/services/pathspec';
import {NeedsConfirm} from './useUndo';
import type {ICustomTransition, ITransitionContext} from './useUndo';

/**
 * Custom undo/redo transitions for the actions that touch uncommitted work: stash, discard and
 * `reset --hard`. Whatever an undo needs that git would otherwise lose (file contents, the
 * tracked changes, untracked files) is written to the object database before the action runs,
 * by `backupFile` / `backupWorkingTree`, and handed to the factory.
 */

type TCallGit = (...args: Array<string>) => Promise<string>;

export type TRestorePatch = (patchText: string, mode: 'restore' | 'discard') => Promise<void>;

export interface IStashEntry {
	hash: string;
	/** The reflog subject (`%gs`), which `stash store -m` puts back as it was. */
	message: string;
	/** The stash commit has a third parent holding untracked files. */
	hasUntracked?: boolean;
}

export interface IUntrackedBlob {
	path: string;
	blob: string;
}

export interface IWorkingTreeBackup {
	/** `git stash create`: tracked changes, staged and unstaged; null when there are none. */
	stashSha: string | null;
	untracked: Array<IUntrackedBlob>;
}

export interface IFileBackup {
	/** null: the file is missing from the working tree, so there is no content to keep. */
	blob: string | null;
	mode: string;
	/** The path's raw `ls-files -s -z` output: '' when it has no index entry (untracked). */
	indexEntry: string;
}

export type TFileKind = 'tracked' | 'untracked' | 'missing';

const REGULAR_FILE_MODE = '100644';

// Paths per git call: thousands of untracked files must not mean thousands of round trips, and
// one call must stay well under the command-line limit (32k characters on Windows).
const PATHS_PER_CALL = 100;

function chunks<T>(items: ReadonlyArray<T>): Array<Array<T>> {
	const result: Array<Array<T>> = [];
	for (let i = 0; i < items.length; i += PATHS_PER_CALL) {
		result.push(items.slice(i, i + PATHS_PER_CALL));
	}
	return result;
}

// Only for output that holds no paths (hashes, ids, a line count): it trims.
function lines(output: string): Array<string> {
	return output.split('\n').map(line => line.trim()).filter(line => line !== '');
}

// `-z` output: paths arrive verbatim, without C-quoting, and keep leading or trailing spaces.
function nulSeparated(output: string): Array<string> {
	return output.split('\0').filter(path => path !== '');
}


async function hashObjects(g: TCallGit, paths: ReadonlyArray<string>): Promise<Array<string>> {
	const blobs: Array<string> = [];

	for (const chunk of chunks(paths)) {
		const hashed = lines(await g('hash-object', '-w', '--', ...chunk));
		if (hashed.length !== chunk.length) {
			throw new Error(`hash-object returned ${hashed.length} hashes for ${chunk.length} files`);
		}
		blobs.push(...hashed);
	}

	return blobs;
}

/** The stash id (`stash@{n}`) of a stash commit, wherever it sits in the list now. */
export async function idByHash(g: TCallGit, hash: string): Promise<string> {
	for (const line of lines(await g('stash', 'list', '--format=%gd|%H'))) {
		const [id, sha] = line.split('|');
		if (sha === hash && id) {
			return id;
		}
	}

	throw new Error(`Stash ${hash.slice(0, 7)} is no longer in the list`);
}

/** The newest stash commit, or '' without any stash (for-each-ref, unlike rev-parse, does not fail). */
export async function topStash(g: TCallGit): Promise<string> {
	return (await g('for-each-ref', '--format=%(objectname)', 'refs/stash')).trim();
}

/**
 * Copies one file into the object database before a discard. The mode comes from the index for
 * a tracked file; an untracked one is taken as a regular file. A symlink or submodule is refused:
 * hash-object would read the link target's content or fail on the directory.
 */
export async function backupFile(g: TCallGit, path: string, kind: TFileKind): Promise<IFileBackup> {
	if (kind === 'untracked') {
		const [blob] = await hashObjects(g, [path]);
		return {blob: blob!, mode: REGULAR_FILE_MODE, indexEntry: ''};
	}

	const
		indexEntry = await g('ls-files', '-s', '-z', '--', literal(path)),
		mode = parseIndexEntry(indexEntry)?.mode ?? REGULAR_FILE_MODE;

	if (mode === '120000' || mode === '160000') {
		throw new Error(`Cannot back up ${path}: not a regular file`);
	}
	if (kind === 'missing') {
		return {blob: null, mode, indexEntry};
	}

	const [blob] = await hashObjects(g, [path]);

	return {blob: blob!, mode, indexEntry};
}

// `<mode> <sha> <stage>\t<path>\0`; the first entry is enough (an unmerged path cannot be discarded).
function parseIndexEntry(entry: string): {mode: string; sha: string} | null {
	const [mode, sha] = (nulSeparated(entry)[0] ?? '').split('\t')[0]!.split(' ');

	return mode && sha ? {mode, sha} : null;
}

// Puts one path's index entry back as the backup recorded it; the rest of the index is not touched.
async function restoreIndexEntry(g: TCallGit, path: string, indexEntry: string): Promise<void> {
	const entry = parseIndexEntry(indexEntry);

	if (entry) {
		await g('update-index', '--add', '--cacheinfo', `${entry.mode},${entry.sha},${path}`);
	}
	else {
		await g('update-index', '--force-remove', '--', path);
	}
}

/**
 * Everything `reset --hard` + `clean -fd` would destroy: tracked changes as a dangling stash
 * commit, untracked (not ignored) files as blobs. Nested repositories (`dir/`) are skipped -
 * `clean -fd` leaves them alone too.
 */
export async function backupWorkingTree(g: TCallGit): Promise<IWorkingTreeBackup> {
	const stashSha = (await g('stash', 'create')).trim() || null;

	const paths = nulSeparated(await g('ls-files', '--others', '--exclude-standard', '-z'))
		.filter(path => !path.endsWith('/'));

	const blobs = paths.length > 0 ? await hashObjects(g, paths) : [];

	return {stashSha, untracked: paths.map((path, i) => ({path, blob: blobs[i]!}))};
}

async function confirmClean(ctx: ITransitionContext): Promise<void> {
	if (ctx.force) {
		return;
	}

	const dirtyFiles = lines(await ctx.callGit('status', '--porcelain')).length;
	if (dirtyFiles > 0) {
		throw new NeedsConfirm(dirtyFiles);
	}
}

// R8: no index tree in the snapshot (unmerged entries) means the index is left as it is.
async function readTree(g: TCallGit, before: ISnapshot): Promise<void> {
	if (before.index !== null) {
		await g('read-tree', before.index);
	}
}

/** Writes blobs into the working tree via the index; checkout-index creates missing directories. */
async function writeBlobs(g: TCallGit, files: ReadonlyArray<{path: string; blob: string; mode: string}>): Promise<void> {
	for (const chunk of chunks(files)) {
		await g('update-index', '--add', ...chunk.flatMap(file => ['--cacheinfo', `${file.mode},${file.blob},${file.path}`]));
		await g('checkout-index', '-f', '--', ...chunk.map(file => file.path));
	}
}

// Untracked files were put into the index only to be checked out; take them out again.
async function forceRemove(g: TCallGit, paths: ReadonlyArray<string>): Promise<void> {
	for (const chunk of chunks(paths)) {
		await g('update-index', '--force-remove', '--', ...chunk);
	}
}

/**
 * Shared by discard all and hard reset: back to `before` with the backup on top. The index comes
 * from the backup, not from `before.index`: after a redo the backup is newer than `before`, and
 * staging done in between lives only there. `stash apply --index` restores it; without a stash
 * commit the index equalled HEAD, which `reset --hard` already restored.
 */
async function restoreWorkingTree(ctx: ITransitionContext, before: ISnapshot, backup: IWorkingTreeBackup): Promise<void> {
	const g = ctx.callGit;

	await confirmClean(ctx);
	await ctx.restoreRefsAndHead(before);
	await g('reset', '--hard', before.head.sha);
	if (backup.stashSha !== null) {
		await g('stash', 'apply', '--index', backup.stashSha);
	}
	await writeBlobs(g, backup.untracked.map(file => ({...file, mode: REGULAR_FILE_MODE})));
	await forceRemove(g, backup.untracked.map(file => file.path));
}

// Undo of pop/apply: back to HEAD and the index of `before`, minus the untracked files the
// stash brought in (reset --hard does not remove those).
async function unapplyStash(ctx: ITransitionContext, stash: IStashEntry, before: ISnapshot): Promise<void> {
	const g = ctx.callGit;

	await confirmClean(ctx);
	await g('reset', '--hard', before.head.sha);
	await readTree(g, before);

	if (stash.hasUntracked) {
		const paths = nulSeparated(await g('ls-tree', '-r', '--name-only', '-z', `${stash.hash}^3`));
		for (const chunk of chunks(paths)) {
			await g('clean', '-f', '--', ...chunk.map(literal));
		}
	}
}

export function stashDropTransition(stash: IStashEntry): ICustomTransition {
	return {
		async undo(ctx) {
			await ctx.callGit('stash', 'store', '-m', stash.message, stash.hash);
		},
		async redo(ctx) {
			await ctx.callGit('stash', 'drop', await idByHash(ctx.callGit, stash.hash));
		},
	};
}

export function stashPopTransition(stash: IStashEntry, before: ISnapshot): ICustomTransition {
	return {
		async undo(ctx) {
			await unapplyStash(ctx, stash, before);
			await ctx.callGit('stash', 'store', '-m', stash.message, stash.hash);
		},
		async redo(ctx) {
			await ctx.callGit('stash', 'pop', await idByHash(ctx.callGit, stash.hash));
		},
	};
}

export function stashApplyTransition(stash: IStashEntry, before: ISnapshot): ICustomTransition {
	return {
		async undo(ctx) {
			await unapplyStash(ctx, stash, before);
		},
		async redo(ctx) {
			await ctx.callGit('stash', 'apply', await idByHash(ctx.callGit, stash.hash));
		},
	};
}

/**
 * `hashAfter` is the stash the save created, '' when it created none ("No local changes to
 * save") - then undo and redo do nothing rather than pop someone else's stash. A redo creates a
 * new stash commit, which the next undo pops instead.
 */
export function stashSaveTransition(message: string | undefined, hashAfter: () => string): ICustomTransition {
	let redone: string | null = null;
	const hash = (): string => redone ?? hashAfter();

	return {
		async undo(ctx) {
			if (hash() === '') {
				return;
			}
			await ctx.callGit('stash', 'pop', '--index', await idByHash(ctx.callGit, hash()));
		},
		async redo(ctx) {
			if (hash() === '') {
				return;
			}
			const previous = await topStash(ctx.callGit);
			await ctx.callGit('stash', 'push', '--include-untracked', ...(message ? ['-m', message] : []));
			const created = await topStash(ctx.callGit);
			redone = created !== previous ? created : '';
		},
	};
}

/**
 * Undo touches only this path (R13): the saved content goes back into the working tree and the
 * path's index entry back to what the backup recorded - other staging stays as it is. It asks
 * first when the path changed after the discard, staged or not. `backup.blob` null: there was no
 * file; for a tracked path the discard brought it back from the index, so undo deletes it again.
 * Redo backs the path up again, so the next undo brings back what redo discarded.
 */
export function discardFileTransition(path: string, backup: IFileBackup, wasUntracked: boolean): ICustomTransition {
	let saved = backup;

	// What the discard left: an untracked path is gone from both the index and the working tree;
	// a tracked one has the recorded index entry and a working tree that matches it.
	async function changedSinceDiscard(g: TCallGit): Promise<boolean> {
		if (wasUntracked) {
			return await g('ls-files', '--cached', '--others', '-z', '--', literal(path)) !== '';
		}
		if (await g('ls-files', '-s', '-z', '--', literal(path)) !== saved.indexEntry) {
			return true;
		}
		return await g('diff', '--name-only', '-z', '--', literal(path)) !== '';
	}

	async function kindNow(g: TCallGit): Promise<TFileKind> {
		if (wasUntracked) {
			return await g('ls-files', '--others', '-z', '--', literal(path)) !== '' ? 'untracked' : 'missing';
		}
		return await g('ls-files', '--deleted', '-z', '--', literal(path)) !== '' ? 'missing' : 'tracked';
	}

	return {
		async undo(ctx) {
			const g = ctx.callGit;

			if (wasUntracked && saved.blob === null) {
				// There was nothing to delete; nothing to bring back.
				return;
			}
			if (!ctx.force && await changedSinceDiscard(g)) {
				throw new NeedsConfirm(1);
			}

			if (saved.blob === null) {
				await g('update-index', '--force-remove', '--', path);
				await g('clean', '-f', '--', literal(path));
			}
			else {
				await writeBlobs(g, [{path, blob: saved.blob, mode: saved.mode}]);
			}
			await restoreIndexEntry(g, path, saved.indexEntry);
		},
		async redo(ctx) {
			const
				g = ctx.callGit,
				kind = await kindNow(g);

			saved = kind === 'missing' && wasUntracked
				? {blob: null, mode: REGULAR_FILE_MODE, indexEntry: ''}
				: await backupFile(g, path, kind);

			if (wasUntracked) {
				await g('clean', '-f', '--', literal(path));
			}
			else {
				await g('restore', '--', literal(path));
			}
		},
	};
}

export function discardHunkTransition(patchText: string, applyPatch: TRestorePatch): ICustomTransition {
	return {
		async undo() {
			await applyPatch(patchText, 'restore');
		},
		async redo() {
			await applyPatch(patchText, 'discard');
		},
	};
}

export function discardAllTransition(
	before: ISnapshot,
	stashSha: string | null,
	untracked: Array<IUntrackedBlob>,
): ICustomTransition {
	let backup: IWorkingTreeBackup = {stashSha, untracked};

	return {
		async undo(ctx) {
			await restoreWorkingTree(ctx, before, backup);
		},
		async redo(ctx) {
			backup = await backupWorkingTree(ctx.callGit);
			await ctx.callGit('reset', '--hard', 'HEAD');
			await ctx.callGit('clean', '-fd');
		},
	};
}

export function hardResetTransition(
	targetSha: string,
	before: ISnapshot,
	stashSha: string | null,
	untracked: Array<IUntrackedBlob>,
): ICustomTransition {
	let backup: IWorkingTreeBackup = {stashSha, untracked};

	return {
		async undo(ctx) {
			await restoreWorkingTree(ctx, before, backup);
		},
		async redo(ctx) {
			backup = await backupWorkingTree(ctx.callGit);
			await ctx.callGit('reset', '--hard', targetSha);
		},
	};
}
