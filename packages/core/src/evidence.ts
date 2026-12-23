import type { Evidence } from "@command-center/contracts";
import { AppError } from "./errors.ts";
import type { Transaction } from "./ports.ts";

/** `corroborated` needs at least two independent sources (blueprint 4.2, Evidence). */
export function recordEvidence(tx: Transaction, evidence: Evidence, corroboratedBy: readonly string[] = []): void {
  const sources = new Set(
    corroboratedBy.map((id) => {
      const source = tx.evidence.get(id);
      if (!source) throw new AppError("NOT_FOUND", "Corroborating evidence does not exist", { id });
      return `${source.sourceType}:${source.sourceId ?? source.sourceUri ?? source.id}`;
    }),
  );
  if (evidence.confidence === "corroborated" && sources.size < 2) {
    throw new AppError("VALIDATION", "Corroborated evidence needs two independent sources");
  }
  tx.evidence.insert(evidence, corroboratedBy);
}
