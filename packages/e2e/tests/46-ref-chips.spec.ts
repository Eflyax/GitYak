import type {Locator, Page} from '@playwright/test';
import {test, expect} from '../fixtures/test';
import {waitForRepoLoaded, waitForCommitRow} from '../fixtures/ui';

function refChip(page: Page, id: string): Locator {
	return page.locator(`[test-id="ref-${id}"]`).first();
}

test('a pre-release tag reads as one name, without a gap where it is split for truncation', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});
	repo.run('tag 1.1.0-rc.1');

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');

	// The branch chip comes first; the tag shows once the chips are expanded.
	await page.locator('.tags-wrapper').first().hover();

	const tag = refChip(page, 'refs/tags/1.1.0-rc.1');

	await expect(tag.locator('.ref-name')).toHaveText('1.1.0-rc.1');

	const boxes = await tag.locator('.ref-name > span').evaluateAll(spans =>
		spans.map(span => {
			const range = document.createRange();

			range.selectNodeContents(span);

			const text = range.getBoundingClientRect();
			const box = span.getBoundingClientRect();

			return {boxLeft: box.left, boxRight: box.right, textLeft: text.left, textRight: text.right};
		}));

	expect(boxes.length).toBeGreaterThan(1);

	for (const box of boxes) {
		// No part is wider than its own text.
		expect(box.boxRight - box.textRight).toBeLessThan(0.5);
	}

	for (let i = 1; i < boxes.length; i++) {
		expect(Math.abs(boxes[i]!.textLeft - boxes[i - 1]!.textRight)).toBeLessThan(0.5);
	}
});

test('the expanded refs of a commit stay open while a context menu from them is open', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});
	repo.run('branch alpha');
	repo.run('branch beta');
	repo.run('tag v1.0');

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');

	const wrapper = page.locator('.tags-wrapper').first();

	await wrapper.hover();
	await expect(wrapper).toHaveClass(/tags-wrapper--expanded/);

	const tag = refChip(page, 'refs/tags/v1.0');

	await tag.click({button: 'right'});

	const menu = page.locator('.mx-context-menu').first();

	await expect(menu).toBeVisible();

	// The pointer goes over to the menu, off the chips.
	await menu.hover();
	await expect(wrapper).toHaveClass(/tags-wrapper--expanded/);
	await expect(refChip(page, 'branch:beta')).toBeVisible();

	// Closed by a click outside, the list folds.
	await page.mouse.click(5, 300);
	await expect(menu).toHaveCount(0);
	await expect(wrapper).not.toHaveClass(/tags-wrapper--expanded/);

	// Closed by picking an action, too.
	await wrapper.hover();
	await refChip(page, 'branch:alpha').click({button: 'right'});
	await page.locator('.mx-context-menu-item', {hasText: /^\s*Copy name\s*$/}).first().click();
	await expect(page.locator('.mx-context-menu')).toHaveCount(0);
	await page.mouse.move(5, 300);
	await expect(wrapper).not.toHaveClass(/tags-wrapper--expanded/);
});

test('a branch or tag chip in the graph shows it can be dragged and lights up under the pointer', async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'README.md': '# repo\n'});

	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');

	const chip = refChip(page, 'branch:master');
	const look = () => chip.evaluate(el => {
		const style = getComputedStyle(el);

		return {cursor: style.cursor, filter: style.filter, shadow: style.boxShadow};
	});

	const before = await look();

	expect(before.cursor).toBe('grab');

	await chip.hover();
	await expect.poll(async () => (await look()).filter).not.toBe(before.filter);
	expect((await look()).shadow).not.toBe(before.shadow);
});
