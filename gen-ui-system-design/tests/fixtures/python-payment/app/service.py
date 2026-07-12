import httpx


async def create_payment(order_id: str, amount: int) -> dict:
    row = await db.execute("INSERT INTO payments", {"order_id": order_id, "amount": amount})
    response = await httpx.post("https://payments.example.test/initialize", json={"reference": row.id})
    return response.json()
