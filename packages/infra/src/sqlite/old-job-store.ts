import type { OldJobStore } from "@command-center/core";
import type { Database } from "./database.ts";

const noFacts = JSON.stringify({ problems: [], omittedProblems: 0, exitCodes: [], changedFiles: null, omittedChangedFiles: 0 });

export function oldJobStore(db: Database): OldJobStore {
  return {
    // A purged result is the JSON value `null`: a completed job must have some value in this column.
    purgeExpired: (before, now) =>
      Number(db.run(
        `UPDATE ollama_jobs SET title = '', input_text = '', facts_json = ?, failure_message = NULL, content_purged_at = ?,
           result_json = CASE WHEN result_json IS NULL THEN NULL ELSE 'null' END, version = version + 1
         WHERE queued_at < ? AND content_purged_at IS NULL`,
        noFacts, now, before,
      ).changes),
  };
}
