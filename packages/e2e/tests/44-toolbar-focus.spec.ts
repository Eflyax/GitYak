import type {Page} from '@playwright/test';
import {test, expect} from '../fixtures/test';
import {createTempRepo, type ITempRepo} from '../fixtures/repo';
import {byTestId, waitForRepoLoaded, waitForCommitRow} from '../fixtures/ui';

// Two projects in storage before the app loads; the first is the one open on startup.
async function seedTwoProjects(page: Page, first: ITempRepo, second: ITempRepo): Promise<void> {
	await page.addInitScript(({firstPath, secondPath}: {firstPath: string; secondPath: string}) => {
		const project = (id: string, alias: string, path: string, order: number) => ({
			id, alias, path, server: 'localhost', port: 3000, serverType: 'bun', order, dateCreated: 0, dateLastOpen: 0,
		});

		localStorage.setItem('git-yak:projects', JSON.stringify([
			project('first', 'First Project', firstPath, 0),
			project('second', 'Second Project', secondPath, 1),
		]));
		localStorage.setItem('git-yak:lastProjectId', 'first');
	}, {firstPath: first.path, secondPath: second.path});

	await page.goto('/');
	await waitForRepoLoaded(page);
}

function focusedTestId(page: Page): Promise<string | null> {
	return page.evaluate(() => document.activeElement?.closest('[test-id]')?.getAttribute('test-id') ?? null);
}

test('a toolbar button clicked with the mouse does not keep the focus', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');

	await byTestId(page, 'toolbar-fetch-btn').click();
	expect(await focusedTestId(page)).not.toBe('toolbar-fetch-btn');

	await byTestId(page, 'activity-log').click();
	await expect(byTestId(page, 'activity-log-modal')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(byTestId(page, 'activity-log-modal')).toHaveCount(0);
	expect(await focusedTestId(page)).not.toBe('activity-log');
});

test('the New Branch dialog does not open again when another repository is picked in the palette', async ({page}) => {
	const first = createTempRepo();
	const second = createTempRepo();

	try {
		first.commit('Commit in first', {'a.txt': 'a\n'});
		second.commit('Commit in second', {'b.txt': 'b\n'});

		await seedTwoProjects(page, first, second);
		await waitForCommitRow(page, 'Commit in first');

		await byTestId(page, 'toolbar-branch-btn').click();
		await expect(byTestId(page, 'reference-name-input')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(byTestId(page, 'reference-name-input')).toHaveCount(0);
		expect(await focusedTestId(page)).not.toBe('toolbar-branch-btn');

		await page.keyboard.press('Meta+Shift+P');
		await expect(byTestId(page, 'command-palette')).toBeVisible();
		await byTestId(page, 'command-palette-item-open-repo').click();
		await byTestId(page, 'command-palette-subitem-second').waitFor();
		await page.keyboard.type('Second');
		await page.keyboard.press('Enter');

		await waitForCommitRow(page, 'Commit in second');
		await expect(byTestId(page, 'reference-name-input')).toHaveCount(0);
	}
	finally {
		first.cleanup();
		second.cleanup();
	}
});

test('Enter that picks a palette command does not press the button that had the focus', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');

	// Focused from the keyboard, the button keeps its focus after the dialog closes.
	await byTestId(page, 'toolbar-branch-btn').focus();
	await page.keyboard.press('Enter');
	await expect(byTestId(page, 'reference-name-input')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(byTestId(page, 'reference-name-input')).toHaveCount(0);

	await page.keyboard.press('Meta+Shift+P');
	await expect(byTestId(page, 'command-palette')).toBeVisible();
	await page.keyboard.type('Toggle repo tooltips');
	await page.keyboard.press('Enter');

	await expect(byTestId(page, 'command-palette')).toHaveCount(0);
	await page.waitForTimeout(500);
	await expect(byTestId(page, 'reference-name-input')).toHaveCount(0);
});

test('the toolbar shows the running version next to the log and settings buttons', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);

	const version = byTestId(page, 'app-version');

	await expect(version).toHaveText(/^v\d+\.\d+\.\d+/);

	// To the left of the Activity Log button. The update button needs the desktop app.
	const [versionBox, logBox] = await Promise.all([version.boundingBox(), byTestId(page, 'activity-log').boundingBox()]);

	expect(versionBox!.x + versionBox!.width).toBeLessThanOrEqual(logBox!.x);
	await expect(byTestId(page, 'toolbar-update-btn')).toHaveCount(0);
});
