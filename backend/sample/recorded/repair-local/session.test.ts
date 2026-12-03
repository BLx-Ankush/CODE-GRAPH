import { test } from 'node:test';
import assert from 'node:assert/strict';
import { login, requireUser, verifySession, AuthError } from '../../src/auth/auth';

test('a fresh session resolves to its user', () => {
  const token = login('asha@shop.dev', 'secret1', 0);
  assert.equal(verifySession(token, 1000), 'u1');
  assert.equal(requireUser(token, 1000).email, 'asha@shop.dev');
});

test('unknown and expired sessions are rejected', () => {
  assert.equal(verifySession('t-unknown', 0), null);
  const token = login('ravi@shop.dev', 'secret2', 0);
  assert.throws(() => requireUser(token, 30 * 60 * 1000), AuthError);
});
