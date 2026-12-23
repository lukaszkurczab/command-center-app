import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AppError } from "@command-center/core";
import type { ChildProcesses } from "../process/child-processes.ts";

export const whisperModel = "ggml-large-v3-turbo-q5_0.bin";

/** Speech to text on this Mac with whisper.cpp (ADR-043). The recording is deleted as soon as it is read. */
export class Whisper {
  readonly #children: ChildProcesses;
  readonly #binary: string;
  readonly #folder: string;
  constructor(children: ChildProcesses, options: { binary?: string; dataDir: string }) {
    this.#children = children;
    this.#binary = options.binary ?? "/opt/homebrew/bin/whisper-cli";
    this.#folder = join(options.dataDir, "models");
  }

  status(): { ready: boolean; missing: string | null } {
    const missing = !existsSync(this.#binary) ? "Brak programu whisper-cli (brew install whisper.cpp)." : !existsSync(join(this.#folder, whisperModel)) ? `Brak modelu ${join(this.#folder, whisperModel)}.` : null;
    return { ready: missing === null, missing };
  }

  async transcribe(wav: Buffer): Promise<string> {
    const { missing } = this.status();
    if (missing) throw new AppError("VALIDATION", missing);
    if (wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF") throw new AppError("VALIDATION", "The recording is not a WAV file");
    mkdirSync(this.#folder, { recursive: true });
    const file = join(this.#folder, `recording-${randomUUID()}.wav`);
    writeFileSync(file, wav, { mode: 0o600 });
    try {
      return await new Promise<string>((resolve, reject) => {
        const onStarted = (child: ChildProcess) => {
          let out = "";
          child.stdout?.on("data", (d) => (out += d));
          child.stderr?.resume(); // its progress text must not fill the pipe
          const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
          child.once("close", (code) => {
            clearTimeout(timer);
            if (code === 0) resolve(out.replace(/\s+/g, " ").trim());
            else reject(new AppError("INTERNAL", "Whisper could not read the recording"));
          });
          child.stdin?.end();
        };
        this.#children.spawn({ label: "whisper", command: this.#binary, args: ["-m", join(this.#folder, whisperModel), "-l", "pl", "-nt", "-np", "-f", file], env: { HOME: homedir() }, onStarted }).catch(reject);
      });
    } finally {
      rmSync(file, { force: true });
    }
  }
}
