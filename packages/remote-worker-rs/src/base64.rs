//! Standard base64 (RFC 4648, padded). Hand-rolled to keep the uploaded worker binary free of
//! another dependency. Decoding exists for terminal input (`ptyWrite`), which the client sends
//! as base64 so raw control bytes survive the JSON frame.

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn encode(bytes: &[u8]) -> String {
	let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);

	for chunk in bytes.chunks(3) {
		let b0 = chunk[0] as u32;
		let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
		let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
		let n = (b0 << 16) | (b1 << 8) | b2;

		out.push(ALPHABET[(n >> 18) as usize & 63] as char);
		out.push(ALPHABET[(n >> 12) as usize & 63] as char);
		out.push(if chunk.len() > 1 { ALPHABET[(n >> 6) as usize & 63] as char } else { '=' });
		out.push(if chunk.len() > 2 { ALPHABET[n as usize & 63] as char } else { '=' });
	}

	out
}

/// Maps one alphabet character back to its 6-bit value; `None` for anything else, padding included.
fn sextet(c: u8) -> Option<u32> {
	match c {
		b'A'..=b'Z' => Some((c - b'A') as u32),
		b'a'..=b'z' => Some((c - b'a' + 26) as u32),
		b'0'..=b'9' => Some((c - b'0' + 52) as u32),
		b'+' => Some(62),
		b'/' => Some(63),
		_ => None,
	}
}

/// Strict decode: the input must be whole padded quads, padding may only end the last quad, and
/// nothing outside the alphabet (whitespace included) is skipped. The bytes go straight into a
/// shell, so a malformed frame is refused rather than half-written.
pub fn decode(text: &str) -> Result<Vec<u8>, String> {
	let bytes = text.as_bytes();
	if !bytes.len().is_multiple_of(4) {
		return Err("base64 length is not a multiple of 4".into());
	}

	let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
	let quads = bytes.len() / 4;

	for (i, quad) in bytes.chunks(4).enumerate() {
		let pad = if quad[3] != b'=' {
			0
		} else if quad[2] != b'=' {
			1
		} else {
			2
		};
		if pad > 0 && i + 1 != quads {
			return Err("base64 padding before the end".into());
		}

		let mut n = 0u32;
		for &c in &quad[..4 - pad] {
			n = (n << 6) | sextet(c).ok_or("invalid base64 character")?;
		}
		n <<= 6 * pad as u32;

		out.push((n >> 16) as u8);
		if pad < 2 {
			out.push((n >> 8) as u8);
		}
		if pad < 1 {
			out.push(n as u8);
		}
	}

	Ok(out)
}

#[cfg(test)]
mod tests {
	use super::{decode, encode};

	#[test]
	fn encodes_rfc4648_vectors() {
		assert_eq!(encode(b""), "");
		assert_eq!(encode(b"f"), "Zg==");
		assert_eq!(encode(b"fo"), "Zm8=");
		assert_eq!(encode(b"foo"), "Zm9v");
		assert_eq!(encode(b"foob"), "Zm9vYg==");
		assert_eq!(encode(b"fooba"), "Zm9vYmE=");
		assert_eq!(encode(b"foobar"), "Zm9vYmFy");
	}

	#[test]
	fn encodes_binary_bytes() {
		assert_eq!(encode(&[0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]), "iVBORwD/");
	}

	#[test]
	fn decodes_rfc4648_vectors() {
		assert_eq!(decode("").unwrap(), b"");
		assert_eq!(decode("Zg==").unwrap(), b"f");
		assert_eq!(decode("Zm8=").unwrap(), b"fo");
		assert_eq!(decode("Zm9v").unwrap(), b"foo");
		assert_eq!(decode("Zm9vYg==").unwrap(), b"foob");
		assert_eq!(decode("Zm9vYmE=").unwrap(), b"fooba");
		assert_eq!(decode("Zm9vYmFy").unwrap(), b"foobar");
	}

	#[test]
	fn decode_round_trips_binary_bytes() {
		let bytes: Vec<u8> = (0..=255).collect();
		assert_eq!(decode(&encode(&bytes)).unwrap(), bytes);
		assert_eq!(decode("iVBORwD/").unwrap(), [0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
	}

	#[test]
	fn decode_rejects_a_length_that_is_not_a_multiple_of_four() {
		assert!(decode("Zg").is_err());
		assert!(decode("Zm9vY").is_err());
	}

	#[test]
	fn decode_rejects_characters_outside_the_alphabet() {
		assert!(decode("Zm9-").is_err());
		assert!(decode("Zm9 ").is_err());
		assert!(decode("Zm\n9").is_err());
		assert!(decode("Zm\u{e9}").is_err());
	}

	#[test]
	fn decode_rejects_misplaced_padding() {
		assert!(decode("Z===").is_err());
		assert!(decode("====").is_err());
		assert!(decode("Z=g=").is_err());
		assert!(decode("Zg==Zg==").is_err());
	}
}
