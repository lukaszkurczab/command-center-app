// Real runtime process behind a fake host. Set COMMAND_CENTER_RUNTIME to test the packaged binary instead of the sources.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { TestContext } from "node:test";
import { killQuietly, waitFor } from "./processes.ts";

const binary = process.env["COMMAND_CENTER_RUNTIME"];
const command = binary ? [resolve(binary)] : [process.execPath, "--disable-warning=ExperimentalWarning", resolve("apps/runtime/src/main.ts")];

export function dataDir(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "cc-runtime-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Port 1 stands for "Ollama is not running", so these tests never reach the owner's Ollama. */
export async function start(t: TestContext, directory: string, awaited = "runtime.ready", env: Record<string, string> = {}) {
  const host = spawn(process.execPath, [resolve("tests/support/fake-host.ts"), ...command, "--data-dir", directory], {
    env: { ...process.env, COMMAND_CENTER_TEST_HOOKS: "1", COMMAND_CENTER_TEST_OLLAMA_PORT: "1", ...env }, stdio: ["pipe", "pipe", "pipe"],
  });
  const messages: any[] = [];
  let log = "";
  host.stderr.on("data", (d) => (log += d));
  createInterface({ input: host.stdout }).on("line", (l) => messages.push(JSON.parse(l)));
  let nextId = 0;
  const raw = (line: string) => host.stdin.write(line + "\n");
  const send = (method: string, params: unknown = {}) => { raw(JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method, params })); return nextId; };
  const request = async (method: string, params: unknown = {}) => {
    const id = send(method, params);
    return waitFor(`${method} response`, () => messages.find((m) => m.id === id));
  };
  const call = async (method: string, params: unknown = {}) => {
    const { result, error } = await request(method, params);
    if (error) throw Object.assign(new Error(error.message), { rpc: error });
    return result;
  };
  const note = await waitFor(awaited, () => messages.find((m) => m.method === awaited)).catch((e) => { throw new Error(`${e.message}\n${log}`); });
  const pid: number = note.params.pid;
  t.after(() => { killQuietly(host.pid!); if (pid) killQuietly(pid); });
  const child = async () => {
    const c: { pid: number; grandchild: number } = await call("test.spawnChild");
    t.after(() => { killQuietly(c.pid); killQuietly(c.grandchild); });
    return [c.pid, c.grandchild];
  };
  return { host, hostPid: host.pid!, pid, messages, raw, send, request, call, child, status: note.params, log: () => log };
}

export const repo = (directory: string, name = "repo") => {
  mkdirSync(join(directory, name, ".git"), { recursive: true });
  return join(directory, name);
};
