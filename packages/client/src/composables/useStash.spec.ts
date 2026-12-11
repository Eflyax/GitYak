import {describe, it, expect, beforeEach, vi} from 'vitest';

const
	callGit = vi.fn<(...args: Array<string>) => Promise<string>>(),
	stashSave = vi.fn<(message?: string) => Promise<void>>(),
	stashPop = vi.fn<(id: string) => Promise<void>>(),
	stashDrop = vi.fn<(id: string) => Promise<void>>(),
	touch = vi.fn(async () => {}),
	record = vi.fn(async (_label: string, _worktree: string, run: () => Promise<unknown>, _custom?: unknown) => run());

vi.mock('./useGit', () => ({
	useGit: () => ({callGit, stashSave, stashPop, stashDrop}),
}));

vi.mock('./useUndo', () => ({
	useUndo: () => ({record, touch}),
	NeedsConfirm: class extends Error {},
}));

const {useStash} = await import('./useStash');

const
	HASH = 'a'.repeat(40),
	PARENTS = `${'b'.repeat(40)} ${'c'.repeat(40)}`;

function listOf(...lines: Array<string>): string {
	return lines.join('\n') + '\n';
}

beforeEach(() => {
	vi.clearAllMocks();
	callGit.mockResolvedValue('');
});

describe('useStash.loadStashes', () => {
	// `git stash store -m` rewrites the *reflog* subject; the stash commit's own
	// subject is immutable. Asking for %s therefore shows the pre-rename name
	// forever, which made Rename look like a no-op. %gs is what `git stash list`
	// itself prints.
	it('asks git for the reflog subject, not the commit subject', async () => {
		await useStash().loadStashes();

		const args = callGit.mock.calls[0]!;

		expect(args).toContain('--format=%gd|%H|%P|%gs');
		expect(args.join(' ')).not.toContain('%s|');
		expect(args.join(' ')).not.toMatch(/\|%s$/);
	});

	it('parses the stash list into entries', async () => {
		callGit.mockResolvedValue(listOf(
			`stash@{0}|${HASH}|${PARENTS}|On master: work in progress`,
			`stash@{1}|${'d'.repeat(40)}|${'e'.repeat(40)}|renamed`,
		));

		const {loadStashes, stashes} = useStash();

		await loadStashes();

		expect(stashes.value).toHaveLength(2);
		expect(stashes.value[0]).toEqual({
			id: 'stash@{0}',
			hash: HASH,
			parentHash: PARENTS,
			message: 'On master: work in progress',
			isStash: true,
		});
		expect(stashes.value[1]!.message).toBe('renamed');
	});

	it('keeps pipes that are part of the message', async () => {
		callGit.mockResolvedValue(listOf(`stash@{0}|${HASH}|${PARENTS}|feat: a | b | c`));

		const {loadStashes, stashes} = useStash();

		await loadStashes();

		expect(stashes.value[0]!.message).toBe('feat: a | b | c');
	});
});

describe('useStash.renameStash', () => {
	// git has no `stash rename`: the entry is dropped and re-stored under the new
	// reflog message. Order matters - storing first would leave two entries for the
	// same commit, and the drop would then remove the wrong one.
	it('drops the entry and re-stores the same commit under the new message', async () => {
		const {renameStash} = useStash();

		await renameStash('stash@{1}', HASH, 'better name');

		expect(callGit.mock.calls[0]).toEqual(['stash', 'drop', 'stash@{1}']);
		expect(callGit.mock.calls[1]).toEqual(['stash', 'store', '-m', 'better name', HASH]);
	});

	it('reloads the list so the new name shows up', async () => {
		callGit.mockImplementation(async (...args) => args[1] === 'list'
			? listOf(`stash@{0}|${HASH}|${PARENTS}|better name`)
			: '');

		const {renameStash, stashes} = useStash();

		await renameStash('stash@{0}', HASH, 'better name');

		expect(stashes.value[0]!.message).toBe('better name');
	});

	// A failed drop must not re-store the commit: that would resurrect the stash
	// under a second reflog entry while the original is still there.
	it('does not store when the drop fails', async () => {
		callGit.mockRejectedValueOnce(new Error('fatal: log for refs/stash is empty'));

		const {renameStash} = useStash();

		await expect(renameStash('stash@{0}', HASH, 'better name'))
			.rejects.toThrow('log for refs/stash is empty');

		expect(callGit).toHaveBeenCalledTimes(1);
	});
});

describe('useStash undo recording', () => {
	const
		WIP = '9'.repeat(40),
		BEFORE = {head: {branch: 'main', sha: 'a'.repeat(40)}, refs: new Map(), index: null};

	// The fresh list read before the action; a third parent means the stash has untracked files.
	function withList(): void {
		callGit.mockImplementation(async (...args) => args[1] === 'list'
			? listOf(`stash@{0}|${WIP}|${'b'.repeat(40)}|On main: other`, `stash@{1}|${HASH}|${PARENTS} ${'d'.repeat(40)}|msg`)
			: '');
	}

	function transitionOf(callIndex = 0): {undo: unknown; redo: unknown} {
		const custom = record.mock.calls[callIndex]![3];

		return (typeof custom === 'function' ? custom(BEFORE) : custom) as {undo: unknown; redo: unknown};
	}

	it('records stashDrop with a custom transition', async () => {
		withList();

		await useStash().stashDrop('stash@{1}');

		expect(record).toHaveBeenCalledWith('drop stash "msg"', 'custom', expect.any(Function), expect.anything());
		expect(stashDrop).toHaveBeenCalledWith('stash@{1}');
		expect(transitionOf()).toEqual({undo: expect.any(Function), redo: expect.any(Function)});
	});

	it('records stashPop', async () => {
		withList();

		await useStash().stashPop('stash@{1}');

		expect(record).toHaveBeenCalledWith('pop stash "msg"', 'custom', expect.any(Function), expect.anything());
		expect(stashPop).toHaveBeenCalledWith('stash@{1}');
		expect(transitionOf()).toEqual({undo: expect.any(Function), redo: expect.any(Function)});
	});

	it('stashApply applies the stash and records it', async () => {
		withList();

		await useStash().stashApply('stash@{0}');

		expect(record).toHaveBeenCalledWith('apply stash "On main: other"', 'custom', expect.any(Function), expect.anything());
		expect(callGit).toHaveBeenCalledWith('stash', 'apply', 'stash@{0}');
		expect(transitionOf()).toEqual({undo: expect.any(Function), redo: expect.any(Function)});
	});

	it('records stashSave under its message', async () => {
		await useStash().stashSave('msg');

		expect(record).toHaveBeenCalledWith('stash "msg"', 'custom', expect.any(Function), expect.anything());
		expect(stashSave).toHaveBeenCalledWith('msg');
	});

	it('a save that stashes nothing leaves no entry and still succeeds', async () => {
		await expect(useStash().stashSave('msg')).resolves.toBeUndefined();

		// record drops the entry when the action throws; stashSave swallows that sentinel.
		await expect(record.mock.results[0]!.value).rejects.toThrow();
		expect(touch).not.toHaveBeenCalled();
	});

	it('a save whose new stash cannot be read back succeeds unrecorded and accepts the new refs/stash', async () => {
		let reads = 0;
		callGit.mockImplementation(async (...args) => {
			if (args[0] === 'for-each-ref' && ++reads === 2) {
				throw new Error('fatal: unable to read');
			}
			return '';
		});

		await expect(useStash().stashSave('msg')).resolves.toBeUndefined();

		expect(stashSave).toHaveBeenCalledWith('msg');
		await expect(record.mock.results[0]!.value).rejects.toThrow();
		expect(touch).toHaveBeenCalledOnce();
	});

	it('a save that created a stash records it', async () => {
		let top = '';
		callGit.mockImplementation(async (...args) => args[0] === 'for-each-ref' ? top : '');
		stashSave.mockImplementationOnce(async () => {
			top = HASH;
		});

		await useStash().stashSave('msg');

		await expect(record.mock.results[0]!.value).resolves.toBeUndefined();
	});

	it('records an unnamed stashSave', async () => {
		await useStash().stashSave();

		expect(record).toHaveBeenCalledWith('stash changes', 'custom', expect.any(Function), expect.anything());
	});

	it('pops a stash it cannot find in the list without recording', async () => {
		await useStash().stashPop('stash@{7}');

		expect(record).not.toHaveBeenCalled();
		expect(stashPop).toHaveBeenCalledWith('stash@{7}');
	});

	it('tells the undo stack that a rename moved refs/stash', async () => {
		await useStash().renameStash('stash@{1}', HASH, 'better name');

		expect(touch).toHaveBeenCalledOnce();
	});
});
