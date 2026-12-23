import type { ExtractedFacts, HelperResult } from "@command-center/contracts";

/** Size of what Claude would get instead of the original text: the description and the extracted facts. */
export function replacementChars(result: HelperResult, facts: ExtractedFacts): number {
  return JSON.stringify(result).length + JSON.stringify(facts).length;
}
