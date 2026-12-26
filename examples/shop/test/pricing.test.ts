import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from '../server/db.ts';
import { lifetimeSpend, loyaltyRate, priceCart } from '../server/pricing.ts';

test('loyalty rate rises 1% per $500 and stops at 15%', () => {
  assert.equal(loyaltyRate(0), 0);
  assert.equal(loyaltyRate(50_000), 0.01);
  assert.equal(loyaltyRate(9_999_999), 0.15);
});
test('a new customer has spent nothing', () => {
  assert.equal(lifetimeSpend(openDb(':memory:', 0), 1), 0);
});
test('priceCart multiplies price by quantity', () => {
  const quote = priceCart(openDb(':memory:', 0), 1, [{ productId: 1, qty: 2 }]);
  assert.equal(quote.subtotal, 4900);
  assert.equal(quote.total, 4900);
});
