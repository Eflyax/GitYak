import {test, expect} from '../fixtures/test';
import {byTestId, waitForRepoLoaded, waitForCommitRow} from '../fixtures/ui';

test('ArrowRight moves from the commit list into the commit\'s files and ArrowLeft back', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});
	repo.commit('Two files', {'a.txt': 'a\n', 'b.txt': 'b\n'});

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Two files');

	await page.locator('.commit-row__message:has-text("Initial")').first().click();
	await page.keyboard.press('ArrowUp');
	await expect(page.locator('.commit-row', {hasText: 'Two files'})).toHaveClass(/commit-row--selected/);

	await page.keyboard.press('ArrowRight');

	const files = byTestId(page, 'changed-file');

	await expect(files.nth(0)).toHaveClass(/changed-file--active/);
	await expect(byTestId(page, 'close-file-diff-btn')).toBeVisible();

	// Up and down now walk the files, not the commits.
	await page.keyboard.press('ArrowDown');
	await expect(files.nth(1)).toHaveClass(/changed-file--active/);

	await page.keyboard.press('ArrowLeft');
	await expect(byTestId(page, 'close-file-diff-btn')).toHaveCount(0);
	await waitForCommitRow(page, 'Two files');

	// Back in on the same commit, the file opened last is where the keys land.
	await page.keyboard.press('ArrowRight');
	await expect(files.nth(1)).toHaveClass(/changed-file--active/);

	await page.keyboard.press('ArrowLeft');
	await waitForCommitRow(page, 'Two files');

	// Up and down drive the commits again.
	await page.keyboard.press('ArrowDown');
	await expect(page.locator('.commit-row', {hasText: 'Initial'})).toHaveClass(/commit-row--selected/);
});

test('ArrowRight on the working tree moves into the staging panel', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});
	repo.writeFile('changed.txt', 'change\n');

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');

	await byTestId(page, 'commit-row-working-tree').click();
	await page.keyboard.press('ArrowRight');

	await expect(byTestId(page, 'unstaged-file').first()).toHaveClass(/staging-panel__file--active/);
	await expect(byTestId(page, 'close-file-diff-btn')).toBeVisible();

	await page.keyboard.press('ArrowLeft');
	await expect(byTestId(page, 'close-file-diff-btn')).toHaveCount(0);
});
