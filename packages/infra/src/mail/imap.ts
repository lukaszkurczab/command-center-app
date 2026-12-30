import { buffer } from "node:stream/consumers";
import { type FetchMessageObject, ImapFlow, type MessageAddressObject, type MessageStructureObject } from "imapflow";
import { createTransport } from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import type { MailDraft, MailFolder, MailMessage, MailPage, MailSummary } from "@command-center/contracts";
import { AppError, htmlToText, type MailAccount, type Mailbox } from "@command-center/core";

const pageSize = 50;
const maxBodyBytes = 1_000_000;
const maxFileBytes = 50_000_000;
/** A connection nobody used for this long is closed by its own timeout; the next call opens a new one. */
const idleMs = 5 * 60_000;
const connectMs = 15_000;
const roles: Record<string, MailFolder["role"]> = { "\\Inbox": "inbox", "\\Drafts": "drafts", "\\Sent": "sent", "\\Archive": "archive", "\\Junk": "junk", "\\Trash": "trash" };
const order = (folder: MailFolder) => (folder.role ? Object.values(roles).indexOf(folder.role) : Object.keys(roles).length);
const wanted = { uid: true, envelope: true, flags: true, bodyStructure: true, internalDate: true } as const;

/** What went wrong, as one of three reasons. The library's own error can quote the server or an address, so it goes no further. */
function failure(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const { authenticationFailed, code, responseCode } = error as { authenticationFailed?: boolean; code?: unknown; responseCode?: number };
  if (authenticationFailed || code === "EAUTH" || responseCode === 535) return new AppError("VALIDATION", "The mail server refused the login", { reason: "mail_auth" });
  const unreachable = typeof code === "string" && /^(ENOTFOUND|EAI_|ECONN|ETIMEDOUT|ETIMEOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|ESOCKET|EDNS|ETLS|NoConnection|EConnectionClosed|CONNECT_TIMEOUT|GREETING_TIMEOUT|ClosedAfterConnect|CERT_|ERR_TLS|DEPTH_ZERO|UNABLE_TO_VERIFY)/.test(code);
  return new AppError("VALIDATION", unreachable ? "The mail server cannot be reached" : "The mail server refused the request", { reason: unreachable ? "mail_unreachable" : "mail_failed" });
}

const person = (a: MessageAddressObject | undefined): string => a?.name || a?.address || "";
const addresses = (list: MessageAddressObject[] | undefined): string[] => (list ?? []).flatMap((a) => (a.address ? [a.address] : []));

function leaves(node: MessageStructureObject | undefined): MessageStructureObject[] {
  if (!node) return [];
  return node.childNodes ? node.childNodes.flatMap(leaves) : [node];
}
const fileName = (part: MessageStructureObject): string | undefined => part.dispositionParameters?.["filename"] ?? part.parameters?.["name"];
const isFile = (part: MessageStructureObject): boolean => part.disposition === "attachment" || (!part.type.startsWith("text/") && fileName(part) !== undefined);
const fileParts = (message: FetchMessageObject) => leaves(message.bodyStructure).filter(isFile);
const filesOf = (message: FetchMessageObject) => fileParts(message).map((p) => ({ name: fileName(p) ?? "(bez nazwy)", size: p.size ?? 0 }));

function summary(message: FetchMessageObject): MailSummary {
  const { envelope, flags } = message;
  const at = new Date(envelope?.date ?? message.internalDate ?? NaN).getTime();
  return {
    uid: message.uid, from: person(envelope?.from?.[0]), to: person(envelope?.to?.[0]), subject: envelope?.subject ?? "", date: Number.isNaN(at) ? null : at,
    seen: flags?.has("\\Seen") ?? false, answered: flags?.has("\\Answered") ?? false, attachments: filesOf(message).length,
  };
}

/** A mailbox over IMAP for reading and SMTP for sending, both on their TLS-only ports. */
export class ImapMailbox implements Mailbox {
  readonly #clients = new Map<string, Promise<ImapFlow>>();

  async verify(account: MailAccount): Promise<void> {
    this.close(account.address);
    await this.#client(account).catch((error: unknown) => { throw failure(error); });
  }

  close(address: string): void {
    const open = this.#clients.get(address);
    this.#clients.delete(address);
    void open?.then((client) => client.close(), () => {});
  }

  async folders(account: MailAccount): Promise<MailFolder[]> {
    try {
      const list = await (await this.#client(account)).list({ statusQuery: { messages: true, unseen: true } });
      return list
        .filter((f) => !f.flags.has("\\Noselect"))
        .map((f) => ({ path: f.path, name: f.name, role: roles[f.specialUse ?? ""] ?? null, unread: f.status?.unseen ?? 0, total: f.status?.messages ?? 0 }))
        .sort((a, b) => order(a) - order(b) || a.path.localeCompare(b.path));
    } catch (error) {
      throw failure(error);
    }
  }

  list(account: MailAccount, folder: string, before?: number): Promise<MailPage> {
    return this.#in(account, folder, async (client) => {
      // shortcut: asks for every message number of the folder to cut the newest page, fine up to tens of thousands; page on the server (ESEARCH PARTIAL) when a folder outgrows that
      const all = ((await client.search({ all: true }, { uid: true })) || []).filter((uid) => before === undefined || uid < before).sort((a, b) => a - b);
      const uids = all.slice(-pageSize);
      const found = uids.length > 0 ? await client.fetchAll(uids, wanted, { uid: true }) : [];
      return { messages: found.map(summary).sort((a, b) => b.uid - a.uid), more: all.length > uids.length };
    });
  }

  read(account: MailAccount, folder: string, uid: number): Promise<MailMessage> {
    return this.#in(account, folder, async (client) => {
      const message = await client.fetchOne(String(uid), wanted, { uid: true });
      if (!message) throw new AppError("NOT_FOUND", "No such message");
      const texts = leaves(message.bodyStructure).filter((p) => !isFile(p));
      const body = texts.find((p) => p.type === "text/plain") ?? texts.find((p) => p.type === "text/html");
      // Only the text part is fetched: attachments and pictures stay on the server.
      const { content } = body ? await client.download(String(uid), body.part ?? "1", { uid: true, maxBytes: maxBodyBytes }) : {};
      const raw = content ? (await buffer(content)).toString("utf8") : "";
      if (!message.flags?.has("\\Seen")) await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
      const { envelope } = message;
      return {
        ...summary(message), seen: true, replyTo: (envelope?.replyTo?.[0] ?? envelope?.from?.[0])?.address ?? "",
        recipients: addresses(envelope?.to), cc: addresses(envelope?.cc),
        text: body?.type === "text/html" ? htmlToText(raw) : raw, truncated: (body?.size ?? 0) > maxBodyBytes, files: filesOf(message),
      };
    });
  }

  file(account: MailAccount, folder: string, uid: number, index: number): Promise<{ name: string; data: Buffer }> {
    return this.#in(account, folder, async (client) => {
      const message = await client.fetchOne(String(uid), { uid: true, bodyStructure: true }, { uid: true });
      const part = message ? fileParts(message)[index] : undefined;
      if (!part) throw new AppError("NOT_FOUND", "No such attachment");
      if ((part.size ?? 0) > maxFileBytes) throw new AppError("VALIDATION", "The attachment is too large", { reason: "mail_file_too_large" });
      const { content } = await client.download(String(uid), part.part ?? "1", { uid: true });
      if (!content) throw new AppError("NOT_FOUND", "No such attachment");
      return { name: fileName(part) ?? "", data: await buffer(content) };
    });
  }

  flag(account: MailAccount, folder: string, uid: number, seen: boolean): Promise<void> {
    return this.#in(account, folder, async (client) => {
      await (seen ? client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true }) : client.messageFlagsRemove(String(uid), ["\\Seen"], { uid: true }));
    });
  }

  move(account: MailAccount, folder: string, uid: number, to: string): Promise<void> {
    return this.#in(account, folder, async (client) => {
      // The server refuses a folder it does not have, so the window cannot make one up.
      if (!(await client.messageMove(String(uid), to, { uid: true }))) throw new AppError("VALIDATION", "The message was not moved", { reason: "mail_failed" });
    });
  }

  async send(account: MailAccount, draft: MailDraft): Promise<void> {
    try {
      const client = await this.#client(account);
      const answered = draft.replyTo ? await this.#in(account, draft.replyTo.folder, (c) => c.fetchOne(String(draft.replyTo!.uid), { uid: true, envelope: true }, { uid: true })) : false;
      const thread = answered && answered.envelope?.messageId ? { inReplyTo: answered.envelope.messageId, references: answered.envelope.messageId } : {};
      // Built once, so that the copy in the sent folder is the letter that went out, byte for byte.
      const raw = await new MailComposer({ from: account.address, to: draft.to, cc: draft.cc, subject: draft.subject, text: draft.text, ...thread }).compile().build();
      const smtp = createTransport({
        host: account.smtpHost, port: 465, secure: true, auth: { user: account.address, pass: account.password },
        connectionTimeout: connectMs, greetingTimeout: connectMs, socketTimeout: connectMs,
      });
      await smtp.sendMail({ envelope: { from: account.address, to: [...draft.to, ...draft.cc] }, raw });
      // The letter is out. What follows only keeps the mailbox tidy, and its failure must not make the owner send the letter again.
      await this.#file(client, account, raw, draft.replyTo).catch(() => {});
    } catch (error) {
      throw failure(error);
    }
  }

  async #file(client: ImapFlow, account: MailAccount, raw: Buffer, replyTo: MailDraft["replyTo"]): Promise<void> {
    const sent = (await client.list()).find((f) => f.specialUse === "\\Sent");
    if (sent) await client.append(sent.path, raw, ["\\Seen"]);
    if (replyTo) await this.#in(account, replyTo.folder, (c) => c.messageFlagsAdd(String(replyTo.uid), ["\\Answered"], { uid: true }));
  }

  /** One connection per mailbox, reused while it lives; callers that arrive together wait for the same one. */
  #client(account: MailAccount): Promise<ImapFlow> {
    const known = this.#clients.get(account.address);
    const client = (async () => {
      const open = await known?.catch(() => undefined);
      return open?.usable ? open : this.#connect(account);
    })();
    this.#clients.set(account.address, client);
    return client;
  }

  async #connect(account: MailAccount): Promise<ImapFlow> {
    const client = new ImapFlow({
      // shortcut: the TLS-only ports 993 and 465 are fixed, as at most providers; make them a setting when a mailbox needs another
      host: account.imapHost, port: 993, secure: true, auth: { user: account.address, pass: account.password },
      logger: false, // its lines quote the server, so also subjects and addresses
      disableAutoIdle: true, connectionTimeout: connectMs, greetingTimeout: connectMs, socketTimeout: idleMs,
    });
    client.on("error", () => {}); // a connection that dropped is found unusable by the next call, which opens another
    await client.connect();
    return client;
  }

  async #in<T>(account: MailAccount, folder: string, work: (client: ImapFlow) => Promise<T>): Promise<T> {
    try {
      const client = await this.#client(account);
      const lock = await client.getMailboxLock(folder);
      try {
        return await work(client);
      } finally {
        lock.release();
      }
    } catch (error) {
      throw failure(error);
    }
  }
}
