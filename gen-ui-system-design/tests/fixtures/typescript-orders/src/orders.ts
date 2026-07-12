import { validateCart } from "./cart.js";
import { reserveStock } from "./inventory.js";
import { capturePayment } from "./billing.js";
import { notifyCustomer } from "./notify.js";
import { log } from "./log.js";

export async function placeOrder(input: { cartId: string }) {
  log("placing order");
  const cart = await validateCart(input.cartId);
  const reservation = await reserveStock(cart);
  const receipt = await capturePayment(cart);
  const notice = await notifyCustomer(cart, receipt);
  return { cart, reservation, receipt, notice };
}
