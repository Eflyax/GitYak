import {describe, expect, it} from 'vitest';
import {splitRefName} from './refName';

describe('splitRefName', () => {
	it('keeps a short name whole', () => {
		expect(splitRefName('main')).toEqual({lead: 'main', middle: '', tail: ''});
		expect(splitRefName('v1.2.3-a')).toEqual({lead: 'v1.2.3-a', middle: '', tail: ''});
	});

	it('splits a pre-release tag into parts that join back without anything between them', () => {
		const parts = splitRefName('1.1.0-rc.1');

		expect(parts).toEqual({lead: '1.', middle: '1.0', tail: '-rc.1'});
		expect(parts.lead + parts.middle + parts.tail).toBe('1.1.0-rc.1');
	});

	it('leaves the middle at least three characters on a name just over the limit', () => {
		expect(splitRefName('release-9')).toEqual({lead: 'r', middle: 'ele', tail: 'ase-9'});
	});

	it('keeps three leading characters on a long name', () => {
		expect(splitRefName('feature/very-long-branch')).toEqual({lead: 'fea', middle: 'ture/very-long-b', tail: 'ranch'});
	});

	it('never loses or repeats a character', () => {
		for (const name of ['abcdefghi', 'abcdefghij', 'abcdefghijk', 'origin/feature/x-y-z-1.2.3']) {
			const {lead, middle, tail} = splitRefName(name);

			expect(lead + middle + tail).toBe(name);
		}
	});
});
