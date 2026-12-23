export function pickTwo(prices, voucher) {
  const seen = new Map();
  for (let i = 0; i < prices.length; i++) {
    if (seen.has(voucher - prices[i])) return [seen.get(voucher - prices[i]), i];
    seen.set(prices[i], i);
  }
}
