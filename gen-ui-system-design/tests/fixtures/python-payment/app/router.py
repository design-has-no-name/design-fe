from fastapi import APIRouter
from .service import create_payment

router = APIRouter()


@router.post("/payments")
async def checkout(order_id: str, amount: int) -> dict:
    payment = await create_payment(order_id, amount)
    return {"authorization_url": payment["authorization_url"]}
