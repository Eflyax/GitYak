import {describe, expect, it} from 'vitest';
import {findRepositories, isSkippedFolder} from './repoScan';
import type {IScanEntry, TListFolder} from './repoScan';

// A folder tree as nested objects: an object is a folder, `true` a file.
type TTree = {[name: string]: TTree | true};

function fakeFs(tree: TTree): {list: TListFolder; listed: Array<string>} {
	const listed: Array<string> = [];

	function at(path: string): TTree | undefined {
		let node: TTree | true | undefined = tree;

		for (const part of path.split('/').filter(Boolean)) {
			node = node === true || node === undefined ? undefined : node[part];
		}

		return node === true ? undefined : node;
	}

	return {
		listed,
		list: async path => {
			listed.push(path);

			const node = at(path);

			if (!node) throw new Error(`ENOENT: ${path}`);

			return Object.entries(node).map(([name, child]): IScanEntry => ({name, isDirectory: child !== true}));
		},
	};
}

const REPO = {'.git': {}, 'README.md': true} as const satisfies TTree;

describe('findRepositories', () => {
	it('finds repositories at any depth within the limit, sorted', async () => {
		const {list} = fakeFs({
			home: {
				work: {beta: REPO, alpha: REPO, client: {web: REPO}},
				notes: {'todo.txt': true},
			},
		});

		expect(await findRepositories(list, '/home')).toEqual([
			'/home/work/alpha',
			'/home/work/beta',
			'/home/work/client/web',
		]);
	});

	it('does not search inside a repository', async () => {
		const {list, listed} = fakeFs({root: {app: {'.git': {}, packages: {lib: REPO}}}});

		expect(await findRepositories(list, '/root')).toEqual(['/root/app']);
		expect(listed).not.toContain('/root/app/packages');
	});

	it('returns the chosen folder itself when it is a repository', async () => {
		const {list} = fakeFs({repo: REPO});

		expect(await findRepositories(list, '/repo')).toEqual(['/repo']);
	});

	it('counts a .git file - a worktree or a submodule - as a repository', async () => {
		const {list} = fakeFs({root: {worktree: {'.git': true}}});

		expect(await findRepositories(list, '/root')).toEqual(['/root/worktree']);
	});

	it('skips hidden and dependency folders', async () => {
		const {list, listed} = fakeFs({root: {'.cache': {x: REPO}, node_modules: {y: REPO}, vendor: {z: REPO}, src: REPO}});

		expect(await findRepositories(list, '/root')).toEqual(['/root/src']);
		expect(listed).toEqual(['/root', '/root/src']);
	});

	it('stops at the depth limit', async () => {
		const {list} = fakeFs({a: {b: {c: {deep: REPO}}, shallow: REPO}});

		expect(await findRepositories(list, '/a', {maxDepth: 2})).toEqual(['/a/shallow']);
		expect(await findRepositories(list, '/a', {maxDepth: 3})).toEqual(['/a/b/c/deep', '/a/shallow']);
	});

	it('passes over a subfolder it cannot read, but fails when the chosen folder cannot be read', async () => {
		const {list} = fakeFs({root: {ok: REPO}});
		const failing: TListFolder = path => path === '/root/locked' ? Promise.reject(new Error('EACCES')) : list(path);
		const withLocked: TListFolder = async path => path === '/root'
			? [...await list(path), {name: 'locked', isDirectory: true}]
			: failing(path);

		expect(await findRepositories(withLocked, '/root')).toEqual(['/root/ok']);
		await expect(findRepositories(list, '/missing')).rejects.toThrow('ENOENT');
	});

	it('stops when cancelled and reports progress per folder', async () => {
		const {list} = fakeFs({root: {a: REPO, b: REPO, c: REPO}});
		const progress: Array<number> = [];
		let cancelled = false;

		const found = await findRepositories(list, '/root', {
			concurrency: 1,
			isCancelled: () => cancelled,
			onProgress: scanned => {
				progress.push(scanned);
				if (scanned === 2) cancelled = true;
			},
		});

		expect(found).toEqual(['/root/a']);
		expect(progress).toEqual([1, 2]);
	});

	it('works from the filesystem root', async () => {
		const {list} = fakeFs({srv: REPO});

		expect(await findRepositories(list, '/')).toEqual(['/srv']);
	});
});

describe('isSkippedFolder', () => {
	it('skips hidden and dependency folders only', () => {
		expect(isSkippedFolder('.git')).toBe(true);
		expect(isSkippedFolder('node_modules')).toBe(true);
		expect(isSkippedFolder('src')).toBe(false);
	});
});
