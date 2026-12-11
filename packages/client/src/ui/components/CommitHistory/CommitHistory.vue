<template>
	<div class="commit-history">
		<!-- Floating search, opened with Cmd/Ctrl+F, closed with Esc. -->
		<div
			v-if="searchOpen && currentProject && !needsInit"
			class="commit-history__search"
		>
			<Icon name="mdi-magnify" />
			<input
				ref="searchInputEl"
				v-model="searchInput"
				test-id="commit-search-input"
				class="commit-history__search-input"
				type="text"
				placeholder="text, author:, file:, content:, or part of a commit hash"
				@keydown.enter="runSearch"
				@keydown.esc.stop.prevent="closeSearch"
			>
			<button
				test-id="commit-search-close"
				class="commit-history__search-icon-btn"
				title="Close search (Esc)"
				@click="closeSearch"
			>
				<Icon name="mdi-close" />
			</button>
		</div>

		<div
			v-if="isSearching && !loading"
			test-id="commit-search-summary"
			class="commit-history__search-summary"
		>
			<span>{{ commits.length }} matching commit{{ commits.length === 1 ? '' : 's' }}</span>
			<button
				test-id="commit-search-clear"
				class="commit-history__search-summary-clear"
				title="Clear search"
				@click="clearSearch"
			>
				Clear
			</button>
		</div>

		<!-- Loading overlay -->
		<div
			v-if="loading && !commits.length"
			class="commit-history__loading"
		>
			<n-spin size="small" />
		</div>

		<!-- Empty state - no project -->
		<div
			v-else-if="!currentProject"
			class="commit-history__empty"
		>
			<Icon name="mdi-source-repository" />
			<span>No repository open</span>
		</div>

		<!-- Empty state - needs init -->
		<div
			v-else-if="needsInit && !loading"
			class="commit-history__empty"
		>
			<Icon name="mdi-source-repository" />
			<span>This folder is not a git repository.</span>
			<NButton
				test-id="init-repo-btn"
				type="primary"
				size="small"
				@click="showInitDialog = true"
			>
				Initialize repository
			</NButton>
		</div>

		<!-- Empty state - nothing matched the search -->
		<div
			v-else-if="!commits.length && !loading && isSearching"
			test-id="commit-search-empty"
			class="commit-history__empty"
		>
			<Icon name="mdi-magnify" />
			<span>No commits match this search.</span>
			<NButton
				size="small"
				@click="clearSearch"
			>
				Clear search
			</NButton>
		</div>

		<!-- Empty state - no commits yet -->
		<div
			v-else-if="!commits.length && !loading"
			class="commit-history__empty"
		>
			<Icon name="mdi-git" />
			<span>No commits found</span>
		</div>

		<!-- Graph + rows -->
		<div
			v-else
			ref="scrollEl"
			class="commit-history__scroll"
		>
			<div
				class="commit-history__content"
				:style="{height: visibleCommits.length * ROW_HEIGHT + (footerText ? FOOTER_HEIGHT : 0) + 'px'}"
			>
				<!-- Only the rows around the viewport are rendered; the content keeps the full
					height so the scrollbar reflects the whole loaded history. -->
				<!-- References column (LEFT of graph) -->
				<div
					class="commit-history__refs-col"
					:style="{transform: `translateY(${windowStart * ROW_HEIGHT}px)`}"
				>
					<CommitRefsRow
						v-for="commit in windowCommits"
						:key="commit.hash"
						:commit="commit"
					/>
				</div>

				<!-- SVG graph overlay -->
				<div
					class="commit-history__graph-col"
					:style="{left: REFS_WIDTH + 'px'}"
				>
					<CommitGraph
						:commits="visibleCommits"
						:selected-hash="selectedHash"
						:row-offset="hiddenRows"
						:start-index="windowStart"
						:end-index="windowEnd"
						:max-level="maxLevel"
					/>
				</div>

				<!-- Commit rows -->
				<div
					class="commit-history__rows"
					:style="{transform: `translateY(${windowStart * ROW_HEIGHT}px)`}"
				>
					<CommitRow
						v-for="commit in windowCommits"
						:key="commit.hash"
						:commit="commit"
						:is-selected="selectedHashes.includes(commit.hash)"
						:is-flashing="flashHash === commit.hash"
						:offset="totalLeftMargin"
						@select="handleSelectCommit(commit, $event)"
						@contextmenu="onContextMenu(commit, $event)"
					/>
				</div>

				<div
					v-if="footerText"
					test-id="commit-history-footer"
					class="commit-history__footer"
					:style="{top: visibleCommits.length * ROW_HEIGHT + 'px', left: totalLeftMargin + 'px'}"
				>
					<n-spin
						v-if="isLoadingMore"
						:size="12"
					/>
					{{ footerText }}
				</div>
			</div>
		</div>
	</div>

	<ReferenceModal
		v-model:show="showReferenceModal"
		:type="referenceModalType"
		:mode="referenceModalMode"
		:commit-hash="referenceModalCommitHash"
		:initial-name="referenceModalInitialName"
		:stash-id="referenceModalStashId"
		@done="refresh"
	/>

	<ConfirmDialog
		v-model:show="showDeleteStashConfirm"
		title="Delete stash"
		:message="`Delete ${deleteStashId ?? 'stash'}: ${deleteStashSubject}.`"
		@confirm="handleConfirmDeleteStash"
	/>

	<ConfirmDialog
		v-model:show="showInitDialog"
		title="Initialize repository"
		message="Default branch: master · README.md will be created · 'Initial commit' will be made."
		@confirm="handleInitRepo"
	/>
</template>

<script setup lang="ts">
import {ref, computed, onMounted, onUnmounted, watch, nextTick} from 'vue';
import {NSpin, NButton, useMessage} from 'naive-ui';
import CommitGraph from './CommitGraph.vue';
import CommitRow from './CommitRow.vue';
import CommitRefsRow from './CommitRefsRow.vue';
import Icon from '@/ui/components/Icon.vue';
import ReferenceModal from '@/ui/components/ReferenceModal.vue';
import ConfirmDialog from '@/ui/components/ConfirmDialog.vue';
import {useCommits} from '@/composables/useCommits';
import {useWorkingTree} from '@/composables/useWorkingTree';
import {useStash} from '@/composables/useStash';
import {useBranches} from '@/composables/useBranches';
import {useProject} from '@/composables/useProject';
import {useLayout} from '@/composables/useLayout';
import {useContextMenu} from '@/composables/useContextMenu';
import {useGit} from '@/composables/useGit';
import {useListNav} from '@/composables/useListNav';
import {useCommands} from '@/composables/useCommands';
import {useRepoMaintenance} from '@/composables/useRepoMaintenance';
import type {ICommit} from '@/domain';
import {isTerminalTarget} from '@/composables/useKeyboard';
import {computeRowWindow, scrollTopToCenter, scrollTopToReveal} from '@/domain/services/rowWindow';


const ROW_HEIGHT = 28;
const REFS_WIDTH = 180;
const FOOTER_HEIGHT = 28;
// Rows rendered beyond each edge of the viewport, so a fast scroll does not flash empty space.
const OVERSCAN = 10;

const message = useMessage();
const {
	commits, selectedHashes, selectCommit, toggleCommitSelection, loadCommits, search, isSearching,
	searchQuery, loadMore, allLoaded, isLoadingMore, limitReached, maxLevel, revealRequest,
} = useCommits();

const {loadStatus, hasChanges, conflictDetected} = useWorkingTree();
const {loadStashes, stashDrop} = useStash();
const {loadBranches} = useBranches();
const {currentProject} = useProject();
const {loading} = useLayout();
const {isGitRepo, initRepo, writeFile, callGit, commit} = useGit();
const {register, unregister, setActive, enterList, activeList} = useListNav();
const {paletteOpen} = useCommands();
const {ensureCommitGraph} = useRepoMaintenance();

const {
	contextMenuCommit,
	showReferenceModal,
	referenceModalType,
	referenceModalMode,
	referenceModalCommitHash,
	referenceModalInitialName,
	referenceModalStashId,
	showDeleteStashConfirm,
	deleteStashId,
	deleteStashSubject,
} = useContextMenu();

const needsInit = ref(false);
const showInitDialog = ref(false);
const searchInput = ref('');
const searchOpen = ref(false);
const searchInputEl = ref<HTMLInputElement | null>(null);

function openSearch(): void {
	// Reflect the filter already applied (if any), so reopening shows the live query.
	searchInput.value = searchQuery.value;
	searchOpen.value = true;

	void nextTick(() => {
		searchInputEl.value?.focus();
		searchInputEl.value?.select();
	});
}

// Closing only hides the field; any applied filter stays, shown by the summary bar (which
// offers "Clear"). Matches a browser's find bar: Esc hides it without dropping the results.
function closeSearch(): void {
	searchOpen.value = false;
}

async function runSearch(): Promise<void> {
	await search(searchInput.value);
}

async function clearSearch(): Promise<void> {
	searchInput.value = '';
	searchOpen.value = false;
	await search('');
}

async function handleConfirmDeleteStash(): Promise<void> {
	const id = deleteStashId.value;

	if (!id) return;

	// useStash reloads the stash list itself.
	await stashDrop(id);
	await loadCommits();
}

async function handleInitRepo(): Promise<void> {
	try {
		await initRepo('master');
		needsInit.value = false;
		await refresh();
	}
	catch (e: unknown) {
		message.error(e instanceof Error ? e.message : 'Failed to initialize repository');
	}
}

// Create the first commit (README named after the project folder) for a repo
// that has none yet - whether freshly `git init`ed here or opened from outside.
async function bootstrapInitialCommit(): Promise<void> {
	const path = currentProject.value?.path ?? '';
	const folderName = path.split('/').filter(Boolean).pop()
		?? currentProject.value?.alias
		?? 'Repository';

	await writeFile('README.md', `# ${folderName}\n`);
	await callGit('add', 'README.md');
	await commit('Initial commit');
}

const scrollEl = ref<HTMLElement | null>(null);

// The working-tree row is always the first commit when present. Hidden (a clean tree), it is
// sliced off rather than the commits re-indexed, so every other row moves up by one.
const hiddenRows = computed((): number => {
	const showWorkingTree = hasChanges.value || conflictDetected.value;

	return !showWorkingTree && commits.value[0]?.hash === 'WORKING_TREE' ? 1 : 0;
});

const visibleCommits = computed((): ICommit[] =>
	hiddenRows.value ? commits.value.slice(hiddenRows.value) : commits.value,
);

// Rendered rows. Kept as two plain numbers so a scroll that stays within the same rows
// changes nothing and re-renders nothing.
const windowStart = ref(0);
const windowEnd = ref(0);

const windowCommits = computed(() => visibleCommits.value.slice(windowStart.value, windowEnd.value));

const footerText = computed((): string => {
	if (isLoadingMore.value) return 'Loading more commits…';

	if (limitReached.value) {
		return `Showing ${visibleCommits.value.length} commits - the limit can be raised in Settings`;
	}

	return '';
});

let frame = 0;

function updateWindow(): void {
	const el = scrollEl.value;

	if (!el) return;

	const range = computeRowWindow(el.scrollTop, el.clientHeight, ROW_HEIGHT, visibleCommits.value.length, OVERSCAN);

	windowStart.value = range.start;
	windowEnd.value = range.end;

	// Fetch the next page while a screenful of rows is still left to scroll through.
	const rowsPerScreen = Math.ceil(el.clientHeight / ROW_HEIGHT);

	if (!allLoaded.value && !isLoadingMore.value && range.end + rowsPerScreen >= visibleCommits.value.length) {
		void loadMore();
	}
}

function onScroll(): void {
	if (frame) return;

	frame = requestAnimationFrame(() => {
		frame = 0;
		updateWindow();
	});
}

const resizeObserver = new ResizeObserver(() => updateWindow());

// The scroll container exists only while there are commits to show (v-else above), so the
// listeners follow the element rather than the component.
watch(scrollEl, (el, previous) => {
	if (previous) {
		previous.removeEventListener('scroll', onScroll);
		resizeObserver.unobserve(previous);
	}

	if (el) {
		el.addEventListener('scroll', onScroll, {passive: true});
		resizeObserver.observe(el);
		updateWindow();
	}
});

// A reload or a new page changes the row count; a short list may still not fill the viewport.
watch(() => visibleCommits.value.length, () => void nextTick(updateWindow));

// A new repo or search starts at the top of the list.
watch([() => currentProject.value, isSearching], () => {
	if (scrollEl.value) scrollEl.value.scrollTop = 0;
});

// First selected hash → drives graph highlight and row selection
const selectedHash = computed(() => selectedHashes.value[0]);

const graphWidth = computed(() => {
	if (!visibleCommits.value.length) return 0;

	return (maxLevel.value + 1) * 20 + 12 + 16 + 4;
});

const totalLeftMargin = computed(() => REFS_WIDTH + graphWidth.value);

async function refresh(): Promise<void> {
	if (!currentProject.value) {
		return;
	}

	try {
		const repoExists = await isGitRepo();

		if (!repoExists) {
			needsInit.value = true;

			return;
		}
	}
	catch (e: unknown) {
		// The repository could not be reached - a tunnel still coming up, a dropped socket.
		// Leave needsInit as it was: claiming "not a git repository" here would latch a
		// transport problem onto the repo, and nothing later clears it.
		message.error(e instanceof Error ? e.message : 'Failed to reach the repository');

		return;
	}

	needsInit.value = false;

	try {
		// A git repo with no commits yet (fresh `git init`) has no HEAD and `git log`
		// would fail → seed it with the initial commit before loading.
		const hasHead = await callGit('rev-parse', '--verify', 'HEAD').then(() => true).catch(() => false);

		if (!hasHead) {
			await bootstrapInitialCommit();
		}

		await Promise.all([
			loadStatus(),
			loadStashes(),
			loadBranches(),
			loadCommits(),
		]);

		// After the history is on screen, so a remote worker that runs one command at a time
		// never makes the first load wait behind it.
		void ensureCommitGraph();
	}
	catch (e: unknown) {
		message.error(e instanceof Error ? e.message : 'Failed to load repository data');
	}
}

function handleSelectCommit(commit: ICommit, event: MouseEvent): void {
	setActive('commits');

	if (event.metaKey || event.ctrlKey) {
		toggleCommitSelection(commit.hash);
	}
	else {
		selectCommit(commit.hash);
	}
}

function scrollCommitIntoView(index: number): void {
	const el = scrollEl.value;

	if (!el) return;

	const target = scrollTopToReveal(el.scrollTop, el.clientHeight, index, ROW_HEIGHT);

	if (target !== null) {
		el.scrollTop = target;
	}
}

// How long a commit jumped to from the sidebar keeps its flash.
const FLASH_MS = 1200;
const flashHash = ref<string | null>(null);
let flashTimer: ReturnType<typeof setTimeout> | undefined;

// A branch or tag clicked in the sidebar: bring its commit into the middle of the history
// (unless it is already on screen) and flash it, so the eye finds it.
watch(revealRequest, request => {
	if (!request) return;

	setActive('commits');

	void nextTick(() => {
		const el = scrollEl.value;
		const index = visibleCommits.value.findIndex(c => c.hash === request.hash);

		if (!el || index === -1) return;

		if (scrollTopToReveal(el.scrollTop, el.clientHeight, index, ROW_HEIGHT) !== null) {
			el.scrollTop = scrollTopToCenter(el.clientHeight, index, ROW_HEIGHT);
		}

		// Cleared first, so a second click on the same ref restarts the animation.
		flashHash.value = null;
		clearTimeout(flashTimer);

		void nextTick(() => {
			flashHash.value = request.hash;
			flashTimer = setTimeout(() => { flashHash.value = null; }, FLASH_MS);
		});
	});
});

function moveCommit(delta: number): void {
	const list = visibleCommits.value;

	if (!list.length) return;

	const current = list.findIndex(c => c.hash === selectedHash.value);
	const next = current === -1
		? 0
		: Math.max(0, Math.min(list.length - 1, current + delta));
	const target = list[next];

	if (!target) return;

	selectCommit(target.hash);
	void nextTick(() => scrollCommitIntoView(next));
}

function onContextMenu(commit: ICommit, event: MouseEvent): void {
	if (!selectedHashes.value.includes(commit.hash)) {
		selectCommit(commit.hash);
	}
	contextMenuCommit({e: event, commit});
}

function isTypingTarget(target: EventTarget | null): boolean {
	const el = target as HTMLElement | null;

	if (!el) return false;

	return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable;
}

// Backspace on a selected stash opens the same delete-stash confirmation the context
// menu's "Delete stash" does. Only while the commit list drives the keyboard, so it does
// not fire while typing in search or when another list/panel is active.
function onKeydown(event: KeyboardEvent): void {
	// Keys typed into the terminal belong to the shell (Ctrl+F is readline's forward-char).
	if (isTerminalTarget(event.target)) return;

	// Cmd/Ctrl+F opens the floating search over the history, replacing the browser's own find.
	if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && (event.key === 'f' || event.key === 'F')) {
		if (!currentProject.value || needsInit.value || paletteOpen.value) return;

		event.preventDefault();
		openSearch();

		return;
	}

	if (event.key !== 'Backspace') return;
	if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
	if (activeList.value !== 'commits') return;
	if (paletteOpen.value) return;
	if (isTypingTarget(event.target)) return;

	const selected = commits.value.find(c => c.hash === selectedHash.value);

	if (!selected?.isStash) return;

	event.preventDefault();

	deleteStashId.value = selected.references?.[0]?.id ?? selected.hash;
	deleteStashSubject.value = selected.subject;
	showDeleteStashConfirm.value = true;
}

onMounted(() => {
	refresh();
	register('commits', {
		moveUp: () => moveCommit(-1),
		moveDown: () => moveCommit(1),
		// Into the files of the selected commit, or the working tree's staging lists.
		moveRight: () => { enterList(['staging', 'commitFiles']); },
	});
	setActive('commits');
	document.addEventListener('keydown', onKeydown);
});

onUnmounted(() => {
	unregister('commits');
	document.removeEventListener('keydown', onKeydown);
	resizeObserver.disconnect();
	cancelAnimationFrame(frame);
	clearTimeout(flashTimer);
	scrollEl.value?.removeEventListener('scroll', onScroll);
});

watch(() => currentProject.value, refresh);

watch(commits, newCommits => {
	if (!newCommits.length) {
		return;
	}

	const selectionValid = selectedHashes.value.length > 0 &&
		newCommits.some(c => c.hash === selectedHashes.value[0]);

	if (selectionValid) {
		return;
	}

	const firstCommit = newCommits.find(c => c.hash !== 'WORKING_TREE' && !c.isStash);

	selectCommit(firstCommit ? firstCommit.hash : 'WORKING_TREE');
}, {immediate: false});
</script>

<style scoped lang="scss">
.commit-history {
	position: relative;
	display: flex;
	flex-direction: column;
	height: 100%;
	overflow: hidden;
	background-color: $bg-app;

	&__scroll {
		flex: 1;
		overflow-y: auto;
		overflow-x: hidden;
	}

	// Floating find bar: hovers over the top-right of the history, opened with Cmd/Ctrl+F.
	&__search {
		position: absolute;
		top: 8px;
		right: 12px;
		z-index: 5;
		display: flex;
		align-items: center;
		gap: 6px;
		width: min(360px, calc(100% - 24px));
		padding: 5px 8px 5px 10px;
		border: 1px solid $border;
		border-radius: 6px;
		background-color: $bg-panel;
		box-shadow: 0 6px 20px rgba(black, 0.35);
		color: $text-muted;
	}

	&__search-input {
		flex: 1;
		min-width: 0;
		border: none;
		outline: none;
		background: transparent;
		color: $text-primary;
		font-size: 12px;

		&::placeholder {
			color: $text-ghost;
		}
	}

	&__search-icon-btn {
		display: flex;
		border: none;
		background: transparent;
		color: $text-muted;
		cursor: pointer;

		&:hover {
			color: $text-primary;
		}
	}

	&__search-summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 3px 10px;
		flex-shrink: 0;
		font-size: 11px;
		color: $text-muted;
		background-color: $bg-section;
		border-bottom: 1px solid $border;
	}

	&__search-summary-clear {
		border: none;
		background: transparent;
		color: $color-accent;
		font-size: 11px;
		cursor: pointer;

		&:hover {
			text-decoration: underline;
		}
	}

	&__content {
		position: relative;
	}

	&__refs-col {
		position: absolute;
		top: 0;
		left: 0;
		width: 180px;
		z-index: 1;
		// Clicks pass through to the full-width commit rows below; the chips opt back in.
		pointer-events: none;
	}

	&__graph-col {
		position: absolute;
		top: 0;
		bottom: 0;
		pointer-events: none;
	}

	&__rows {
		width: 100%;
	}

	&__footer {
		position: absolute;
		right: 0;
		display: flex;
		align-items: center;
		gap: 6px;
		height: 28px;
		padding: 0 10px;
		font-size: 11px;
		color: $text-muted;
	}

	&__loading {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		color: #555;
	}

	&__empty {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 10px;
		color: #3a3f48;
		font-size: 0.85em;

		svg {
			width: 32px;
			height: 32px;
			opacity: 0.4;
		}
	}
}
</style>
