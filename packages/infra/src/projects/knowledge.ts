import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import type { Agenda, Note, NoteFile, NoteRef, PlanStatus } from "@command-center/contracts";
import { planStatuses } from "@command-center/contracts";
import { AppError, type Passage } from "@command-center/core";
import { plain } from "./notes.ts";
import { withDeadline } from "./reader.ts";
import type { MeaningStatus, NoteVectors } from "./vectors.ts";

const maxNote = 120_000;
const maxResults = 50;
const maxPassage = 2_500;
const load = (path: string) => withDeadline(path, readFile(path, "utf8"));
const entries = (path: string) => withDeadline(path, readdir(path, { withFileTypes: true }));
const title = (path: string) => basename(path, ".md");
const body = (markdown: string) => markdown.replace(/^---\n[\s\S]*?\n---\n/, "");

const rescanMs = 3_000;
const inboxPath = "Knowledge/Inbox.md";
/** Lower case without diacritics, one character for one, so positions stay. */
const fold = (text: string) => text.toLocaleLowerCase("pl").normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ł", "l");
/** Words of a question that say nothing about its subject. Only the question is filtered; notes are read as they are. */
const stopWords = new Set(fold("a aby albo ale bez bo by być będę będzie był była było były chcę co czego czemu czy czyli dla do gdy gdzie go i ich ile im iść jak jaka jaką jaki jakie jakim jest jeśli jeszcze już każdy kiedy kto który której których którego która które którą ma mają mam mi mnie mogę może mój moja moje mojej mojego mu mieli miał muszę na nad nam nas nie niż o od oraz po pod podczas przez przed przy są się skąd swoje swój ta tak także tam te tego tej ten to tu tym u w we wiedział więc wobec z za ze że żeby").split(" "));
/** What a question asks about. A crude stem: Polish endings change, the first six letters rarely do. */
const termsOf = (question: string) => [...new Set((fold(question).match(/[a-z0-9]+/g) ?? []).filter((word) => !stopWords.has(word)).map((word) => word.slice(0, 6)))];
const wordChar = /[a-z0-9]/;
/** Where words with this stem begin in a folded text; a term shorter than a stem is a whole word. */
function startsOf(text: string, term: string): number[] {
  const starts: number[] = [];
  for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1)) {
    if (at > 0 && wordChar.test(text[at - 1]!)) continue;
    if (term.length < 6 && wordChar.test(text[at + term.length] ?? " ")) continue;
    starts.push(at);
  }
  return starts;
}
const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");
const statusLine = /^status:[ \t]*(\S+)[ \t]*$/m;
const frontmatter = /^---\n([\s\S]*?)\n---\n/;
/** A plan without a status is active: nothing disappears because of a missing line. */
const planStatus = (text: string): PlanStatus => {
  const value = statusLine.exec(frontmatter.exec(text)?.[1] ?? "")?.[1];
  return planStatuses.find((s) => s === value) ?? "aktywny";
};

/** Writes `status:` into the frontmatter and leaves every other line as it was. */
export function withStatus(text: string, status: PlanStatus): string {
  const found = frontmatter.exec(text);
  if (!found) return `---\nstatus: ${status}\n---\n\n${text}`;
  const head = found[1]!;
  const next = statusLine.test(head) ? head.replace(statusLine, `status: ${status}`) : `${head}\nstatus: ${status}`;
  return `---\n${next}\n---\n${text.slice(found[0].length)}`;
}

/** Open and finished checkboxes of the task list. A date counts only when the line calls it a deadline or a reminder. */
export function openTasks(markdown: string, path = "Knowledge/Zadania.md"): Agenda["sections"] {
  const sections: Agenda["sections"] = [];
  let heading = "";
  for (const [index, ended] of markdown.split("\n").entries()) {
    const line = ended.replace(/\r$/, "");
    heading = /^##\s+(.*)$/.exec(line)?.[1] ?? heading;
    const [, mark, text] = /^\s*- \[( |x|X)\]\s+(.*)$/.exec(line) ?? [];
    if (text === undefined) continue;
    const status: PlanStatus = mark !== " " ? "zakonczony" : /^(oczek|odroc|zawiesz)/i.test(heading) ? "odroczony" : "aktywny";
    let section = sections.find((s) => s.title === heading && s.status === status);
    if (!section) sections.push((section = { title: heading, status, tasks: [] }));
    const due = /(?:termin|przypomnienie)[^0-9\n]{0,8}(\d{4}-\d{2}-\d{2})/i.exec(text)?.[1] ?? null;
    section.tasks.push({ text: plain(text), due, path, line: index, raw: line });
  }
  return sections;
}

export class KnowledgeReader {
  readonly #vaults: string;
  /**
   * `sections`: where each heading's part starts in `folded`; the first one starts after the frontmatter.
   * `stems`: the note's distinct word stems between spaces, made at the first question that needs them.
   */
  readonly #index = new Map<string, { mtime: number; folded: string; name: string; headings: string; vault: string; sections: number[]; stems?: string }>();
  #seenAt = 0;
  readonly #vectors: NoteVectors | undefined;
  constructor(roots: { vaults: string; vectors?: NoteVectors | undefined }) {
    this.#vaults = roots.vaults;
    this.#vectors = roots.vectors;
  }

  async agenda(): Promise<Agenda> {
    const tasks = join(this.#vaults, "Knowledge", "Zadania.md");
    const plans = join(this.#vaults, "Knowledge", "Plans");
    const agenda: Agenda = { sections: existsSync(tasks) ? openTasks(await load(tasks)) : [], plans: [] };
    const inbox = join(this.#vaults, inboxPath);
    if (existsSync(inbox)) agenda.sections.push(...openTasks(await load(inbox), inboxPath));
    for (const file of existsSync(plans) ? await withDeadline(plans, readdir(plans)) : []) {
      if (!file.endsWith(".md")) continue;
      const text = await load(join(plans, file));
      agenda.plans.push({ path: `Knowledge/Plans/${file}`, title: title(file), updated: /^updated:\s*(\S+)/m.exec(text)?.[1] ?? "", status: planStatus(text) });
    }
    return agenda;
  }

  /**
   * Notes that hold every word of the query, best first: in the name, then a heading, then the text. Polish letters
   * match their plain forms. Without a query, the ones changed last. A question that no note holds word for word
   * gets the notes whose one section is closest to it (see `#closest`), shown from that section. With `meaning`,
   * the local model's vectors join that ranking (see `#asked`); without it no model is called.
   * shortcut: the whole text of every note is kept in memory (25 MB today); move to an FTS5 table past ~200 MB.
   */
  async search(query: string, vault?: string, limit = maxResults, meaning = false): Promise<NoteRef[]> {
    if (vault !== undefined && !(await this.vaults()).includes(vault)) return [];
    await this.#refresh();
    const words = fold(query).split(/\s+/).filter(Boolean);
    const scored: { path: string; vault: string; score: number; at: number; from?: number }[] = [];
    for (const [path, note] of this.#index) {
      if (vault !== undefined && note.vault !== vault) continue;
      let score = 0;
      for (const word of words) {
        const found = note.name.includes(word) ? 100 : note.headings.includes(word) ? 10 : note.folded.includes(word) ? 1 : 0;
        if (found === 0) { score = -1; break; }
        score += found;
      }
      if (score < 0) continue;
      scored.push({ path, vault: note.vault, score, at: note.mtime });
    }
    if (scored.length === 0 && words.length > 0) scored.push(...(meaning ? await this.#asked(query, vault) : this.#closest(query, vault)));
    // The words around the match are read only for what is shown.
    return Promise.all(scored.sort((a, b) => b.score - a.score || b.at - a.at).slice(0, limit).map(async ({ path, vault, from }) => {
      const text = words.length > 0 ? await load(path).catch(() => "") : "";
      const hit = text === "" ? -1 : from ?? fold(text).indexOf(words[0]!);
      const snippet = hit >= 0 ? plain(text.slice(from ?? Math.max(0, hit - 50), hit + (from === undefined ? 90 : 140))).replace(/\s+/g, " ").trim().replace(/^#{1,6} /, "") : "";
      return { path: relative(this.#vaults, path), title: title(path), vault, snippet };
    }));
  }

  /** The best section of each of the notes closest to a question, whole: what an answer is written from. */
  async passages(question: string, vault?: string, limit = 8): Promise<Passage[]> {
    if (vault !== undefined && !(await this.vaults()).includes(vault)) return [];
    await this.#refresh();
    const best = (await this.#asked(question, vault)).sort((a, b) => b.score - a.score || b.at - a.at).slice(0, limit);
    return (await Promise.all(best.map(async ({ path, vault, from }) => {
      const end = this.#index.get(path)?.sections.find((start) => start > from);
      const text = (await load(path).catch(() => "")).slice(from, end).trim().slice(0, maxPassage);
      return { path: relative(this.#vaults, path), title: title(path), vault, text };
    }))).filter((passage) => passage.text !== "");
  }

  /** How far the index for search by meaning is. Calls no model. */
  async meaning(): Promise<MeaningStatus> {
    await this.#refresh();
    return this.#vectors?.status(this.#index) ?? { indexed: 0, total: this.#index.size, state: "off" };
  }

  /**
   * The ranking by words and the ranking by meaning as one: a note high on either list ends high (reciprocal rank
   * fusion, k = 60). Measured on 30 questions: the right note in the first five for 25, against 18 by words alone,
   * counted inside the vaults the questions are about; among all 3543 notes of every vault, for 19 against 16.
   */
  async #asked(question: string, vault?: string): Promise<{ path: string; vault: string; score: number; at: number; from: number }[]> {
    const worded = this.#closest(question, vault).sort((a, b) => b.score - a.score || b.at - a.at);
    const meant = (await this.#vectors?.closest(question, this.#index, vault)) ?? [];
    if (meant.length === 0) return worded;
    const fused = new Map<string, { path: string; vault: string; score: number; at: number; from: number }>();
    for (const list of [worded, meant]) for (const [place, hit] of list.entries()) {
      const note = this.#index.get(hit.path)!, seen = fused.get(hit.path);
      // Shown from the section that holds the words, when there is one.
      fused.set(hit.path, { path: hit.path, vault: note.vault, at: note.mtime, from: seen?.from ?? hit.from, score: (seen?.score ?? 0) + 1 / (61 + place) });
    }
    return [...fused.values()];
  }

  /**
   * Notes by their best section, for a question asked in a sentence: any of its words counts, a rare one more than a
   * common one, a short section more than a long one (BM25). Measured on 30 questions to the owner's notes:
   * every word required finds the note for none of them; this puts it in the first five for 16 of them among all
   * 3500 notes (18 among the 180 of the vaults the questions are about). It does not know synonyms.
   */
  #closest(question: string, vault?: string): { path: string; vault: string; score: number; at: number; from: number }[] {
    const terms = termsOf(question);
    const parts: { path: string; vault: string; at: number; from: number; size: number; counts: number[] }[] = [];
    let all = 0, chars = 0;
    for (const [path, note] of this.#index) {
      if (vault !== undefined && note.vault !== vault) continue;
      all += note.sections.length;
      chars += note.folded.length - note.sections[0]!;
      const inName = terms.map((term) => startsOf(note.name, term).length);
      const named = inName.some(Boolean); // a word of the name counts in every section of the note
      const found = new Map<number, number[]>(); // section → how often each term
      // Most notes hold few of the words: their stems are looked up first, so the whole text is read only where a word is.
      const stems = (note.stems ??= ` ${[...new Set((note.folded.match(/[a-z0-9]+/g) ?? []).map((word) => word.slice(0, 6)))].join(" ")} `);
      for (const [t, term] of terms.entries()) {
        if (!stems.includes(` ${term} `)) continue;
        let section = 0;
        for (const at of startsOf(note.folded, term)) {
          if (at < note.sections[0]!) continue; // frontmatter
          while (section + 1 < note.sections.length && note.sections[section + 1]! <= at) section++;
          let counts = found.get(section);
          if (!counts) found.set(section, (counts = [...inName]));
          counts[t]!++;
        }
      }
      if (named) for (const i of note.sections.keys()) if (!found.has(i)) found.set(i, [...inName]);
      for (const [i, counts] of found) {
        const from = note.sections[i]!;
        parts.push({ path, vault: note.vault, at: note.mtime, from, size: (note.sections[i + 1] ?? note.folded.length) - from, counts });
      }
    }
    const mean = chars / all || 1;
    const rarity = terms.map((_, t) => {
      const holding = parts.filter((part) => part.counts[t]! > 0).length;
      return Math.log(1 + (all - holding + 0.5) / (holding + 0.5));
    });
    const best = new Map<string, { path: string; vault: string; score: number; at: number; from: number }>();
    for (const { counts, size, ...part } of parts) {
      const score = counts.reduce((sum, count, t) => sum + (rarity[t]! * count * 2.2) / (count + 1.2 * (0.25 + (0.75 * size) / mean)), 0);
      if (score > (best.get(part.path)?.score ?? 0)) best.set(part.path, { ...part, score });
    }
    return [...best.values()];
  }

  /** Reads what changed since the last look, at most once in a few seconds so typing stays fast. */
  async #refresh(): Promise<void> {
    if (Date.now() - this.#seenAt < rescanMs) return;
    const files = await this.#files(this.#vaults);
    const present = new Set(files);
    for (const path of this.#index.keys()) if (!present.has(path)) this.#index.delete(path);
    await Promise.all(files.map(async (path) => {
      // Task folders of Learn hold what must not show up before it is solved.
      if (path.includes(`${sep}Learning${sep}Algorithms-JS${sep}Tasks${sep}`)) return;
      const info = await stat(path).catch(() => null);
      if (!info || info.size > 1_000_000) return void this.#index.delete(path);
      if (this.#index.get(path)?.mtime === info.mtimeMs) return;
      const text = await load(path);
      const folded = fold(text);
      const top = frontmatter.exec(text)?.[0].length ?? 0;
      const headings = [...folded.matchAll(/^#{1,6} /gm)].map((match) => match.index).filter((at) => at > top);
      this.#index.set(path, { mtime: info.mtimeMs, folded, name: fold(title(path)), headings: fold((text.match(/^#{1,6} .*$/gm) ?? []).join("\n")), vault: relative(this.#vaults, path).split(sep)[0]!, sections: [top, ...headings] });
    }));
    this.#seenAt = Date.now();
  }

  /** The address that opens a note in Obsidian. */
  link(path: string): string {
    this.#existing(path);
    const [vault, ...rest] = path.split("/");
    return `obsidian://open?vault=${encodeURIComponent(vault!)}&file=${encodeURIComponent(rest.join("/").replace(/\.md$/, ""))}`;
  }

  async vaults(): Promise<string[]> {
    return (await entries(this.#vaults)).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort((a, b) => a.localeCompare(b, "pl"));
  }

  async raw(path: string): Promise<NoteFile> {
    const text = await load(this.#existing(path));
    return { path, text, hash: hashOf(text) };
  }

  // The writes first await a read with a deadline. Once macOS has allowed it, the check and the write stay
  // synchronous, so two saves cannot slip in between each other.
  async save(path: string, text: string, hash: string | null): Promise<NoteFile> {
    let target: string;
    if (hash === null) {
      target = await this.#fresh(path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text, { flag: "wx" });
    } else {
      target = this.#existing(path);
      await load(target);
      this.#unchanged(target, hash);
      const temporary = `${target}.${process.pid}.tmp`;
      writeFileSync(temporary, text, { flag: "wx", mode: statSync(target).mode });
      renameSync(temporary, target); // a crash leaves the old note or the new one, never half of one
    }
    return { path, text, hash: hashOf(text) };
  }

  async delete(path: string, hash: string): Promise<void> {
    const target = this.#existing(path);
    await load(target);
    this.#unchanged(target, hash);
    const root = realpathSync(this.#vaults);
    const [vault, ...rest] = relative(root, target).split(sep);
    let destination = join(root, vault!, ".trash", ...rest);
    if (existsSync(destination)) destination = destination.replace(/\.md$/, ` ${Date.now()}.md`);
    mkdirSync(dirname(destination), { recursive: true });
    renameSync(target, destination);
  }

  /** Changes one task line and nothing else; refused when the line is no longer what the owner saw. */
  async updateTask(path: string, line: number, before: string, change: { done?: boolean | undefined; text?: string | undefined }): Promise<void> {
    const { text, hash } = await this.raw(path);
    const lines = text.split("\n");
    const ending = lines[line]?.endsWith("\r") ? "\r" : "";
    const found = /^(\s*- \[)([ xX])(\]\s+)(.*)$/.exec(before);
    if (!found || lines[line] !== before + ending) throw new AppError("CONFLICT", "The task changed in the meantime; it has been read again");
    const [, open, mark, gap, body] = found;
    lines[line] = `${open}${change.done === undefined ? mark : change.done ? "x" : " "}${gap}${change.text ?? body}${ending}`;
    await this.save(path, lines.join("\n"), hash);
  }

  async addToInbox(text: string): Promise<void> {
    const item = `- [ ] ${text.replace(/[\r\n]+/g, " ")}`;
    if (!existsSync(join(this.#vaults, inboxPath))) return void (await this.save(inboxPath, `# Inbox\n\n## Do przejrzenia\n\n${item}\n`, null));
    const file = await this.raw(inboxPath);
    await this.save(inboxPath, `${file.text.replace(/\n*$/, "")}\n${item}\n`, file.hash);
  }

  async setStatus(path: string, status: PlanStatus): Promise<void> {
    const { text, hash } = await this.raw(path);
    await this.save(path, withStatus(text, status), hash);
  }

  #unchanged(target: string, hash: string): void {
    if (hashOf(readFileSync(target, "utf8")) !== hash) throw new AppError("CONFLICT", "The note changed on disk; open it again before saving");
  }

  /** A path for a note that does not exist yet: inside one of the vaults, no hidden or `..` parts. */
  async #fresh(path: string): Promise<string> {
    const parts = path.split("/");
    const [vault] = parts;
    if (parts.length < 2 || !path.endsWith(".md") || parts.some((p) => p.trim() === "" || p.startsWith(".")) || !(await this.vaults()).includes(vault!)) {
      throw new AppError("VALIDATION", "A new note needs a vault and a name ending in .md");
    }
    const root = realpathSync(this.#vaults);
    // The deepest folder that already exists must really be inside, so a link cannot lead the write outside.
    let folder = join(root, ...parts.slice(0, -1));
    while (!existsSync(folder)) folder = dirname(folder);
    if (!realpathSync(folder).startsWith(root + sep)) throw new AppError("NOT_FOUND", "No such folder", { path });
    const target = join(root, ...parts);
    if (existsSync(target)) throw new AppError("CONFLICT", "A note with this name already exists");
    return target;
  }

  /** Only Markdown inside the vaults folder; links that lead out of it and hidden folders are refused. */
  async read(path: string): Promise<Note> {
    const target = this.#existing(path);
    const text = plain(body(await load(target)));
    return { path, title: title(target), text: text.slice(0, maxNote), truncated: text.length > maxNote };
  }

  #existing(path: string): string {
    const root = realpathSync(this.#vaults);
    const target = existsSync(join(root, path)) ? realpathSync(join(root, path)) : null;
    if (!target || !target.startsWith(root + sep) || !target.endsWith(".md") || relative(root, target).split(sep).some((part) => part.startsWith("."))) {
      throw new AppError("NOT_FOUND", "No such note", { path });
    }
    if (statSync(target).size > 4_000_000) throw new AppError("VALIDATION", "The note is too large to show");
    return target;
  }

  async #files(folder: string): Promise<string[]> {
    const found: string[] = [];
    for (const entry of await entries(folder)) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) found.push(...(await this.#files(path)));
      else if (entry.isFile() && entry.name.endsWith(".md")) found.push(path);
    }
    return found;
  }
}
