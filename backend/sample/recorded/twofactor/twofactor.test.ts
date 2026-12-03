import { test } from 'node:test';
import assert from 'node:assert/strict';
import { login, requireUser, startTwoFactorLogin, completeTwoFactorLogin, AuthError } from '../../src/auth/auth';
import { sentTo } from '../../src/notify/email';

const latestCode = (email: string) => {
  const mail = sentTo(email).at(-1);
  assert.ok(mail, 'an email was sent');
  const match = /(\d{6})/.exec(mail.body);
  assert.ok(match, 'the email contains a 6-digit code');
  return match[1];
};

test('password login keeps working without a second factor', () => {
  const token = login('asha@shop.dev', 'secret1', 0);
  assert.equal(requireUser(token, 1000).id, 'u1');
});

test('the emailed code completes a two-factor sign-in', () => {
  const challenge = startTwoFactorLogin('ravi@shop.dev', 'secret2', 10_000);
  const token = completeTwoFactorLogin(challenge, latestCode('ravi@shop.dev'), 20_000);
  assert.equal(requireUser(token, 30_000).email, 'ravi@shop.dev');
});

test('a wrong code is rejected', () => {
  const challenge = startTwoFactorLogin('asha@shop.dev', 'secret1', 50_000);
  assert.throws(() => completeTwoFactorLogin(challenge, '000000', 51_000), AuthError);
});

test('an expired code is rejected', () => {
  const challenge = startTwoFactorLogin('asha@shop.dev', 'secret1', 100_000);
  const code = latestCode('asha@shop.dev');
  assert.throws(() => completeTwoFactorLogin(challenge, code, 100_000 + 6 * 60 * 1000), AuthError);
});
