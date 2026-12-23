import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ChildProcesses } from "../process/child-processes.ts";

export const piperVoice = "pl_PL-darkman-medium.onnx";
/** Below 1 is faster; the owner asked for slightly faster than the voice's own pace. */
const lengthScale = "0.9";

/**
 * Reading aloud on this Mac: Piper with the chosen voice when it is installed in the data folder (ADR-043),
 * otherwise `say` with the best system voice. One text at a time; a new one stops the old one.
 */
export class Voice {
  readonly #children: ChildProcesses;
  readonly #say: string;
  readonly #folder: string;
  #current: ChildProcess | null = null;
  /** Grows with every speak and stop, so a text that was stopped while being prepared is never played. */
  #turn = 0;
  /** Called when a text was read to the end or stopped. */
  onEnded: (id: string) => void = () => {};

  constructor(children: ChildProcesses, options: { dataDir: string; say?: string; play?: string }) {
    this.#children = children;
    this.#say = options.say ?? "/usr/bin/say";
    this.#play = options.play ?? "/usr/bin/afplay";
    this.#folder = join(options.dataDir, "piper");
  }
  readonly #play: string;

  async speak(id: string, text: string): Promise<void> {
    this.stop();
    const turn = this.#turn;
    const python = join(this.#folder, "venv", "bin", "python");
    const model = join(this.#folder, "voices", piperVoice);
    if (!existsSync(python) || !existsSync(model)) {
      const voice = await this.#polish();
      if (turn !== this.#turn) return this.onEnded(id);
      return this.#run("say", this.#say, [...(voice ? ["-v", voice] : []), "-f", "-"], text, () => this.onEnded(id));
    }
    // shortcut: the whole text is synthesized before it plays; split it into sentences if long answers start too late.
    const file = join(this.#folder, `speech-${randomUUID()}.wav`);
    const finished = () => {
      rmSync(file, { force: true });
      this.onEnded(id);
    };
    await this.#run("piper", python, ["-m", "piper", "-m", model, "--length-scale", lengthScale, "-f", file], text, (code) => {
      if (code !== 0 || turn !== this.#turn) return finished();
      void this.#run("play", this.#play, [file], "", finished).catch(finished);
    });
  }

  stop(): void {
    this.#turn++;
    this.#current?.kill("SIGTERM");
    this.#current = null;
  }

  /** Text goes through stdin, so it is not visible in the process list. */
  async #run(label: string, command: string, args: string[], input: string, done: (code: number | null) => void): Promise<void> {
    await this.#children.spawn({
      label, command, args, env: { HOME: homedir(), LANG: "pl_PL.UTF-8" },
      onStarted: (child) => {
        this.#current = child;
        child.stdout?.resume();
        child.stderr?.resume();
        child.once("close", (code) => {
          if (this.#current === child) this.#current = null;
          done(code);
        });
        child.stdin?.on("error", () => {});
        child.stdin?.end(input);
      },
    });
  }

  /** The best Polish voice installed: a premium one, else an enhanced one, else any. */
  async #polish(): Promise<string | null> {
    let out = "";
    await new Promise<void>((resolve, reject) => {
      this.#children.spawn({
        label: "voices", command: this.#say, args: ["-v", "?"], env: { HOME: homedir() },
        onStarted: (child) => {
          child.stdout?.on("data", (d) => (out += d));
          child.once("close", () => resolve());
          child.stdin?.end();
        },
      }).catch(reject);
    });
    const names = out.split("\n").flatMap((line) => /^(.+?)\s+pl_PL\s+#/.exec(line)?.[1] ?? []);
    return names.find((n) => /premium/i.test(n)) ?? names.find((n) => /enhanced|rozszerz|ulepsz/i.test(n)) ?? names[0] ?? null;
  }
}
