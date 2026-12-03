import { test } from 'node:test';
import assert from 'node:assert/strict';
import { login } from '../../src/auth/auth';
import { addToCart, cartTotalCents } from '../../src/cart/cart';
import { checkout } from '../../src/payment/payment';

test('checkout charges the cart total and empties the cart', () => {
  const token = login('ravi@shop.dev', 'secret2');
  addToCart(token, 'p2', 4);
  const receipt = checkout(token, '4242 4242 4242 4242');
  assert.equal(receipt.amountCents, 600);
  assert.equal(receipt.last4, '4242');
  assert.equal(cartTotalCents(token), 0);
});

test('checkout rejects an invalid session', () => {
  assert.throws(() => checkout('t-bogus', '4242424242424242'));
});
