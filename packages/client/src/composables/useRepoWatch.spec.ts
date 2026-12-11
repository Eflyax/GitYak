import {describe, it, expect, beforeEach, afterEach, vi} from 'vitest';
import {ref} from 'vue';

const
	listeners: Array<(event: unknown) => void> = [],
	loadCommits = vi.fn<() => Promise<void>>(),
	loadBranches = vi.fn<() => Promise<void>>(),
	loadStatus = vi.fn<() => Promise<void>>(),
	verify = vi.fn<() => Promise<void>>();

vi.mock('./useWebSocket', () => ({
	useWebSocket: () => ({
		call: vi.fn(async () => undefined),
		onEvent: (listener: (event: unknown) => void) => {
			listeners.push(listener);
			return () => {};
		},
		onReconnect: () => () => {},
	}),
}));
vi.mock('./useProject', () => ({useProject: () => ({currentProject: ref({id: 'p1', path: '/repo'})})}));
vi.mock('./useCommits', () => ({useCommits: () => ({loadCommits})}));
vi.mock('./useBranches', () => ({useBranches: () => ({loadBranches})}));
vi.mock('./useWorkingTree', () => ({useWorkingTree: () => ({loadStatus})}));
vi.mock('./useUndo', () => ({useUndo: () => ({verify, clear: vi.fn()})}));
vi.mock('@git-yak/protocol', () => ({isRepoChangedEvent: () => true}));

const {useRepoWatch} = await import('./useRepoWatch');

async function fireRepoChanged(): Promise<void> {
	const watch = useRepoWatch();

	await watch.start();
	listeners.at(-1)!({type: 'repo-changed'});
	await vi.advanceTimersByTimeAsync(300);
	watch.stop();
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	listeners.length = 0;
	loadCommits.mockResolvedValue();
	loadBranches.mockResolvedValue();
	loadStatus.mockResolvedValue();
	verify.mockResolvedValue();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('useRepoWatch refresh', () => {
	it('reloads the views and then checks the undo history', async () => {
		await fireRepoChanged();

		expect(loadCommits).toHaveBeenCalledOnce();
		expect(verify).toHaveBeenCalledOnce();
	});

	// Vitest fails the run on an unhandled rejection, so these only pass with the catch in place.
	it('swallows a failed load instead of leaving an unhandled rejection', async () => {
		loadStatus.mockRejectedValue(new Error('fatal: not a git repository'));

		await fireRepoChanged();

		expect(verify).not.toHaveBeenCalled();
	});

	it('swallows a failed verify', async () => {
		verify.mockRejectedValue(new Error('connection lost'));

		await fireRepoChanged();

		expect(verify).toHaveBeenCalledOnce();
	});
});
