import {describe, expect, it} from 'vitest';
import {describeTerminalError, TERMINAL_UNAVAILABLE_MESSAGE} from './terminalError';

describe('describeTerminalError', () => {
	it('explains a backend that predates the terminal', () => {
		expect(describeTerminalError(new Error('Unknown command: ptySpawn'))).toBe(TERMINAL_UNAVAILABLE_MESSAGE);
		expect(TERMINAL_UNAVAILABLE_MESSAGE).toBe('Terminal is not available on this server — update GitYak\'s server or worker');
	});

	it('passes every other error through', () => {
		expect(describeTerminalError(new Error('Terminal is not enabled on this server (start it with GITYAK_TERMINAL=1)')))
			.toBe('Terminal is not enabled on this server (start it with GITYAK_TERMINAL=1)');
		expect(describeTerminalError(new Error('Unknown command: gitCall'))).toBe('Unknown command: gitCall');
		expect(describeTerminalError('Not connected')).toBe('Not connected');
	});
});
