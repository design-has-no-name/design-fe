def compute_total(cart):
    st = subtotal(cart["items"])
    tax = tax_for(st)
    return {"subtotal": st, "tax": tax, "total": round(st + tax, 2)}


def subtotal(items):
    return sum(item["price"] * item["qty"] for item in items)


def tax_for(amount):
    return round(amount * 0.075, 2)
