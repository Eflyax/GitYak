// Stands in for `@tauri-apps/api/core` in the Tauri 1 build.
export {invoke} from '@tauri-apps/api-v1/tauri';

/**
 * Tauri 1 has no IPC channels. Only here so the build compiles: the commands that use one (the
 * repository watcher and the terminal) refuse to run in this build before constructing it.
 */
export class Channel<T = unknown> {
	id = 0;
	onmessage: (response: T) => void = () => undefined;

	constructor(_onmessage?: (response: T) => void) {
		throw new Error('Channel is not available in Tauri 1');
	}
}
