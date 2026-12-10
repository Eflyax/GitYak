import type {Page} from '@playwright/test';
import {test, expect} from '../fixtures/test';
import {byTestId, waitForRepoLoaded, waitForCommitRow} from '../fixtures/ui';

const T = 10_000;

async function openTerminal(page: Page): Promise<void> {
	await byTestId(page, 'toolbar-terminal-btn').click();
	await expect(page.locator('.terminal-panel')).toBeVisible({timeout: T});
	await page.locator('.terminal-panel .xterm').click();
}

const panelText = (page: Page) => () => page.locator('.terminal-panel').innerText();

// The shell may be slow to print its first prompt; echo a marker until it answers, so typing is never lost.
async function waitForShell(page: Page, marker: string): Promise<void> {
	await expect.poll(async () => {
		await page.keyboard.type(`echo ${marker}\n`);
		// >= 3 occurrences: two typed commands plus at least one echoed output, i.e. the shell has really answered (not just echoed input).
		return (await page.locator('.terminal-panel').innerText()).split(marker).length - 1;
	}, {timeout: T, intervals: [500, 1000]}).toBeGreaterThanOrEqual(3);
}

test.beforeEach(async ({page, repo, openRepo}) => {
	repo.commit('Initial', {'file.txt': 'a\n'});
	await openRepo(page, repo.path);
	await waitForRepoLoaded(page);
	await waitForCommitRow(page, 'Initial');
});

test('opens a shell in the repository', async ({page, repo}) => {
	await openTerminal(page);
	await page.keyboard.type('echo gityak-ok\n');
	// Once as the typed command, once as its output.
	await expect.poll(async () => (await panelText(page)()).split('gityak-ok').length - 1, {timeout: T})
		.toBeGreaterThanOrEqual(2);

	await page.keyboard.type('git commit --allow-empty -m from-terminal\n');
	await expect.poll(() => repo.run('log --format=%s -1').trim(), {timeout: T}).toBe('from-terminal');
	await waitForCommitRow(page, 'from-terminal');
});

test('minimizes to a bar and restores with its output', async ({page}) => {
	await openTerminal(page);
	await page.keyboard.type('echo gityak-ok\n');
	await expect.poll(async () => (await panelText(page)()).split('gityak-ok').length - 1, {timeout: T})
		.toBeGreaterThanOrEqual(2);

	await byTestId(page, 'terminal-minimize-btn').click();
	await expect(page.locator('.terminal-panel')).toBeHidden({timeout: T});
	await expect(byTestId(page, 'terminal-bar')).toBeVisible({timeout: T});

	await byTestId(page, 'terminal-bar').click();
	await expect(page.locator('.terminal-panel')).toBeVisible({timeout: T});
	await expect.poll(panelText(page), {timeout: T}).toContain('gityak-ok');
});

test('closes the shell and starts a fresh one', async ({page}) => {
	await openTerminal(page);
	await page.keyboard.type('echo gityak-ok\n');
	await expect.poll(async () => (await panelText(page)()).split('gityak-ok').length - 1, {timeout: T})
		.toBeGreaterThanOrEqual(2);

	await byTestId(page, 'terminal-close-btn').click();
	await expect(page.locator('.terminal-panel')).toBeHidden({timeout: T});
	await expect(byTestId(page, 'terminal-bar')).toBeHidden({timeout: T});

	await openTerminal(page);
	await waitForShell(page, 'fresh-shell');
	expect(await panelText(page)()).not.toContain('gityak-ok');
});

test('exit shows restart', async ({page}) => {
	await openTerminal(page);
	await waitForShell(page, 'ready-marker');
	await page.keyboard.type('exit\n');
	await expect.poll(panelText(page), {timeout: T}).toContain('Process exited with code 0');
	await expect(byTestId(page, 'terminal-restart-btn')).toBeVisible({timeout: T});

	await byTestId(page, 'terminal-restart-btn').click();
	await expect(byTestId(page, 'terminal-restart-btn')).toBeHidden({timeout: T});
	await page.locator('.terminal-panel .xterm').click();
	await waitForShell(page, 'again-marker');
});

test('shortcuts stay inside the terminal', async ({page}) => {
	// Control: outside the terminal the palette binding (Meta+Shift+P) works.
	await page.keyboard.press('Meta+Shift+KeyP');
	await expect(byTestId(page, 'command-palette')).toBeVisible({timeout: T});
	await page.keyboard.press('Escape');
	await expect(byTestId(page, 'command-palette')).toBeHidden({timeout: T});

	await openTerminal(page);
	await waitForShell(page, 'focus-marker');
	await page.keyboard.press('Meta+Shift+KeyP');
	// The terminal kept the input (the palette did not take focus), then the palette is still absent.
	await page.keyboard.type('echo after-palette\n');
	await expect.poll(async () => (await panelText(page)()).split('after-palette').length - 1, {timeout: T})
		.toBeGreaterThanOrEqual(2);
	await expect(byTestId(page, 'command-palette')).toBeHidden();

	await page.keyboard.press('Control+Backquote');
	await expect(page.locator('.terminal-panel')).toBeHidden({timeout: T});
	await expect(byTestId(page, 'terminal-bar')).toBeVisible({timeout: T});
});
