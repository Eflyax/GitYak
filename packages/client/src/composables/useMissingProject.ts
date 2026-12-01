import {ref, readonly} from 'vue';
import type {IProject} from '@/domain';

// Shared state: a project can be opened from the manager, the rail, the palette, a deep link
// or on startup, and every one of them ends in the same prompt.
const project = ref<IProject | null>(null);

/**
 * Holds the prompt for a project whose folder no longer exists - see `MissingProjectDialog`.
 * Only the state lives here; what the answers do belongs to the dialog.
 */
export function useMissingProject() {
	/** Asks about `missing`; a newer request replaces one still showing. */
	function request(missing: IProject): void {
		project.value = missing;
	}

	function dismiss(): void {
		project.value = null;
	}

	return {
		project: readonly(project),
		request,
		dismiss,
	};
}
