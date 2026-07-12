import http from "node:http";

export function greet(name, apiKey) {
  const message = decorate(`hello ${name}`);
  return message;
}

function decorate(text) {
  return `✦ ${text} ✦`;
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://localhost");
  const name = url.searchParams.get("name") || "world";
  response.end(greet(name, "live-secret-value"));
});

server.listen(Number(process.env.PORT || 8978), "127.0.0.1", () => {
  console.log("live-app ready");
});
