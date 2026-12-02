import {ref, shallowReactive, watch} from 'vue';
import {gravatarUrl, normalizeEmail} from '@/domain/services/gravatar';

const SETTINGS_KEY = 'git-yak:gravatar';

function read(): boolean {
	try {
		return localStorage.getItem(SETTINGS_KEY) === 'on';
	}
	catch {
		return false;
	}
}

// Off until the user turns it on: it sends a hash of every author's address to gravatar.com.
const enabled = ref(read());

// Address → its picture URL, or null when it has none (or Gravatar could not be reached).
const resolved = shallowReactive(new Map<string, string | null>());
const pending = new Set<string>();

watch(enabled, on => {
	try {
		localStorage.setItem(SETTINGS_KEY, on ? 'on' : 'off');
	}
	catch {
		console.error('localStorage is not available');
	}

	// Turned on again, addresses that failed before (offline, say) get another try.
	if (on) {
		for (const [email, url] of resolved) {
			if (url === null) resolved.delete(email);
		}
	}
});

/** Loads the picture once, so a missing one (404) is known before anything shows it. */
function probe(url: string): Promise<boolean> {
	return new Promise(resolve => {
		const image = new Image();

		image.onload = () => resolve(true);
		image.onerror = () => resolve(false);
		image.src = url;
	});
}

async function resolve(email: string): Promise<void> {
	pending.add(email);

	try {
		const url = await gravatarUrl(email);

		resolved.set(email, await probe(url) ? url : null);
	}
	catch {
		resolved.set(email, null);
	}
	finally {
		pending.delete(email);
	}
}

/**
 * The author's Gravatar picture, or null to show the initials: while the setting is off, while
 * the picture is being looked up, and for an address that has none. Reactive - a view that
 * calls it re-renders once the lookup it started is done.
 */
function avatarUrl(email: string | undefined): string | null {
	if (!enabled.value || !email) return null;

	const key = normalizeEmail(email);
	const url = resolved.get(key);

	if (url !== undefined) return url;

	if (!pending.has(key)) {
		void resolve(key);
	}

	return null;
}

export function useGravatar() {
	return {enabled, avatarUrl};
}
