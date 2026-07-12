export const db = {
  cart: { async find(id: string) { return { id, total: 100 }; } },
  stock: { async update(_query: unknown) { return [{ ok: true }]; } },
};

export async function loadCart(cartId: string) {
  const cart = await db.cart.find(cartId);
  return cart;
}
