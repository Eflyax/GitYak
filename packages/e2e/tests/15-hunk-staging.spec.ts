import {test, expect} from '../fixtures/test';
import {byTestId, waitForRepoLoaded, waitForCommitRow, selectWorkingTree} from '../fixtures/ui';

// Two edits separated by far more than a hunk's three lines of context, so git reports them
// as two independent hunks.
const BASE = Array.from({length: 30}, (_, i) => `line ${i + 1}`).join('\n') + '\n';
const EDITED = BASE
	.replace('line 2\n', 'line 2 CHANGED\n')
	.replace('line 25\n', 'line 25 CHANGED\n');

test('stage, unstage and discard individual hunks from the diff viewer', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'file.txt': BASE});
	repo.writeFile('file.txt', EDITED);

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');
	await selectWorkingTree(page);

	await byTestId(page, 'unstaged-file').first().click();

	// One widget per git hunk, each offering stage and discard while unstaged.
	await expect(byTestId(page, 'hunk-stage-btn-0')).toBeVisible({timeout: 10_000});
	await expect(byTestId(page, 'hunk-stage-btn-1')).toBeVisible();
	await expect(byTestId(page, 'hunk-discard-btn-0')).toBeVisible();

	// ── Stage only the first hunk ────────────────────────────────────────────────
	await byTestId(page, 'hunk-stage-btn-0').click();

	await expect.poll(() => repo.run('diff --cached'), {timeout: 10_000})
		.toContain('line 2 CHANGED');

	expect(repo.run('diff --cached')).not.toContain('line 25 CHANGED');
	// The other hunk is still unstaged, so the file appears in both areas.
	expect(repo.run('diff')).toContain('line 25 CHANGED');

	// ── Unstage it again from the staged view ────────────────────────────────────
	await byTestId(page, 'staged-file').first().click();
	await byTestId(page, 'hunk-unstage-btn-0').click();

	await expect.poll(() => repo.run('diff --cached').trim(), {timeout: 10_000}).toBe('');

	// ── Discard the second hunk, keeping the first ───────────────────────────────
	await byTestId(page, 'unstaged-file').first().click();
	await expect(byTestId(page, 'hunk-discard-btn-1')).toBeVisible({timeout: 10_000});
	await byTestId(page, 'hunk-discard-btn-1').click();
	await byTestId(page, 'confirm-dialog-yes-btn').click();

	await expect.poll(() => repo.run('diff'), {timeout: 10_000})
		.not.toContain('line 25 CHANGED');

	expect(repo.run('diff')).toContain('line 2 CHANGED');

	// ── Staging the last remaining hunk leaves nothing unstaged, closing the viewer ─
	await byTestId(page, 'hunk-stage-btn-0').click();

	await expect.poll(() => repo.run('diff').trim(), {timeout: 10_000}).toBe('');
	await expect(byTestId(page, 'hunk-stage-btn-0')).toHaveCount(0);
});

test('a file with no stageable hunks shows no hunk buttons', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});
	// Untracked: there is no index entry to diff against, so git produces no hunks.
	repo.writeFile('brand-new.txt', 'hello\n');

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');
	await selectWorkingTree(page);

	await byTestId(page, 'unstaged-file').first().click();

	// The whole-file action stays available; per-hunk actions do not appear.
	await expect(byTestId(page, 'stage-file-btn-diff')).toBeVisible({timeout: 10_000});
	await expect(byTestId(page, 'hunk-stage-btn-0')).toHaveCount(0);
});

test('hunk buttons get a row of their own instead of covering code', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'file.txt': BASE});
	repo.writeFile('file.txt', EDITED);

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');
	await selectWorkingTree(page);

	await byTestId(page, 'unstaged-file').first().click();
	await expect(byTestId(page, 'hunk-stage-btn-1')).toBeVisible({timeout: 10_000});

	// Polled: Monaco lays the zones and widgets out over a few frames after the diff arrives.
	const overlaps = (): Promise<Array<{widget: number, line: number}>> => page.evaluate(() => {
		const
			lines = [...document.querySelectorAll('.editor.modified .view-line')].map(el => el.getBoundingClientRect()),
			widgets = [...document.querySelectorAll('.file-diff__hunk-actions')].map(el => el.getBoundingClientRect());

		return widgets.flatMap(widget => lines
			.filter(line => line.height > 0 && widget.top < line.bottom - 1 && widget.bottom > line.top + 1)
			.map(line => ({widget: widget.top, line: line.top})));
	});

	await expect.poll(overlaps, {timeout: 5_000}).toEqual([]);

	// The original side is padded for the button rows, so unchanged lines stay side by side.
	await expect.poll(() => page.evaluate(() => {
		const top = (side: string, text: string): number | undefined => [...document.querySelectorAll(`.editor.${side} .view-line`)]
			.find(el => el.textContent?.replace(/\u00a0/g, ' ') === text)
			?.getBoundingClientRect().top;

		const original = top('original', 'line 30');

		return original !== undefined && original === top('modified', 'line 30');
	}), {timeout: 5_000}).toBe(true);

	// One column: the removed lines are Monaco's own zones, and the buttons still sit above them.
	await byTestId(page, 'file-diff-tab-gitDiff').click();
	await expect(byTestId(page, 'hunk-stage-btn-1')).toBeVisible();
	await expect.poll(overlaps, {timeout: 5_000}).toEqual([]);
});
