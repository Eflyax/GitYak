<template>
	<NModal
		v-model:show="showModel"
		preset="card"
		title="Repository not found"
		style="width: 560px;"
		:mask-closable="false"
	>
		<div
			v-if="project"
			test-id="missing-project-dialog"
			class="missing-project__body"
		>
			<p class="missing-project__message">
				<strong>{{ project.alias }}</strong> is no longer at this path{{ isLocal(project) ? '' : ` on ${host}` }}:
			</p>
			<pre
				test-id="missing-project-path"
				class="missing-project__path"
			>{{ project.path }}</pre>
			<p class="missing-project__message">
				Remove it from GitYak, point it to the folder it moved to, or keep it as it is.
			</p>
			<p
				v-if="locateError"
				test-id="missing-project-error"
				class="missing-project__error"
			>
				{{ locateError }}
			</p>
		</div>

		<template #footer>
			<DialogActions
				:actions="actions"
				:active="showModel && !showBrowser"
			/>
		</template>
	</NModal>

	<NModal
		v-model:show="showBrowser"
		title="Select repository folder"
		preset="card"
		style="width: 720px;"
	>
		<FileBrowser
			v-if="project"
			:connection="project"
			:initial-path="project.path"
			@select="onFolderSelected"
		/>
	</NModal>
</template>

<script setup lang="ts">
import {computed, ref, watch} from 'vue';
import {NModal} from 'naive-ui';
import DialogActions from '@/ui/components/DialogActions.vue';
import FileBrowser from '@/ui/components/ProjectManager/FileBrowser.vue';
import type {IDialogAction} from '@/composables/useDialogKeys';
import {useMissingProject} from '@/composables/useMissingProject';
import {useProject} from '@/composables/useProject';
import {useProjectManager} from '@/composables/useProjectManager';
import {useNotify} from '@/composables/useNotify';
import {resolveRepositoryRoot} from '@/application/useCases/repoActions';
import {createTransport, releaseTransport} from '@/infrastructure/transport';
import type {ITransportClient} from '@/infrastructure/ITransportClient';
import {EServerType} from '@/domain';
import {isLocal} from '@/domain/services/projectManager';

const {project, dismiss} = useMissingProject();
const {currentProject, closeProject, removeProject, updateProject} = useProject();
const {openFromRail} = useProjectManager();
const notify = useNotify();

const showBrowser = ref(false);
const locating = ref(false);
const locateError = ref('');

// A new prompt starts clean.
watch(project, () => {
	showBrowser.value = false;
	locateError.value = '';
});

const showModel = computed({
	get: () => project.value !== null,
	set: value => {
		if (!value) {
			dismiss();
		}
	},
});

const host = computed(() => {
	const p = project.value;

	if (!p) return '';

	const server = p.serverType === EServerType.SSH && p.sshUser ? `${p.sshUser}@${p.server}` : p.server;

	return p.serverType === EServerType.SSH && p.port === 22 ? server : `${server}:${p.port}`;
});

function keep(): void {
	dismiss();
}

function remove(): void {
	const p = project.value;

	if (!p) return;

	// The project may be the one still open, its folder deleted underneath it.
	if (currentProject.value?.id === p.id) {
		closeProject();
	}

	removeProject(p.id);
	dismiss();
	notify.success(`${p.alias} removed from GitYak`);
}

// The chosen folder is checked the way Open checks one: it has to be inside a git repository,
// and the project is pointed at that repository's root.
async function onFolderSelected(folder: string): Promise<void> {
	const p = project.value;

	if (!p) return;

	showBrowser.value = false;
	locating.value = true;
	locateError.value = '';

	let transport: ITransportClient | null = null;

	try {
		transport = await createTransport(p);
		const root = await resolveRepositoryRoot(transport, folder);
		const updated = updateProject(p.id, {path: root}) ?? {...p, path: root};

		dismiss();
		void openFromRail(updated);
	}
	catch (err: unknown) {
		locateError.value = err instanceof Error ? err.message : String(err);
	}
	finally {
		if (transport) releaseTransport(transport);
		locating.value = false;
	}
}

const actions = computed<Array<IDialogAction>>(() => [
	{key: 'k', label: 'Keep', testId: 'missing-project-keep-btn', disabled: locating.value, onSelect: keep},
	{key: 'r', label: 'Remove', testId: 'missing-project-remove-btn', type: 'error', disabled: locating.value, onSelect: remove},
	{
		key: 'l',
		label: 'Locate folder…',
		testId: 'missing-project-locate-btn',
		type: 'primary',
		loading: locating.value,
		onSelect: () => { showBrowser.value = true; },
	},
]);
</script>

<style scoped lang="scss">
.missing-project {
	&__body {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	&__message {
		margin: 0;
		font-size: 13px;
		color: $text-muted;

		strong {
			color: $text-primary;
		}
	}

	&__path {
		margin: 0;
		padding: 8px 10px;
		background: rgba(0, 0, 0, 0.35);
		border-radius: 4px;
		color: $text-primary;
		font-family: "JetBrains Mono", "Fira Code", monospace;
		font-size: 11px;
		line-height: 1.5;
		white-space: pre-wrap;
		word-break: break-all;
	}

	&__error {
		margin: 0;
		font-size: 13px;
		color: $color-danger;
	}
}
</style>
