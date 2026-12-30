import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { text } from "node:stream/consumers";
import type { MailFileOutcome } from "@command-center/contracts";
import { AppError } from "@command-center/core";
import type { ChildProcesses } from "../process/child-processes.ts";

const dayMs = 86_400_000;
const signaturesStaleMs = 7 * dayMs;
const maxRunMs = 10 * 60_000;
/** Kinds that only show something. Any other kind (a program, a script, a web page, an archive) is shown in Finder and never started from here. */
const viewable = new Set([".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".tif", ".tiff", ".txt", ".csv", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".rtf", ".pages", ".numbers", ".key", ".mp3", ".m4a", ".wav", ".mp4", ".mov"]);

/** The sender chose the name: no folders, no hidden files, no control or direction marks that disguise the ending. The tail is kept, as it holds the ending. */
export const safeName = (name: string): string => name.replace(/[\p{C}/\\:]/gu, "_").slice(-80).replace(/^[.\s]+/, "") || "zalacznik";

/** Files from letters: each is checked by ClamAV before anything opens it. What cannot be checked is not opened. */
export class Attachments {
  readonly #children: Pick<ChildProcesses, "spawn">;
  readonly #folder: string;
  readonly #signatures: string;
  readonly #programs: readonly string[];
  /** One check at a time: each loads about a gigabyte of signatures. */
  #last: Promise<unknown> = Promise.resolve();

  constructor(children: Pick<ChildProcesses, "spawn">, dataDir: string, programs: readonly string[] = ["/opt/homebrew/bin", "/usr/local/bin"]) {
    this.#children = children;
    this.#folder = join(dataDir, "attachments");
    this.#signatures = join(dataDir, "clamav");
    this.#programs = programs;
    for (const folder of [this.#folder, this.#signatures]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  }

  open(name: string, data: Buffer): Promise<MailFileOutcome> {
    const next = this.#last.then(() => this.#open(name, data));
    this.#last = next.catch(() => {});
    return next;
  }

  prune(before: number): void {
    for (const name of readdirSync(this.#folder)) if (statSync(join(this.#folder, name)).mtimeMs < before) rmSync(join(this.#folder, name), { recursive: true, force: true });
  }

  async #open(name: string, data: Buffer): Promise<MailFileOutcome> {
    const programs = this.#programs.find((folder) => existsSync(join(folder, "clamscan")) && existsSync(join(folder, "freshclam")));
    if (!programs) throw new AppError("VALIDATION", "ClamAV is not installed", { reason: "mail_scanner_missing" });
    await this.#refresh(join(programs, "freshclam"));
    const folder = join(this.#folder, randomUUID());
    const path = join(folder, safeName(name));
    let kept = false;
    try {
      mkdirSync(folder, { mode: 0o700 });
      writeFileSync(path, data, { mode: 0o600 });
      // The mark a browser leaves on a download: macOS then runs its own check too when the file is opened.
      await this.#must("/usr/bin/xattr", ["-w", "com.apple.quarantine", `0081;${Math.floor(Date.now() / 1000).toString(16)};Command Center;`, path]);
      const { code, output } = await this.#run(join(programs, "clamscan"), [
        // Without the alerts a locked archive or a file past the limits would pass as clean.
        "--no-summary", "--stdout", `--database=${this.#signatures}`, "--alert-encrypted=yes", "--alert-macros=yes", "--alert-exceeds-max=yes", path,
      ]);
      const threat = /: (.+) FOUND$/m.exec(output)?.[1];
      if (code === 1 && threat) return { state: "refused", threat };
      if (code !== 0 || threat) throw new AppError("VALIDATION", "The file could not be checked", { reason: "mail_scan_failed" });
      const opens = viewable.has(extname(path).toLowerCase());
      await this.#must("/usr/bin/open", opens ? [path] : ["-R", path]);
      kept = true;
      return { state: opens ? "opened" : "shown" };
    } finally {
      if (!kept) rmSync(folder, { recursive: true, force: true });
    }
  }

  /** New signatures once a day. A failed update is forgiven while the last good one is under a week old. */
  async #refresh(freshclam: string): Promise<void> {
    const mark = join(this.#signatures, "updated");
    const age = existsSync(mark) ? Date.now() - statSync(mark).mtimeMs : Infinity;
    if (age < dayMs) return;
    const config = join(this.#signatures, "freshclam.conf");
    writeFileSync(config, "DatabaseMirror database.clamav.net\n");
    const code = await this.#run(freshclam, [`--config-file=${config}`, `--datadir=${this.#signatures}`, "--stdout"]).then((r) => r.code, () => null);
    if (code === 0) writeFileSync(mark, "");
    else if (age > signaturesStaleMs) throw new AppError("VALIDATION", "The virus signatures could not be updated", { reason: "mail_signatures" });
  }

  async #must(command: string, args: string[]): Promise<void> {
    if ((await this.#run(command, args)).code !== 0) throw new AppError("VALIDATION", "macOS refused the file", { reason: "mail_open_failed" });
  }

  async #run(command: string, args: string[]): Promise<{ code: number | null; output: string }> {
    let done: Promise<[number | null, string, string]> | undefined;
    let timer: NodeJS.Timeout | undefined;
    await this.#children.spawn({
      label: "attachment", command, args, env: { HOME: homedir(), PATH: "/usr/bin:/bin" },
      onStarted: (child) => {
        timer = setTimeout(() => child.kill("SIGKILL"), maxRunMs);
        done = Promise.all([new Promise<number | null>((resolve) => child.once("close", resolve)), text(child.stdout!), text(child.stderr!)]);
      },
    });
    const [code, output] = await done!.finally(() => clearTimeout(timer));
    return { code, output };
  }
}
