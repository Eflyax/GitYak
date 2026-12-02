<template>
	<div class="toolbar-version">
		<span
			test-id="app-version"
			class="toolbar-version__label"
			:title="`GitYak ${APP_VERSION}`"
		>v{{ APP_VERSION }}</span>

		<NButton
			v-if="action"
			test-id="toolbar-update-btn"
			class="toolbar-version__update"
			size="tiny"
			:type="action.failed ? 'warning' : 'primary'"
			:secondary="action.busy"
			:disabled="action.busy"
			:title="action.title"
			@click="onClick"
		>
			{{ action.label }}
		</NButton>
	</div>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {NButton} from 'naive-ui';
import {APP_VERSION, useUpdateCheck} from '@/composables/useUpdateCheck';
import {useUpdateInstall} from '@/composables/useUpdateInstall';
import {openExternal} from '@/infrastructure/openExternal';
import {updateButton} from '@/domain/services/updateButton';

const
	{update} = useUpdateCheck(),
	{phase, startUpdate, restartToUpdate} = useUpdateInstall();

const action = computed(() => updateButton(update.value, phase.value));

function onClick(event: MouseEvent): void {
	const available = update.value;

	if (event.detail > 0) {
		(event.currentTarget as HTMLElement | null)?.blur();
	}

	if (!available) return;

	if (available.install.kind === 'none') {
		void openExternal(available.downloadUrl);

		return;
	}

	if (phase.value.phase === 'ready') {
		void restartToUpdate();

		return;
	}

	void startUpdate(available as Parameters<typeof startUpdate>[0]);
}
</script>

<style scoped lang="scss">
.toolbar-version {
	display: flex;
	align-items: center;
	gap: 8px;
	margin-right: 6px;

	&__label {
		font-size: 11px;
		color: $text-muted;
		font-variant-numeric: tabular-nums;
		user-select: text;
	}
}
</style>
