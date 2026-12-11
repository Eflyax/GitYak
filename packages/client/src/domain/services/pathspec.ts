/**
 * A path as a pathspec that matches only itself. Commands that take pathspecs (`clean`, `diff`,
 * `ls-files`, `restore`) otherwise treat `[`, `*` and `?` as globs: `test[1].txt` also matches
 * `test1.txt`. Plain-path commands (`hash-object`, `update-index`, `checkout-index`) must not get
 * the prefix - they would look for a file literally named `:(literal)...`.
 */
export function literal(path: string): string {
	return `:(literal)${path}`;
}
