import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * The embedding model in Ollama.
 * shortcut: vectors of another length are skipped and never made again, so delete the vectors file after changing the model.
 */
export const vectorModel = "bge-m3";
const partChars = 2_000;
const batch = 16;
const retryMs = 60_000;
/**
 * Meaning ranks only what has vectors, so with few of them it puts chance notes above the right ones. Measured on 30
 * questions with 40 of 3638 notes ready: the right note in the first eight for 4, against 18 by words alone and 22 with all.
 */
const enough = 0.9;

type Embed = (texts: string[]) => Promise<number[][]>;
/** What the note reader knows about a note: `sections` are where each heading's part starts in its text. */
interface Known { mtime: number; vault: string; sections: number[] }
/** `vectors` holds one vector after another, `sizes` their lengths, `starts` where each part begins in the note. */
interface Stored { mtime: number; starts: number[]; vectors: Int8Array; sizes: number[] }
export interface MeaningStatus { indexed: number; total: number; state: "idle" | "working" | "off" }

/** One byte for a number, scaled by the vector's largest one. Measured on 30 questions: the same notes in the same places as with four bytes. */
const pack = (vector: number[]): Int8Array => {
  const top = vector.reduce((max, x) => Math.max(max, Math.abs(x)), 0) || 1;
  return Int8Array.from(vector, (x) => Math.round((x / top) * 127));
};

/**
 * Vectors of note sections for search by meaning, made by a local model and kept in a file of their own that can be
 * deleted at any time. Nothing is computed until a question is asked: the first one starts the index, which goes on
 * in the background and is saved note by note. Until nearly all the notes asked about are ready, words alone answer.
 * shortcut: vectors of deleted notes stay in the file (1 kB a section); delete the file to shrink it.
 */
export class NoteVectors {
  readonly #db: DatabaseSync;
  readonly #embed: Embed;
  readonly #notes = new Map<string, Stored>();
  #busy = false;
  #retryAt = 0;

  constructor(file: string, embed: Embed) {
    this.#embed = embed;
    mkdirSync(dirname(file), { recursive: true });
    this.#db = new DatabaseSync(file);
    this.#db.exec("CREATE TABLE IF NOT EXISTS notes (path TEXT PRIMARY KEY, mtime REAL NOT NULL, starts TEXT NOT NULL, vectors BLOB NOT NULL)");
    for (const row of this.#db.prepare("SELECT path, mtime, starts, vectors FROM notes").all()) {
      const bytes = row["vectors"] as Uint8Array;
      this.#keep(row["path"] as string, row["mtime"] as number, JSON.parse(row["starts"] as string) as number[], new Int8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
    }
  }

  /** How many of the notes have vectors of their current text. `off`: the model did not answer a moment ago. */
  status(notes: ReadonlyMap<string, Known>): MeaningStatus {
    let indexed = 0;
    for (const [path, note] of notes) if (this.#notes.get(path)?.mtime === note.mtime) indexed++;
    return { indexed, total: notes.size, state: Date.now() < this.#retryAt ? "off" : this.#busy ? "working" : "idle" };
  }

  /** Notes by the section closest in meaning to the question, best first; none when the model does not answer or too few notes are ready. */
  async closest(question: string, notes: ReadonlyMap<string, Known>, vault?: string): Promise<{ path: string; from: number; score: number }[]> {
    if (Date.now() < this.#retryAt) return [];
    this.#start(notes);
    const asking = [...notes].filter(([, note]) => vault === undefined || note.vault === vault);
    const ready = asking.filter(([path, note]) => this.#notes.get(path)?.mtime === note.mtime);
    if (ready.length === 0 || ready.length < enough * asking.length) return [];
    let asked: Int8Array;
    try {
      asked = pack((await this.#embed([question]))[0]!);
    } catch {
      this.#retryAt = Date.now() + retryMs;
      return [];
    }
    const dims = asked.length, askedSize = Math.hypot(...asked);
    const found: { path: string; from: number; score: number }[] = [];
    for (const [path] of ready) {
      const stored = this.#notes.get(path)!;
      if (stored.vectors.length !== stored.starts.length * dims) continue;
      let best = -1, from = 0;
      for (const [part, start] of stored.starts.entries()) {
        let dot = 0;
        for (let i = 0, at = part * dims; i < dims; i++) dot += asked[i]! * stored.vectors[at + i]!;
        const score = dot / (askedSize * stored.sizes[part]!);
        if (score > best) { best = score; from = start; }
      }
      if (stored.starts.length > 0) found.push({ path, from, score: best });
    }
    return found.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  }

  /** Embeds the notes that changed, in the background, one run at a time. */
  #start(notes: ReadonlyMap<string, Known>): void {
    if (this.#busy) return;
    const stale = [...notes].filter(([path, note]) => this.#notes.get(path)?.mtime !== note.mtime);
    if (stale.length === 0) return;
    // Smallest vault first: a few hundred notes are ready in minutes, a vault of thousands takes an hour.
    const inVault = new Map<string, number>();
    for (const note of notes.values()) inVault.set(note.vault, (inVault.get(note.vault) ?? 0) + 1);
    stale.sort((a, b) => inVault.get(a[1].vault)! - inVault.get(b[1].vault)!);
    this.#busy = true;
    void this.#index(stale).catch(() => { this.#retryAt = Date.now() + retryMs; }).finally(() => { this.#busy = false; });
  }

  async #index(stale: [string, Known][]): Promise<void> {
    const save = this.#db.prepare("INSERT OR REPLACE INTO notes (path, mtime, starts, vectors) VALUES (?, ?, ?, ?)");
    for (const [path, note] of stale) {
      const text = await readFile(path, "utf8").catch(() => null);
      if (text === null) continue; // gone since the reader saw it
      // The same parts as in the measurement: the note's name, then one heading's part, cut where the model would stop reading anyway.
      const parts = note.sections
        .map((from, i) => ({ from, text: `${basename(path, ".md")}\n${text.slice(from, note.sections[i + 1] ?? text.length)}`.slice(0, partChars) }))
        .filter((part) => part.text.trim().length > 20);
      const made: Int8Array[] = [];
      for (let i = 0; i < parts.length; i += batch) made.push(...(await this.#embed(parts.slice(i, i + batch).map((part) => part.text))).map(pack));
      const vectors = new Int8Array(made.reduce((sum, vector) => sum + vector.length, 0));
      made.reduce((at, vector) => (vectors.set(vector, at), at + vector.length), 0);
      const starts = parts.map((part) => part.from);
      save.run(path, note.mtime, JSON.stringify(starts), new Uint8Array(vectors.buffer));
      this.#keep(path, note.mtime, starts, vectors);
    }
  }

  #keep(path: string, mtime: number, starts: number[], vectors: Int8Array): void {
    const dims = starts.length > 0 ? vectors.length / starts.length : 0;
    this.#notes.set(path, { mtime, starts, vectors, sizes: starts.map((_, part) => Math.hypot(...vectors.subarray(part * dims, (part + 1) * dims)) || 1) });
  }
}
