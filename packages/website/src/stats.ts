// The password-protected statistics page (/stats/, deploy/nginx-gityak.com.conf): the same
// numbers `yarn usage` and `yarn downloads` print, computed in the browser from the server's
// logs with the same parsers, so the server runs nothing new.
import './styles/main.scss';
import {RELEASE_PLATFORMS} from '@git-yak/protocol';
import {countBy, parseDownloads} from '../../../scripts/downloads/downloadLog';
import type {IDownload} from '../../../scripts/downloads/downloadLog';
import {activeInstalls, byMonth, daysBefore, latestPerInstall, parsePings} from '../../../scripts/usage/usageLog';
import type {IPing} from '../../../scripts/usage/usageLog';
import {loadLog} from './statsLogs';

type TRow = [string, ...Array<number>];

const DAILY_DAYS = 14;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);

	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;

	return node;
}

function platformLabel(platform: string): string {
	return RELEASE_PLATFORMS.find(p => p.platform === platform)?.label ?? platform;
}

function tiles(items: Array<[string, number | string]>): HTMLElement {
	const row = el('div', 'stats__tiles');

	for (const [label, value] of items) {
		const tile = el('div', 'stats__tile');

		tile.append(el('div', 'stats__value', String(value)), el('div', 'stats__label', label));
		row.append(tile);
	}

	return row;
}

/** A table whose first number column also gets a bar, scaled to the column's largest value. */
function table(title: string, columns: Array<string>, rows: Array<TRow>): HTMLElement {
	const
		block = el('div', 'stats__block'),
		tableEl = el('table', 'stats__table'),
		head = el('tr'),
		max = Math.max(1, ...rows.map(row => row[1] ?? 0));

	block.append(el('h3', 'stats__heading', title));

	if (!rows.length) {
		block.append(el('p', 'muted', 'Nothing yet.'));

		return block;
	}

	for (const [index, column] of columns.entries()) {
		head.append(el('th', index ? 'stats__num' : undefined, column));
	}

	head.append(el('th'));
	tableEl.append(head);

	for (const [name, ...counts] of rows) {
		const
			tr = el('tr'),
			barCell = el('td', 'stats__bar-cell'),
			bar = el('div', 'stats__bar');

		tr.append(el('td', undefined, name));

		for (const count of counts) {
			tr.append(el('td', 'stats__num', String(count)));
		}

		if (counts[0]) {
			bar.style.width = `${(counts[0] / max) * 100}%`;
			barCell.append(bar);
		}

		tr.append(barCell);
		tableEl.append(tr);
	}

	block.append(tableEl);

	return block;
}

function section(title: string, lead: string, ...content: Array<HTMLElement>): HTMLElement {
	const node = el('section', 'stats__section');

	node.append(el('h2', 'stats__title', title), el('p', 'muted', lead), ...content);

	return node;
}

function grid(...blocks: Array<HTMLElement>): HTMLElement {
	const node = el('div', 'stats__grid');

	node.append(...blocks);

	return node;
}

function span(times: Array<string>): string {
	const sorted = [...times].sort();

	return sorted.length ? `${sorted[0]!.slice(0, 10)} – ${sorted.at(-1)!.slice(0, 10)}` : 'no data yet';
}

function usageSection(pings: Array<IPing>, today: string): HTMLElement {
	const
		current = latestPerInstall(pings, today, 30),
		daily: Array<TRow> = Array.from({length: DAILY_DAYS}, (_, i) => {
			const day = daysBefore(today, i);

			return [day, activeInstalls(pings, day, 1)];
		});

	return section(
		'App usage',
		`Anonymous daily pings of the desktop app (${pings.length} pings, ${span(pings.map(p => p.day))}, UTC days).`,
		tiles([
			['active today', activeInstalls(pings, today, 1)],
			['active in 7 days', activeInstalls(pings, today, 7)],
			['active in 30 days', activeInstalls(pings, today, 30)],
			['installs in all', new Set(pings.map(p => p.installId)).size],
		]),
		grid(
			table('Platform (active in 30 days)', ['Platform', 'Installs'], countBy(current, p => platformLabel(p.platform))),
			table('Version (active in 30 days)', ['Version', 'Installs'], countBy(current, p => p.version)),
			table(`Active installs per day (last ${DAILY_DAYS})`, ['Day', 'Installs'], daily),
			table('By month', ['Month', 'Active', 'New'], byMonth(pings).reverse().map(m => [m.month, m.active, m.new])),
		),
	);
}

function downloadsSection(downloads: Array<IDownload>): HTMLElement {
	const updates = downloads.filter(d => d.source !== 'web');

	return section(
		'Downloads',
		`Installer downloads from the server log (${span(downloads.map(d => d.time))}).`,
		tiles([
			['downloads in all', downloads.length],
			['website and direct links', downloads.length - updates.length],
			['from the update notification', downloads.filter(d => d.source === 'app').length],
			['installed by the in-app updater', downloads.filter(d => d.source === 'update').length],
			['networks', new Set(downloads.map(d => d.client)).size],
		]),
		grid(
			table('By platform', ['Platform', 'Downloads'], countBy(downloads, d => platformLabel(d.platform))),
			table('By version', ['Version', 'Downloads'], countBy(downloads, d => d.version)),
			table('By month', ['Month', 'Downloads'], countBy(downloads, d => d.time.slice(0, 7)).sort((a, b) => b[0].localeCompare(a[0]))),
			table('Updates in the app', ['From → to', 'Downloads'], countBy(updates, d => `${d.fromVersion ?? '?'} → ${d.version}`)),
		),
	);
}

async function render(root: HTMLElement): Promise<void> {
	try {
		const [pingText, downloadText] = await Promise.all([loadLog('ping'), loadLog('downloads')]);
		const today = new Date().toISOString().slice(0, 10);

		root.replaceChildren(
			usageSection(parsePings(pingText), today),
			downloadsSection(parseDownloads(downloadText)),
			el('p', 'muted stats__updated', `Loaded ${new Date().toLocaleString()}.`),
		);
	}
	catch (err: unknown) {
		root.replaceChildren(el('p', 'stats__error', `Could not load the logs: ${err instanceof Error ? err.message : String(err)}`));
	}
}

const root = document.querySelector<HTMLElement>('[data-stats]');

if (root) {
	void render(root);
}
