import {execSync} from 'node:child_process';
import type {Page} from '@playwright/test';
import {test, expect} from '../fixtures/test';
import {byTestId, waitForRepoLoaded, waitForCommitRow} from '../fixtures/ui';

function sidebarLocalBranch(page: Page, name: string) {
	return page.locator('[test-id="branch-item-select"]:not(.branch-item--remote)', {
		has: page.locator('.branch-item__name', {hasText: new RegExp(`^${name}$`)}),
	});
}

function commitRow(page: Page, subject: string) {
	return page.locator('.commit-row', {has: page.locator('.commit-row__message', {hasText: new RegExp(`^${subject}$`)})});
}

test('clicking a branch in the sidebar selects its commit without checking it out', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});
	repo.run('branch feature');
	repo.commit('Master tip', {'m.txt': 'master\n'});

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');

	await sidebarLocalBranch(page, 'feature').click();

	await expect(commitRow(page, 'Initial')).toHaveClass(/commit-row--selected/);
	await expect(commitRow(page, 'Initial')).toHaveClass(/commit-row--flash/);
	await expect(sidebarLocalBranch(page, 'feature')).toHaveClass(/branch-item--selected/);
	await expect(sidebarLocalBranch(page, 'master')).not.toHaveClass(/branch-item--selected/);
	expect(repo.run('branch --show-current').trim()).toBe('master');

	// Selecting another commit in the history drops the mark in the sidebar.
	await commitRow(page, 'Master tip').click();
	await expect(sidebarLocalBranch(page, 'feature')).not.toHaveClass(/branch-item--selected/);
});

test('clicking a tag in the sidebar selects the commit it tags', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});
	// Annotated: the ref points at a tag object, which has to be peeled to the commit.
	repo.run('tag -a v1.0 -m "Release 1.0"');
	repo.commit('Later', {'l.txt': 'later\n'});

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');

	await byTestId(page, 'tags-header').click();
	const tagItem = byTestId(page, 'tag-item').filter({hasText: 'v1.0'});

	await tagItem.click();

	await expect(commitRow(page, 'Initial')).toHaveClass(/commit-row--selected/);
	await expect(tagItem).toHaveClass(/sidebar__tag-item--selected/);
});

test('a branch whose commit is past the loaded history is loaded and scrolled to', async ({page, repo, openRepo}) => {
	repo.commit('Oldest', {'README.md': '# repo\n'});
	repo.run('branch ancient');
	// More commits than one page (100, the smallest page size) so "Oldest" is not loaded yet.
	execSync('for i in $(seq 1 130); do git commit --allow-empty -q -m "filler $i"; done', {
		cwd: repo.path,
		shell: '/bin/sh',
		env: {
			...process.env,
			GIT_AUTHOR_NAME: 'Test Author',
			GIT_AUTHOR_EMAIL: 'test@example.com',
			GIT_COMMITTER_NAME: 'Test Author',
			GIT_COMMITTER_EMAIL: 'test@example.com',
		},
	});

	await page.addInitScript(() => {
		localStorage.setItem('git-yak:historySettings', JSON.stringify({pageSize: 100, maxCommits: 0}));
	});
	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'filler 130');
	await expect(commitRow(page, 'Oldest')).toHaveCount(0);

	await sidebarLocalBranch(page, 'ancient').click();

	const oldest = commitRow(page, 'Oldest');

	await expect(oldest).toHaveClass(/commit-row--selected/, {timeout: 10_000});
	await expect(oldest).toBeInViewport();
});

test('double-clicking a branch in the sidebar checks it out', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});
	repo.branch('other');

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');

	await sidebarLocalBranch(page, 'other').dblclick();

	await expect.poll(() => repo.run('branch --show-current').trim(), {timeout: 10_000})
		.toBe('other');
});
