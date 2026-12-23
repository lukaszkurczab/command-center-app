export function isBalanced(text) {
  const open = { ")": "(", "]": "[", "}": "{" };
  const stack = [];
  for (const ch of text) {
    if ("([{".includes(ch)) stack.push(ch);
    else if (open[ch] && stack.pop() !== open[ch]) return false;
  }
  return stack.length === 0;
}
