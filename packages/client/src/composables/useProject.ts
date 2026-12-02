import {ref, readonly} from 'vue';
import type {IProject, IProjectGroup} from '@/domain';
import {EServerType} from '@/domain';
import {useWebSocket} from '@/composables/useWebSocket';
import {useMissingProject} from '@/composables/useMissingProject';
import {ProjectPathMissingError} from '@/domain/services/missingPath';
const PROJECTS_KEY = 'git-yak:projects';
const GROUPS_KEY = 'git-yak:groups';
const LAST_OPEN_PROJECT = 'git-yak:lastProjectId';

const projects = ref<IProject[]>(loadFromStorage<IProject[]>(PROJECTS_KEY, []).map(migrateProject));
const groups = ref<IProjectGroup[]>(loadFromStorage<IProjectGroup[]>(GROUPS_KEY, []));
const currentProject = ref<IProject | null>(null);
const selectedGroupFilter = ref<string | null>(null);

function migrateProject(p: IProject): IProject {
	return {
		...p,
		serverType: p.serverType ?? EServerType.Bun,
		openCount: p.openCount ?? 0,
	};
}

function loadFromStorage<T>(key: string, fallback: T): T {
	try {
		const raw = localStorage.getItem(key);

		return raw ? (JSON.parse(raw) as T) : fallback;
	}
	catch {
		return fallback;
	}
}

function saveProjects(): void {
	try {
		localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects.value));
	}
	catch {
		console.error('localStorage is not available');
	}
}

function saveGroups(): void {
	try {
		localStorage.setItem(GROUPS_KEY, JSON.stringify(groups.value));
	}
	catch {
		// ignore: localStorage may be unavailable or full
	}
}

function generateId(): string {
	return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function useProject() {
	const
		{connect, disconnect} = useWebSocket();

	// `counted: false` is for opens the app makes on its own - restoring the last project on
	// startup, or following a group filter to its first project. Counting those would rank a
	// project by how often the app was launched rather than by how often it was chosen.
	//
	// A project whose folder is gone is not opened, counted or remembered as the last one: the
	// open project stays, and the missing-project prompt asks what to do with the entry. The
	// open itself then succeeds quietly - there is no error left to show.
	async function openProject(project: IProject, {counted = true}: {counted?: boolean} = {}): Promise<void> {
		try {
			await connect(project);
		}
		catch (err: unknown) {
			if (err instanceof ProjectPathMissingError) {
				useMissingProject().request(getProject(project.id) ?? project);

				return;
			}

			markOpened(project, counted);
			throw err;
		}

		currentProject.value = markOpened(project, counted) ?? project;
	}

	function markOpened(project: IProject, counted: boolean): IProject | null {
		const openCount = (getProject(project.id)?.openCount ?? project.openCount ?? 0) + (counted ? 1 : 0);

		localStorage.setItem(LAST_OPEN_PROJECT, project.id);

		return updateProject(project.id, {dateLastOpen: Date.now(), openCount});
	}

	function closeProject(): void {
		disconnect();
		currentProject.value = null;
		localStorage.removeItem(LAST_OPEN_PROJECT);
	}

	function openLastOpenProject() {
		const lastProjectId = localStorage.getItem(LAST_OPEN_PROJECT);

		if (lastProjectId) {
			const project = getProject(lastProjectId);

			if (project) {
				openProject(project, {counted: false}).catch(() => {
					// Silent failure if server is not available on startup
				});
			}
		}
	}

	function getProject(id: string): IProject | null {
		return projects.value.find(p => p.id === id) ?? null;
	}

	/**
	 * `opened: false` is for a project added without being opened (Scan adds many at once): it
	 * stays out of Recent until it is first opened.
	 */
	function addProject(
		data: Omit<IProject, 'id' | 'order' | 'dateCreated' | 'dateLastOpen'>,
		options: {opened?: boolean} = {},
	): IProject {
		const project: IProject = {
			...data,
			id: generateId(),
			order: projects.value.length,
			dateCreated: Date.now(),
			dateLastOpen: options.opened === false ? 0 : Date.now(),
		};

		projects.value.push(project);
		saveProjects();

		return project;
	}

	function removeProject(id: string): void {
		const index = projects.value.findIndex(p => p.id === id);

		if (index !== -1) {
			projects.value.splice(index, 1);

			if (currentProject.value?.id === id) {
				currentProject.value = null;
			}

			saveProjects();
		}
	}

	// The updated project replaces its entry rather than being mutated in place: the views
	// reload on a change of `currentProject`, which an in-place edit leaves untouched - an
	// edited path would then be saved but never opened.
	function updateProject(id: string, updates: Partial<Omit<IProject, 'id'>>): IProject | null {
		const index = projects.value.findIndex(p => p.id === id);

		if (index === -1) return null;

		const updated: IProject = {...projects.value[index]!, ...updates};

		projects.value[index] = updated;
		saveProjects();

		if (currentProject.value?.id === id) {
			currentProject.value = updated;
		}

		return updated;
	}

	function addGroup(data: Omit<IProjectGroup, 'id'>): IProjectGroup {
		const group: IProjectGroup = {
			...data,
			id: generateId(),
		};

		groups.value.push(group);
		saveGroups();

		return group;
	}

	function removeGroup(id: string): void {
		const index = groups.value.findIndex(g => g.id === id);

		if (index !== -1) {
			groups.value.splice(index, 1);

			projects.value.forEach(p => {
				if (p.groupId === id) {
					p.groupId = undefined;
				}
			});

			saveGroups();
			saveProjects();
		}
	}

	function updateGroup(id: string, updates: Partial<Omit<IProjectGroup, 'id'>>): void {
		const group = groups.value.find(g => g.id === id);

		if (group) {
			Object.assign(group, updates);
			saveGroups();
		}
	}

	function assignProjectToGroup(projectId: string, groupId: string | null): void {
		updateProject(projectId, {groupId: groupId ?? undefined});
	}

	return {
		projects: readonly(projects),
		groups: readonly(groups),
		currentProject: readonly(currentProject),
		selectedGroupFilter,
		openProject,
		closeProject,
		addProject,
		removeProject,
		updateProject,
		addGroup,
		removeGroup,
		updateGroup,
		assignProjectToGroup,
		openLastOpenProject,
	};
}
