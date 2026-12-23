export function pickTwo(prices, voucher) {
  for (let i = 0; i < prices.length; i++) {
    const j = prices.indexOf(voucher - prices[i]);
    if (j >= 0) return [i, j];
  }
}
