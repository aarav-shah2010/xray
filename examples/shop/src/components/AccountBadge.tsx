import { useEffect, useState } from 'react';
import { getCustomer, type Customer } from '../api';

export function AccountBadge() {
  const [customer, setCustomer] = useState<Customer | null>(null);
  useEffect(() => {
    getCustomer().then(setCustomer);
  }, []);
  return <span className="account">{customer ? `${customer.name}, ${customer.tier}` : 'Signing in'}</span>;
}
