// Types and pure helpers of the comparison page (compare/index.html). No DOM here, so the
// rules can be tested in node; render.ts turns them into elements.

export type TClientId = 'gityak' | 'gitcomet' | 'gitkraken' | 'tower' | 'githubDesktop' | 'gitExtensions';

/**
 * yes / no: the feature is there or not. partial: there with limits the note explains.
 * planned: GitYak only, on the roadmap. paid: only in a paid plan. unknown: the vendor does not
 * document it. text: a free value such as a price or a platform list.
 */
export type TCellKind = 'yes' | 'no' | 'partial' | 'planned' | 'paid' | 'unknown' | 'text';

export interface ICell {
	kind: TCellKind;
	/** The value of a text cell. */
	text?: string;
	/** Key into NOTES. */
	note?: string;
	/** Filled in at runtime from the release manifest (see compare.ts). */
	fill?: 'gityak-size';
}

export interface IClient {
	id: TClientId;
	name: string;
	version: string;
	url: string;
}

export interface IRow {
	label: string;
	/** A note on the whole row, shown next to its label. */
	note?: string;
	cells: Record<TClientId, ICell>;
}

export interface ICategory {
	title: string;
	rows: Array<IRow>;
}

export interface ISource {
	label: string;
	url: string;
}

export interface INote {
	text: string;
	sources?: Array<ISource>;
}

export type TBenchmarkRepo = 'git' | 'linux';
export type TBenchmarkMetric = 'timeToOpen' | 'memory' | 'cpu';

export interface IBenchmark {
	repos: Array<{id: TBenchmarkRepo; label: string; url: string; detail: string}>;
	/** Measured values, e.g. "1.2 s", "310 MB", "0.4 %". Missing until measured. */
	results: Partial<Record<TClientId, Partial<Record<TBenchmarkRepo, Partial<Record<TBenchmarkMetric, string>>>>>>;
	/** Clients that cannot be measured on the benchmark machine, with the reason shown instead. */
	unavailable: Partial<Record<TClientId, string>>;
}

/** What a cell shows, the text a screen reader says for it, and its style modifier. */
export interface ICellView {
	text: string;
	label: string;
	modifier: TCellKind;
}

export function describeCell(cell: ICell): ICellView {
	switch (cell.kind) {
		case 'yes':
			return {text: '✓', label: 'Yes', modifier: 'yes'};
		case 'no':
			return {text: '—', label: 'No', modifier: 'no'};
		case 'partial':
			return {text: 'Partial', label: 'Partial', modifier: 'partial'};
		case 'planned':
			return {text: 'Planned', label: 'Planned', modifier: 'planned'};
		case 'paid':
			return {text: 'Paid', label: 'Paid plan only', modifier: 'paid'};
		case 'unknown':
			return {text: '?', label: 'Not documented', modifier: 'unknown'};
		case 'text':
			return {text: cell.text ?? '', label: cell.text ?? '', modifier: 'text'};
	}
}

/**
 * Numbers the notes 1, 2, 3… in reading order: row by row, the row's own note first, then its
 * cells left to right in column order. A note used twice keeps its first number.
 */
export function numberNotes(categories: ReadonlyArray<ICategory>, clients: ReadonlyArray<IClient>): Map<string, number> {
	const numbers = new Map<string, number>();
	const add = (key?: string) => {
		if (key && !numbers.has(key)) {
			numbers.set(key, numbers.size + 1);
		}
	};

	categories.forEach(category => category.rows.forEach(row => {
		add(row.note);
		clients.forEach(client => add(row.cells[client.id].note));
	}));

	return numbers;
}

/** A benchmark value, the reason a client cannot be measured, or a dash until it is measured. */
export function benchmarkValue(benchmark: IBenchmark, client: TClientId, repo: TBenchmarkRepo, metric: TBenchmarkMetric): string {
	return benchmark.results[client]?.[repo]?.[metric] ?? benchmark.unavailable[client] ?? '—';
}
