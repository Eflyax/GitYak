import {ref, readonly} from 'vue';
import type {IStash} from '@/domain';
import {useGit} from './useGit';
import {useUndo} from './useUndo';
import {
	stashApplyTransition,
	stashDropTransition,
	stashPopTransition,
	stashSaveTransition,
	topStash,
} from './undoTransitions';
import type {IStashEntry} from './undoTransitions';

const stashes = ref<IStash[]>([]);

/** Thrown out of a `record` action that succeeded but must leave no entry (record drops it on a throw). */
class NotRecorded extends Error {}

function parseStashes(output: string): IStash[] {
	return output
		.split('\n')
		.filter(Boolean)
		.map(line => {
			const [id, hash, parentHash, ...messageParts] = line.split('|');

			return {
				id: id ?? '',
				hash: hash ?? '',
				parentHash: parentHash ?? '',
				message: messageParts.join('|').trimEnd(),
				isStash: true as const,
			};
		});
}

export function useStash() {
	const {callGit, stashSave: gitStashSave, stashPop: gitStashPop, stashDrop: gitStashDrop} = useGit();

	// `%gs` is the reflog subject - what `git stash list` itself prints, and the only
	// part a rename can change. The stash commit's own subject (`%s`) is frozen at
	// creation time, so reading that would keep showing the pre-rename name.
	async function loadStashes(): Promise<void> {
		const output = await callGit(
			'stash', 'list',
			'--format=%gd|%H|%P|%gs',
		);

		stashes.value = parseStashes(output);
	}

	// The stash as git lists it right now (the shown list may be stale); null when it is not
	// there, and the action then runs unrecorded and reports git's own error.
	async function findStash(stashId: string): Promise<IStashEntry | null> {
		try {
			await loadStashes();
		}
		catch {
			return null;
		}

		const stash = stashes.value.find(candidate => candidate.id === stashId || candidate.hash === stashId);

		return stash
			? {hash: stash.hash, message: stash.message, hasUntracked: stash.parentHash.split(' ').length >= 3}
			: null;
	}

	// useUndo() is called inside each action, not at the top: useUndo itself calls useStash().
	async function stashSave(message?: string): Promise<void> {
		let
			created = '',
			unknown = false;

		try {
			await useUndo().record(message ? `stash "${message}"` : 'stash changes', 'custom', async () => {
				const previous = await topStash(callGit).catch(() => null);
				await gitStashSave(message);
				const top = previous === null ? null : await topStash(callGit).catch(() => null);

				if (top === null) {
					// Saved, but which stash is ours is unknown: no entry, rather than one whose
					// undo pops a stranger's stash.
					unknown = true;
					throw new NotRecorded();
				}
				if (top === previous) {
					// "No local changes to save": nothing happened, so no entry and the redo
					// stack stays as it is.
					throw new NotRecorded();
				}
				created = top;
			}, stashSaveTransition(message, () => created));
		}
		catch (error) {
			if (!(error instanceof NotRecorded)) {
				throw error;
			}
			if (unknown) {
				// refs/stash moved through GitYak; without this the next check calls it external.
				await useUndo().touch();
			}
		}
		await loadStashes();
	}

	async function stashPop(stashId: string): Promise<void> {
		const stash = await findStash(stashId);

		if (stash) {
			await useUndo().record(`pop stash "${stash.message}"`, 'custom', () => gitStashPop(stashId),
				before => stashPopTransition(stash, before));
		}
		else {
			await gitStashPop(stashId);
		}
		await loadStashes();
	}

	async function stashApply(stashId: string): Promise<void> {
		const
			stash = await findStash(stashId),
			apply = async (): Promise<void> => {
				await callGit('stash', 'apply', stashId);
			};

		if (stash) {
			await useUndo().record(`apply stash "${stash.message}"`, 'custom', apply,
				before => stashApplyTransition(stash, before));
		}
		else {
			await apply();
		}
		await loadStashes();
	}

	async function stashDrop(stashId: string): Promise<void> {
		const stash = await findStash(stashId);

		if (stash) {
			await useUndo().record(`drop stash "${stash.message}"`, 'custom', () => gitStashDrop(stashId),
				stashDropTransition(stash));
		}
		else {
			await gitStashDrop(stashId);
		}
		await loadStashes();
	}

	// git has no `stash rename`, so the entry is dropped and the very same commit is
	// re-stored under a new reflog message. Dropping first keeps the reflog free of a
	// duplicate entry for `hash`. Note that `stash store` pushes to the top of the
	// reflog, so a renamed entry becomes stash@{0}.
	async function renameStash(stashId: string, hash: string, message: string): Promise<void> {
		await callGit('stash', 'drop', stashId);
		await callGit('stash', 'store', '-m', message, hash);
		// Renaming any but the newest stash moves refs/stash; that is not an outside change.
		await useUndo().touch();
		await loadStashes();
	}

	return {
		stashes: readonly(stashes),
		loadStashes,
		stashSave,
		stashPop,
		stashApply,
		stashDrop,
		renameStash,
	};
}
