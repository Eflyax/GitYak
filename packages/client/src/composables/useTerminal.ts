import {computed, readonly, ref, watch} from 'vue';
import type {ComputedRef, Ref} from 'vue';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {TerminalSession, TERMINAL_COMMAND_ID} from '@/composables/terminal/TerminalSession';
import type {ITerminalSurface, TTerminalState} from '@/composables/terminal/TerminalSession';
import {buildTerminalTheme} from '@/domain/services/terminalTheme';
import {useWebSocket} from '@/composables/useWebSocket';
import {useProject} from '@/composables/useProject';
import {useTheme} from '@/composables/useTheme';
import {useNotify} from '@/composables/useNotify';

export {TERMINAL_COMMAND_ID};

const HEIGHT_KEY = 'git-yak:terminal-height';
const DEFAULT_HEIGHT = 33;
/** Terminal pane height bounds in percent of the center pane; the rest always shows the history or diff. */
export const TERMINAL_MIN_HEIGHT = 10;
export const TERMINAL_MAX_HEIGHT = 90;

export interface IUseTerminal {
	state: Readonly<Ref<TTerminalState>>;
	exitMessage: Readonly<Ref<string | null>>;
	available: ComputedRef<boolean>;
	heightPercent: Ref<number>;
	container: HTMLDivElement;
	open: () => Promise<void>;
	minimize: () => void;
	restore: () => void;
	close: () => Promise<void>;
	restart: () => Promise<void>;
	toggle: () => Promise<void>;
	fit: () => void;
	focus: () => void;
}

function readHeight(): number {
	try {
		const stored = Number(localStorage.getItem(HEIGHT_KEY));

		return stored >= TERMINAL_MIN_HEIGHT && stored <= TERMINAL_MAX_HEIGHT ? stored : DEFAULT_HEIGHT;
	}
	catch {
		return DEFAULT_HEIGHT;
	}
}

const heightPercent = ref(readHeight());

watch(heightPercent, value => {
	try {
		localStorage.setItem(HEIGHT_KEY, String(value));
	}
	catch {
		console.error('localStorage is not available');
	}
});

// The pty protocol has no Tauri v1 backend, so the old shell gets no terminal at all.
const available = computed(() => __APP_FLAVOR__ !== 'tauri-v1');

function readCssVar(name: string): string {
	return getComputedStyle(document.documentElement).getPropertyValue(name);
}

// The xterm instance lives here, not in the panel: the panel is unmounted when the terminal is
// minimized or the project manager is shown, and the shell's output must survive that. The panel
// only moves this element in and out of the page.
const container = document.createElement('div');

container.className = 'terminal-xterm';

let
	terminal: Terminal | null = null,
	fitAddon: FitAddon | null = null;

function ensureTerminal(): Terminal {
	if (!terminal) {
		terminal = new Terminal({scrollback: 5000, allowProposedApi: false, theme: buildTerminalTheme(readCssVar)});
		fitAddon = new FitAddon();
		terminal.loadAddon(fitAddon);
		// xterm would otherwise eat the toggle chord as shell input and stop it reaching the
		// document handler, leaving no way to hide the terminal from the keyboard.
		terminal.attachCustomKeyEventHandler(event => !(event.ctrlKey && event.code === 'Backquote'));
		terminal.open(container);
	}

	return terminal;
}

const surface: ITerminalSurface = {
	// Before the first open the pty is spawned at xterm's default size; the panel's first fit corrects it.
	get cols() { return ensureTerminal().cols; },
	get rows() { return ensureTerminal().rows; },
	write: bytes => { ensureTerminal().write(bytes); },
	clear: () => { terminal?.reset(); },
	focus: () => { terminal?.focus(); },
	onData: cb => { ensureTerminal().onData(cb); },
	onResize: cb => { ensureTerminal().onResize(cb); },
};

const ws = useWebSocket();
const session = new TerminalSession(surface, {call: ws.call, onEvent: ws.onEvent, onReconnect: ws.onReconnect});
const {currentProject} = useProject();
const {themeVersion} = useTheme();

watch(themeVersion, () => {
	if (terminal) {
		terminal.options.theme = buildTerminalTheme(readCssVar);
	}
});

// The shell runs in the previous repository and over its connection; a new project starts with
// no terminal and an empty screen rather than inheriting either.
watch(() => currentProject.value?.id, () => {
	session.dispose();
	terminal?.reset();
});

function fit(): void {
	fitAddon?.fit();
}

function focus(): void {
	terminal?.focus();
}

function minimize(): void {
	session.minimize();
}

function restore(): void {
	session.restore();
}

async function close(): Promise<void> {
	await session.close();
	terminal?.reset();
}

/** Module-scope singleton; call inside setup, since spawn errors are reported through the caller's notifier. */
export function useTerminal(): IUseTerminal {
	const notify = useNotify();

	async function run(action: (repoPath: string) => Promise<void>): Promise<void> {
		const path = currentProject.value?.path;

		if (!path || !available.value) {
			return;
		}

		try {
			ensureTerminal();
			await action(path);
		}
		catch (err: unknown) {
			notify.error(err instanceof Error ? err.message : String(err));
		}
	}

	const open = (): Promise<void> => run(path => session.open(path));
	const restart = (): Promise<void> => run(path => session.restart(path));

	async function toggle(): Promise<void> {
		switch (session.state.value) {
			case 'open':
				minimize();
				break;
			case 'minimized':
				restore();
				break;
			case 'exited':
				await restart();
				break;
			default:
				await open();
		}
	}

	return {
		state: readonly(session.state),
		exitMessage: readonly(session.exitMessage),
		available,
		heightPercent,
		container,
		open,
		minimize,
		restore,
		close,
		restart,
		toggle,
		fit,
		focus,
	};
}
