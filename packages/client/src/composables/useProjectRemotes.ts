import {ref, shallowReactive} from 'vue';
import {ENetworkCommand} from '@/domain';
import type {IProject} from '@/domain';
import {connectionKey} from '@/domain/services/projectManager';
import {pickRemoteUrl} from '@/domain/services/projectSunburst';
import {createTransport, releaseTransport} from '@/infrastructure/transport';

const STORAGE_KEY = 'git-yak:projectRemotes';
// Repositories read at once on one server - over SSH each is a round trip.
const CONCURRENCY = 4;

function load(): Map<string, string | null> {
	try {
		const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, string | null>;

		return new Map(Object.entries(stored));
	}
	catch {
		return new Map();
	}
}

// Project id → its remote's URL, null for none; a project missing has not been read yet. Kept
// between runs, so the sunburst draws at once and is brought up to date while it is shown.
const remotes = shallowReactive(load());
const loading = ref(false);
const done = ref(0);
const total = ref(0);
let running: Promise<void> | null = null;

function save(): void {
	localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(remotes)));
}

async function readServer(projects: ReadonlyArray<IProject>): Promise<void> {
	let transport;

	try {
		transport = await createTransport(projects[0]!);
	}
	catch {
		done.value += projects.length;
		return;
	}

	const queue = [...projects];

	async function worker(): Promise<void> {
		for (let project = queue.shift(); project; project = queue.shift()) {
			try {
				const out = await transport!.call(ENetworkCommand.GitCall, {repo_path: project.path, args: ['remote', '-v']});

				remotes.set(project.id, pickRemoteUrl(String(out)));
			}
			catch {
				// Gone, or not a repository any more: what was read before stays.
			}

			done.value++;
		}
	}

	try {
		await Promise.all(Array.from({length: CONCURRENCY}, worker));
	}
	finally {
		releaseTransport(transport);
	}
}

/** The remotes of the projects, for the projects sunburst. */
export function useProjectRemotes() {
	/** Reads every project's remote, all servers at once; one already running is joined. */
	function refresh(projects: ReadonlyArray<IProject>): Promise<void> {
		if (running) return running;

		const byServer = new Map<string, Array<IProject>>();

		for (const project of projects) {
			const key = connectionKey(project);

			byServer.set(key, [...byServer.get(key) ?? [], project]);
		}

		loading.value = true;
		done.value = 0;
		total.value = projects.length;
		running = Promise.all([...byServer.values()].map(readServer))
			.then(() => {
				// Projects removed since are forgotten.
				const ids = new Set(projects.map(p => p.id));

				for (const id of [...remotes.keys()]) {
					if (!ids.has(id)) remotes.delete(id);
				}

				save();
			})
			.finally(() => {
				loading.value = false;
				running = null;
			});

		return running;
	}

	return {remotes, loading, done, total, refresh};
}
