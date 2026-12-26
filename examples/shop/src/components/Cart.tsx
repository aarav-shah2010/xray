import type { Product, Receipt } from '../api';
import { money } from '../money';

export interface CartItem { product: Product; qty: number }
interface Props { items: CartItem[]; status: string; receipt: Receipt | null; message: string; onCheckout: () => void }

export const cartTotal = (items: CartItem[]): number => items.reduce((sum, item) => sum + item.product.price * item.qty, 0);

export function Cart({ items, status, receipt, message, onCheckout }: Props) {
  return (
    <div className="cart">
      <h2>Your cart</h2>
      {items.length === 0 && status !== 'done' && <p className="quiet">Add something to get started.</p>}
      <ul>
        {items.map((item) => (
          <li key={item.product.id}>
            <span>{item.qty} × {item.product.name}</span>
            <span>{money(item.product.price * item.qty)}</span>
          </li>
        ))}
      </ul>
      {status === 'done' && receipt && <OrderReceipt receipt={receipt} />}
      {status === 'failed' && <p role="alert">{message}</p>}
      <CheckoutButton total={cartTotal(items)} busy={status === 'placing'} onCheckout={onCheckout} />
    </div>
  );
}

function CheckoutButton({ total, busy, onCheckout }: { total: number; busy: boolean; onCheckout: () => void }) {
  return (
    <button className="checkout" onClick={onCheckout} disabled={busy}>
      {busy ? 'Placing order…' : `Place order  ${money(total)}`}
    </button>
  );
}

function OrderReceipt({ receipt }: { receipt: Receipt }) {
  return (
    <div className="receipt">
      <strong>Order {receipt.orderId} placed</strong>
      <span>Loyalty discount {money(receipt.discount)}</span>
      <span>Total {money(receipt.total)}</span>
    </div>
  );
}
