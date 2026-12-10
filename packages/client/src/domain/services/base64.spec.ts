import {describe, it, expect} from 'vitest';
import {base64ToBytes, bytesToBase64} from './base64';

describe('base64', () => {
	it('round-trips arbitrary bytes', () => {
		const bytes = new Uint8Array([0, 255, 195, 169]);

		expect(Array.from(base64ToBytes(bytesToBase64(bytes)))).toEqual([0, 255, 195, 169]);
	});
});
