import { requireUser } from '../auth/auth';
import { getProduct } from '../products/products';

export interface CartLine {
  productId: string;
  quantity: number;
  unitPriceCents: number;
}

const carts = new Map<string, CartLine[]>();

export function addToCart(token: string, productId: string, quantity: number): CartLine[] {
  const user = requireUser(token);
  const product = getProduct(productId);
  if (!product) throw new Error(`Unknown product ${productId}`);
  if (quantity <= 0) throw new Error('Quantity must be positive');
  const lines = carts.get(user.id) ?? [];
  const existing = lines.find((l) => l.productId === productId);
  if (existing) existing.quantity += quantity;
  else lines.push({ productId, quantity, unitPriceCents: product.priceCents });
  carts.set(user.id, lines);
  return lines.map((l) => ({ ...l }));
}

export function getCart(token: string): CartLine[] {
  const user = requireUser(token);
  return (carts.get(user.id) ?? []).map((l) => ({ ...l }));
}

export function cartTotalCents(token: string): number {
  const lines = getCart(token);
  return lines.reduce((sum, l) => sum + l.unitPriceCents * l.quantity, 0);
}

export function clearCart(userId: string): void {
  carts.delete(userId);
}
