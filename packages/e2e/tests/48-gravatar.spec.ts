import {createHash} from 'node:crypto';
import type {Page} from '@playwright/test';
import {test, expect} from '../fixtures/test';
import {byTestId, waitForRepoLoaded, waitForCommitRow} from '../fixtures/ui';

// A 1x1 PNG, standing in for a real picture.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function hashOf(email: string): string {
	return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

// Gravatar is never really asked: only the given addresses have a picture, any other gets 404.
async function fakeGravatar(page: Page, withPicture: Array<string>): Promise<Array<string>> {
	const requested: Array<string> = [];
	const hashes = new Set(withPicture.map(hashOf));

	await page.route('https://gravatar.com/avatar/**', route => {
		const hash = new URL(route.request().url()).pathname.split('/').pop()!;

		requested.push(hash);

		return hashes.has(hash)
			? route.fulfill({status: 200, contentType: 'image/png', body: PNG})
			: route.fulfill({status: 404, body: ''});
	});

	return requested;
}

async function setGravatar(page: Page, on: boolean): Promise<void> {
	await byTestId(page, 'settings').click();

	const toggle = byTestId(page, 'settings-gravatar-switch');

	if ((await toggle.getAttribute('class'))!.includes('n-switch--active') !== on) {
		await toggle.click();
	}

	await page.keyboard.press('Escape');
}

test('Gravatar pictures replace the initials once turned on, and only for authors who have one', async ({page, repo, openRepo}) => {
	const requested = await fakeGravatar(page, ['test@example.com']);

	repo.commit('By the test author', {'a.txt': 'a\n'});
	repo.run('commit --allow-empty -m "By someone without a picture" --author="No Picture <nobody@example.com>"');

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'By someone without a picture');

	// Off by default: nothing is sent to Gravatar.
	await expect(byTestId(page, 'graph-avatar')).toHaveCount(0);
	expect(requested).toEqual([]);

	await setGravatar(page, true);

	await expect(byTestId(page, 'graph-avatar')).toHaveCount(1);
	await page.locator('.commit-row__message:has-text("By the test author")').first().click();
	await expect(byTestId(page, 'commit-details-avatar')).toBeVisible();

	// The author without a picture keeps the initials.
	await page.locator('.commit-row__message:has-text("By someone without a picture")').first().click();
	await expect(byTestId(page, 'commit-details-avatar')).toHaveCount(0);
	await expect(page.locator('.commit-details__avatar')).toHaveText('N');

	await setGravatar(page, false);
	await expect(byTestId(page, 'graph-avatar')).toHaveCount(0);
});
