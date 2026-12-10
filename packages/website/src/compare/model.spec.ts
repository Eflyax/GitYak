import {describe, expect, it} from 'vitest';
import {BENCHMARK, CATEGORIES, CLIENTS, NOTES} from './data';
import {benchmarkValue, describeCell, numberNotes} from './model';
import type {ICategory, ICell, IClient, TClientId} from './model';

const twoClients: Array<IClient> = [
	{id: 'gityak', name: 'GitYak', version: '1', url: '/'},
	{id: 'tower', name: 'Tower', version: '1', url: '/'},
];

function row(label: string, gityak: ICell, tower: ICell, note?: string) {
	return {label, note, cells: {gityak, tower} as Record<TClientId, ICell>};
}

describe('describeCell', () => {
	it('shows a glyph for yes and no, with a spoken label', () => {
		expect(describeCell({kind: 'yes'})).toEqual({text: '✓', label: 'Yes', modifier: 'yes'});
		expect(describeCell({kind: 'no'})).toEqual({text: '—', label: 'No', modifier: 'no'});
	});

	it('names the other states', () => {
		expect(describeCell({kind: 'partial', note: 'x'}).text).toBe('Partial');
		expect(describeCell({kind: 'planned'}).text).toBe('Planned');
		expect(describeCell({kind: 'paid', note: 'x'}).label).toBe('Paid plan only');
		expect(describeCell({kind: 'unknown', note: 'x'})).toEqual({text: '?', label: 'Not documented', modifier: 'unknown'});
	});

	it('shows the value of a text cell', () => {
		expect(describeCell({kind: 'text', text: 'Free'})).toEqual({text: 'Free', label: 'Free', modifier: 'text'});
	});
});

describe('numberNotes', () => {
	it('numbers notes in reading order, row note first, and keeps the first number of a repeated note', () => {
		const categories: Array<ICategory> = [
			{title: 'A', rows: [
				row('one', {kind: 'yes', note: 'b'}, {kind: 'partial', note: 'c'}, 'a'),
				row('two', {kind: 'no'}, {kind: 'partial', note: 'b'}),
			]},
			{title: 'B', rows: [row('three', {kind: 'paid', note: 'd'}, {kind: 'yes'})]},
		];

		expect([...numberNotes(categories, twoClients)]).toEqual([['a', 1], ['b', 2], ['c', 3], ['d', 4]]);
	});

	it('follows the column order, not the order the cells were written in', () => {
		const categories: Array<ICategory> = [
			{title: 'A', rows: [row('one', {kind: 'yes', note: 'first'}, {kind: 'yes', note: 'second'})]},
		];

		expect([...numberNotes(categories, [...twoClients].reverse()).keys()]).toEqual(['second', 'first']);
	});
});

describe('benchmarkValue', () => {
	it('shows a measured value, the reason a client is not measured, or a dash', () => {
		const benchmark = {
			repos: [],
			results: {gityak: {git: {timeToOpen: '1 s'}}},
			unavailable: {gitExtensions: 'n/a (Windows only)'},
		};

		expect(benchmarkValue(benchmark, 'gityak', 'git', 'timeToOpen')).toBe('1 s');
		expect(benchmarkValue(benchmark, 'gityak', 'git', 'memory')).toBe('—');
		expect(benchmarkValue(benchmark, 'gityak', 'linux', 'timeToOpen')).toBe('—');
		expect(benchmarkValue(benchmark, 'gitExtensions', 'git', 'cpu')).toBe('n/a (Windows only)');
	});
});

describe('comparison data', () => {
	const allCells = CATEGORIES.flatMap(category => category.rows.flatMap(row =>
		CLIENTS.map(client => ({row: row.label, client: client.id, cell: row.cells[client.id]}))));

	it('has a value for every client in every row', () => {
		expect(allCells.filter(({cell}) => !cell).map(({row, client}) => `${row} / ${client}`)).toEqual([]);
	});

	it('explains every partial, paid and undocumented value in a note', () => {
		const unexplained = allCells
			.filter(({cell}) => ['partial', 'paid', 'unknown'].includes(cell.kind) && !cell.note)
			.map(({row, client}) => `${row} / ${client}`);

		expect(unexplained).toEqual([]);
	});

	it('uses only notes that exist, and every note is used', () => {
		const used = numberNotes(CATEGORIES, CLIENTS);

		expect([...used.keys()].filter(key => !NOTES[key])).toEqual([]);
		expect(Object.keys(NOTES).filter(key => !used.has(key))).toEqual([]);
	});

	it('marks something planned only for GitYak', () => {
		expect(allCells.filter(({cell, client}) => cell.kind === 'planned' && client !== 'gityak')).toEqual([]);
	});

	it('links every source over https', () => {
		const urls = Object.values(NOTES).flatMap(note => note.sources ?? []).map(source => source.url);

		expect(urls.filter(url => !url.startsWith('https://'))).toEqual([]);
	});

	it('benchmarks only clients that are compared', () => {
		const ids = CLIENTS.map(client => client.id);

		expect([...Object.keys(BENCHMARK.results), ...Object.keys(BENCHMARK.unavailable)]
			.filter(id => !ids.includes(id as TClientId))).toEqual([]);
	});
});
