function formatTotal(amount) {
  return { total: amount, display: `$${amount.toFixed(2)}` };
}

module.exports = { formatTotal };
