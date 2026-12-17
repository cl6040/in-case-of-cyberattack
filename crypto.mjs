// No key, passphrase or cleartext is persisted by this module.
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const AAD = encoder.encode('in-case-of-cyberattack:v1');
export const ITERATIONS = 600000;

export function toBase64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
export function fromBase64(text) {
  const value = atob(text);
  return Uint8Array.from(value, c => c.charCodeAt(0));
}
export function validateEnvelope(value) {
  if (!value || value.format !== 'cyberplan' || value.version !== 1 ||
      value.kdf !== 'PBKDF2-SHA256' || value.cipher !== 'AES-256-GCM' ||
      value.iterations !== ITERATIONS || typeof value.salt !== 'string' ||
      typeof value.iv !== 'string' || typeof value.data !== 'string' || value.data.length > 2800000) {
    throw new Error('This is not a supported encrypted plan backup.');
  }
  try {
    if (fromBase64(value.salt).length !== 16 || fromBase64(value.iv).length !== 12 || fromBase64(value.data).length < 16) throw new Error();
  } catch { throw new Error('The encrypted plan is incomplete or damaged.'); }
  return value;
}
export async function deriveKey(passphrase, salt, iterations = ITERATIONS) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, material,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function newVault(passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { key: await deriveKey(passphrase, salt), salt: toBase64(salt) };
}
export async function seal(payload, vault) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD, tagLength: 128 },
    vault.key, encoder.encode(JSON.stringify(payload)));
  return { format: 'cyberplan', version: 1, kdf: 'PBKDF2-SHA256', cipher: 'AES-256-GCM',
    iterations: ITERATIONS, salt: vault.salt, iv: toBase64(iv), data: toBase64(new Uint8Array(encrypted)) };
}
export async function unseal(envelope, passphrase) {
  validateEnvelope(envelope);
  const key = await deriveKey(passphrase, fromBase64(envelope.salt), envelope.iterations);
  let clear;
  try {
    clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(envelope.iv), additionalData: AAD, tagLength: 128 },
      key, fromBase64(envelope.data));
  } catch { throw new Error('Could not unlock. Check your passphrase; the file may also be damaged.'); }
  let payload;
  try { payload = JSON.parse(decoder.decode(clear)); }
  catch { throw new Error('The decrypted plan is not valid.'); }
  return { payload, vault: { key, salt: envelope.salt } };
}
