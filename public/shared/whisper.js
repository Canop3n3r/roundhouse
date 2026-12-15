function bytesToB64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function b64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function importKey(rawKeyB64) {
  return crypto.subtle.importKey('raw', b64ToBytes(rawKeyB64), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export function newWhisperKey() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToB64(bytes);
}

export async function encryptJson(rawKeyB64, value) {
  const key = await importKey(rawKeyB64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(value));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded));
  return { iv: bytesToB64(iv), ct: bytesToB64(cipher) };
}

export async function decryptJson(rawKeyB64, iv, ct) {
  const key = await importKey(rawKeyB64);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64ToBytes(iv) },
    key,
    b64ToBytes(ct),
  );
  return JSON.parse(new TextDecoder().decode(plain));
}
