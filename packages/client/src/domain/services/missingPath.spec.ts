import {describe, expect, it} from 'vitest';
import {isMissingPathError, ProjectPathMissingError} from './missingPath';

describe('isMissingPathError', () => {
	it.each([
		['Bun / Node server', "ENOENT: no such file or directory, scandir '/home/me/gone'"],
		['Rust on Linux and macOS', 'No such file or directory (os error 2)'],
		['Rust on Windows, missing folder', 'The system cannot find the path specified. (os error 3)'],
		['Rust on Windows, missing file', 'The system cannot find the file specified. (os error 2)'],
		['a file where the folder was (Rust)', 'Not a directory (os error 20)'],
		['a file where the folder was (Bun)', "ENOTDIR: not a directory, scandir '/home/me/file'"],
	])('recognises %s', (_, message) => {
		expect(isMissingPathError(new Error(message))).toBe(true);
	});

	it.each([
		['a folder that cannot be read', 'Permission denied (os error 13)'],
		['a folder that cannot be read (Bun)', "EACCES: permission denied, scandir '/root'"],
		['a worker without the command', 'Unknown command: browseFiles'],
		['a dropped connection', 'Not connected'],
		['a timeout', 'Request timed out'],
	])('does not take %s for a missing folder', (_, message) => {
		expect(isMissingPathError(new Error(message))).toBe(false);
	});

	it('reads plain string rejections too', () => {
		expect(isMissingPathError('No such file or directory (os error 2)')).toBe(true);
	});
});

describe('ProjectPathMissingError', () => {
	it('names the path it could not find', () => {
		const error = new ProjectPathMissingError('/home/me/gone');

		expect(error).toBeInstanceOf(Error);
		expect(error.path).toBe('/home/me/gone');
		expect(error.message).toBe('/home/me/gone does not exist');
	});
});
