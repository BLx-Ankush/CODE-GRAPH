import { test } from 'node:test';
import assert from 'node:assert/strict';
import { login, requireUser, AuthError } from '../../src/auth/auth';

test('login with valid credentials returns a session for the user', () => {
  const token = login('asha@shop.dev', 'secret1');
  assert.equal(requireUser(token).email, 'asha@shop.dev');
});

test('login with a wrong password is rejected', () => {
  assert.throws(() => login('asha@shop.dev', 'nope'), AuthError);
});

test('an expired session is rejected', () => {
  const token = login('ravi@shop.dev', 'secret2', 0);
  assert.throws(() => requireUser(token, 31 * 60 * 1000), AuthError);
});
