export function bestWindow(values, k) {
  let max = 0;
  for (let i = 0; i + k <= values.length; i++) max = Math.max(max, values.slice(i, i + k).reduce((a, b) => a + b, 0));
  return max;
}
