import type { Product } from '../api';
import { money } from '../money';

export function ProductCard({ product, onAdd }: { product: Product; onAdd: (product: Product) => void }) {
  return (
    <article className="card">
      <div className="swatch" style={{ background: product.color }} />
      <h2>{product.name}</h2>
      <p>
        {money(product.price)} <Rating value={product.rating} />
      </p>
      <button onClick={() => onAdd(product)}>Add to cart</button>
    </article>
  );
}

function Rating({ value }: { value: number }) {
  return <span className="rating">{value.toFixed(1)} of 5</span>;
}
