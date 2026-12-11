import {describe, it, expect, beforeEach, vi} from 'vitest';
import {ref} from 'vue';
import type {ICommit} from '@/domain';
import type {IMenuDeps} from '@/composables/useContextMenu';

interface IMenuItem {
	label: string;
	onClick?: () => Promise<void> | void;
}

const
	showContextMenu = vi.fn<(options: {items: Array<IMenuItem>}) => void>(),
	record = vi.fn(async (_label: string, _worktree: string, run: () => Promise<unknown>) => run()),
	cherryPick = vi.fn(async (_hashes: Array<string>) => {}),
	revertCommit = vi.fn(async (_hash: string) => {}),
	commits = ref<Array<Partial<ICommit>>>([]),
	selectedHashes = ref<Array<string>>([]);

vi.mock('@imengyu/vue3-context-menu', () => ({default: {showContextMenu}}));
vi.mock('@/composables/useGit', () => ({
	useGit: () => ({callGit: vi.fn(), cherryPick, revertCommit, pushCommit: vi.fn()}),
}));
vi.mock('@/composables/useStash', () => ({useStash: () => ({loadStashes: vi.fn()})}));
vi.mock('@/composables/useWorkingTree', () => ({useWorkingTree: () => ({loadStatus: vi.fn(async () => {})})}));
vi.mock('@/composables/useCommits', () => ({
	useCommits: () => ({commits, commitMap: ref(new Map()), selectedHashes, loadCommits: vi.fn()}),
}));
vi.mock('@/composables/useBranches', () => ({
	useBranches: () => ({loadBranches: vi.fn(), currentBranch: ref({name: 'main'})}),
}));
vi.mock('@/composables/useNotify', () => ({useNotify: () => ({success: vi.fn(), error: vi.fn()})}));
vi.mock('@/composables/useUndo', () => ({useUndo: () => ({record})}));
vi.mock('@/composables/undoTransitions', () => ({backupWorkingTree: vi.fn(), hardResetTransition: vi.fn()}));
vi.mock('@/composables/useCommitForm', () => ({useCommitForm: () => ({prefill: vi.fn(), amendMode: ref(false)})}));
vi.mock('@/composables/menus/useStashMenu', () => ({useStashMenu: () => ({buildStashMenuItems: () => []})}));

const {useCommitMenu} = await import('./useCommitMenu');

const SHA = 'a'.repeat(40);

function deps(): IMenuDeps {
	return {
		menuIcon: () => null,
		withHeader: (_label: string, items: Array<unknown>) => items,
		THEME: 'dark',
		refreshAll: vi.fn(async () => {}),
		isWorkingTreeDirty: () => false,
		showReferenceModal: ref(false),
		referenceModalType: ref(0),
		referenceModalMode: ref('create'),
		referenceModalCommitHash: ref(undefined),
		referenceModalInitialName: ref(undefined),
		referenceModalStashId: ref(undefined),
		showDeleteStashConfirm: ref(false),
		deleteStashId: ref(undefined),
		deleteStashSubject: ref(''),
	} as unknown as IMenuDeps;
}

async function clickMenuItem(label: string): Promise<void> {
	useCommitMenu(deps()).contextMenuCommit({
		e: {x: 0, y: 0} as MouseEvent,
		commit: {hash: SHA, hashAbbr: SHA.slice(0, 7), subject: 'Second', isStash: false} as ICommit,
	});

	const item = showContextMenu.mock.calls[0]![0].items.find(candidate => candidate.label === label);

	await item!.onClick!();
}

beforeEach(() => {
	vi.clearAllMocks();
	commits.value = [{hash: SHA, parents: []}];
	selectedHashes.value = [SHA];
});

describe('useCommitMenu undo recording', () => {
	// R15: undo must take the picked changes out of the working tree too, not leave them behind.
	it('records cherry-pick with the checkout worktree mode', async () => {
		await clickMenuItem('Cherry pick');

		expect(record).toHaveBeenCalledWith('cherry-pick 1 commit', 'checkout', expect.any(Function));
		expect(cherryPick).toHaveBeenCalledWith([SHA]);
	});

	it('records revert with the checkout worktree mode', async () => {
		await clickMenuItem('Revert commit');

		expect(record).toHaveBeenCalledWith(`revert ${SHA.slice(0, 7)}`, 'checkout', expect.any(Function));
		expect(revertCommit).toHaveBeenCalledWith(SHA);
	});
});
