import {computed, effectScope, readonly, ref, shallowRef, watch} from 'vue';
import {parseSnapshot, refUpdates, shasToVerify, sameRefsAndHead} from '@/domain/services/undoSnapshot';
import type {ISnapshot} from '@/domain/services/undoSnapshot';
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
 * - `hard`: `reset --hard`; ask first when there are uncommitted changes.
 * - `custom`: the entry's own `ICustomTransition` does everything.
 */
export type TWorktreeMode = 'none' | 'soft' | 'checkout' | 'hard' | 'custom';

export interface ITransitionContext {
	callGit: (...args: string[]) => Promise<string>;
	/** Steps 1-2 of a transition: local branches and tags, then HEAD (symbolic or detached). */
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

export interface IUndoEntry {
	label: string;
	before: ISnapshot;
	after: ISnapshot;
	worktree: TWorktreeMode;
	custom?: ICustomTransition;
}

export type TUndoOutcome =
	| {status: 'done'; label: string}
	| {status: 'empty'}
	| {status: 'busy'}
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

interface IPendingEntry {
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

async function readSnapshot(): Promise<ISnapshot> {
	const {callGit} = useGit();

	const [forEachRef, symbolicHead, headSha, indexTree] = await Promise.all([
		callGit('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags', 'refs/stash'),
		// Exit 1 means a detached HEAD; the transport rejects on any non-zero exit.
		callGit('symbolic-ref', '-q', 'HEAD').then(out => out.trim() || null, () => null),
		callGit('rev-parse', 'HEAD').then(out => out.trim()),
		// Fails while the index has unmerged entries; the transition then leaves the index alone.
		callGit('write-tree').then(out => out.trim() || null, () => null),
	]);

	return parseSnapshot({forEachRef, symbolicHead, headSha, indexTree});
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
		custom?: ICustomTransition,
	): Promise<T> {
		depth++;
		try {
			if (depth > 1) {
				return await run();
			}

			let before: ISnapshot;
			try {
				before = await readSnapshot();
			}
			catch {
				// No HEAD yet (fresh repository) or similar: the action must still happen.
				return await run();
			}

			let result: T;
			try {
				result = await run();
			}
			catch (error) {
				// The wrappers reload status before rethrowing, so a conflict shows up here.
				if (operationKind.value !== null) {
					pending.value = {label, before, worktree, custom};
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

			pushEntry({label, before, after, worktree, custom});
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
			expected.value = await readSnapshot();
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
			current = await readSnapshot();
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

	async function dirtyFileCount(): Promise<number> {
		return countLines(await callGit('status', '--porcelain'));
	}

	async function restoreRefsAndHead(from: ISnapshot, to: ISnapshot): Promise<void> {
		for (const update of refUpdates(from, to)) {
			if (update.sha === null) {
				await callGit('update-ref', '-d', update.ref);
			}
			else {
				await callGit('update-ref', update.ref, update.sha);
			}
		}

		if (to.head.branch !== null) {
			await callGit('symbolic-ref', 'HEAD', `refs/heads/${to.head.branch}`);
		}
		else {
			await callGit('update-ref', '--no-deref', 'HEAD', to.head.sha);
		}
	}

	async function restoreIndex(to: ISnapshot): Promise<void> {
		if (to.index !== null) {
			await callGit('read-tree', to.index);
		}
	}

	async function goto(
		current: ISnapshot,
		to: ISnapshot,
		entry: IUndoEntry,
		direction: TDirection,
		force: boolean,
	): Promise<void> {
		switch (entry.worktree) {
			case 'none':
				await restoreRefsAndHead(current, to);
				return;

			case 'soft':
				await restoreRefsAndHead(current, to);
				await callGit('reset', '--soft', to.head.sha);
				await restoreIndex(to);
				return;

			case 'checkout': {
				// Runs before any ref moves: it compares two explicit trees, and if local changes
				// block it nothing has been written yet.
				let carried = true;
				try {
					await callGit('read-tree', '-m', '-u', current.head.sha, to.head.sha);
				}
				catch (error) {
					const dirtyFiles = await dirtyFileCount();
					if (dirtyFiles === 0) {
						throw error;
					}
					if (!force) {
						throw new NeedsConfirm(dirtyFiles);
					}
					carried = false;
				}

				await restoreRefsAndHead(current, to);
				if (!carried) {
					await callGit('reset', '--hard', to.head.sha);
				}
				await restoreIndex(to);
				return;
			}

			case 'hard': {
				if (!force) {
					const dirtyFiles = await dirtyFileCount();
					if (dirtyFiles > 0) {
						throw new NeedsConfirm(dirtyFiles);
					}
				}

				await restoreRefsAndHead(current, to);
				await callGit('reset', '--hard', to.head.sha);
				await restoreIndex(to);
				return;
			}

			case 'custom': {
				if (!entry.custom) {
					throw new Error(`"${entry.label}" has no custom transition`);
				}

				const ctx: ITransitionContext = {
					callGit,
					restoreRefsAndHead: target => restoreRefsAndHead(current, target),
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
		if (busy.value || depth > 0) {
			return {status: 'busy'};
		}

		const {label} = entry;
		transitioning.value = true;

		try {
			let current: ISnapshot;
			try {
				current = await readSnapshot();
			}
			catch (error) {
				return {status: 'failed', label, message: errorMessage(error)};
			}

			if (expected.value === null || !sameRefsAndHead(current, expected.value)) {
				clear('external');
				return {status: 'external'};
			}

			const to = direction === 'undo' ? entry.before : entry.after;

			for (const sha of shasToVerify(to, refUpdates(current, to))) {
				try {
					await callGit('cat-file', '-e', sha);
				}
				catch {
					source.value = source.value.filter(candidate => candidate !== entry);
					return {status: 'missing-object', label};
				}
			}

			try {
				await goto(current, to, entry, direction, force);
			}
			catch (error) {
				if (error instanceof NeedsConfirm) {
					return {status: 'needs-confirm', label, dirtyFiles: error.dirtyFiles};
				}

				// A half-done transition is the new baseline, so a retry goes on from there.
				expected.value = await readSnapshot().catch(() => current);
				await refresh();
				return {status: 'failed', label, message: errorMessage(error)};
			}

			source.value = source.value.filter(candidate => candidate !== entry);
			target.value = [...target.value, entry].slice(-STACK_LIMIT);
			expected.value = await readSnapshot().catch(() => to);
			await refresh();

			return {status: 'done', label};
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
