<template>
	<NModal
		v-model:show="showModel"
		preset="card"
		title="Git is not installed"
		style="width: 560px;"
		:mask-closable="false"
	>
		<div
			test-id="git-missing-dialog"
			class="git-missing__body"
		>
			<p class="git-missing__message">
				GitYak runs git for every local repository, and git was not found on this computer.
			</p>

			<template v-if="isWindowsHost">
				<p class="git-missing__message">
					Download and install <strong>Git for Windows</strong> (the default options are fine):
				</p>
				<pre class="git-missing__command">{{ GIT_FOR_WINDOWS_URL }}</pre>
				<p class="git-missing__message">
					Then <strong>restart GitYak</strong> - Windows hands a running app the PATH it had when it
					started, so GitYak finds the new git only after a restart.
				</p>
			</template>

			<template v-else-if="isMacHost">
				<p class="git-missing__message">
					Install the Xcode Command Line Tools, which include git, by running this in Terminal:
				</p>
				<pre class="git-missing__command">xcode-select --install</pre>
				<p class="git-missing__message">
					Or install git another way (Homebrew: <code>brew install git</code>), then choose Check again.
				</p>
			</template>

			<template v-else>
				<p class="git-missing__message">
					Install it with your package manager, for example on Ubuntu / Debian:
				</p>
				<pre class="git-missing__command">sudo apt install git</pre>
				<p class="git-missing__message">
					Then choose Check again.
				</p>
			</template>

			<p class="git-missing__message">
				Repositories on SSH servers use the git on the server and keep working.
			</p>
		</div>

		<template #footer>
			<DialogActions
				:actions="actions"
				:active="showModel"
			/>
		</template>
	</NModal>
</template>

<script setup lang="ts">
import {computed, ref} from 'vue';
import {NModal} from 'naive-ui';
import DialogActions from '@/ui/components/DialogActions.vue';
import type {IDialogAction} from '@/composables/useDialogKeys';
import {useGitInstallation} from '@/composables/useGitInstallation';
import {useNotify} from '@/composables/useNotify';
import {isLocalGitInstalled} from '@/infrastructure/tauri/localGit';
import {openExternal} from '@/infrastructure/openExternal';
import {isMacHost, isWindowsHost} from '@/infrastructure/platform';

const GIT_FOR_WINDOWS_URL = 'https://gitforwindows.org/';

const {missing, checking, check, dismiss} = useGitInstallation();
const notify = useNotify();

const restarting = ref(false);

const showModel = computed({
	get: () => missing.value,
	set: value => {
		if (!value) {
			dismiss();
		}
	},
});

function download(): void {
	openExternal(GIT_FOR_WINDOWS_URL).catch((err: unknown) => {
		notify.error(err instanceof Error ? err.message : 'Could not open the browser');
	});
}

async function checkAgain(): Promise<void> {
	if (await check(isLocalGitInstalled)) {
		notify.success('Git found');
	}
}

async function restart(): Promise<void> {
	restarting.value = true;

	try {
		const {relaunch} = await import('@tauri-apps/plugin-process');

		await relaunch();
	}
	catch (err: unknown) {
		restarting.value = false;
		notify.error(err instanceof Error ? err.message : 'Could not restart GitYak');
	}
}

const actions = computed<Array<IDialogAction>>(() => {
	const later: IDialogAction = {key: 'l', label: 'Later', testId: 'git-missing-later-btn', onSelect: dismiss};

	if (isWindowsHost) {
		return [
			later,
			{key: 'r', label: 'Restart GitYak', testId: 'git-missing-restart-btn', loading: restarting.value, onSelect: () => void restart()},
			{key: 'd', label: 'Download Git for Windows', testId: 'git-missing-download-btn', type: 'primary', onSelect: download},
		];
	}

	return [
		later,
		{key: 'c', label: 'Check again', testId: 'git-missing-check-btn', type: 'primary', loading: checking.value, onSelect: () => void checkAgain()},
	];
});
</script>

<style scoped lang="scss">
.git-missing {
	&__body {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	&__message {
		margin: 0;
		font-size: 13px;
		color: $text-muted;

		strong {
			color: $text-primary;
		}

		code {
			font-family: "JetBrains Mono", "Fira Code", monospace;
			font-size: 11px;
			color: $text-secondary;
		}
	}

	&__command {
		margin: 0;
		padding: 8px 10px;
		background: rgba(0, 0, 0, 0.35);
		border-radius: 4px;
		color: $text-primary;
		font-family: "JetBrains Mono", "Fira Code", monospace;
		font-size: 11px;
		line-height: 1.5;
		white-space: pre-wrap;
		word-break: break-all;
		user-select: text;
	}
}
</style>
