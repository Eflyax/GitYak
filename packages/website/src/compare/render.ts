import {el} from '../releases';
import {benchmarkValue, describeCell} from './model';
import type {IBenchmark, ICategory, ICell, IClient, INote, TBenchmarkMetric, TBenchmarkRepo} from './model';

function noteRef(number: number | undefined): Array<Node> {
	return number === undefined
		? []
		: [el('sup', {class: 'compare__ref'}, el('a', {href: `#note-${number}`, 'aria-label': `Note ${number}`}, String(number)))];
}

function cellContent(cell: ICell): Array<Node | string> {
	const view = describeCell(cell);

	switch (view.modifier) {
		case 'text':
			return [view.text];
		case 'yes':
		case 'no':
		case 'unknown':
			return [
				el('span', {class: `compare__mark compare__mark--${view.modifier}`, 'aria-hidden': 'true'}, view.text),
				el('span', {class: 'sr-only'}, view.label),
			];
		default:
			return [el('span', {class: `compare__pill compare__pill--${view.modifier}`, title: view.label}, view.text)];
	}
}

export function renderCompareTable(
	categories: ReadonlyArray<ICategory>,
	clients: ReadonlyArray<IClient>,
	noteNumbers: Map<string, number>,
): HTMLElement {
	const head = el('tr', {},
		el('th', {scope: 'col', class: 'compare__corner'}, el('span', {class: 'sr-only'}, 'Feature')),
		...clients.map(client => el('th', {scope: 'col', class: `compare__client compare__col--${client.id}`},
			el('a', {href: client.url, ...(client.url.startsWith('http') ? {rel: 'noopener'} : {})}, client.name),
			el('span', {class: 'compare__version', ...(client.id === 'gityak' ? {'data-fill': 'gityak-version'} : {})}, client.version),
		)),
	);

	const body = categories.flatMap(category => [
		el('tr', {class: 'compare__category'},
			el('th', {scope: 'colgroup', colspan: String(clients.length + 1)}, el('span', {}, category.title))),
		...category.rows.map(row => el('tr', {},
			el('th', {scope: 'row', class: 'compare__feature'}, row.label, ...noteRef(row.note ? noteNumbers.get(row.note) : undefined)),
			...clients.map(client => {
				const cell = row.cells[client.id];

				return el('td', {
					class: `compare__cell compare__cell--${cell.kind} compare__col--${client.id}`,
					...(cell.fill ? {'data-fill': cell.fill} : {}),
				}, ...cellContent(cell), ...noteRef(cell.note ? noteNumbers.get(cell.note) : undefined));
			}),
		)),
	]);

	return el('div', {class: 'compare__scroll'},
		el('table', {class: 'compare__table'}, el('thead', {}, head), el('tbody', {}, ...body)));
}

export function renderNotes(notes: Readonly<Record<string, INote>>, noteNumbers: Map<string, number>): Array<HTMLElement> {
	return [...noteNumbers].map(([key, number]) => {
		const note = notes[key];
		const sources = note.sources ?? [];

		return el('li', {id: `note-${number}`, value: String(number)},
			note.text,
			...(sources.length
				? [' ', el('span', {class: 'muted'}, 'Source: '), ...sources.flatMap((source, index) => [
					...(index ? [', '] : []),
					el('a', {href: source.url, rel: 'noopener'}, source.label),
				])]
				: []),
		);
	});
}

const METRICS: Array<{id: TBenchmarkMetric; label: string}> = [
	{id: 'timeToOpen', label: 'Time to open'},
	{id: 'memory', label: 'Memory'},
	{id: 'cpu', label: 'CPU when idle'},
];

export function renderBenchmark(benchmark: IBenchmark, clients: ReadonlyArray<IClient>): Array<HTMLElement> {
	return benchmark.repos.map(repo => el('div', {class: 'benchmark'},
		el('h3', {class: 'benchmark__title'},
			el('a', {href: repo.url, rel: 'noopener'}, repo.label),
			' ',
			el('span', {class: 'muted'}, `· ${repo.detail}`),
		),
		el('div', {class: 'compare__scroll'},
			el('table', {class: 'compare__table benchmark__table'},
				el('thead', {}, el('tr', {},
					el('th', {scope: 'col'}, 'Client'),
					el('th', {scope: 'col'}, 'Version'),
					...METRICS.map(metric => el('th', {scope: 'col'}, metric.label)),
				)),
				el('tbody', {}, ...clients.map(client => el('tr', {class: client.id === 'gityak' ? 'benchmark__row--gityak' : ''},
					el('th', {scope: 'row'}, client.name),
					el('td', {class: 'muted'}, client.version),
					...METRICS.map(metric => el('td', {}, benchmarkValue(benchmark, client.id, repo.id as TBenchmarkRepo, metric.id))),
				))),
			),
		),
	));
}
