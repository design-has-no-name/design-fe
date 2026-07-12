export async function notifyCustomer(cart: { id: string }, receipt: { id: string }) {
  const message = buildEmail(cart, receipt);
  return { sent: true, message };
}

function buildEmail(cart: { id: string }, receipt: { id: string }) {
  return `Order ${cart.id} paid with receipt ${receipt.id}`;
}
