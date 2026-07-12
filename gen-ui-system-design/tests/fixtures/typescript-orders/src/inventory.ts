import { db } from "./store.js";
import { log } from "./log.js";

export async function reserveStock(cart: { id: string }) {
  log("reserving stock");
  const rows = await db.stock.update({ where: { cartId: cart.id }, data: { reserved: true } });
  return rows;
}
