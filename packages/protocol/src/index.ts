export enum ENetworkCommand {
	GitCall = 'gitCall',
	GitRebase = 'gitRebase',
	WriteFile = 'writeFile',
	ReadFile = 'readFile',
	/** Bytes of a file, base64-encoded: from the working tree, or at a revision when `revision` is set. */
	ReadBlob = 'readBlob',
	BrowseFiles = 'browseFiles',
	SshAgentInit = 'sshAgentInit',
	Heartbeat = 'heartbeat',
	WatchRepo = 'watchRepo',
	UnwatchRepo = 'unwatchRepo',
	/** Starts a shell in a pseudo-terminal; answers with `IPtySpawnResult`. Output arrives as `ptyData` events. */
	PtySpawn = 'ptySpawn',
	PtyWrite = 'ptyWrite',
	PtyResize = 'ptyResize',
	PtyKill = 'ptyKill',
}

export interface IWsRequest {
	requestId: string;
	command: ENetworkCommand;
	[key: string]: unknown;
}

export interface IWsSuccessResponse {
	requestId: string;
	status: 'success';
	data?: unknown;
}

export interface IWsErrorResponse {
	requestId?: string;
	status: 'error';
	message: string;
	details?: string;
}

export type IWsResponse = IWsSuccessResponse | IWsErrorResponse;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

export function isErrorResponse(value: unknown): value is IWsErrorResponse {
	return isRecord(value)
		&& value['status'] === 'error'
		&& typeof value['message'] === 'string';
}

export function isSuccessResponse(value: unknown): value is IWsSuccessResponse {
	return isRecord(value)
		&& value['status'] === 'success'
		&& typeof value['requestId'] === 'string';
}

export interface IWsAuthRequest {
	type: 'auth';
	token: string;
}

export interface IWsRepoChangedEvent {
	type: 'event';
	event: 'repoChanged';
	// Backend-dependent and not directly comparable: the Bun server reports names relative
	// to whichever watched directory raised them (so a bare "HEAD" may be the repository
	// root's or .git's), while the Rust worker reports absolute paths. Treat this as a hint
	// that something changed, not as an addressable path, until it is normalised.
	paths: Array<string>;
}

/** Terminal output. `data` is base64 because a pty emits raw bytes that may split a UTF-8 sequence. */
export interface IWsPtyDataEvent {
	type: 'event';
	event: 'ptyData';
	ptyId: string;
	data: string;
}

/** The shell ended; `code` is null when it was killed by a signal. */
export interface IWsPtyExitEvent {
	type: 'event';
	event: 'ptyExit';
	ptyId: string;
	code: number | null;
}

/** Union of every server-pushed frame; the name predates the pty events, so importers keep working. */
export type IWsEvent = IWsRepoChangedEvent | IWsPtyDataEvent | IWsPtyExitEvent;

export interface IPtySpawnResult {
	pty_id: string;
}

/**
 * Whether a variable of GitYak's own process must be kept out of a terminal's shell: the
 * worker runs as `ONESHOT=1 PORT=0`, and the server's `GITYAK_*` settings include its token.
 * The Rust worker (commands/pty.rs) and the Tauri shell (src-tauri/src/pty.rs) keep their
 * own copy of this rule; change all three together.
 */
export function isPtyStrippedEnv(name: string): boolean {
	return name === 'PORT' || name === 'ONESHOT' || name.startsWith('GITYAK_');
}

export function isAuthRequest(value: unknown): value is IWsAuthRequest {
	return isRecord(value)
		&& value['type'] === 'auth'
		&& typeof value['token'] === 'string';
}

export function isRepoChangedEvent(value: unknown): value is IWsRepoChangedEvent {
	return isRecord(value)
		&& value['type'] === 'event'
		&& value['event'] === 'repoChanged'
		&& Array.isArray(value['paths'])
		&& value['paths'].every(path => typeof path === 'string');
}

export function isPtyDataEvent(value: unknown): value is IWsPtyDataEvent {
	return isRecord(value)
		&& value['type'] === 'event'
		&& value['event'] === 'ptyData'
		&& typeof value['ptyId'] === 'string'
		&& typeof value['data'] === 'string';
}

export function isPtyExitEvent(value: unknown): value is IWsPtyExitEvent {
	return isRecord(value)
		&& value['type'] === 'event'
		&& value['event'] === 'ptyExit'
		&& typeof value['ptyId'] === 'string'
		&& (value['code'] === null || typeof value['code'] === 'number');
}

export function isWsEvent(value: unknown): value is IWsEvent {
	return isRepoChangedEvent(value) || isPtyDataEvent(value) || isPtyExitEvent(value);
}

export {describeForbiddenGitOption, findForbiddenGitOption} from './gitArgs';
export {blobObjectName} from './blob';
export * from './releases';
