import {ref, readonly} from 'vue';
import type {Ref} from 'vue';
import {useGit} from '@/composables/useGit';
import {useCommitForm} from '@/composables/useCommitForm';
import {useWorkingTree} from '@/composables/useWorkingTree';
import {useCommits} from '@/composables/useCommits';
import {useUndo} from '@/composables/useUndo';
import {GitError} from '@/domain';

const isCommitting = ref(false);
const showHookOutput = ref(false);
const hookOutput = ref('');
const hookOutputSuccess = ref(true);

export interface IUseCommitAction {
	isCommitting: Readonly<Ref<boolean>>;
	showHookOutput: Ref<boolean>;
	hookOutput: Readonly<Ref<string>>;
	hookOutputSuccess: Readonly<Ref<boolean>>;
	runCommit: () => Promise<void>;
}

export const useCommitAction: () => IUseCommitAction = () => {
	const
		{commit} = useGit(),
		{commitSummary, commitDescription, amendMode, noVerify, resetForm} = useCommitForm(),
		{loadStatus, operationKind} = useWorkingTree(),
		{loadCommits} = useCommits(),
		{record} = useUndo();

	function buildMessage(): string {
		const
			summary = commitSummary.value.trim(),
			description = commitDescription.value.trim();

		return description ? `${summary}\n\n${description}` : summary;
	}

	async function runCommit(): Promise<void> {
		if (isCommitting.value) {
			return;
		}

		isCommitting.value = true;

		try {
			// A successful commit never interrupts the user - even if the hook
			// printed diagnostics, the commit just gets created.
			const
				message = buildMessage(),
				amend = amendMode.value,
				run = async (): Promise<void> => {
					await commit(message, {amend, noVerify: noVerify.value});
				};

			if (operationKind.value !== null) {
				// Concludes a merge/rebase/cherry-pick: the pending entry closes when the operation ends.
				await run();
			}
			else {
				const firstLine = message.split('\n')[0] ?? '';

				await record(`${amend ? 'amend' : 'commit'} "${firstLine}"`, 'soft', run);
			}

			resetForm();
			await Promise.all([loadStatus(), loadCommits()]);
		}
		catch (err: unknown) {
			hookOutput.value = err instanceof GitError
				? (err.stderr.trim() || err.message)
				: (err instanceof Error ? err.message : String(err));
			hookOutputSuccess.value = false;
			showHookOutput.value = true;
		}
		finally {
			isCommitting.value = false;
		}
	}

	const instance: IUseCommitAction = {
		isCommitting: readonly(isCommitting),
		showHookOutput,
		hookOutput: readonly(hookOutput),
		hookOutputSuccess: readonly(hookOutputSuccess),
		runCommit,
	};

	return instance;
};
