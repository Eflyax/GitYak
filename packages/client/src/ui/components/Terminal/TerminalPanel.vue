<template>
	<div class="terminal-panel">
		<div class="terminal-panel__header">
			<Icon
				name="mdi-console"
				class="terminal-panel__icon"
			/>
			<span
				class="terminal-panel__title"
				:title="currentProject?.path"
			>Terminal · {{ currentProject?.path }}</span>
			<button
				type="button"
				test-id="terminal-minimize-btn"
				class="terminal-panel__btn"
				title="Minimize"
				@click="minimize"
			>
				<Icon name="mdi-window-minimize" />
			</button>
			<button
				type="button"
				test-id="terminal-close-btn"
				class="terminal-panel__btn"
				title="Close (ends the shell)"
				@click="close"
			>
				<Icon name="mdi-close" />
			</button>
		</div>

		<div
			ref="body"
			class="terminal-panel__body"
		>
			<div
				v-if="state === 'exited'"
				class="terminal-panel__exited"
			>
				<span>{{ exitMessage }}</span>
				<NButton
					test-id="terminal-restart-btn"
					size="small"
					secondary
					@click="restart"
				>
					Restart
				</NButton>
			</div>
		</div>
	</div>
</template>

<script setup lang="ts">
import {nextTick, onBeforeUnmount, onMounted, ref} from 'vue';
import {NButton} from 'naive-ui';
import Icon from '@/ui/components/Icon.vue';
import {useTerminal} from '@/composables/useTerminal';
import {useProject} from '@/composables/useProject';

const {state, exitMessage, container, minimize, close, restart, fit, focus} = useTerminal();
const {currentProject} = useProject();

const body = ref<HTMLDivElement | null>(null);
let observer: ResizeObserver | null = null;

// The xterm element is owned by useTerminal and only borrowed here, so the shell's screen
// survives this panel being unmounted (minimized, project manager shown).
onMounted(() => {
	body.value?.prepend(container);
	observer = new ResizeObserver(() => fit());
	observer.observe(body.value!);

	void nextTick(() => {
		fit();
		// Mounting is how the panel appears (open, restore, back from the manager), so the
		// keyboard follows it; the session's own focus call ran before this element existed.
		focus();
	});
});

onBeforeUnmount(() => {
	observer?.disconnect();
	observer = null;
	container.remove();
});
</script>

<style scoped lang="scss">
.terminal-panel {
	display: flex;
	flex-direction: column;
	height: 100%;
	background-color: $bg-panel;
	border-top: 1px solid $border;

	&__header {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 0 8px 0 12px;
		height: 30px;
		flex-shrink: 0;
		border-bottom: 1px solid $border;
	}

	&__icon {
		width: 15px;
		height: 15px;
		color: $text-muted;
	}

	&__title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
		color: $text-secondary;
	}

	&__btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: $text-muted;
		cursor: pointer;

		svg {
			width: 16px;
			height: 16px;
		}

		&:hover {
			background: $bg-button-hover;
			color: $text-white;
		}

		&:focus-visible {
			outline: 2px solid $color-accent;
			outline-offset: 1px;
		}
	}

	&__body {
		position: relative;
		flex: 1;
		min-height: 0;
		padding: 4px 0 0 8px;
		overflow: hidden;
		background-color: var(--terminal-bg);

		:deep(.terminal-xterm) {
			width: 100%;
			height: 100%;
		}
	}

	&__exited {
		position: absolute;
		inset: 0;
		z-index: 10;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 12px;
		font-size: 13px;
		color: $text-secondary;
		background-color: color-mix(in srgb, var(--terminal-bg) 80%, transparent);
	}
}
</style>
