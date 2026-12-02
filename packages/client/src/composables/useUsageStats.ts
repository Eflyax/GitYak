import {h, ref, watch} from 'vue';
import {NButton, useNotification} from 'naive-ui';
import {isPingDue, pingUrl, PRIVACY_URL, todayUtc, USAGE_PING_URL} from '@/domain/services/usagePing';
import {isTauri} from '@/infrastructure/tauri/isTauri';
import {openExternal} from '@/infrastructure/openExternal';
import {APP_VERSION, hostReleasePlatform} from './useUpdateCheck';

const STORAGE_KEY = 'git-yak:usageStats';
const PING_URL = import.meta.env.VITE_USAGE_PING_URL || USAGE_PING_URL;
// A day can begin while the app is open; it is noticed within the hour.
const RECHECK_MS = 60 * 60 * 1000;

interface IUsageStatsState {
	enabled?: boolean;
	/** The first-run notice has been answered (or closed): pings may go out from now on. */
	noticeShown?: boolean;
	installId?: string;
	lastPingDay?: string;
}

function read(): IUsageStatsState {
	try {
		return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as IUsageStatsState;
	}
	catch {
		return {};
	}
}

let state = read();

function write(next: IUsageStatsState): void {
	state = next;

	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
	}
	catch {
		console.error('localStorage is not available');
	}
}

const enabled = ref(state.enabled ?? true);

// Turned off, the install ID goes with it: turned on again later, the app counts as a new one.
watch(enabled, on => {
	write(on ? {...state, enabled: true} : {...state, enabled: false, installId: undefined, lastPingDay: undefined});
});

// Only the desktop app, as built for release: not `yarn dev`, the browser flow or the e2e tests.
const canPing = isTauri && !import.meta.env.DEV;
let timer: ReturnType<typeof setInterval> | null = null;
let sending = false;

async function maybePing(): Promise<void> {
	const now = new Date();

	if (!canPing || !enabled.value || !state.noticeShown || !isPingDue(state.lastPingDay, now) || sending) return;

	sending = true;

	try {
		const installId = state.installId ?? crypto.randomUUID();

		write({...state, installId});

		const platform = await hostReleasePlatform();

		// `no-cors`: the answer (204) is never read, so the server needs no CORS headers.
		await fetch(pingUrl(PING_URL, {installId, version: APP_VERSION, platform: platform ?? ''}), {
			mode: 'no-cors',
			cache: 'no-store',
			keepalive: true,
		});
		write({...state, lastPingDay: todayUtc(now)});
	}
	catch {
		// Offline, or blocked: tried again within the hour.
	}
	finally {
		sending = false;
	}
}

/** The anonymous daily usage ping (version, platform, a random install ID) and its setting. */
export function useUsageStats() {
	return {enabled};
}

/**
 * Starts the daily ping; the first time, it first tells the user what is sent, with a way to turn
 * it off, and nothing goes out before that notice is answered or closed. Must be called from a
 * component inside NNotificationProvider (AppLayout).
 */
export function useUsageStatsStartup() {
	const notification = useNotification();

	function answer(keepOn: boolean): void {
		enabled.value = keepOn;
		write({...state, noticeShown: true});
		void maybePing();
	}

	function showNotice(): void {
		let answered = false;
		const notice = notification.create({
			title: 'Anonymous usage statistics',
			content: () => h('div', {class: 'gy-notify gy-notify--info', 'test-id': 'usage-stats-notice'}, [
				'Once a day GitYak sends its version, your platform and a random install ID, so we know how many people use it. ',
				'Never repositories, paths, names or anything you work on. You can turn it off any time in Settings → About & Updates.',
			]),
			duration: 0,
			action: () => h('div', {class: 'gy-update-notice__actions'}, [
				h(NButton, {size: 'small', quaternary: true, onClick: () => openExternal(PRIVACY_URL)}, () => 'What is sent'),
				h(NButton, {
					size: 'small',
					secondary: true,
					'test-id': 'usage-stats-off-btn',
					onClick: () => { answered = true; answer(false); notice.destroy(); },
				}, () => 'Turn off'),
				h(NButton, {
					size: 'small',
					type: 'primary',
					'test-id': 'usage-stats-ok-btn',
					onClick: () => { answered = true; answer(true); notice.destroy(); },
				}, () => 'OK'),
			]),
			// Closed with its ×: the user has seen it and left it on.
			onClose: () => {
				if (!answered) answer(enabled.value);
			},
		});
	}

	function start(): void {
		if (!canPing) return;

		if (!state.noticeShown && enabled.value) showNotice();

		void maybePing();
		timer ??= setInterval(() => void maybePing(), RECHECK_MS);
	}

	return {start};
}
