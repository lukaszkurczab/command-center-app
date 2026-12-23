// Local HTTP server that answers like the recorded Ollama, and misbehaves on demand.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";

export interface Recorded {
  status: number;
  body: unknown;
}

export const fixtures = JSON.parse(
  readFileSync(new URL("../contracts/fixtures/ollama-0.40.23.json", import.meta.url), "utf8"),
) as Record<
  | "version" | "tags" | "show" | "showMissing" | "chatMissing" | "chatInvalidRequest" | "summarize_context" | "classify" | "summarize_run"
  | "cutOff" | "ps",
  Recorded
>;

/** "task" answers with the recording that fits the requested schema. */
export type ChatBehaviour = "task" | "hang" | "reset" | keyof typeof fixtures | Recorded;

export interface FakeOllama {
  port: number;
  /** Behaviour of the next chat requests; "task" when the list is empty. */
  chat: ChatBehaviour[];
  /** Replaces a recorded answer, e.g. the list of models. */
  overrides: Partial<Record<"version" | "tags" | "ps" | "show", Recorded>>;
  requests: any[];
  /** Chat requests closed by the client before an answer. */
  aborted: number;
  /** Paths that the client called. */
  paths: Set<string>;
  stop(): Promise<void>;
  start(): Promise<void>;
}

export async function fakeOllama(t: TestContext): Promise<FakeOllama> {
  const fake: FakeOllama = { port: 0, chat: [], overrides: {}, requests: [], aborted: 0, paths: new Set(), start, stop };
  const send = (response: ServerResponse, { status, body }: Recorded) =>
    response.writeHead(status, { "content-type": "application/json" }).end(typeof body === "string" ? body : JSON.stringify(body));

  const server = createServer((request, response) => {
    void read(request).then((text) => {
      const path = request.url!;
      fake.paths.add(path);
      if (path === "/api/version") return send(response, fake.overrides.version ?? fixtures.version);
      if (path === "/api/tags") return send(response, fake.overrides.tags ?? fixtures.tags);
      if (path === "/api/ps") return send(response, fake.overrides.ps ?? fixtures.ps);
      if (path === "/api/show") return send(response, fake.overrides.show ?? fixtures.show);
      if (path !== "/api/chat") return send(response, { status: 404, body: { error: "not found" } });
      const body = JSON.parse(text);
      fake.requests.push(body);
      const behaviour = fake.chat.shift() ?? "task";
      if (behaviour === "hang") return response.on("close", () => fake.aborted++);
      if (behaviour === "reset") return request.socket.resetAndDestroy();
      if (typeof behaviour === "object") return send(response, behaviour);
      if (behaviour !== "task") return send(response, fixtures[behaviour]);
      const properties = body.format.properties;
      return send(response, fixtures[properties.key_facts ? "summarize_context" : properties.kind ? "classify" : "summarize_run"]);
    });
  });
  function start(): Promise<void> {
    return new Promise((resolve) => server.listen(fake.port, "127.0.0.1", () => {
      fake.port = (server.address() as AddressInfo).port;
      resolve();
    }));
  }
  function stop(): Promise<void> {
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  t.after(stop);
  await start();
  return fake;
}

async function read(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}
