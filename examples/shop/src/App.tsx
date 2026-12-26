import { useEffect, useMemo, useState } from 'react';
import { getProducts, placeOrder, type Product, type Receipt } from './api';
import { AccountBadge } from './components/AccountBadge';
import { Cart, type CartItem } from './components/Cart';
import { ProductCard } from './components/ProductCard';
import { Recommendations } from './components/Recommendations';

export function App() {
  const [products, setProducts] = useState<Product[]>([]);
  const [query, setQuery] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [status, setStatus] = useState<'idle' | 'placing' | 'done' | 'failed'>('idle');
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    getProducts().then(setProducts);
  }, []);

  const visible = useMemo(() => products.filter((p) => p.name.toLowerCase().includes(query.toLowerCase())), [products, query]);

  function addToCart(product: Product) {
    setStatus('idle');
    setCart((items) => {
      const found = items.find((item) => item.product.id === product.id);
      return found ? items.map((item) => (item === found ? { ...item, qty: item.qty + 1 } : item)) : [...items, { product, qty: 1 }];
    });
  }

  async function handleCheckout() {
    setStatus('placing');
    try {
      const order = await placeOrder(cart.map((item) => ({ productId: item.product.id, qty: item.qty })));
      setReceipt(order);
      setCart([]);
      setStatus('done');
    } catch (error) {
      setMessage((error as Error).message);
      setStatus('failed');
    }
  }

  return (
    <div className="page">
      <header>
        <h1>Clay Supply</h1>
        <input aria-label="Search products" placeholder="Search clay, tools and glaze" value={query} onChange={(e) => setQuery(e.target.value)} />
        <AccountBadge />
      </header>
      <main>
        <section className="grid">
          {visible.map((product) => (
            <ProductCard key={product.id} product={product} onAdd={addToCart} />
          ))}
        </section>
        <aside>
          <Cart items={cart} status={status} receipt={receipt} message={message} onCheckout={handleCheckout} />
          <Recommendations />
        </aside>
      </main>
    </div>
  );
}
