export function bestWindow(values, k) {
  let sum = 0;
  for (let i = 0; i < k; i++) sum += values[i];
  let max = sum;
  for (let i = k; i < values.length; i++) max = Math.max(max, (sum += values[i] - values[i - k]));
  return max;
}
