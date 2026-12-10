import {ref, readonly} from 'vue';
import type {IWsEvent} from '@git-yak/protocol';
import {createTransport} from '@/infrastructure/transport';
import {sshConnectionPool} from '@/infrastructure/ssh/SshConnectionPool';
import type {ITransportClient} from '@/infrastructure/ITransportClient';
import {EConnectionStatus, ENetworkCommand} from '@/domain';
import type {IProject} from '@/domain';
import {useConnectionStatus} from '@/composables/useConnectionStatus';
import {isMissingPathError, ProjectPathMissingError} from '@/domain/services/missingPath';

const client = ref<ITransportClient | null>(null);
const status = ref<EConnectionStatus>(EConnectionStatus.Idle);

// A replaced client is closed through the pool, which both removes any pooled entry and
// clears its onDead handler, and falls back to a plain close() for a non-pooled client.
function closePrevious(previous: ITransportClient | null): void {
	if (previous && previous !== client.value) {
		sshConnectionPool.closeByClient(previous);
	}
}

// How long an open waits to hear whether the folder exists. A server that is not reachable yet
// queues the question until it is (or until the connection gives up, which can take a minute);
// such a project opens as before and its views report what is wrong.
const PATH_CHECK_TIMEOUT_MS = 2_000;

// Only a definite "not there" counts: a folder that cannot be listed for another reason (no
// permission, a worker without the command, no answer in time) is left for the repository
// views to report.
async function isPathMissing(transport: ITransportClient, path: string): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const noAnswer = new Promise<boolean>(resolve => {
		timer = setTimeout(() => resolve(false), PATH_CHECK_TIMEOUT_MS);
	});
	const answer = transport.call(ENetworkCommand.BrowseFiles, {path}).then(
		() => false,
		(e: unknown) => isMissingPathError(e),
	);

	try {
		return await Promise.race([answer, noAnswer]);
	}
	finally {
		clearTimeout(timer);
	}
}

export function useWebSocket() {
	async function connect(project: IProject): Promise<void> {
		useConnectionStatus().reset();

		// Whatever was open before is closed once its replacement is installed - including an
		// SSH tunnel, which used to be left behind. An abandoned client still has
		// closedByUser === false, so it would reconnect on a backoff loop forever, hold a
		// server-side watch session, and light the reconnecting indicator for a project that
		// is no longer open.
		const previous = client.value;

		status.value = EConnectionStatus.Connecting;

		try {
			const newClient = await createTransport(project, {reportStatus: true});

			// A project whose folder is gone opens nothing: the open project stays as it was
			// and the caller asks what to do with the stale entry.
			if (await isPathMissing(newClient, project.path)) {
				if (newClient !== previous) {
					sshConnectionPool.closeByClient(newClient);
				}

				useConnectionStatus().reset();
				status.value = previous ? EConnectionStatus.Connected : EConnectionStatus.Disconnected;

				throw new ProjectPathMissingError(project.path);
			}

			client.value = newClient;
			closePrevious(previous);
			status.value = EConnectionStatus.Connected;
		}
		catch (e) {
			if (!(e instanceof ProjectPathMissingError)) {
				status.value = EConnectionStatus.Disconnected;
			}

			throw e;
		}
	}

	function disconnect(): void {
		if (client.value) {
			sshConnectionPool.closeByClient(client.value);
		}
		client.value = null;
		status.value = EConnectionStatus.Disconnected;
	}

	function call(command: ENetworkCommand, payload: Record<string, unknown>): Promise<unknown> {
		if (!client.value) {
			return Promise.reject(new Error('Not connected'));
		}

		return client.value.call(command, payload);
	}

	/** Returns an unsubscribe; a no-op when there is no client or it has no event channel. */
	function onEvent(callback: (event: IWsEvent) => void): () => void {
		return client.value?.onEvent?.(callback) ?? (() => {});
	}

	function onReconnect(callback: () => void): () => void {
		return client.value?.onReconnect?.(callback) ?? (() => {});
	}

	return {
		client: readonly(client),
		status: readonly(status),
		connect,
		disconnect,
		call,
		onEvent,
		onReconnect,
	};
}
