import {describe, it, expect, beforeEach, vi} from 'vitest';

const
	callGit = vi.fn<(...args: Array<string>) => Promise<string>>(),
	checkout = vi.fn<(name: string) => Promise<void>>(),
	checkoutNewBranch = vi.fn<(name: string, from?: string) => Promise<void>>(),
	gitDeleteBranch = vi.fn<(name: string, force?: boolean) => Promise<void>>(),
	gitDeleteRemoteBranch = vi.fn<(name: string, remote?: string) => Promise<void>>(),
	gitRenameBranch = vi.fn<(oldName: string, newName: string) => Promise<void>>(),
	order: Array<string> = [],
	record = vi.fn(async (label: string, _worktree: string, run: () => Promise<unknown>) => {
		order.push(`record:${label}`);

		const result = await run();

		order.push('record-done');

		return result;
	});

vi.mock('./useGit', () => ({
	useGit: () => ({
		callGit,
		checkout,
		checkoutNewBranch,
		deleteBranch: gitDeleteBranch,
		deleteRemoteBranch: gitDeleteRemoteBranch,
		renameBranch: gitRenameBranch,
		pushBranch: vi.fn(),
		setUpstream: vi.fn(),
	}),
}));

vi.mock('./useUndo', () => ({
	useUndo: () => ({record}),
}));

const {useBranches} = await import('./useBranches');

beforeEach(() => {
	vi.clearAllMocks();
	order.length = 0;
	callGit.mockResolvedValue('');
	gitDeleteRemoteBranch.mockImplementation(async () => {
		order.push('remote-delete');
	});
});

describe('useBranches undo recording', () => {
	it('records deleteBranch as a refs-only entry', async () => {
		await useBranches().deleteBranch('f');

		expect(record).toHaveBeenCalledWith('delete branch f', 'none', expect.any(Function));
		expect(gitDeleteBranch).toHaveBeenCalledWith('f', false);
	});

	it('records renameBranch', async () => {
		await useBranches().renameBranch('old', 'new');

		expect(record).toHaveBeenCalledWith('rename branch old to new', 'none', expect.any(Function));
		expect(gitRenameBranch).toHaveBeenCalledWith('old', 'new');
	});

	it('records switchBranch as a checkout', async () => {
		await useBranches().switchBranch('f');

		expect(record).toHaveBeenCalledWith('checkout f', 'checkout', expect.any(Function));
		expect(checkout).toHaveBeenCalledWith('f');
	});

	it('records createBranch as a checkout', async () => {
		await useBranches().createBranch('f', 'main');

		expect(record).toHaveBeenCalledWith('create branch f', 'checkout', expect.any(Function));
		expect(checkoutNewBranch).toHaveBeenCalledWith('f', 'main');
	});

	it('records checkoutForce as checkout -B', async () => {
		await useBranches().checkoutForce('f', 'abc');

		expect(record).toHaveBeenCalledWith('checkout f', 'checkout', expect.any(Function));
		expect(callGit).toHaveBeenCalledWith('checkout', '-B', 'f', 'abc');
	});

	it('runs the remote delete of deleteBranchBoth after the record resolved', async () => {
		await useBranches().deleteBranchBoth('f', 'origin');

		// Only the local half is undoable, and the label says so.
		expect(record).toHaveBeenCalledWith('delete local branch f', 'none', expect.any(Function));
		expect(gitDeleteBranch).toHaveBeenCalledWith('f', true);
		expect(order).toEqual(['record:delete local branch f', 'record-done', 'remote-delete']);
	});
});
