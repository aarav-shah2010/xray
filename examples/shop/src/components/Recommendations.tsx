import { useEffect, useState } from 'react';
import { getCustomer, getRecommendations } from '../api';

export function Recommendations() {
  const [items, setItems] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => {
    async function load() {
      const customer = await getCustomer(); // AccountBadge already asked for this
      setItems(await getRecommendations(customer.tier));
    }
    load();
  }, []);
  if (!items.length) return null;
  return (
    <div className="recs">
      <h2>Often reordered</h2>
      {items.map((item) => <p key={item.id}>{item.name}</p>)}
    </div>
  );
}
