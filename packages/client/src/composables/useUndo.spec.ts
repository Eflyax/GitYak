import {describe, it, expect, beforeEach, vi} from 'vitest';
import {ref} from 'vue';
import type {ISnapshot} from '@/domain/services/undoSnapshot';
import type {ICustomTransition, ITransitionContext} from './useUndo';

const
	callGit = vi.fn<(...args: Array<string>) => Promise<string>>(),
	loadStatus = vi.fn<() => Promise<void>>(),
	loadBranches = vi.fn<() => Promise<void>>(),
	loadCommits = vi.fn<() => Promise<void>>(),
	loadStashes = vi.fn<() => Promise<void>>(),
	operationKind = ref<string | null>(null),
	currentProject = ref<{id: string} | null>({id: 'p1'});

vi.mock('./useGit', () => ({
	useGit: () => ({callGit}),
}));

vi.mock('./useProject', () => ({
	useProject: () => ({currentProject}),
}));

vi.mock('./useWorkingTree', () => ({
	useWorkingTree: () => ({operationKind, loadStatus}),
}));

vi.mock('./useBranches', () => ({
	useBranches: () => ({loadBranches}),
}));

vi.mock('./useCommits', () => ({
	useCommits: () => ({loadCommits}),
}));

vi.mock('./useStash', () => ({
	useStash: () => ({loadStashes}),
}));

const {useUndo, NeedsConfirm} = await import('./useUndo');

const
	SHA_A = 'a'.repeat(40),
	SHA_B = 'b'.repeat(40),
	SHA_C = 'c'.repeat(40),
	SHA_F = 'f'.repeat(40),
	SHA_S = '5'.repeat(40),
	TREE_1 = '1'.repeat(40),
	TREE_2 = '2'.repeat(40);

/**
 * A tiny in-memory repository behind the mocked `callGit`: it answers the snapshot reads and
 * applies the writes a transition issues, so a second undo reads the state the first one left.
 */
interface IFakeRepo {
	refs: Map<string, string>;
	symbolic: string | null; // full ref name, null = detached
	detachedSha: string;
	index: string | null; // null = write-tree fails (unmerged entries)
	porcelain: Array<string>;
	missing: Set<string>;
	mergeReadTreeFails: boolean;
	rejectOnce: string | null; // the next call whose joined args start with this rejects
	onCall: ((args: Array<string>) => void) | null;
}

let repo: IFakeRepo;

const WRITE_COMMANDS = new Set(['update-ref', 'symbolic-ref', 'reset', 'read-tree']);

function headSha(): string | undefined {
	return repo.symbolic === null ? repo.detachedSha : repo.refs.get(repo.symbolic);
}

async function fakeGit(...args: Array<string>): Promise<string> {
	const [command, ...rest] = args;

	repo.onCall?.(args);
	if (repo.rejectOnce !== null && args.join(' ').startsWith(repo.rejectOnce)) {
		repo.rejectOnce = null;
		throw new Error(`fatal: ${command} failed`);
	}

	switch (command) {
		case 'for-each-ref':
			return [...repo.refs].map(([name, sha]) => `${name} ${sha}\n`).join('');
		case 'symbolic-ref':
			if (rest[0] === '-q') {
				if (repo.symbolic === null) {
					throw new Error('');
				}
				return repo.symbolic + '\n';
			}
			repo.symbolic = rest[1]!;
			return '';
		case 'rev-parse': {
			const sha = headSha();
			if (sha === undefined) {
				throw new Error('fatal: ambiguous argument \'HEAD\': unknown revision');
			}
			return sha + '\n';
		}
		case 'write-tree':
			if (repo.index === null) {
				throw new Error('error: you need to resolve your current index first');
			}
			return repo.index + '\n';
		case 'cat-file':
			if (repo.missing.has(rest[1]!)) {
				throw new Error('fatal: Not a valid object name');
			}
			return '';
		case 'status':
			return repo.porcelain.map(line => line + '\n').join('');
		case 'update-ref':
			if (rest[0] === '-d') {
				repo.refs.delete(rest[1]!);
			}
			else if (rest[0] === '--no-deref') {
				repo.symbolic = null;
				repo.detachedSha = rest[2]!;
			}
			else {
				repo.refs.set(rest[0]!, rest[1]!);
			}
			return '';
		case 'reset': {
			const sha = rest[1]!;
			if (repo.symbolic === null) {
				repo.detachedSha = sha;
			}
			else {
				repo.refs.set(repo.symbolic, sha);
			}
			return '';
		}
		case 'read-tree':
			if (rest[0] === '-m') {
				if (repo.mergeReadTreeFails) {
					throw new Error('error: Entry \'a.txt\' not uptodate. Cannot merge.');
				}
				return '';
			}
			repo.index = rest[0]!;
			return '';
		default:
			return '';
	}
}

function gitCalls(): Array<Array<string>> {
	return callGit.mock.calls.map(call => [...call]);
}

function writes(): Array<Array<string>> {
	return gitCalls().filter(([command, flag]) => WRITE_COMMANDS.has(command!) && flag !== '-q');
}

function commands(name: string): Array<Array<string>> {
	return gitCalls().filter(([command]) => command === name);
}

async function settle(): Promise<void> {
	for (let i = 0; i < 10; i++) {
		await new Promise(resolve => setTimeout(resolve, 0));
	}
}

function deleteBranch(name: string): () => Promise<void> {
	return async () => {
		repo.refs.delete(`refs/heads/${name}`);
	};
}

function commit(sha: string, tree: string): () => Promise<void> {
	return async () => {
		repo.refs.set(repo.symbolic!, sha);
		repo.index = tree;
	};
}

async function recordDeleteBranch(): Promise<void> {
	await useUndo().record('delete branch feature/x', 'none', deleteBranch('feature/x'));
}

beforeEach(async () => {
	repo = {
		refs: new Map([
			['refs/heads/main', SHA_A],
			['refs/heads/feature/x', SHA_F],
		]),
		symbolic: 'refs/heads/main',
		detachedSha: SHA_A,
		index: TREE_1,
		porcelain: [],
		missing: new Set(),
		mergeReadTreeFails: false,
		rejectOnce: null,
		onCall: null,
	};
	operationKind.value = null;
	currentProject.value = {id: 'p1'};
	await settle();

	const {clear, discardPending} = useUndo();
	discardPending();
	clear();

	vi.clearAllMocks();
	callGit.mockImplementation(fakeGit);
	loadStatus.mockResolvedValue();
	loadBranches.mockResolvedValue();
	loadCommits.mockResolvedValue();
	loadStashes.mockResolvedValue();
});

describe('useUndo.readSnapshot', () => {
	it('reads refs, symbolic HEAD, HEAD sha and the index tree', async () => {
		const snapshot = await useUndo().readSnapshot();

		expect(commands('for-each-ref')[0]).toEqual([
			'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags', 'refs/stash',
		]);
		expect(commands('symbolic-ref')[0]).toEqual(['symbolic-ref', '-q', 'HEAD']);
		expect(commands('rev-parse')[0]).toEqual(['rev-parse', 'HEAD']);
		expect(commands('write-tree')[0]).toEqual(['write-tree']);
		expect(snapshot.head).toEqual({branch: 'main', sha: SHA_A});
		expect(snapshot.refs.get('refs/heads/feature/x')).toBe(SHA_F);
		expect(snapshot.index).toBe(TREE_1);
	});

	it('treats a rejected symbolic-ref as a detached HEAD and a failed write-tree as no index', async () => {
		repo.symbolic = null;
		repo.detachedSha = SHA_C;
		repo.index = null;

		const snapshot = await useUndo().readSnapshot();

		expect(snapshot.head).toEqual({branch: null, sha: SHA_C});
		expect(snapshot.index).toBeNull();
	});
});

describe('useUndo.record', () => {
	it('records an entry and leaves redo empty', async () => {
		await recordDeleteBranch();

		const {undoLabel, redoLabel} = useUndo();

		expect(undoLabel.value).toBe('delete branch feature/x');
		expect(redoLabel.value).toBeNull();
	});

	it('returns what the action returned', async () => {
		const result = await useUndo().record('create tag v1', 'none', async () => 42);

		expect(result).toBe(42);
	});

	it('records nothing when the action throws without a conflict', async () => {
		const {record, undoLabel, busy} = useUndo();

		await expect(record('delete branch feature/x', 'none', async () => {
			throw new Error('boom');
		})).rejects.toThrow('boom');

		expect(undoLabel.value).toBeNull();
		expect(busy.value).toBe(false);
	});

	it('records a nested record as part of the outer one', async () => {
		const {record, undoLabel} = useUndo();

		await record('rebase feat onto main', 'checkout', async () => {
			await record('checkout feat', 'checkout', async () => {
				repo.symbolic = 'refs/heads/feature/x';
			});
			repo.refs.set('refs/heads/feature/x', SHA_C);
		});

		expect(undoLabel.value).toBe('rebase feat onto main');
		await useUndo().undo();
		expect(useUndo().undoLabel.value).toBeNull();
	});

	it('keeps only the 50 newest entries', async () => {
		const {record, undo} = useUndo();

		for (let i = 0; i < 51; i++) {
			await record(`create tag t${i}`, 'none', async () => {
				repo.refs.set(`refs/tags/t${i}`, SHA_C);
			});
		}

		for (let i = 50; i >= 1; i--) {
			expect(await undo()).toEqual({status: 'done', label: `create tag t${i}`});
		}
		expect(await undo()).toEqual({status: 'empty'});
		expect(repo.refs.has('refs/tags/t0')).toBe(true);
		expect(repo.refs.has('refs/tags/t1')).toBe(false);
	});

	it('empties the redo stack on a new entry', async () => {
		const {record, undo, redoLabel} = useUndo();

		await recordDeleteBranch();
		await undo();
		expect(redoLabel.value).toBe('delete branch feature/x');

		await record('create tag v1', 'none', async () => {
			repo.refs.set('refs/tags/v1', SHA_A);
		});

		expect(redoLabel.value).toBeNull();
	});

	// R2: a fresh repository has no HEAD commit, so `rev-parse HEAD` fails; the action must
	// still run, it just cannot be undone.
	it('runs the action unrecorded when the before snapshot cannot be read', async () => {
		repo.refs.clear();
		const action = vi.fn(async () => {
			repo.refs.set('refs/heads/main', SHA_A);
			return 'ok';
		});

		const result = await useUndo().record('commit "initial"', 'soft', action);

		expect(result).toBe('ok');
		expect(action).toHaveBeenCalledOnce();
		expect(useUndo().undoLabel.value).toBeNull();
	});

	it('records nothing when the after snapshot cannot be read', async () => {
		const result = await useUndo().record('delete branch main', 'none', async () => {
			repo.refs.delete('refs/heads/main');
			return 'ok';
		});

		expect(result).toBe('ok');
		expect(useUndo().undoLabel.value).toBeNull();
	});
});

describe('useUndo.verify', () => {
	// R3: nothing to invalidate, so no git calls land in the activity log.
	it('makes no git calls when there is nothing to protect', async () => {
		await useUndo().verify();

		expect(callGit).not.toHaveBeenCalled();
	});

	it('does nothing while a record is running', async () => {
		await recordDeleteBranch();
		const {record, verify, undoLabel, reason} = useUndo();

		let release!: () => void;
		const running = record('create tag v1', 'none', () => new Promise<void>(resolve => {
			release = resolve;
		}));
		await settle();
		repo.refs.set('refs/tags/v1', SHA_A);
		callGit.mockClear();

		try {
			await verify();

			expect(callGit).not.toHaveBeenCalled();
			expect(reason.value).toBeNull();
		}
		finally {
			// Never leave the record open: it would make every later record a nested one.
			release();
			await running;
		}
		expect(undoLabel.value).toBe('create tag v1');
	});

	it('keeps the stack when the snapshot matches', async () => {
		await recordDeleteBranch();

		await useUndo().verify();

		expect(useUndo().undoLabel.value).toBe('delete branch feature/x');
		expect(useUndo().reason.value).toBeNull();
	});

	it('clears both stacks with reason external when HEAD moved', async () => {
		const {record, undo, verify, undoLabel, redoLabel, reason} = useUndo();
		await recordDeleteBranch();
		await record('create tag v1', 'none', async () => {
			repo.refs.set('refs/tags/v1', SHA_A);
		});
		await undo();

		repo.refs.set('refs/heads/main', SHA_B);
		await verify();

		expect(undoLabel.value).toBeNull();
		expect(redoLabel.value).toBeNull();
		expect(reason.value).toBe('external');
	});

	// R10: stage/unstage is not undoable and only changes the index tree.
	it('ignores a change that only touches the index', async () => {
		await useUndo().record('commit "x"', 'soft', commit(SHA_B, TREE_2));

		repo.index = '3'.repeat(40);
		await useUndo().verify();

		expect(useUndo().undoLabel.value).toBe('commit "x"');
		expect(useUndo().reason.value).toBeNull();

		const outcome = await useUndo().undo();

		expect(outcome).toEqual({status: 'done', label: 'commit "x"'});
		expect(commands('reset')).toEqual([['reset', '--soft', SHA_A]]);
		expect(repo.index).toBe(TREE_1);
	});

	// M1: write-tree takes index.lock; only record reads the index.
	it('reads refs and HEAD without write-tree', async () => {
		await recordDeleteBranch();
		callGit.mockClear();

		await useUndo().verify();
		await useUndo().touch();
		await useUndo().undo();

		expect(commands('for-each-ref').length).toBeGreaterThan(0);
		expect(commands('write-tree')).toEqual([]);
	});

	it('touch() after a tag change keeps the stack and moves expected', async () => {
		const {touch, verify, undoLabel, reason} = useUndo();
		await recordDeleteBranch();

		repo.refs.set('refs/tags/v9', SHA_C);
		await touch();
		await verify();

		expect(undoLabel.value).toBe('delete branch feature/x');
		expect(reason.value).toBeNull();
	});
});

describe('useUndo.undo checks', () => {
	it('reports empty when there is nothing to undo or redo', async () => {
		expect(await useUndo().undo()).toEqual({status: 'empty'});
		expect(await useUndo().redo()).toEqual({status: 'empty'});
	});

	it('reports external and clears when the repository changed since the last action', async () => {
		await recordDeleteBranch();
		repo.refs.set('refs/heads/main', SHA_B);

		const outcome = await useUndo().undo();

		expect(outcome).toEqual({status: 'external'});
		expect(useUndo().undoLabel.value).toBeNull();
		expect(useUndo().reason.value).toBe('external');
		expect(writes()).toEqual([]);
	});

	it('drops the entry and writes nothing when an object is missing', async () => {
		await recordDeleteBranch();
		repo.missing.add(SHA_F);

		const outcome = await useUndo().undo();

		expect(outcome).toEqual({status: 'missing-object', label: 'delete branch feature/x'});
		expect(commands('cat-file')).toContainEqual(['cat-file', '-e', SHA_F]);
		expect(commands('update-ref')).toEqual([]);
		expect(writes()).toEqual([]);
		expect(useUndo().undoLabel.value).toBeNull();
	});

	it('refreshes the views after an external change and after a missing object', async () => {
		await recordDeleteBranch();
		repo.refs.set('refs/heads/main', SHA_B);

		expect(await useUndo().undo()).toEqual({status: 'external'});
		expect(loadBranches).toHaveBeenCalledOnce();
		expect(loadCommits).toHaveBeenCalledOnce();
		expect(loadStatus).toHaveBeenCalledOnce();
		expect(loadStashes).toHaveBeenCalledOnce();

		vi.clearAllMocks();
		callGit.mockImplementation(fakeGit);
		repo.refs.set('refs/heads/feature/x', SHA_F);
		await recordDeleteBranch();
		repo.missing.add(SHA_F);

		expect(await useUndo().undo()).toMatchObject({status: 'missing-object'});
		expect(loadBranches).toHaveBeenCalledOnce();
		expect(loadStatus).toHaveBeenCalledOnce();
	});

	it('refreshes the views when reading the current state fails', async () => {
		await recordDeleteBranch();
		repo.rejectOnce = 'for-each-ref';

		expect(await useUndo().undo()).toMatchObject({status: 'failed', label: 'delete branch feature/x'});
		expect(loadBranches).toHaveBeenCalledOnce();
		expect(useUndo().undoLabel.value).toBe('delete branch feature/x');
	});

	it('refreshes branches, commits, status and stashes after a transition', async () => {
		await recordDeleteBranch();

		await useUndo().undo();

		expect(loadBranches).toHaveBeenCalled();
		expect(loadCommits).toHaveBeenCalled();
		expect(loadStatus).toHaveBeenCalled();
		expect(loadStashes).toHaveBeenCalled();
	});
});

describe('useUndo busy reasons', () => {
	it('reports busy with reason action while a recorded action is still running', async () => {
		await recordDeleteBranch();

		let release!: () => void;
		const running = useUndo().record('create tag v1', 'none', () => new Promise<void>(resolve => {
			release = resolve;
		}));
		await settle();

		try {
			expect(await useUndo().undo()).toEqual({status: 'busy', reason: 'action'});
		}
		finally {
			release();
			await running;
		}
	});

	it('reports busy with reason action while another undo is running', async () => {
		await recordDeleteBranch();

		let release!: () => void;
		repo.onCall = args => {
			if (args[0] === 'cat-file') {
				repo.onCall = null;
				callGit.mockImplementationOnce(() => new Promise<string>(resolve => {
					release = () => resolve('');
				}));
			}
		};
		const first = useUndo().undo();
		await settle();

		try {
			expect(await useUndo().redo()).toEqual({status: 'empty'});
			expect(await useUndo().undo()).toEqual({status: 'busy', reason: 'action'});
		}
		finally {
			release?.();
			await first;
		}
	});
});

describe('useUndo transitions: none', () => {
	it('restores a deleted branch with a single update-ref and no reset', async () => {
		await recordDeleteBranch();
		callGit.mockClear();

		const outcome = await useUndo().undo();

		expect(outcome).toEqual({status: 'done', label: 'delete branch feature/x'});
		expect(commands('update-ref')).toEqual([['update-ref', 'refs/heads/feature/x', SHA_F]]);
		expect(commands('reset')).toEqual([]);
		expect(repo.refs.get('refs/heads/feature/x')).toBe(SHA_F);
		expect(useUndo().redoLabel.value).toBe('delete branch feature/x');
	});

	it('redo deletes the branch again', async () => {
		await recordDeleteBranch();
		await useUndo().undo();
		callGit.mockClear();

		const outcome = await useUndo().redo();

		expect(outcome).toEqual({status: 'done', label: 'delete branch feature/x'});
		expect(commands('update-ref')).toEqual([['update-ref', '-d', 'refs/heads/feature/x']]);
		expect(repo.refs.has('refs/heads/feature/x')).toBe(false);
		expect(useUndo().undoLabel.value).toBe('delete branch feature/x');
	});

	it('points HEAD back at the old name when undoing a rename of the current branch', async () => {
		repo.refs = new Map([['refs/heads/old', SHA_A]]);
		repo.symbolic = 'refs/heads/old';
		await useUndo().record('rename branch old to new', 'none', async () => {
			repo.refs.delete('refs/heads/old');
			repo.refs.set('refs/heads/new', SHA_A);
			repo.symbolic = 'refs/heads/new';
		});
		callGit.mockClear();

		await useUndo().undo();

		// HEAD's branch and HEAD go first: a failure later never leaves HEAD on a deleted ref.
		expect(writes()).toEqual([
			['update-ref', 'refs/heads/old', SHA_A],
			['symbolic-ref', 'HEAD', 'refs/heads/old'],
			['update-ref', '-d', 'refs/heads/new'],
		]);
		expect(repo.symbolic).toBe('refs/heads/old');
	});

	it('deletes a ref that blocks HEAD\'s branch by name (feat/x vs feat) before writing it', async () => {
		repo.refs = new Map([['refs/heads/feat', SHA_A]]);
		repo.symbolic = 'refs/heads/feat';
		await useUndo().record('rename branch feat to feat/x', 'none', async () => {
			repo.refs.delete('refs/heads/feat');
			repo.refs.set('refs/heads/feat/x', SHA_A);
			repo.symbolic = 'refs/heads/feat/x';
		});
		callGit.mockClear();

		await useUndo().undo();

		expect(writes()).toEqual([
			['update-ref', '-d', 'refs/heads/feat/x'],
			['update-ref', 'refs/heads/feat', SHA_A],
			['symbolic-ref', 'HEAD', 'refs/heads/feat'],
		]);
	});

	it('moves HEAD off a branch before deleting it when undoing create branch', async () => {
		await useUndo().record('create branch new', 'checkout', async () => {
			repo.refs.set('refs/heads/new', SHA_A);
			repo.symbolic = 'refs/heads/new';
		});
		callGit.mockClear();

		expect(await useUndo().undo()).toEqual({status: 'done', label: 'create branch new'});

		expect(writes()).toEqual([
			['read-tree', '-m', '-u', SHA_A, SHA_A],
			['symbolic-ref', 'HEAD', 'refs/heads/main'],
			['update-ref', '-d', 'refs/heads/new'],
			['read-tree', TREE_1],
		]);
		expect(repo.refs.has('refs/heads/new')).toBe(false);
	});

	it('detaches HEAD before deleting the branch it pointed at', async () => {
		repo.symbolic = null;
		repo.detachedSha = SHA_C;
		await useUndo().record('create branch new', 'checkout', async () => {
			repo.refs.set('refs/heads/new', SHA_C);
			repo.symbolic = 'refs/heads/new';
		});
		callGit.mockClear();

		await useUndo().undo();

		expect(writes().filter(([command]) => command !== 'read-tree')).toEqual([
			['update-ref', '--no-deref', 'HEAD', SHA_C],
			['update-ref', '-d', 'refs/heads/new'],
		]);
	});

	it('restores a detached HEAD with update-ref --no-deref', async () => {
		repo.symbolic = null;
		repo.detachedSha = SHA_A;
		await useUndo().record('checkout ' + SHA_B.slice(0, 7), 'none', async () => {
			repo.detachedSha = SHA_B;
		});
		callGit.mockClear();

		await useUndo().undo();

		expect(writes()).toEqual([['update-ref', '--no-deref', 'HEAD', SHA_A]]);
	});

	it('never writes refs/stash', async () => {
		await useUndo().record('stash', 'none', async () => {
			repo.refs.set('refs/stash', SHA_S);
		});
		callGit.mockClear();

		await useUndo().undo();
		await useUndo().redo();

		expect(commands('update-ref').filter(call => call.includes('refs/stash'))).toEqual([]);
	});
});

describe('useUndo transitions: soft', () => {
	it('resets HEAD softly and restores the index', async () => {
		await useUndo().record('commit "x"', 'soft', commit(SHA_B, TREE_2));
		callGit.mockClear();

		await useUndo().undo();

		expect(writes()).toEqual([
			['update-ref', 'refs/heads/main', SHA_A],
			['symbolic-ref', 'HEAD', 'refs/heads/main'],
			['reset', '--soft', SHA_A],
			['read-tree', TREE_1],
		]);
		expect(repo.index).toBe(TREE_1);
	});

	it('skips read-tree when the target index is unknown', async () => {
		repo.index = null;
		await useUndo().record('commit "x"', 'soft', commit(SHA_B, TREE_2));
		callGit.mockClear();

		await useUndo().undo();

		expect(commands('reset')).toEqual([['reset', '--soft', SHA_A]]);
		expect(commands('read-tree')).toEqual([]);
	});

	it('two undos in a row each start from the state the previous one left', async () => {
		const {record, undo} = useUndo();
		await recordDeleteBranch();
		await record('commit "x"', 'soft', commit(SHA_B, TREE_2));
		callGit.mockClear();

		expect(await undo()).toEqual({status: 'done', label: 'commit "x"'});
		expect(commands('reset')).toEqual([['reset', '--soft', SHA_A]]);
		callGit.mockClear();

		expect(await undo()).toEqual({status: 'done', label: 'delete branch feature/x'});
		expect(commands('update-ref')).toEqual([['update-ref', 'refs/heads/feature/x', SHA_F]]);
		expect(commands('reset')).toEqual([]);
		expect(repo.refs.get('refs/heads/main')).toBe(SHA_A);
		expect(repo.refs.get('refs/heads/feature/x')).toBe(SHA_F);
	});
});

describe('useUndo transitions: checkout', () => {
	async function recordCheckout(): Promise<void> {
		await useUndo().record('checkout feature/x', 'checkout', async () => {
			repo.symbolic = 'refs/heads/feature/x';
			repo.index = TREE_2;
		});
		callGit.mockClear();
	}

	it('moves the working tree with read-tree -m -u when it can', async () => {
		await recordCheckout();

		const outcome = await useUndo().undo();

		expect(outcome).toEqual({status: 'done', label: 'checkout feature/x'});
		expect(writes()).toEqual([
			['read-tree', '-m', '-u', SHA_F, SHA_A],
			['symbolic-ref', 'HEAD', 'refs/heads/main'],
			['read-tree', TREE_1],
		]);
	});

	it('asks for confirmation before writing anything when local changes block it', async () => {
		await recordCheckout();
		repo.mergeReadTreeFails = true;
		repo.porcelain = [' M a.txt', '?? b.txt'];

		const outcome = await useUndo().undo();

		expect(outcome).toEqual({status: 'needs-confirm', label: 'checkout feature/x', dirtyFiles: 2});
		expect(commands('update-ref')).toEqual([]);
		expect(writes()).toEqual([['read-tree', '-m', '-u', SHA_F, SHA_A]]);
		expect(useUndo().undoLabel.value).toBe('checkout feature/x');
	});

	it('falls back to reset --hard when forced', async () => {
		await recordCheckout();
		repo.mergeReadTreeFails = true;
		repo.porcelain = [' M a.txt', '?? b.txt'];

		const outcome = await useUndo().undo({force: true});

		expect(outcome).toEqual({status: 'done', label: 'checkout feature/x'});
		expect(writes()).toEqual([
			['read-tree', '-m', '-u', SHA_F, SHA_A],
			['symbolic-ref', 'HEAD', 'refs/heads/main'],
			['reset', '--hard', SHA_A],
			['read-tree', TREE_1],
		]);
	});
});

describe('useUndo transitions: hard', () => {
	async function recordHard(): Promise<void> {
		await useUndo().record('reset --hard to bbbbbbb', 'hard', commit(SHA_B, TREE_2));
		callGit.mockClear();
	}

	it('asks for confirmation before any write when the working tree is dirty', async () => {
		await recordHard();
		repo.porcelain = [' M a.txt'];

		const outcome = await useUndo().undo();

		expect(outcome).toEqual({status: 'needs-confirm', label: 'reset --hard to bbbbbbb', dirtyFiles: 1});
		expect(writes()).toEqual([]);
	});

	it('resets hard and restores the index when forced', async () => {
		await recordHard();
		repo.porcelain = [' M a.txt'];

		const outcome = await useUndo().undo({force: true});

		expect(outcome).toEqual({status: 'done', label: 'reset --hard to bbbbbbb'});
		expect(writes()).toEqual([
			['update-ref', 'refs/heads/main', SHA_A],
			['symbolic-ref', 'HEAD', 'refs/heads/main'],
			['reset', '--hard', SHA_A],
			['read-tree', TREE_1],
		]);
	});

	it('goes ahead without asking when the working tree is clean', async () => {
		await recordHard();

		expect(await useUndo().undo()).toEqual({status: 'done', label: 'reset --hard to bbbbbbb'});
		expect(commands('reset')).toEqual([['reset', '--hard', SHA_A]]);
	});
});

describe('useUndo transitions: custom', () => {
	it('hands the transition a context that restores refs and HEAD', async () => {
		let before: ISnapshot | null = null;
		const custom: ICustomTransition = {
			undo: vi.fn(async (ctx: ITransitionContext) => {
				await ctx.restoreRefsAndHead(before!);
				await ctx.restoreIndex(before!);
			}),
			redo: vi.fn(async () => {}),
		};

		before = await useUndo().readSnapshot();
		await useUndo().record('discard all changes', 'custom', commit(SHA_B, TREE_2), custom);
		callGit.mockClear();

		const outcome = await useUndo().undo();

		expect(outcome).toEqual({status: 'done', label: 'discard all changes'});
		expect(custom.undo).toHaveBeenCalledOnce();
		expect(vi.mocked(custom.undo).mock.calls[0]![0].force).toBe(false);
		expect(writes()).toEqual([
			['update-ref', 'refs/heads/main', SHA_A],
			['symbolic-ref', 'HEAD', 'refs/heads/main'],
			['read-tree', TREE_1],
		]);

		await useUndo().redo({force: true});

		expect(custom.redo).toHaveBeenCalledOnce();
		expect(vi.mocked(custom.redo).mock.calls[0]![0].force).toBe(true);
	});

	it('converts a NeedsConfirm thrown by the transition and keeps the entry', async () => {
		const custom: ICustomTransition = {
			undo: async () => {
				throw new NeedsConfirm(3);
			},
			redo: async () => {},
		};
		await useUndo().record('drop stash "wip"', 'custom', async () => {}, custom);

		const outcome = await useUndo().undo();

		expect(outcome).toEqual({status: 'needs-confirm', label: 'drop stash "wip"', dirtyFiles: 3});
		expect(useUndo().undoLabel.value).toBe('drop stash "wip"');
	});

	it('reports a git failure and keeps the entry for a retry', async () => {
		const custom: ICustomTransition = {
			undo: async () => {
				throw new Error('fatal: cannot lock ref');
			},
			redo: async () => {},
		};
		await useUndo().record('drop stash "wip"', 'custom', async () => {}, custom);

		const outcome = await useUndo().undo();

		expect(outcome).toEqual({status: 'failed', label: 'drop stash "wip"', message: 'fatal: cannot lock ref'});
		expect(useUndo().undoLabel.value).toBe('drop stash "wip"');
		expect(useUndo().busy.value).toBe(false);
	});

	it('builds the transition from the before snapshot record read, once the action succeeded', async () => {
		const undoSpy = vi.fn(async (_snapshot: ISnapshot) => {});
		const factory = vi.fn((snapshot: ISnapshot): ICustomTransition => ({
			undo: async () => undoSpy(snapshot),
			redo: async () => {},
		}));

		await useUndo().record('discard all changes', 'custom', async () => {
			expect(factory).not.toHaveBeenCalled();
			repo.index = TREE_2;
		}, factory);

		expect(factory).toHaveBeenCalledOnce();
		expect(factory.mock.calls[0]![0]).toMatchObject({head: {branch: 'main', sha: SHA_A}, index: TREE_1});

		await useUndo().undo();

		expect(undoSpy).toHaveBeenCalledWith(factory.mock.calls[0]![0]);
	});

	it('does not build the transition when the action fails', async () => {
		const factory = vi.fn((): ICustomTransition => ({undo: async () => {}, redo: async () => {}}));

		await expect(useUndo().record('discard all changes', 'custom', async () => {
			throw new Error('boom');
		}, factory)).rejects.toThrow('boom');

		expect(factory).not.toHaveBeenCalled();
		expect(useUndo().undoLabel.value).toBeNull();
	});
});

describe('useUndo writes only what the entry changed (R12)', () => {
	it('leaves a tag that a fetch added after the entry alone', async () => {
		await recordDeleteBranch();
		repo.refs.set('refs/tags/v9', SHA_C);
		await useUndo().touch();
		callGit.mockClear();

		expect(await useUndo().undo()).toEqual({status: 'done', label: 'delete branch feature/x'});

		expect(commands('update-ref')).toEqual([['update-ref', 'refs/heads/feature/x', SHA_F]]);
		expect(repo.refs.get('refs/tags/v9')).toBe(SHA_C);
	});

	it('leaves the fetched tag alone on redo too', async () => {
		await recordDeleteBranch();
		await useUndo().undo();
		repo.refs.set('refs/tags/v9', SHA_C);
		await useUndo().touch();
		callGit.mockClear();

		expect(await useUndo().redo()).toEqual({status: 'done', label: 'delete branch feature/x'});

		expect(commands('update-ref')).toEqual([['update-ref', '-d', 'refs/heads/feature/x']]);
		expect(repo.refs.get('refs/tags/v9')).toBe(SHA_C);
	});
});

describe('useUndo branchesOnly entries (pull)', () => {
	async function recordPull(): Promise<void> {
		await useUndo().record('pull', 'checkout', async () => {
			repo.refs.set('refs/heads/main', SHA_B);
			// Auto-followed by the fetch half of the pull.
			repo.refs.set('refs/tags/v2', SHA_B);
		}, undefined, {branchesOnly: true});
		callGit.mockClear();
	}

	it('undo moves the branch back and keeps a tag the pull fetched', async () => {
		await recordPull();

		expect(await useUndo().undo()).toEqual({status: 'done', label: 'pull'});

		expect(commands('update-ref')).toEqual([['update-ref', 'refs/heads/main', SHA_A]]);
		expect(repo.refs.get('refs/heads/main')).toBe(SHA_A);
		expect(repo.refs.get('refs/tags/v2')).toBe(SHA_B);
	});

	it('redo moves the branch forward again', async () => {
		await recordPull();
		await useUndo().undo();
		callGit.mockClear();

		expect(await useUndo().redo()).toEqual({status: 'done', label: 'pull'});

		expect(commands('update-ref')).toEqual([['update-ref', 'refs/heads/main', SHA_B]]);
		expect(repo.refs.get('refs/tags/v2')).toBe(SHA_B);
	});

	it('a pending pull keeps the option once it is closed', async () => {
		await expect(useUndo().record('pull', 'checkout', async () => {
			repo.refs.set('refs/tags/v2', SHA_B);
			operationKind.value = 'merge';
			repo.index = null;
			throw new Error('CONFLICT');
		}, undefined, {branchesOnly: true})).rejects.toThrow('CONFLICT');

		repo.refs.set('refs/heads/main', SHA_C);
		repo.index = TREE_2;
		operationKind.value = null;
		await settle();

		expect(await useUndo().undo()).toEqual({status: 'done', label: 'pull'});
		expect(repo.refs.get('refs/heads/main')).toBe(SHA_A);
		expect(repo.refs.get('refs/tags/v2')).toBe(SHA_B);
	});
});

describe('useUndo partial failures (M6)', () => {
	it('reports failed when a built-in step rejects and a retry finishes from the partial state', async () => {
		await useUndo().record('commit "x"', 'soft', commit(SHA_B, TREE_2));
		repo.rejectOnce = 'reset --soft';
		callGit.mockClear();

		const first = await useUndo().undo();

		expect(first).toEqual({status: 'failed', label: 'commit "x"', message: 'fatal: reset failed'});
		expect(commands('update-ref')).toEqual([['update-ref', 'refs/heads/main', SHA_A]]);
		expect(useUndo().undoLabel.value).toBe('commit "x"');
		expect(useUndo().busy.value).toBe(false);
		callGit.mockClear();

		const retry = await useUndo().undo();

		expect(retry).toEqual({status: 'done', label: 'commit "x"'});
		expect(writes()).toEqual([
			['symbolic-ref', 'HEAD', 'refs/heads/main'],
			['reset', '--soft', SHA_A],
			['read-tree', TREE_1],
		]);
		expect(repo.refs.get('refs/heads/main')).toBe(SHA_A);
		expect(repo.index).toBe(TREE_1);
	});

	it('reports failed, not needs-confirm, when read-tree -m -u rejects on a clean tree', async () => {
		await useUndo().record('checkout feature/x', 'checkout', async () => {
			repo.symbolic = 'refs/heads/feature/x';
		});
		repo.mergeReadTreeFails = true;
		callGit.mockClear();

		const outcome = await useUndo().undo();

		expect(outcome).toMatchObject({status: 'failed', label: 'checkout feature/x'});
		expect(writes()).toEqual([['read-tree', '-m', '-u', SHA_F, SHA_A]]);
		expect(useUndo().undoLabel.value).toBe('checkout feature/x');
	});
});

describe('useUndo pending entries', () => {
	async function startConflictedMerge(): Promise<void> {
		await expect(useUndo().record('merge feature/x into main', 'checkout', async () => {
			operationKind.value = 'merge';
			repo.index = null;
			throw new Error('CONFLICT');
		})).rejects.toThrow('CONFLICT');
	}

	it('holds the entry while the operation is in progress and closes it when it ends', async () => {
		await startConflictedMerge();

		expect(useUndo().undoLabel.value).toBeNull();
		expect(useUndo().busy.value).toBe(true);
		expect(await useUndo().undo()).toEqual({status: 'empty'});

		repo.refs.set('refs/heads/main', SHA_C);
		repo.index = TREE_2;
		operationKind.value = null;
		await settle();

		expect(useUndo().undoLabel.value).toBe('merge feature/x into main');
		expect(useUndo().busy.value).toBe(false);

		callGit.mockClear();
		expect(await useUndo().undo()).toEqual({status: 'done', label: 'merge feature/x into main'});
		expect(repo.refs.get('refs/heads/main')).toBe(SHA_A);
	});

	it('reports busy for an undo while the operation is in progress', async () => {
		await recordDeleteBranch();
		await startConflictedMerge();

		expect(useUndo().undoLabel.value).toBe('delete branch feature/x');
		expect(await useUndo().undo()).toEqual({status: 'busy', reason: 'operation'});
	});

	it('verify() leaves the stack alone while an entry is pending', async () => {
		await recordDeleteBranch();
		await startConflictedMerge();
		callGit.mockClear();

		await useUndo().verify();

		expect(callGit).not.toHaveBeenCalled();
		expect(useUndo().undoLabel.value).toBe('delete branch feature/x');
	});

	it('an unrelated failure during the conflict keeps the original pending entry', async () => {
		await startConflictedMerge();

		await expect(useUndo().record('checkout main', 'checkout', async () => {
			throw new Error('error: you need to resolve your current index first');
		})).rejects.toThrow('resolve');

		repo.refs.set('refs/heads/main', SHA_C);
		repo.index = TREE_2;
		operationKind.value = null;
		await settle();

		expect(useUndo().undoLabel.value).toBe('merge feature/x into main');
		expect(await useUndo().undo()).toEqual({status: 'done', label: 'merge feature/x into main'});
		expect(await useUndo().undo()).toEqual({status: 'empty'});
	});

	it('a recorded action that concludes the operation folds into the pending entry', async () => {
		await startConflictedMerge();

		await useUndo().record('commit "Merge feature/x"', 'soft', async () => {
			repo.refs.set('refs/heads/main', SHA_C);
			repo.index = TREE_2;
			operationKind.value = null;
		});
		await settle();

		expect(useUndo().undoLabel.value).toBe('merge feature/x into main');
		expect(await useUndo().undo()).toEqual({status: 'done', label: 'merge feature/x into main'});
		expect(repo.refs.get('refs/heads/main')).toBe(SHA_A);
		expect(await useUndo().undo()).toEqual({status: 'empty'});
	});

	it('discardPending() before the operation ends records nothing', async () => {
		await startConflictedMerge();

		useUndo().discardPending();
		operationKind.value = null;
		await settle();

		expect(useUndo().undoLabel.value).toBeNull();
		expect(useUndo().busy.value).toBe(false);
	});
});

describe('useUndo record during a transition (M2)', () => {
	it('runs the action unrecorded and keeps the redo stack', async () => {
		const inner = vi.fn(async () => {});
		const custom: ICustomTransition = {
			undo: async () => {
				await useUndo().record('stash "inner"', 'custom', inner);
			},
			redo: async () => {},
		};
		await useUndo().record('drop stash "wip"', 'custom', async () => {}, custom);

		expect(await useUndo().undo()).toEqual({status: 'done', label: 'drop stash "wip"'});

		expect(inner).toHaveBeenCalledOnce();
		expect(useUndo().undoLabel.value).toBeNull();
		expect(useUndo().redoLabel.value).toBe('drop stash "wip"');
	});
});

describe('useUndo project switch', () => {
	it('records nothing when the project changes while the action runs', async () => {
		await useUndo().record('delete branch feature/x', 'none', async () => {
			repo.refs.delete('refs/heads/feature/x');
			currentProject.value = {id: 'p2'};
		});
		await settle();

		expect(useUndo().undoLabel.value).toBeNull();
	});

	it('leaves no pending entry when the project changes during a conflicted action', async () => {
		await expect(useUndo().record('merge feature/x into main', 'checkout', async () => {
			currentProject.value = {id: 'p2'};
			operationKind.value = 'merge';
			throw new Error('CONFLICT');
		})).rejects.toThrow('CONFLICT');
		await settle();

		operationKind.value = null;
		await settle();

		expect(useUndo().busy.value).toBe(false);
		expect(useUndo().undoLabel.value).toBeNull();
	});

	it('stops an undo before writing when the project changes mid-transition', async () => {
		await recordDeleteBranch();
		repo.onCall = args => {
			if (args[0] === 'cat-file') {
				currentProject.value = {id: 'p2'};
			}
		};
		callGit.mockClear();

		const outcome = await useUndo().undo();

		expect(outcome).toEqual({status: 'external'});
		expect(writes()).toEqual([]);
		expect(repo.refs.has('refs/heads/feature/x')).toBe(false);
		expect(useUndo().undoLabel.value).toBeNull();
		expect(useUndo().redoLabel.value).toBeNull();
	});

	it('drops the entry instead of moving it when the project changes while the last write runs', async () => {
		await recordDeleteBranch();
		repo.onCall = args => {
			if (args[0] === 'update-ref') {
				currentProject.value = {id: 'p2'};
			}
		};
		callGit.mockClear();

		const outcome = await useUndo().undo();

		expect(outcome).toEqual({status: 'external'});
		expect(useUndo().undoLabel.value).toBeNull();
		expect(useUndo().redoLabel.value).toBeNull();
		expect(useUndo().reason.value).toBeNull();
		expect(loadBranches).not.toHaveBeenCalled();
	});

	it('clears instead of keeping a retry baseline when the project changes during a failing write', async () => {
		await useUndo().record('commit "x"', 'soft', commit(SHA_B, TREE_2));
		repo.rejectOnce = 'reset --soft';
		repo.onCall = args => {
			if (args[0] === 'reset') {
				currentProject.value = {id: 'p2'};
			}
		};
		callGit.mockClear();

		const outcome = await useUndo().undo();

		expect(outcome).toEqual({status: 'external'});
		expect(useUndo().undoLabel.value).toBeNull();
		expect(useUndo().redoLabel.value).toBeNull();
		expect(useUndo().reason.value).toBeNull();
		expect(loadBranches).not.toHaveBeenCalled();
	});

	it('clears the stacks when the current project changes', async () => {
		await recordDeleteBranch();

		currentProject.value = {id: 'p2'};
		await settle();

		expect(useUndo().undoLabel.value).toBeNull();
		expect(useUndo().reason.value).toBeNull();
	});
});
