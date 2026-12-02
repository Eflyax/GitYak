import {ref, watch} from 'vue';

const SETTINGS_KEY = 'git-yak:diffView';

/** `fileDiff`: old and new file side by side; `gitDiff`: one column, the way git prints a diff. */
export type TDiffView = 'fileDiff' | 'gitDiff';

interface IDiffViewSettings {
	view?: TDiffView;
	lineNumbers?: boolean;
}

function read(): IDiffViewSettings {
	try {
		const raw = localStorage.getItem(SETTINGS_KEY);

		return raw ? (JSON.parse(raw) as IDiffViewSettings) : {};
	}
	catch {
		return {};
	}
}

const stored = read();

// How the diff viewer is set up, kept across files and restarts.
const
	diffView = ref<TDiffView>(stored.view === 'gitDiff' ? 'gitDiff' : 'fileDiff'),
	lineNumbersOn = ref(stored.lineNumbers ?? true);

watch([diffView, lineNumbersOn], ([view, lineNumbers]) => {
	try {
		localStorage.setItem(SETTINGS_KEY, JSON.stringify({view, lineNumbers}));
	}
	catch {
		console.error('localStorage is not available');
	}
});

export function useDiffViewSettings() {
	return {diffView, lineNumbersOn};
}
