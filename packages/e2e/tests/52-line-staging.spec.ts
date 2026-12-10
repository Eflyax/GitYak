import {test, expect} from '../fixtures/test';
import {byTestId, waitForRepoLoaded, waitForCommitRow, selectWorkingTree} from '../fixtures/ui';

// Two edits close enough to share one hunk.
const BASE = Array.from({length: 12}, (_, i) => `line ${i + 1}`).join('\n') + '\n';
const EDITED = BASE
	.replace('line 3\n', 'line 3 CHANGED\n')
	.replace('line 7\n', 'line 7 CHANGED\n');

const glyph = (side: 'original' | 'modified', line: number): string => `.editor.${side} .file-diff__line-glyph--line-${line}`;

test('stage and unstage single lines from the gutter', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'file.txt': BASE});
	repo.writeFile('file.txt', EDITED);

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');
	await selectWorkingTree(page);

	await byTestId(page, 'unstaged-file').first().click();
	await expect(page.locator(glyph('modified', 3))).toBeVisible({timeout: 10_000});

	// Stage only the added line "+line 3 CHANGED".
	await page.locator(glyph('modified', 3)).click();
	await expect.poll(() => repo.run('diff --cached'), {timeout: 10_000}).toContain('+line 3 CHANGED');
	expect(repo.run('diff --cached')).not.toContain('-line 3');
	expect(repo.run('diff --cached')).not.toContain('line 7 CHANGED');
	expect(repo.run('diff')).toContain('line 7 CHANGED');

	// Stage the removed line "-line 3" from the left editor. Wait for the refreshed diff first:
	// the added line 3 is staged now, so its glyph is gone (4 glyphs -> 3).
	await expect(page.locator(glyph('modified', 3))).toHaveCount(0, {timeout: 10_000});
	await expect(page.locator('.file-diff__line-glyph')).toHaveCount(3, {timeout: 10_000});
	await expect(page.locator(glyph('original', 3))).toBeVisible({timeout: 10_000});
	await page.locator(glyph('original', 3)).click();
	await expect.poll(() => repo.run('diff --cached'), {timeout: 10_000}).toContain('-line 3\n');
	expect(repo.run('diff --cached')).toContain('+line 3 CHANGED');
	expect(repo.run('diff --cached')).not.toContain('line 7 CHANGED');

	// Unstage the added line from the Staged view.
	await byTestId(page, 'staged-file').first().click();
	const stagedLine = repo.run('show :0:file.txt').split('\n').indexOf('line 3 CHANGED') + 1;
	// Staged diff is "-line 3 / +line 3 CHANGED": exactly two unstage glyphs once loaded.
	await expect(page.locator('.file-diff__line-glyph--unstage')).toHaveCount(2, {timeout: 10_000});
	await expect(page.locator(glyph('modified', stagedLine))).toBeVisible({timeout: 10_000});
	await page.locator(glyph('modified', stagedLine)).click();
	await expect.poll(() => repo.run('diff --cached'), {timeout: 10_000}).not.toContain('+line 3 CHANGED');
	expect(repo.run('diff --cached')).toContain('-line 3\n');
});

test('the inline view has no line glyphs', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'file.txt': BASE});
	repo.writeFile('file.txt', EDITED);

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');
	await selectWorkingTree(page);

	await byTestId(page, 'unstaged-file').first().click();
	await expect(page.locator('.file-diff__line-glyph').first()).toBeVisible({timeout: 10_000});

	await byTestId(page, 'file-diff-tab-gitDiff').click();
	await expect(byTestId(page, 'hunk-stage-btn-0')).toBeVisible({timeout: 10_000});
	await expect(page.locator('.file-diff__line-glyph')).toHaveCount(0);

	await byTestId(page, 'file-diff-tab-fileDiff').click();
	await expect(page.locator('.file-diff__line-glyph').first()).toBeVisible({timeout: 10_000});
});

test('a new file has hunk buttons but no line glyphs', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'file.txt': BASE});
	repo.writeFile('new.txt', 'a\nb\nc\n');
	repo.run('add new.txt');

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');
	await selectWorkingTree(page);

	await byTestId(page, 'staged-file').first().click();
	await expect(byTestId(page, 'hunk-unstage-btn-0')).toBeVisible({timeout: 10_000});
	await expect(page.locator('.file-diff__line-glyph')).toHaveCount(0);
});
