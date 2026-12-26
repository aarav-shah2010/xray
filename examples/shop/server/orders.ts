import type { DatabaseSync } from 'node:sqlite';
import { priceCart, type CartLine, type Quote } from './pricing.ts';

export class CheckoutError extends Error {
  readonly status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

export function validateCart(cart: unknown): CartLine[] {
  if (!Array.isArray(cart) || cart.length === 0) throw new CheckoutError('Your cart is empty.', 422);
  for (const line of cart) if (!Number.isInteger(line?.productId) || !(line?.qty > 0)) throw new CheckoutError('That cart has an invalid line.', 422);
  return cart as CartLine[];
}

export function reserveStock(db: DatabaseSync, cart: CartLine[]): void {
  const take = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?');
  for (const line of cart) if (take.run(line.qty, line.productId, line.qty).changes === 0) throw new CheckoutError('Something in your cart just sold out.', 409);
}

export function saveOrder(db: DatabaseSync, customerId: number, quote: Quote): number {
  const { lastInsertRowid } = db.prepare('INSERT INTO orders(customer_id, total) VALUES (?, ?)').run(customerId, quote.total);
  const add = db.prepare('INSERT INTO order_items(order_id, customer_id, product_id, qty, unit_price) VALUES (?, ?, ?, ?, ?)');
  for (const line of quote.lines) add.run(lastInsertRowid, customerId, line.productId, line.qty, line.unitPrice);
  return Number(lastInsertRowid);
}

export async function checkout(db: DatabaseSync, customerId: number, body: { cart?: unknown }) {
  const cart = validateCart(body.cart);
  const quote = priceCart(db, customerId, cart);
  db.exec('BEGIN');
  try {
    reserveStock(db, cart);
    const orderId = saveOrder(db, customerId, quote);
    db.exec('COMMIT');
    await sendReceipt(orderId);
    return { orderId, ...quote };
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

async function sendReceipt(orderId: number): Promise<string> {
  await new Promise((resolve) => setTimeout(resolve, 6)); // stands in for handing off to a mail queue
  return `receipt-${orderId}`;
}
