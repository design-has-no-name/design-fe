export function subtotal(items: { price: number; qty: number }[]) {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}

export function taxFor(amount: number) {
  return round(amount * 0.075);
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}
