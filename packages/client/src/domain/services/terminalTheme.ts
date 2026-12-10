/** xterm `ITheme` key → CSS variable that the active theme defines (see themeTokenMap.ts). */
export const TERMINAL_THEME_VARS: ReadonlyArray<[xtermKey: string, cssVar: string]> = [
	['background', '--terminal-bg'],
	['foreground', '--terminal-fg'],
	['cursor', '--terminal-cursor'],
	['cursorAccent', '--terminal-cursor-accent'],
	['selectionBackground', '--terminal-selection'],
	['black', '--terminal-black'],
	['red', '--terminal-red'],
	['green', '--terminal-green'],
	['yellow', '--terminal-yellow'],
	['blue', '--terminal-blue'],
	['magenta', '--terminal-magenta'],
	['cyan', '--terminal-cyan'],
	['white', '--terminal-white'],
	['brightBlack', '--terminal-bright-black'],
	['brightRed', '--terminal-bright-red'],
	['brightGreen', '--terminal-bright-green'],
	['brightYellow', '--terminal-bright-yellow'],
	['brightBlue', '--terminal-bright-blue'],
	['brightMagenta', '--terminal-bright-magenta'],
	['brightCyan', '--terminal-bright-cyan'],
	['brightWhite', '--terminal-bright-white'],
];

/**
 * Builds an xterm theme from CSS variables. `read` is injected so this stays DOM-free;
 * unset variables are skipped so xterm falls back to its own defaults.
 */
export function buildTerminalTheme(read: (cssVar: string) => string): Record<string, string> {
	const theme: Record<string, string> = {};

	for (const [key, cssVar] of TERMINAL_THEME_VARS) {
		const value = read(cssVar).trim();

		if (value) {
			theme[key] = value;
		}
	}

	return theme;
}
