<template>
	<!-- The theme editor bar sits under the whole app, across the full window width. -->
	<div class="app-shell">
		<div class="app-layout">
			<ProjectsSidebar />
			<div class="repository">
				<Toolbar :hide-actions="isVisible || managerVisible" />

				<ProjectManager v-if="managerVisible" />

				<ConnectionStatus v-else-if="isVisible" />

				<Splitpanes
					v-else
					class="layout-splitpanes"
				>
					<Pane
						:size="sidebarCollapsed ? 2 : 17"
						:min-size="sidebarCollapsed ? 2 : 12"
						:max-size="sidebarCollapsed ? 2 : 30"
						class="pane-sidebar"
					>
						<Sidebar />
					</Pane>

					<Pane
						:size="sidebarCollapsed ? 74 : 59"
						:min-size="30"
						class="pane-center"
					>
						<Splitpanes
							horizontal
							class="center-splitpanes"
							@resized="onTerminalResized"
						>
							<Pane
								:size="terminalShown ? 100 - heightPercent : 100"
								:min-size="10"
								class="pane-center-main"
							>
								<FileDiff
									v-if="activePath"
									@close="handleClose"
								/>
								<CommitHistory
									v-else
									@open-diff="openFileDiff($event)"
								/>
							</Pane>
							<Pane
								v-if="terminalShown"
								:size="heightPercent"
								:min-size="TERMINAL_MIN_HEIGHT"
								:max-size="TERMINAL_MAX_HEIGHT"
							>
								<TerminalPanel />
							</Pane>
						</Splitpanes>
						<TerminalBar v-if="terminalState === 'minimized'" />
					</Pane>

					<Pane
						:size="24"
						:min-size="18"
						:max-size="40"
						class="pane-right"
					>
						<StagingPanel
							v-if="isWorkingTreeSelected"
							@open-diff="openFileDiff($event)"
						/>
						<CommitDetails
							v-else
							@open-diff="openFileDiff($event)"
						/>
					</Pane>
				</Splitpanes>
			</div>
		</div>
		<ThemeEditorBar />
		<ProjectsSunburst />
	</div>

	<NModal
		v-model:show="showActivityLog"
		preset="card"
		title="Activity Log"
		test-id="activity-log-modal"
		class="activity-log-modal"
		style="width: 900px; max-width: calc(100vw - 48px);"
		closable
	>
		<ActivityLog />
	</NModal>

	<NModal
		v-model:show="showSettings"
		preset="card"
		title="Settings"
		test-id="settings-modal"
		style="width: 760px; height: 540px; max-width: calc(100vw - 48px); max-height: calc(100vh - 48px);"
		:content-style="{padding: 0, minHeight: 0}"
		closable
	>
		<Settings />
	</NModal>

	<CommandPalette />

	<RebaseModal />

	<SafeDirectoryDialog @added="reloadRepository" />

	<MissingProjectDialog />

	<GitMissingDialog />

	<HookOutputDialog
		v-model:show="showHookOutput"
		:success="hookOutputSuccess"
		:output="hookOutput"
	/>
</template>

<script setup lang="ts">
import {computed, onMounted, onUnmounted, watch} from 'vue';
import {onOpenUrl, getCurrent} from '@tauri-apps/plugin-deep-link';
import {EServerType} from '@/domain';
import {isValidSshHost, isValidSshUser, isValidSshKeyPath} from '@/infrastructure/ssh/sshParams';
import {filterProjects, openFrequency} from '@/domain/services/projectSearch';
import {useWindowFocus} from '@/composables/useWindowFocus';
import {useWorkingTree} from '@/composables/useWorkingTree';
import {useUndo} from '@/composables/useUndo';
import {useBranches} from '@/composables/useBranches';
import {useTags} from '@/composables/useTags';
import {useKeyboard} from '@/composables/useKeyboard';
import {useCommands} from '@/composables/useCommands';
import {useCommitForm} from '@/composables/useCommitForm';
import {NModal} from 'naive-ui';
import {Splitpanes, Pane} from 'splitpanes';
import Sidebar from './Sidebar/Sidebar.vue';
import CommitHistory from './CommitHistory/CommitHistory.vue';
import CommitDetails from './CommitDetails/CommitDetails.vue';
import FileDiff from './FileDiff/FileDiff.vue';
import StagingPanel from './FileDiff/StagingPanel.vue';
import ProjectsSidebar from './ProjectsSidebar.vue';
import Toolbar from './Toolbar.vue';
import ActivityLog from './ActivityLog/ActivityLog.vue';
import ConnectionStatus from './ConnectionStatus/ConnectionStatus.vue';
import ProjectManager from './ProjectManager/ProjectManager.vue';
import Settings from './Settings/Settings.vue';
import CommandPalette from './CommandPalette/CommandPalette.vue';
import RebaseModal from './RebaseModal.vue';
import SafeDirectoryDialog from './SafeDirectoryDialog.vue';
import MissingProjectDialog from './MissingProjectDialog.vue';
import GitMissingDialog from './GitMissingDialog.vue';
import HookOutputDialog from './HookOutputDialog.vue';
import ThemeEditorBar from './ThemeEditor/ThemeEditorBar.vue';
import ProjectsSunburst from './ProjectsSunburst/ProjectsSunburst.vue';
import TerminalPanel from './Terminal/TerminalPanel.vue';
import TerminalBar from './Terminal/TerminalBar.vue';
import {useTerminal, TERMINAL_COMMAND_ID, TERMINAL_MIN_HEIGHT, TERMINAL_MAX_HEIGHT} from '@/composables/useTerminal';
import {useProjectsSunburst} from '@/composables/useProjectsSunburst';
import {useCommitAction} from '@/composables/useCommitAction';
import {useProject} from '@/composables/useProject';
import {useRepoWatch} from '@/composables/useRepoWatch';
import {useCommits} from '@/composables/useCommits';
import {useLayout} from '@/composables/useLayout';
import {useProjectManager} from '@/composables/useProjectManager';
import {useGit} from '@/composables/useGit';
import {useConnectionStatus} from '@/composables/useConnectionStatus';
import {useUpdateNotifier} from '@/composables/useUpdateNotifier';
import {useUsageStatsStartup} from '@/composables/useUsageStats';
import {isMacHost} from '@/infrastructure/platform';
import {isTauri} from '@/infrastructure/tauri/isTauri';
import {useUpdateCheck} from '@/composables/useUpdateCheck';
import {useGitInstallation} from '@/composables/useGitInstallation';
import {isLocalGitInstalled} from '@/infrastructure/tauri/localGit';

const keyboard = useKeyboard();
const {registerCommand, unregisterCommand, openPalette} = useCommands();
const {show: showSunburst} = useProjectsSunburst();

const {openFileDiff, closeFileDiff, sidebarCollapsed, showActivityLog, showSettings, showProjectManager, toggleTooltips} = useLayout();
const {isVisible} = useConnectionStatus();
const {activePath} = useGit();
const {runCommit, showHookOutput, hookOutput, hookOutputSuccess} = useCommitAction();
const updateNotifier = useUpdateNotifier();
const usageStats = useUsageStatsStartup();
const {status: updateCheckStatus} = useUpdateCheck();
const {state: terminalState, available: terminalAvailable, heightPercent, toggle: toggleTerminal} = useTerminal();

const terminalShown = computed(() => terminalState.value === 'open' || terminalState.value === 'exited');

// Both panes get an explicit size that adds up to 100: splitpanes, given a new pane on top of a
// full one, shrinks both by half the overflow, and the terminal would come back smaller each time.
// It also reports resizes it makes itself when a pane comes or goes (no `event`); only a drag says
// how tall the user wants the terminal.
function onTerminalResized({event, panes}: {event?: Event; panes: Array<{size: number}>}): void {
	if (event && panes.length === 2) {
		const size = Math.round(panes[1].size * 10) / 10;

		// Clamped like the stored value is on load, so a saved height is never thrown away.
		heightPercent.value = Math.min(TERMINAL_MAX_HEIGHT, Math.max(TERMINAL_MIN_HEIGHT, size));
	}
}

function handleClose(): void {
	activePath.value = null;
	closeFileDiff();
}

const {currentProject, openLastOpenProject, openProject, projects, addProject} = useProject();
const {selectedHashes, loadCommits} = useCommits();
const {isSummaryEmpty} = useCommitForm();

const {managerVisible, confirmLeave} = useProjectManager();

// Switching to another project - from the manager, the rail or the palette - leaves the
// manager, and closes an open file diff: its path belongs to the previous repository. Saving
// the open project replaces its object too, so the id is what is watched.
watch(() => currentProject.value?.id, () => {
	showProjectManager.value = false;
	activePath.value = null;
	closeFileDiff();
});

const isWorkingTreeSelected = computed(() => selectedHashes.value[0] === 'WORKING_TREE' || !selectedHashes.value.length);

const windowFocus = useWindowFocus();
const {loadStatus, status, conflictDetected} = useWorkingTree();
const {loadBranches} = useBranches();
const {loadTags, loadRemoteTags} = useTags();

// After a repository becomes readable again - the git safe.directory prompt is the case -
// the commands that were refused are not replayed; the view is simply loaded afresh.
async function reloadRepository(): Promise<void> {
	await Promise.all([loadCommits(), loadBranches(), loadStatus()]);
}

async function loadRefs(): Promise<void> {
	await Promise.all([loadBranches(), loadTags(), loadRemoteTags()]);
}
const {start: startRepoWatch, stop: stopRepoWatch} = useRepoWatch();

interface IProjectLocation {
	server: string;
	port: number;
	serverType: EServerType;
	sshUser?: string;
}

function isLocalProject(project: IProjectLocation): boolean {
	return project.server === 'localhost' || project.server === '127.0.0.1';
}

function getProjectLocationLabel(project: IProjectLocation): string {
	if (isLocalProject(project)) {
		return 'This PC';
	}

	if (project.serverType === EServerType.SSH) {
		const host = project.sshUser ? `${project.sshUser}@${project.server}` : project.server;

		return project.port === 22 ? host : `${host}:${project.port}`;
	}

	return `${project.server}:${project.port}`;
}

function handleGitYakUrl(url: string): void {
	let parsed: URL;

	try {
		parsed = new URL(url);
	}
	catch {
		return;
	}

	if (parsed.protocol !== 'gityak:') {
		return;
	}

	const path = parsed.searchParams.get('path');

	if (!path) {
		return;
	}

	const server = parsed.searchParams.get('server') || 'localhost';
	const existing = projects.value.find(project => project.path === path && project.server === server);

	if (existing) {
		openProject(existing);
		return;
	}

	const serverType = parsed.searchParams.get('serverType') === 'ssh' ? EServerType.SSH : EServerType.Bun;
	const port = Number(parsed.searchParams.get('port')) || (server === 'localhost' ? 3000 : 22);
	const sshUser = parsed.searchParams.get('sshUser') || undefined;
	const sshKeyPath = parsed.searchParams.get('sshKeyPath') || undefined;

	// A deep link is attacker-controlled input (it can be triggered from a web page), so an SSH
	// link - which makes the app spawn ssh/scp and forward the local agent to the named host -
	// is validated and confirmed before anything connects. A bad value is dropped silently
	// rather than opened. (The SshTunnelClient constructor validates again as the real guard.)
	if (serverType === EServerType.SSH) {
		if (!isValidSshHost(server) || (sshUser !== undefined && !isValidSshUser(sshUser)) || (sshKeyPath !== undefined && !isValidSshKeyPath(sshKeyPath))) {
			return;
		}

		const where = sshUser ? `${sshUser}@${server}` : server;
		const confirmed = window.confirm(`Connect to the SSH host ${where}${port === 22 ? '' : `:${port}`} and open ${path}?\n\nThis was requested by a link. Only continue if you trust it.`);

		if (!confirmed) {
			return;
		}
	}

	const created = addProject({
		alias: parsed.searchParams.get('alias') || path,
		path,
		server,
		port,
		serverType,
		sshUser,
		sshKeyPath,
		color: parsed.searchParams.get('color') || undefined,
	});

	openProject(created);
}

function setupDeepLinks(): void {
	getCurrent().then(urls => {
		if (urls) {
			urls.forEach(handleGitYakUrl);
		}
	}).catch(() => undefined);

	onOpenUrl(urls => {
		urls.forEach(handleGitYakUrl);
	}).catch(() => undefined);
}

onMounted(() => {
	// The desktop app runs the computer's own git for local repositories; without one it can
	// only tell the user how to install it (and, on Windows, to restart afterwards).
	if (isTauri) {
		void useGitInstallation().check(isLocalGitInstalled);
	}
	openLastOpenProject();
	setupDeepLinks();
	updateNotifier.checkOnStartup();
	usageStats.start();
	keyboard.mount();
	windowFocus.onFocus(() => {
		if (!currentProject.value || isVisible.value) {
			return;
		}
		loadStatus();
		void useUndo().verify();
	});

	registerCommand({
		id: 'commit',
		label: 'Commit',
		shortcut: '⌘Enter',
		keybinding: {key: 'enter', meta: true},
		isEnabled: () => !!status.value.staged.length && !isSummaryEmpty.value && !(conflictDetected.value && !!status.value.unstaged.length),
		action: runCommit,
	});

	// ⌘, opens the settings, as in every macOS app.
	registerCommand({
		id: 'open-settings',
		label: 'Open settings',
		shortcut: isMacHost ? '⌘,' : undefined,
		keybinding: isMacHost ? {key: ',', meta: true} : undefined,
		action: () => { showSettings.value = true; },
	});

	// Only the desktop app updates itself; the browser flow runs whatever the user built.
	if (isTauri) {
		registerCommand({
			id: 'check-for-updates',
			label: 'Check for updates',
			isEnabled: () => updateCheckStatus.value !== 'checking',
			action: updateNotifier.checkNow,
		});
	}

	registerCommand({
		id: 'projects-sunburst',
		label: 'Show projects by remote (sunburst)',
		isEnabled: () => projects.value.length > 0,
		action: showSunburst,
	});

	registerCommand({
		id: 'toggle-tooltips',
		label: 'Toggle repo tooltips',
		shortcut: '⌥T',
		keybinding: {key: 't', code: 'KeyT', alt: true},
		action: toggleTooltips,
	});

	// Ctrl, not ⌘, on every platform: the chord every editor's terminal uses, and the one key
	// the terminal panel passes through to the app (useKeyboard).
	registerCommand({
		id: TERMINAL_COMMAND_ID,
		label: 'Toggle terminal',
		shortcut: 'Ctrl+`',
		keybinding: {key: '`', code: 'Backquote', ctrl: true},
		isEnabled: () => terminalAvailable.value && !!currentProject.value,
		action: toggleTerminal,
	});

	registerCommand({
		id: 'open-repo',
		label: 'Open repo',
		// The shortcut opens the palette on this list; picking the command in the palette
		// shows the same list through getItems.
		shortcut: isMacHost ? '⌘O' : 'Ctrl+O',
		keybinding: isMacHost ? {key: 'o', meta: true} : {key: 'o', ctrl: true},
		action: () => openPalette('open-repo'),
		getItems: (query: string) => {
			// Relative to every project, not just the matches, so a bar means the same thing
			// whatever was typed.
			const maxOpenCount = Math.max(0, ...projects.value.map(p => p.openCount ?? 0));

			return filterProjects(projects.value, query)
				.map(p => ({
					id: p.id,
					label: p.alias,
					description: p.path,
					hint: getProjectLocationLabel(p),
					hintIcon: isLocalProject(p) ? 'mdi-laptop' : 'mdi-server',
					color: p.color,
					meter: openFrequency(p.openCount, maxOpenCount),
					meterTitle: `Opened ${p.openCount ?? 0}×`,
					// Leaves the manager: a clone running there asks first.
					action: () => { void confirmLeave().then(ok => ok ? openProject(p) : undefined); },
				}));
		},
	});
});

onUnmounted(() => {
	keyboard.unmount();
	windowFocus.destroy();
	stopRepoWatch();
	unregisterCommand('commit');
	unregisterCommand('open-repo');
	unregisterCommand('toggle-tooltips');
	unregisterCommand(TERMINAL_COMMAND_ID);
	unregisterCommand('projects-sunburst');
	unregisterCommand('open-settings');
	unregisterCommand('check-for-updates');
});

watch(currentProject, project => {
	if (project) {
		void startRepoWatch();
		// The refs the sidebar renders belong to the project, so they are loaded here rather
		// than by a pane: the commit history, which reloads its own data on a project change,
		// is not mounted while a file diff is open.
		void loadRefs();
	}
	else {
		stopRepoWatch();
	}
}, {immediate: true});

watch(
	() => status.value.staged.length + status.value.unstaged.length,
	total => {
		if (total === 0 && isWorkingTreeSelected.value && activePath.value && currentProject.value) {
			activePath.value = null;
			closeFileDiff();
		}
	},
);
</script>

<style scoped lang="scss">
.app-shell {
	display: flex;
	flex-direction: column;
	height: 100vh;
	overflow: hidden;
}

.app-layout {
	display: flex;
	flex: 1;
	min-height: 0;
	overflow: hidden;
	background-color: $bg-app;

	.repository {
		width: 100%;
		min-width: 0;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}
}

.layout-splitpanes {
	width: 100%;
	flex: 1;
	min-height: 0;
	overflow: hidden;
}

.pane-sidebar {
	background-color: $bg-panel;
	border-right: 1px solid $border;
	overflow: hidden;
}

.pane-center {
	display: flex;
	flex-direction: column;
	background-color: $bg-app;
	overflow: hidden;
}

.center-splitpanes {
	flex: 1;
	min-height: 0;

	// The splitter is a 1px line; a few invisible pixels either side make it grabbable.
	> :deep(.splitpanes__splitter) {
		position: relative;
		z-index: 1;

		&::before {
			content: '';
			position: absolute;
			inset: -3px 0;
		}
	}
}

.pane-center-main {
	overflow: hidden;
}

.pane-right {
	background-color: $bg-panel;
	border-left: 1px solid $border;
	overflow: hidden;
}
</style>
