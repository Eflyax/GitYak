/**
 * Validation of the SSH connection fields (host, user, key path, port) before they are ever
 * handed to the `ssh`/`scp` processes.
 *
 * In the desktop app the webview may spawn `ssh`/`scp` with arbitrary arguments, so a field that
 * reaches the argument vector is a code-execution surface: a `user` or `host` beginning with `-`
 * is parsed by ssh as an option (e.g. `-oProxyCommand=…`, which runs a command through a shell).
 * These fields can come from untrusted sources - a `gityak://` deep link, an imported project -
 * so every connection-creation path must reject anything that is not a plain host/user/path.
 */

// Host and user start with an alphanumeric (so never with `-`) and hold only characters that are
// safe in a hostname, IPv4/IPv6 literal or a POSIX user name. No whitespace, `@`, `/`, or `-` lead.
const SSH_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const SSH_USER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function isValidSshHost(host: string): boolean {
	return SSH_HOST_RE.test(host);
}

export function isValidSshUser(user: string): boolean {
	return SSH_USER_RE.test(user);
}

/**
 * A key path is passed as the value of `-i`, so its only option-injection risk is a leading `-`
 * (which would make the path itself a new flag). Paths legitimately contain many characters, so
 * only a leading `-`, control characters and empty values are refused.
 */
export function isValidSshKeyPath(keyPath: string): boolean {
	if (keyPath.length === 0 || keyPath.startsWith('-')) return false;

	// Reject control characters (U+0000–U+001F). Checked by code point rather than a regex,
	// which would need literal control characters in it (no-control-regex).
	for (let i = 0; i < keyPath.length; i++) {
		if (keyPath.charCodeAt(i) <= 0x1f) return false;
	}

	return true;
}

export function isValidSshPort(port: number): boolean {
	return Number.isInteger(port) && port > 0 && port <= 65_535;
}

/**
 * Throws when any SSH connection field is not a plain value safe to place in the `ssh`/`scp`
 * argument vector. Called at the single chokepoint (the SshTunnelClient constructor) so every
 * caller - deep link, project import, the connection form - is covered.
 */
export function assertValidSshParams(host: string, port: number, user: string, keyPath?: string): void {
	if (!isValidSshHost(host)) {
		throw new Error(`Invalid SSH host: ${JSON.stringify(host)}`);
	}
	if (!isValidSshUser(user)) {
		throw new Error(`Invalid SSH user: ${JSON.stringify(user)}`);
	}
	if (!isValidSshPort(port)) {
		throw new Error(`Invalid SSH port: ${JSON.stringify(port)}`);
	}
	if (keyPath !== undefined && !isValidSshKeyPath(keyPath)) {
		throw new Error(`Invalid SSH key path: ${JSON.stringify(keyPath)}`);
	}
}
