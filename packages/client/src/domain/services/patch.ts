export interface IHunk {
	/** The `@@ -a,b +c,d @@ …` line, verbatim. */
	header: string
	/** Body lines, verbatim, including any `\ No newline at end of file` marker. */
	lines: ReadonlyArray<string>
	oldStart: number
	oldCount: number
	newStart: number
	newCount: number
}

export interface IFilePatch {
	/** Every line before the first hunk: `diff --git`, `index`, mode, rename, `---`, `+++`. */
	header: ReadonlyArray<string>
	hunks: ReadonlyArray<IHunk>
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Splits the output of `git diff` for a SINGLE file into its header and hunks, so that any
 * subset of those hunks can be handed back to `git apply`. Returns null when the diff has
 * no hunks to stage - an empty diff, a binary file, or a rename with no content change.
 *
 * The lines are kept verbatim: git owns the details (no-newline markers, CRLF, mode and
 * rename metadata) and a re-emitted hunk has to be byte-identical to the one git produced.
 */
export function parseFilePatch(raw: string): IFilePatch | null {
	if (!raw.trim()) {
		return null;
	}

	const
		header: Array<string> = [],
		hunks: Array<IHunk> = [];

	// The hunk being filled, kept as its own mutable array: IHunk exposes the lines as
	// readonly so consumers cannot edit a parsed patch in place.
	let currentLines: Array<string> | null = null;

	for (const line of raw.split('\n')) {
		const match = HUNK_HEADER.exec(line);

		if (match) {
			currentLines = [];

			hunks.push({
				header: line,
				lines: currentLines,
				oldStart: Number(match[1]),
				// An omitted count means one line, not zero.
				oldCount: match[2] === undefined ? 1 : Number(match[2]),
				newStart: Number(match[3]),
				newCount: match[4] === undefined ? 1 : Number(match[4]),
			});

			continue;
		}

		if (!currentLines) {
			header.push(line);
			continue;
		}

		// split('\n') on a trailing newline yields a final empty element that is not part of
		// the hunk; every real body line starts with a space, +, - or a backslash.
		if (line !== '') {
			currentLines.push(line);
		}
	}

	if (!hunks.length) {
		return null;
	}

	return {header, hunks};
}

/** Re-emits the file's header plus exactly one of its hunks, ready for `git apply`. */
export function buildPatch(patch: IFilePatch, hunk: IHunk): string {
	return [...patch.header, hunk.header, ...hunk.lines, ''].join('\n');
}

/** `forward` stages the chosen lines (`git apply --cached`), `reverse` unstages them (`--cached -R`). */
export type TLineDirection = 'forward' | 'reverse';

const HUNK_HEADER_TAIL = / @@(.*)$/;

/** Which sides of the file a body line belongs to: context to both, `-` to the old, `+` to the new. */
type TSides = 'both' | 'old' | 'new';

function sidesOf(kind: string | undefined): TSides {
	return kind === '-' ? 'old' : kind === '+' ? 'new' : 'both';
}

function overlaps(a: TSides, b: TSides): boolean {
	return a === 'both' || b === 'both' || a === b;
}

/**
 * Re-emits one hunk with only the lines at the `keep` indexes (into `hunk.lines`) as changes.
 * The changes left out must not take part in the apply, so they are rewritten by what the
 * patch is applied against: forward applies to the old side, so an unchosen removal stays as
 * context and an unchosen addition is dropped; reverse applies to the new side, so it is
 * the other way round. The `@@` counts are recomputed, the file header is reused unchanged.
 *
 * A `\ No newline at end of file` marker belongs to the line before it and shares its fate.
 * It ends the side(s) that line is on: a `-` line the old side, a `+` line the new side, a
 * context line both. Returns null when no change remains, or when a later line would still
 * add to a side the marker ended. git does not reject such a patch - it glues that line onto
 * the one without a newline (`b` + `c` -> `bc`) and silently corrupts the index.
 */
export function buildLinePatch(
	patch: IFilePatch,
	hunk: IHunk,
	keep: ReadonlySet<number>,
	direction: TLineDirection,
): string | null {
	const
		unchosen = direction === 'forward' ? '-' : '+',
		lines: Array<string> = [];

	let
		oldCount = 0,
		newCount = 0,
		hasChange = false,
		// The sides of the last line emitted, null when that line was dropped.
		previous: TSides | null = null,
		// The sides a marker has ended so far.
		closed: TSides | null = null;

	for (const [index, line] of hunk.lines.entries()) {
		const kind = line[0];

		if (kind === '\\') {
			if (previous !== null) {
				lines.push(line);
				closed = closed === null || closed === previous ? previous : 'both';
			}

			continue;
		}

		const chosen = keep.has(index) && (kind === '-' || kind === '+');

		// What the line becomes: kept verbatim, turned into context, or dropped.
		const [text, sides]: [string, TSides] | [null, null] = kind === ' '
			? [line, 'both']
			: chosen
				? [line, sidesOf(kind)]
				: kind === unchosen
					? [' ' + line.slice(1), 'both']
					: [null, null];

		previous = sides;

		if (text === null || sides === null) {
			continue;
		}

		if (closed !== null && overlaps(closed, sides)) {
			return null;
		}

		lines.push(text);
		hasChange ||= chosen;

		if (sides !== 'new') oldCount++;
		if (sides !== 'old') newCount++;
	}

	if (!hasChange) {
		return null;
	}

	const
		tail = HUNK_HEADER_TAIL.exec(hunk.header)?.[1] ?? '',
		header = `@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@${tail}`;

	return [...patch.header, header, ...lines, ''].join('\n');
}

export interface ILineTarget {
	/** Index into `hunk.lines`. */
	index: number
	/** `original` for a removed line (left editor), `modified` for an added one (right editor). */
	side: 'original' | 'modified'
	/** 1-based line number in the editor of that side. */
	line: number
}

/**
 * Finds where each `+`/`-` line of a hunk sits in the diff editors, so a line can be picked by
 * its editor line number. Context lines advance both sides, a removal only the old one, an
 * addition only the new one, and `\ No newline` markers neither.
 *
 * Only lines that can be staged on their own are listed - exactly those for which
 * `buildLinePatch` with that one index yields a patch. That is decided here from the indexes,
 * without building the patches: only a marker can make a single line unsafe, so a hunk
 * without one lists every change, and the cost is one pass per marker.
 *
 * A new or deleted file (`/dev/null` on either side) has nothing to pick from: its hunk is
 * all-or-nothing, so no targets are returned.
 */
export function lineTargets(patch: IFilePatch, hunk: IHunk, direction: TLineDirection): Array<ILineTarget> {
	if (patch.header.some(line => line === '--- /dev/null' || line === '+++ /dev/null')) {
		return [];
	}

	const
		lines = hunk.lines,
		unchosen = direction === 'forward' ? '-' : '+',
		// Per marker: the line it belongs to, and how many lines after it become context
		// whenever they are not the chosen one (context lines and unchosen changes).
		markers: Array<{at: number; owner: number; contextAfter: number}> = [],
		targets: Array<ILineTarget> = [];

	let
		owner = -1,
		contextBefore = 0;

	lines.forEach((line, index) => {
		const kind = line[0];

		if (kind === '\\') {
			markers.push({at: index, owner, contextAfter: contextBefore});
		}
		else {
			owner = index;

			if (kind === ' ' || kind === unchosen) contextBefore++;
		}
	});

	for (const marker of markers) {
		marker.contextAfter = contextBefore - marker.contextAfter;
	}

	/**
	 * buildLinePatch's marker rule for the one chosen line. A marker whose line survives ends
	 * the side(s) of that line: both for a line that stays (or becomes) context, the chosen
	 * line's own side when it is the chosen line. The patch is unsafe when any line survives
	 * after such a marker: one turned into context touches both sides, and the chosen line
	 * after a both-sides marker does too.
	 */
	function isSafe(chosen: number): boolean {
		for (const {at, owner, contextAfter} of markers) {
			if (owner < 0) continue;

			const ownerKind = lines[owner]![0];

			if (owner !== chosen && ownerKind !== ' ' && ownerKind !== unchosen) continue;

			if (contextAfter > 0 || chosen > at) {
				return false;
			}
		}

		return true;
	}

	let
		oldLine = hunk.oldStart,
		newLine = hunk.newStart;

	lines.forEach((line, index) => {
		const kind = line[0];

		if (kind === ' ') {
			oldLine++;
			newLine++;

			return;
		}

		if (kind !== '-' && kind !== '+') {
			return;
		}

		const
			side = kind === '-' ? 'original' : 'modified',
			editorLine = kind === '-' ? oldLine++ : newLine++;

		if (isSafe(index)) {
			targets.push({index, side, line: editorLine});
		}
	});

	return targets;
}
