// SHA-256 through Web Crypto (browsers on localhost and Node both have it), as lowercase hex: the core's
// createHash('sha256') for code hashes and preview hashes.

export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
