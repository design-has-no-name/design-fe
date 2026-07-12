import http from "node:http";

export function priceOrder(order) {
  const base = subtotal(order.items);
  const shipping = shippingFor(base);
  return { base, shipping, total: base + shipping };
}

function subtotal(items) {
  return items.reduce((sum, item) => sum + item.price, 0);
}

function shippingFor(base) {
  return base > 100 ? 0 : 9.99;
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://localhost");
  const price = Number(url.searchParams.get("price") || "50");
  // A real async hop, so grouping has to survive an await boundary.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const quote = priceOrder({ items: [{ price }], token: "shhh" });
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(quote));
});

server.listen(Number(process.env.PORT || 8991), "127.0.0.1", () => {
  console.log("launch-app ready");
});
