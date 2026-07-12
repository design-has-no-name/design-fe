import { subtotal, taxFor } from "./money.js";

export interface Cart {
  items: { price: number; qty: number }[];
  coupon?: string;
  apiKey?: string;
}

export async function computeTotal(cart: Cart) {
  const st = subtotal(cart.items);
  const tax = taxFor(st);
  const discount = cart.coupon ? 5 : 0;
  return { subtotal: st, tax, total: st + tax - discount };
}
