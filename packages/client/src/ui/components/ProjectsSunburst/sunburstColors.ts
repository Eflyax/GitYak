/**
 * The hues of the sunburst's first ring, in a fixed order checked for colour-blind separation
 * between neighbours. Each segment is mixed with the theme's surface (see ProjectsSunburst), so
 * the same hues work on light and dark themes with the theme's own text on top.
 */
export const SUNBURST_HUES = [
	'#3987e5',
	'#d95926',
	'#199e70',
	'#c98500',
	'#d55181',
	'#008300',
	'#9085e9',
	'#e66767',
] as const;

/** Past the eighth group, and for projects without a readable remote: no hue of their own. */
export const SUNBURST_NEUTRAL = 'var(--text-muted, #9ca3af)';
