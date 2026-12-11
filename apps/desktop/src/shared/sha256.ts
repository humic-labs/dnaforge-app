export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  return sha256BufferHex(
    typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input)
  );
}

export async function sha256BufferHex(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}
