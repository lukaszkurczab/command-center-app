import { closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ClaudeSessionDetail, ClaudeSessionRef } from "@command-center/contracts";
import { AppError } from "@command-center/core";

const recentMs = 14 * 86_400_000;
const maxSessions = 100;
const edgeBytes = 64 * 1024;
/** Enough for the last exchanges; a transcript grows to hundreds of megabytes. */
const tailBytes = 4 * 1024 * 1024;
const maxMessages = 40;
const maxChars = 8_000;
const sessionId = /^[A-Za-z0-9-]+\/[A-Za-z0-9-]+$/;

interface Line {
  type?: string; cwd?: string; customTitle?: string; aiTitle?: string;
  isMeta?: boolean; isSidechain?: boolean; isCompactSummary?: boolean;
  message?: { content?: string | { type: string; text?: string }[] };
}

function read(path: string, from: "start" | "end", bytes: number): { lines: Line[]; whole: boolean } {
  const file = openSync(path, "r");
  try {
    const { size } = fstatSync(file);
    const buffer = Buffer.alloc(Math.min(size, bytes));
    const length = readSync(file, buffer, 0, buffer.length, from === "start" ? 0 : size - buffer.length);
    const lines = buffer.toString("utf8", 0, length).split("\n").flatMap((line) => {
      try { return [JSON.parse(line) as Line]; } catch { return []; } // cut by the edge, or still being written
    });
    return { lines, whole: size <= bytes };
  } finally { closeSync(file); }
}

/** Claude's own title for the session, or the one the owner gave it, which wins. */
const titleOf = (lines: Line[]) => lines.findLast((l) => l.customTitle)?.customTitle ?? lines.findLast((l) => l.aiTitle)?.aiTitle ?? null;

/** Wrapped by Claude Code or its desktop app around text that nobody typed in the talk. */
const programText = /<(system-reminder|task-notification|side-sessions-event|ci-monitor-event|scheduled-task|wake|relay|local-command-caveat|local-command-stdout|command-name|command-message|command-args|bash-input|bash-stdout|bash-stderr)\b[^>]*>[\s\S]*?<\/\1>/g;

/** What a person would read: words of the owner and of Claude, without tools, thinking and what the program added. */
function textOf({ type, message, isMeta, isSidechain, isCompactSummary }: Line): string {
  if ((type !== "user" && type !== "assistant") || isMeta || isSidechain || isCompactSummary) return "";
  const content = message?.content ?? "";
  const text = typeof content === "string" ? content : content.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("\n\n");
  return text.replace(programText, "").trim();
}

/** Claude Code names the folder of a session after its directory, with every other character as a dash. */
const folderName = (path: string) => path.replace(/[^A-Za-z0-9]/g, "-");

/** The owner's Claude sessions of the last two weeks, the newest first, without the runs this app keeps under `own`. */
export function listClaudeSessions(root: string, own: string, now: number): ClaudeSessionRef[] {
  let folders: string[];
  try { folders = readdirSync(root); } catch { return []; } // Claude Code was never used here
  const files = folders.filter((folder) => !folder.startsWith(folderName(own))).flatMap((folder) => {
    try {
      return readdirSync(join(root, folder)).filter((name) => name.endsWith(".jsonl")).flatMap((name) => {
        const id = `${folder}/${name.slice(0, -6)}`;
        const changedAt = Math.round(statSync(join(root, folder, name)).mtimeMs);
        return sessionId.test(id) && now - changedAt < recentMs ? [{ id, changedAt }] : [];
      });
    } catch { return []; }
  });
  return files.sort((a, b) => b.changedAt - a.changedAt).slice(0, maxSessions).flatMap((file) => {
    try {
      const path = join(root, `${file.id}.jsonl`);
      return [{ ...file, title: titleOf(read(path, "end", edgeBytes).lines), cwd: read(path, "start", edgeBytes).lines.find((l) => l.cwd)?.cwd ?? null }];
    } catch { return []; }
  });
}

export function readClaudeSession(root: string, id: string): ClaudeSessionDetail {
  if (!sessionId.test(id)) throw new AppError("VALIDATION", "This is not a name of a Claude session");
  let tail: ReturnType<typeof read>;
  try { tail = read(join(root, `${id}.jsonl`), "end", tailBytes); } catch { throw new AppError("NOT_FOUND", "There is no Claude session with this name"); }
  const all = tail.lines.flatMap((line) => {
    const text = textOf(line);
    return text ? [{ role: line.type as "user" | "assistant", text: text.length > maxChars ? `${text.slice(0, maxChars)}…` : text }] : [];
  });
  return { messages: all.slice(-maxMessages), earlier: !tail.whole || all.length > maxMessages };
}
