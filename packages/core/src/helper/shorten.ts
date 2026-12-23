import type { Problem } from "@command-center/contracts";
import { estimateLocalTokens } from "./tokens.ts";

const around = 3;

/**
 * Fits a long input into the model's context: problem lines with their surroundings first, then the start
 * and the end. Gaps are marked, so the model knows that something is missing. Ollama itself does not
 * report an input longer than `num_ctx`.
 */
export function shortenInput(text: string, problems: readonly Problem[], maxTokens: number): { text: string; shortened: boolean } {
  if (estimateLocalTokens(text) <= maxTokens) return { text, shortened: false };
  const lines = text.split(/\r?\n/).map((line) => clipTokens(line, Math.floor(maxTokens / 8)));
  const costs = lines.map((line) => estimateLocalTokens(line) + 1);
  const keep = new Set<number>();
  const gapCost = 12;
  let budget = maxTokens - gapCost;
  /** Adds lines in the given order until the share is used up. */
  const take = (indexes: Iterable<number>, share: number) => {
    let left = Math.min(budget, share);
    for (const index of indexes) {
      if (index < 0 || index >= lines.length || keep.has(index)) continue;
      const neighbour = keep.has(index - 1) || keep.has(index + 1);
      const cost = costs[index]! + (neighbour ? 0 : gapCost);
      if (cost > left) return;
      keep.add(index);
      left -= cost;
      budget -= cost;
    }
  };
  const problemLines = problems.map((p) => p.line - 1);
  take(problemLines, maxTokens * 0.5);
  take(problemLines.flatMap((i) => Array.from({ length: around * 2 + 1 }, (_, k) => i - around + k)), maxTokens * 0.25);
  take(lines.keys(), budget / 2);
  take(Array.from(lines.keys()).reverse(), budget);

  const output: string[] = [];
  let previous = -1;
  for (const index of [...keep].sort((a, b) => a - b)) {
    if (index > previous + 1) output.push(`[… ${index - previous - 1} lines omitted …]`);
    output.push(lines[index]!);
    previous = index;
  }
  if (previous < lines.length - 1) output.push(`[… ${lines.length - 1 - previous} lines omitted …]`);
  return { text: output.join("\n"), shortened: true };
}

function clipTokens(line: string, maxTokens: number): string {
  if (line.length <= maxTokens) return line; // a token has at least one character
  let end = line.length;
  while (estimateLocalTokens(line.slice(0, end)) > maxTokens) end = Math.floor(end * 0.8);
  return end === line.length ? line : `${line.slice(0, end)} [… line shortened …]`;
}
