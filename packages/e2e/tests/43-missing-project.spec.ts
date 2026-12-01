import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Page} from '@playwright/test';
import {test, expect} from '../fixtures/test';
import {createTempRepo} from '../fixtures/repo';
import {byTestId, waitForRepoLoaded, waitForCommitRow} from '../fixtures/ui';

interface ISeedProject {
	id: string;
	alias: string;
	path: string;
}

// Projects as the app stores them, all on This PC; the first is the one open on startup.
async function seedProjects(page: Page, projects: Array<ISeedProject>): Promise<void> {
	await page.addInitScript(list => {
		localStorage.setItem('git-yak:projects', JSON.stringify(list.map((p, order) => ({
			...p,
			server: 'localhost',
			port: 3000,
			serverType: 'bun',
			order,
			dateCreated: 0,
			dateLastOpen: 0,
		}))));
		localStorage.setItem('git-yak:lastProjectId', list[0]!.id);
	}, projects);

	await page.goto('/');
}

function storedProjects(page: Page): Promise<Array<{id: string; path: string}>> {
	return page.evaluate(() => JSON.parse(localStorage.getItem('git-yak:projects') ?? '[]') as Array<{id: string; path: string}>);
}

function deletedPath(): string {
	const gone = createTempRepo();

	gone.cleanup();

	return gone.path;
}

test('a project whose folder is gone asks what to do, and Keep leaves it as it is', async ({page}) => {
	const gonePath = deletedPath();

	await seedProjects(page, [{id: 'stale', alias: 'Stale Project', path: gonePath}]);

	await expect(byTestId(page, 'missing-project-dialog')).toBeVisible();
	await expect(byTestId(page, 'missing-project-dialog')).toContainText('Stale Project');
	await expect(byTestId(page, 'missing-project-path')).toHaveText(gonePath);

	await byTestId(page, 'missing-project-keep-btn').click();

	await expect(byTestId(page, 'missing-project-dialog')).toHaveCount(0);
	expect((await storedProjects(page)).map(p => p.path)).toEqual([gonePath]);
});

test('Remove takes the project out of GitYak', async ({page}) => {
	await seedProjects(page, [{id: 'stale', alias: 'Stale Project', path: deletedPath()}]);

	await byTestId(page, 'missing-project-remove-btn').click();

	await expect(byTestId(page, 'missing-project-dialog')).toHaveCount(0);
	expect(await storedProjects(page)).toEqual([]);
	await expect(byTestId(page, 'project-btn')).toHaveCount(0);
});

test('Locate folder points the project at the chosen repository and opens it', async ({page}) => {
	const moved = createTempRepo();

	try {
		moved.commit('Commit in the moved repo', {'README.md': '# moved\n'});

		// The browser starts at the nearest folder that still exists - here the repository.
		await seedProjects(page, [{id: 'stale', alias: 'Stale Project', path: join(moved.path, 'gone')}]);

		await byTestId(page, 'missing-project-locate-btn').click();
		await expect(page.locator('.file-browser .current-path')).toHaveText(moved.path);
		await byTestId(page, 'select-folder-btn').click();

		await waitForRepoLoaded(page);
		await waitForCommitRow(page, 'Commit in the moved repo');
		await expect(byTestId(page, 'missing-project-dialog')).toHaveCount(0);
		expect((await storedProjects(page))[0]?.path).toBe(realpathSync(moved.path));
	}
	finally {
		moved.cleanup();
	}
});

test('Locate folder refuses a folder that is not a repository', async ({page}) => {
	const plain = mkdtempSync(join(tmpdir(), 'gityak-e2e-plain-'));

	try {
		await seedProjects(page, [{id: 'stale', alias: 'Stale Project', path: join(plain, 'gone')}]);

		await byTestId(page, 'missing-project-locate-btn').click();
		await expect(page.locator('.file-browser .current-path')).toHaveText(plain);
		await byTestId(page, 'select-folder-btn').click();

		await expect(byTestId(page, 'missing-project-error')).toContainText('is not a git repository');
		await expect(byTestId(page, 'missing-project-dialog')).toBeVisible();
		expect((await storedProjects(page))[0]?.path).toBe(join(plain, 'gone'));
	}
	finally {
		rmSync(plain, {recursive: true, force: true});
	}
});

test('opening a missing project from the rail keeps the open project', async ({page, repo}) => {
	repo.commit('Commit in the open project', {'a.txt': 'a\n'});

	await seedProjects(page, [
		{id: 'open', alias: 'Open Project', path: repo.path},
		{id: 'stale', alias: 'Stale Project', path: deletedPath()},
	]);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Commit in the open project');

	await byTestId(page, 'project-btn').nth(1).click();

	await expect(byTestId(page, 'missing-project-dialog')).toBeVisible();
	await byTestId(page, 'missing-project-keep-btn').click();

	await waitForCommitRow(page, 'Commit in the open project');
	await expect(byTestId(page, 'project-btn').nth(0)).toHaveClass(/project-btn--active/);
	expect(await page.evaluate(() => localStorage.getItem('git-yak:lastProjectId'))).toBe('open');
});
