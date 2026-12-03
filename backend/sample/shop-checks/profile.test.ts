import { test } from 'node:test';
import assert from 'node:assert/strict';
import { login } from '../../src/auth/auth';
import { getProfile, updateDisplayName } from '../../src/profile/profile';

test('profile returns the signed-in user', () => {
  const token = login('asha@shop.dev', 'secret1');
  assert.equal(getProfile(token).name, 'Asha');
  assert.equal(updateDisplayName(token, '  Asha K ').name, 'Asha K');
});

test('profile rejects an invalid session', () => {
  assert.throws(() => getProfile('t-bogus'));
});
