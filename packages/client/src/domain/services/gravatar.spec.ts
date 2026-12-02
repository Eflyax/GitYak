import {describe, expect, it} from 'vitest';
import {gravatarUrl, normalizeEmail} from './gravatar';

describe('gravatar', () => {
	it('normalizes an address the way Gravatar hashes it', () => {
		expect(normalizeEmail('  Test@Example.COM ')).toBe('test@example.com');
	});

	it('builds the URL from the SHA-256 of the normalized address, with no fallback picture', async () => {
		const url = 'https://gravatar.com/avatar/973dfe463ec85785f5f95af5ba3906eedb2d931c24e69824a89ea65dba4e813b?s=64&d=404';

		expect(await gravatarUrl('test@example.com')).toBe(url);
		expect(await gravatarUrl(' TEST@example.com')).toBe(url);
	});
});
