import { locale, type MailFolder, type MailMessage, type MailPage, type MailSummary, type MailboxSettings, mailSecret, tr } from "@command-center/contracts";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { ApiError, call, clearSecret, storeSecret } from "./api.ts";
import { Icon } from "./Icons.tsx";
import { addressesOf, replyDraft } from "./mail-reply.ts";
import { mailOrder } from "./task-prompt.ts";
import { errorText, formatClock, formatSize, formatTime, refusedText } from "./texts.ts";
import { ConfirmButton, ErrorLine, IconButton } from "./ui.tsx";

const roleNames: Record<NonNullable<MailFolder["role"]>, string> = { inbox: tr("Odebrane", "Inbox"), drafts: tr("Robocze", "Drafts"), sent: tr("Wysłane", "Sent"), archive: tr("Archiwum", "Archive"), junk: tr("Spam", "Spam"), trash: tr("Kosz", "Trash") };
const folderName = (folder: MailFolder) => (folder.role ? roleNames[folder.role] : folder.name);
const listDate = (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? formatClock(at) : new Date(at).toLocaleDateString(locale(), { day: "numeric", month: "short" }));
const looksLikeAddress = (text: string) => /^[^\s@<>,;"]+@[^\s@<>,;"]+$/.test(text);

interface Draft { to: string; cc: string; subject: string; text: string; replyTo?: { folder: string; uid: number } }

/** One project's mailbox: read, answer, tidy. The letters are text from outside, shown as text and never run. */
export function Mail({ project, visible, onUnread, onDelegate, onPlan }: { project: string; visible: boolean; onUnread: (count: number | null) => void; onDelegate: (prompt: string) => void; onPlan: (title: string) => void }) {
  const [box, setBox] = useState<MailboxSettings | null | undefined>(undefined);
  /** The server refused the stored password, so the owner types it again. */
  const [locked, setLocked] = useState(false);
  const [folders, setFolders] = useState<MailFolder[] | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [page, setPage] = useState<MailPage | null>(null);
  const [message, setMessage] = useState<MailMessage | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const busy = pending > 0;

  const run = async (action: () => Promise<unknown>) => {
    setPending((n) => n + 1);
    setError(null);
    try {
      await action();
    } catch (e) {
      if (e instanceof ApiError && e.reason === "mail_auth") setLocked(true);
      setError(errorText(e));
    } finally {
      setPending((n) => n - 1);
    }
  };

  useEffect(() => void call("settings.get", {}).then((s) => setBox(s.mailboxes[project] ?? null), (e: unknown) => { setBox(null); setError(errorText(e)); }), [project]);
  useEffect(() => {
    if (!box || locked) return;
    void run(async () => setFolders(await call("mail.folders", { project })));
  }, [box, locked, tick]);
  useEffect(() => onUnread(folders?.find((f) => f.role === "inbox")?.unread ?? null), [folders]);

  const current = folders?.find((f) => f.path === folder) ?? folders?.find((f) => f.role === "inbox") ?? folders?.[0] ?? null;
  const path = current?.path;
  useEffect(() => {
    if (!visible || !path) return;
    let stale = false;
    setPage(null);
    setMessage(null);
    void run(async () => { const next = await call("mail.list", { project, folder: path }); if (!stale) setPage(next); });
    return () => void (stale = true);
  }, [visible, path, tick]);

  if (box === undefined) return null;
  if (!box || locked) {
    return (
      <div className="mail" hidden={!visible}>
        <Setup project={project} box={box} busy={busy} error={error} run={run} onConnected={(next) => { setLocked(false); setBox(next); }} />
      </div>
    );
  }

  const seen = (uid: number, value: boolean) => {
    setPage((p) => p && { ...p, messages: p.messages.map((m) => (m.uid === uid ? { ...m, seen: value } : m)) });
    setFolders((list) => list && list.map((f) => (f.path === path ? { ...f, unread: Math.max(0, f.unread + (value ? -1 : 1)) } : f)));
  };
  const open = (summary: MailSummary) => void run(async () => {
    setDraft(null);
    setMessage(await call("mail.read", { project, folder: path!, uid: summary.uid }));
    if (!summary.seen) seen(summary.uid, true);
  });
  const move = (uid: number, to: string) => void run(async () => {
    await call("mail.move", { project, folder: path!, uid, to });
    setMessage(null);
    setPage((p) => p && { ...p, messages: p.messages.filter((m) => m.uid !== uid) });
    setFolders(await call("mail.folders", { project }));
  });
  const older = () => void run(async () => {
    const next = await call("mail.list", { project, folder: path!, before: page!.messages.at(-1)!.uid });
    setPage((p) => p && { messages: [...p.messages, ...next.messages], more: next.more });
  });
  const send = (d: Draft) => void run(async () => {
    try {
      await call("mail.send", { project, draft: { to: addressesOf(d.to), cc: addressesOf(d.cc), subject: d.subject, text: d.text, ...(d.replyTo ? { replyTo: d.replyTo } : {}) } });
    } catch (e) {
      // The runtime may still be sending: a second click could send the letter twice.
      if (e instanceof ApiError && e.code === "TIMEOUT") return setError(tr("Nie wiem, czy wiadomość wyszła. Sprawdź folder Wysłane, zanim wyślesz ponownie.", "It is not certain that the message was sent. Check the Sent folder before you send it again."));
      throw e;
    }
    setDraft(null);
    setTick((n) => n + 1);
  });
  const outgoing = current?.role === "sent" || current?.role === "drafts";
  const trash = folders?.find((f) => f.role === "trash");
  const archive = folders?.find((f) => f.role === "archive");

  return (
    <div className="mail" hidden={!visible}>
      <div className="mail-bar">
        <div className="switch" role="radiogroup" aria-label={tr("Folder", "Folder")}>
          {folders?.map((f) => (
            <button key={f.path} type="button" role="radio" aria-checked={f.path === path} onClick={() => setFolder(f.path)}>
              {folderName(f)}{f.unread > 0 && <span className="chip" data-tone="local" aria-label={tr(`nieprzeczytane: ${f.unread}`, `unread: ${f.unread}`)}>{f.unread}</span>}
            </button>
          ))}
        </div>
        <div className="buttons">
          <small className="hint">{box.address}</small>
          <button type="button" className="primary" onClick={() => setDraft({ to: "", cc: "", subject: "", text: "" })}><Icon name="edit" />{tr("Nowa", "New")}</button>
          <IconButton icon="refresh" label={tr("Odśwież pocztę", "Refresh mail")} disabled={busy} onClick={() => setTick((n) => n + 1)} />
          <ConfirmButton icon="plugin" label={tr("Odłącz skrzynkę", "Disconnect mailbox")} confirm={tr("Odłączyć skrzynkę?", "Disconnect the mailbox?")} disabled={busy} onConfirm={() => void run(async () => {
            await call("mail.disconnect", { project });
            await clearSecret(mailSecret(box.address));
            setFolders(null); setPage(null); setMessage(null); setDraft(null); setBox(null);
          })} />
        </div>
      </div>
      <ErrorLine text={error} />
      <div className="mail-panes">
        <div>
          <ul className="mail-list" aria-label={tr("Wiadomości", "Messages")} aria-busy={busy}>
            {page?.messages.map((m) => (
              <li key={m.uid}>
                <button type="button" aria-current={message?.uid === m.uid} data-unread={m.seen ? undefined : ""} onClick={() => open(m)}>
                  <span className="dot" data-tone={m.seen ? undefined : "info"} role={m.seen ? undefined : "img"} aria-label={m.seen ? undefined : tr("nieprzeczytana", "unread")} />
                  <strong>{(outgoing ? m.to : m.from) || tr("(brak adresu)", "(no address)")}</strong>
                  <time>{m.date === null ? "" : listDate(m.date)}</time>
                  <span />
                  <span className="subject">{m.subject || tr("(bez tematu)", "(no subject)")}</span>
                  <span className="marks">{m.answered && <Icon name="reply" />}{m.attachments > 0 && <Icon name="file" />}</span>
                </button>
              </li>
            ))}
          </ul>
          {page === null && busy && <p className="hint">{tr("Czytam skrzynkę…", "Loading the mailbox…")}</p>}
          {page?.messages.length === 0 && <p className="hint">{tr("Ten folder jest pusty.", "This folder is empty.")}</p>}
          {page?.more && <button type="button" disabled={busy} onClick={older}>{tr("Starsze", "Older")}</button>}
        </div>
        {draft ? <Composer key={draft.replyTo?.uid ?? "new"} from={box.address} start={draft} busy={busy} onCancel={() => setDraft(null)} onSend={send} /> : message ? (
          <article className="mail-open">
            <header>
              <h2>{message.subject || tr("(bez tematu)", "(no subject)")}</h2>
              <p className="hint">
                {message.from}{message.replyTo !== message.from && ` <${message.replyTo}>`} → {message.recipients.join(", ")}
                {message.cc.length > 0 && ` · DW: ${message.cc.join(", ")}`}{message.date !== null && ` · ${formatTime(message.date)}`}
              </p>
              <div className="buttons">
                <button type="button" disabled={message.replyTo === ""} onClick={() => setDraft({ ...replyDraft(message, message.date === null ? "" : formatTime(message.date)), cc: "", replyTo: { folder: path!, uid: message.uid } })}><Icon name="reply" />{tr("Odpowiedz", "Reply")}</button>
                <button type="button" onClick={() => onDelegate(mailOrder(project, message, message.date === null ? "" : formatTime(message.date)))}><Icon name="claude" />{tr("Zleć Claude", "Hand to Claude")}</button>
                <IconButton icon="plan" label={tr("Zaplanuj", "Schedule")} onClick={() => onPlan((message.subject || message.from).slice(0, 200))} />
                {archive && archive.path !== path && <IconButton icon="archive" label={tr("Przenieś do archiwum", "Move to archive")} disabled={busy} onClick={() => move(message.uid, archive.path)} />}
                {trash && trash.path !== path && <IconButton icon="trash" label={tr("Przenieś do kosza", "Move to trash")} disabled={busy} onClick={() => move(message.uid, trash.path)} />}
                <IconButton icon="mail" label={tr("Oznacz jako nieprzeczytaną", "Mark as unread")} disabled={busy} onClick={() => void run(async () => {
                  await call("mail.flag", { project, folder: path!, uid: message.uid, seen: false });
                  seen(message.uid, false);
                  setMessage(null);
                })} />
                <select aria-label={tr("Przenieś do folderu", "Move to a folder")} value="" disabled={busy} onChange={(event) => event.target.value !== "" && move(message.uid, event.target.value)}>
                  <option value="">{tr("Przenieś do…", "Move to…")}</option>
                  {folders?.filter((f) => f.path !== path).map((f) => <option key={f.path} value={f.path}>{folderName(f)}</option>)}
                </select>
              </div>
            </header>
            {message.files.length > 0 && (
              <div className="mail-files">{message.files.map((f, index) => <Attachment key={`${path}/${message.uid}/${index}`} name={f.name} size={f.size} at={{ project, folder: path!, uid: message.uid, index }} />)}</div>
            )}
            <pre className="mail-text">{message.text || tr("(wiadomość bez tekstu)", "(message without text)")}</pre>
            {message.truncated && <p className="hint">{tr("To bardzo długa wiadomość, pokazuję jej początek.", "This is a very long message, only its beginning is shown.")}</p>}
          </article>
        ) : <p className="hint">{page && page.messages.length > 0 ? tr("Wybierz wiadomość z listy.", "Choose a message from the list.") : ""}</p>}
      </div>
    </div>
  );
}

/** Opened only on a click, and only after the runtime found it clean. */
function Attachment({ name, size, at }: { name: string; size: number; at: { project: string; folder: string; uid: number; index: number } }) {
  const [state, setState] = useState<{ tone?: "good" | "wait" | "bad"; text: string }>({ text: "" });
  const checking = state.tone === "wait";
  const open = async () => {
    setState({ tone: "wait", text: tr("Sprawdzam, czy plik jest bezpieczny… Za pierwszym razem pobieram bazę wirusów, to trwa dłużej.", "Checking that the file is safe… The first time, the virus database is downloaded, which takes longer.") });
    try {
      let outcome = await call("mail.openFile", at);
      while (outcome.state === "checking") outcome = await call("mail.openFile", at);
      if (outcome.state === "refused") return setState({ tone: "bad", text: refusedText(outcome.threat) });
      setState({ tone: "good", text: outcome.state === "opened" ? tr("Nie wykryto zagrożeń. Otwarty.", "No threats found. Opened.") : tr("Nie wykryto zagrożeń. Pokazany w Finderze, bo plików tego rodzaju nie otwieram sam.", "No threats found. Shown in Finder, because the app does not open files of this kind itself.") });
    } catch (e) {
      setState({ tone: "bad", text: errorText(e) });
    }
  };
  return (
    <div>
      <button type="button" disabled={checking} title={tr("Sprawdź i otwórz", "Check and open")} onClick={() => void open()}><Icon name={state.tone === "good" ? "check" : state.tone === "bad" ? "alert" : "file"} />{name} · {formatSize(size)}</button>
      <span className="status" role="status" data-tone={state.tone}>{state.text}</span>
    </div>
  );
}

function Composer({ from, start, busy, onCancel, onSend }: { from: string; start: Draft; busy: boolean; onCancel: () => void; onSend: (draft: Draft) => void }) {
  const [draft, setDraft] = useState(start);
  const body = useRef<HTMLTextAreaElement>(null);
  // A reply is written above the quoted letter, wherever the browser would put the cursor.
  useEffect(() => {
    if (start.to === "") return;
    body.current?.focus();
    body.current?.setSelectionRange(0, 0);
  }, []);
  const set = (change: Partial<Draft>) => setDraft({ ...draft, ...change });
  const to = addressesOf(draft.to);
  const all = [...to, ...addressesOf(draft.cc)];
  const ready = to.length > 0 && all.length <= 20 && all.every(looksLikeAddress) && draft.text.trim() !== "";
  return (
    <form className="stack mail-open" onSubmit={(event) => event.preventDefault()}>
      <p className="hint">{tr("Od: ", "From: ")}{from}</p>
      <label>{tr("Do", "To")}<input autoFocus={start.to === ""} value={draft.to} placeholder={tr("adres, kolejne po przecinku", "address, separate several with commas")} onChange={(event) => set({ to: event.target.value })} /></label>
      <label>{tr("DW", "Cc")}<input value={draft.cc} onChange={(event) => set({ cc: event.target.value })} /></label>
      <label>{tr("Temat", "Subject")}<input value={draft.subject} maxLength={500} onChange={(event) => set({ subject: event.target.value })} /></label>
      <textarea ref={body} aria-label={tr("Treść wiadomości", "Message text")} value={draft.text} maxLength={200_000} onChange={(event) => set({ text: event.target.value })} />
      <div className="buttons">
        <button type="button" disabled={busy} onClick={onCancel}>{tr("Anuluj", "Cancel")}</button>
        <ConfirmButton label={busy ? tr("Wysyłam…", "Sending…") : tr("Wyślij", "Send")} confirm={tr(`Wysłać do: ${all.join(", ")}?`, `Send to: ${all.join(", ")}?`)} disabled={busy || !ready} onConfirm={() => onSend(draft)} />
      </div>
    </form>
  );
}

function Setup({ project, box, busy, error, run, onConnected }: { project: string; box: MailboxSettings | null; busy: boolean; error: string | null; run: (action: () => Promise<unknown>) => Promise<void>; onConnected: (box: MailboxSettings) => void }) {
  const [address, setAddress] = useState(box?.address ?? "");
  const [imapHost, setImapHost] = useState(box?.imapHost ?? "");
  const [smtpHost, setSmtpHost] = useState(box?.smtpHost ?? "");
  const [password, setPassword] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const next = { address: address.trim(), imapHost: imapHost.trim(), smtpHost: smtpHost.trim() };
      await storeSecret(mailSecret(next.address), password);
      try {
        await call("mail.connect", { project, mailbox: next });
      } catch (e) {
        if (!box) await clearSecret(mailSecret(next.address)); // nothing was connected, so nothing stays behind
        throw e;
      }
      if (box && box.address !== next.address) await clearSecret(mailSecret(box.address));
      setPassword("");
      onConnected(next);
    });
  };
  return (
    <form className="stack mail-setup" onSubmit={submit}>
      <h2><Icon name="mail" /> {box ? tr("Hasło do skrzynki", "Mailbox password") : tr("Podłącz skrzynkę projektu", "Connect the project's mailbox")}</h2>
      <label>{tr("Adres e-mail", "Email address")}<input autoFocus={!box} value={address} placeholder={tr("kontakt@example.com", "contact@example.com")} autoComplete="off" spellCheck={false} onChange={(event) => setAddress(event.target.value)} /></label>
      <label>{tr("Serwer poczty przychodzącej (IMAP)", "Incoming mail server (IMAP)")}<input value={imapHost} placeholder="imap.example.com" autoComplete="off" spellCheck={false} onChange={(event) => setImapHost(event.target.value)} /></label>
      <label>{tr("Serwer poczty wychodzącej (SMTP)", "Outgoing mail server (SMTP)")}<input value={smtpHost} placeholder="smtp.example.com" autoComplete="off" spellCheck={false} onChange={(event) => setSmtpHost(event.target.value)} /></label>
      <label>{tr("Hasło", "Password")}<input type="password" autoFocus={box !== null} value={password} maxLength={1000} autoComplete="off" onChange={(event) => setPassword(event.target.value)} /></label>
      <p className="hint">{tr("Hasło trafia tylko do Pęku kluczy macOS. Aplikacja nie zapisuje go w bazie, kopiach ani dzienniku.", "The password goes only to the macOS Keychain. The app does not save it in the database, backups or the log.")}</p>
      <ErrorLine text={error} />
      <div className="buttons">
        <button type="submit" className="primary" disabled={busy || !looksLikeAddress(address.trim()) || imapHost.trim() === "" || smtpHost.trim() === "" || password === ""}>{busy ? tr("Łączę…", "Connecting…") : tr("Połącz", "Connect")}</button>
      </div>
    </form>
  );
}
