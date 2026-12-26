export interface Product { id: number; name: string; category: string; price: number; color: string; stock: number; rating: number }
export interface Customer { id: number; name: string; tier: string }
export interface Receipt { orderId: number; subtotal: number; discount: number; total: number }

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'The request failed.');
  return data as T;
}

export const getProducts = () => request<Product[]>('/products');
export const getCustomer = () => request<Customer>('/customers/me');
export const getRecommendations = (tier: string) => request<{ id: number; name: string }[]>(`/recommendations/${tier}`);
export const placeOrder = (cart: { productId: number; qty: number }[]) =>
  request<Receipt>('/checkout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cart }) });
