import {ref} from 'vue';
import {useCommands} from './useCommands';

interface IListNavHandlers {
	moveUp: () => void;
	moveDown: () => void;
	/** ArrowLeft / ArrowRight while this list is active; without one the key is left alone. */
	moveLeft?: () => void;
	moveRight?: () => void;
	/** Takes the arrow keys over from another list; false when it has nothing to select. */
	enter?: () => boolean;
}

const ARROW_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

// Which list the arrow keys drive - set to the list the user last interacted
// with. A single document-level listener routes the keys to that list's handlers.
const activeList = ref<string | null>(null);
const registry = new Map<string, IListNavHandlers>();
let listening = false;

function isTypingTarget(target: EventTarget | null): boolean {
	const el = target as HTMLElement | null;

	if (!el) return false;

	return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable;
}

function onKeydown(event: KeyboardEvent): void {
	if (!ARROW_KEYS.has(event.key)) return;
	if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
	if (isTypingTarget(event.target)) return;

	const {paletteOpen} = useCommands();

	if (paletteOpen.value) return;

	const id = activeList.value;

	if (!id) return;

	const handlers = registry.get(id);

	if (!handlers) return;

	const handler = {
		ArrowUp: handlers.moveUp,
		ArrowDown: handlers.moveDown,
		ArrowLeft: handlers.moveLeft,
		ArrowRight: handlers.moveRight,
	}[event.key];

	if (!handler) return;

	event.preventDefault();
	handler();
}

/** Hands the arrow keys to the first of `ids` that is on screen and has something to select. */
function enterList(ids: Array<string>): boolean {
	return ids.some(id => registry.get(id)?.enter?.() ?? false);
}

export function useListNav() {
	function ensureListening(): void {
		if (listening) return;

		document.addEventListener('keydown', onKeydown);
		listening = true;
	}

	function register(id: string, handlers: IListNavHandlers): void {
		registry.set(id, handlers);
		ensureListening();
	}

	function unregister(id: string): void {
		registry.delete(id);

		if (activeList.value === id) activeList.value = null;
	}

	function setActive(id: string): void {
		activeList.value = id;
	}

	return {register, unregister, setActive, enterList, activeList};
}
