/** The raw count was up to 6% too low on the long S4 samples. */
const safetyMargin = 1.1;

/**
 * Upper estimate of Qwen tokens. Characters per token vary from 1.5 (logs with timestamps) to 3.7 (test output),
 * because every digit and most symbols are separate tokens, so a fixed ratio would overflow the context.
 */
export function estimateLocalTokens(text: string): number {
  let tokens = 0;
  for (const match of text.matchAll(/\p{L}+|\p{N}|\n+|[^\p{L}\p{N}\s]/gu)) {
    const part = match[0];
    if (/^\p{L}/u.test(part)) {
      // Letters outside ASCII (Polish diacritics) split words into more tokens.
      const foreign = part.replace(/[a-z]/gi, "").length;
      tokens += Math.ceil(part.length / 6) + foreign;
    } else {
      tokens += 1;
    }
  }
  return Math.ceil(tokens * safetyMargin);
}

/** Deliberately low for logs and code, so the savings shown to the owner are understated rather than inflated. */
const claudeCharsPerToken = 4;
export const estimateClaudeTokens = (chars: number): number => Math.floor(chars / claudeCharsPerToken);
