import { loadCart } from "./store.js";
import { log } from "./log.js";

export async function validateCart(cartId: string) {
  log("validating cart");
  const cart = await loadCart(cartId);
  const valid = checkTotals(cart);
  return { ...cart, valid };
}

function checkTotals(cart: { total: number }) {
  return cart.total >= 0;
}
