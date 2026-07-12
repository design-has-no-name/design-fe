const { formatTotal } = require("./format.js");

// Deliberately not exported — the runner can still trace *and* invoke it.
function applyDiscount(amount, code) {
  return code === "SAVE10" ? amount - 10 : amount;
}

function checkout(order) {
  const discounted = applyDiscount(order.amount, order.coupon);
  return formatTotal(discounted);
}

module.exports = { checkout };
