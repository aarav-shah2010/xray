import type { DatabaseSync } from 'node:sqlite';
import express, { type NextFunction, type Request, type Response } from 'express';
import { getCustomer, listProducts, recommend } from './catalog.ts';
import { checkout, CheckoutError } from './orders.ts';

const CUSTOMER = 1;

export function createApp(db: DatabaseSync) {
  const app = express();
  app.use(express.json());

  app.get('/api/products', (_req, res) => {
    res.json(listProducts(db));
  });
  app.get('/api/customers/me', (_req, res) => {
    res.json(getCustomer(db, CUSTOMER));
  });
  app.get('/api/recommendations/:tier', (req, res) => {
    res.json(recommend(db, req.params.tier));
  });
  app.post('/api/checkout', async (req, res) => {
    res.status(201).json(await checkout(db, CUSTOMER, req.body));
  });

  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    const status = error instanceof CheckoutError ? error.status : 500;
    res.status(status).json({ error: status === 500 ? 'Something went wrong on our side.' : error.message });
  });
  return app;
}
