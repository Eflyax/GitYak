import {describe, it, expect} from 'vitest';
import {buildSearchArgs, parseHashQuery, isSearchQuery} from './commitSearch';

describe('buildSearchArgs', () => {
	it('produces no arguments for an empty query', () => {
		expect(buildSearchArgs('')).toEqual([]);
		expect(buildSearchArgs('   ')).toEqual([]);
	});

	it('searches commit messages case-insensitively by default', () => {
		expect(buildSearchArgs('fix login')).toEqual(['--regexp-ignore-case', '--grep=fix login']);
	});

	it('searches by author with the author: prefix', () => {
		expect(buildSearchArgs('author:jane')).toEqual(['--regexp-ignore-case', '--author=jane']);
	});

	it('searches the diff content with the content: prefix', () => {
		expect(buildSearchArgs('content:useState')).toEqual(['--regexp-ignore-case', '-SuseState']);
	});

	// A pathspec has to come last, after a `--` separator, or git reads it as a revision.
	it('limits the log to a path with the file: prefix', () => {
		expect(buildSearchArgs('file:src/app.ts')).toEqual(['--regexp-ignore-case', '--', 'src/app.ts']);
	});

	it('combines a message search with a path limit', () => {
		expect(buildSearchArgs('login file:src/auth.ts')).toEqual([
			'--regexp-ignore-case',
			'--grep=login',
			'--',
			'src/auth.ts',
		]);
	});

	it('combines an author and a message search', () => {
		expect(buildSearchArgs('author:jane login')).toEqual([
			'--regexp-ignore-case',
			'--author=jane',
			'--grep=login',
		]);
	});

	it('keeps the free text as one grep term rather than splitting it', () => {
		expect(buildSearchArgs('author:jane fix the login')).toContain('--grep=fix the login');
	});

	// The value is glued to its flag, so a leading dash can never be read as a flag of its
	// own - but a bare `-x` as free text would be, and git's arg allowlist refuses it.
	it('never emits a value as a separate argument that git could read as a flag', () => {
		for (const arg of buildSearchArgs('-x --exec=touch /tmp/x')) {
			expect(['--regexp-ignore-case', '--'].includes(arg) || arg.startsWith('--grep=')).toBe(true);
		}
	});

	it('ignores a prefix with an empty value', () => {
		expect(buildSearchArgs('author:')).toEqual([]);
		expect(buildSearchArgs('file:')).toEqual([]);
	});
});

describe('parseHashQuery', () => {
	it('auto-detects a bare 7+ hex-char token as a hash, lower-cased', () => {
		expect(parseHashQuery('1a2b3c4')).toBe('1a2b3c4');
		expect(parseHashQuery('ABCDEF0')).toBe('abcdef0');
		expect(parseHashQuery('  5f3a9c2d  ')).toBe('5f3a9c2d');
	});

	it('accepts a full 40-char hash', () => {
		const sha = 'a'.repeat(40);

		expect(parseHashQuery(sha)).toBe(sha);
	});

	it('accepts a short fragment (3+ chars) only with the explicit hash: prefix', () => {
		expect(parseHashQuery('hash:1a2b')).toBe('1a2b');
		expect(parseHashQuery('hash:a1b')).toBe('a1b');
		// Two chars is too short even with the prefix.
		expect(parseHashQuery('hash:a1')).toBeNull();
		// Too short to auto-detect on its own.
		expect(parseHashQuery('1a2b')).toBeNull();
	});

	it('is not a hash for non-hex, too-long, multi-word or prefixed queries', () => {
		expect(parseHashQuery('login')).toBeNull();
		expect(parseHashQuery('a'.repeat(41))).toBeNull();
		expect(parseHashQuery('1a2b3c4 extra')).toBeNull();
		expect(parseHashQuery('author:jane')).toBeNull();
		expect(parseHashQuery('')).toBeNull();
	});
});

describe('isSearchQuery', () => {
	it('is true for text, prefix and hash queries', () => {
		expect(isSearchQuery('login')).toBe(true);
		expect(isSearchQuery('author:jane')).toBe(true);
		expect(isSearchQuery('1a2b3c4')).toBe(true);
	});

	it('is false for an empty query or a prefix with no value', () => {
		expect(isSearchQuery('')).toBe(false);
		expect(isSearchQuery('   ')).toBe(false);
		expect(isSearchQuery('author:')).toBe(false);
	});
});
