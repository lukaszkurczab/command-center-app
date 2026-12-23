import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Screenshot } from "@command-center/contracts";

const keptPerRun = 20;
/** The window gets the newest few: each picture is up to a couple of megabytes. */
const shown = 4;

/** What the agent saw, as files next to the database, newest last by name. */
export class Shots {
  readonly #root: string;
  constructor(root: string) {
    this.#root = root;
  }

  add(runId: string, shot: Omit<Screenshot, "at">, at = Date.now()): void {
    const folder = join(this.#root, runId);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, `${at}.json`), JSON.stringify({ at, ...shot }), { mode: 0o600 });
    for (const old of this.#files(folder).slice(0, -keptPerRun)) rmSync(join(folder, old), { force: true });
  }

  list(runId: string): Screenshot[] {
    const folder = join(this.#root, runId);
    return this.#files(folder).slice(-shown).reverse().map((file) => JSON.parse(readFileSync(join(folder, file), "utf8")) as Screenshot);
  }

  remove(runId: string): void {
    rmSync(join(this.#root, runId), { recursive: true, force: true });
  }

  /** Same age as the conversations: nothing stays longer than the run's transcript (ADR-047). */
  prune(before: number): void {
    for (const runId of this.#files(this.#root)) {
      if (statSync(join(this.#root, runId)).mtimeMs < before) this.remove(runId);
    }
  }

  #files(folder: string): string[] {
    try {
      return readdirSync(folder).sort();
    } catch {
      return [];
    }
  }
}
