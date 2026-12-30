import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { Screen, takeFrames } from "../src/claude/screen.ts";

const skip = !existsSync("/Applications/Google Chrome.app") && "Google Chrome is not installed";
// The page reports what it saw on its console, which the tool hands back as text.
const page = `<form onsubmit="console.error('submitted '+this.q.value);return false"><input name="q" autofocus></form>
<div style="height:3000px"></div><script>onscrollend=()=>console.error('at '+scrollY)</script>`;

test("the newest whole picture of the stream is taken, the unfinished one waits", () => {
  const jpeg = (body: string) => Buffer.from(`ffd8ff${body}ffd9`, "hex");
  const [first, second] = [jpeg("aa"), jpeg("bbbb")];
  const { frame, rest } = takeFrames(Buffer.concat([first, second, Buffer.from("ffd8ffcc", "hex")]));
  assert.deepEqual(frame, second);
  assert.equal(rest.toString("hex"), "ffd8ffcc");
  assert.deepEqual(takeFrames(Buffer.concat([rest, Buffer.from("ffd9", "hex")])).frame, jpeg("cc"));
  // The start marker cut between two chunks is kept.
  assert.equal(takeFrames(Buffer.from("00ffd8", "hex")).rest.toString("hex"), "ffd8");
});

const noIdb = ![`${homedir()}/.local/bin/idb`, "/opt/homebrew/bin/idb"].some((path) => existsSync(path)) && "idb is not installed";

test("a simulator request is answered when a new picture comes, not before", { skip: noIdb }, async (t) => {
  const fake = () => Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  const stream = fake();
  const booted = JSON.stringify({ devices: { "com.apple.CoreSimulator.SimRuntime.iOS-27-0": [{ udid: "u", name: "iPhone", state: "Booted" }] } });
  const screen = new Screen({
    start: () => stream,
    // Only the device list answers; the first screenshot fails, so the stream alone brings pictures.
    spawn: async (o: { args: string[]; onStarted: (child: unknown) => void }) => {
      const child = fake();
      o.onStarted(child);
      if (o.args.includes("list")) child.stdout.write(booted);
      setImmediate(() => child.emit("close", o.args.includes("list") ? 0 : 1));
    },
  } as never);
  t.after(() => screen.close());
  const picture = (body: string) => Buffer.from(`ffd8ff${body}ffd9`, "hex");
  setTimeout(() => stream.stdout.write(picture("aa")), 100);
  const first = await screen.frame("ios", -1);
  assert.equal(first.image, picture("aa").toString("base64"));
  let answered = false;
  const next = screen.frame("ios", first.seq).then((frame) => { answered = true; return frame; });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(answered, false);
  stream.stdout.write(picture("bb"));
  assert.equal((await next).image, picture("bb").toString("base64"));
});

test("the owner sees the page live and clicks it, and it stays when the session ends", { skip, timeout: 60_000 }, async (t) => {
  const button = `<button style="position:fixed;inset:0" onclick="console.error('clicked')">go</button>`;
  const server = createServer((_q, r) => r.setHeader("content-type", "text/html").end(button)).listen(0);
  const screen = new Screen({ start: (o: { command: string; args: string[]; env: Record<string, string> }) => spawn(o.command, o.args, { env: o.env, detached: true }) } as never);
  t.after(() => { screen.close(); server.close(); });
  assert.equal((await screen.frame("browser", -1)).image, null); // looking does not start a browser
  screen.hold();
  await screen.input("browser", { kind: "open", url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`, phone: true });
  const shown = await screen.frame("browser", -1);
  assert.ok(shown.image?.startsWith("/9j/"));
  assert.equal((await screen.frame("browser", shown.seq)).image, null); // nothing changed, nothing sent again
  await screen.input("browser", { kind: "tap", x: 0.5, y: 0.5 });
  screen.release();
  assert.match((await screen.browser({ action: "screenshot" })).text, /clicked/);
});

test("one task at a time has the browser, and the next one opens its own page first (ADR-109)", { skip, timeout: 60_000 }, async (t) => {
  const server = createServer((_q, r) => r.setHeader("content-type", "text/html").end(page)).listen(0);
  const screen = new Screen({ start: (o: { command: string; args: string[]; env: Record<string, string> }) => spawn(o.command, o.args, { env: o.env, detached: true }) } as never);
  t.after(() => { screen.close(); server.close(); });
  const open = { action: "open" as const, url: `http://127.0.0.1:${(server.address() as { port: number }).port}/` };
  screen.hold(); screen.hold();
  await screen.browser(open, "a");
  await assert.rejects(screen.browser(open, "b"), /Another task is using the browser/);
  screen.release("a");
  await assert.rejects(screen.browser({ action: "type", text: "x" }, "b"), /Open your page or app again/);
  await screen.browser(open, "b");
  await assert.rejects(screen.browser({ action: "screenshot" }, "a"), /Another task is using the browser/);
});

test("the browser submits a form with Enter and scrolls both ways", { skip, timeout: 60_000 }, async (t) => {
  const server = createServer((_q, r) => r.setHeader("content-type", "text/html").end(page)).listen(0);
  const screen = new Screen({ start: (o: { command: string; args: string[]; env: Record<string, string> }) => spawn(o.command, o.args, { env: o.env, detached: true }) } as never);
  t.after(() => { screen.close(); server.close(); });
  await screen.browser({ action: "open", url: `http://127.0.0.1:${(server.address() as { port: number }).port}/` });
  await screen.browser({ action: "type", text: "abc" });
  assert.match((await screen.browser({ action: "key", key: "Enter" })).text, /submitted abc/);
  assert.match((await screen.browser({ action: "scroll", x: 100, y: 100 })).text, /at 600/);
  assert.match((await screen.browser({ action: "scroll", x: 100, y: 100, direction: "up" })).text, /at 0/);
});
