import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newVault, seal, unseal, fromBase64, toBase64, validateEnvelope } from '../crypto.mjs';

test('encrypted plan round-trips with a non-extractable key and no readable private data', async () => {
  const vault = await newVault('four unrelated words for privacy');
  assert.equal(vault.key.extractable, false);
  const plan = { schema: 1, values: { field_001: 'PRIVATE HOUSEHOLD', check_033: true } };
  const encrypted = await seal(plan, vault);
  assert.ok(!JSON.stringify(encrypted).includes('PRIVATE HOUSEHOLD'));
  assert.ok(!JSON.stringify(encrypted).includes('four unrelated'));
  assert.deepEqual((await unseal(JSON.parse(JSON.stringify(encrypted)), 'four unrelated words for privacy')).payload, plan);
});
test('wrong passphrases and tampered ciphertext fail authentication', async () => {
  const vault = await newVault('a sufficiently long passphrase');
  const encrypted = await seal({ values: { secret: 'private' } }, vault);
  await assert.rejects(unseal(encrypted, 'incorrect passphrase'), /Could not unlock/);
  const bytes = fromBase64(encrypted.data); bytes[0] ^= 1;
  await assert.rejects(unseal({ ...encrypted, data: toBase64(bytes) }, 'a sufficiently long passphrase'), /Could not unlock/);
});
test('every save uses a unique IV, and every new vault uses a unique salt', async () => {
  const a = await newVault('the same passphrase is fine here');
  const b = await newVault('the same passphrase is fine here');
  assert.notEqual(a.salt, b.salt);
  const [one, two] = await Promise.all([seal({ value: 'same' }, a), seal({ value: 'same' }, a)]);
  assert.notEqual(one.iv, two.iv); assert.notEqual(one.data, two.data);
});
test('malformed or excessive-work backup envelopes are rejected before key derivation', () => {
  assert.throws(() => validateEnvelope({ format: 'cyberplan', iterations: 999999999 }), /not a supported/);
  assert.throws(() => validateEnvelope(null), /not a supported/);
});
