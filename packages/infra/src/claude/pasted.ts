import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const names = /[0-9a-f-]{36}\.(?:png|jpeg|gif|webp)/g;

/** Pictures the owner pasted into a message, next to the database; the message names the file and Claude reads it. */
export class PastedImages {
  readonly folder: string;
  constructor(folder: string) {
    this.folder = folder;
    mkdirSync(folder, { recursive: true, mode: 0o700 }); // the policy lets in only folders that exist
  }

  save(image: Buffer, type: string): string {
    const path = join(this.folder, `${randomUUID()}.${type}`);
    writeFileSync(path, image, { mode: 0o600 });
    return path;
  }

  /** Removes the pictures a message names. */
  removeNamedIn(text: string): void {
    for (const [name] of text.matchAll(names)) rmSync(join(this.folder, name), { force: true });
  }

  /** Same age as the conversations (ADR-047); also takes the pictures that were pasted and never sent. */
  prune(before: number): void {
    for (const name of readdirSync(this.folder)) if (statSync(join(this.folder, name)).mtimeMs < before) rmSync(join(this.folder, name), { force: true });
  }
}
