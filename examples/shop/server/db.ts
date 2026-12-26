import { DatabaseSync } from 'node:sqlite';

const PRODUCTS: [string, string, number, string][] = [
  ['Stoneware clay, 10 kg', 'Clay', 2450, '#b9886a'], ['Porcelain, 5 kg', 'Clay', 3100, '#e4ddd3'], ['Terracotta, 10 kg', 'Clay', 1890, '#c4673f'],
  ['Loop tool set', 'Tools', 1650, '#7a8b8f'], ['Wooden rib', 'Tools', 720, '#c79a5b'], ['Wire cutter', 'Tools', 540, '#8d9499'],
  ['Banding wheel', 'Tools', 5800, '#59656b'], ['Celadon glaze, 500 ml', 'Glaze', 1980, '#9dbfa7'], ['Tenmoku glaze, 500 ml', 'Glaze', 2050, '#4b2e22'],
  ['Shino glaze, 500 ml', 'Glaze', 2120, '#e8c9a8'], ['Cobalt oxide, 100 g', 'Glaze', 2700, '#2b4a8f'], ['Kiln shelf, 30 cm', 'Kiln', 3400, '#d3cdbf'],
];

export function openDb(file = ':memory:', history = 1_600_000): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE products(id INTEGER PRIMARY KEY, name TEXT, category TEXT, price INTEGER, color TEXT, stock INTEGER);
    CREATE TABLE reviews(id INTEGER PRIMARY KEY, product_id INTEGER, stars INTEGER);
    CREATE INDEX reviews_product ON reviews(product_id);
    CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT, tier TEXT);
    CREATE TABLE orders(id INTEGER PRIMARY KEY, customer_id INTEGER, total INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE order_items(id INTEGER PRIMARY KEY, order_id INTEGER, customer_id INTEGER, product_id INTEGER, qty INTEGER, unit_price INTEGER);
    -- There is deliberately no index on order_items.customer_id. That is the slow operation in the demo.
  `);
  const p = db.prepare('INSERT INTO products(name, category, price, color, stock) VALUES (?, ?, ?, ?, 500)');
  const r = db.prepare('INSERT INTO reviews(product_id, stars) VALUES (?, ?)');
  db.exec('BEGIN');
  for (const x of PRODUCTS) p.run(...x);
  for (let n = 0; n < 360; n++) r.run((n % 12) + 1, 3 + ((n * 7) % 3));
  db.exec("INSERT INTO customers(name, tier) VALUES ('Workshop account', 'studio')");
  if (history) db.prepare(`
    WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n + 1 < ?)
    INSERT INTO order_items(order_id, customer_id, product_id, qty, unit_price)
    SELECT n / 4, n % 40000 + 1, n % 12 + 1, 1 + n % 3, 500 + n * 37 % 4000 FROM seq`).run(history);
  db.exec('COMMIT');
  return db;
}
