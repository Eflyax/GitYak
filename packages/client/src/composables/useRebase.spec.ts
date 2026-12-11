import {describe, it, expect, beforeEach, vi} from 'vitest';
import {ref} from 'vue';

const
	mergeBase = vi.fn<(a: string, b: string) => Promise<string>>(),
	logRange = vi.fn<(from: string, to: string) => Promise<Array<{hash: string; shortHash: string; subject: string}>>>(),
	rebaseOnto = vi.fn<(upstream: string) => Promise<void>>(),
	rebaseInteractive = vi.fn<(upstream: string, todo: string) => Promise<void>>(),
	writeFile = vi.fn<(path: string, content: string) => Promise<void>>(),
	switchBranch = vi.fn<(name: string) => Promise<void>>(),
	loadBranches = vi.fn<() => Promise<void>>(),
	loadStatus = vi.fn<() => Promise<void>>(),
	loadCommits = vi.fn<() => Promise<void>>(),
	selectCommit = vi.fn<(hash: string) => void>(),
	loadStashes = vi.fn<() => Promise<void>>(),
	currentBranch = ref<{name: string} | null>(null),
	conflictDetected = ref(false),
	record = vi.fn(async (_label: string, _worktree: string, run: () => Promise<unknown>) => run());

vi.mock('./useGit', () => ({
	useGit: () => ({mergeBase, logRange, rebaseOnto, rebaseInteractive, writeFile}),
}));

vi.mock('./useBranches', () => ({
	useBranches: () => ({currentBranch, switchBranch, loadBranches}),
}));

vi.mock('./useWorkingTree', () => ({
	useWorkingTree: () => ({loadStatus, conflictDetected}),
}));

vi.mock('./useCommits', () => ({
	useCommits: () => ({loadCommits, selectCommit}),
}));

vi.mock('./useUndo', () => ({
	useUndo: () => ({record}),
}));

vi.mock('./useStash', () => ({
	useStash: () => ({loadStashes}),
}));

const {useRebase} = await import('./useRebase');

const COMMIT = {hash: 'a'.repeat(40), shortHash: 'aaaaaaa', subject: 'Add a thing'};

beforeEach(() => {
	vi.clearAllMocks();
	useRebase().close();
	currentBranch.value = {name: 'master'};
	mergeBase.mockResolvedValue('b'.repeat(40));
	conflictDetected.value = false;
	rebaseOnto.mockReset();
	rebaseInteractive.mockReset();
	switchBranch.mockReset();
	loadStatus.mockReset();
	record.mockImplementation(async (_label, _worktree, run) => run());
});

describe('useRebase.open', () => {
	it('opens the editor when the source has commits of its own', async () => {
		logRange.mockResolvedValue([COMMIT]);

		const {open, show, steps} = useRebase();

		expect(await open('feature', 'master')).toBe(true);
		expect(show.value).toBe(true);
		expect(steps.value).toHaveLength(1);
		expect(rebaseOnto).not.toHaveBeenCalled();
	});

	// A branch whose tip *is* the merge base has nothing to replay, so there is no
	// plan to edit - but the rebase is still meaningful: it fast-forwards the branch
	// onto the target. Before this the call silently did nothing at all.
	it('fast-forwards instead of opening an empty editor when the source has no commits', async () => {
		logRange.mockResolvedValue([]);

		const {open, show} = useRebase();

		expect(await open('hotfix/GOV-269', 'master')).toBe(true);
		expect(show.value).toBe(false);
		expect(switchBranch).toHaveBeenCalledWith('hotfix/GOV-269');
		expect(rebaseOnto).toHaveBeenCalledWith('master');
		expect(loadBranches).toHaveBeenCalled();
		expect(loadCommits).toHaveBeenCalled();
	});

	it('skips the checkout when the source is already the current branch', async () => {
		logRange.mockResolvedValue([]);
		currentBranch.value = {name: 'hotfix/GOV-269'};

		const {open} = useRebase();

		await open('hotfix/GOV-269', 'master');

		expect(switchBranch).not.toHaveBeenCalled();
		expect(rebaseOnto).toHaveBeenCalledWith('master');
	});

	it('reports failure and leaves the editor closed when the fast-forward fails', async () => {
		logRange.mockResolvedValue([]);
		rebaseOnto.mockRejectedValue(new Error('git rebase exited 1'));

		const {open, show, running} = useRebase();

		await expect(open('hotfix/GOV-269', 'master')).rejects.toThrow('git rebase exited 1');
		expect(show.value).toBe(false);
		expect(running.value).toBe(false);
	});
});

describe('useRebase undo recording', () => {
	it('records execute once and switches branch inside the record', async () => {
		logRange.mockResolvedValue([COMMIT]);
		await useRebase().open('feat', 'main');

		const insideRecord: Array<boolean> = [];
		let inRecord = false;

		record.mockImplementation(async (_label, _worktree, run) => {
			inRecord = true;
			try {
				return await run();
			}
			finally {
				inRecord = false;
			}
		});
		switchBranch.mockImplementation(async () => {
			insideRecord.push(inRecord);
		});

		await useRebase().execute();

		expect(record).toHaveBeenCalledTimes(1);
		expect(record).toHaveBeenCalledWith('rebase feat onto main', 'checkout', expect.any(Function));
		expect(switchBranch).toHaveBeenCalledWith('feat');
		expect(insideRecord).toEqual([true]);
	});

	it('records fastForward', async () => {
		logRange.mockResolvedValue([]);

		await useRebase().open('feat', 'main');

		expect(record).toHaveBeenCalledWith('fast-forward feat to main', 'checkout', expect.any(Function));
	});

	it('reloads status before rethrowing a conflict so record sees the operation', async () => {
		logRange.mockResolvedValue([COMMIT]);
		await useRebase().open('feat', 'main');

		const calls: Array<string> = [];

		loadStatus.mockImplementation(async () => {
			calls.push('loadStatus');
			conflictDetected.value = false;
		});
		rebaseInteractive.mockRejectedValue(new Error('boom'));
		record.mockImplementation(async (_label, _worktree, run) => {
			try {
				return await run();
			}
			catch (error) {
				calls.push('record-saw-error');
				throw error;
			}
		});

		await expect(useRebase().execute()).rejects.toThrow('boom');
		expect(calls.slice(0, 2)).toEqual(['loadStatus', 'record-saw-error']);
	});

	it('hands a paused rebase to the staging panel but lets record see the failure', async () => {
		logRange.mockResolvedValue([COMMIT]);
		await useRebase().open('feat', 'main');

		let recordRejected = false;

		loadStatus.mockImplementation(async () => {
			conflictDetected.value = true;
		});
		rebaseInteractive.mockRejectedValue(new Error('conflict'));
		record.mockImplementation(async (_label, _worktree, run) => {
			try {
				return await run();
			}
			catch (error) {
				recordRejected = true;
				throw error;
			}
		});

		await expect(useRebase().execute()).resolves.toBeUndefined();
		expect(recordRejected).toBe(true);
		expect(selectCommit).toHaveBeenCalledWith('WORKING_TREE');
	});
});
