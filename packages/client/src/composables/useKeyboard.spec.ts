import {describe, it, expect} from 'vitest';
import {isTerminalTarget} from './useKeyboard';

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
