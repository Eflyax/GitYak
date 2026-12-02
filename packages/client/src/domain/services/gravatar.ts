/** Pixels requested from Gravatar: enough for a sharp 28px avatar on a 2x display. */
export const GRAVATAR_SIZE = 64;

/** Gravatar identifies an address by the SHA-256 of it trimmed and in lower case. */
export function normalizeEmail(email: string): string {
	return email.trim().toLowerCase();
}

async function sha256Hex(text: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));

	return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The picture URL for an address. `d=404` makes Gravatar answer "not found" for an address
 * with no picture, instead of a generated one, so the initials can stay.
 */
export async function gravatarUrl(email: string, size = GRAVATAR_SIZE): Promise<string> {
	return `https://gravatar.com/avatar/${await sha256Hex(normalizeEmail(email))}?s=${size}&d=404`;
}
