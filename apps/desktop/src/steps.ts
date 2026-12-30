import { tr } from "@command-center/contracts";
import type { RunMessage } from "@command-center/contracts";

/** One thing the agent did: the call and what came back, as one line the owner can read. */
export interface Step {
  key: number;
  /** What it did, in words: the agent's own description of a command, or "Czyta plik.ts". */
  title: string;
  /** The exact command, path or pattern. */
  detail: string;
  output: string | null;
  status: "ok" | "error" | "denied" | "pending";
  kind: "read" | "edit" | "run" | "search" | "other";
}

const kinds: Record<string, Step["kind"]> = { Bash: "run", Read: "read", WebFetch: "read", Write: "edit", Edit: "edit", MultiEdit: "edit", NotebookEdit: "edit", Grep: "search", Glob: "search", WebSearch: "search" };

/** The conversation as it is shown: what was said, and the steps between, gathered together. */
export type Block = { kind: "say"; key: number; message: RunMessage } | { kind: "steps"; key: number; steps: Step[] };

const base = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path;

export function describe(toolName: string | null, input: string): Pick<Step, "title" | "detail" | "kind"> {
  const get = (key: string) => field(input, key);
  const path = get("file_path") ?? get("path") ?? get("notebook_path");
  const command = get("command");
  const pattern = get("pattern");
  const detail = command ?? pattern ?? path ?? get("url") ?? get("query") ?? "";
  const named: Record<string, string | null> = {
    Bash: get("description") ?? command,
    Read: path && tr(`Czyta ${base(path)}`, `Reads ${base(path)}`),
    Write: path && tr(`Tworzy ${base(path)}`, `Creates ${base(path)}`),
    Edit: path && tr(`Zmienia ${base(path)}`, `Edits ${base(path)}`),
    MultiEdit: path && tr(`Zmienia ${base(path)}`, `Edits ${base(path)}`),
    Grep: pattern && tr(`Szuka „${pattern}”`, `Searches for “${pattern}”`),
    Glob: pattern && tr(`Szuka plików ${pattern}`, `Looks for files ${pattern}`),
    mcp__command_center__summarize_file: path && tr(`Qwen streszcza ${base(path)}`, `Qwen summarises ${base(path)}`),
  };
  const title = (named[toolName ?? ""] ?? toolName ?? tr("Narzędzie", "Tool")).replace(/\s+/g, " ").trim();
  return { title: title.length > 140 ? `${title.slice(0, 140)}…` : title, detail, kind: kinds[toolName ?? ""] ?? "other" };
}

export function toBlocks(messages: RunMessage[]): Block[] {
  const blocks: Block[] = [];
  const open = new Map<string, Step>();
  const add = (step: Step) => {
    const last = blocks.at(-1);
    if (last?.kind === "steps") last.steps.push(step);
    else blocks.push({ kind: "steps", key: step.key, steps: [step] });
  };
  for (const message of messages) {
    if (message.kind === "tool_call") {
      const step: Step = { key: message.position, ...describe(message.toolName, message.text), output: null, status: "pending" };
      if (message.toolUseId) open.set(message.toolUseId, step);
      add(step);
    } else if (message.kind === "tool_result") {
      const step = message.toolUseId ? open.get(message.toolUseId) : undefined;
      if (step) {
        step.output = message.text;
        step.status = message.status ?? "ok";
      } else {
        // A refusal by the policy names no call: it is a step of its own.
        add({ key: message.position, title: `${message.status === "denied" ? tr("Odmowa", "Denied") : tr("Wynik", "Result")}: ${message.toolName ?? tr("narzędzie", "tool")}`, detail: "", output: message.text, status: message.status ?? "ok", kind: "other" });
      }
    } else blocks.push({ kind: "say", key: message.position, message });
  }
  return blocks;
}

/** The input of a step is stored as JSON cut to a length, so a long one no longer parses: fall back to reading the field. */
function field(text: string, key: string): string | null {
  try {
    const value = (JSON.parse(text) as Record<string, unknown>)[key];
    return typeof value === "string" ? value : null;
  } catch {
    const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(text);
    return match?.[1] ? match[1].replace(/\\"/g, '"').replace(/\\n/g, "\n").replace(/\\\\/g, "\\") : null;
  }
}
