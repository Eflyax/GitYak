import {describe, it, expect} from 'vitest';
import {
	parseColor,
	relativeLuminance,
	contrastRatio,
	mixWithBlack,
	readableInk,
	INK_LIGHT,
	INK_DARK,
} from './contrast';

describe('parseColor', () => {
	it('parses #rrggbb', () => {
		expect(parseColor('#3b82f6')).toEqual([59, 130, 246]);
	});

	it('parses shorthand #rgb', () => {
		expect(parseColor('#fff')).toEqual([255, 255, 255]);
		expect(parseColor('#abc')).toEqual([170, 187, 204]);
	});

	it('parses rgb()/rgba() with commas or spaces', () => {
		expect(parseColor('rgb(10, 20, 30)')).toEqual([10, 20, 30]);
		expect(parseColor('rgba(10 20 30 / 0.5)')).toEqual([10, 20, 30]);
	});

	it('is case- and whitespace-insensitive', () => {
		expect(parseColor('  #F7F057 ')).toEqual([247, 240, 87]);
	});

	it('returns null for forms it does not understand', () => {
		expect(parseColor('red')).toBeNull();
		expect(parseColor('hsl(200 50% 50%)')).toBeNull();
		expect(parseColor('color-mix(in srgb, #fff 60%, black)')).toBeNull();
	});
});

describe('relativeLuminance', () => {
	it('is 0 for black and 1 for white', () => {
		expect(relativeLuminance([0, 0, 0])).toBe(0);
		expect(relativeLuminance([255, 255, 255])).toBeCloseTo(1, 5);
	});
});

describe('contrastRatio', () => {
	it('is 21:1 between black and white and symmetric', () => {
		expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 2);
		expect(contrastRatio([255, 255, 255], [0, 0, 0])).toBeCloseTo(21, 2);
	});

	it('is 1:1 for a colour against itself', () => {
		expect(contrastRatio([59, 130, 246], [59, 130, 246])).toBeCloseTo(1, 5);
	});
});

describe('mixWithBlack', () => {
	it('keeps the given share of each channel', () => {
		expect(mixWithBlack([250, 100, 50], 60)).toEqual([150, 60, 30]);
		expect(mixWithBlack([255, 255, 255], 100)).toEqual([255, 255, 255]);
		expect(mixWithBlack([255, 255, 255], 0)).toEqual([0, 0, 0]);
	});
});

describe('readableInk', () => {
	it('chooses dark ink on light backgrounds', () => {
		// Light theme lane colours where white text would vanish.
		expect(readableInk([247, 240, 87])).toBe(INK_DARK); // #f7f057 yellow
		expect(readableInk([202, 225, 172])).toBe(INK_DARK); // #cae1ac pale green
		expect(readableInk([255, 255, 255])).toBe(INK_DARK);
	});

	it('chooses light ink on dark backgrounds', () => {
		expect(readableInk([25, 100, 176])).toBe(INK_LIGHT); // #1964b0 blue
		expect(readableInk([0, 0, 0])).toBe(INK_LIGHT);
	});

	it('honours custom ink colours', () => {
		expect(readableInk([255, 255, 255], '#eee', '#222')).toBe('#222');
	});
});
