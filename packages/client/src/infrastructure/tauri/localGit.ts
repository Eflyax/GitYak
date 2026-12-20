import {Command} from '@tauri-apps/plugin-shell';
import {getShellPath} from './shellPath';

/**
 * Whether git runs on this computer, with the PATH every local git call gets. A missing program
 * makes the spawn itself fail; the macOS stub at /usr/bin/git exits non-zero until the Xcode
 * Command Line Tools are installed.
 */
export async function isLocalGitInstalled(): Promise<boolean> {
	try {
		const result = await Command.create('git', ['--version'], {env: {PATH: await getShellPath()}}).execute();

		return result.code === 0;
	}
	catch {
		return false;
	}
}
