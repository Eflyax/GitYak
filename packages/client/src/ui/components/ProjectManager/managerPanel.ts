import type {IProject} from '@/domain';

/** What the right side of the project manager shows. */
export type TManagerPanel =
	| {kind: 'empty'}
	| {kind: 'project'; id: string}
	| {kind: 'duplicate'; source: IProject}
	| {kind: TRepoActionKind};

export type TRepoActionKind = 'open' | 'clone' | 'create' | 'scan';

/** The actions that add one repository, all handled by RepoActionForm; Scan has its own form. */
export type TRepoFormKind = Exclude<TRepoActionKind, 'scan'>;

export interface IRepoAction {
	kind: TRepoActionKind;
	label: string;
	hint: string;
	icon: string;
}

/** The ways to add repositories, as the manager offers them. */
export const REPO_ACTIONS: ReadonlyArray<IRepoAction> = [
	{kind: 'open', label: 'Open', hint: 'An existing repository on disk or a server', icon: 'mdi-folder-open-outline'},
	{kind: 'clone', label: 'Clone', hint: 'From a URL over SSH or HTTPS', icon: 'mdi-cloud-download-outline'},
	{kind: 'create', label: 'Create', hint: 'A new, empty repository', icon: 'mdi-folder-plus-outline'},
	{kind: 'scan', label: 'Scan', hint: 'Every repository inside a folder', icon: 'mdi-folder-search-outline'},
];
