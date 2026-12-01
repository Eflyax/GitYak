// How each transport says a path is not there when it lists a directory: the Bun server
// (ENOENT/ENOTDIR), the Rust shell and remote worker on Unix ("No such file or directory",
// "Not a directory") and on Windows ("cannot find the path/file specified"). Only these
// count - a folder that cannot be read, or a server that cannot be reached, is a different
// problem and must not offer to remove the project.
const MISSING_PATH = [
	/\bENOENT\b/,
	/\bENOTDIR\b/,
	/no such file or directory/i,
	/not a directory/i,
	/cannot find the (path|file) specified/i,
];

/** Whether listing a directory failed because it does not exist (or is not a directory). */
export function isMissingPathError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);

	return MISSING_PATH.some(pattern => pattern.test(message));
}

/** Opening a project failed because its folder is gone; nothing was switched. */
export class ProjectPathMissingError extends Error {
	constructor(readonly path: string) {
		super(`${path} does not exist`);
		this.name = 'ProjectPathMissingError';
	}
}
