import {computed, ref, shallowRef, toRaw, watch} from 'vue';
import type {ComputedRef, Ref} from 'vue';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {TerminalSession, TERMINAL_COMMAND_ID} from '@/composables/terminal/TerminalSession';
import type {ITerminalSurface, ITerminalTransport, TTerminalState} from '@/composables/terminal/TerminalSession';
import {buildTerminalTheme} from '@/domain/services/terminalTheme';
import {describeTerminalError} from '@/domain/services/terminalError';
import type {ITransportClient} from '@/infrastructure/ITransportClient';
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
	fitAddon: FitAddon | null = null,
	// Input and resizes go to the newest session only; an older one (of a replaced connection)
	// holds no shell any more.
	dataListener: ((text: string) => void) | null = null,
	resizeListener: ((size: {cols: number; rows: number}) => void) | null = null;

function ensureTerminal(): Terminal {
	if (!terminal) {
		terminal = new Terminal({scrollback: 5000, allowProposedApi: false, theme: buildTerminalTheme(readCssVar)});
		fitAddon = new FitAddon();
		terminal.loadAddon(fitAddon);
		// xterm would otherwise eat the toggle chord as shell input and stop it reaching the
		// document handler, leaving no way to hide the terminal from the keyboard.
		terminal.attachCustomKeyEventHandler(event => !(event.ctrlKey && event.code === 'Backquote'));
		terminal.onData(text => dataListener?.(text));
		terminal.onResize(size => resizeListener?.(size));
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
	onData: cb => { ensureTerminal(); dataListener = cb; },
	onResize: cb => { ensureTerminal(); resizeListener = cb; },
};

const ws = useWebSocket();
const {currentProject} = useProject();

/** The connection's own object; the ref hands out a reactive proxy of it. */
function currentClient(): ITransportClient | null {
	const client = ws.client.value;

	return client ? toRaw(client) as ITransportClient : null;
}

// A session talks over the connection that was open when it was made, never over whatever is
// open by the time it sends: a shell lives and dies with its connection, so keystrokes sent
// over a newer one would reach nothing.
function transportOf(client: ITransportClient | null): ITerminalTransport {
	return {
		call: client ? client.call.bind(client) : () => Promise.reject(new Error('Not connected')),
		onEvent: cb => client?.onEvent?.(cb) ?? (() => {}),
		onReconnect: cb => client?.onReconnect?.(cb) ?? (() => {}),
	};
}

interface IBoundSession {
	client: ITransportClient | null;
	session: TerminalSession;
}

function bind(client: ITransportClient | null): IBoundSession {
	return {client, session: new TerminalSession(surface, transportOf(client))};
}

const bound = shallowRef<IBoundSession>(bind(currentClient()));
const state = computed(() => bound.value.session.state.value);
const exitMessage = computed(() => bound.value.session.exitMessage.value);

/** The session for the open connection; one bound to an older connection is dropped first. */
function currentSession(): TerminalSession {
	const client = currentClient();

	if (bound.value.client !== client) {
		bound.value.session.dispose();
		bound.value = bind(client);
	}

	return bound.value.session;
}

// Opening the already open project again, or recovering a dead SSH tunnel, replaces the
// connection without changing the project id, and closing the old one ends its shells. Sync, so
// the panel says why before the old connection's own close (or a ptyExit it sends) can.
watch(currentClient, client => {
	if (client !== bound.value.client) {
		bound.value.session.detach('Terminal closed (connection was replaced)');
	}
}, {flush: 'sync'});

const {themeVersion} = useTheme();

watch(themeVersion, () => {
	if (terminal) {
		terminal.options.theme = buildTerminalTheme(readCssVar);
	}
});

// The shell runs in the previous repository and over its connection; a new project starts with
// no terminal and an empty screen rather than inheriting either.
watch(() => currentProject.value?.id, () => {
	bound.value.session.dispose();
	terminal?.reset();
});

function fit(): void {
	fitAddon?.fit();
}

function focus(): void {
	terminal?.focus();
}

function minimize(): void {
	bound.value.session.minimize();
}

function restore(): void {
	bound.value.session.restore();
}

async function close(): Promise<void> {
	await bound.value.session.close();
	terminal?.reset();
}

/** Restart from 'exited'; a shell whose connection was replaced restarts over the new one. */
async function restartSession(repoPath: string): Promise<void> {
	const {client, session} = bound.value;

	if (client === currentClient()) {
		await session.restart(repoPath);

		return;
	}

	if (session.state.value === 'exited') {
		terminal?.reset();
		await currentSession().open(repoPath);
	}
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
			notify.error(describeTerminalError(err));
		}
	}

	const open = (): Promise<void> => run(path => currentSession().open(path));
	const restart = (): Promise<void> => run(restartSession);

	// Always hides a visible panel; an exited shell is restarted with the panel's Restart button.
	async function toggle(): Promise<void> {
		switch (state.value) {
			case 'open':
				minimize();
				break;
			case 'minimized':
				restore();
				break;
			case 'exited':
				await close();
				break;
			default:
				await open();
		}
	}

	return {
		state,
		exitMessage,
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
