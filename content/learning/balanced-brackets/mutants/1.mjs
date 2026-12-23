export function isBalanced(text) {
  const count = (c) => text.split(c).length - 1;
  return count("(") === count(")") && count("[") === count("]") && count("{") === count("}");
}
