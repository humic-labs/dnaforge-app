import { createPrivateKey, createPublicKey } from 'node:crypto';

const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

export function decodeBase64(value, maximumBytes) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximumBytes * 2 ||
    !BASE64_RE.test(value)
  ) {
    return null;
  }
  const decoded = Buffer.from(value, 'base64');
  return decoded.length > 0 &&
    decoded.length <= maximumBytes &&
    decoded.toString('base64') === value
    ? decoded
    : null;
}

export function decodeCanonicalBase64Url(value, maximumBytes) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximumBytes * 2 ||
    !BASE64URL_RE.test(value)
  ) {
    return null;
  }
  const decoded = Buffer.from(value, 'base64url');
  return decoded.length > 0 &&
    decoded.length <= maximumBytes &&
    decoded.toString('base64url') === value
    ? decoded
    : null;
}

export function privateKeyFromBase64(value, keyName) {
  const der = decodeBase64(value?.trim(), 128);
  if (!der) throw new Error(`${keyName} must be base64 PKCS8`);
  const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error(`${keyName} must contain an Ed25519 key`);
  }
  return key;
}

export function publicKeyFromBase64(value) {
  const der = decodeBase64(value?.trim(), 128);
  if (!der) return null;
  try {
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ed25519' ? key : null;
  } catch {
    return null;
  }
}
