import type {Page} from '@playwright/test';
import {test, expect} from '../fixtures/test';
import {createTempRepo, type ITempRepo} from '../fixtures/repo';
import {byTestId, waitForRepoLoaded} from '../fixtures/ui';

interface ISeed {
	id: string;
	alias: string;
	remote?: string;
	lastOpen: number;
}

const SEEDS: Array<ISeed> = [
	{id: 'shop', alias: 'Shop', remote: 'git@gitlab.com:acme/web/shop.git', lastOpen: 1},
	{id: 'blog', alias: 'Blog', remote: 'git@gitlab.com:acme/web/blog.git', lastOpen: 3},
	{id: 'api', alias: 'Api', remote: 'https://github.com/acme/api.git', lastOpen: 2},
	{id: 'tool', alias: 'Tool', lastOpen: 0},
];

function makeRepos(): Record<string, ITempRepo> {
	return Object.fromEntries(SEEDS.map(seed => {
		const repo = createTempRepo();

		repo.commit('Initial', {'README.md': `# ${seed.alias}\n`});
		if (seed.remote) repo.run(`remote add origin ${seed.remote}`);

		return [seed.id, repo];
	}));
}

// Nothing open, so the manager is shown; `open` is opened at start instead when given.
async function seed(page: Page, repos: Record<string, ITempRepo>, open?: string): Promise<void> {
	const projects = SEEDS.map((s, order) => ({
		id: s.id,
		alias: s.alias,
		path: repos[s.id]!.path,
		server: 'localhost',
		port: 3000,
		serverType: 'bun',
		order,
		dateCreated: 0,
		dateLastOpen: s.lastOpen,
	}));

	await page.addInitScript(({projects, open}) => {
		if (sessionStorage.getItem('seeded')) return;

		sessionStorage.setItem('seeded', '1');
		localStorage.setItem('git-yak:projects', JSON.stringify(projects));
		localStorage.removeItem('git-yak:projectRemotes');
		if (open) localStorage.setItem('git-yak:lastProjectId', open);
		else localStorage.removeItem('git-yak:lastProjectId');
	}, {projects, open});
	await page.goto('/');
}

function arc(page: Page, key: string) {
	return page.locator(`[test-id="sunburst-arc"][data-key="${key}"]`);
}

async function openSunburst(page: Page): Promise<void> {
	await expect(byTestId(page, 'project-manager')).toBeVisible();
	await byTestId(page, 'open-sunburst-btn').click();
	await expect(byTestId(page, 'projects-sunburst')).toBeVisible();
	await expect(byTestId(page, 'sunburst-refresh')).toBeVisible();
}

test.describe('projects', () => {
	let repos: Record<string, ITempRepo>;

	test.beforeEach(() => {
		repos = makeRepos();
	});

	test.afterEach(() => {
		Object.values(repos).forEach(r => r.cleanup());
	});

	test('the rail lists projects by last open, and an opened one moves to the top', async ({page}) => {
		await seed(page, repos, 'blog');
		await waitForRepoLoaded(page);

		const rail = byTestId(page, 'project-btn');

		await expect(rail).toHaveText(['BL', 'AP', 'SH', 'TO']);

		await rail.nth(2).click();
		await waitForRepoLoaded(page);
		await expect(rail).toHaveText(['SH', 'BL', 'AP', 'TO']);
	});

	test('the sunburst rings follow the remote paths; it zooms and opens a project', async ({page}) => {
		await seed(page, repos);
		await openSunburst(page);

		await expect(arc(page, 'acme')).toBeVisible();
		for (const key of ['acme/web', 'acme/web/shop', 'acme/web/blog', 'acme/api', 'No remote', 'No remote/Tool']) {
			await expect(arc(page, key)).toHaveCount(1);
		}

		await expect(byTestId(page, 'sunburst-center')).toContainText('4 projects');
		await expect(byTestId(page, 'sunburst-item')).toHaveText(['acme3', 'No remote1']);

		await arc(page, 'acme/web/shop').dispatchEvent('mousemove');
		await expect(byTestId(page, 'sunburst-tooltip')).toContainText('acme / web / shop');
		await expect(byTestId(page, 'sunburst-tooltip')).toContainText('git@gitlab.com:acme/web/shop.git');

		// Into a group: its children fill the circle, the crumbs lead back.
		await arc(page, 'acme').dispatchEvent('click');
		await expect(byTestId(page, 'sunburst-center')).toContainText('acme');
		await expect(arc(page, 'No remote')).toHaveCount(0);
		await expect(byTestId(page, 'sunburst-crumb')).toHaveText(['All projects', 'acme']);
		await byTestId(page, 'sunburst-center').click();
		await expect(byTestId(page, 'sunburst-center')).toContainText('All projects');

		// A project opens from the list too.
		await page.locator('[test-id="sunburst-item"][data-key="acme"]').click();
		await page.locator('[test-id="sunburst-item"][data-key="acme/web"]').click();
		await page.locator('[test-id="sunburst-item"][data-key="acme/web/shop"]').click();
		await expect(byTestId(page, 'projects-sunburst')).toBeHidden();
		await waitForRepoLoaded(page);
		await expect(byTestId(page, 'project-btn').first()).toHaveText('SH');
	});

	test('the palette opens the sunburst too', async ({page}) => {
		await seed(page, repos, 'blog');
		await waitForRepoLoaded(page);
		await page.keyboard.press('Meta+Shift+P');
		await byTestId(page, 'command-palette-item-projects-sunburst').click();
		await expect(byTestId(page, 'projects-sunburst')).toBeVisible();
		await expect(arc(page, 'acme/api')).toHaveCount(1);
		await page.waitForTimeout(300);
		await byTestId(page, 'projects-sunburst').screenshot({path: 'test-results/sunburst.png'});
	});
});
