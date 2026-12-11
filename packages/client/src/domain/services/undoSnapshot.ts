export interface ISnapshot {
	head: {branch: string | null; sha: string};
	refs: ReadonlyMap<string, string>;
	index: string | null;
}

export interface IRefUpdate {
	ref: string;
	sha: string | null; // null = delete
}

const HEADS_PREFIX = 'refs/heads/';
const RESTORABLE_PREFIXES = [HEADS_PREFIX, 'refs/tags/'];

export function parseSnapshot(input: {
	forEachRef: string;
	symbolicHead: string | null;
	headSha: string;
	indexTree: string | null;
}): ISnapshot {
	const refs = new Map<string, string>();
	for (const line of input.forEachRef.split('\n')) {
		const trimmed = line.trim();
		if (trimmed === '') {
			continue;
		}
		const space = trimmed.indexOf(' ');
		if (space === -1) {
			continue;
		}
		refs.set(trimmed.slice(0, space), trimmed.slice(space + 1).trim());
	}

	const branch = input.symbolicHead === null
		? null
		: input.symbolicHead.startsWith(HEADS_PREFIX)
			? input.symbolicHead.slice(HEADS_PREFIX.length)
			: input.symbolicHead;

	return {head: {branch, sha: input.headSha}, refs, index: input.indexTree};
}

// The external-change check. The index is left out on purpose: stage/unstage is not undoable and
// must not wipe the stack; the index is only a transition target (read-tree).
export function sameRefsAndHead(a: ISnapshot, b: ISnapshot): boolean {
	if (a.head.branch !== b.head.branch || a.head.sha !== b.head.sha) {
		return false;
	}
	if (a.refs.size !== b.refs.size) {
		return false;
	}
	for (const [ref, sha] of a.refs) {
		if (b.refs.get(ref) !== sha) {
			return false;
		}
	}
	return true;
}

function isRestorable(ref: string): boolean {
	return RESTORABLE_PREFIXES.some(prefix => ref.startsWith(prefix));
}

// Deletions come first, then writes; each group is sorted by ref name so the result is stable.
export function refUpdates(from: ISnapshot, to: ISnapshot): Array<IRefUpdate> {
	const deletes: Array<IRefUpdate> = [];
	const writes: Array<IRefUpdate> = [];

	for (const ref of from.refs.keys()) {
		if (isRestorable(ref) && !to.refs.has(ref)) {
			deletes.push({ref, sha: null});
		}
	}
	for (const [ref, sha] of to.refs) {
		if (isRestorable(ref) && from.refs.get(ref) !== sha) {
			writes.push({ref, sha});
		}
	}

	const byRef = (a: IRefUpdate, b: IRefUpdate): number => a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0;
	return [...deletes.sort(byRef), ...writes.sort(byRef)];
}

export function shasToVerify(to: ISnapshot, updates: ReadonlyArray<IRefUpdate>): Array<string> {
	const shas = new Set<string>([to.head.sha]);
	if (to.index !== null) {
		shas.add(to.index);
	}
	for (const update of updates) {
		if (update.sha !== null) {
			shas.add(update.sha);
		}
	}
	return [...shas];
}
