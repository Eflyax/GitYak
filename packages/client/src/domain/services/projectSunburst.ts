/** The rings of the projects sunburst: the folders of each project's remote, then the repository. */

export const NO_REMOTE = 'No remote';
export const UNKNOWN_REMOTE = 'Unknown';

/**
 * The path of a remote, split at its slashes: what follows the colon of `git@host:group/sub/repo.git`,
 * or the path of `https://host/group/repo.git` and `ssh://git@host:22/group/repo.git` - the host
 * is left out. `.git` is dropped from the last part.
 */
export function remotePathSegments(url: string): Array<string> {
	const trimmed = url.trim();
	let path: string;
	const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(.*)$/i.exec(trimmed);

	if (scheme) {
		path = scheme[1]!;
	}
	else {
		// scp-like `user@host:path`; a Windows drive (`C:\…`) or a plain path has no host part.
		const colon = trimmed.indexOf(':');
		const scpLike = colon > 0 && !trimmed.slice(0, colon).includes('/') && !/^[a-z]:[\\/]/i.test(trimmed);

		path = scpLike ? trimmed.slice(colon + 1) : trimmed;
	}

	const segments = path.split(/[/\\]+/).filter(s => s && s !== '~' && s !== '.');
	const last = segments.length - 1;

	if (last >= 0) {
		segments[last] = segments[last]!.replace(/\.git$/i, '');
		if (!segments[last]) segments.pop();
	}

	return segments;
}

/** From `git remote -v`: the fetch URL of `origin`, else of the first remote; null with none. */
export function pickRemoteUrl(remoteV: string): string | null {
	const remotes = new Map<string, string>();

	for (const line of remoteV.split('\n')) {
		const match = /^(\S+)\s+(\S+)\s+\(fetch\)\s*$/.exec(line.trim());

		if (match && !remotes.has(match[1]!)) remotes.set(match[1]!, match[2]!);
	}

	return remotes.get('origin') ?? remotes.values().next().value ?? null;
}

export interface ISunburstProject {
	id: string;
	alias: string;
}

export interface ISunburstNode {
	/** Unique in the tree: the names from the top, joined by '/'. */
	key: string;
	name: string;
	/** How many projects lie in and under this node. */
	value: number;
	children: Array<ISunburstNode>;
	/** The project a leaf stands for; set only on leaves. */
	project?: ISunburstProject;
	parent: ISunburstNode | null;
}

function makeNode(key: string, name: string, parent: ISunburstNode | null): ISunburstNode {
	return {key, name, value: 0, children: [], parent};
}

function sortTree(node: ISunburstNode): void {
	node.children.sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
	node.children.forEach(sortTree);
}

/**
 * The tree of projects by remote path. Every leaf is one project: a project is the last part of
 * its remote, unless other projects share that remote (two clones of one repository) - then each
 * is a ring further out, under its alias. `remoteUrl` null means no remote, undefined that it
 * could not be read.
 */
export function buildSunburstTree(entries: ReadonlyArray<{project: ISunburstProject; remoteUrl: string | null | undefined}>): ISunburstNode {
	const root = makeNode('', 'All projects', null);
	const byPath = new Map<string, {node: ISunburstNode; projects: Array<ISunburstProject>}>();

	for (const {project, remoteUrl} of entries) {
		let segments = remoteUrl === undefined ? [UNKNOWN_REMOTE] : remoteUrl === null ? [NO_REMOTE] : remotePathSegments(remoteUrl);

		if (!segments.length) segments = [NO_REMOTE];
		// Projects without a remote are told apart by their alias.
		if (remoteUrl == null) segments = [...segments, project.alias];

		let node = root;

		for (const name of segments) {
			const key = node.key ? `${node.key}/${name}` : name;
			let child = node.children.find(c => c.key === key);

			if (!child) {
				child = makeNode(key, name, node);
				node.children.push(child);
			}

			child.value++;
			node = child;
		}

		root.value++;

		const leaf = byPath.get(node.key) ?? {node, projects: []};

		leaf.projects.push(project);
		byPath.set(node.key, leaf);
	}

	for (const {node, projects} of byPath.values()) {
		if (projects.length === 1 && !node.children.length) {
			node.project = projects[0];
			continue;
		}

		for (const project of projects) {
			const child = makeNode(`${node.key}/#${project.id}`, project.alias, node);

			child.value = 1;
			child.project = project;
			node.children.push(child);
		}
	}

	sortTree(root);

	return root;
}

export function findNode(root: ISunburstNode, key: string): ISunburstNode | null {
	if (root.key === key) return root;

	for (const child of root.children) {
		if (key === child.key || key.startsWith(`${child.key}/`)) return findNode(child, key);
	}

	return null;
}

/** From the top down to `node`, the root left out. */
export function nodePath(node: ISunburstNode): Array<ISunburstNode> {
	const path: Array<ISunburstNode> = [];

	for (let n: ISunburstNode | null = node; n?.parent; n = n.parent) path.unshift(n);

	return path;
}

/** The first ring under the root that `node` lies in; its colour is the node's. */
export function topAncestor(node: ISunburstNode): ISunburstNode {
	let n = node;

	while (n.parent?.parent) n = n.parent;

	return n;
}

export interface ISunburstArc {
	node: ISunburstNode;
	/** 1 = the first ring around the centre. */
	depth: number;
	/** Angles in radians, clockwise from twelve o'clock. */
	a0: number;
	a1: number;
}

/** The rings around `focus`: its descendants, each spanning its share of the full circle. */
export function layoutSunburst(focus: ISunburstNode, maxDepth = Infinity): Array<ISunburstArc> {
	const arcs: Array<ISunburstArc> = [];

	function place(node: ISunburstNode, depth: number, a0: number, a1: number): void {
		if (depth > maxDepth || !node.value) return;

		let start = a0;

		for (const child of node.children) {
			const end = start + (a1 - a0) * child.value / node.value;

			arcs.push({node: child, depth, a0: start, a1: end});
			place(child, depth + 1, start, end);
			start = end;
		}
	}

	place(focus, 1, 0, Math.PI * 2);

	return arcs;
}

/** How many rings lie around `node`. */
export function treeDepth(node: ISunburstNode): number {
	return node.children.reduce((max, child) => Math.max(max, 1 + treeDepth(child)), 0);
}

function coord(value: number): string {
	const fixed = value.toFixed(2);

	return fixed === '-0.00' ? '0.00' : fixed;
}

function point(radius: number, angle: number): string {
	return `${coord(radius * Math.sin(angle))},${coord(-radius * Math.cos(angle))}`;
}

/** An SVG path for a ring segment, centred on 0,0. A full circle is drawn as two halves. */
export function arcPath(a0: number, a1: number, r0: number, r1: number): string {
	if (a1 - a0 >= Math.PI * 2 - 1e-6) {
		const mid = a0 + Math.PI;

		return `${arcPath(a0, mid, r0, r1)} ${arcPath(mid, a1, r0, r1)}`;
	}

	const large = a1 - a0 > Math.PI ? 1 : 0;

	return [
		`M${point(r1, a0)}`,
		`A${r1},${r1} 0 ${large} 1 ${point(r1, a1)}`,
		`L${point(r0, a1)}`,
		r0 > 0 ? `A${r0},${r0} 0 ${large} 0 ${point(r0, a0)}` : '',
		'Z',
	].join(' ');
}
