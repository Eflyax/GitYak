import {ref, readonly} from 'vue';
import type {IBranch} from '@/domain';
import {BRANCH_REF_FORMAT, parseBranchRefs} from '@/domain/services/branchRefs';
import {singleFlight} from '@/domain/services/singleFlight';
import {useGit} from './useGit';
import {useUndo} from './useUndo';
import type {TWorktreeMode} from './useUndo';

const branches = ref<IBranch[]>([]);
const currentBranch = ref<IBranch | null>(null);

// The ref list the branches were last parsed from; an identical reload is skipped.
let lastOutput: string | null = null;
// Shared by every caller, so loads requested from several components never run side by side.
let loadBranchesOnce: (() => Promise<void>) | null = null;

export function useBranches() {
	const {
		callGit,
		checkout,
		checkoutNewBranch,
		deleteBranch: gitDeleteBranch,
		deleteRemoteBranch: gitDeleteRemoteBranch,
		renameBranch: gitRenameBranch,
		pushBranch: gitPushBranch,
		setUpstream: gitSetUpstream,
	} = useGit();

	async function doLoadBranches(): Promise<void> {
		const output = await callGit(
			'for-each-ref',
			`--format=${BRANCH_REF_FORMAT}`,
			'refs/heads',
			'refs/remotes',
		);

		if (output === lastOutput) {
			return;
		}

		lastOutput = output;

		const result = parseBranchRefs(output);

		branches.value = result.branches;
		currentBranch.value = result.current;
	}

	loadBranchesOnce ??= singleFlight(doLoadBranches);

	const loadBranches = loadBranchesOnce;

	/** Points a local branch at a remote-tracking branch, so it gains ahead/behind counts. */
	async function setUpstream(branchName: string, upstream: string): Promise<void> {
		await gitSetUpstream(branchName, upstream);
		await loadBranches();
	}

	// useUndo() is called inside each action, not here: useUndo itself calls useBranches().
	function record<T>(label: string, worktree: TWorktreeMode, run: () => Promise<T>): Promise<T> {
		return useUndo().record(label, worktree, run);
	}

	async function switchBranch(name: string): Promise<void> {
		await record(`checkout ${name}`, 'checkout', () => checkout(name));
		await loadBranches();
	}

	async function createBranch(name: string, from?: string): Promise<void> {
		await record(`create branch ${name}`, 'checkout', () => checkoutNewBranch(name, from));
		await loadBranches();
	}

	/** `checkout -B`: points a local branch at `ref` and checks it out. */
	async function checkoutForce(name: string, ref: string): Promise<void> {
		await record(`checkout ${name}`, 'checkout', async () => {
			await callGit('checkout', '-B', name, ref);
		});
		await loadBranches();
	}

	async function deleteBranch(name: string, force = false): Promise<void> {
		await record(`delete branch ${name}`, 'none', () => gitDeleteBranch(name, force));
		await loadBranches();
	}

	async function deleteRemoteBranch(name: string, remote?: string): Promise<void> {
		await gitDeleteRemoteBranch(name, remote);
		await loadBranches();
	}

	async function deleteBranchBoth(name: string, remote?: string): Promise<void> {
		// Only the local half is undoable; the remote delete is not recorded.
		await record(`delete local branch ${name}`, 'none', () => gitDeleteBranch(name, true));
		await gitDeleteRemoteBranch(name, remote);
		await loadBranches();
	}

	async function renameBranch(oldName: string, newName: string): Promise<void> {
		await record(`rename branch ${oldName} to ${newName}`, 'none', () => gitRenameBranch(oldName, newName));
		await loadBranches();
	}

	async function pushCurrentBranch(remote?: string): Promise<void> {
		const name = currentBranch.value?.name;

		if (!name) return;

		await gitPushBranch(name, remote);
	}

	return {
		branches: readonly(branches),
		currentBranch: readonly(currentBranch),
		loadBranches,
		switchBranch,
		createBranch,
		checkoutForce,
		deleteBranch,
		deleteRemoteBranch,
		deleteBranchBoth,
		renameBranch,
		pushCurrentBranch,
		setUpstream,
	};
}
