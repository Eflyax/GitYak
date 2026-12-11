import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Locator, Page} from '@playwright/test';
import {test, expect} from '../fixtures/test';
import type {ITempRepo} from '../fixtures/repo';
import {byTestId, waitForRepoLoaded, waitForCommitRow, selectWorkingTree} from '../fixtures/ui';

function undoBtn(page: Page): Locator {
	return byTestId(page, 'toolbar-undo-btn');
}

function redoBtn(page: Page): Locator {
	return byTestId(page, 'toolbar-redo-btn');
}

// The app binds Undo/Redo to Cmd+Z / Cmd+Shift+Z on a Mac and Ctrl elsewhere, deciding by the
// user agent (`isMacHost`). The emulated "Desktop Chrome" device reports Windows whatever the
// host, so ask the page instead of `process.platform`.
async function modifierKey(page: Page): Promise<'Meta' | 'Control'> {
	return await page.evaluate(() => /Macintosh|Mac OS X/i.test(navigator.userAgent)) ? 'Meta' : 'Control';
}

// rev-parse exits non-zero for a missing ref; '' then, so a poll can wait for it to appear.
function refSha(repo: ITempRepo, ref: string): string {
	try {
		return repo.run(`rev-parse --verify -q ${ref}`).trim();
	}
	catch {
		return '';
	}
}

function head(repo: ITempRepo): string {
	return repo.run('rev-parse HEAD').trim();
}

function read(repo: ITempRepo, relPath: string): string | null {
	const full = join(repo.path, relPath);

	return existsSync(full) ? readFileSync(full, 'utf8') : null;
}

function sidebarLocalBranch(page: Page, name: string): Locator {
	return page.locator('[test-id="branch-item-select"]:not(.branch-item--remote)', {
		has: page.locator('.branch-item__name', {hasText: new RegExp(`^${name}$`)}),
	});
}

function menuItem(page: Page, label: string): Locator {
	return page.locator('.mx-context-menu-item', {hasText: new RegExp(`^\\s*${label}\\s*$`)}).first();
}

async function openAt(page: Page, repo: ITempRepo, openRepo: (page: Page, path: string) => Promise<void>, subject: string): Promise<void> {
	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, subject);
}

// Waits for the entry to land on the stack (the tooltip names it) before clicking, so the click
// never races the snapshot `record` reads after the action.
async function clickUndo(page: Page, label: string | RegExp): Promise<void> {
	await expect(undoBtn(page)).toHaveAttribute('title', typeof label === 'string' ? `Undo: ${label}` : label);
	await expect(undoBtn(page)).toBeEnabled();
	await undoBtn(page).click();
}

async function clickRedo(page: Page, label: string | RegExp): Promise<void> {
	await expect(redoBtn(page)).toHaveAttribute('title', typeof label === 'string' ? `Redo: ${label}` : label);
	await expect(redoBtn(page)).toBeEnabled();
	await redoBtn(page).click();
}

// Undo that would overwrite uncommitted work asks first; the dialog names the file count.
async function confirmOverwrite(page: Page, files: '1 file' | `${number} files`): Promise<void> {
	await expect(page.getByText(`Undo will replace your uncommitted changes in ${files}. Continue?`))
		.toBeVisible({timeout: 10_000});
	await byTestId(page, 'confirm-dialog-yes-btn').click();
}

async function resetTo(page: Page, subject: string, mode: 'Soft' | 'Mixed' | 'Hard'): Promise<void> {
	await page.locator(`.commit-row__message:has-text("${subject}")`).first().click({button: 'right'});
	await page.locator('.mx-context-menu-item:has-text("Reset HEAD to this commit")').first().hover();

	const modeItem = page.locator(`.mx-context-menu-item:has-text("${mode}")`).first();

	await expect(modeItem).toBeVisible();
	await modeItem.click();
}

async function deleteBranch(page: Page, name: string): Promise<void> {
	await sidebarLocalBranch(page, name).click({button: 'right'});
	await menuItem(page, 'Delete').click();
}

// HTML5 drag is hard to simulate; dispatch the events directly (same as 08-drag-merge, 27).
async function dragBranchOnto(page: Page, source: string, target: string): Promise<void> {
	await expect(sidebarLocalBranch(page, source)).toBeVisible({timeout: 10_000});

	await page.evaluate(({source, target}) => {
		const items = Array.from(document.querySelectorAll('[test-id="branch-item-select"]:not(.branch-item--remote)'));
		const byName = (name: string): Element | undefined =>
			items.find(it => it.querySelector('.branch-item__name')?.textContent?.trim() === name);
		const src = byName(source);
		const tgt = byName(target);

		if (!src || !tgt) throw new Error('Could not find branch items');

		const dt = new DataTransfer();
		src.dispatchEvent(new DragEvent('dragstart', {dataTransfer: dt, bubbles: true}));
		tgt.dispatchEvent(new DragEvent('dragover', {dataTransfer: dt, bubbles: true}));
		tgt.dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, clientX: 200, clientY: 200}));
	}, {source, target});
}

async function commitViaForm(page: Page, subject: string): Promise<void> {
	await byTestId(page, 'commit-summary-input').locator('input').fill(subject);
	await byTestId(page, 'commit-btn').click();
}

test('undo brings a deleted branch back at its old commit, redo deletes it again', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});
	repo.run('checkout -b feature');
	// A commit only `feature` has: `branch -D` would lose it for good without undo.
	repo.commit('Feature work', {'f.txt': 'f\n'});
	repo.checkout('master');

	const featureSha = repo.run('rev-parse feature').trim();

	await openAt(page, repo, openRepo, 'Initial');

	await expect(undoBtn(page)).toBeDisabled();
	await expect(undoBtn(page)).toHaveAttribute('title', 'Nothing to undo');

	await deleteBranch(page, 'feature');
	await expect.poll(() => repo.run('branch --list feature').trim(), {timeout: 10_000}).toBe('');

	await clickUndo(page, 'delete branch feature');
	await expect.poll(() => refSha(repo, 'refs/heads/feature'), {timeout: 10_000})
		.toBe(featureSha);
	await expect(sidebarLocalBranch(page, 'feature')).toBeVisible();
	expect(repo.run('branch --show-current').trim()).toBe('master');

	await clickRedo(page, 'delete branch feature');
	await expect.poll(() => repo.run('branch --list feature').trim(), {timeout: 10_000}).toBe('');
	await expect(redoBtn(page)).toBeDisabled();
});

test('undo of a commit keeps the staged and the unstaged change apart, redo restores the commit', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'a.txt': 'a\n', 'b.txt': 'b\n'});
	repo.writeFile('a.txt', 'a staged\n');
	repo.run('add a.txt');
	repo.writeFile('b.txt', 'b unstaged\n');

	const initialSha = head(repo);

	await openAt(page, repo, openRepo, 'Initial');
	await selectWorkingTree(page);

	await commitViaForm(page, 'Commit a');
	await expect.poll(() => repo.run('log -1 --format=%s').trim(), {timeout: 10_000}).toBe('Commit a');

	const commitSha = head(repo);

	await clickUndo(page, 'commit "Commit a"');
	await expect.poll(() => head(repo), {timeout: 10_000}).toBe(initialSha);
	expect(repo.run('diff --cached --name-only').trim()).toBe('a.txt');
	expect(repo.run('diff --name-only').trim()).toBe('b.txt');
	expect(read(repo, 'a.txt')).toBe('a staged\n');
	expect(read(repo, 'b.txt')).toBe('b unstaged\n');

	await clickRedo(page, 'commit "Commit a"');
	await expect.poll(() => head(repo), {timeout: 10_000}).toBe(commitSha);
	expect(repo.run('diff --cached --name-only').trim()).toBe('');
	expect(repo.run('diff --name-only').trim()).toBe('b.txt');
});

test('undo of a hard reset asks first, then brings back the commit and the uncommitted work', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'file.txt': 'original\n', 'other.txt': 'other\n'});

	const initialSha = head(repo);

	repo.commit('Second', {'file.txt': 'changed\n'});

	const secondSha = head(repo);

	// Uncommitted work the hard reset throws away: a tracked edit and an untracked file.
	repo.writeFile('other.txt', 'other edited\n');
	repo.writeFile('dir/new.txt', 'untracked content\n');

	await openAt(page, repo, openRepo, 'Second');

	await resetTo(page, 'Initial', 'Hard');
	await expect.poll(() => head(repo), {timeout: 10_000}).toBe(initialSha);
	expect(read(repo, 'other.txt')).toBe('other\n');

	await clickUndo(page, `reset --hard to ${initialSha.slice(0, 7)}`);
	// The untracked file survived the reset, so undo would overwrite something: it asks.
	await confirmOverwrite(page, '1 file');

	await expect.poll(() => head(repo), {timeout: 10_000}).toBe(secondSha);
	expect(repo.run('branch --show-current').trim()).toBe('master');
	expect(read(repo, 'file.txt')).toBe('changed\n');
	expect(read(repo, 'other.txt')).toBe('other edited\n');
	expect(read(repo, 'dir/new.txt')).toBe('untracked content\n');
	// Back exactly as it was: the edit unstaged, the file untracked (not left in the index).
	expect(repo.run('status --porcelain --untracked-files=all')).toBe(' M other.txt\n?? dir/new.txt\n');
});

test('undo of a mixed reset puts back the commit and the staged changes', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'a.txt': 'a\n', 'b.txt': 'b\n'});
	repo.commit('Second', {'a.txt': 'a second\n'});

	const secondSha = head(repo);

	repo.writeFile('b.txt', 'b staged\n');
	repo.run('add b.txt');

	const stagedBefore = repo.run('diff --cached --name-only').trim();

	expect(stagedBefore).toBe('b.txt');

	await openAt(page, repo, openRepo, 'Second');

	await resetTo(page, 'Initial', 'Mixed');
	await expect.poll(() => head(repo), {timeout: 10_000}).not.toBe(secondSha);
	expect(repo.run('diff --cached --name-only').trim()).toBe('');

	await clickUndo(page, /^Undo: reset to [0-9a-f]{7}$/);
	await expect.poll(() => head(repo), {timeout: 10_000}).toBe(secondSha);
	expect(repo.run('diff --cached --name-only').trim()).toBe(stagedBefore);
	expect(repo.run('status --porcelain')).toBe('M  b.txt\n');
});

test('a commit made outside GitYak empties both stacks', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});
	repo.branch('one');
	repo.branch('two');

	await openAt(page, repo, openRepo, 'Initial');

	// One entry on each stack: delete two branches, undo the second deletion.
	await deleteBranch(page, 'one');
	await expect.poll(() => repo.run('branch --list one').trim(), {timeout: 10_000}).toBe('');
	await expect(undoBtn(page)).toHaveAttribute('title', 'Undo: delete branch one');
	await deleteBranch(page, 'two');
	await expect.poll(() => repo.run('branch --list two').trim(), {timeout: 10_000}).toBe('');
	await clickUndo(page, 'delete branch two');
	await expect.poll(() => repo.run('branch --list two').trim(), {timeout: 10_000}).toBe('two');

	await expect(undoBtn(page)).toBeEnabled();
	await expect(redoBtn(page)).toBeEnabled();

	repo.run('commit --allow-empty -m x');

	// The repository watcher refreshes the history and notices the foreign change.
	await waitForCommitRow(page, 'x', 15_000);
	await expect(undoBtn(page)).toBeDisabled();
	await expect(redoBtn(page)).toBeDisabled();
	await expect(undoBtn(page)).toHaveAttribute('title', 'Nothing to undo: the repository was changed outside GitYak');
	await expect(redoBtn(page)).toHaveAttribute('title', 'Nothing to redo');
});

test('the undo shortcut is left to a focused text field', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'a.txt': 'a\n', 'b.txt': 'b\n'});
	repo.writeFile('a.txt', 'a staged\n');
	repo.run('add a.txt');
	// Keeps the working tree dirty after the commit, so the commit form stays on screen.
	repo.writeFile('b.txt', 'b unstaged\n');

	const initialSha = head(repo);

	await openAt(page, repo, openRepo, 'Initial');
	await selectWorkingTree(page);

	await commitViaForm(page, 'Shortcut commit');
	await expect.poll(() => repo.run('log -1 --format=%s').trim(), {timeout: 10_000}).toBe('Shortcut commit');

	const commitSha = head(repo);

	await expect(undoBtn(page)).toHaveAttribute('title', 'Undo: commit "Shortcut commit"');

	const
		mod = await modifierKey(page),
		description = byTestId(page, 'commit-description-input').locator('textarea');

	await description.click();
	await expect(description).toBeFocused();
	await page.keyboard.press(`${mod}+KeyZ`);

	// Nothing to wait for if the guard works; give a wrongly fired undo time to show.
	await page.waitForTimeout(1_000);
	expect(head(repo)).toBe(commitSha);
	await expect(undoBtn(page)).toHaveAttribute('title', 'Undo: commit "Shortcut commit"');

	// Outside a text field the same keys do undo and redo.
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.keyboard.press(`${mod}+KeyZ`);
	await expect.poll(() => head(repo), {timeout: 10_000}).toBe(initialSha);

	await expect(redoBtn(page)).toHaveAttribute('title', 'Redo: commit "Shortcut commit"');
	await page.keyboard.press(`${mod}+Shift+KeyZ`);
	await expect.poll(() => head(repo), {timeout: 10_000}).toBe(commitSha);
});

test('undo of deleting an untracked file in a subdirectory writes it back', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});
	repo.writeFile('dir/new.txt', 'brand new\n');

	await openAt(page, repo, openRepo, 'Initial');
	await selectWorkingTree(page);

	await byTestId(page, 'unstaged-file').filter({hasText: 'new.txt'}).click({button: 'right'});
	await page.locator('.mx-context-menu-item:has-text("Delete file")').first().click();
	await expect.poll(() => existsSync(join(repo.path, 'dir/new.txt')), {timeout: 10_000}).toBe(false);

	await clickUndo(page, 'delete dir/new.txt');
	await expect.poll(() => read(repo, 'dir/new.txt'), {timeout: 10_000}).toBe('brand new\n');
	// Untracked again, not left staged by the restore.
	expect(repo.run('status --porcelain --untracked-files=all')).toBe('?? dir/new.txt\n');
	await expect(byTestId(page, 'unstaged-file').filter({hasText: 'new.txt'})).toBeVisible();
});

test('undo of a stash pop puts the stash back and removes its files, redo pops it again', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});
	repo.writeFile('README.md', '# repo\nedited\n');
	repo.writeFile('dir/new.txt', 'stashed untracked\n');

	await openAt(page, repo, openRepo, 'Initial');

	// The toolbar stash includes untracked files.
	await byTestId(page, 'toolbar-stash-btn').click();
	await expect.poll(() => repo.run('status --porcelain').trim(), {timeout: 10_000}).toBe('');
	expect(repo.run('stash list').trim().split('\n')).toHaveLength(1);

	await expect(byTestId(page, 'toolbar-pop-btn')).toBeEnabled();
	await byTestId(page, 'toolbar-pop-btn').click();
	await expect.poll(() => read(repo, 'dir/new.txt'), {timeout: 10_000}).toBe('stashed untracked\n');
	expect(repo.run('stash list').trim()).toBe('');

	await clickUndo(page, /^Undo: pop stash /);
	// The popped changes are uncommitted work now, so undo asks before removing them.
	await confirmOverwrite(page, '2 files');

	await expect.poll(() => repo.run('stash list').trim().split('\n').filter(Boolean).length, {timeout: 10_000})
		.toBe(1);
	expect(existsSync(join(repo.path, 'dir/new.txt'))).toBe(false);
	expect(read(repo, 'README.md')).toBe('# repo\n');
	expect(repo.run('status --porcelain --untracked-files=all')).toBe('');

	await clickRedo(page, /^Redo: pop stash /);
	await expect.poll(() => read(repo, 'dir/new.txt'), {timeout: 10_000}).toBe('stashed untracked\n');
	expect(read(repo, 'README.md')).toBe('# repo\nedited\n');
	expect(repo.run('stash list').trim()).toBe('');
});

test('a conflicted merge is not undoable until committed, then undo returns to before the merge', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'file.txt': 'base\n'});
	repo.run('checkout -b feature');
	repo.commit('Feature change', {'file.txt': 'feature\n'});
	repo.checkout('master');
	repo.commit('Master change', {'file.txt': 'master\n'});
	repo.branch('scratch');

	const beforeMerge = head(repo);

	await openAt(page, repo, openRepo, 'Feature change');

	// Something on the stack first, so "disabled" below means busy, not empty.
	await deleteBranch(page, 'scratch');
	await expect(undoBtn(page)).toHaveAttribute('title', 'Undo: delete branch scratch');
	await expect(undoBtn(page)).toBeEnabled();

	await dragBranchOnto(page, 'feature', 'master');
	await page.locator('.mx-context-menu-item:has-text("Merge feature into master")').click();
	await expect.poll(() => repo.run('status --porcelain'), {timeout: 10_000}).toContain('UU file.txt');

	await expect(undoBtn(page)).toBeDisabled();
	await expect(redoBtn(page)).toBeDisabled();

	// Resolve by hand, stage everything through the UI, then commit the merge.
	repo.writeFile('file.txt', 'resolved\n');
	await selectWorkingTree(page);
	await byTestId(page, 'stage-all-btn').click();
	await expect.poll(() => repo.run('status --porcelain'), {timeout: 10_000}).toBe('M  file.txt\n');

	await byTestId(page, 'commit-summary-input').locator('input').fill('Merge feature');
	await expect(byTestId(page, 'commit-btn')).toHaveText(/Commit & Merge/);
	await byTestId(page, 'commit-btn').click();
	await expect.poll(() => repo.run('rev-list --parents -n1 HEAD').trim().split(' ').length, {timeout: 10_000}).toBe(3);

	await clickUndo(page, 'merge feature into master');
	await expect.poll(() => head(repo), {timeout: 10_000}).toBe(beforeMerge);
	expect(() => repo.run('rev-parse -q --verify MERGE_HEAD')).toThrow();
	expect(repo.run('branch --show-current').trim()).toBe('master');
	expect(read(repo, 'file.txt')).toBe('master\n');
	expect(repo.run('status --porcelain')).toBe('');
	// The entry before the merge is still there.
	await expect(undoBtn(page)).toHaveAttribute('title', 'Undo: delete branch scratch');
});
