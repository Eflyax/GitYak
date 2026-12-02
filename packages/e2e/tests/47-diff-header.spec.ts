import type {Page} from '@playwright/test';
import {test, expect} from '../fixtures/test';
import {byTestId, waitForRepoLoaded, waitForCommitRow, selectWorkingTree} from '../fixtures/ui';

async function openCommitFile(page: Page, subject: string): Promise<void> {
	await page.locator(`.commit-row__message:has-text("${subject}")`).first().click();
	await byTestId(page, 'changed-file').first().click();
	await byTestId(page, 'close-file-diff-btn').waitFor();
}

test('a new file offers staging but no history or blame, and moves to Staged when staged', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});
	repo.writeFile('brand-new.txt', 'hello\n');

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');
	await selectWorkingTree(page);
	await byTestId(page, 'unstaged-file').first().click();

	await expect(byTestId(page, 'stage-file-btn-diff')).toBeVisible();
	await expect(byTestId(page, 'toggle-history-btn')).toHaveCount(0);
	await expect(byTestId(page, 'toggle-blame-btn')).toHaveCount(0);
	await expect(byTestId(page, 'file-diff-areas')).toHaveCount(0);

	await byTestId(page, 'stage-file-btn-diff').click();

	// Still open, now as the staged change.
	await expect(byTestId(page, 'unstage-file-btn-diff')).toBeVisible();
	await expect(byTestId(page, 'stage-file-btn-diff')).toHaveCount(0);
	await expect(byTestId(page, 'staged-file').first()).toHaveClass(/staging-panel__file--active/);
});

test('a partly staged file switches between its unstaged and staged diff', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'notes.txt': 'one\n'});
	repo.writeFile('notes.txt', 'one\ntwo\n');
	repo.run('add notes.txt');
	repo.writeFile('notes.txt', 'one\ntwo\nthree\n');

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');
	await selectWorkingTree(page);
	await byTestId(page, 'unstaged-file').first().click();

	await expect(byTestId(page, 'file-diff-area-unstaged')).toHaveClass(/file-diff__tab--active/);
	await expect(byTestId(page, 'stage-file-btn-diff')).toBeVisible();

	await byTestId(page, 'file-diff-area-staged').click();

	await expect(byTestId(page, 'file-diff-area-staged')).toHaveClass(/file-diff__tab--active/);
	await expect(byTestId(page, 'unstage-file-btn-diff')).toBeVisible();
});

test('a file in a commit has no staging buttons, and blames as that commit left it', async ({page, repo, openRepo}) => {
	repo.commit('Add the parser', {'parser.ts': 'const a = 1;\n'});
	repo.run('rm -q parser.ts');
	repo.commit('Remove the parser');

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Remove the parser');
	await openCommitFile(page, 'Add the parser');

	await expect(byTestId(page, 'stage-file-btn-diff')).toHaveCount(0);
	await expect(byTestId(page, 'unstage-file-btn-diff')).toHaveCount(0);
	await expect(byTestId(page, 'file-diff-areas')).toHaveCount(0);

	// The file is gone from the working tree; blame still reads it from the commit.
	await byTestId(page, 'toggle-blame-btn').click();
	await expect(page.locator('.file-diff__blame-gutter').first()).toContainText('Test Author', {timeout: 10_000});

	await byTestId(page, 'toggle-history-btn').click();
	await expect(byTestId(page, 'file-history-entry').first()).toBeVisible();
});

test('line numbers and the one-column Git Diff view can be switched on and off', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'a.txt': 'one\n'});
	repo.commit('Change', {'a.txt': 'one\ntwo\n'});

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Change');
	await openCommitFile(page, 'Change');

	const diffEditor = page.locator('.monaco-diff-editor').first();
	const lineNumbers = page.locator('.file-diff__code .line-numbers');

	await expect(diffEditor).toHaveClass(/side-by-side/);
	await expect(lineNumbers.first()).toBeVisible();

	await byTestId(page, 'toggle-line-numbers-btn').click();
	await expect(lineNumbers).toHaveCount(0);
	await byTestId(page, 'toggle-line-numbers-btn').click();
	await expect(lineNumbers.first()).toBeVisible();

	await byTestId(page, 'file-diff-tab-gitDiff').click();
	await expect(diffEditor).not.toHaveClass(/side-by-side/);
	await byTestId(page, 'file-diff-tab-fileDiff').click();
	await expect(diffEditor).toHaveClass(/side-by-side/);
});
