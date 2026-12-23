export function pickTwo(prices, voucher) {
  for (let i = 0; i + 1 < prices.length; i++) if (prices[i] + prices[i + 1] === voucher) return [i, i + 1];
}
