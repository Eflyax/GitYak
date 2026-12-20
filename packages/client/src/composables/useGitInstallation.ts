import {ref, readonly} from 'vue';

// Shared state: one check at startup, one prompt for the whole app.
const
	missing = ref(false),
	checking = ref(false);

/**
 * Holds the prompt telling the user that git is not installed on this computer - see
 * `GitMissingDialog`. `probe` answers whether git runs; the desktop app passes one that starts
 * `git --version` (`isLocalGitInstalled`).
 */
export function useGitInstallation() {
	/** Runs `probe` and opens the prompt when git is missing, closes it once git is found. */
	async function check(probe: () => Promise<boolean>): Promise<boolean> {
		checking.value = true;

		try {
			const installed = await probe();

			missing.value = !installed;

			return installed;
		}
		finally {
			checking.value = false;
		}
	}

	function dismiss(): void {
		missing.value = false;
	}

	return {
		missing: readonly(missing),
		checking: readonly(checking),
		check,
		dismiss,
	};
}
