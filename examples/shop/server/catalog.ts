import type { DatabaseSync } from 'node:sqlite';

export interface Product { id: number; name: string; category: string; price: number; color: string; stock: number; rating: number }

export function averageRating(db: DatabaseSync, productId: number): number {
  const row = db.prepare('SELECT AVG(stars) AS rating FROM reviews WHERE product_id = ?').get(productId) as { rating: number };
  return Math.round(row.rating * 10) / 10;
}

/** One query for the list, then one more per product: a classic N+1. */
export function listProducts(db: DatabaseSync): Product[] {
  const rows = db.prepare('SELECT id, name, category, price, color, stock FROM products ORDER BY id').all() as unknown as Product[];
  return rows.map((row) => ({ ...row, rating: averageRating(db, row.id) }));
}

export function getCustomer(db: DatabaseSync, id: number) {
  return db.prepare('SELECT id, name, tier FROM customers WHERE id = ?').get(id);
}

export function recommend(db: DatabaseSync, tier: string) {
  return db.prepare('SELECT id, name FROM products WHERE category = ? ORDER BY price DESC LIMIT 3').all(tier === 'studio' ? 'Glaze' : 'Clay');
}
