import { log } from "./log.js";

export async function capturePayment(cart: { id: string; total: number }) {
  log("capturing payment");
  const response = await fetch("https://billing.example.test/charge", {
    method: "POST",
    body: JSON.stringify({ reference: cart.id, amount: cart.total }),
  });
  return response.json();
}
