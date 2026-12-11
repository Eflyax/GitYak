// Content of the comparison page. Every claim about another client comes from that vendor's own
// pages, linked in its note. Checked on CHECKED_ON; update the date with the values.

import type {IBenchmark, ICategory, ICell, IClient, INote, TClientId} from './model';

export const CHECKED_ON = '2026-12-10';

export const CLIENTS: ReadonlyArray<IClient> = [
	{id: 'gityak', name: 'GitYak', version: '2.12.0', url: '/'},
	{id: 'gitcomet', name: 'GitComet', version: '0.3.6', url: 'https://gitcomet.dev/'},
	{id: 'gitkraken', name: 'GitKraken', version: '12.7.1', url: 'https://www.gitkraken.com/'},
	{id: 'tower', name: 'Tower', version: 'Mac 18.5 · Win 16.0', url: 'https://www.git-tower.com/'},
	{id: 'githubDesktop', name: 'GitHub Desktop', version: '4.0.0', url: 'https://github.com/apps/desktop'},
	{id: 'gitExtensions', name: 'Git Extensions', version: '7.2.1', url: 'https://gitextensions.github.io/'},
];

const yes = (note?: string): ICell => ({kind: 'yes', note});
const no = (note?: string): ICell => ({kind: 'no', note});
const partial = (note: string): ICell => ({kind: 'partial', note});
const planned = (note?: string): ICell => ({kind: 'planned', note});
const paid = (note: string): ICell => ({kind: 'paid', note});
const unknown = (note: string): ICell => ({kind: 'unknown', note});
const text = (value: string, note?: string): ICell => ({kind: 'text', text: value, note});

/** One value for every client, in CLIENTS order. */
function cells(
	gityak: ICell, gitcomet: ICell, gitkraken: ICell, tower: ICell, githubDesktop: ICell, gitExtensions: ICell,
): Record<TClientId, ICell> {
	return {gityak, gitcomet, gitkraken, tower, githubDesktop, gitExtensions};
}

export const CATEGORIES: ReadonlyArray<ICategory> = [
	{
		title: 'Price and platforms',
		rows: [
			{label: 'Price', cells: cells(
				text('Free'),
				text('Free · Pro €48 / year', 'gitcometPrice'),
				text('Free for local and public repos · paid plans', 'gitkrakenPrice'),
				text('$69–149 per user / year', 'towerPrice'),
				text('Free'),
				text('Free'),
			)},
			{label: 'Licence', cells: cells(
				text('MIT'),
				text('AGPL-3.0'),
				text('Proprietary'),
				text('Proprietary'),
				text('MIT'),
				text('GPL-3.0'),
			)},
			{label: 'Platforms', cells: cells(
				text('macOS, Windows (beta), Linux (.deb)'),
				text('macOS, Windows, Linux'),
				text('macOS, Windows, Linux'),
				text('macOS, Windows'),
				text('macOS, Windows', 'githubDesktopLinux'),
				text('Windows'),
			)},
			{label: 'Works without an account', cells: cells(
				yes(),
				yes(),
				no('gitkrakenAccount'),
				yes('towerAccount'),
				yes('githubDesktopAccount'),
				yes(),
			)},
			{label: 'Built with', cells: cells(
				text('Tauri, Rust, system git'),
				text('Rust, GPUI, gitoxide'),
				text('Electron'),
				text('Native', 'towerStack'),
				text('Electron'),
				text('.NET, WinForms'),
			)},
			{label: 'Installer size', note: 'installerSize', cells: cells(
				{kind: 'text', text: '7.0 MB', fill: 'gityak-size'},
				text('61 MB'),
				text('211 MB'),
				text('90 MB'),
				text('530 MB'),
				text('26 MB (Windows)'),
			)},
		],
	},
	{
		title: 'Repositories and app',
		rows: [
			{label: 'Repositories on a remote server over SSH', note: 'remoteSsh', cells: cells(
				yes(), no(), no(), no(), no(), no(),
			)},
			{label: 'Runs in a web browser', note: 'browser', cells: cells(
				yes(), no(), no(), no(), no(), no(),
			)},
			{label: 'Several repositories open at once', cells: cells(
				partial('gityakMultiRepo'),
				yes(),
				yes(),
				yes(),
				partial('githubDesktopMultiRepo'),
				partial('gitExtensionsMultiRepo'),
			)},
			{label: 'Command palette', cells: cells(
				yes(), yes(), yes(), yes('towerQuickActions'), no(), no(),
			)},
			{label: 'Themes', cells: cells(
				yes('gityakThemes'),
				yes('gitcometThemes'),
				partial('gitkrakenThemes'),
				partial('towerThemes'),
				partial('githubDesktopThemes'),
				yes('gitExtensionsThemes'),
			)},
			{label: 'Built-in terminal', cells: cells(
				yes(), yes(), yes(), no('towerTerminal'), no(), yes(),
			)},
			{label: 'UI in other languages than English', cells: cells(
				no(), no(), no(), no(), no(), yes('gitExtensionsLanguages'),
			)},
			{label: 'Automatic updates', cells: cells(
				yes(),
				partial('gitcometUpdates'),
				unknown('gitkrakenUpdates'),
				yes(),
				yes(),
				partial('gitExtensionsUpdates'),
			)},
		],
	},
	{
		title: 'History',
		rows: [
			{label: 'Commit graph', cells: cells(
				yes(), yes(), yes(), yes(), no('githubDesktopGraph'), yes(),
			)},
			{label: 'Commit search (message, author, hash)', cells: cells(
				yes(), partial('gitcometSearch'), yes(), yes(), unknown('githubDesktopSearch'), yes(),
			)},
			{label: 'File history', cells: cells(
				yes(), yes(), yes(), yes(), no(), yes(),
			)},
			{label: 'Blame', cells: cells(
				yes(), yes(), yes(), yes(), no(), yes(),
			)},
			{label: 'Reflog', cells: cells(
				no('gityakUndo'), yes(), no('gitkrakenReflog'), yes(), no(), yes(),
			)},
		],
	},
	{
		title: 'Changes and diffs',
		rows: [
			{label: 'Stage hunks', cells: cells(
				yes(), yes(), yes(), yes(), partial('githubDesktopHunks'), partial('gitExtensionsHunks'),
			)},
			{label: 'Stage single lines', cells: cells(
				yes(), yes(), yes(), yes(), yes(), yes(),
			)},
			{label: 'Side-by-side diff', cells: cells(
				yes(), yes(), yes(), unknown('towerSideBySide'), yes(), partial('gitExtensionsSideBySide'),
			)},
			{label: 'Image diff', cells: cells(
				yes(), yes(), unknown('gitkrakenImageDiff'), yes(), yes(), partial('gitExtensionsImageDiff'),
			)},
			{label: 'Built-in conflict resolver', cells: cells(
				yes(),
				yes(),
				paid('gitkrakenConflicts'),
				yes('towerConflicts'),
				no('githubDesktopConflicts'),
				no('gitExtensionsConflicts'),
			)},
			{label: 'External diff and merge tools', cells: cells(
				no(), partial('gitcometExternalTools'), yes(), yes(), no(), yes(),
			)},
		],
	},
	{
		title: 'Branches and history editing',
		rows: [
			{label: 'Interactive rebase editor', cells: cells(
				yes('gityakRebase'),
				yes(),
				partial('gitkrakenRebase'),
				yes(),
				partial('githubDesktopRebase'),
				partial('gitExtensionsRebase'),
			)},
			{label: 'Drag a branch to merge or rebase', cells: cells(
				yes(), no('gitcometDrag'), yes(), yes(), partial('githubDesktopDrag'), no(),
			)},
			{label: 'Cherry-pick, revert, reset', cells: cells(
				yes(), partial('gitcometReset'), yes(), yes(), partial('githubDesktopReset'), yes(),
			)},
			{label: 'Stashes', cells: cells(
				yes(), yes(), yes(), yes(), partial('githubDesktopStash'), yes(),
			)},
			{label: 'Tags', cells: cells(
				yes(), yes(), yes(), yes(), partial('githubDesktopTags'), yes(),
			)},
			{label: 'Worktrees', cells: cells(
				no(), yes(), yes(), yes(), yes(), yes(),
			)},
			{label: 'Submodules', cells: cells(
				no(), yes(), yes(), yes(), partial('githubDesktopSubmodules'), yes(),
			)},
			{label: 'Git LFS', cells: cells(
				no(), yes(), yes(), yes(), yes(), partial('gitExtensionsLfs'),
			)},
			{label: 'Signed commits (GPG, SSH)', cells: cells(
				planned(),
				partial('gitcometSigning'),
				yes(),
				yes(),
				partial('githubDesktopSigning'),
				unknown('gitExtensionsSigning'),
			)},
		],
	},
	{
		title: 'Integrations',
		rows: [
			{label: 'Pull requests', cells: cells(
				no(),
				paid('gitcometPullRequests'),
				yes('gitkrakenPullRequests'),
				yes('towerPullRequests'),
				partial('githubDesktopPullRequests'),
				partial('gitExtensionsPullRequests'),
			)},
			{label: 'Issue trackers', cells: cells(
				no(), no(), yes('gitkrakenIssues'), partial('towerIssues'), partial('githubDesktopIssues'), no(),
			)},
			{label: 'AI assistance', cells: cells(
				no(),
				paid('gitcometAi'),
				paid('gitkrakenAi'),
				yes('towerAi'),
				yes('githubDesktopAi'),
				no('gitExtensionsAi'),
			)},
		],
	},
];

const source = (label: string, url: string) => ({label, url});

const
	GITCOMET_FEATURES = source('GitComet features', 'https://gitcomet.dev/features'),
	GITCOMET_CHANGELOG = source('GitComet changelog', 'https://gitcomet.dev/changelog'),
	GITCOMET_PRO = source('GitComet Pro', 'https://gitcomet.dev/pro'),
	GITCOMET_README = source('GitComet README', 'https://github.com/Auto-Explore/GitComet'),
	GITKRAKEN_HELP = 'https://help.gitkraken.com/gitkraken-desktop',
	TOWER_FEATURES = source('Tower features', 'https://git-tower.com/features/all-features'),
	TOWER_HELP = 'https://www.git-tower.com/help/guides',
	GITHUB_DESKTOP_DOCS = 'https://docs.github.com/en/desktop',
	GITHUB_DESKTOP_COMMITS = source('GitHub Desktop docs', `${GITHUB_DESKTOP_DOCS}/managing-commits/options-for-managing-commits-in-github-desktop`),
	GITHUB_DESKTOP_CHANGES = source('GitHub Desktop docs', `${GITHUB_DESKTOP_DOCS}/making-changes-in-a-branch/committing-and-reviewing-changes-to-your-project-in-github-desktop`),
	GIT_EXTENSIONS_DOCS = 'https://git-extensions-documentation.readthedocs.io/en/release-7.2',
	GIT_EXTENSIONS_SETTINGS = source('Git Extensions settings', `${GIT_EXTENSIONS_DOCS}/settings.html`);

export const NOTES: Readonly<Record<string, INote>> = {
	gitcometPrice: {
		text: 'The open-source edition is free. Pro costs €4 a month billed yearly or €5 monthly, without VAT, and adds pull-request review, coding-agent sessions and optional AI. Pro is a separate, proprietary build.',
		sources: [GITCOMET_PRO],
	},
	gitkrakenPrice: {
		text: 'The free Community plan works only with local repositories and public remotes. Private remotes need the Pro, Advanced or Business plan; the pricing page does not show their prices.',
		sources: [source('GitKraken pricing', 'https://www.gitkraken.com/pricing')],
	},
	towerPrice: {
		text: 'Basic $69, Pro $129 and Enterprise $149 per user a year. There is no free plan; Pro can be tried for 30 days.',
		sources: [source('Tower pricing', 'https://www.git-tower.com/pricing')],
	},
	githubDesktopLinux: {
		text: 'Linux is not supported by GitHub; Linux builds come from a community fork.',
		sources: [source('GitHub Desktop docs', `${GITHUB_DESKTOP_DOCS}/overview/supported-operating-systems-for-github-desktop`)],
	},
	gitkrakenAccount: {
		text: 'Setup asks you to sign up or sign in at gitkraken.dev before you can work with repositories.',
		sources: [source('GitKraken docs', `${GITKRAKEN_HELP}/open-clone-init/`)],
	},
	towerAccount: {
		text: 'No account is needed, but a licence or a running trial is.',
		sources: [source('Tower FAQ', `${TOWER_HELP}/account/faq/why-account`)],
	},
	githubDesktopAccount: {
		text: 'Signing in to GitHub can be skipped on the welcome screen.',
		sources: [source('GitHub Desktop source', 'https://github.com/desktop/desktop/blob/development/app/src/ui/welcome/start.tsx')],
	},
	towerStack: {
		text: 'WPF on .NET on Windows; native macOS frameworks on the Mac.',
		sources: [source('Tower blog', 'https://www.git-tower.com/blog/how-we-built-tower-3-for-windows/')],
	},
	installerSize: {
		text: 'The macOS Apple Silicon download of the latest release where one exists; Git Extensions only ships for Windows.',
		sources: [
			source('GitComet releases', 'https://github.com/Auto-Explore/GitComet/releases/latest'),
			source('GitKraken download', 'https://www.gitkraken.com/download'),
			source('Tower updates', 'https://updates.fournova.com/updates/tower3-mac/stable'),
			source('GitHub Desktop releases', 'https://github.com/desktop/desktop/releases/latest'),
			source('Git Extensions releases', 'https://github.com/gitextensions/gitextensions/releases/latest'),
		],
	},
	remoteSsh: {
		text: 'Open a repository that lives on another machine and work with it from your computer. GitYak uploads and starts a small helper over SSH by itself, so a Linux x64 server needs nothing but SSH access. None of the other clients documents this; GitKraken supports WSL 2 on Windows.',
		sources: [source('GitKraken docs', `${GITKRAKEN_HELP}/windows-subsystem-for-linux/`)],
	},
	browser: {
		text: 'GitYak\'s server package serves the whole app to any browser. gitkraken.dev is a separate web product for pull requests, not GitKraken Desktop in a browser.',
		sources: [source('GitKraken docs', `${GITKRAKEN_HELP}/pull-requests/`)],
	},
	gityakMultiRepo: {
		text: 'One repository is open at a time; the project bar switches between repositories with one click.',
	},
	githubDesktopMultiRepo: {
		text: 'A list of repositories, one of them active per window.',
		sources: [source('GitHub Desktop changelog', 'https://central.github.com/deployments/desktop/desktop/changelog.json')],
	},
	gitExtensionsMultiRepo: {
		text: 'One repository per window; several windows can be open.',
	},
	towerQuickActions: {
		text: 'Quick Actions (⌘⇧A) jumps to views, branches, tags, commits and files.',
		sources: [source('Tower docs', `${TOWER_HELP}/manage-repositories/quick-actions/mac`)],
	},
	gityakThemes: {
		text: 'Ten built-in themes, one of them a colour-blind friendly light theme, and a live theme editor.',
	},
	gitcometThemes: {
		text: '34 built-in themes and custom themes in JSON.',
		sources: [source('GitComet docs', 'https://github.com/Auto-Explore/GitComet/blob/main/docs/themes.md')],
	},
	gitkrakenThemes: {
		text: 'Built-in light and dark themes; custom themes are turned off since version 11.8.',
		sources: [source('GitKraken docs', `${GITKRAKEN_HELP}/themes/`)],
	},
	towerThemes: {
		text: 'Light and dark mode; custom themes only for syntax colours.',
		sources: [source('Tower blog', 'https://www.git-tower.com/blog/tower-windows-15/')],
	},
	githubDesktopThemes: {
		text: 'Light, dark, or following the system.',
		sources: [source('GitHub Desktop source', 'https://github.com/desktop/desktop/blob/development/app/src/ui/lib/application-theme.ts')],
	},
	gitExtensionsThemes: {
		text: 'Dark and light themes, a colour-blind option and custom themes.',
		sources: [GIT_EXTENSIONS_SETTINGS],
	},
	towerTerminal: {
		text: 'Opens an external terminal such as Terminal, iTerm2, Warp or Ghostty.',
		sources: [source('Tower docs', `${TOWER_HELP}/integration/custom-terminals/mac`)],
	},
	gitExtensionsLanguages: {
		text: 'Translated into ten languages.',
		sources: [source('Git Extensions docs', `${GIT_EXTENSIONS_DOCS}/translations.html`)],
	},
	gitcometUpdates: {
		text: 'Tells you about a new release; installing it goes through your store or package manager.',
		sources: [GITCOMET_CHANGELOG],
	},
	gitkrakenUpdates: {
		text: 'Not described in GitKraken\'s current documentation.',
	},
	gitExtensionsUpdates: {
		text: 'Checks for a new version every week and offers it; it does not install it by itself.',
		sources: [GIT_EXTENSIONS_SETTINGS],
	},
	githubDesktopGraph: {
		text: 'History is a list of commits without a branch graph.',
		sources: [source('GitHub Desktop docs', `${GITHUB_DESKTOP_DOCS}/making-changes-in-a-branch/viewing-the-branch-history-in-github-desktop`)],
	},
	gitcometSearch: {
		text: 'Finds commits by message and filters by file or author; search by hash is not documented.',
		sources: [GITCOMET_CHANGELOG],
	},
	githubDesktopSearch: {
		text: 'Not described in GitHub Desktop\'s documentation.',
	},
	gityakUndo: {
		text: 'No reflog view; Undo/Redo reverts actions made in GitYak (branch, tag, commit, reset, merge, rebase, stash, discard).',
	},
	gitkrakenReflog: {
		text: 'No reflog view; Undo and Redo cover recent actions.',
		sources: [source('GitKraken docs', `${GITKRAKEN_HELP}/undo-and-redo/`)],
	},
	githubDesktopHunks: {
		text: 'Changes are staged by selecting lines; selecting a whole hunk at once is documented only for discarding.',
		sources: [GITHUB_DESKTOP_CHANGES],
	},
	gitExtensionsHunks: {
		text: 'Stages the selected lines; there is no separate action for a hunk.',
		sources: [source('Git Extensions docs', `${GIT_EXTENSIONS_DOCS}/commit.html`)],
	},
	towerSideBySide: {
		text: 'Not described in Tower\'s documentation.',
	},
	gitExtensionsSideBySide: {
		text: 'Patch and word-diff views; side by side only through Difftastic or an external diff tool.',
		sources: [GIT_EXTENSIONS_SETTINGS],
	},
	gitkrakenImageDiff: {
		text: 'Not described in GitKraken\'s documentation.',
		sources: [source('GitKraken docs', `${GITKRAKEN_HELP}/diff/`)],
	},
	gitExtensionsImageDiff: {
		text: 'Shows an image, but does not compare two versions of it.',
		sources: [source('Git Extensions releases', 'https://github.com/gitextensions/gitextensions/releases')],
	},
	gitkrakenConflicts: {
		text: 'The merge conflict editor needs a paid licence.',
		sources: [source('GitKraken docs', `${GITKRAKEN_HELP}/branching-and-merging/`)],
	},
	towerConflicts: {
		text: 'The Conflict Wizard picks a side per conflict; there is no editor to write the result by hand.',
		sources: [TOWER_FEATURES],
	},
	githubDesktopConflicts: {
		text: 'Conflicts are resolved in a text editor, on the command line or in another tool.',
		sources: [source('GitHub Desktop docs', `${GITHUB_DESKTOP_DOCS}/working-with-your-remote-repository-on-github-or-github-enterprise/syncing-your-branch-in-github-desktop`)],
	},
	gitExtensionsConflicts: {
		text: 'Conflicts open in the configured merge tool, such as KDiff3.',
		sources: [GIT_EXTENSIONS_SETTINGS],
	},
	gitcometExternalTools: {
		text: 'GitComet can itself be git\'s difftool and mergetool; opening other tools from it is not documented.',
		sources: [GITCOMET_README],
	},
	gityakRebase: {
		text: 'Reorder, reword, squash, fixup and drop; no stop to edit a commit.',
	},
	gitkrakenRebase: {
		text: 'The documentation lists pick, reword, squash and drop.',
		sources: [source('GitKraken docs', `${GITKRAKEN_HELP}/interactive-rebase/`)],
	},
	githubDesktopRebase: {
		text: 'Squash, reorder and amend by drag and drop; only the latest commit can be reworded, and commits cannot be dropped.',
		sources: [GITHUB_DESKTOP_COMMITS],
	},
	gitExtensionsRebase: {
		text: 'A text editor for git\'s rebase list, without a graphical editor.',
		sources: [source('Git Extensions docs', `${GIT_EXTENSIONS_DOCS}/modify_history.html`)],
	},
	gitcometDrag: {
		text: 'Drag and drop only reorders commits in an interactive rebase.',
		sources: [GITCOMET_FEATURES],
	},
	githubDesktopDrag: {
		text: 'Commits can be dragged onto a branch to cherry-pick them, or onto each other to squash; a branch cannot be dragged to merge it.',
		sources: [source('GitHub Desktop docs', `${GITHUB_DESKTOP_DOCS}/managing-commits/cherry-picking-a-commit-in-github-desktop`)],
	},
	gitcometReset: {
		text: 'Cherry-pick and revert are there; reset is not documented.',
		sources: [GITCOMET_CHANGELOG],
	},
	githubDesktopReset: {
		text: 'Resets only back to the last pushed commit.',
		sources: [GITHUB_DESKTOP_COMMITS],
	},
	githubDesktopStash: {
		text: 'Stashes and restores the changes of the current branch; a list of several stashes is not documented.',
		sources: [source('GitHub Desktop docs', `${GITHUB_DESKTOP_DOCS}/making-changes-in-a-branch/stashing-changes-in-github-desktop`)],
	},
	githubDesktopTags: {
		text: 'Tags are pushed with the commit, and only tags not yet pushed can be deleted.',
		sources: [source('GitHub Desktop docs', `${GITHUB_DESKTOP_DOCS}/managing-commits/managing-tags-in-github-desktop`)],
	},
	githubDesktopSubmodules: {
		text: 'Shows changes in submodules, but cannot add or update them.',
		sources: [source('GitHub blog', 'https://github.blog/changelog/2022-10-04-github-desktop-improves-submodule-support-and-now-supports-multi-commit-diffing/')],
	},
	gitExtensionsLfs: {
		text: 'Through a third-party plugin.',
		sources: [source('NuGet', 'https://www.nuget.org/packages/GitExtensions.ZimerfeldLFS')],
	},
	gitcometSigning: {
		text: 'Shows whether commits are signed; making signed commits is not documented.',
		sources: [source('GitComet docs', 'https://github.com/Auto-Explore/GitComet/blob/main/docs/commit-signatures.md')],
	},
	githubDesktopSigning: {
		text: 'Signs only when git itself is set up to sign every commit; there is no setting in the app.',
		sources: [source('GitHub docs', 'https://docs.github.com/en/authentication/managing-commit-signature-verification/signing-commits')],
	},
	gitExtensionsSigning: {
		text: 'Not described in Git Extensions\' documentation.',
	},
	gitcometPullRequests: {
		text: 'Pro reviews, approves and merges pull requests on GitHub, GitLab, Azure DevOps, Bitbucket, Gitea and Forgejo.',
		sources: [GITCOMET_PRO],
	},
	gitkrakenPullRequests: {
		text: 'GitHub, GitLab, Bitbucket and Azure DevOps; private repositories need a paid plan.',
		sources: [source('GitKraken docs', `${GITKRAKEN_HELP}/pull-requests/`)],
	},
	towerPullRequests: {
		text: 'GitHub, GitLab, Bitbucket, Azure DevOps, Gitea, Forgejo and Codeberg; self-hosted servers need Pro.',
		sources: [TOWER_FEATURES],
	},
	githubDesktopPullRequests: {
		text: 'GitHub only: lists pull requests and their checks, and opens the browser to create one; it cannot comment.',
		sources: [source('GitHub Desktop docs', `${GITHUB_DESKTOP_DOCS}/working-with-your-remote-repository-on-github-or-github-enterprise/viewing-a-pull-request-in-github-desktop`)],
	},
	gitExtensionsPullRequests: {
		text: 'A GitHub plugin lists and creates pull requests.',
		sources: [source('Git Extensions docs', `${GIT_EXTENSIONS_DOCS}/github.html`)],
	},
	gitkrakenIssues: {
		text: 'Jira, GitHub, GitLab and Trello; private repositories need a paid plan.',
		sources: [source('GitKraken docs', `${GITKRAKEN_HELP}/`)],
	},
	towerIssues: {
		text: 'Issue numbers in commit messages link to the issue.',
		sources: [TOWER_FEATURES],
	},
	githubDesktopIssues: {
		text: 'Opens the browser to create a GitHub issue.',
	},
	gitcometAi: {
		text: 'Pro writes commit messages, explanations and pull-request descriptions with your own provider or a local model.',
		sources: [GITCOMET_PRO],
	},
	gitkrakenAi: {
		text: 'Commit messages, explanations and pull-request descriptions with a paid subscription.',
		sources: [source('GitKraken docs', `${GITKRAKEN_HELP}/gkd-gitkraken-ai/`)],
	},
	towerAi: {
		text: 'Commit messages through Claude Code, Codex or Gemini CLI installed on your computer.',
		sources: [source('Tower docs', `${TOWER_HELP}/working-copy/committing-with-ai/mac`)],
	},
	githubDesktopAi: {
		text: 'Commit messages with GitHub Copilot, which needs a Copilot plan.',
		sources: [source('GitHub Desktop docs', `${GITHUB_DESKTOP_DOCS}/configuring-and-customizing-github-desktop/configuring-copilot-in-github-desktop`)],
	},
	gitExtensionsAi: {
		text: 'Only through a third-party plugin.',
		sources: [source('NuGet', 'https://www.nuget.org/packages/GitExtensions.AITools')],
	},
};

export const BENCHMARK: IBenchmark = {
	repos: [
		{id: 'git', label: 'git/git', url: 'https://github.com/git/git', detail: 'a large, active repository'},
		{id: 'linux', label: 'torvalds/linux', url: 'https://github.com/torvalds/linux', detail: 'one of the largest public repositories; a stress test'},
	],
	results: {},
	unavailable: {gitExtensions: 'n/a (Windows only)'},
};
