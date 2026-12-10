// Small enough to pass to String.fromCharCode in one call without overflowing the stack.
const CHUNK = 0x8000;

/** Standard base64 of raw bytes (btoa only accepts a "binary string"). */
export function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';

	for (let i = 0; i < bytes.length; i += CHUNK) {
		binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
	}

	return btoa(binary);
}

/** Inverse of `bytesToBase64`; keeps raw bytes intact so split UTF-8 sequences survive until the terminal decodes them. */
export function base64ToBytes(text: string): Uint8Array {
	const binary = atob(text);
	const bytes = new Uint8Array(binary.length);

	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}

	return bytes;
}
