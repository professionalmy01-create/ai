/**
 * AES-256-GCM for integration credentials.
 * AIRE_CREDENTIAL_KEY is a server secret (base64, 32 bytes). It never reaches
 * the browser, and the ciphertext is stored in a table with no RLS policies.
 */

function keyBytes(): Uint8Array {
  const raw = Deno.env.get('AIRE_CREDENTIAL_KEY');
  if (!raw) throw new Error('AIRE_CREDENTIAL_KEY is not set for this project.');
  const binary = atob(raw.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  if (bytes.length !== 32) throw new Error('AIRE_CREDENTIAL_KEY must decode to 32 bytes.');
  return bytes;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

function fromBase64(value: string): Uint8Array {
  const raw = atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function importKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', keyBytes(), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(plain: string): Promise<{ cipher: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await importKey(), encoder.encode(plain));
  return { cipher: toBase64(cipher), iv: toBase64(iv) };
}

export async function decryptSecret(cipher: string, iv: string): Promise<string> {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(iv) },
    await importKey(),
    fromBase64(cipher),
  );
  return decoder.decode(plain);
}

export async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(body));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i += 1) result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return result === 0;
}
