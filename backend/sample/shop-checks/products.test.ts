import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listProducts, getProduct, reserveStock } from '../../src/products/products';

test('catalog lists three products', () => {
  assert.equal(listProducts().length, 3);
});

test('stock reservation never goes below zero', () => {
  assert.equal(reserveStock('p3', 3), false);
  assert.equal(reserveStock('p3', 2), true);
  assert.equal(getProduct('p3')?.stock, 0);
});
