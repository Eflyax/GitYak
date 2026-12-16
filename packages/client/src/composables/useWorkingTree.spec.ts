import {describe, it, expect, vi} from 'vitest';

const
	callGit = vi.fn<(...args: Array<string>) => Promise<string>>(async () => ''),
	// No operation marker exists: every probe read fails.
	call = vi.fn(async () => { throw new Error('ENOENT'); });

vi.mock('./useGit', () => ({useGit: () => ({callGit})}));
vi.mock('./useWebSocket', () => ({useWebSocket: () => ({call})}));
vi.mock('./useProject', () => ({useProject: () => ({currentProject: {value: {path: '/repo'}}})}));
vi.mock('./useUndo', () => ({useUndo: () => ({})}));

const {useWorkingTree} = await import('./useWorkingTree');

describe('useWorkingTree.loadStatus', () => {
	// A plain `git status` takes .git/index.lock to refresh the index; the repo watcher reports
	// that as a change and refreshes again, which ran `git status` once a second forever.
	it('runs git status without optional locks', async () => {
		await useWorkingTree().loadStatus();

		const status = callGit.mock.calls.find(args => args.includes('status'));

		expect(status?.slice(0, 2)).toEqual(['--no-optional-locks', 'status']);
	});
});
