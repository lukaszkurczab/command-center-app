import { type MailDraft, type MailFolder, type MailMessage, type MailPage, type MailboxSettings, mailSecret } from "@command-center/contracts";
import { AppError } from "./errors.ts";
import type { SettingsService } from "./settings.ts";

export interface MailAccount extends MailboxSettings {
  password: string;
}

/**
 * A mailbox on a mail server. A failure is an AppError whose reason is `mail_auth`, `mail_unreachable` or `mail_failed`
 * and which quotes neither the server nor any message.
 */
export interface Mailbox {
  /** Logs in anew and throws when the server refuses. */
  verify(account: MailAccount): Promise<void>;
  folders(account: MailAccount): Promise<MailFolder[]>;
  list(account: MailAccount, folder: string, before?: number): Promise<MailPage>;
  read(account: MailAccount, folder: string, uid: number): Promise<MailMessage>;
  /** One attachment, by its place in the message's `files`. */
  file(account: MailAccount, folder: string, uid: number, index: number): Promise<{ name: string; data: Buffer }>;
  flag(account: MailAccount, folder: string, uid: number, seen: boolean): Promise<void>;
  move(account: MailAccount, folder: string, uid: number, to: string): Promise<void>;
  send(account: MailAccount, draft: MailDraft): Promise<void>;
  /** Drops the open connection, if any. */
  close(address: string): void;
}

/** The name under which the host keeps a mailbox's password in the Keychain. */

/** Projects' mailboxes: which one, with which password, and a note in the audit when a letter goes out. */
export class MailService {
  readonly #settings: Pick<SettingsService, "get" | "update">;
  readonly #mailbox: Mailbox;
  readonly #secret: (name: string) => Promise<string | null>;
  readonly #audit: (action: string, details: Record<string, unknown>) => void;
  /** In memory only, so that the Keychain is asked once and not for every click. */
  readonly #passwords = new Map<string, string>();

  constructor(settings: Pick<SettingsService, "get" | "update">, mailbox: Mailbox, secret: (name: string) => Promise<string | null>, audit: (action: string, details: Record<string, unknown>) => void) {
    this.#settings = settings;
    this.#mailbox = mailbox;
    this.#secret = secret;
    this.#audit = audit;
  }

  async connect(project: string, box: MailboxSettings): Promise<void> {
    this.#forget(box.address);
    await this.#mailbox.verify(await this.#account(box));
    this.#settings.update({ mailboxes: { ...this.#settings.get().mailboxes, [project]: box } });
  }

  disconnect(project: string): void {
    const { [project]: box, ...rest } = this.#settings.get().mailboxes;
    if (!box) return;
    this.#forget(box.address);
    this.#settings.update({ mailboxes: rest });
  }

  folders = (project: string) => this.#with(project, (a) => this.#mailbox.folders(a));
  list = (project: string, folder: string, before?: number) => this.#with(project, (a) => this.#mailbox.list(a, folder, before));
  read = (project: string, folder: string, uid: number) => this.#with(project, (a) => this.#mailbox.read(a, folder, uid));
  file = (project: string, folder: string, uid: number, index: number) => this.#with(project, (a) => this.#mailbox.file(a, folder, uid, index));
  flag = (project: string, folder: string, uid: number, seen: boolean) => this.#with(project, (a) => this.#mailbox.flag(a, folder, uid, seen));
  move = (project: string, folder: string, uid: number, to: string) => this.#with(project, (a) => this.#mailbox.move(a, folder, uid, to));

  async send(project: string, draft: MailDraft): Promise<void> {
    await this.#with(project, (a) => this.#mailbox.send(a, draft));
    // Who was written to and what was said stays out of the audit: it is the owner's correspondence.
    this.#audit("mail.sent", { project, recipients: draft.to.length + draft.cc.length, reply: draft.replyTo !== undefined });
  }

  async #with<T>(project: string, work: (account: MailAccount) => Promise<T>): Promise<T> {
    const box = this.#settings.get().mailboxes[project];
    if (!box) throw new AppError("NOT_FOUND", "This project has no mailbox");
    try {
      return await work(await this.#account(box));
    } catch (error) {
      // A password the server no longer takes must be read from the Keychain again, where the owner may have put a new one.
      if (error instanceof AppError && error.details?.["reason"] === "mail_auth") this.#forget(box.address);
      throw error;
    }
  }

  async #account(box: MailboxSettings): Promise<MailAccount> {
    const name = mailSecret(box.address);
    const password = this.#passwords.get(name) ?? (await this.#secret(name));
    if (password === null) throw new AppError("VALIDATION", "The Keychain has no password for this mailbox", { reason: "mail_auth" });
    this.#passwords.set(name, password);
    return { ...box, password };
  }

  #forget(address: string): void {
    this.#passwords.delete(mailSecret(address));
    this.#mailbox.close(address);
  }
}

const entities: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/**
 * The words of a message written as a web page. Nothing of the page is kept: no pictures (they tell the sender the letter was opened),
 * no scripts, and a link is shown with its real address beside the text it hides behind.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<(head|style|script|title)\b[^]*?<\/\1\s*>/gi, "")
    .replace(/<!--[^]*?-->/g, "")
    .replace(/\s+/g, " ")
    .replace(/<a\b[^>]*?href\s*=\s*["']?(https?:[^"'\s>]+)[^>]*>([^]*?)<\/a\s*>/gi, (_, url: string, text: string) => {
      const shown = text.replace(/<[^>]*>/g, "").trim();
      return shown === "" || shown === url ? url : `${shown} (${url})`;
    })
    .replace(/<br\b[^>]*>/gi, "\n")
    .replace(/<\/p\s*>/gi, "\n\n")
    .replace(/<\/(div|tr|li|h[1-6]|table|blockquote)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (whole, dec?: string, hex?: string, name?: string) => {
      if (name) return entities[name.toLowerCase()] ?? whole;
      const point = dec ? Number(dec) : parseInt(hex!, 16);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
    })
    .split("\n").map((line) => line.trim()).join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
