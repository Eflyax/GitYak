import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Page} from '@playwright/test';
import {test, expect} from '../fixtures/test';
import {byTestId} from '../fixtures/ui';

function input(page: Page, id: string) {
	return byTestId(page, id).locator('input');
}

function initRepo(path: string): void {
	mkdirSync(path, {recursive: true});
	spawnSync('git', ['init', '-q', path]);
}

// A projects folder: two repositories side by side, one a level deeper, one inside a
// dependency folder, and a plain folder - realpath'd, as the server reports paths (macOS /private).
function projectsFolder(): string {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'gityak-e2e-scan-')));

	initRepo(join(root, 'alpha'));
	initRepo(join(root, 'beta'));
	initRepo(join(root, 'clients', 'gamma'));
	initRepo(join(root, 'node_modules', 'some-package'));
	mkdirSync(join(root, 'notes'));
	writeFileSync(join(root, 'notes', 'todo.txt'), 'nothing here\n');

	return root;
}

async function startWith(page: Page, projects: Array<{id: string; alias: string; path: string}>): Promise<void> {
	await page.addInitScript(list => {
		if (sessionStorage.getItem('e2e:seeded')) return;

		sessionStorage.setItem('e2e:seeded', '1');
		localStorage.setItem('git-yak:projects', JSON.stringify(list.map((p, order) => ({
			...p, server: 'localhost', port: 3000, serverType: 'bun', order, dateCreated: 0, dateLastOpen: 0,
		}))));
		localStorage.removeItem('git-yak:lastProjectId');
	}, projects);
	await page.goto('/');
	await expect(byTestId(page, 'project-manager')).toBeVisible();
}

function storedPaths(page: Page): Promise<Array<string>> {
	return page.evaluate(() => (JSON.parse(localStorage.getItem('git-yak:projects') ?? '[]') as Array<{path: string}>).map(p => p.path));
}

async function scan(page: Page, folder: string): Promise<void> {
	await byTestId(page, 'repo-action-scan').click();
	await input(page, 'scan-folder-input').fill(folder);
	await byTestId(page, 'repo-action-submit').click();
	await expect(byTestId(page, 'scan-results')).toBeVisible();
}

test('Scan finds every repository in a folder, all ticked, and adds the ones left ticked', async ({page}) => {
	const root = projectsFolder();

	try {
		await startWith(page, []);
		await scan(page, root);

		const results = byTestId(page, 'scan-result');

		// Not the one inside node_modules, nor the plain folder.
		await expect(results).toHaveCount(3);
		await expect(results.nth(0)).toContainText('alpha');
		await expect(results.nth(1)).toContainText('beta');
		await expect(results.nth(2)).toContainText('clients/gamma');
		await expect(byTestId(page, 'scan-add-btn')).toHaveText('Add 3 projects');

		await results.nth(1).locator('.n-checkbox').click();
		await expect(byTestId(page, 'scan-add-btn')).toHaveText('Add 2 projects');
		await byTestId(page, 'scan-add-btn').click();

		await expect.poll(() => storedPaths(page)).toEqual([join(root, 'alpha'), join(root, 'clients', 'gamma')]);
		// The first one added is shown. None is opened, so none goes ahead of opened projects in Recent.
		await expect(input(page, 'alias-input')).toHaveValue('alpha');
		expect(await page.evaluate(() => (JSON.parse(localStorage.getItem('git-yak:projects') ?? '[]') as Array<{dateLastOpen: number}>)
			.map(p => p.dateLastOpen))).toEqual([0, 0]);
	}
	finally {
		rmSync(root, {recursive: true, force: true});
	}
});

test('a repository already in the list is shown but not added again', async ({page}) => {
	const root = projectsFolder();

	try {
		await startWith(page, [{id: 'alpha', alias: 'alpha', path: join(root, 'alpha')}]);
		await scan(page, root);

		const known = byTestId(page, 'scan-result').filter({hasText: 'Already added'});

		await expect(known).toHaveCount(1);
		await expect(known).toContainText('alpha');
		await expect(byTestId(page, 'scan-summary')).toContainText('1 already added');
		await expect(byTestId(page, 'scan-add-btn')).toHaveText('Add 2 projects');

		await byTestId(page, 'scan-add-btn').click();
		await expect.poll(() => storedPaths(page)).toEqual([
			join(root, 'alpha'),
			join(root, 'beta'),
			join(root, 'clients', 'gamma'),
		]);
	}
	finally {
		rmSync(root, {recursive: true, force: true});
	}
});

test('the depth limit and an empty result are reported', async ({page}) => {
	const root = projectsFolder();

	try {
		await startWith(page, []);
		await byTestId(page, 'repo-action-scan').click();
		await input(page, 'scan-folder-input').fill(join(root, 'notes'));
		await byTestId(page, 'repo-action-submit').click();
		await expect(byTestId(page, 'scan-summary')).toContainText('No git repositories found');
		await expect(byTestId(page, 'scan-add-btn')).toBeDisabled();

		// Back to the form, one level only: the deeper repository is not reached.
		await byTestId(page, 'repo-action-cancel').click();
		await input(page, 'scan-folder-input').fill(root);
		await input(page, 'scan-depth-input').fill('1');
		await byTestId(page, 'repo-action-submit').click();
		await expect(byTestId(page, 'scan-result')).toHaveCount(2);
	}
	finally {
		rmSync(root, {recursive: true, force: true});
	}
});

test('a folder that does not exist shows the error', async ({page}) => {
	await startWith(page, []);
	await byTestId(page, 'repo-action-scan').click();
	await input(page, 'scan-folder-input').fill('/no/such/folder/for/gityak');
	await byTestId(page, 'repo-action-submit').click();
	await expect(byTestId(page, 'repo-action-error')).toContainText('no such file');
});
