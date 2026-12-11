import {describe, it, expect} from 'vitest';
import {parseSnapshot, sameRefsAndHead, refUpdates, shasToVerify, type ISnapshot} from './undoSnapshot';

function snap(refs: Record<string, string>, extra: Partial<ISnapshot> = {}): ISnapshot {
	return {
		head: {branch: 'main', sha: 'abc'},
		refs: new Map(Object.entries(refs)),
		index: 'tree1',
		...extra,
	};
}

describe('parseSnapshot', () => {
	const forEachRef = 'refs/heads/main abc\nrefs/tags/v1 def\nrefs/stash 123\n';

	it('reads head, refs and index', () => {
		const s = parseSnapshot({forEachRef, symbolicHead: 'refs/heads/main', headSha: 'abc', indexTree: 'tree1'});

		expect(s.head).toEqual({branch: 'main', sha: 'abc'});
		expect(s.refs.size).toBe(3);
		expect(s.refs.get('refs/tags/v1')).toBe('def');
		expect(s.index).toBe('tree1');
	});

	it('has a null branch when HEAD is detached', () => {
		const s = parseSnapshot({forEachRef, symbolicHead: null, headSha: 'abc', indexTree: 'tree1'});

		expect(s.head.branch).toBeNull();
	});

	it('has a null index when write-tree failed', () => {
		const s = parseSnapshot({forEachRef, symbolicHead: null, headSha: 'abc', indexTree: null});

		expect(s.index).toBeNull();
	});

	it('gives an empty map for empty output and ignores blank lines', () => {
		expect(parseSnapshot({forEachRef: '', symbolicHead: null, headSha: 'a', indexTree: null}).refs.size).toBe(0);
		expect(parseSnapshot({forEachRef: '\n\nrefs/heads/x 1\n\n', symbolicHead: null, headSha: 'a', indexTree: null}).refs.size).toBe(1);
	});
});

describe('sameRefsAndHead', () => {
	it('is true for identical snapshots', () => {
		expect(sameRefsAndHead(snap({'refs/heads/main': 'abc'}), snap({'refs/heads/main': 'abc'}))).toBe(true);
	});

	it('detects a stash-only difference', () => {
		expect(sameRefsAndHead(snap({'refs/stash': '1'}), snap({'refs/stash': '2'}))).toBe(false);
	});

	it('detects added, removed and moved refs', () => {
		expect(sameRefsAndHead(snap({}), snap({'refs/tags/v1': 'a'}))).toBe(false);
		expect(sameRefsAndHead(snap({'refs/tags/v1': 'a'}), snap({}))).toBe(false);
		expect(sameRefsAndHead(snap({'refs/heads/x': 'a'}), snap({'refs/heads/x': 'b'}))).toBe(false);
	});

	it('detects a different branch or HEAD sha', () => {
		expect(sameRefsAndHead(snap({}), snap({}, {head: {branch: null, sha: 'abc'}}))).toBe(false);
		expect(sameRefsAndHead(snap({}), snap({}, {head: {branch: 'main', sha: 'def'}}))).toBe(false);
	});

	// Staging is not undoable and must not count as an outside change.
	it('ignores the index', () => {
		expect(sameRefsAndHead(snap({}), snap({}, {index: 'tree2'}))).toBe(true);
		expect(sameRefsAndHead(snap({}), snap({}, {index: null}))).toBe(true);
	});
});

describe('refUpdates', () => {
	it('updates a branch with a different sha', () => {
		expect(refUpdates(snap({'refs/heads/a': '1'}), snap({'refs/heads/a': '2'}))).toEqual([{ref: 'refs/heads/a', sha: '2'}]);
	});

	it('deletes a ref present only in from', () => {
		expect(refUpdates(snap({'refs/heads/a': '1'}), snap({}))).toEqual([{ref: 'refs/heads/a', sha: null}]);
	});

	it('creates a ref present only in to', () => {
		expect(refUpdates(snap({}), snap({'refs/tags/t': '1'}))).toEqual([{ref: 'refs/tags/t', sha: '1'}]);
	});

	it('ignores unchanged refs and refs/stash', () => {
		expect(refUpdates(snap({'refs/heads/a': '1', 'refs/stash': '1'}), snap({'refs/heads/a': '1', 'refs/stash': '2'}))).toEqual([]);
		expect(refUpdates(snap({'refs/stash': '1'}), snap({}))).toEqual([]);
	});

	it('lists deletions before writes, each sorted by ref name', () => {
		const from = snap({'refs/heads/z': '1', 'refs/heads/b': '1', 'refs/heads/c': '1'});
		const to = snap({'refs/heads/c': '2', 'refs/heads/a': '1'});

		expect(refUpdates(from, to)).toEqual([
			{ref: 'refs/heads/b', sha: null},
			{ref: 'refs/heads/z', sha: null},
			{ref: 'refs/heads/a', sha: '1'},
			{ref: 'refs/heads/c', sha: '2'},
		]);
	});
});

describe('shasToVerify', () => {
	it('collects head, index and update shas, skipping nulls and duplicates', () => {
		const to = snap({}, {head: {branch: 'main', sha: 'abc'}, index: 'tree1'});

		expect(shasToVerify(to, [
			{ref: 'refs/heads/a', sha: 'abc'},
			{ref: 'refs/heads/b', sha: null},
			{ref: 'refs/heads/c', sha: 'xyz'},
			{ref: 'refs/heads/d', sha: 'xyz'},
		])).toEqual(['abc', 'tree1', 'xyz']);
	});

	it('skips a null index', () => {
		expect(shasToVerify(snap({}, {index: null}), [])).toEqual(['abc']);
	});
});
