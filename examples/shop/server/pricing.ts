import type { DatabaseSync } from 'node:sqlite';

export interface CartLine { productId: number; qty: number }
export interface PricedLine extends CartLine { name: string; unitPrice: number; lineTotal: number }
export interface Quote { lines: PricedLine[]; subtotal: number; discount: number; total: number }

/** Studio customers earn 1% off per $500 of past spending, up to 15%. */
export function loyaltyRate(lifetimeSpend: number): number {
  return Math.min(15, Math.floor(lifetimeSpend / 50_000)) / 100;
}

export function lifetimeSpend(db: DatabaseSync, customerId: number): number {
  const row = db.prepare('SELECT SUM(qty * unit_price) AS spend FROM order_items WHERE customer_id = ?').get(customerId) as { spend: number | null };
  return row.spend ?? 0;
}

export function priceCart(db: DatabaseSync, customerId: number, cart: CartLine[]): Quote {
  const find = db.prepare('SELECT id, name, price FROM products WHERE id = ?');
  const lines = cart.map((line) => {
    const product = find.get(line.productId) as { name: string; price: number } | undefined;
    if (!product) throw new Error(`Unknown product ${line.productId}`);
    return { ...line, name: product.name, unitPrice: product.price, lineTotal: product.price * line.qty };
  });
  const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
  const discount = Math.round(subtotal * loyaltyRate(lifetimeSpend(db, customerId)));
  return { lines, subtotal, discount, total: subtotal - discount };
}
