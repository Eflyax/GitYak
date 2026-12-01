import {beforeEach, describe, expect, it, vi} from 'vitest';
import {ref} from 'vue';
import type {IAvailableUpdate} from '@/domain/services/updates';
import type {TUpdatePhase} from '@/domain/services/updateProgress';
import type {TUpdateCheckStatus} from './useUpdateCheck';

const state = vi.hoisted(() => ({
	notices: [] as Array<{options: Record<string, unknown>; destroy: ReturnType<typeof vi.fn>}>,
	toasts: [] as Array<{type: string; content: unknown}>,
	checks: 0,
}));

const
	status = ref<TUpdateCheckStatus>('idle'),
	update = ref<IAvailableUpdate | null>(null),
	errorMessage = ref(''),
	phase = ref<TUpdatePhase>({phase: 'idle'});

let nextCheck: () => void = () => {};

vi.mock('naive-ui', () => {
	const toast = (type: string) => (options: {content: () => {children: unknown}}) => {
		state.toasts.push({type, content: options.content().children});
	};

	return {
		NButton: {},
		NProgress: {},
		useNotification: () => ({
			create: (options: Record<string, unknown>) => {
				const notice = {options, destroy: vi.fn()};

				state.notices.push(notice);

				return notice;
			},
			success: toast('success'),
			error: toast('error'),
			warning: toast('warning'),
			info: toast('info'),
		}),
	};
});

vi.mock('./useUpdateCheck', () => ({
	APP_VERSION: '2.4.0',
	useUpdateCheck: () => ({
		autoCheck: ref(true),
		status,
		update,
		errorMessage,
		skipVersion: () => {},
		checkForUpdates: async () => {
			state.checks++;
			nextCheck();

			return update.value;
		},
	}),
}));

vi.mock('./useUpdateInstall', () => ({
	useUpdateInstall: () => ({phase, startUpdate: async () => {}, restartToUpdate: async () => {}}),
}));

vi.mock('@/infrastructure/openExternal', () => ({openExternal: () => {}}));

const {useUpdateNotifier} = await import('./useUpdateNotifier');

const RELEASE: IAvailableUpdate = {
	version: '2.5.0',
	notes: '- Faster',
	downloadUrl: 'https://gityak.com/#download',
	releaseNotesUrl: 'https://gityak.com/changelog.html#v2.5.0',
	install: {kind: 'plugin'},
};

function answers(result: TUpdateCheckStatus, found: IAvailableUpdate | null = null, message = ''): void {
	nextCheck = () => {
		status.value = result;
		update.value = found;
		errorMessage.value = message;
	};
}

describe('useUpdateNotifier().checkNow', () => {
	beforeEach(() => {
		state.notices.length = 0;
		state.toasts.length = 0;
		state.checks = 0;
		status.value = 'idle';
		update.value = null;
		phase.value = {phase: 'idle'};
	});

	it('shows the update notice, which offers the update, when a newer version is out', async () => {
		answers('available', RELEASE);

		await useUpdateNotifier().checkNow();

		expect(state.notices).toHaveLength(1);
		expect(state.notices[0]!.options.title).toBe('GitYak 2.5.0 is available');
		expect(state.toasts).toEqual([]);
	});

	it('replaces a notice still on screen instead of stacking a second one', async () => {
		answers('available', RELEASE);

		const notifier = useUpdateNotifier();

		await notifier.checkNow();
		await notifier.checkNow();

		expect(state.notices).toHaveLength(2);
		expect(state.notices[0]!.destroy).toHaveBeenCalledOnce();
		expect(state.notices[1]!.destroy).not.toHaveBeenCalled();
	});

	it('says so when the app is up to date', async () => {
		answers('upToDate');

		await useUpdateNotifier().checkNow();

		expect(state.notices).toEqual([]);
		expect(state.toasts).toEqual([{type: 'success', content: 'GitYak 2.4.0 is the latest version'}]);
	});

	it('reports a check that failed', async () => {
		answers('error', null, 'https://gityak.com/releases/latest.json answered 502');

		await useUpdateNotifier().checkNow();

		expect(state.toasts).toEqual([{
			type: 'error',
			content: 'Could not check for updates: https://gityak.com/releases/latest.json answered 502',
		}]);
	});

	it('shows the running update again rather than checking while one is downloading', async () => {
		update.value = RELEASE;
		phase.value = {phase: 'downloading', downloaded: 10, total: 100};

		await useUpdateNotifier().checkNow();

		expect(state.checks).toBe(0);
		expect(state.notices).toHaveLength(1);
		expect(state.notices[0]!.options.title).toBe('GitYak 2.5.0 is available');
	});
});
