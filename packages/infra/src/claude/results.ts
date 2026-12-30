import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { TaskResult } from "@command-center/contracts";

const keptPerRun = 12;
export const maxResultBytes = 300 * 1024 * 1024;
/** One answer of `read`: small enough for a line of the RPC channel, large enough that a film loads in a second. */
const pieceBytes = 1024 * 1024;

const types: Record<string, [TaskResult["kind"], string]> = {
  mp4: ["video", "video/mp4"], m4v: ["video", "video/mp4"], mov: ["video", "video/quicktime"], webm: ["video", "video/webm"],
  mp3: ["audio", "audio/mpeg"], wav: ["audio", "audio/wav"], m4a: ["audio", "audio/mp4"],
  png: ["image", "image/png"], jpg: ["image", "image/jpeg"], jpeg: ["image", "image/jpeg"], gif: ["image", "image/gif"], webp: ["image", "image/webp"],
  md: ["text", "text/markdown"], txt: ["text", "text/plain"],
};
export const resultTypes = Object.keys(types);

/** Copies of the files the agent handed over, next to the database: the worktree they came from may change or go. */
export class Results {
  readonly #root: string;
  constructor(root: string) {
    this.#root = root;
  }

  /** `path` is already checked by the policy. Throws what the agent should read. */
  add(runId: string, path: string, title: string, at = Date.now()): TaskResult {
    const type = types[extname(path).slice(1).toLowerCase()];
    if (!type) throw new Error(`show_result takes these files: ${resultTypes.join(", ")}`);
    if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`No such file: ${path}`);
    const { size } = statSync(path);
    if (size === 0 || size > maxResultBytes) throw new Error(size === 0 ? "The file is empty" : "The file is larger than 300 MB");
    const folder = join(this.#root, runId);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const result: TaskResult = { at, title: title.trim() || basename(path), name: basename(path), kind: type[0], type: type[1], size };
    copyFileSync(path, join(folder, `${at}.bin`));
    writeFileSync(join(folder, `${at}.json`), JSON.stringify(result), { mode: 0o600 });
    for (const old of this.#files(folder).filter((f) => f.endsWith(".json")).slice(0, -keptPerRun)) {
      rmSync(join(folder, old), { force: true });
      rmSync(join(folder, old.replace(/json$/, "bin")), { force: true });
    }
    return result;
  }

  /** Newest first. */
  list(runId: string): TaskResult[] {
    const folder = join(this.#root, runId);
    return this.#files(folder).filter((f) => f.endsWith(".json")).reverse().map((file) => JSON.parse(readFileSync(join(folder, file), "utf8")) as TaskResult);
  }

  read(runId: string, at: number, offset: number): { data: string; next: number | null } {
    const file = this.#file(runId, at);
    const { size } = statSync(file);
    const piece = Buffer.alloc(Math.max(0, Math.min(pieceBytes, size - offset)));
    const handle = openSync(file, "r");
    try {
      readSync(handle, piece, 0, piece.length, offset);
    } finally {
      closeSync(handle);
    }
    const end = offset + piece.length;
    return { data: piece.toString("base64"), next: end < size ? end : null };
  }

  /** Copies the file into `folder` under its own name, numbered when that name is taken. */
  save(runId: string, at: number, folder: string): string {
    const file = this.#file(runId, at);
    const { name } = this.list(runId).find((r) => r.at === at)!;
    const ext = extname(name);
    let target = join(folder, name);
    for (let n = 2; existsSync(target); n += 1) target = join(folder, `${basename(name, ext)} ${n}${ext}`);
    copyFileSync(file, target);
    return target;
  }

  remove(runId: string): void {
    rmSync(join(this.#root, runId), { recursive: true, force: true });
  }

  /** Same age as the conversations (ADR-047). */
  prune(before: number): void {
    for (const runId of this.#files(this.#root)) {
      if (statSync(join(this.#root, runId)).mtimeMs < before) this.remove(runId);
    }
  }

  // `at` is a number by the RPC schema, so the name cannot climb out of the folder.
  #file(runId: string, at: number): string {
    const file = join(this.#root, basename(runId), `${at}.bin`);
    if (!existsSync(file)) throw new Error("No such result");
    return file;
  }

  #files(folder: string): string[] {
    try {
      return readdirSync(folder).sort();
    } catch {
      return [];
    }
  }
}
