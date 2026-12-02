<template>
	<n-modal
		v-model:show="visible"
		preset="card"
		title="Projects by remote"
		class="projects-sunburst-modal"
		style="width: min(980px, 94vw);"
	>
		<div
			test-id="projects-sunburst"
			class="projects-sunburst"
		>
			<div
				v-if="!projects.length"
				test-id="sunburst-empty"
				class="projects-sunburst__empty"
			>
				No projects yet
			</div>

			<template v-else>
				<div
					ref="chartEl"
					class="projects-sunburst__chart"
					@mouseleave="hoveredKey = null"
				>
					<svg
						:viewBox="`${-SIZE / 2 - MARGIN} ${-SIZE / 2 - MARGIN} ${SIZE + MARGIN * 2} ${SIZE + MARGIN * 2}`"
						role="img"
						:aria-label="`Sunburst of ${focus.value} projects by remote path`"
					>
						<g
							v-for="arc in arcs"
							:key="arc.node.key"
							test-id="sunburst-arc"
							:data-key="arc.node.key"
							class="projects-sunburst__arc"
							:class="{'projects-sunburst__arc--hovered': isHighlighted(arc.node)}"
							@mousemove="onHover($event, arc.node)"
							@click="choose(arc.node)"
						>
							<path
								:d="arcPath(arc.a0, arc.a1, ringInner(arc.depth), ringOuter(arc.depth))"
								:style="{fill: fillOf(arc)}"
							/>
							<text
								v-if="labelOf(arc)"
								:transform="labelTransform(arc)"
								class="projects-sunburst__label"
							>{{ labelOf(arc) }}</text>
						</g>

						<g
							test-id="sunburst-center"
							class="projects-sunburst__center"
							:class="{'projects-sunburst__center--up': focus.parent}"
							@click="zoomOut"
						>
							<circle :r="HOLE - GAP" />
							<text
								y="-6"
								class="projects-sunburst__center-name"
							>{{ truncate(focus.name, 16) }}</text>
							<text
								y="14"
								class="projects-sunburst__center-count"
							>{{ countLabel(focus.value) }}</text>
						</g>
					</svg>

					<div
						v-if="hovered && tooltipAt"
						test-id="sunburst-tooltip"
						class="projects-sunburst__tooltip"
						:style="{left: `${tooltipAt.x}px`, top: `${tooltipAt.y}px`}"
					>
						<div class="projects-sunburst__tooltip-title">
							{{ nodePath(hovered).map(n => n.name).join(' / ') }}
						</div>
						<template v-if="hovered.project">
							<div class="projects-sunburst__tooltip-line">
								{{ projectById(hovered.project.id)?.path }}
							</div>
							<div
								v-if="remotes.get(hovered.project.id)"
								class="projects-sunburst__tooltip-line"
							>
								{{ remotes.get(hovered.project.id) }}
							</div>
							<div class="projects-sunburst__tooltip-hint">
								Click to open
							</div>
						</template>
						<div
							v-else
							class="projects-sunburst__tooltip-line"
						>
							{{ countLabel(hovered.value) }} · click to zoom in
						</div>
					</div>
				</div>

				<aside class="projects-sunburst__side">
					<nav class="projects-sunburst__crumbs">
						<button
							v-for="node in crumbs"
							:key="node.key"
							test-id="sunburst-crumb"
							type="button"
							class="projects-sunburst__crumb"
							:disabled="node === focus"
							@click="focusKey = node.key"
						>
							{{ node.name }}
						</button>
					</nav>

					<ul
						test-id="sunburst-list"
						class="projects-sunburst__list"
					>
						<li
							v-for="child in focus.children"
							:key="child.key"
						>
							<button
								test-id="sunburst-item"
								:data-key="child.key"
								type="button"
								class="projects-sunburst__item"
								:class="{'projects-sunburst__item--hovered': isHighlighted(child)}"
								@mouseenter="hoveredKey = child.key; tooltipAt = null"
								@mouseleave="hoveredKey = null"
								@click="choose(child)"
							>
								<span
									class="projects-sunburst__swatch"
									:style="{background: hueOf(child)}"
								/>
								<span class="projects-sunburst__item-name">{{ child.name }}</span>
								<Icon
									v-if="child.project"
									name="mdi-open-in-app"
									class="projects-sunburst__item-icon"
								/>
								<span
									v-else
									class="projects-sunburst__item-count"
								>{{ child.value }}</span>
							</button>
						</li>
					</ul>

					<div
						test-id="sunburst-status"
						class="projects-sunburst__status"
					>
						<template v-if="loading">
							<n-spin :size="12" />
							Reading remotes… {{ done }} / {{ total }}
						</template>
						<template v-else>
							<span>Rings: the path of each project's remote.</span>
							<n-button
								test-id="sunburst-refresh"
								size="tiny"
								quaternary
								@click="refresh(projects)"
							>
								<template #icon>
									<Icon name="mdi-refresh" />
								</template>
								Refresh
							</n-button>
						</template>
					</div>
				</aside>
			</template>
		</div>
	</n-modal>
</template>

<script setup lang="ts">
import {computed, ref, watch} from 'vue';
import {NButton, NModal, NSpin} from 'naive-ui';
import {useProject} from '@/composables/useProject';
import {useProjectManager} from '@/composables/useProjectManager';
import {useProjectRemotes} from '@/composables/useProjectRemotes';
import {useProjectsSunburst} from '@/composables/useProjectsSunburst';
import type {IProject} from '@/domain';
import {
	arcPath,
	buildSunburstTree,
	findNode,
	layoutSunburst,
	NO_REMOTE,
	nodePath,
	topAncestor,
	treeDepth,
	UNKNOWN_REMOTE,
} from '@/domain/services/projectSunburst';
import type {ISunburstArc, ISunburstNode} from '@/domain/services/projectSunburst';
import Icon from '@/ui/components/Icon.vue';
import {SUNBURST_HUES, SUNBURST_NEUTRAL} from './sunburstColors';

const SIZE = 520;
// Room for the outline of the outer ring.
const MARGIN = 2;
const HOLE = 64;
// The surface-coloured gap between segments, drawn as their outline.
const GAP = 2;
const MAX_RINGS = 5;
// Roughly the width of a character of the 11px label font.
const CHAR_WIDTH = 6.4;

const {visible} = useProjectsSunburst();
const {projects} = useProject();
const {openFromRail} = useProjectManager();
const {remotes, loading, done, total, refresh} = useProjectRemotes();

const focusKey = ref('');
const hoveredKey = ref<string | null>(null);
const tooltipAt = ref<{x: number; y: number} | null>(null);
const chartEl = ref<HTMLElement | null>(null);

// Every time it is shown: what was read before at once, brought up to date in the background.
watch(visible, shown => {
	if (!shown) return;

	focusKey.value = '';
	hoveredKey.value = null;
	void refresh(projects.value);
});

const tree = computed(() => buildSunburstTree(projects.value.map(p => ({
	project: {id: p.id, alias: p.alias},
	remoteUrl: remotes.has(p.id) ? remotes.get(p.id) : undefined,
}))));

// A focus that has gone (its projects moved as remotes were read) falls back to the top.
const focus = computed(() => findNode(tree.value, focusKey.value) ?? tree.value);
const crumbs = computed(() => [tree.value, ...nodePath(focus.value)]);
const rings = computed(() => Math.max(1, Math.min(MAX_RINGS, treeDepth(focus.value))));
const ringWidth = computed(() => (SIZE / 2 - HOLE) / rings.value);
const arcs = computed(() => layoutSunburst(focus.value, rings.value));

const hovered = computed(() => hoveredKey.value ? findNode(tree.value, hoveredKey.value) : null);

// Hues go to the groups of the whole tree, largest first, so zooming in never repaints one.
const hues = computed(() => {
	const map = new Map<string, string>();
	const coloured = tree.value.children.filter(c => c.name !== NO_REMOTE && c.name !== UNKNOWN_REMOTE);

	coloured.slice(0, SUNBURST_HUES.length).forEach((c, i) => map.set(c.key, SUNBURST_HUES[i]!));

	return map;
});

function hueOf(node: ISunburstNode): string {
	return hues.value.get(topAncestor(node).key) ?? SUNBURST_NEUTRAL;
}

function ringInner(depth: number): number {
	return HOLE + (depth - 1) * ringWidth.value;
}

function ringOuter(depth: number): number {
	return HOLE + depth * ringWidth.value;
}

function isHighlighted(node: ISunburstNode): boolean {
	const key = hoveredKey.value;

	return !!key && (key === node.key || key.startsWith(`${node.key}/`));
}

// Inner rings strong, outer ones lighter: the depth reads at a glance, the hue stays the group's.
function fillOf(arc: ISunburstArc): string {
	const strength = isHighlighted(arc.node) ? 92 : Math.max(38, 78 - (arc.depth - 1) * 12);

	return `color-mix(in srgb, ${hueOf(arc.node)} ${strength}%, var(--bg-section, #1a1d21))`;
}

function truncate(text: string, chars: number): string {
	return text.length > chars ? `${text.slice(0, Math.max(1, chars - 1))}…` : text;
}

// Labels run along the radius, so the ring's width bounds their length; segments too thin for
// a line of text go without (the tooltip and the list name them).
function labelOf(arc: ISunburstArc): string {
	const middle = (ringInner(arc.depth) + ringOuter(arc.depth)) / 2;

	if ((arc.a1 - arc.a0) * middle < 13) return '';

	const chars = Math.floor((ringWidth.value - 10) / CHAR_WIDTH);

	return chars < 3 ? '' : truncate(arc.node.name, chars);
}

function labelTransform(arc: ISunburstArc): string {
	const angle = (arc.a0 + arc.a1) / 2;
	const middle = (ringInner(arc.depth) + ringOuter(arc.depth)) / 2;
	const degrees = angle * 180 / Math.PI - 90;
	// On the left half the text would read upside down.
	const flip = angle > Math.PI ? ' rotate(180)' : '';

	return `rotate(${degrees.toFixed(2)}) translate(${middle.toFixed(2)},0)${flip}`;
}

function countLabel(count: number): string {
	return `${count} ${count === 1 ? 'project' : 'projects'}`;
}

function projectById(id: string): IProject | undefined {
	return projects.value.find(p => p.id === id);
}

function onHover(event: MouseEvent, node: ISunburstNode): void {
	const box = chartEl.value?.getBoundingClientRect();

	hoveredKey.value = node.key;
	tooltipAt.value = box ? {x: event.clientX - box.left + 14, y: event.clientY - box.top + 14} : null;
}

function choose(node: ISunburstNode): void {
	if (node.project) {
		const project = projectById(node.project.id);

		if (!project) return;

		visible.value = false;
		void openFromRail(project);

		return;
	}

	focusKey.value = node.key;
	hoveredKey.value = null;
}

function zoomOut(): void {
	const parent = focus.value.parent;

	if (parent) focusKey.value = parent.key;
}
</script>

<style scoped lang="scss">
.projects-sunburst {
	display: flex;
	gap: 20px;
	min-height: 0;

	&__empty {
		flex: 1;
		padding: 48px 0;
		text-align: center;
		color: $text-dim;
	}

	&__chart {
		position: relative;
		flex: 0 0 auto;
		width: min(520px, 60vw);
		aspect-ratio: 1;

		svg {
			display: block;
			width: 100%;
			height: 100%;
		}
	}

	&__arc {
		cursor: pointer;

		path {
			stroke: $bg-section;
			stroke-width: 2px;
			transition: fill 0.12s;
		}
	}

	&__label {
		fill: $text-primary;
		font-size: 11px;
		text-anchor: middle;
		dominant-baseline: central;
		pointer-events: none;
	}

	&__center {
		circle {
			fill: $bg-section;
			stroke: $border;
		}

		text {
			fill: $text-primary;
			text-anchor: middle;
			pointer-events: none;
		}

		&--up {
			cursor: zoom-out;

			&:hover circle {
				fill: $bg-button-hover;
			}
		}
	}

	&__center-name {
		font-size: 14px;
		font-weight: 600;
	}

	&__center-count {
		font-size: 11px;
		fill: $text-muted !important;
	}

	&__tooltip {
		position: absolute;
		z-index: 1;
		max-width: 320px;
		padding: 8px 10px;
		border: 1px solid $border-strong;
		border-radius: 6px;
		background: $bg-app;
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3);
		pointer-events: none;
	}

	&__tooltip-title {
		font-size: 12px;
		font-weight: 600;
		color: $text-primary;
		word-break: break-all;
	}

	&__tooltip-line {
		margin-top: 2px;
		font-size: 11px;
		color: $text-muted;
		word-break: break-all;
	}

	&__tooltip-hint {
		margin-top: 4px;
		font-size: 11px;
		color: $text-dim;
	}

	&__side {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		max-height: min(520px, 60vw);
	}

	&__crumbs {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px;
		margin-bottom: 8px;
	}

	&__crumb {
		padding: 2px 6px;
		border: none;
		border-radius: 4px;
		background: none;
		color: $color-accent;
		font: inherit;
		font-size: 13px;
		cursor: pointer;

		&:hover:not(:disabled) {
			background: $bg-button-hover;
		}

		&:disabled {
			color: $text-primary;
			font-weight: 600;
			cursor: default;
		}

		& + &::before {
			content: '/';
			margin-right: 8px;
			color: $text-dim;
			font-weight: 400;
		}
	}

	&__list {
		flex: 1;
		min-height: 0;
		margin: 0;
		padding: 0;
		overflow-y: auto;
		list-style: none;
	}

	&__item {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		padding: 5px 8px;
		border: none;
		border-radius: 4px;
		background: none;
		color: $text-primary;
		font: inherit;
		font-size: 13px;
		text-align: left;
		cursor: pointer;

		&--hovered,
		&:hover,
		&:focus-visible {
			background: $bg-button-hover;
		}
	}

	&__swatch {
		flex-shrink: 0;
		width: 10px;
		height: 10px;
		border-radius: 3px;
	}

	&__item-name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	&__item-count {
		color: $text-muted;
		font-size: 12px;
		font-variant-numeric: tabular-nums;
	}

	&__item-icon {
		width: 14px;
		height: 14px;
		fill: $text-dim;
	}

	&__status {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-top: 10px;
		padding-top: 8px;
		border-top: 1px solid $border;
		font-size: 11px;
		color: $text-dim;
	}
}
</style>
