import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test, expect} from '../fixtures/test';
import {byTestId, waitForRepoLoaded, waitForCommitRow, selectWorkingTree} from '../fixtures/ui';

// Two edits close enough to share one hunk.
const BASE = Array.from({length: 12}, (_, i) => `line ${i + 1}`).join('\n') + '\n';
const EDITED = BASE
	.replace('line 3\n', 'line 3 CHANGED\n')
	.replace('line 7\n', 'line 7 CHANGED\n');

const glyph = (side: 'original' | 'modified', line: number): string => `.editor.${side} .file-diff__line-glyph--line-${line}`;

/** Line staging only ever writes the index: the file on disk must stay byte for byte as edited. */
const workingCopy = (repoPath: string, file = 'file.txt'): string => readFileSync(join(repoPath, file), 'utf8');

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
	expect(workingCopy(repo.path)).toBe(EDITED);

	// Stage the removed line "-line 3" from the left editor. Wait for the refreshed diff first:
	// the added line 3 is staged now, so its glyph is gone (4 glyphs -> 3).
	await expect(page.locator(glyph('modified', 3))).toHaveCount(0, {timeout: 10_000});
	await expect(page.locator('.file-diff__line-glyph')).toHaveCount(3, {timeout: 10_000});
	await expect(page.locator(glyph('original', 3))).toBeVisible({timeout: 10_000});
	await page.locator(glyph('original', 3)).click();
	await expect.poll(() => repo.run('diff --cached'), {timeout: 10_000}).toContain('-line 3\n');
	expect(repo.run('diff --cached')).toContain('+line 3 CHANGED');
	expect(repo.run('diff --cached')).not.toContain('line 7 CHANGED');
	expect(workingCopy(repo.path)).toBe(EDITED);

	// Unstage the added line from the Staged view.
	await byTestId(page, 'staged-file').first().click();
	const stagedLine = repo.run('show :0:file.txt').split('\n').indexOf('line 3 CHANGED') + 1;
	// Staged diff is "-line 3 / +line 3 CHANGED": exactly two unstage glyphs once loaded.
	await expect(page.locator('.file-diff__line-glyph--unstage')).toHaveCount(2, {timeout: 10_000});
	await expect(page.locator(glyph('modified', stagedLine))).toBeVisible({timeout: 10_000});
	await page.locator(glyph('modified', stagedLine)).click();
	await expect.poll(() => repo.run('diff --cached'), {timeout: 10_000}).not.toContain('+line 3 CHANGED');
	expect(repo.run('diff --cached')).toContain('-line 3\n');
	expect(workingCopy(repo.path)).toBe(EDITED);
});

// Two identical blocks, neither at the top of the file (git anchors a hunk that starts at
// line 1): a stale copy of the single-line patch still applies - at the second block - so a
// repeated action shows up as a second X in the index.
const BLOCK = 'p\nq\na\nb\nc\nd\ne\nf\n';
const REPEATED = `h\n${BLOCK}m\n${BLOCK}t\n`;
const REPEATED_EDITED = `h\n${BLOCK.replace('c\n', 'c\nX\n')}m\n${BLOCK}t\n`;
const X_LINE = 7;

for (const [name, press] of [
	['a double click', 'dblclick'],
	['two quick clicks', 'clicks'],
] as const) {
	test(`${name} on a glyph stages the line once`, async ({page, repo, openRepo}) => {
		repo.commit('Initial', {'file.txt': REPEATED});
		repo.writeFile('file.txt', REPEATED_EDITED);

		await openRepo(page, repo.path);
		await waitForRepoLoaded(page);
		await waitForCommitRow(page, 'Initial');
		await selectWorkingTree(page);

		await byTestId(page, 'unstaged-file').first().click();
		await expect(page.locator(glyph('modified', X_LINE))).toBeVisible({timeout: 10_000});

		const
			box = (await page.locator(glyph('modified', X_LINE)).boundingBox())!,
			x = box.x + box.width / 2,
			y = box.y + box.height / 2;

		if (press === 'dblclick') {
			await page.mouse.dblclick(x, y);
		}
		else {
			// Separate presses (detail 1 each, so the double-click filter does not catch the
			// second one): it lands while the first apply is still running.
			await page.mouse.click(x, y);
			await page.mouse.click(x, y);
		}

		await expect.poll(() => repo.run('show :file.txt'), {timeout: 10_000}).toBe(REPEATED_EDITED);
		// Give a second, stale apply the time it would need to land.
		await page.waitForTimeout(1000);
		expect(repo.run('show :file.txt')).toBe(REPEATED_EDITED);
		expect(workingCopy(repo.path)).toBe(REPEATED_EDITED);
	});
}

test('a removed last line without a newline has no unstage glyph', async ({page, repo, openRepo}) => {
	// HEAD "line 1\nline 2" (no trailing newline), index "line 1\nline 2\nline 3\n": the
	// staged diff is "-line 2 / \ No newline / +line 2 / +line 3". Unstaging "-line 2" on its
	// own would glue the lines ("line 2line 2"), so it gets no glyph; the hunk button stays.
	repo.commit('Initial', {'file.txt': 'line 1\nline 2'});
	repo.writeFile('file.txt', 'line 1\nline 2\nline 3\n');
	repo.run('add file.txt');

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');
	await selectWorkingTree(page);

	await byTestId(page, 'staged-file').first().click();
	await expect(byTestId(page, 'hunk-unstage-btn-0')).toBeVisible({timeout: 10_000});
	await expect(page.locator('.file-diff__line-glyph--unstage')).toHaveCount(2, {timeout: 10_000});
	await expect(page.locator(glyph('original', 2))).toHaveCount(0);
	await expect(page.locator(glyph('modified', 2))).toBeVisible();
	await expect(page.locator(glyph('modified', 3))).toBeVisible();

	// The added lines can still be unstaged one by one.
	await page.locator(glyph('modified', 3)).click();
	await expect.poll(() => repo.run('show :file.txt'), {timeout: 10_000}).toBe('line 1\nline 2\n');
	expect(workingCopy(repo.path)).toBe('line 1\nline 2\nline 3\n');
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
