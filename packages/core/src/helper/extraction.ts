import type { ExtractedFacts, Problem } from "@command-center/contracts";

const maxProblems = 100;
const maxLineLength = 500;

// Words are delimited by \p{L} instead of \b, which treats Polish letters as word boundaries.
const word = (alternatives: string, flags = "iu") => new RegExp(`(?<![\\p{L}\\d])(?:${alternatives})(?![\\p{L}\\d])`, flags);
const security = word("GHSA-[\\w-]+|CVE-\\d{4}-\\d+|vulnerabilit(?:y|ies)|vulnerable|podatnoś(?:ć|ci)");
const error = word(
  "\\p{L}*error|\\p{L}*exception|err!?|errors|fatal|panic|failed|failure|failures|fail|traceback|unhandled|abandoned|crash(?:ed)?|" +
    "not found|timed? ?out|denied|refused|expected .{1,200} (?:got|received|to be|but)|błąd|błędy|błędów",
);
const warning = word("warn|warning|warnings|deprecated|flaky|ostrzeżeni[ea]");
const passed = /^\s*(?:✓|✔|√|PASS\b|ok\b)/i;
/** "0 errors" mentions a problem only to say that there is none. Removed first, so "3 failed, 0 errors" still counts. */
const zeroCounts = word(
  "(?:0|no|zero|without|brak|bez) (?:new )?(?:errors?|warnings?|failed|failures?|fail|vulnerabilities|błędów|ostrzeżeń)", "giu",
);
const exitCode = /\b(?:exit(?:ed)?(?:\s+with)?(?:\s+(?:code|status))?|exit_?code|kod(?:em)? wyjścia)[\s:=]+(-?\d{1,3})\b/gi;

function severityOf(line: string): Problem["severity"] | null {
  if (passed.test(line)) return null;
  const relevant = line.replace(zeroCounts, "");
  if (security.test(relevant)) return "security";
  if (error.test(relevant)) return "error";
  if (warning.test(relevant)) return "warning";
  return null;
}

const clip = (line: string) => (line.length > maxLineLength ? `${line.slice(0, maxLineLength)}…` : line);
/** Timestamps, ids and counters differ between repetitions of one problem. */
const signature = (line: string) => line.replace(/\b[0-9a-f]{7,}\b/gi, "#").replace(/\d+/g, "#").trim();
const rank: Record<Problem["severity"], number> = { security: 0, error: 1, warning: 2 };

/** Finds problem lines and exit codes with plain rules, so a model cannot lose them (ADR-026). */
export function extractFacts(text: string): Pick<ExtractedFacts, "problems" | "omittedProblems" | "exitCodes"> {
  const problems = new Map<string, Problem>();
  const exitCodes: ExtractedFacts["exitCodes"] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    for (const match of line.matchAll(exitCode)) {
      if (exitCodes.length < maxProblems) exitCodes.push({ code: Number(match[1]), line: index + 1 });
    }
    const severity = severityOf(line);
    if (!severity) return;
    const key = signature(line);
    const known = problems.get(key);
    if (known) known.count++;
    else problems.set(key, { severity, line: index + 1, text: clip(line.trim()), count: 1 });
  });
  // When there are too many, the most serious ones stay; the output is in the order of the input.
  const all = [...problems.values()];
  const kept = [...all].sort((a, b) => rank[a.severity] - rank[b.severity] || a.line - b.line).slice(0, maxProblems);
  return { problems: kept.sort((a, b) => a.line - b.line), omittedProblems: all.length - kept.length, exitCodes };
}
