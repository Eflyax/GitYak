import {describe, expect, it} from 'vitest';
import {useCommands} from './useCommands';

describe('openPalette', () => {
	it('opens the palette and records a new request each time', () => {
		const {openPalette, closePalette, paletteOpen, paletteRequest} = useCommands();
		const seq = paletteRequest.value.seq;

		openPalette();
		expect(paletteOpen.value).toBe(true);
		expect(paletteRequest.value).toEqual({seq: seq + 1, commandId: null});

		// Already open: still a new request, so the palette can reset to the asked list.
		openPalette('open-repo');
		expect(paletteRequest.value).toEqual({seq: seq + 2, commandId: 'open-repo'});

		closePalette();
		expect(paletteOpen.value).toBe(false);
	});
});
