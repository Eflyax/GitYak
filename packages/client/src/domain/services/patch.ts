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

/**
 * Re-emits one hunk with only the lines at the `keep` indexes (into `hunk.lines`) as changes.
 * The changes left out must not take part in the apply, so they are rewritten by what the
 * patch is applied against: forward applies to the old side, so an unchosen removal stays as
 * context and an unchosen addition is dropped; reverse applies to the new side, so it is
 * the other way round. The `@@` counts are recomputed, the file header is reused unchanged.
 *
 * A `\ No newline at end of file` marker belongs to the line before it and shares its fate.
 * Returns null when no change remains, or when a marker would end up after a context line
 * that is not the last line of the hunk - git would reject such a patch.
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
		// Whether the line a following marker would belong to survived, and as what.
		previousKind: 'context' | 'change' | 'dropped' = 'dropped',
		contextMarkerAt = -1;

	hunk.lines.forEach((line, index) => {
		const kind = line[0];

		if (kind === '\\') {
			if (previousKind === 'dropped') {
				return;
			}

			lines.push(line);

			if (previousKind === 'context') {
				contextMarkerAt = lines.length - 1;
			}

			return;
		}

		if (kind === ' ') {
			lines.push(line);
			oldCount++;
			newCount++;
			previousKind = 'context';

			return;
		}

		if (keep.has(index)) {
			lines.push(line);
			kind === '-' ? oldCount++ : newCount++;
			hasChange = true;
			previousKind = 'change';

			return;
		}

		if (kind === unchosen) {
			lines.push(' ' + line.slice(1));
			oldCount++;
			newCount++;
			previousKind = 'context';

			return;
		}

		previousKind = 'dropped';
	});

	if (!hasChange) {
		return null;
	}

	// A marker may only close the hunk: anything after it would be appended to a line that
	// is declared to have no newline.
	if (contextMarkerAt !== -1 && contextMarkerAt !== lines.length - 1) {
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
 * Only lines that can be staged on their own are listed - those for which `buildLinePatch`
 * yields a patch. A new or deleted file (`/dev/null` on either side) has nothing to pick
 * from: its hunk is all-or-nothing, so no targets are returned.
 */
export function lineTargets(patch: IFilePatch, hunk: IHunk, direction: TLineDirection): Array<ILineTarget> {
	if (patch.header.some(line => line === '--- /dev/null' || line === '+++ /dev/null')) {
		return [];
	}

	const targets: Array<ILineTarget> = [];

	let
		oldLine = hunk.oldStart,
		newLine = hunk.newStart;

	hunk.lines.forEach((line, index) => {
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

		if (buildLinePatch(patch, hunk, new Set([index]), direction) !== null) {
			targets.push({index, side, line: editorLine});
		}
	});

	return targets;
}
