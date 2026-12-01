<template>
	<!-- The GitYak mark from public/favicon.svg without its tile: the outline alone, drawn in
	     the current text colour so the theme colours it. -->
	<svg
		class="gityak-logo"
		viewBox="221 221 582 582"
		fill="none"
		stroke="currentColor"
		stroke-width="32"
		stroke-linecap="round"
		aria-hidden="true"
	>
		<path d="M325.7 370.3 L364.7 427.9" />
		<path d="M698.3 370.3 L659.3 427.9" />
		<path d="M474.8 486.3 L549.2 486.3" />
		<path d="M434.6 550.0 L481.6 648.5" />
		<path d="M589.4 550.0 L542.4 648.5" />
		<circle
			cx="286.2"
			cy="311.8"
			r="51.3"
		/>
		<circle
			cx="737.8"
			cy="311.8"
			r="51.3"
		/>
		<circle
			cx="404.2"
			cy="486.3"
			r="51.3"
		/>
		<circle
			cx="619.8"
			cy="486.3"
			r="51.3"
		/>
		<circle
			cx="512.0"
			cy="712.2"
			r="51.3"
		/>
	</svg>
</template>

<style scoped lang="scss">
// The global `svg {fill}` rule would fill the circles; the mark is an outline only.
.gityak-logo {
	fill: none;
}
</style>
