import {computed, effectScope, readonly, ref, shallowRef, watch} from 'vue';
import {parseSnapshot, refUpdates, shasToVerify, sameRefsAndHead} from '@/domain/services/undoSnapshot';
import type {IRefUpdate, ISnapshot} from '@/domain/services/undoSnapshot';
import {useGit} from './useGit';
import {useWorkingTree} from './useWorkingTree';
import {useProject} from './useProject';
import {useBranches} from './useBranches';
import {useCommits} from './useCommits';
import {useStash} from './useStash';

/**
 * How a transition treats the working tree and index once refs and HEAD are in place:
 * - `none`: refs and HEAD only (branch/tag create, delete, rename).
 * - `soft`: `reset --soft` + the index tree back; the working tree is never touched.
 * - `checkout`: carry the working tree over like `git checkout` does; ask before overwriting.
 * - `hard`: `reset --hard`; ask first when there are uncommitted changes. No caller yet (hard
 *   reset backs up the working tree in a custom transition); kept for actions that need no backup.
 * - `custom`: the entry's own `ICustomTransition` does everything.
 */
export type TWorktreeMode = 'none' | 'soft' | 'checkout' | 'hard' | 'custom';

type TCallGit = (...args: string[]) => Promise<string>;

export interface ITransitionContext {
	/** Refuses to run once the user switched projects, so a transition never spans two repos. */
	callGit: TCallGit;
	/**
	 * Steps 1-2 of a transition: HEAD (symbolic or detached, together with the branch it points
	 * at), then the other local branches and tags.
	 * Only the refs this entry changed are written: the difference between the entry's other end
	 * (`after` when undoing, `before` when redoing) and `to`, minus what the repository already
	 * has. Refs that appeared since (tags auto-followed by a fetch) are left alone.
	 */
	restoreRefsAndHead(to: ISnapshot): Promise<void>;
	/** `read-tree <to.index>`; does nothing when the snapshot has no index tree. */
	restoreIndex(to: ISnapshot): Promise<void>;
	/** The user already agreed to overwrite uncommitted changes; skip the `NeedsConfirm` check. */
	force: boolean;
}

export interface ICustomTransition {
	undo(ctx: ITransitionContext): Promise<void>;
	redo(ctx: ITransitionContext): Promise<void>;
}

/**
 * What `record` takes as the custom transition: the transition itself, or a factory that gets
 * the `before` snapshot `record` read. The factory runs only once the action succeeded (or
 * stopped on a conflict), so it may read values the action captured.
 */
export type TCustomTransitionSource = ICustomTransition | ((before: ISnapshot) => ICustomTransition);

export interface IRecordOptions {
	/**
	 * Undo/redo writes only local branches (and HEAD), never tags. For pull: tags its fetch
	 * auto-followed are remote state, like any fetch, and stay.
	 */
	branchesOnly?: boolean;
}

export interface IUndoEntry extends IRecordOptions {
	label: string;
	before: ISnapshot;
	after: ISnapshot;
	worktree: TWorktreeMode;
	custom?: ICustomTransition;
}

export type TUndoOutcome =
	| {status: 'done'; label: string}
	| {status: 'empty'}
	// `operation`: a merge/rebase/cherry-pick/revert is in progress or stopped on a conflict;
	// `action`: another GitYak action or undo/redo is still running.
	| {status: 'busy'; reason: 'operation' | 'action'}
	| {status: 'external'}
	| {status: 'missing-object'; label: string}
	| {status: 'needs-confirm'; label: string; dirtyFiles: number}
	| {status: 'failed'; label: string; message: string};

/**
 * Thrown by a transition, before it writes anything, when it would overwrite uncommitted
 * changes and the caller did not pass `force`. `undo()`/`redo()` turn it into `needs-confirm`.
 */
export class NeedsConfirm extends Error {
	readonly dirtyFiles: number;

	constructor(dirtyFiles: number) {
		super(`Undo would replace uncommitted changes in ${dirtyFiles} files`);
		this.name = 'NeedsConfirm';
		this.dirtyFiles = dirtyFiles;
	}
}

type TDirection = 'undo' | 'redo';

interface IPendingEntry extends IRecordOptions {
	label: string;
	before: ISnapshot;
	worktree: TWorktreeMode;
	custom?: ICustomTransition;
}

const STACK_LIMIT = 50;

const
	undoStack = shallowRef<ReadonlyArray<IUndoEntry>>([]),
	redoStack = shallowRef<ReadonlyArray<IUndoEntry>>([]),
	// The snapshot the repository should be in if nothing outside GitYak touched it.
	expected = shallowRef<ISnapshot | null>(null),
	// A merge/rebase/cherry-pick/revert that stopped on a conflict: closed when it finishes.
	pending = shallowRef<IPendingEntry | null>(null),
	transitioning = ref(false),
	reason = ref<'external' | null>(null);

// Nesting depth of `record`. Not reactive: only guards, nothing renders it.
let depth = 0;

let watchersStarted = false;

function top(stack: ReadonlyArray<IUndoEntry>): IUndoEntry | null {
	return stack[stack.length - 1] ?? null;
}

function hasNothingToProtect(): boolean {
	return undoStack.value.length === 0 && redoStack.value.length === 0 && pending.value === null;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function countLines(output: string): number {
	return output.split('\n').filter(line => line.trim() !== '').length;
}

/** Thrown by the transition's `callGit` once `currentProject` is no longer the one it started in. */
class ProjectSwitched extends Error {
	constructor() {
		super('The project changed during undo');
		this.name = 'ProjectSwitched';
	}
}

/**
 * `withIndex: false` skips `write-tree`, which takes index.lock and can collide with staging;
 * the external-change check ignores the index anyway, so only `record` needs it.
 */
async function readState(git: TCallGit, withIndex: boolean): Promise<ISnapshot> {
	const [forEachRef, symbolicHead, headSha, indexTree] = await Promise.all([
		git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags', 'refs/stash'),
		// Exit 1 means a detached HEAD; the transport rejects on any non-zero exit.
		git('symbolic-ref', '-q', 'HEAD').then(out => out.trim() || null, () => null),
		git('rev-parse', 'HEAD').then(out => out.trim()),
		// Fails while the index has unmerged entries; the transition then leaves the index alone.
		withIndex ? git('write-tree').then(out => out.trim() || null, () => null) : Promise.resolve(null),
	]);

	return parseSnapshot({forEachRef, symbolicHead, headSha, indexTree});
}

function readSnapshot(): Promise<ISnapshot> {
	return readState(useGit().callGit, true);
}

function readRefsAndHead(): Promise<ISnapshot> {
	return readState(useGit().callGit, false);
}

function clear(why?: 'external'): void {
	undoStack.value = [];
	redoStack.value = [];
	expected.value = null;
	pending.value = null;
	reason.value = why ?? null;
}

function pushEntry(entry: IUndoEntry): void {
	undoStack.value = [...undoStack.value, entry].slice(-STACK_LIMIT);
	redoStack.value = [];
	expected.value = entry.after;
	reason.value = null;
}

async function closePending(open: IPendingEntry): Promise<void> {
	try {
		const after = await readSnapshot();

		if (pending.value === open) {
			pushEntry({...open, after});
		}
	}
	catch {
		// Without an `after` there is nothing to go back from; the entry is dropped below.
	}
	finally {
		if (pending.value === open) {
			pending.value = null;
		}
	}
}

// Started on the first `useUndo()` rather than at import: useBranches/useWorkingTree import this
// module too, and a detached scope keeps the watchers alive past the component that called first.
function startWatchers(): void {
	if (watchersStarted) {
		return;
	}
	watchersStarted = true;

	const
		{operationKind} = useWorkingTree(),
		{currentProject} = useProject();

	effectScope(true).run(() => {
		watch(operationKind, (kind, previous) => {
			const open = pending.value;

			if (kind === null && previous !== null && open !== null) {
				void closePending(open);
			}
		});

		watch(() => currentProject.value?.id, () => clear());
	});
}

export function useUndo() {
	startWatchers();

	const
		{callGit} = useGit(),
		{operationKind, loadStatus} = useWorkingTree(),
		{currentProject} = useProject(),
		{loadBranches} = useBranches(),
		{loadCommits} = useCommits(),
		{loadStashes} = useStash();

	const
		undoLabel = computed(() => top(undoStack.value)?.label ?? null),
		redoLabel = computed(() => top(redoStack.value)?.label ?? null),
		busy = computed(() => operationKind.value !== null || pending.value !== null || transitioning.value);

	async function record<T>(
		label: string,
		worktree: TWorktreeMode,
		run: () => Promise<T>,
		custom?: TCustomTransitionSource,
		options: IRecordOptions = {},
	): Promise<T> {
		depth++;
		try {
			// Nested in another record, inside an undo/redo, or while a merge/rebase is stopped:
			// the action belongs to what is already running (a commit that concludes a merge is
			// folded into the pending entry, which the operationKind watcher closes).
			if (depth > 1 || transitioning.value || operationKind.value !== null || pending.value !== null) {
				return await run();
			}

			// callGit resolves the repository at call time; a switch mid-action must not mix repos.
			const
				projectId = currentProject.value?.id,
				sameProject = (): boolean => currentProject.value?.id === projectId;

			let before: ISnapshot;
			try {
				before = await readSnapshot();
			}
			catch {
				// No HEAD yet (fresh repository) or similar: the action must still happen.
				return await run();
			}

			const transition = (): ICustomTransition | undefined => typeof custom === 'function' ? custom(before) : custom;

			let result: T;
			try {
				result = await run();
			}
			catch (error) {
				// The wrappers reload status before rethrowing, so a conflict shows up here.
				if (operationKind.value !== null && sameProject()) {
					pending.value = {label, before, worktree, custom: transition(), ...options};
				}
				throw error;
			}

			let after: ISnapshot;
			try {
				after = await readSnapshot();
			}
			catch {
				return result;
			}

			if (sameProject()) {
				pushEntry({label, before, after, worktree, custom: transition(), ...options});
			}
			return result;
		}
		finally {
			depth--;
		}
	}

	async function touch(): Promise<void> {
		if (hasNothingToProtect()) {
			return;
		}

		try {
			expected.value = await readRefsAndHead();
		}
		catch {
			// The next verify() compares against the old snapshot and clears if it must.
		}
	}

	async function verify(): Promise<void> {
		// A running action, a transition or an unfinished conflict all change the repository
		// legitimately; whoever finishes them sets `expected`.
		if (depth > 0 || transitioning.value || pending.value !== null || hasNothingToProtect()) {
			return;
		}

		let current: ISnapshot;
		try {
			current = await readRefsAndHead();
		}
		catch {
			return;
		}

		if (depth > 0 || transitioning.value || pending.value !== null) {
			return;
		}
		if (expected.value === null || !sameRefsAndHead(current, expected.value)) {
			clear('external');
		}
	}

	function discardPending(): void {
		pending.value = null;
	}

	async function dirtyFileCount(git: TCallGit): Promise<number> {
		return countLines(await git('status', '--porcelain'));
	}

	// R12: only the refs the entry itself changed, and only where the repository differs from the
	// target - a retry after a partial failure skips what is already done, and refs created since
	// (fetched tags accepted by touch()) are neither deleted nor rewritten.
	function entryRefUpdates(entry: IUndoEntry, direction: TDirection, current: ISnapshot, to: ISnapshot): Array<IRefUpdate> {
		const from = direction === 'undo' ? entry.after : entry.before;

		return refUpdates(from, to).filter(update => (!entry.branchesOnly || update.ref.startsWith('refs/heads/'))
			&& (update.sha === null
				? current.refs.has(update.ref)
				: current.refs.get(update.ref) !== update.sha));
	}

	function writeRef(git: TCallGit, update: IRefUpdate): Promise<string> {
		return update.sha === null
			? git('update-ref', '-d', update.ref)
			: git('update-ref', update.ref, update.sha);
	}

	// HEAD (and the branch it is going to point at) is written first: should a later write fail,
	// HEAD never points at a ref that was already deleted, which would break every following read.
	async function restoreRefsAndHead(git: TCallGit, updates: ReadonlyArray<IRefUpdate>, to: ISnapshot): Promise<void> {
		if (to.head.branch === null) {
			await git('update-ref', '--no-deref', 'HEAD', to.head.sha);
			for (const update of updates) {
				await writeRef(git, update);
			}
			return;
		}

		const
			headRef = `refs/heads/${to.head.branch}`,
			headWrite = updates.find(update => update.ref === headRef && update.sha !== null),
			// A ref one level above or below (feat vs feat/x) cannot coexist with it: delete it first.
			blocking = headWrite
				? updates.filter(update => update.sha === null
					&& (update.ref.startsWith(`${headRef}/`) || headRef.startsWith(`${update.ref}/`)))
				: [],
			first = [...blocking, ...(headWrite ? [headWrite] : [])];

		for (const update of first) {
			await writeRef(git, update);
		}
		await git('symbolic-ref', 'HEAD', headRef);
		for (const update of updates.filter(candidate => !first.includes(candidate))) {
			await writeRef(git, update);
		}
	}

	function restoreIndexWith(git: TCallGit): (to: ISnapshot) => Promise<void> {
		return async to => {
			if (to.index !== null) {
				await git('read-tree', to.index);
			}
		};
	}

	async function goto(
		git: TCallGit,
		current: ISnapshot,
		to: ISnapshot,
		entry: IUndoEntry,
		direction: TDirection,
		force: boolean,
	): Promise<void> {
		const
			restoreIndex = restoreIndexWith(git),
			restoreRefs = (): Promise<void> => restoreRefsAndHead(git, entryRefUpdates(entry, direction, current, to), to);

		switch (entry.worktree) {
			case 'none':
				await restoreRefs();
				return;

			case 'soft':
				await restoreRefs();
				await git('reset', '--soft', to.head.sha);
				await restoreIndex(to);
				return;

			case 'checkout': {
				// Runs before any ref moves: it compares two explicit trees, and if local changes
				// block it nothing has been written yet.
				let carried = true;
				try {
					await git('read-tree', '-m', '-u', current.head.sha, to.head.sha);
				}
				catch (error) {
					if (error instanceof ProjectSwitched) {
						throw error;
					}
					const dirtyFiles = await dirtyFileCount(git);
					if (dirtyFiles === 0) {
						throw error;
					}
					if (!force) {
						throw new NeedsConfirm(dirtyFiles);
					}
					carried = false;
				}

				await restoreRefs();
				if (!carried) {
					await git('reset', '--hard', to.head.sha);
				}
				await restoreIndex(to);
				return;
			}

			case 'hard': {
				if (!force) {
					const dirtyFiles = await dirtyFileCount(git);
					if (dirtyFiles > 0) {
						throw new NeedsConfirm(dirtyFiles);
					}
				}

				await restoreRefs();
				await git('reset', '--hard', to.head.sha);
				await restoreIndex(to);
				return;
			}

			case 'custom': {
				if (!entry.custom) {
					throw new Error(`"${entry.label}" has no custom transition`);
				}

				const ctx: ITransitionContext = {
					callGit: git,
					restoreRefsAndHead: target => restoreRefsAndHead(
						git,
						entryRefUpdates(entry, direction, current, target),
						target,
					),
					restoreIndex,
					force,
				};

				await (direction === 'undo' ? entry.custom.undo(ctx) : entry.custom.redo(ctx));
				return;
			}
		}
	}

	async function refresh(): Promise<void> {
		await Promise.allSettled([loadBranches(), loadCommits(), loadStatus(), loadStashes()]);
	}

	async function step(direction: TDirection, force: boolean): Promise<TUndoOutcome> {
		const
			source = direction === 'undo' ? undoStack : redoStack,
			target = direction === 'undo' ? redoStack : undoStack,
			entry = top(source.value);

		if (!entry) {
			return {status: 'empty'};
		}
		if (operationKind.value !== null || pending.value !== null) {
			return {status: 'busy', reason: 'operation'};
		}
		if (transitioning.value || depth > 0) {
			return {status: 'busy', reason: 'action'};
		}

		const
			{label} = entry,
			projectId = currentProject.value?.id,
			sameProject = (): boolean => currentProject.value?.id === projectId,
			// Every git call of this transition goes through here: after a project switch it
			// refuses before touching the other repository.
			git: TCallGit = (...args) => sameProject()
				? callGit(...args)
				: Promise.reject(new ProjectSwitched());

		// The repository state the next undo/redo compares against. A write already in flight
		// when the project changed still lands, so the stacks and `expected` belong to the
		// previous repository: past a switch they are dropped (outer catch), never adjusted.
		async function baseline(fallback: ISnapshot): Promise<ISnapshot> {
			const state = await readState(git, false).catch(() => fallback);

			if (!sameProject()) {
				throw new ProjectSwitched();
			}
			return state;
		}

		transitioning.value = true;

		try {
			const current = await readState(git, false);

			if (expected.value === null || !sameRefsAndHead(current, expected.value)) {
				clear('external');
				await refresh();
				return {status: 'external'};
			}

			const to = direction === 'undo' ? entry.before : entry.after;

			for (const sha of shasToVerify(to, entryRefUpdates(entry, direction, current, to))) {
				try {
					await git('cat-file', '-e', sha);
				}
				catch (error) {
					if (error instanceof ProjectSwitched || !sameProject()) {
						throw new ProjectSwitched();
					}
					source.value = source.value.filter(candidate => candidate !== entry);
					await refresh();
					return {status: 'missing-object', label};
				}
			}

			try {
				await goto(git, current, to, entry, direction, force);
			}
			catch (error) {
				if (error instanceof NeedsConfirm) {
					return {status: 'needs-confirm', label, dirtyFiles: error.dirtyFiles};
				}
				if (error instanceof ProjectSwitched || !sameProject()) {
					throw new ProjectSwitched();
				}

				// A half-done transition is the new baseline, so a retry goes on from there.
				expected.value = await baseline(current);
				await refresh();
				return {status: 'failed', label, message: errorMessage(error)};
			}

			if (!sameProject()) {
				throw new ProjectSwitched();
			}

			source.value = source.value.filter(candidate => candidate !== entry);
			target.value = [...target.value, entry].slice(-STACK_LIMIT);
			expected.value = await baseline(to);
			await refresh();

			return {status: 'done', label};
		}
		catch (error) {
			if (error instanceof ProjectSwitched) {
				// The stacks belonged to the previous repository. No 'external' reason: nothing
				// happened to the repository that is open now.
				clear();
				return {status: 'external'};
			}

			await refresh();
			return {status: 'failed', label, message: errorMessage(error)};
		}
		finally {
			transitioning.value = false;
		}
	}

	function undo(options?: {force?: boolean}): Promise<TUndoOutcome> {
		return step('undo', options?.force ?? false);
	}

	function redo(options?: {force?: boolean}): Promise<TUndoOutcome> {
		return step('redo', options?.force ?? false);
	}

	return {
		undoLabel,
		redoLabel,
		reason: readonly(reason),
		busy,
		record,
		touch,
		verify,
		clear,
		discardPending,
		undo,
		redo,
		readSnapshot,
	};
}
