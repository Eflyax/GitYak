import {getCurrentWindow} from '@tauri-apps/api/window';
import {useCommands} from './useCommands';
import {TERMINAL_COMMAND_ID} from './terminal/TerminalSession';

export interface IUseKeyboard {
	mount: () => void;
	unmount: () => void;
}

const PALETTE_KEYBINDING = {key: 'p', meta: true, shift: true};

let isFullscreen = false;
let unlistenResize: (() => void) | undefined;

async function initFullscreenTracking(): Promise<void> {
	const appWindow = getCurrentWindow();
	isFullscreen = await appWindow.isFullscreen();
	unlistenResize = await appWindow.listen('tauri://resize', async () => {
		isFullscreen = await appWindow.isFullscreen();
	});
}

/**
 * Whether a key event comes from inside the terminal panel. Checked by shape (`closest`) rather
 * than `instanceof Element` so it runs in tests without a DOM.
 */
export function isTerminalTarget(target: EventTarget | null): boolean {
	if (!target || !('closest' in target) || typeof target.closest !== 'function') {
		return false;
	}

	return !!(target as Element).closest('.terminal-panel');
}

const TYPING_SELECTOR = 'input, textarea, [contenteditable]:not([contenteditable="false"]), .monaco-editor, .terminal-panel';

// Undo/redo keys that must stay with a text field's own undo history.
const TYPING_GUARDED_COMMANDS = ['undo', 'redo'];

/** Whether a key event comes from somewhere text is edited (shape-checked, like isTerminalTarget). */
export function isTypingTarget(target: EventTarget | null): boolean {
	if (!target || !('closest' in target) || typeof target.closest !== 'function') {
		return false;
	}

	return !!(target as Element).closest(TYPING_SELECTOR);
}

export const useKeyboard: () => IUseKeyboard = () => {
	const {matchKeybinding, executeCommand, openPalette} = useCommands();

	function handler(event: KeyboardEvent): void {
		// Keys typed into the shell belong to the shell (Ctrl+R, Cmd+Shift+P in a TUI…), so app
		// shortcuts are off there - except the toggle, so the terminal can be hidden from itself.
		if (isTerminalTarget(event.target)) {
			const cmd = matchKeybinding(event);

			if (cmd?.id === TERMINAL_COMMAND_ID) {
				event.preventDefault();
				void executeCommand(cmd.id);
			}

			return;
		}

		if (event.key === 'Escape' && isFullscreen) {
			event.preventDefault();
		}

		if (
			event.key.toLowerCase() === PALETTE_KEYBINDING.key &&
            event.metaKey === true &&
            event.shiftKey === true
		) {
			event.preventDefault();
			openPalette();
			return;
		}

		const cmd = matchKeybinding(event);

		if (cmd && TYPING_GUARDED_COMMANDS.includes(cmd.id) && isTypingTarget(event.target)) {
			return;
		}

		if (cmd) {
			event.preventDefault();
			executeCommand(cmd.id);
		}
	}

	function mount(): void {
		document.addEventListener('keydown', handler);
		void initFullscreenTracking();
	}

	function unmount(): void {
		document.removeEventListener('keydown', handler);
		unlistenResize?.();
	}

	const instance: IUseKeyboard = {mount, unmount};

	return instance;
};
