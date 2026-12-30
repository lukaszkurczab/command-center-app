import type { RunDetail, RunMessage } from "@command-center/contracts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { threadText } from "../src/thread-text.ts";

const said = (position: number, kind: RunMessage["kind"], text: string, extra: Partial<RunMessage> = {}): RunMessage =>
  ({ position, turn: 1, kind, text, toolName: null, toolUseId: null, status: null, createdAt: 0, ...extra });

test("a copied thread keeps the talk, one line per step, and the output of what failed only", () => {
  const text = threadText({
    id: "r1", title: "Napraw eksport", repositoryName: "fiszki", model: "opus", status: "completed", plan: null, queuedAt: 0,
    branch: "command-center/r1", worktreePath: "/w/r1", failureCode: null, failureMessage: null, messagesOmitted: 3,
    messages: [
      said(1, "user", "Napraw eksport PDF"),
      said(2, "tool_call", '{"file_path":"/w/r1/pdf.ts"}', { toolName: "Read", toolUseId: "t1" }),
      said(3, "tool_result", "cała treść pliku", { toolUseId: "t1", status: "ok" }),
      said(4, "tool_call", '{"command":"pnpm test","description":"Testy"}', { toolName: "Bash", toolUseId: "t2" }),
      said(5, "tool_result", "1 failed\nexit 1", { toolUseId: "t2", status: "error" }),
      said(6, "assistant", "Zostaje jeden błąd."),
    ],
  } as unknown as RunDetail);
  assert.match(text, /^# Wątek z Command Center: Napraw eksport\n/);
  assert.match(text, /- Gałąź: command-center\/r1\n- Kopia plików: \/w\/r1\n- Pominięte starsze wiadomości: 3\n/);
  assert.ok(text.endsWith("## Polecenie\n\nNapraw eksport PDF\n\n## Kroki\n\n- Czyta pdf.ts\n- Testy (błąd)\n  > 1 failed\n  > exit 1\n\n## Claude\n\nZostaje jeden błąd."));
  assert.doesNotMatch(text, /cała treść pliku|Błąd:/);
});
