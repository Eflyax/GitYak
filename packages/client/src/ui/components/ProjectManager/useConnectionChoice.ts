import {computed, ref} from 'vue';
import {useProject} from '@/composables/useProject';
import {EServerType} from '@/domain';
import {LOCAL_SERVER} from '@/domain/models/Project';
import type {TProjectConnection} from '@/domain/models/Project';
import {connectionKey, connectionLabel, hasServer, isLocal, remoteConnections, toStoredConnection} from '@/domain/services/projectManager';

export const NEW_SERVER = 'new';
const DEFAULT_BUN_PORT = 3000;

/**
 * Where a repository action works: this PC, a server one of the projects already uses, or a new
 * one. Per form, not shared: each action form starts on this PC.
 */
export function useConnectionChoice() {
	const {projects} = useProject();

	const connection = ref<TProjectConnection>({server: LOCAL_SERVER, port: DEFAULT_BUN_PORT, serverType: EServerType.Bun});
	const servers = computed(() => remoteConnections(projects.value));
	const serverChoice = ref(NEW_SERVER);
	// What Location → Remote server gave a new server, restored when "New server…" is chosen again.
	let freshRemote: TProjectConnection | null = null;

	function serverId(c: TProjectConnection): string {
		return `${connectionKey(c)}|${c.sshKeyPath ?? ''}`;
	}

	const serverOptions = computed(() => [
		...servers.value.map(c => ({
			label: c.sshKeyPath ? `${connectionLabel(c)} (${c.sshKeyPath})` : connectionLabel(c),
			value: serverId(c),
		})),
		{label: 'New server…', value: NEW_SERVER},
	]);

	function chooseServer(id: string): void {
		serverChoice.value = id;

		if (id === NEW_SERVER) {
			if (freshRemote) connection.value = {...freshRemote};
			return;
		}

		const known = servers.value.find(c => serverId(c) === id);

		if (known) connection.value = {...known};
	}

	// Switching to a remote server starts on the most recently used one, if any.
	function onConnectionUpdate(c: TProjectConnection): void {
		const wasLocal = isLocal(connection.value);

		connection.value = c;

		if (isLocal(c)) {
			serverChoice.value = NEW_SERVER;
		}
		else if (wasLocal) {
			freshRemote = c;
			chooseServer(servers.value[0] ? serverId(servers.value[0]) : NEW_SERVER);
		}
	}

	const connectionReady = computed(() => hasServer(connection.value));
	// What a project made here would store, and so what lists and the browse history key on.
	const storedConnection = computed(() => toStoredConnection(connection.value));

	return {connection, servers, serverChoice, serverOptions, chooseServer, onConnectionUpdate, connectionReady, storedConnection};
}
