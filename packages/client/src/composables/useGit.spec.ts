import {describe, it, expect, beforeEach, vi} from 'vitest';
import {ref} from 'vue';
import {ENetworkCommand} from '@/domain';

const call = vi.fn<(command: string, payload: Record<string, unknown>) => Promise<unknown>>();

vi.mock('./useWebSocket', () => ({useWebSocket: () => ({call})}));
vi.mock('./useProject', () => ({useProject: () => ({currentProject: ref({id: 'p1', path: '/repo'})})}));
vi.mock('./useLayout', () => ({useLayout: () => ({setLoading: () => {}})}));
vi.mock('./useActivityLog', () => ({useActivityLog: () => ({addLog: () => {}})}));
vi.mock('./useBackgroundTasks', () => ({useBackgroundTasks: () => ({track: (_label: string, run: () => Promise<unknown>) => run()})}));
vi.mock('./useSafeDirectory', () => ({useSafeDirectory: () => ({request: () => {}})}));

const {useGit} = await import('./useGit');

const PATCH_FILE = '.git/gityak-hunk.patch';

function gitArgs(): Array<Array<string>> {
	return call.mock.calls
		.filter(([command]) => command === ENetworkCommand.GitCall)
		.map(([, payload]) => payload.args as Array<string>);
}

beforeEach(() => {
	call.mockReset();
	call.mockResolvedValue('');
});

describe('useGit.applyPatch', () => {
	it('writes the patch to a scratch file before applying it', async () => {
		await useGit().applyPatch('PATCH', 'stage');

		expect(call.mock.calls[0]).toEqual([
			ENetworkCommand.WriteFile,
			{repo_path: '/repo', file_path: PATCH_FILE, content: 'PATCH'},
		]);
	});

	it.each([
		['stage', ['apply', '--whitespace=nowarn', '--cached', PATCH_FILE]],
		['unstage', ['apply', '--whitespace=nowarn', '--cached', '-R', PATCH_FILE]],
		['discard', ['apply', '--whitespace=nowarn', '-R', PATCH_FILE]],
		// Undo of a discarded hunk: forward, into the working tree only.
		['restore', ['apply', '--whitespace=nowarn', PATCH_FILE]],
	] as const)('%s runs git %j', async (mode, args) => {
		await useGit().applyPatch('PATCH', mode);

		expect(gitArgs()).toEqual([args]);
	});
});

describe('useGit discard helpers', () => {
	// A glob character in a name must not widen the discard: `test[1].txt` would match test1.txt.
	it('restores a tracked file as a literal pathspec', async () => {
		await useGit().discardFile('test[1].txt');

		expect(gitArgs()).toEqual([['restore', '--', ':(literal)test[1].txt']]);
	});

	it('deletes an untracked file as a literal pathspec', async () => {
		await useGit().deleteUntrackedFile(' lead[*].txt');

		expect(gitArgs()).toEqual([['clean', '-f', '--', ':(literal) lead[*].txt']]);
	});
});
