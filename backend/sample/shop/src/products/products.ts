export interface Product {
  id: string;
  name: string;
  priceCents: number;
  stock: number;
}

const catalog: Product[] = [
  { id: 'p1', name: 'Notebook', priceCents: 1200, stock: 10 },
  { id: 'p2', name: 'Pen', priceCents: 150, stock: 100 },
  { id: 'p3', name: 'Backpack', priceCents: 4500, stock: 2 },
];

export function listProducts(): Product[] {
  return catalog.map((p) => ({ ...p }));
}

export function getProduct(id: string): Product | undefined {
  return catalog.find((p) => p.id === id);
}

export function reserveStock(id: string, quantity: number): boolean {
  const product = getProduct(id);
  if (!product || quantity <= 0 || product.stock < quantity) return false;
  product.stock -= quantity;
  return true;
}
