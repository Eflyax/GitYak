<template>
	<div class="file-diff">
		<!-- Top bar -->
		<div class="file-diff__topbar">
			<div class="file-diff__breadcrumb">
				<span
					v-for="(part, i) in pathParts"
					:key="i"
					class="file-diff__breadcrumb-part"
				>
					<span
						class="file-diff__breadcrumb-segment"
						:class="{'file-diff__breadcrumb-segment--file': i === pathParts.length - 1}"
					>{{ part }}</span>
					<span
						v-if="i < pathParts.length - 1"
						class="file-diff__breadcrumb-sep"
					>/</span>
				</span>
			</div>

			<!-- A file with changes both staged and not: which of the two diffs is shown. -->
			<div
				v-if="otherAreaFile"
				test-id="file-diff-areas"
				class="file-diff__tabs"
			>
				<button
					v-for="area in AREA_TABS"
					:key="area.key"
					:test-id="`file-diff-area-${area.key}`"
					class="file-diff__tab"
					:class="{'file-diff__tab--active': activeFile?.area === area.key}"
					@click="showArea(area.key)"
				>
					{{ area.label }}
				</button>
			</div>

			<!-- Side by side, or one column of removed and added lines the way git prints them. -->
			<div
				v-if="hasTextDiff && !blameOn"
				class="file-diff__tabs"
			>
				<button
					v-for="view in VIEW_TABS"
					:key="view.key"
					:test-id="`file-diff-tab-${view.key}`"
					class="file-diff__tab"
					:class="{'file-diff__tab--active': diffView === view.key}"
					:title="view.title"
					@click="diffView = view.key"
				>
					{{ view.label }}
				</button>
			</div>

			<div class="file-diff__actions">
				<button
					v-if="hasTextDiff"
					test-id="toggle-line-numbers-btn"
					class="file-diff__action-btn"
					:class="{'file-diff__action-btn--on': lineNumbersOn}"
					title="Line numbers"
					@click="lineNumbersOn = !lineNumbersOn"
				>
					<svg
						width="13"
						height="13"
						viewBox="0 0 24 24"
						fill="currentColor"
					>
						<path d="M2 17h2v.5H3v1h1v.5H2v1h3v-4H2v1zm1-9h1V4H2v1h1v3zm-1 3h1.8L2 13.1v.9h3v-1H3.2L5 10.9V10H2v1zm5-6v2h14V5H7zm0 14h14v-2H7v2zm0-6h14v-2H7v2z" />
					</svg>
				</button>
				<button
					v-if="imageKind === 'svg'"
					test-id="toggle-image-preview-btn"
					class="file-diff__action-btn"
					:class="{'file-diff__action-btn--on': previewOn}"
					title="Image preview"
					@click="previewOn = !previewOn"
				>
					<svg
						width="13"
						height="13"
						viewBox="0 0 24 24"
						fill="currentColor"
					>
						<path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z" />
					</svg>
				</button>
				<button
					v-if="canBlame"
					test-id="toggle-blame-btn"
					class="file-diff__action-btn"
					:class="{'file-diff__action-btn--on': blameOn}"
					title="Blame"
					@click="toggleBlame"
				>
					<svg
						width="13"
						height="13"
						viewBox="0 0 24 24"
						fill="currentColor"
					>
						<path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z" />
					</svg>
				</button>
				<button
					v-if="hasHistory"
					test-id="toggle-history-btn"
					class="file-diff__action-btn"
					:class="{'file-diff__action-btn--on': historyOn}"
					title="History"
					@click="toggleHistory"
				>
					<svg
						width="13"
						height="13"
						viewBox="0 0 24 24"
						fill="currentColor"
					>
						<path d="M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z" />
					</svg>
				</button>

				<NButton
					v-if="activeFile?.area === EFileArea.Unstaged && !isConflictFile"
					test-id="stage-file-btn-diff"
					size="tiny"
					type="success"
					secondary
					:loading="moving"
					@click.stop="moveFileTo(EFileArea.Staged)"
				>
					Stage file
				</NButton>
				<NButton
					v-else-if="activeFile?.area === EFileArea.Staged"
					test-id="unstage-file-btn-diff"
					size="tiny"
					type="warning"
					secondary
					:loading="moving"
					@click.stop="moveFileTo(EFileArea.Unstaged)"
				>
					Unstage file
				</NButton>
			</div>

			<button
				test-id="close-file-diff-btn"
				class="file-diff__action-btn"
				title="Close"
				@click="emit('close')"
			>
				<svg
					width="13"
					height="13"
					viewBox="0 0 24 24"
					fill="currentColor"
				>
					<path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
				</svg>
			</button>
		</div>

		<!-- Conflict resolution: two-column, pick side(s) per hunk -->
		<ConflictResolver
			v-if="isConflictFile"
			:content="modified"
			:file-path="activePath ?? ''"
			@saved="emit('close')"
		/>

		<!-- Monaco diff editor -->
		<div
			v-else
			class="file-diff__body"
		>
			<div
				v-if="historyOn && hasHistory"
				test-id="file-history-panel"
				class="file-diff__history"
			>
				<div class="file-diff__history-head">
					History
				</div>
				<div
					v-if="historyLoading && !historyEntries.length"
					test-id="file-history-loading"
					class="file-diff__history-empty"
				>
					Loading history…
				</div>
				<div
					v-else-if="historyError"
					test-id="file-history-error"
					class="file-diff__history-empty file-diff__history-empty--error"
				>
					Could not load the history: {{ historyError }}
				</div>
				<div
					v-else-if="!historyEntries.length"
					test-id="file-history-empty"
					class="file-diff__history-empty"
				>
					No history for this file.
				</div>
				<button
					v-for="entry in historyEntries"
					:key="entry.hash"
					test-id="file-history-entry"
					class="file-diff__history-item"
					:class="{'file-diff__history-item--active': entry.hash === historyRevision}"
					@click="showRevision(entry)"
				>
					<span class="file-diff__history-subject">{{ entry.subject }}</span>
					<span class="file-diff__history-meta">{{ entry.author }} · {{ formatDate(entry.date) }}</span>
				</button>
			</div>

			<!-- Blame needs its own editor: Monaco's diff view does not render injected text,
			     so annotations added to the modified side stay invisible there. -->
			<div
				v-if="blameOn && blameLoading"
				test-id="blame-loading"
				class="file-diff__blame-loading"
			>
				Loading blame…
			</div>

			<div
				v-else-if="blameOn && !blame.length"
				test-id="blame-error"
				class="file-diff__blame-loading file-diff__blame-loading--error"
			>
				Blame is not available: {{ blameError }}
			</div>

			<div
				v-else-if="blameOn"
				test-id="blame-view"
				class="file-diff__editor"
			>
				<vue-monaco-editor
					:value="blameContent"
					:language="language"
					theme="vs-dark"
					:options="blameEditorOptions"
					class="file-diff__monaco"
					@mount="handleBlameEditorMount"
				/>
			</div>

			<div
				v-else
				class="file-diff__editor file-diff__editor--stack"
			>
				<!-- v-show, not v-if: the hunk widgets and edit checks hold on to this editor. -->
				<div
					v-show="imageKind !== 'raster'"
					class="file-diff__code"
				>
					<vue-monaco-diff-editor
						:original="original"
						:modified="modified"
						:language="language"
						theme="vs-dark"
						:options="editorOptions"
						class="file-diff__monaco"
						@mount="handleEditorMount"
					/>
				</div>

				<!-- A raster image has no text to diff, so its preview takes the whole area;
				     an SVG preview sits under its source. -->
				<div
					v-if="imageKind === 'raster' || (imageKind === 'svg' && previewOn)"
					class="file-diff__preview"
					:class="{'file-diff__preview--full': imageKind === 'raster'}"
				>
					<ImagePreview
						:key="loadCount"
						:original="originalImage"
						:modified="previewModified"
					/>
				</div>
			</div>
		</div>

		<ConfirmDialog
			v-model:show="showDiscardHunkConfirm"
			title="Discard hunk"
			message="This will permanently discard this change from the working tree. Are you sure?"
			@confirm="confirmDiscardHunk"
		/>
	</div>
</template>

<script setup lang="ts">
import {ref, computed, watch, onMounted, onBeforeUnmount} from 'vue';
import type {editor} from 'monaco-editor';
import type * as Monaco from 'monaco-editor';
import {NButton} from 'naive-ui';
import {VueMonacoDiffEditor, VueMonacoEditor} from '@guolao/vue-monaco-editor';
import {useGit} from '@/composables/useGit';
import {useWorkingTree} from '@/composables/useWorkingTree';
import {useStagingActions} from '@/composables/useStagingActions';
import {useDateFormat} from '@/composables/useDateFormat';
import {useFileDiff} from '@/composables/useFileDiff';
import {useFileHistory} from '@/composables/useFileHistory';
import {getMonacoLanguage} from '@/composables/useMonacoLanguage';
import {useCommands} from '@/composables/useCommands';
import ConflictResolver from './ConflictResolver.vue';
import ImagePreview from './ImagePreview.vue';
import type {IImageSide} from '@/composables/useFileDiff';
import {formatBytes, isRasterImagePath, isSvgPath, svgDataUrl} from '@/domain/services/imagePreview';
import ConfirmDialog from '../ConfirmDialog.vue';
import {useNotify} from '@/composables/useNotify';
import {lineTargets} from '@/domain/services/patch';
import type {IHunk} from '@/domain/services/patch';
import type {IFileHistoryEntry} from '@/domain/services/fileHistory';
import {EFileArea, EFileStatus} from '@/domain';
import type {IFileStatus} from '@/domain';
import {useDiffViewSettings} from '@/composables/useDiffViewSettings';
import type {TDiffView} from '@/composables/useDiffViewSettings';
import {isTerminalTarget} from '@/composables/useKeyboard';

const emit = defineEmits<{
	close: []
}>();

const {paletteOpen} = useCommands();

// Esc closes the editor. Capture phase so it fires before Monaco swallows the key - which also
// puts it ahead of xterm, so Escape typed into the terminal (vim, less) is left to the shell.
function onKeydown(event: KeyboardEvent): void {
	if (isTerminalTarget(event.target)) return;
	if (event.key !== 'Escape' || paletteOpen.value) return;

	event.preventDefault();
	event.stopPropagation();
	emit('close');
}

onMounted(() => document.addEventListener('keydown', onKeydown, true));
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown, true));

const {activePath} = useGit();
const {loadStatus} = useWorkingTree();
const {stageFile} = useStagingActions();
const {formatDate} = useDateFormat();
const {
	original,
	modified,
	originalImage,
	modifiedImage,
	loadCount,
	patch,
	hunkActions,
	lineDirection,
	applyHunk,
	applyLine,
	loadDiff,
	activeFile,
	activeRevisions,
} = useFileDiff();
const {
	entries: historyEntries,
	loading: historyLoading,
	historyError,
	blame,
	blameLoading,
	blameError,
	loadHistory,
	loadBlame,
	clear: clearHistory,
} = useFileHistory();
const {status} = useWorkingTree();
const {unstageFile} = useStagingActions();
const {diffView, lineNumbersOn} = useDiffViewSettings();
const notify = useNotify();

const VIEW_TABS: Array<{key: TDiffView; label: string; title: string}> = [
	{key: 'fileDiff', label: 'File Diff', title: 'Old and new file side by side'},
	{key: 'gitDiff', label: 'Git Diff', title: 'Removed and added lines in one column, as git prints them'},
];

const AREA_TABS: Array<{key: EFileArea.Unstaged | EFileArea.Staged; label: string}> = [
	{key: EFileArea.Unstaged, label: 'Unstaged'},
	{key: EFileArea.Staged, label: 'Staged'},
];

const isWorkingTreeFile = computed(() => !!activeFile.value && activeFile.value.area !== EFileArea.Committed);

// A file git has never committed (new, untracked or just added) has no history to show or blame.
const isNewFile = computed(() => isWorkingTreeFile.value
	&& (activeFile.value!.status === EFileStatus.Untracked || activeFile.value!.status === EFileStatus.Added));

const hasHistory = computed(() => !!activeFile.value && !isNewFile.value);

// Blame annotates the new side, so a deleted file has nothing to blame.
const canBlame = computed(() => hasHistory.value
	&& activeFile.value!.status !== EFileStatus.Deleted
	&& !isConflictFile.value
	&& imageKind.value !== 'raster');

// The same file's entry in the other area, when part of it is staged and part is not.
const otherAreaFile = computed((): IFileStatus | null => {
	const file = activeFile.value;

	if (!file || !isWorkingTreeFile.value) return null;

	const other = file.area === EFileArea.Staged ? status.value.unstaged : status.value.staged;

	return other.find(f => f.path === file.path) ?? null;
});

function showArea(area: EFileArea): void {
	const other = otherAreaFile.value;

	if (other && other.area === area) {
		void loadDiff(other);
	}
}

const language = computed(() => getMonacoLanguage(activePath.value ?? ''));

const pathParts = computed(() => (activePath.value ?? '').split('/'));
const isConflictFile = computed(() => modified.value.includes('<<<<<<<'));

// A raster image and a conflicted file are not shown in the diff editor.
const hasTextDiff = computed(() => !isConflictFile.value && imageKind.value !== 'raster');

// ── Image preview ────────────────────────────────────────────────────────────

const imageKind = computed<'svg' | 'raster' | null>(() => {
	const path = activePath.value ?? '';

	if (isSvgPath(path)) return 'svg';

	return isRasterImagePath(path) ? 'raster' : null;
});

const previewOn = ref(true);

// SVG source edited in the diff editor; null until the user changes it. The preview follows
// the edits, so the effect of a change is visible before it is saved.
const editedSvg = ref<string | null>(null);

watch(modified, () => (editedSvg.value = null));

const previewModified = computed<IImageSide | null>(() => {
	if (imageKind.value !== 'svg' || editedSvg.value === null || editedSvg.value === modified.value) {
		return modifiedImage.value;
	}

	return editedSvg.value
		? {url: svgDataUrl(editedSvg.value), size: formatBytes(new TextEncoder().encode(editedSvg.value).length)}
		: null;
});

const moving = ref(false);

// Stages or unstages the whole file, then keeps showing it from where it went - or closes the
// diff once the file has no changes left in either area.
async function moveFileTo(area: EFileArea.Staged | EFileArea.Unstaged): Promise<void> {
	const file = activeFile.value;

	if (!file || moving.value) return;

	moving.value = true;

	try {
		const moved = area === EFileArea.Staged ? await stageFile(file.path) : await unstageFile(file.path);

		if (!moved) return;

		await loadStatus();

		const list = area === EFileArea.Staged ? status.value.staged : status.value.unstaged;
		const target = list.find(f => f.path === file.path);

		if (target) {
			await loadDiff(target);
		}
		else {
			emit('close');
		}
	}
	finally {
		moving.value = false;
	}
}

let diffEditor: editor.IStandaloneDiffEditor | null = null;
let monaco: typeof Monaco | null = null;

// ── Per-hunk actions ─────────────────────────────────────────────────────────
// One Monaco content widget per git hunk, anchored to the hunk's first line in the modified
// editor. Monaco keeps them positioned while the user scrolls; we only rebuild them when the
// underlying patch changes. Each widget sits in an empty one-line view zone of its own, so the
// buttons get a row to themselves instead of covering the line above the hunk. The diff
// editor pads the original side for these zones, so both sides stay aligned.

const
	hunkWidgets: Array<editor.IContentWidget> = [],
	hunkZoneIds: Array<string> = [],
	showDiscardHunkConfirm = ref(false),
	pendingDiscardHunk = ref<IHunk | null>(null),
	ACTION_LABELS: Record<'stage' | 'unstage' | 'discard', string> = {
		stage: 'Stage hunk',
		unstage: 'Unstage hunk',
		discard: 'Discard hunk',
	};

function clearHunkWidgets(): void {
	const modifiedEditor = diffEditor?.getModifiedEditor();

	for (const widget of hunkWidgets) {
		modifiedEditor?.removeContentWidget(widget);
	}

	modifiedEditor?.changeViewZones(accessor => {
		hunkZoneIds.forEach(id => accessor.removeZone(id));
	});

	hunkWidgets.length = 0;
	hunkZoneIds.length = 0;
}

/** A pure deletion has no line of its own in the modified file; newStart then points just
 * before the removed block, and 0 when it was removed from the top. */
function hunkAnchorLine(hunk: IHunk): number {
	return Math.max(1, hunk.newStart);
}

/**
 * Hunk actions rewrite the file on disk, so an unsaved edit in the editor would be silently
 * lost - or make the patch no longer apply. Refuse while the buffer differs from what we
 * loaded.
 */
function hasUnsavedEdits(): boolean {
	const value = diffEditor?.getModifiedEditor().getValue();

	return value !== undefined && value !== modified.value;
}

/**
 * Set while a hunk or line action runs. Every action builds its patch from the diff on
 * screen and writes it to the same patch file, so a second click before the diff reloads
 * would apply a stale patch (a double click staged the same line twice).
 */
let applying = false;

/**
 * Runs a hunk or line action: refuses over unsaved edits and while another action is still
 * running, refreshes the file list afterwards and closes the viewer once the file has no
 * changes left in its area. `apply` resolves to false in that last case.
 */
async function runApply(apply: () => Promise<boolean>, failure: string): Promise<void> {
	if (applying) {
		return;
	}

	if (hasUnsavedEdits()) {
		notify.warning('Save or revert your edits first');
		return;
	}

	applying = true;

	try {
		const hasChangesLeft = await apply();

		await loadStatus();

		if (!hasChangesLeft) {
			emit('close');
		}
	}
	catch (err: unknown) {
		notify.error(err instanceof Error ? err.message : failure);

		// The diff on screen may be out of date - the reason the apply failed, or a partial
		// apply. Reload it too, so the glyphs and hunk buttons match the index again.
		const file = activeFile.value;

		await Promise.allSettled([loadStatus(), file ? loadDiff(file) : Promise.resolve()]);
	}
	finally {
		applying = false;
	}
}

function runHunkAction(hunk: IHunk, mode: 'stage' | 'unstage' | 'discard'): Promise<void> {
	return runApply(() => applyHunk(hunk, mode), 'Could not apply the hunk');
}

function runLineAction(hunk: IHunk, index: number): Promise<void> {
	const failure = lineDirection.value === 'reverse' ? 'Could not unstage the line' : 'Could not stage the line';

	return runApply(() => applyLine(hunk, index), failure);
}

function requestHunkAction(hunk: IHunk, mode: 'stage' | 'unstage' | 'discard'): void {
	if (mode === 'discard') {
		pendingDiscardHunk.value = hunk;
		showDiscardHunkConfirm.value = true;
		return;
	}

	void runHunkAction(hunk, mode);
}

function confirmDiscardHunk(): void {
	const hunk = pendingDiscardHunk.value;

	pendingDiscardHunk.value = null;

	if (hunk) {
		void runHunkAction(hunk, 'discard');
	}
}

function buildHunkWidget(hunk: IHunk, index: number): editor.IContentWidget {
	// Monaco sets the widget node's display inline, so the row layout lives on an inner element.
	const
		node = document.createElement('div'),
		row = document.createElement('div');

	node.className = 'file-diff__hunk-widget';
	row.className = 'file-diff__hunk-actions';
	node.appendChild(row);

	for (const mode of hunkActions.value) {
		const button = document.createElement('button');

		button.className = `file-diff__hunk-btn file-diff__hunk-btn--${mode}`;
		button.textContent = ACTION_LABELS[mode];
		button.setAttribute('test-id', `hunk-${mode}-btn-${index}`);
		button.addEventListener('click', () => requestHunkAction(hunk, mode));
		row.appendChild(button);
	}

	const lineNumber = hunkAnchorLine(hunk);

	return {
		getId: () => `gityak.hunk.${index}`,
		getDomNode: () => node,
		// ABOVE only: it lands in the hunk's view zone. Monaco would flip a widget with BELOW
		// as a fallback onto the code line once the zone scrolls out of view.
		getPosition: () => ({
			position: {lineNumber, column: 1},
			preference: [monaco!.editor.ContentWidgetPositionPreference.ABOVE],
		}),
	};
}

function renderHunkWidgets(): void {
	clearHunkWidgets();

	const modifiedEditor = diffEditor?.getModifiedEditor();

	if (!modifiedEditor || !monaco || !patch.value || !hunkActions.value.length) {
		return;
	}

	const hunks = patch.value.hunks;

	modifiedEditor.changeViewZones(accessor => {
		for (const hunk of hunks) {
			hunkZoneIds.push(accessor.addZone({
				afterLineNumber: hunkAnchorLine(hunk) - 1,
				heightInLines: 1,
				// After Monaco's own zones on the same line (deleted lines in the inline view,
				// ordinal 10000), so it is the row right above the line the widget anchors to.
				ordinal: 20000,
				domNode: document.createElement('div'),
			}));
		}
	});

	hunks.forEach((hunk, index) => {
		const widget = buildHunkWidget(hunk, index);

		hunkWidgets.push(widget);
		modifiedEditor.addContentWidget(widget);
	});
}

// ── Per-line actions ─────────────────────────────────────────────────────────
// A glyph in the gutter of every changed line that can be staged (or unstaged) on its own:
// removed lines in the original editor, added ones in the modified editor. Side by side only -
// the inline view has no gutter of its own for the removed lines.

let lineGlyphs: {original: editor.IEditorDecorationsCollection; modified: editor.IEditorDecorationsCollection} | null = null;

/** Editor line number -> the hunk line it stands for, per side; filled by renderLineGlyphs. */
const lineTargetMap: Record<'original' | 'modified', Map<number, {hunk: IHunk; index: number}>> = {
	original: new Map(),
	modified: new Map(),
};

function clearLineGlyphs(): void {
	lineGlyphs?.original.clear();
	lineGlyphs?.modified.clear();
	lineGlyphs = null;
	lineTargetMap.original.clear();
	lineTargetMap.modified.clear();
}

function renderLineGlyphs(): void {
	clearLineGlyphs();

	const direction = lineDirection.value;

	if (!diffEditor || !monaco || !patch.value || direction === null || diffView.value !== 'fileDiff') {
		return;
	}

	const
		mode = direction === 'reverse' ? 'unstage' : 'stage',
		decorations: Record<'original' | 'modified', Array<editor.IModelDeltaDecoration>> = {original: [], modified: []};

	for (const hunk of patch.value.hunks) {
		for (const {index, side, line} of lineTargets(patch.value, hunk, direction)) {
			lineTargetMap[side].set(line, {hunk, index});
			decorations[side].push({
				range: new monaco.Range(line, 1, line, 1),
				options: {
					glyphMarginClassName: `file-diff__line-glyph file-diff__line-glyph--${mode} file-diff__line-glyph--line-${line}`,
					glyphMarginHoverMessage: {value: mode === 'stage' ? 'Stage this line' : 'Unstage this line'},
				},
			});
		}
	}

	lineGlyphs = {
		original: diffEditor.getOriginalEditor().createDecorationsCollection(decorations.original),
		modified: diffEditor.getModifiedEditor().createDecorationsCollection(decorations.modified),
	};
}

// Post flush: the editor component writes the new text into its models in its own watchers,
// which run after this component's. Replacing a model's text drops its decorations, so glyphs
// rendered any earlier would vanish from the original side and drift on the modified one.
watch([patch, hunkActions, diffView], () => {
	renderHunkWidgets();
	renderLineGlyphs();
}, {flush: 'post'});

function handleEditorMount(editorInstance: editor.IStandaloneDiffEditor, monacoInstance: typeof Monaco): void {
	diffEditor = editorInstance;
	monaco = monacoInstance;

	const modifiedEditor = editorInstance.getModifiedEditor();

	modifiedEditor.onDidChangeModelContent(() => {
		if (imageKind.value === 'svg') {
			editedSvg.value = modifiedEditor.getValue();
		}
	});
	// The editor mounts asynchronously - later than the first click, in practice. Whatever
	// was requested while it was still loading is applied here, or it would never appear.
	renderHunkWidgets();
	renderLineGlyphs();

	const sides: Array<['original' | 'modified', editor.ICodeEditor]> = [
		['original', editorInstance.getOriginalEditor()],
		['modified', modifiedEditor],
	];

	for (const [side, ed] of sides) {
		ed.onMouseDown(event => {
			if (event.target.type !== monacoInstance.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
			// A plain left click only: no context-menu or middle clicks, and the second press of
			// a double click must not act again.
			if (!event.event.leftButton || event.event.detail > 1) return;

			const target = lineTargetMap[side].get(event.target.position?.lineNumber ?? 0);

			if (target) void runLineAction(target.hunk, target.index);
		});
	}

	const scrollDisposable = editorInstance.onDidUpdateDiff(() => {
		scrollDisposable.dispose();
		const changes = editorInstance.getLineChanges();
		if (changes && changes.length > 0) {
			editorInstance.getModifiedEditor().revealLineInCenter(changes[0]!.modifiedStartLineNumber);
		}
	});

	monacoInstance.languages.typescript.typescriptDefaults.setDiagnosticsOptions({
		noSemanticValidation: true,
		noSyntaxValidation: true,
		noSuggestionDiagnostics: true,
	});
	monacoInstance.languages.typescript.javascriptDefaults.setDiagnosticsOptions({
		noSemanticValidation: true,
		noSyntaxValidation: true,
		noSuggestionDiagnostics: true,
	});
	monacoInstance.languages.json.jsonDefaults.setDiagnosticsOptions({
		validate: false,
		allowComments: true,
	});

	const cssLang = monacoInstance.languages as unknown as {
		css: {
			cssDefaults: {setOptions(o: {validate: boolean}): void};
			lessDefaults: {setOptions(o: {validate: boolean}): void};
			scssDefaults: {setOptions(o: {validate: boolean}): void};
		}
	};
	if (cssLang.css) {
		cssLang.css.cssDefaults.setOptions({validate: false});
		cssLang.css.lessDefaults.setOptions({validate: false});
		cssLang.css.scssDefaults.setOptions({validate: false});
	}
}

// ── File history & blame ─────────────────────────────────────────────────────

const
	historyOn = ref(false),
	blameOn = ref(false),
	historyRevision = ref<string | null>(null);

let blameEditor: editor.IStandaloneCodeEditor | null = null;
let blameDecorationIds: Array<string> = [];

async function toggleHistory(): Promise<void> {
	historyOn.value = !historyOn.value;

	if (!historyOn.value || !activePath.value) {
		return;
	}

	await loadHistory(activePath.value);
}

/** Opens the diff this commit made to the file, against its first parent. */
async function showRevision(entry: IFileHistoryEntry): Promise<void> {
	historyRevision.value = entry.hash;

	await loadDiff(
		{
			path: entry.path,
			oldPath: entry.oldPath,
			status: (entry.status || 'M') as EFileStatus,
			area: EFileArea.Committed,
		},
		[entry.hash, `${entry.hash}^`],
	);
}

// The blame editor shows the file as blame reported it, so the annotations line up even if
// the diff view was showing a different revision.
const blameContent = computed(() => blame.value.map(entry => entry.content).join('\n'));

function clearBlameDecorations(): void {
	const model = blameEditor?.getModel();

	if (model && blameDecorationIds.length) {
		model.deltaDecorations(blameDecorationIds, []);
	}

	blameDecorationIds = [];
}

// Each line is prefixed with the commit and author that last touched it, injected into the
// view rather than into the document, so the file's own text is untouched.
function renderBlame(): void {
	const model = blameEditor?.getModel();

	if (!model || !monaco || !blame.value.length) {
		return;
	}

	blameDecorationIds = model.deltaDecorations(blameDecorationIds, blame.value.map(entry => ({
		range: new monaco!.Range(entry.line, 1, entry.line, 1),
		options: {
			// The range is a single position, and Monaco drops injected text on an empty
			// range unless it is told to show it anyway.
			showIfCollapsed: true,
			before: {
				content: entry.isUncommitted
					? 'uncommitted        '
					: `${entry.hash.slice(0, 7)} ${entry.author.padEnd(12).slice(0, 12)}`,
				inlineClassName: 'file-diff__blame-gutter',
			},
			hoverMessage: entry.isUncommitted
				? {value: 'Not committed yet'}
				: {value: `**${entry.summary}**\n\n${entry.author}`},
		},
	})));
}

function handleBlameEditorMount(editorInstance: editor.IStandaloneCodeEditor, monacoInstance: typeof Monaco): void {
	blameEditor = editorInstance;
	monaco ??= monacoInstance;
	renderBlame();
}

async function toggleBlame(): Promise<void> {
	blameOn.value = !blameOn.value;

	if (!blameOn.value) {
		clearBlameDecorations();
		blameEditor = null;

		return;
	}

	if (activePath.value) {
		// A commit's file is blamed as that commit left it; a working-tree file as it is now.
		const revision = historyRevision.value
			?? (activeFile.value?.area === EFileArea.Committed ? activeRevisions.value[0] : undefined);

		await loadBlame(activePath.value, revision);
	}
}

watch(blame, renderBlame);

// A different file means a different history: dropping the old one keeps the panel from
// showing another file's commits while the new ones load.
watch(activePath, path => {
	historyRevision.value = null;
	clearBlameDecorations();
	blameOn.value = false;
	clearHistory();

	if (historyOn.value && path) {
		void loadHistory(path);
	}
});

onBeforeUnmount(() => {
	clearHunkWidgets();
	clearLineGlyphs();
	clearBlameDecorations();
	blameEditor = null;
	clearHistory();
	diffEditor?.dispose();
	diffEditor = null;
	monaco = null;
});

const blameEditorOptions = computed(() => ({
	lineNumbers: lineNumbersOn.value ? 'on' as const : 'off' as const,
	readOnly: true,
	scrollBeyondLastLine: false,
	minimap: {enabled: false},
	fontSize: 12,
	lineHeight: 20,
	fontFamily: '"JetBrains Mono", "Fira Code", monospace',
	renderLineHighlight: 'none' as const,
	'bracketPairColorization.enabled': false,
}));

const editorOptions = computed(() => ({
	renderSideBySide: diffView.value === 'fileDiff',
	// Monaco falls back to one column on a narrow pane unless told otherwise; the tab decides.
	useInlineViewWhenSpaceIsLimited: false,
	lineNumbers: lineNumbersOn.value ? 'on' as const : 'off' as const,
	readOnly: false,
	scrollBeyondLastLine: false,
	minimap: {enabled: false},
	fontSize: 12,
	lineHeight: 20,
	fontFamily: '"JetBrains Mono", "Fira Code", monospace',
	renderLineHighlight: 'none' as const,
	'bracketPairColorization.enabled': false,
	glyphMargin: true,
	renderMarginRevertIcon: false,
}));

// The editor component reads its options when it mounts; later changes are applied here.
watch(editorOptions, options => diffEditor?.updateOptions(options));
watch(blameEditorOptions, options => blameEditor?.updateOptions(options));

</script>

<style scoped lang="scss">
.file-diff {
	display: flex;
	flex-direction: column;
	height: 100%;
	overflow: hidden;
	background-color: $bg-app;

	&__topbar {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 0 10px;
		height: 36px;
		border-bottom: 1px solid $border;
		background-color: $bg-panel;
		flex-shrink: 0;
		overflow: hidden;
	}

	&__breadcrumb {
		display: flex;
		align-items: center;
		overflow: hidden;
		font-size: 11.5px;
		flex-shrink: 1;
		min-width: 0;
	}

	&__breadcrumb-part {
		display: flex;
		align-items: center;
		white-space: nowrap;
	}

	&__breadcrumb-segment {
		color: $text-dim;

		&--file {
			color: $text-primary;
			font-weight: 500;
		}
	}

	&__breadcrumb-sep {
		color: $text-ghost;
		margin: 0 2px;
	}

	&__tabs {
		display: flex;
		gap: 2px;
		flex-shrink: 0;
	}

	&__tab {
		padding: 3px 10px;
		border: none;
		border-radius: 4px;
		font-size: 11.5px;
		background: transparent;
		color: $text-dim;
		cursor: pointer;
		white-space: nowrap;
		transition: all 0.1s;

		&:hover {
			color: $text-default;
			background: rgba($text-white, 0.05);
		}

		&--active {
			background: rgba($color-accent, 0.15);
			color: $color-accent;
			font-weight: 500;
		}
	}

	&__actions {
		margin-left: auto;
		display: flex;
		align-items: center;
		gap: 4px;
		flex-shrink: 0;
	}

	&__action-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 26px;
		height: 26px;
		padding: 0 6px;
		border: none;
		background: transparent;
		color: $text-dim;
		border-radius: 4px;
		cursor: pointer;
		font-size: 11.5px;
		transition: all 0.1s;

		&:hover {
			background-color: rgba($text-white, 0.06);
			color: $text-secondary;
		}

		&--primary {
			background: $color-accent;
			color: $bg-app;
			font-weight: 700;
			font-size: 12px;
			padding: 0 12px;

			&:hover {
				background: $color-accent-hover;
				color: $bg-app;
			}
		}
	}

	&__body {
		flex: 1;
		display: flex;
		min-height: 0;
	}

	&__editor {
		flex: 1;
		overflow: hidden;
		min-width: 0;
	}

	&__editor--stack {
		display: flex;
		flex-direction: column;
	}

	&__code {
		flex: 1;
		min-height: 0;
	}

	&__preview {
		height: 40%;
		min-height: 120px;
		flex-shrink: 0;
		border-top: 1px solid $border;

		&--full {
			flex: 1;
			height: auto;
			border-top: none;
		}
	}

	&__blame-loading {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0 24px;
		text-align: center;
		font-size: 12px;
		color: $text-muted;

		&--error {
			color: $color-danger;
		}
	}

	&__history {
		width: 240px;
		flex-shrink: 0;
		overflow-y: auto;
		border-right: 1px solid $border;
		background-color: $bg-panel;
	}

	&__history-head {
		padding: 6px 10px;
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.5px;
		text-transform: uppercase;
		color: $text-muted;
		border-bottom: 1px solid $border;
	}

	&__history-empty {
		padding: 10px;
		font-size: 11px;
		color: $text-dim;
		word-break: break-word;

		&--error {
			color: $color-danger;
		}
	}

	&__history-item {
		display: flex;
		flex-direction: column;
		gap: 2px;
		width: 100%;
		padding: 6px 10px;
		border: none;
		border-bottom: 1px solid $border;
		background: transparent;
		text-align: left;
		cursor: pointer;

		&:hover {
			background-color: $bg-hover;
		}

		&--active {
			background-color: $bg-section;
			box-shadow: inset 2px 0 0 $color-accent;
		}
	}

	&__history-subject {
		font-size: 11px;
		color: $text-primary;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	&__history-meta {
		font-size: 10px;
		color: $text-dim;
	}

	&__action-btn--on {
		color: $color-accent;
	}

	// Injected by Monaco, so it is outside this component's scope.
	:deep(.file-diff__blame-gutter) {
		color: $text-dim;
		font-size: 11px;
	}

	&__monaco {
		width: 100%;
		height: 100%;
		min-height: 200px;
	}

	// Hunk widgets are created imperatively for Monaco, so they never carry the scope
	// attribute - reach them through the editor subtree instead.
	&__editor :deep(.file-diff__hunk-widget) {
		z-index: 10;
	}

	// The shadow Monaco draws along the top once scrolled would swallow clicks on a hunk's
	// buttons sitting in the first row; it is decoration only.
	&__editor :deep(.scroll-decoration) {
		pointer-events: none;
	}

	// Sized to its content, or the absolutely placed widget shrinks and the labels wrap.
	&__editor :deep(.file-diff__hunk-actions) {
		display: flex;
		gap: 4px;
		width: max-content;
		height: 20px;
		align-items: center;
	}

	&__editor :deep(.file-diff__hunk-btn) {
		white-space: nowrap;
		padding: 0 10px;
		border: 1px solid $border;
		border-radius: 3px;
		background-color: $bg-panel;
		color: $text-secondary;
		font-size: 11px;
		font-weight: 600;
		line-height: 16px;
		cursor: pointer;
		transition: background-color 0.1s, border-color 0.1s, color 0.1s;
	}

	// Stage = add the change to the index: green, so the action reads as additive at a glance.
	&__editor :deep(.file-diff__hunk-btn--stage) {
		color: $color-success;
		border-color: var(--btn-success-border);
		background-color: var(--btn-success-bg);
	}

	&__editor :deep(.file-diff__hunk-btn--stage:hover) {
		color: #fff;
		border-color: var(--btn-success-border);
		background-color: var(--btn-success-hover);
	}

	// Discard = destructively drop the change: red, matching the danger of the confirm dialog.
	&__editor :deep(.file-diff__hunk-btn--discard) {
		color: $color-danger;
		border-color: var(--btn-danger-border);
		background-color: var(--btn-danger-bg);
	}

	&__editor :deep(.file-diff__hunk-btn--discard:hover) {
		color: #fff;
		border-color: var(--btn-danger-border);
		background-color: var(--btn-danger-hover);
	}

	// Unstage = remove from the index (non-destructive): neutral blue, distinct from stage/discard.
	&__editor :deep(.file-diff__hunk-btn--unstage) {
		color: $text-primary;
		border-color: var(--btn-primary-border);
		background-color: var(--btn-primary-bg);
	}

	&__editor :deep(.file-diff__hunk-btn--unstage:hover) {
		color: #fff;
		border-color: var(--btn-primary-border);
		background-color: var(--btn-primary-hover);
	}

	// Per-line glyphs, decorations Monaco renders in the gutter: + stages a line, − unstages it.
	&__editor :deep(.file-diff__line-glyph) {
		cursor: pointer;
		opacity: 0.55;

		&::before {
			display: block;
			text-align: center;
			font-weight: 700;
			line-height: 20px;
		}

		&:hover {
			opacity: 1;
		}
	}

	&__editor :deep(.file-diff__line-glyph--stage) {
		color: $color-success;

		&::before {
			content: '+';
		}
	}

	&__editor :deep(.file-diff__line-glyph--unstage) {
		color: $text-primary;

		&::before {
			content: '−';
		}
	}
}
</style>
