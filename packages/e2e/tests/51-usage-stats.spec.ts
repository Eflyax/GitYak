import {test, expect} from '../fixtures/test';
import {byTestId, waitForCommitRow, waitForRepoLoaded} from '../fixtures/ui';

// The daily ping is the desktop app's alone (useUsageStats.ts): the browser flow neither asks
// nor sends, and Settings has no switch for it.
test('the browser flow sends no usage ping and shows no notice about it', async ({page, repo, openRepo}) => {
	const pings: Array<string> = [];

	await page.route('**/ping*', route => {
		pings.push(route.request().url());
		void route.fulfill({status: 204});
	});

	repo.commit('Initial', {'README.md': '# repo\n'});
	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');

	await expect(byTestId(page, 'usage-stats-notice')).toHaveCount(0);

	await page.keyboard.press('Meta+Shift+P');
	await byTestId(page, 'command-palette-item-open-settings').click();
	await page.getByText('About & Updates').click();
	await expect(byTestId(page, 'settings-about-section')).toBeVisible();
	await expect(byTestId(page, 'settings-usage-stats-switch')).toHaveCount(0);

	expect(pings).toEqual([]);
});
