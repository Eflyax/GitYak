import {describe, expect, it} from 'vitest';
import {
	arcPath,
	buildSunburstTree,
	findNode,
	layoutSunburst,
	NO_REMOTE,
	nodePath,
	pickRemoteUrl,
	remotePathSegments,
	topAncestor,
	treeDepth,
	UNKNOWN_REMOTE,
} from './projectSunburst';

describe('remotePathSegments', () => {
	it('takes the part after the colon of an scp-like remote', () => {
		expect(remotePathSegments('git@gitlab.com:acme/web/shop.git')).toEqual(['acme', 'web', 'shop']);
		expect(remotePathSegments('gitlab.com:acme/shop')).toEqual(['acme', 'shop']);
	});

	it('takes the path of a URL, without its host or port', () => {
		expect(remotePathSegments('https://github.com/Eflyax/GitYak.git')).toEqual(['Eflyax', 'GitYak']);
		expect(remotePathSegments('ssh://git@host.example:2222/team/api.git')).toEqual(['team', 'api']);
		expect(remotePathSegments('https://host/group/repo/')).toEqual(['group', 'repo']);
	});

	it('splits a local path', () => {
		expect(remotePathSegments('/srv/git/tools.git')).toEqual(['srv', 'git', 'tools']);
		expect(remotePathSegments('C:\\repos\\app.git')).toEqual(['C:', 'repos', 'app']);
	});

	it('drops ~ and a bare .git', () => {
		expect(remotePathSegments('me@box:~/repo.git')).toEqual(['repo']);
		expect(remotePathSegments('me@box:.git')).toEqual([]);
	});
});

describe('pickRemoteUrl', () => {
	it('prefers origin, else takes the first remote', () => {
		const out = 'fork\tgit@a:me/x.git (fetch)\nfork\tgit@a:me/x.git (push)\norigin\tgit@a:team/x.git (fetch)\norigin\tgit@a:team/x.git (push)\n';

		expect(pickRemoteUrl(out)).toBe('git@a:team/x.git');
		expect(pickRemoteUrl('upstream\thttps://h/u/x (fetch)\n')).toBe('https://h/u/x');
	});

	it('is null without remotes', () => {
		expect(pickRemoteUrl('')).toBeNull();
	});
});

const p = (id: string, alias = id) => ({id, alias});

describe('buildSunburstTree', () => {
	const tree = buildSunburstTree([
		{project: p('shop'), remoteUrl: 'git@gitlab.com:acme/web/shop.git'},
		{project: p('blog'), remoteUrl: 'git@gitlab.com:acme/web/blog.git'},
		{project: p('api'), remoteUrl: 'https://github.com/acme/api.git'},
		{project: p('gy'), remoteUrl: 'https://github.com/eflyax/gityak.git'},
		{project: p('scratch'), remoteUrl: null},
		{project: p('lost'), remoteUrl: undefined},
	]);

	it('nests projects by their remote path, the largest first', () => {
		expect(tree.value).toBe(6);
		expect(tree.children.map(c => [c.name, c.value])).toEqual([
			['acme', 3], ['eflyax', 1], [NO_REMOTE, 1], [UNKNOWN_REMOTE, 1],
		]);
		expect(findNode(tree, 'acme/web')!.children.map(c => c.name)).toEqual(['blog', 'shop']);
	});

	it('makes each leaf one project', () => {
		expect(findNode(tree, 'acme/web/shop')!.project).toEqual(p('shop'));
		expect(findNode(tree, `${NO_REMOTE}/scratch`)!.project).toEqual(p('scratch'));
		expect(findNode(tree, 'acme')!.project).toBeUndefined();
	});

	it('puts clones of one remote a ring further out, by alias', () => {
		const clones = buildSunburstTree([
			{project: p('a', 'app'), remoteUrl: 'git@h:team/app.git'},
			{project: p('b', 'app-hotfix'), remoteUrl: 'https://h/team/app'},
		]);
		const app = findNode(clones, 'team/app')!;

		expect(app.project).toBeUndefined();
		expect(app.children.map(c => [c.name, c.project?.id])).toEqual([['app', 'a'], ['app-hotfix', 'b']]);
	});

	it('knows a node\'s path, top ring and depth', () => {
		const shop = findNode(tree, 'acme/web/shop')!;

		expect(nodePath(shop).map(n => n.name)).toEqual(['acme', 'web', 'shop']);
		expect(topAncestor(shop).name).toBe('acme');
		expect(treeDepth(tree)).toBe(3);
	});
});

describe('layoutSunburst', () => {
	const tree = buildSunburstTree([
		{project: p('a'), remoteUrl: 'h:x/a'},
		{project: p('b'), remoteUrl: 'h:x/b'},
		{project: p('c'), remoteUrl: 'h:y/c'},
		{project: p('d'), remoteUrl: 'h:z/d'},
	]);

	it('gives each node its share of the circle, children within their parent', () => {
		const arcs = layoutSunburst(tree);
		const x = arcs.find(a => a.node.key === 'x')!;
		const xa = arcs.find(a => a.node.key === 'x/a')!;

		expect([x.depth, x.a0, x.a1]).toEqual([1, 0, Math.PI]);
		expect([xa.depth, xa.a0, xa.a1]).toEqual([2, 0, Math.PI / 2]);
		expect(arcs).toHaveLength(7);
	});

	it('lays out from a focused node and stops at the depth limit', () => {
		expect(layoutSunburst(findNode(tree, 'x')!).map(a => [a.node.name, a.a1 - a.a0])).toEqual([['a', Math.PI], ['b', Math.PI]]);
		expect(layoutSunburst(tree, 1)).toHaveLength(3);
	});
});

describe('arcPath', () => {
	it('draws a segment and a full ring', () => {
		expect(arcPath(0, Math.PI / 2, 10, 20)).toBe('M0.00,-20.00 A20,20 0 0 1 20.00,0.00 L10.00,0.00 A10,10 0 0 0 0.00,-10.00 Z');
		expect(arcPath(0, Math.PI * 2, 10, 20).match(/M/g)).toHaveLength(2);
	});
});
