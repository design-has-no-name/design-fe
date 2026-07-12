import express from "express";
import { initializePayment } from "./payments.js";

const app = express();

export async function checkout(request: { body: { orderId: string; amount: number } }) {
  const payment = await initializePayment(request.body.orderId, request.body.amount);
  return { authorizationUrl: payment.authorizationUrl };
}

app.post("/payments", checkout);
