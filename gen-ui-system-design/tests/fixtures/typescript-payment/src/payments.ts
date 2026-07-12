import { db } from "./store.js";

export async function initializePayment(orderId: string, amount: number): Promise<{ authorizationUrl: string }> {
  const row = await db.payment.create({ data: { orderId, amount, status: "pending" } });
  const providerResponse = await fetch("https://payments.example.test/initialize", {
    method: "POST",
    body: JSON.stringify({ reference: row.id, amount }),
  });
  return providerResponse.json();
}
