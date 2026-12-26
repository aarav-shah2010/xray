import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from '../server/db.ts';
import { checkout, validateCart } from '../server/orders.ts';

test('an empty cart is rejected', () => {
  assert.throws(() => validateCart([]), /empty/);
});
test('checkout saves the order and takes stock', async () => {
  const db = openDb(':memory:', 0);
  const order = await checkout(db, 1, { cart: [{ productId: 3, qty: 4 }] });
  assert.equal(order.total, 7560);
  assert.equal((db.prepare('SELECT stock FROM products WHERE id = 3').get() as { stock: number }).stock, 496);
});
