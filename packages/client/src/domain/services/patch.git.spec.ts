import {describe, it, expect, beforeAll, afterAll} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseFilePatch, buildLinePatch, lineTargets, type IHunk, type TLineDirection} from './patch';

// Runs the line patches through REAL `git apply --cached [-R]`, so the no-newline rules are
// checked against what git does rather than against strings we expect it to accept.

const hasGit = (() => {
	try {
		execFileSync('git', ['--version'], {stdio: 'ignore'});
		return true;
	}
	catch {
		return false;
	}
})();

const itGit = hasGit ? it : it.skip;

// Keep the user's global config (autocrlf, hooks, signing) out of the temp repos.
const GIT_ENV = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1'};

function git(cwd: string, ...args: Array<string>): string {
	return execFileSync('git', args, {cwd, encoding: 'utf8', env: GIT_ENV});
}

/** base -> target. Forward stages target over base; reverse unstages target back to base. */
const PAIRS: Array<[string, string, string]> = [
	['add after a last line with no newline', 'a\nb', 'a\nb\nc\n'],
	['newline-only change', 'a\nb', 'a\nb\n'],
	['last line changed, neither side has a newline', 'a\nx', 'a\ny'],
	['newline removed', 'a\nb\n', 'a\nb'],
	['context with a marker closes the hunk', 'a\nb\nc', 'a\nX\nc'],
	['added last line without a newline', 'a\nb\n', 'a\nb\nc'],
	['insert before a last line with no newline', 'a\nb', 'a\nc\nb'],
	['several changes ending without newlines', '1\n2\n3\n4', '1\nX\n3\nY\nZ'],
	['marker-free change', 'a\nb\nc\n', 'a\nB\nc\n'],
	['single line, no newlines', 'x', 'y'],
	['remove a middle line, no newline at the end', 'a\nb\nc', 'a\nc'],
	['remove the last line of a file without newline', 'a\nb', 'a'],
];

interface IItem {
	text: string
	eol: boolean
}

/**
 * What the index should hold after applying `keep` - built from the hunk alone, without git.
 * Null when that content is not a file at all: a line without a newline would be followed by
 * another line, which is exactly the selection buildLinePatch has to refuse.
 */
function expectedContent(hunk: IHunk, keep: ReadonlySet<number>, direction: TLineDirection): string | null {
	const items: Array<IItem> = [];

	hunk.lines.forEach((line, index) => {
		const
			kind = line[0],
			eol = hunk.lines[index + 1]?.[0] !== '\\',
			kept = keep.has(index);

		const included = kind === ' '
			|| (direction === 'forward' && ((kind === '-' && !kept) || (kind === '+' && kept)))
			|| (direction === 'reverse' && ((kind === '+' && !kept) || (kind === '-' && kept)));

		if (included) {
			items.push({text: line.slice(1), eol});
		}
	});

	if (items.slice(0, -1).some(item => !item.eol)) {
		return null;
	}

	return items.map(item => item.text + (item.eol ? '\n' : '')).join('');
}

function subsets(indexes: Array<number>): Array<Set<number>> {
	const result: Array<Set<number>> = [];

	for (let mask = 1; mask < 1 << indexes.length; mask++) {
		result.push(new Set(indexes.filter((_, bit) => mask & (1 << bit))));
	}

	return result;
}

describe('buildLinePatch against real git', () => {
	let root = '';

	beforeAll(() => {
		root = mkdtempSync(join(tmpdir(), 'gityak-patch-'));
	});

	afterAll(() => {
		if (root) {
			rmSync(root, {recursive: true, force: true});
		}
	});

	const directions: Array<TLineDirection> = ['forward', 'reverse'];

	for (const [name, base, target] of PAIRS) {
		for (const direction of directions) {
			itGit(`${direction}: ${name}`, () => {
				const repo = mkdtempSync(join(root, 'repo-'));

				git(repo, 'init', '-q');
				git(repo, 'config', 'core.autocrlf', 'false');
				writeFileSync(join(repo, 'f'), base);
				git(repo, 'add', 'f');
				git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base');
				writeFileSync(join(repo, 'f'), target);

				if (direction === 'reverse') {
					git(repo, 'add', 'f');
				}

				const
					raw = git(repo, 'diff', '--no-color', '--no-ext-diff', ...(direction === 'reverse' ? ['--cached'] : []), '--', 'f'),
					patch = parseFilePatch(raw)!,
					indexBlob = git(repo, 'rev-parse', ':f').trim(),
					patchFile = join(repo, '.git', 'gityak-hunk.patch');

				expect(patch.hunks).toHaveLength(1);

				const
					hunk = patch.hunks[0]!,
					changed = hunk.lines.flatMap((line, index) => (line[0] === '+' || line[0] === '-' ? [index] : [])),
					singles = new Set<number>();

				for (const keep of subsets(changed)) {
					const
						expected = expectedContent(hunk, keep, direction),
						linePatch = buildLinePatch(patch, hunk, keep, direction),
						label = `keep ${[...keep].join(',')}`;

					if (expected === null) {
						expect(linePatch, label).toBeNull();
						continue;
					}

					expect(linePatch, label).not.toBeNull();

					if (keep.size === 1) {
						singles.add([...keep][0]!);
					}

					writeFileSync(patchFile, linePatch!);
					git(repo, 'apply', '--whitespace=nowarn', '--cached', ...(direction === 'reverse' ? ['-R'] : []), patchFile);

					expect(git(repo, 'show', ':f'), label).toBe(expected);
					expect(readFileSync(join(repo, 'f'), 'utf8'), `${label}: working copy`).toBe(target);

					git(repo, 'update-index', '--cacheinfo', `100644,${indexBlob},f`);
				}

				// The glyphs are exactly the lines that can be applied on their own.
				expect(lineTargets(patch, hunk, direction).map(t => t.index)).toEqual([...singles].sort((a, b) => a - b));
			});
		}
	}
});
