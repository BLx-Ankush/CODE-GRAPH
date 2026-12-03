import { test } from 'node:test';
import assert from 'node:assert/strict';
import { login } from '../../src/auth/auth';
import { addToCart, cartTotalCents } from '../../src/cart/cart';

test('cart total sums line prices for a signed-in user', () => {
  const token = login('asha@shop.dev', 'secret1');
  addToCart(token, 'p1', 2);
  addToCart(token, 'p2', 1);
  assert.equal(cartTotalCents(token), 2550);
});

test('cart rejects an invalid session', () => {
  assert.throws(() => addToCart('t-bogus', 'p1', 1));
});
