import {describe, it, expect, vi, afterEach} from 'vitest';
import {isTerminalTarget, isTypingTarget, useKeyboard} from './useKeyboard';
import {useCommands} from './useCommands';

vi.mock('./useCommands', () => ({useCommands: vi.fn()}));
vi.mock('@tauri-apps/api/window', () => ({
	getCurrentWindow: () => ({isFullscreen: async () => false, listen: async () => () => {}}),
}));

// Vitest runs without a DOM, so targets are minimal fakes with the one method the guard uses.
function fakeTarget(insidePanel: boolean): EventTarget {
	return {
		closest: (selector: string) => (insidePanel && selector === '.terminal-panel' ? {} : null),
	} as unknown as EventTarget;
}

describe('isTerminalTarget', () => {
	it('is true for an element inside the terminal panel (xterm helper textarea)', () => {
		expect(isTerminalTarget(fakeTarget(true))).toBe(true);
	});

	it('is false for an element outside the terminal panel', () => {
		expect(isTerminalTarget(fakeTarget(false))).toBe(false);
	});

	it('is false for no target or a target that is not an element', () => {
		expect(isTerminalTarget(null)).toBe(false);
		expect(isTerminalTarget({} as EventTarget)).toBe(false);
	});
});

describe('isTypingTarget', () => {
	function targetMatching(...selectorParts: Array<string>): EventTarget {
		return {
			closest: (selector: string) => (selectorParts.some(part => selector.includes(part)) ? {} : null),
		} as unknown as EventTarget;
	}

	it('is true inside a textarea or the Monaco editor', () => {
		expect(isTypingTarget(targetMatching('textarea'))).toBe(true);
		expect(isTypingTarget(targetMatching('.monaco-editor'))).toBe(true);
	});

	it('covers any editable contenteditable value except "false"', () => {
		expect(isTypingTarget(targetMatching('[contenteditable]:not([contenteditable="false"])'))).toBe(true);
	});

	it('is false for a button, no target or a non-element', () => {
		expect(isTypingTarget(targetMatching('nothing'))).toBe(false);
		expect(isTypingTarget(null)).toBe(false);
		expect(isTypingTarget({} as EventTarget)).toBe(false);
	});
});

describe('keyboard handler typing guard', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	function setup(commandId: string) {
		const executeCommand = vi.fn();
		const handlers: Array<(e: KeyboardEvent) => void> = [];

		vi.stubGlobal('document', {
			addEventListener: (_: string, h: (e: KeyboardEvent) => void) => handlers.push(h),
			removeEventListener: vi.fn(),
		});
		vi.mocked(useCommands).mockReturnValue({
			matchKeybinding: () => ({id: commandId}),
			executeCommand,
			openPalette: vi.fn(),
		} as unknown as ReturnType<typeof useCommands>);
		useKeyboard().mount();

		const preventDefault = vi.fn();
		const event = {
			key: 'z', metaKey: true, shiftKey: false, preventDefault,
			target: {closest: (s: string) => (s.includes('textarea') ? {} : null)},
		} as unknown as KeyboardEvent;

		handlers[0](event);

		return {executeCommand, preventDefault};
	}

	it.each(['undo', 'redo'])('lets %s pass to a typing target untouched', id => {
		const {executeCommand, preventDefault} = setup(id);

		expect(executeCommand).not.toHaveBeenCalled();
		expect(preventDefault).not.toHaveBeenCalled();
	});

	it('still runs other commands from a typing target', () => {
		const {executeCommand, preventDefault} = setup('commit');

		expect(executeCommand).toHaveBeenCalledWith('commit');
		expect(preventDefault).toHaveBeenCalled();
	});
});
