import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession, verifySession } from '../../src/auth/session';
import { login, requireUser, AuthError } from '../../src/auth/auth';

test('the Session module issues and verifies tokens', () => {
  const token = createSession('u1', 0);
  assert.equal(verifySession(token, 1000), 'u1');
  assert.equal(verifySession(token, 30 * 60 * 1000), null);
});

test('login and requireUser still work through the Session module', () => {
  const token = login('asha@shop.dev', 'secret1', 0);
  assert.equal(requireUser(token, 1000).name, 'Asha');
  assert.throws(() => requireUser('t-unknown', 0), AuthError);
});
