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
		let created = '';

		await useUndo().record(message ? `stash "${message}"` : 'stash changes', 'custom', async () => {
			const previous = await topStash(callGit);
			await gitStashSave(message);
			const top = await topStash(callGit);
			// "No local changes to save" creates nothing; the top stash is then someone else's.
			created = top !== previous ? top : '';
		}, stashSaveTransition(message, () => created));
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
