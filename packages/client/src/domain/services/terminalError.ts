export const TERMINAL_UNAVAILABLE_MESSAGE = 'Terminal is not available on this server — update GitYak\'s server or worker';

/**
 * What to tell the user when the terminal could not start. A server or worker older than the
 * terminal answers its commands with "Unknown command: ptySpawn", which on its own reads like a
 * bug; every other error is shown as the backend worded it.
 */
export function describeTerminalError(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);

	return message.startsWith('Unknown command: pty') ? TERMINAL_UNAVAILABLE_MESSAGE : message;
}
