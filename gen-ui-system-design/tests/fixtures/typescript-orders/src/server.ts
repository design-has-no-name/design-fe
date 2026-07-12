import express from "express";
import { placeOrder } from "./orders.js";

const app = express();

export async function createOrder(request: { body: { cartId: string } }) {
  const order = await placeOrder(request.body);
  return order;
}

app.post("/orders", createOrder);
