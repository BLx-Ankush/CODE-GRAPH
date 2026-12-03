import { requireUser } from '../auth/auth';
import { cartTotalCents, clearCart } from '../cart/cart';

export interface Receipt {
  receiptId: string;
  userId: string;
  amountCents: number;
  last4: string;
}

let receiptCounter = 0;

export function isValidCard(cardNumber: string): boolean {
  const digits = cardNumber.replace(/\s+/g, '');
  return /^\d{16}$/.test(digits);
}

export function checkout(token: string, cardNumber: string): Receipt {
  const user = requireUser(token);
  if (!isValidCard(cardNumber)) throw new Error('Card declined');
  const amountCents = cartTotalCents(token);
  if (amountCents === 0) throw new Error('Cart is empty');
  receiptCounter += 1;
  clearCart(user.id);
  return { receiptId: `r-${receiptCounter}`, userId: user.id, amountCents, last4: cardNumber.replace(/\s+/g, '').slice(-4) };
}
