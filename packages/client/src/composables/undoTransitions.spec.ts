import {describe, it, expect, vi} from 'vitest';
import type {ISnapshot} from '@/domain/services/undoSnapshot';
import type {ITransitionContext} from './useUndo';

// useUndo.ts pulls the composables in; the factories only need NeedsConfirm from it.
vi.mock('./useGit', () => ({useGit: () => ({})}));
vi.mock('./useWorkingTree', () => ({useWorkingTree: () => ({})}));
vi.mock('./useProject', () => ({useProject: () => ({})}));
vi.mock('./useBranches', () => ({useBranches: () => ({})}));
vi.mock('./useCommits', () => ({useCommits: () => ({})}));
vi.mock('./useStash', () => ({useStash: () => ({})}));

const {NeedsConfirm} = await import('./useUndo');
const {
	idByHash,
	backupFile,
	backupWorkingTree,
	stashDropTransition,
	stashPopTransition,
	stashApplyTransition,
	stashSaveTransition,
	discardFileTransition,
	discardHunkTransition,
	discardAllTransition,
	hardResetTransition,
} = await import('./undoTransitions');

const
	HEAD = 'a'.repeat(40),
	TARGET = 'b'.repeat(40),
	TREE = '1'.repeat(40),
	STASH = '5'.repeat(40),
	STASH_2 = '6'.repeat(40),
	BLOB = 'f'.repeat(40),
	BLOB_2 = 'e'.repeat(40),
	WIP = 'c'.repeat(40);

const before: ISnapshot = {head: {branch: 'main', sha: HEAD}, refs: new Map([['refs/heads/main', HEAD]]), index: TREE};
const beforeNoIndex: ISnapshot = {...before, index: null};

type TResponder = (args: Array<string>) => string | undefined;

/**
 * A context whose callGit records every call and answers from `respond` (default ''). The
 * restoreRefsAndHead step is logged into the same list so its position in the sequence shows.
 */
function fakeCtx(respond: TResponder = () => undefined, force = false): {ctx: ITransitionContext; calls: Array<Array<string>>} {
	const calls: Array<Array<string>> = [];

	const ctx: ITransitionContext = {
		callGit: async (...args) => {
			calls.push(args);
			return respond(args) ?? '';
		},
		restoreRefsAndHead: async to => {
			calls.push(['<restoreRefsAndHead>', to.head.sha]);
		},
		restoreIndex: async () => {
			throw new Error('transitions call read-tree themselves');
		},
		force,
	};

	return {ctx, calls};
}

const stashList = (...lines: Array<string>): TResponder => args =>
	args[0] === 'stash' && args[1] === 'list' ? lines.join('\n') + '\n' : undefined;

describe('idByHash', () => {
	it('finds the stash id by its commit hash', async () => {
		const {ctx} = fakeCtx(stashList(`stash@{0}|${STASH_2}`, `stash@{1}|${STASH}`));

		expect(await idByHash(ctx.callGit, STASH)).toBe('stash@{1}');
	});

	it('throws when the stash is gone', async () => {
		const {ctx} = fakeCtx(stashList(`stash@{0}|${STASH_2}`));

		await expect(idByHash(ctx.callGit, STASH)).rejects.toThrow('Stash 5555555 is no longer in the list');
	});
});

describe('stashDropTransition', () => {
	const stash = {hash: STASH, message: 'On main: wip'};

	it('undo stores the same commit under its message', async () => {
		const {ctx, calls} = fakeCtx();

		await stashDropTransition(stash).undo(ctx);

		expect(calls).toEqual([['stash', 'store', '-m', 'On main: wip', STASH]]);
	});

	it('redo drops it again, wherever it sits now', async () => {
		const {ctx, calls} = fakeCtx(stashList(`stash@{0}|${STASH_2}`, `stash@{1}|${STASH}`));

		await stashDropTransition(stash).redo(ctx);

		expect(calls).toEqual([
			['stash', 'list', '--format=%gd|%H'],
			['stash', 'drop', 'stash@{1}'],
		]);
	});
});

describe('stashPopTransition', () => {
	const stash = {hash: STASH, message: 'On main: wip', hasUntracked: true};

	function respond(args: Array<string>): string | undefined {
		if (args[0] === 'ls-tree') {
			return 'dir/new.txt\0other.txt\0';
		}
		return stashList(`stash@{0}|${STASH}`)(args);
	}

	it('undo resets to before, removes the stash\'s untracked files and stores the stash back', async () => {
		const {ctx, calls} = fakeCtx(respond);

		await stashPopTransition(stash, before).undo(ctx);

		expect(calls).toEqual([
			['status', '--porcelain'],
			['reset', '--hard', HEAD],
			['read-tree', TREE],
			['ls-tree', '-r', '--name-only', '-z', `${STASH}^3`],
			['clean', '-f', '--', ':(literal)dir/new.txt', ':(literal)other.txt'],
			['stash', 'store', '-m', 'On main: wip', STASH],
		]);
	});

	it('undo skips untracked cleanup without a third parent and read-tree without an index', async () => {
		const {ctx, calls} = fakeCtx(respond);

		await stashPopTransition({hash: STASH, message: 'wip'}, beforeNoIndex).undo(ctx);

		expect(calls).toEqual([
			['status', '--porcelain'],
			['reset', '--hard', HEAD],
			['stash', 'store', '-m', 'wip', STASH],
		]);
	});

	it('undo asks first when the working tree is dirty', async () => {
		const {ctx, calls} = fakeCtx(args => args[0] === 'status' ? ' M a.txt\n?? b.txt\n' : undefined);

		const error = await stashPopTransition(stash, before).undo(ctx).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(NeedsConfirm);
		expect((error as InstanceType<typeof NeedsConfirm>).dirtyFiles).toBe(2);
		expect(calls).toEqual([['status', '--porcelain']]);
	});

	it('undo with force does not look at the status', async () => {
		const {ctx, calls} = fakeCtx(respond, true);

		await stashPopTransition(stash, before).undo(ctx);

		expect(calls[0]).toEqual(['reset', '--hard', HEAD]);
	});

	it('redo pops it again', async () => {
		const {ctx, calls} = fakeCtx(respond);

		await stashPopTransition(stash, before).redo(ctx);

		expect(calls).toEqual([
			['stash', 'list', '--format=%gd|%H'],
			['stash', 'pop', 'stash@{0}'],
		]);
	});
});

describe('stashApplyTransition', () => {
	const stash = {hash: STASH, message: 'wip', hasUntracked: true};

	it('undo is a pop undo without the store', async () => {
		const {ctx, calls} = fakeCtx(args => args[0] === 'ls-tree' ? 'new.txt\0' : undefined);

		await stashApplyTransition(stash, before).undo(ctx);

		expect(calls).toEqual([
			['status', '--porcelain'],
			['reset', '--hard', HEAD],
			['read-tree', TREE],
			['ls-tree', '-r', '--name-only', '-z', `${STASH}^3`],
			['clean', '-f', '--', ':(literal)new.txt'],
		]);
	});

	it('redo applies it again', async () => {
		const {ctx, calls} = fakeCtx(stashList(`stash@{0}|${STASH_2}`, `stash@{1}|${STASH}`));

		await stashApplyTransition(stash, before).redo(ctx);

		expect(calls).toEqual([
			['stash', 'list', '--format=%gd|%H'],
			['stash', 'apply', 'stash@{1}'],
		]);
	});
});

describe('stashSaveTransition', () => {
	it('undo pops the stash it created, with its index', async () => {
		const {ctx, calls} = fakeCtx(stashList(`stash@{0}|${STASH}`));

		await stashSaveTransition('msg', () => STASH).undo(ctx);

		expect(calls).toEqual([
			['stash', 'list', '--format=%gd|%H'],
			['stash', 'pop', '--index', 'stash@{0}'],
		]);
	});

	it('redo stashes again and the next undo pops the new stash', async () => {
		let top = '';
		const {ctx, calls} = fakeCtx(args => {
			if (args[0] === 'for-each-ref') {
				return top + '\n';
			}
			if (args[0] === 'stash' && args[1] === 'push') {
				top = STASH_2;
			}
			return stashList(`stash@{0}|${STASH_2}`)(args);
		});
		const transition = stashSaveTransition('msg', () => STASH);

		await transition.redo(ctx);

		expect(calls).toEqual([
			['for-each-ref', '--format=%(objectname)', 'refs/stash'],
			['stash', 'push', '--include-untracked', '-m', 'msg'],
			['for-each-ref', '--format=%(objectname)', 'refs/stash'],
		]);

		calls.length = 0;
		await transition.undo(ctx);

		expect(calls[1]).toEqual(['stash', 'pop', '--index', 'stash@{0}']);
	});

	it('redo without a message lets git name the stash', async () => {
		const {ctx, calls} = fakeCtx();

		await stashSaveTransition(undefined, () => STASH).redo(ctx);

		expect(calls[1]).toEqual(['stash', 'push', '--include-untracked']);
	});

	it('does nothing when the save created no stash', async () => {
		const {ctx, calls} = fakeCtx();
		const transition = stashSaveTransition('msg', () => '');

		await transition.undo(ctx);
		await transition.redo(ctx);

		expect(calls).toEqual([]);
	});
});

describe('discardFileTransition', () => {
	const
		ENTRY = `100755 ${TREE} 0\tsrc/a.ts\0`,
		tracked = {blob: BLOB, mode: '100755', indexEntry: ENTRY},
		untracked = {blob: BLOB, mode: '100644', indexEntry: ''};

	// The state a discard leaves: the index entry as recorded, nothing else differing.
	function afterDiscard(entry = ENTRY): TResponder {
		return args => args[0] === 'ls-files' && args[1] === '-s' ? entry : undefined;
	}

	it('undo writes the saved blob back and restores only this path\'s index entry', async () => {
		const {ctx, calls} = fakeCtx(afterDiscard());

		await discardFileTransition('src/a.ts', tracked, false).undo(ctx);

		expect(calls).toEqual([
			['ls-files', '-s', '-z', '--', ':(literal)src/a.ts'],
			['diff', '--name-only', '-z', '--', ':(literal)src/a.ts'],
			['update-index', '--add', '--cacheinfo', `100755,${BLOB},src/a.ts`],
			['checkout-index', '-f', '--', 'src/a.ts'],
			['update-index', '--add', '--cacheinfo', `100755,${TREE},src/a.ts`],
		]);
		expect(calls.some(([command]) => command === 'read-tree')).toBe(false);
	});

	it('undo asks first when the file was edited after the discard', async () => {
		const {ctx, calls} = fakeCtx(args => args[0] === 'diff' ? 'src/a.ts\0' : afterDiscard()(args));

		const error = await discardFileTransition('src/a.ts', tracked, false).undo(ctx).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(NeedsConfirm);
		expect(calls.some(([command]) => command === 'update-index')).toBe(false);
	});

	it('undo asks first when an edit after the discard was staged', async () => {
		const {ctx, calls} = fakeCtx(afterDiscard(`100755 ${BLOB_2} 0\tsrc/a.ts\0`));

		await expect(discardFileTransition('src/a.ts', tracked, false).undo(ctx)).rejects.toBeInstanceOf(NeedsConfirm);
		expect(calls).toEqual([['ls-files', '-s', '-z', '--', ':(literal)src/a.ts']]);
	});

	it('undo with force skips the checks', async () => {
		const {ctx, calls} = fakeCtx(() => 'changed\0', true);

		await discardFileTransition('src/a.ts', tracked, false).undo(ctx);

		expect(calls[0]![0]).toBe('update-index');
	});

	it('redo backs the file up again and restores it from the index', async () => {
		const {ctx, calls} = fakeCtx(args => {
			if (args[0] === 'hash-object') {
				return BLOB_2 + '\n';
			}
			return afterDiscard()(args);
		});
		const transition = discardFileTransition('src/a.ts', tracked, false);

		await transition.redo(ctx);

		expect(calls).toEqual([
			['ls-files', '--deleted', '-z', '--', ':(literal)src/a.ts'],
			['ls-files', '-s', '-z', '--', ':(literal)src/a.ts'],
			['hash-object', '-w', '--', 'src/a.ts'],
			['restore', '--', ':(literal)src/a.ts'],
		]);

		calls.length = 0;
		await transition.undo(ctx);

		expect(calls).toContainEqual(['update-index', '--add', '--cacheinfo', `100755,${BLOB_2},src/a.ts`]);
	});

	it('an untracked file comes back (directories included) and leaves the index again', async () => {
		const {ctx, calls} = fakeCtx();

		await discardFileTransition('dir/new.txt', untracked, true).undo(ctx);

		expect(calls).toEqual([
			['ls-files', '--cached', '--others', '-z', '--', ':(literal)dir/new.txt'],
			['update-index', '--add', '--cacheinfo', `100644,${BLOB},dir/new.txt`],
			['checkout-index', '-f', '--', 'dir/new.txt'],
			['update-index', '--force-remove', '--', 'dir/new.txt'],
		]);
	});

	it('undo asks first when an untracked path was recreated, staged or not', async () => {
		const {ctx} = fakeCtx(args => args[0] === 'ls-files' ? 'new.txt\0' : undefined);

		await expect(discardFileTransition('new.txt', untracked, true).undo(ctx))
			.rejects.toBeInstanceOf(NeedsConfirm);
	});

	it('redo of an untracked file backs it up, cleans it and never calls restore', async () => {
		const {ctx, calls} = fakeCtx(args => {
			if (args[0] === 'ls-files') {
				return 'new.txt\0';
			}
			return args[0] === 'hash-object' ? BLOB + '\n' : undefined;
		});

		await discardFileTransition('new.txt', untracked, true).redo(ctx);

		expect(calls).toEqual([
			['ls-files', '--others', '-z', '--', ':(literal)new.txt'],
			['hash-object', '-w', '--', 'new.txt'],
			['clean', '-f', '--', ':(literal)new.txt'],
		]);
	});

	it('a file that was deleted in the working tree is deleted again on undo', async () => {
		const
			entry = `100644 ${TREE} 0\tgone.txt\0`,
			{ctx, calls} = fakeCtx(afterDiscard(entry));

		await discardFileTransition('gone.txt', {blob: null, mode: '100644', indexEntry: entry}, false).undo(ctx);

		expect(calls).toEqual([
			['ls-files', '-s', '-z', '--', ':(literal)gone.txt'],
			['diff', '--name-only', '-z', '--', ':(literal)gone.txt'],
			['update-index', '--force-remove', '--', 'gone.txt'],
			['clean', '-f', '--', ':(literal)gone.txt'],
			['update-index', '--add', '--cacheinfo', `100644,${TREE},gone.txt`],
		]);
	});

	it('redo backs up a file recreated where a missing one was, instead of overwriting it', async () => {
		const
			entry = `100644 ${TREE} 0\tgone.txt\0`,
			{ctx, calls} = fakeCtx(args => {
				if (args[0] === 'hash-object') {
					return BLOB_2 + '\n';
				}
				// --deleted lists nothing: the file exists again.
				return args[1] === '-s' ? entry : undefined;
			}),
			transition = discardFileTransition('gone.txt', {blob: null, mode: '100644', indexEntry: entry}, false);

		await transition.redo(ctx);

		expect(calls).toContainEqual(['hash-object', '-w', '--', 'gone.txt']);
		expect(calls.at(-1)).toEqual(['restore', '--', ':(literal)gone.txt']);

		calls.length = 0;
		await transition.undo(ctx);

		expect(calls).toContainEqual(['update-index', '--add', '--cacheinfo', `100644,${BLOB_2},gone.txt`]);
	});

	it.each([
		['non-ASCII', 'příliš žluť.txt'],
		['a leading space', ' lead.txt'],
		['glob characters', 'test[1].txt'],
	])('passes a name with %s verbatim, as a literal pathspec where git takes one', async (_, name) => {
		const
			entry = `100644 ${TREE} 0\t${name}\0`,
			{ctx, calls} = fakeCtx(afterDiscard(entry));

		await discardFileTransition(name, {blob: BLOB, mode: '100644', indexEntry: entry}, false).undo(ctx);

		expect(calls).toEqual([
			['ls-files', '-s', '-z', '--', `:(literal)${name}`],
			['diff', '--name-only', '-z', '--', `:(literal)${name}`],
			['update-index', '--add', '--cacheinfo', `100644,${BLOB},${name}`],
			['checkout-index', '-f', '--', name],
			['update-index', '--add', '--cacheinfo', `100644,${TREE},${name}`],
		]);
	});
});

describe('discardHunkTransition', () => {
	it('undo applies the patch forward to the working tree, redo reverses it again', async () => {
		const applyPatch = vi.fn(async () => {});
		const {ctx, calls} = fakeCtx();
		const transition = discardHunkTransition('PATCH', applyPatch);

		await transition.undo(ctx);
		await transition.redo(ctx);

		expect(applyPatch.mock.calls).toEqual([['PATCH', 'restore'], ['PATCH', 'discard']]);
		expect(calls).toEqual([]);
	});
});

describe('backupWorkingTree', () => {
	it('saves tracked changes as a stash commit and untracked files as blobs', async () => {
		const {ctx, calls} = fakeCtx(args => {
			if (args[0] === 'stash') {
				return WIP + '\n';
			}
			if (args[0] === 'ls-files') {
				return 'dir/new.txt\0nested/\0b.txt\0';
			}
			if (args[0] === 'hash-object') {
				return `${BLOB}\n${BLOB_2}\n`;
			}
			return undefined;
		});

		expect(await backupWorkingTree(ctx.callGit)).toEqual({
			stashSha: WIP,
			untracked: [{path: 'dir/new.txt', blob: BLOB}, {path: 'b.txt', blob: BLOB_2}],
		});
		expect(calls).toEqual([
			['stash', 'create'],
			['ls-files', '--others', '--exclude-standard', '-z'],
			['hash-object', '-w', '--', 'dir/new.txt', 'b.txt'],
		]);
	});

	it('has no stash commit when no tracked file changed and skips hash-object with nothing untracked', async () => {
		const {ctx, calls} = fakeCtx();

		expect(await backupWorkingTree(ctx.callGit)).toEqual({stashSha: null, untracked: []});
		expect(calls).toHaveLength(2);
	});

	it('hashes many untracked files in batches', async () => {
		const paths = Array.from({length: 150}, (_, i) => `f${i}.txt`);
		const {ctx, calls} = fakeCtx(args => {
			if (args[0] === 'ls-files') {
				return paths.join('\0') + '\0';
			}
			if (args[0] === 'hash-object') {
				return args.slice(3).map(() => BLOB).join('\n') + '\n';
			}
			return undefined;
		});

		const backup = await backupWorkingTree(ctx.callGit);

		expect(backup.untracked).toHaveLength(150);
		expect(calls.filter(([command]) => command === 'hash-object').map(call => call.length - 3)).toEqual([100, 50]);
	});
});

describe('backupFile', () => {
	it('records a tracked file\'s index entry and takes its mode from it', async () => {
		const entry = `100755 ${TREE} 0\tbin/run\0`;
		const {ctx, calls} = fakeCtx(args => {
			if (args[0] === 'ls-files') {
				return entry;
			}
			return args[0] === 'hash-object' ? BLOB + '\n' : undefined;
		});

		expect(await backupFile(ctx.callGit, 'bin/run', 'tracked')).toEqual({blob: BLOB, mode: '100755', indexEntry: entry});
		expect(calls).toEqual([
			['ls-files', '-s', '-z', '--', ':(literal)bin/run'],
			['hash-object', '-w', '--', 'bin/run'],
		]);
	});

	it('gives an untracked file the regular mode and no index entry', async () => {
		const {ctx, calls} = fakeCtx(args => args[0] === 'hash-object' ? BLOB + '\n' : undefined);

		expect(await backupFile(ctx.callGit, 'new.txt', 'untracked')).toEqual({blob: BLOB, mode: '100644', indexEntry: ''});
		expect(calls).toEqual([['hash-object', '-w', '--', 'new.txt']]);
	});

	it('has no blob for a file missing from the working tree, but keeps its index entry', async () => {
		const entry = `100644 ${TREE} 0\tgone.txt\0`;
		const {ctx, calls} = fakeCtx(() => entry);

		expect(await backupFile(ctx.callGit, 'gone.txt', 'missing')).toEqual({blob: null, mode: '100644', indexEntry: entry});
		expect(calls).toEqual([['ls-files', '-s', '-z', '--', ':(literal)gone.txt']]);
	});

	it('refuses a symlink or submodule, whose content hash-object cannot read', async () => {
		const {ctx} = fakeCtx(args => args[0] === 'ls-files' ? `120000 ${TREE} 0\tlink\0` : undefined);

		await expect(backupFile(ctx.callGit, 'link', 'tracked')).rejects.toThrow();
	});
});

describe('discardAllTransition', () => {
	const untracked = [{path: 'dir/new.txt', blob: BLOB}, {path: 'b.txt', blob: BLOB_2}];

	it('undo puts back HEAD, the tracked changes, the untracked files and the index', async () => {
		const {ctx, calls} = fakeCtx();

		await discardAllTransition(before, WIP, untracked).undo(ctx);

		expect(calls).toEqual([
			['status', '--porcelain'],
			['<restoreRefsAndHead>', HEAD],
			['reset', '--hard', HEAD],
			['stash', 'apply', '--index', WIP],
			[
				'update-index', '--add',
				'--cacheinfo', `100644,${BLOB},dir/new.txt`,
				'--cacheinfo', `100644,${BLOB_2},b.txt`,
			],
			['checkout-index', '-f', '--', 'dir/new.txt', 'b.txt'],
			['update-index', '--force-remove', '--', 'dir/new.txt', 'b.txt'],
		]);
		// The index comes from the backup (stash apply --index), never from before.index.
		expect(calls.some(([command]) => command === 'read-tree')).toBe(false);
	});

	it('undo skips stash apply when only untracked files were discarded', async () => {
		const {ctx, calls} = fakeCtx();

		await discardAllTransition(before, null, untracked).undo(ctx);

		expect(calls.some(([command]) => command === 'stash')).toBe(false);
	});

	it('undo asks first when there are new changes', async () => {
		const {ctx, calls} = fakeCtx(args => args[0] === 'status' ? '?? x\n' : undefined);

		await expect(discardAllTransition(before, WIP, untracked).undo(ctx)).rejects.toBeInstanceOf(NeedsConfirm);
		expect(calls).toEqual([['status', '--porcelain']]);
	});

	it('redo backs up what is there now, then discards it', async () => {
		const {ctx, calls} = fakeCtx(args => {
			if (args[0] === 'stash' && args[1] === 'create') {
				return STASH_2 + '\n';
			}
			return undefined;
		});
		const transition = discardAllTransition(before, WIP, untracked);

		await transition.redo(ctx);

		expect(calls).toEqual([
			['stash', 'create'],
			['ls-files', '--others', '--exclude-standard', '-z'],
			['reset', '--hard', 'HEAD'],
			['clean', '-fd'],
		]);

		calls.length = 0;
		await transition.undo(ctx);

		// Staging made between undo and redo is in the redo's backup and comes back with it.
		expect(calls).toContainEqual(['stash', 'apply', '--index', STASH_2]);
		expect(calls.some(([command]) => command === 'update-index' || command === 'read-tree')).toBe(false);
	});
});

describe('hardResetTransition', () => {
	it('undo moves the branch back and restores the working tree like discard all', async () => {
		const {ctx, calls} = fakeCtx();

		await hardResetTransition(TARGET, before, WIP, [{path: 'u.txt', blob: BLOB}]).undo(ctx);

		expect(calls).toEqual([
			['status', '--porcelain'],
			['<restoreRefsAndHead>', HEAD],
			['reset', '--hard', HEAD],
			['stash', 'apply', '--index', WIP],
			['update-index', '--add', '--cacheinfo', `100644,${BLOB},u.txt`],
			['checkout-index', '-f', '--', 'u.txt'],
			['update-index', '--force-remove', '--', 'u.txt'],
		]);
	});

	it('redo backs up and resets to the target again', async () => {
		const {ctx, calls} = fakeCtx();

		await hardResetTransition(TARGET, before, null, []).redo(ctx);

		expect(calls).toEqual([
			['stash', 'create'],
			['ls-files', '--others', '--exclude-standard', '-z'],
			['reset', '--hard', TARGET],
		]);
	});
});

describe('odd file names', () => {
	const NAMES = ['příliš žluť.txt', ' lead.txt', 'test[1].txt'];

	it('stash pop undo reads the untracked names NUL-separated and cleans each one literally', async () => {
		const {ctx, calls} = fakeCtx(args => args[0] === 'ls-tree' ? NAMES.join('\0') + '\0' : undefined);

		await stashPopTransition({hash: STASH, message: 'wip', hasUntracked: true}, before).undo(ctx);

		expect(calls).toContainEqual(['clean', '-f', '--', ...NAMES.map(name => `:(literal)${name}`)]);
	});

	it('the working-tree backup keeps the names verbatim and hashes them as plain paths', async () => {
		const {ctx, calls} = fakeCtx(args => {
			if (args[0] === 'ls-files') {
				return NAMES.join('\0') + '\0';
			}
			return args[0] === 'hash-object' ? NAMES.map(() => BLOB).join('\n') + '\n' : undefined;
		});

		const backup = await backupWorkingTree(ctx.callGit);

		expect(backup.untracked.map(file => file.path)).toEqual(NAMES);
		expect(calls).toContainEqual(['hash-object', '-w', '--', ...NAMES]);

		calls.length = 0;
		await discardAllTransition(before, null, backup.untracked).undo(ctx);

		expect(calls).toContainEqual(['checkout-index', '-f', '--', ...NAMES]);
		expect(calls).toContainEqual(['update-index', '--force-remove', '--', ...NAMES]);
	});
});
