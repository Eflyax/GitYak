import {describe, it, expect} from 'vitest';
import {buildTerminalTheme, TERMINAL_THEME_VARS} from './terminalTheme';

describe('terminalTheme', () => {
	it('trims values and skips empty ones', () => {
		expect(buildTerminalTheme(v => ({'--terminal-bg': ' #000 '}[v] ?? ''))).toEqual({background: '#000'});
	});

	it('maps all 21 xterm keys', () => {
		const keys = TERMINAL_THEME_VARS.map(([key]) => key);

		expect(keys).toHaveLength(21);
		expect(new Set(keys)).toEqual(new Set([
			'background', 'foreground', 'cursor', 'cursorAccent', 'selectionBackground',
			'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
			'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
		]));
	});
});
