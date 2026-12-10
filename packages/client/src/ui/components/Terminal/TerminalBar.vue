<template>
	<button
		type="button"
		test-id="terminal-bar"
		class="terminal-bar"
		title="Restore terminal (Ctrl+`)"
		@click="restore"
	>
		<Icon name="mdi-console" />
		<span>Terminal</span>
	</button>
</template>

<script setup lang="ts">
import Icon from '@/ui/components/Icon.vue';
import {useTerminal} from '@/composables/useTerminal';

const {restore} = useTerminal();
</script>

<style scoped lang="scss">
// The minimized terminal: one line under the center pane that keeps the shell alive and in sight.
.terminal-bar {
	display: flex;
	align-items: center;
	gap: 6px;
	width: 100%;
	height: 26px;
	padding: 0 12px;
	flex-shrink: 0;
	border: none;
	border-top: 1px solid $border;
	background-color: $bg-panel;
	color: $text-muted;
	font-size: 12px;
	cursor: pointer;

	svg {
		width: 15px;
		height: 15px;
	}

	&:hover {
		background-color: $bg-hover;
		color: $text-secondary;
	}

	&:focus-visible {
		outline: 2px solid $color-accent;
		outline-offset: -2px;
	}
}
</style>
