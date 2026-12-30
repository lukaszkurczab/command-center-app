/**
 * Which tabs stay in the row, by index; the rest go behind the "more" button, which takes `more` of the room.
 * The open tab always stays, and the others keep their order.
 */
export function fitting(widths: readonly number[], room: number, open: number, more: number): number[] {
  const all = widths.map((_, i) => i);
  if (widths.reduce((sum, width) => sum + width, 0) <= room) return all;
  let left = room - more - (widths[open] ?? 0);
  const first = all.find((i) => i !== open && (left -= widths[i]!) < 0) ?? widths.length;
  return all.filter((i) => i === open || i < first);
}
