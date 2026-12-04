// Picks a legible text colour for an arbitrary background, so chips tinted with a theme's lane
// colours stay readable whether the colour is dark (white ink) or light (dark ink). Pure maths on
// sRGB values, using the WCAG relative-luminance and contrast-ratio definitions.

export type TRgb = readonly [number, number, number];

/** Near-black and white inks the ref chips choose between. */
export const INK_LIGHT = '#ffffff';
export const INK_DARK = '#14171c';

function expandHex(hex: string): string {
	// #rgb -> #rrggbb
	return hex.length === 4
		? `#${hex[1]!}${hex[1]!}${hex[2]!}${hex[2]!}${hex[3]!}${hex[3]!}`
		: hex;
}

/**
 * Parses `#rgb`, `#rrggbb`, and `rgb()/rgba()` into 0–255 channels. Returns null for any other
 * form (named colours, hsl(), color-mix(), …) so the caller can fall back rather than guess.
 */
export function parseColor(css: string): TRgb | null {
	const value = css.trim().toLowerCase();

	const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value);

	if (hex) {
		const full = expandHex(`#${hex[1]!}`);

		return [
			parseInt(full.slice(1, 3), 16),
			parseInt(full.slice(3, 5), 16),
			parseInt(full.slice(5, 7), 16),
		];
	}

	const rgb = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/.exec(value);

	if (rgb) {
		const channels = [rgb[1]!, rgb[2]!, rgb[3]!].map(Number);

		if (channels.some(c => Number.isNaN(c))) return null;

		return [channels[0]!, channels[1]!, channels[2]!];
	}

	return null;
}

function toLinear(channel: number): number {
	const s = channel / 255;

	return s <= 0.039_28 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance (0 = black, 1 = white) of an sRGB colour. */
export function relativeLuminance([r, g, b]: TRgb): number {
	return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** WCAG contrast ratio (1–21) between two sRGB colours. */
export function contrastRatio(a: TRgb, b: TRgb): number {
	const la = relativeLuminance(a);
	const lb = relativeLuminance(b);
	const [hi, lo] = la >= lb ? [la, lb] : [lb, la];

	return (hi + 0.05) / (lo + 0.05);
}

/**
 * Mixes `rgb` with black keeping `percent`% of it — the JS equivalent of
 * `color-mix(in srgb, <rgb> <percent>%, black)`, which interpolates the sRGB-encoded channels.
 */
export function mixWithBlack(rgb: TRgb, percent: number): TRgb {
	const k = percent / 100;

	return [
		Math.round(rgb[0] * k),
		Math.round(rgb[1] * k),
		Math.round(rgb[2] * k),
	];
}

/** Of `light` and `dark`, the ink that reads most clearly on `bg` (higher WCAG contrast wins). */
export function readableInk(bg: TRgb, light: string = INK_LIGHT, dark: string = INK_DARK): string {
	const lightRgb = parseColor(light);
	const darkRgb = parseColor(dark);

	// Both constants parse; the guards only satisfy the type checker.
	if (!lightRgb || !darkRgb) return light;

	return contrastRatio(bg, lightRgb) >= contrastRatio(bg, darkRgb) ? light : dark;
}
