import {describe, it, expect} from 'vitest';
import {parseFilePatch, buildPatch, buildLinePatch, lineTargets} from './patch';

const SINGLE_HUNK = `diff --git a/file.txt b/file.txt
index 83db48f..bf269f4 100644
--- a/file.txt
+++ b/file.txt
@@ -1,3 +1,4 @@
 line1
+added
 line2
 line3
`;

const TWO_HUNKS = `diff --git a/file.txt b/file.txt
index 83db48f..bf269f4 100644
--- a/file.txt
+++ b/file.txt
@@ -1,3 +1,4 @@
 line1
+added at top
 line2
 line3
@@ -20,3 +21,3 @@ function tail()
 line20
-line21
+line21 changed
 line22
`;

describe('parseFilePatch', () => {
	it('returns the header lines that precede the first hunk', () => {
		const patch = parseFilePatch(SINGLE_HUNK);

		expect(patch?.header).toEqual([
			'diff --git a/file.txt b/file.txt',
			'index 83db48f..bf269f4 100644',
			'--- a/file.txt',
			'+++ b/file.txt',
		]);
	});

	it('parses the line ranges of a single hunk', () => {
		const patch = parseFilePatch(SINGLE_HUNK);

		expect(patch?.hunks).toHaveLength(1);
		expect(patch?.hunks[0]).toMatchObject({
			header: '@@ -1,3 +1,4 @@',
			oldStart: 1,
			oldCount: 3,
			newStart: 1,
			newCount: 4,
		});
	});

	it('keeps the body lines of a hunk verbatim', () => {
		const patch = parseFilePatch(SINGLE_HUNK);

		expect(patch?.hunks[0]?.lines).toEqual([
			' line1',
			'+added',
			' line2',
			' line3',
		]);
	});

	it('splits a diff into one entry per hunk', () => {
		const patch = parseFilePatch(TWO_HUNKS);

		expect(patch?.hunks).toHaveLength(2);
		expect(patch?.hunks[1]).toMatchObject({oldStart: 20, oldCount: 3, newStart: 21, newCount: 3});
	});

	it('defaults an omitted count to 1', () => {
		const patch = parseFilePatch(`diff --git a/f b/f
--- a/f
+++ b/f
@@ -4 +4 @@
-old
+new
`);

		expect(patch?.hunks[0]).toMatchObject({oldStart: 4, oldCount: 1, newStart: 4, newCount: 1});
	});

	it('keeps the no-newline marker as part of the hunk body', () => {
		const patch = parseFilePatch(`diff --git a/f b/f
--- a/f
+++ b/f
@@ -1,2 +1,2 @@
 a
-b
\\ No newline at end of file
+B
\\ No newline at end of file
`);

		expect(patch?.hunks[0]?.lines).toEqual([
			' a',
			'-b',
			'\\ No newline at end of file',
			'+B',
			'\\ No newline at end of file',
		]);
	});

	it('keeps rename metadata in the header of a renamed file with content changes', () => {
		const patch = parseFilePatch(`diff --git a/old.txt b/new.txt
similarity index 87%
rename from old.txt
rename to new.txt
index 83db48f..bf269f4 100644
--- a/old.txt
+++ b/new.txt
@@ -1,3 +1,3 @@
 a
-b
+B
 c
`);

		expect(patch?.header).toContain('rename from old.txt');
		expect(patch?.header).toContain('rename to new.txt');
		expect(patch?.hunks).toHaveLength(1);
	});

	it('keeps mode-change metadata in the header', () => {
		const patch = parseFilePatch(`diff --git a/s.sh b/s.sh
old mode 100644
new mode 100755
index 83db48f..bf269f4
--- a/s.sh
+++ b/s.sh
@@ -1,2 +1,2 @@
 #!/bin/sh
-echo a
+echo b
`);

		expect(patch?.header).toContain('old mode 100644');
		expect(patch?.header).toContain('new mode 100755');
	});

	it('returns null for empty input', () => {
		expect(parseFilePatch('')).toBeNull();
		expect(parseFilePatch('   \n')).toBeNull();
	});

	it('returns null for a binary file, which has no stageable hunks', () => {
		const patch = parseFilePatch(`diff --git a/img.png b/img.png
index 1234567..89abcde 100644
Binary files a/img.png and b/img.png differ
`);

		expect(patch).toBeNull();
	});

	it('returns null for a pure rename, which has no hunks', () => {
		const patch = parseFilePatch(`diff --git a/old.txt b/new.txt
similarity index 100%
rename from old.txt
rename to new.txt
`);

		expect(patch).toBeNull();
	});
});

describe('buildPatch', () => {
	it('emits the file header followed by only the requested hunk', () => {
		const patch = parseFilePatch(TWO_HUNKS)!;

		expect(buildPatch(patch, patch.hunks[1]!)).toBe(`diff --git a/file.txt b/file.txt
index 83db48f..bf269f4 100644
--- a/file.txt
+++ b/file.txt
@@ -20,3 +21,3 @@ function tail()
 line20
-line21
+line21 changed
 line22
`);
	});

	it('round-trips a single-hunk diff unchanged', () => {
		const patch = parseFilePatch(SINGLE_HUNK)!;

		expect(buildPatch(patch, patch.hunks[0]!)).toBe(SINGLE_HUNK);
	});

	it('ends the patch with a newline so git apply accepts it', () => {
		const patch = parseFilePatch(TWO_HUNKS)!;

		expect(buildPatch(patch, patch.hunks[0]!).endsWith('\n')).toBe(true);
	});
});

const MULTI = `diff --git a/f b/f
--- a/f
+++ b/f
@@ -1,4 +1,4 @@ fn head()
 a
-b
+B
-c
+C
 d
`;

const
	PLAIN_HEAD = 'diff --git a/f b/f\n--- a/f\n+++ b/f\n',
	// "a\nb" (no trailing newline) becomes "a\nb\nc\n"
	EOF_PATCH = `${PLAIN_HEAD}@@ -1,2 +1,3 @@\n a\n-b\n\\ No newline at end of file\n+b\n+c\n`;

describe('buildLinePatch', () => {
	const
		patch = parseFilePatch(MULTI)!,
		hunk = patch.hunks[0]!,
		head = 'diff --git a/f b/f\n--- a/f\n+++ b/f\n';

	it('forward: keeps the chosen added line and turns the other removals into context', () => {
		expect(buildLinePatch(patch, hunk, new Set([2]), 'forward')).toBe(
			`${head}@@ -1,4 +1,5 @@ fn head()\n a\n b\n+B\n c\n d\n`);
	});

	it('forward: keeps only the chosen removed line', () => {
		expect(buildLinePatch(patch, hunk, new Set([1]), 'forward')).toBe(
			`${head}@@ -1,4 +1,3 @@ fn head()\n a\n-b\n c\n d\n`);
	});

	it('reverse: turns unchosen additions into context and drops unchosen removals', () => {
		expect(buildLinePatch(patch, hunk, new Set([2]), 'reverse')).toBe(
			`${head}@@ -1,3 +1,4 @@ fn head()\n a\n+B\n C\n d\n`);
	});

	it('keeps several chosen lines', () => {
		expect(buildLinePatch(patch, hunk, new Set([1, 2]), 'forward')).toBe(
			`${head}@@ -1,4 +1,4 @@ fn head()\n a\n-b\n+B\n c\n d\n`);
	});

	it('returns null when nothing changed remains', () => {
		expect(buildLinePatch(patch, hunk, new Set(), 'forward')).toBeNull();
	});

	it('emits explicit counts for a hunk whose header omitted them', () => {
		const single = parseFilePatch('diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-x\n+y\n')!;

		expect(buildLinePatch(single, single.hunks[0]!, new Set([1]), 'forward')).toContain('@@ -1,1 +1,2 @@');
	});

	it('keeps CRLF line endings verbatim', () => {
		const crlf = parseFilePatch('diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-x\r\n+y\r\n')!;

		expect(buildLinePatch(crlf, crlf.hunks[0]!, new Set([1]), 'forward')).toBe(
			`${head}@@ -1,1 +1,2 @@\n x\r\n+y\r\n`);
	});

	it('keeps the rename header untouched', () => {
		const renamed = parseFilePatch(
			'diff --git a/a b/b\nsimilarity index 90%\nrename from a\nrename to b\n--- a/a\n+++ b/b\n@@ -1 +1 @@\n-x\n+y\n')!;

		expect(buildLinePatch(renamed, renamed.hunks[0]!, new Set([1]), 'forward')!.startsWith(
			'diff --git a/a b/b\nsimilarity index 90%\nrename from a\nrename to b\n--- a/a\n+++ b/b\n')).toBe(true);
	});

	describe('no-newline marker', () => {
		const
			eof = parseFilePatch(EOF_PATCH)!,
			eofHunk = eof.hunks[0]!;

		it('a kept removed line carries its marker', () => {
			expect(buildLinePatch(eof, eofHunk, new Set([1]), 'forward')).toBe(
				`${head}@@ -1,2 +1,1 @@\n a\n-b\n\\ No newline at end of file\n`);
		});

		it('returns null when the marker would land on a context line that is not last', () => {
			expect(buildLinePatch(eof, eofHunk, new Set([3]), 'forward')).toBeNull();
			expect(buildLinePatch(eof, eofHunk, new Set([4]), 'forward')).toBeNull();
		});

		it('allows a marker on the last line of the hunk', () => {
			const added = parseFilePatch(`${head}@@ -1 +1,2 @@\n a\n+b\n\\ No newline at end of file\n`)!;

			expect(buildLinePatch(added, added.hunks[0]!, new Set([1]), 'forward')).toBe(
				`${head}@@ -1,1 +1,2 @@\n a\n+b\n\\ No newline at end of file\n`);
		});
	});
});

describe('lineTargets', () => {
	it('maps removed lines to the original side and added lines to the modified side', () => {
		const patch = parseFilePatch(MULTI)!;

		expect(lineTargets(patch, patch.hunks[0]!, 'forward')).toEqual([
			{index: 1, side: 'original', line: 2},
			{index: 2, side: 'modified', line: 2},
			{index: 3, side: 'original', line: 3},
			{index: 4, side: 'modified', line: 3},
		]);
	});

	it('starts counting at the hunk start lines', () => {
		const patch = parseFilePatch(
			`${PLAIN_HEAD}@@ -20,3 +21,3 @@\n line20\n-line21\n+line21 changed\n line22\n`)!;

		expect(lineTargets(patch, patch.hunks[0]!, 'forward')).toEqual([
			{index: 1, side: 'original', line: 21},
			{index: 2, side: 'modified', line: 22},
		]);
	});

	it('skips lines whose single-line patch is unsafe', () => {
		const eof = parseFilePatch(EOF_PATCH)!;

		expect(lineTargets(eof, eof.hunks[0]!, 'forward')).toEqual([
			{index: 1, side: 'original', line: 2},
		]);
	});

	it('returns nothing for a new file', () => {
		const added = parseFilePatch(
			'diff --git a/f b/f\nnew file mode 100644\n--- /dev/null\n+++ b/f\n@@ -0,0 +1,2 @@\n+a\n+b\n')!;

		expect(lineTargets(added, added.hunks[0]!, 'forward')).toEqual([]);
	});

	it('returns nothing for a deleted file', () => {
		const removed = parseFilePatch(
			'diff --git a/f b/f\ndeleted file mode 100644\n--- a/f\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b\n')!;

		expect(lineTargets(removed, removed.hunks[0]!, 'forward')).toEqual([]);
	});
});
