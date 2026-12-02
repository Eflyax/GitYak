<template>
	<div
		test-id="repo-scan-form"
		class="repo-scan-form"
	>
		<div class="repo-scan-form__header">
			<Icon
				name="mdi-folder-search-outline"
				class="repo-scan-form__icon"
			/>
			<h2 class="repo-scan-form__title">
				Scan a folder for repositories
			</h2>
		</div>

		<div class="repo-scan-form__body">
			<n-form
				v-if="!results"
				label-placement="left"
				label-width="130"
				:disabled="scanning"
				@submit.prevent="scan"
			>
				<ConnectionFields
					:model-value="connection"
					:hide-details="serverChoice !== NEW_SERVER"
					@update:model-value="onConnectionUpdate"
				>
					<template #server>
						<n-form-item
							v-if="servers.length"
							label="Server"
						>
							<n-select
								:value="serverChoice"
								test-id="server-select"
								:options="serverOptions"
								@update:value="chooseServer"
							/>
						</n-form-item>
					</template>
				</ConnectionFields>

				<n-form-item
					label="Folder"
					feedback="Searched with all its subfolders, except hidden ones, node_modules and vendor."
				>
					<n-input-group>
						<n-input
							:value="folder"
							test-id="scan-folder-input"
							placeholder="/path/to/projects"
							style="flex: 1;"
							@update:value="setFolder"
						/>
						<n-button
							test-id="browse-folder-btn"
							type="info"
							ghost
							:disabled="!connectionReady"
							@click="showBrowser = true"
						>
							Browse…
						</n-button>
					</n-input-group>
				</n-form-item>

				<n-form-item
					label="Depth"
					feedback="How many levels of subfolders are searched."
				>
					<n-input-number
						v-model:value="depth"
						test-id="scan-depth-input"
						:min="1"
						:max="MAX_SCAN_DEPTH"
						style="width: 120px;"
					/>
				</n-form-item>
			</n-form>

			<template v-else>
				<div class="repo-scan-form__summary">
					<span test-id="scan-summary">
						{{ summary }}
					</span>
					<n-checkbox
						v-if="addable.length > 1"
						test-id="scan-select-all"
						:checked="allSelected"
						:indeterminate="selected.size > 0 && !allSelected"
						@update:checked="selectAll"
					>
						Select all
					</n-checkbox>
				</div>

				<ul
					v-if="results.length"
					test-id="scan-results"
					class="repo-scan-form__results"
				>
					<li
						v-for="repo in results"
						:key="repo.path"
						test-id="scan-result"
						class="repo-scan-form__result"
						:class="{'repo-scan-form__result--known': repo.known}"
					>
						<n-checkbox
							:checked="repo.known || selected.has(repo.path)"
							:disabled="repo.known"
							@update:checked="toggle(repo.path, $event)"
						>
							<span class="repo-scan-form__name">{{ repo.name }}</span>
							<span class="repo-scan-form__path">{{ repo.relative }}</span>
						</n-checkbox>
						<span
							v-if="repo.known"
							class="repo-scan-form__known"
						>Already added</span>
					</li>
				</ul>
			</template>

			<div
				v-if="scanning"
				test-id="scan-progress"
				class="repo-scan-form__output"
			>
				{{ progressLine }}
			</div>

			<n-alert
				v-if="error"
				test-id="repo-action-error"
				type="error"
				class="repo-scan-form__error"
			>
				{{ error }}
			</n-alert>
		</div>

		<div class="repo-scan-form__actions">
			<span class="repo-scan-form__spacer" />
			<n-button
				test-id="repo-action-cancel"
				@click="cancel"
			>
				{{ scanning ? 'Stop' : results ? 'Back' : 'Cancel' }}
			</n-button>
			<n-button
				v-if="!results"
				test-id="repo-action-submit"
				type="primary"
				:disabled="!canScan"
				:loading="scanning"
				@click="scan"
			>
				Scan
			</n-button>
			<n-button
				v-else
				test-id="scan-add-btn"
				type="primary"
				:disabled="!selected.size"
				@click="addSelected"
			>
				Add {{ selected.size }} {{ selected.size === 1 ? 'project' : 'projects' }}
			</n-button>
		</div>
	</div>

	<n-modal
		v-model:show="showBrowser"
		title="Select the folder to scan"
		preset="card"
		style="width: 720px;"
	>
		<FileBrowser
			:connection="connection"
			:initial-path="folder || undefined"
			@select="onFolderSelected"
		/>
	</n-modal>
</template>

<script setup lang="ts">
import {computed, onBeforeUnmount, ref, watch} from 'vue';
import {NAlert, NButton, NCheckbox, NForm, NFormItem, NInput, NInputGroup, NInputNumber, NModal, NSelect} from 'naive-ui';
import {useBrowseHistory} from '@/composables/useBrowseHistory';
import {useNotify} from '@/composables/useNotify';
import {useProject} from '@/composables/useProject';
import {ENetworkCommand} from '@/domain';
import type {IProject} from '@/domain';
import {connectionKey, findProject} from '@/domain/services/projectManager';
import {DEFAULT_SCAN_DEPTH, MAX_SCAN_DEPTH, findRepositories} from '@/domain/services/repoScan';
import type {IScanEntry} from '@/domain/services/repoScan';
import type {ITransportClient} from '@/infrastructure/ITransportClient';
import {createTransport, releaseTransport} from '@/infrastructure/transport';
import Icon from '@/ui/components/Icon.vue';
import ConnectionFields from './ConnectionFields.vue';
import FileBrowser from './FileBrowser.vue';
import {nextPresetColor} from './projectColors';
import {NEW_SERVER, useConnectionChoice} from './useConnectionChoice';

const MAX_ALIAS_LENGTH = 40;

interface IFoundRepo {
	path: string;
	name: string;
	/** The path below the scanned folder, shown so same-named repositories can be told apart. */
	relative: string;
	/** Already a project on this connection: shown, but not added again. */
	known: boolean;
}

const emit = defineEmits<{
	done: [project: IProject];
	cancel: [];
}>();

const {projects, addProject} = useProject();
const browseHistory = useBrowseHistory();
const notify = useNotify();

const {connection, servers, serverChoice, serverOptions, chooseServer, onConnectionUpdate, connectionReady, storedConnection} = useConnectionChoice();

// --- What ----------------------------------------------------------------------------------

const folder = ref('');
const depth = ref<number | null>(DEFAULT_SCAN_DEPTH);
const showBrowser = ref(false);
let folderTouched = false;

// Starts at the folder last browsed on the connection, until the user picks one.
watch(() => connectionKey(storedConnection.value), key => {
	if (folderTouched) return;

	const start = browseHistory.start(key);

	folder.value = start === '/' ? '' : start;
}, {immediate: true});

function setFolder(path: string): void {
	folder.value = path;
	folderTouched = true;
}

function onFolderSelected(path: string): void {
	setFolder(path);
	showBrowser.value = false;
}

function folderName(path: string): string {
	const trimmed = path.replace(/\/+$/, '');

	return trimmed.slice(trimmed.lastIndexOf('/') + 1) || trimmed;
}

function relativePath(root: string, path: string): string {
	const base = root.replace(/\/+$/, '');

	return path === base ? '.' : path.slice(base.length + 1);
}

// --- Scan ----------------------------------------------------------------------------------

const scanning = ref(false);
const error = ref('');
const scannedCount = ref(0);
const currentPath = ref('');
const stopped = ref(false);
const scannedRoot = ref('');
const results = ref<Array<IFoundRepo> | null>(null);
const selected = ref(new Set<string>());
let cancelled = false;
let unmounted = false;

const canScan = computed(() => connectionReady.value && !!folder.value.trim() && !!depth.value && !scanning.value);

const progressLine = computed(() => scannedCount.value
	? `Scanned ${scannedCount.value} ${scannedCount.value === 1 ? 'folder' : 'folders'} · ${currentPath.value}`
	: 'Connecting…');

async function scan(): Promise<void> {
	if (!canScan.value) return;

	const c = storedConnection.value;
	const root = folder.value.trim();
	let transport: ITransportClient | null = null;

	scanning.value = true;
	cancelled = false;
	stopped.value = false;
	error.value = '';
	scannedCount.value = 0;
	currentPath.value = '';

	try {
		transport = await createTransport(c);

		if (unmounted || cancelled) return;

		const client = transport;
		const found = await findRepositories(
			async path => (await client.call(ENetworkCommand.BrowseFiles, {path}) as {entries: Array<IScanEntry>}).entries,
			root,
			{
				maxDepth: depth.value ?? DEFAULT_SCAN_DEPTH,
				isCancelled: () => cancelled || unmounted,
				onProgress: (count, path) => {
					scannedCount.value = count;
					currentPath.value = path;
				},
			},
		);

		if (unmounted) return;

		stopped.value = cancelled;
		scannedRoot.value = root;
		browseHistory.remember(connectionKey(c), root);
		results.value = found.map(path => ({
			path,
			name: folderName(path),
			relative: relativePath(root, path),
			known: !!findProject(projects.value, c, path),
		}));
		// Everything new is preselected; the user unticks what they do not want.
		selected.value = new Set(results.value.filter(repo => !repo.known).map(repo => repo.path));
	}
	catch (err: unknown) {
		error.value = err instanceof Error ? err.message : String(err);
	}
	finally {
		if (transport) releaseTransport(transport);

		scanning.value = false;
	}
}

// --- Results -------------------------------------------------------------------------------

const addable = computed(() => results.value?.filter(repo => !repo.known) ?? []);
const allSelected = computed(() => addable.value.length > 0 && selected.value.size === addable.value.length);

const summary = computed(() => {
	const all = results.value ?? [];
	const known = all.length - addable.value.length;
	const prefix = stopped.value ? 'Scan stopped. ' : '';

	if (!all.length) return `${prefix}No git repositories found in ${scannedRoot.value}.`;

	const count = `${all.length} ${all.length === 1 ? 'repository' : 'repositories'}`;

	return `${prefix}Found ${count} in ${scannedRoot.value}${known ? `, ${known} already added` : ''}.`;
});

function toggle(path: string, checked: boolean): void {
	const next = new Set(selected.value);

	if (checked) next.add(path);
	else next.delete(path);

	selected.value = next;
}

function selectAll(checked: boolean): void {
	selected.value = checked ? new Set(addable.value.map(repo => repo.path)) : new Set();
}

function addSelected(): void {
	const c = storedConnection.value;
	const added: Array<IProject> = [];

	for (const repo of addable.value) {
		// Added since the scan (in another window, say): not twice.
		if (!selected.value.has(repo.path) || findProject(projects.value, c, repo.path)) continue;

		added.push(addProject({
			alias: repo.name.slice(0, MAX_ALIAS_LENGTH),
			path: repo.path,
			...c,
			color: nextPresetColor(projects.value.length),
		}, {opened: false}));
	}

	if (!added.length) return;

	notify.success(`Added ${added.length} ${added.length === 1 ? 'project' : 'projects'}`);
	emit('done', added[0]!);
}

function cancel(): void {
	if (scanning.value) {
		cancelled = true;
		return;
	}

	if (results.value) {
		results.value = null;
		return;
	}

	emit('cancel');
}

onBeforeUnmount(() => {
	unmounted = true;
});
</script>

<style scoped lang="scss">
.repo-scan-form {
	display: flex;
	flex-direction: column;
	height: 100%;
	min-height: 0;
	max-width: 600px;

	&__header {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 18px 24px 12px;
	}

	&__icon {
		width: 18px;
		height: 18px;
		flex-shrink: 0;
		fill: $text-dim;
	}

	&__title {
		margin: 0;
		font-size: 16px;
		font-weight: 600;
		color: $text-primary;
	}

	&__body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 8px 24px;
	}

	&__summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		margin-bottom: 10px;
		font-size: 13px;
		color: $text-muted;
	}

	&__results {
		margin: 0;
		padding: 0;
		list-style: none;
		border: 1px solid $border;
		border-radius: 6px;
	}

	&__result {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 10px;

		& + & {
			border-top: 1px solid $border;
		}

		&--known {
			opacity: 0.6;
		}
	}

	&__name {
		color: $text-primary;
		font-weight: 600;
	}

	&__path {
		margin-left: 8px;
		color: $text-dim;
		font-size: 12px;
		word-break: break-all;
	}

	&__known {
		margin-left: auto;
		flex-shrink: 0;
		font-size: 11px;
		color: $text-dim;
	}

	&__output {
		margin: 12px 0;
		padding: 8px 10px;
		border-radius: 6px;
		background: $bg-app;
		color: $text-muted;
		font-family: monospace;
		font-size: 11px;
		word-break: break-all;
	}

	&__error {
		margin-top: 12px;
		white-space: pre-wrap;
	}

	&__actions {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 12px 24px;
		border-top: 1px solid $border;
	}

	&__spacer {
		flex: 1;
	}
}
</style>
