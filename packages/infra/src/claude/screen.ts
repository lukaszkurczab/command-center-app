import { tr } from "@command-center/contracts";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcesses } from "../process/child-processes.ts";

/** What the agent is shown: a picture of the screen and, for a page, what its console said. */
export interface Shot { png: string; text: string }

/** DevTools needs the key code too; `text` is what makes Enter submit a form. */
const keys = {
  Enter: { keyCode: 13, text: "\r" }, Tab: { keyCode: 9 }, Escape: { keyCode: 27 }, Backspace: { keyCode: 8 },
  ArrowLeft: { keyCode: 37 }, ArrowUp: { keyCode: 38 }, ArrowRight: { keyCode: 39 }, ArrowDown: { keyCode: 40 },
} as const;
export const browserKeys = Object.keys(keys) as [keyof typeof keys, ...(keyof typeof keys)[]];

export interface BrowserRequest {
  action: "open" | "screenshot" | "click" | "type" | "key" | "scroll";
  url?: string; x?: number; y?: number; text?: string; key?: keyof typeof keys; direction?: "up" | "down"; width?: number; height?: number;
}
export interface IosRequest {
  action: "list" | "boot" | "screenshot" | "open_url" | "launch" | "tap" | "type" | "swipe";
  url?: string; bundleId?: string; device?: string; x?: number; y?: number; text?: string; direction?: "up" | "down" | "left" | "right";
}

const chrome = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"];
interface Element { AXLabel?: string | null; AXValue?: unknown; frame: { x: number; y: number; width: number; height: number } }

/** The middle of the element that reads like `text`: an exact label wins over one that only contains it. */
export function findElement(elements: readonly Element[], text: string): { x: number; y: number } | null {
  const wanted = text.trim().toLowerCase();
  const names = (e: Element) => [e.AXLabel, e.AXValue].filter((v): v is string => typeof v === "string").map((v) => v.toLowerCase());
  const visible = elements.filter((e) => e.frame.width > 0 && e.frame.height > 0);
  // The smallest match: a whole screen also "contains" the words of its buttons.
  const smallest = (list: Element[]) => list.sort((a, b) => a.frame.width * a.frame.height - b.frame.width * b.frame.height)[0];
  const found = smallest(visible.filter((e) => names(e).includes(wanted))) ?? smallest(visible.filter((e) => wanted !== "" && names(e).some((n) => n.includes(wanted))));
  return found ? { x: Math.round(found.frame.x + found.frame.width / 2), y: Math.round(found.frame.y + found.frame.height / 2) } : null;
}

/** One picture of the live preview. `image` is null when nothing changed since `after`. */
export interface Frame { seq: number; image: string | null; note: string | null; url: string | null }
/** What the owner does on the preview. Points are fractions of the picture, 0 to 1. */
export type PreviewInput =
  | { kind: "tap"; x: number; y: number }
  | { kind: "swipe"; x: number; y: number; toX: number; toY: number }
  | { kind: "text"; text: string }
  | { kind: "key"; key: keyof typeof keys }
  | { kind: "home" }
  | { kind: "open"; url: string; phone: boolean };
export interface Device { udid: string; name: string; system: string; booted: boolean; selected: boolean }

/** USB HID codes, which is what idb presses. */
const hid: Record<keyof typeof keys, number> = { Enter: 40, Escape: 41, Backspace: 42, Tab: 43, ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82 };
/** Nobody asked for a picture for this long: the preview is closed, so what only served it can stop. */
const unwatchedMs = 10_000;
/** A task that has not used the browser or the simulator for this long lets another one have it. */
const idleMs = 3 * 60_000;

/** Takes the last whole JPEG out of what idb streamed; `rest` is the start of the next one. */
export function takeFrames(data: Buffer): { frame: Buffer | null; rest: Buffer } {
  let frame: Buffer | null = null;
  let from = 0;
  for (;;) {
    const start = data.indexOf("ffd8ff", from, "hex");
    const end = start < 0 ? -1 : data.indexOf("ffd9", start + 3, "hex");
    if (end < 0) return { frame, rest: data.subarray(start < 0 ? Math.max(from, data.length - 2) : start) };
    frame = data.subarray(start, end + 2);
    from = end + 2;
  }
}

const idb = () => [`${homedir()}/.local/bin/idb`, "/opt/homebrew/bin/idb"].find((path) => existsSync(path));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One headless page, driven over the DevTools protocol. No window opens and the owner's profile is not used. */
class Page {
  readonly #socket: WebSocket;
  readonly #waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  #next = 0;
  #session = "";
  console: string[] = [];

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      const call = this.#waiting.get(message.id);
      if (call) {
        this.#waiting.delete(message.id);
        if (message.error) call.reject(new Error(message.error.message));
        else call.resolve(message.result);
      } else if (message.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(message.params.type)) {
        this.console.push(message.params.args.map((a: any) => a.value ?? a.description ?? "").join(" "));
      } else if (message.method === "Runtime.exceptionThrown") {
        this.console.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      }
    });
    socket.addEventListener("close", () => {
      for (const call of this.#waiting.values()) call.reject(new Error("The browser closed."));
      this.#waiting.clear();
    });
  }

  static async connect(address: string): Promise<Page> {
    const socket = new WebSocket(address);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", () => reject(new Error("Could not connect to the browser.")), { once: true });
    });
    const page = new Page(socket);
    const { targetId } = await page.send("Target.createTarget", { url: "about:blank" });
    page.#session = (await page.send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    return page;
  }

  send(method: string, params: object = {}): Promise<any> {
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`The browser did not answer ${method}.`)), 30_000);
      this.#waiting.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.#socket.send(JSON.stringify({ id, method, params, ...(this.#session ? { sessionId: this.#session } : {}) }));
    });
  }

  close(): void {
    this.#socket.close();
  }
}

/**
 * The agent's eyes for UI work: a headless browser and the iOS Simulator. One for the whole app, so that the owner
 * watches and touches the same page and the same device as the agent.
 * The Simulator is looked at with `simctl` and touched with idb, which sends events straight to it.
 */
export class Screen {
  readonly #children: ChildProcesses;
  /** Height in pixels of the last simulator screenshot: what x and y of a tap refer to. */
  #shownHeight: number | null = null;
  #touched = false;
  #browser: { child: ChildProcess; page: Page; profile: string } | null = null;
  #starting: Promise<Page> | null = null;
  /** The one simulator everything is done on. */
  #device: string | null = null;
  #points = new Map<string, { width_points: number; height_points: number }>();
  #stream: { child: ChildProcess; udid: string } | null = null;
  /** Preview requests held until the simulator shows something new. */
  #waiting = new Set<() => void>();
  #latest: Record<"ios" | "browser", { seq: number; data: Buffer | null }> = { ios: { seq: 0, data: null }, browser: { seq: 0, data: null } };
  #booting: string | null = null;
  #failed: string | null = null;
  #sessions = 0;
  /** The task that used each last; `at` is 0 once its session is over. */
  readonly #users: Partial<Record<"browser" | "ios", { who: string; at: number }>> = {};
  #watched = 0;
  #sweeper: ReturnType<typeof setInterval> | null = null;
  #inputs: Promise<unknown> = Promise.resolve();

  constructor(children: ChildProcesses) {
    this.#children = children;
  }

  /**
   * One task at a time drives the browser, and one the simulator (ADR-109): there is one of each, and two would click on each other's pages.
   * A task keeps it until its session closes or it has not used it for a while.
   */
  #take(what: "browser" | "ios", who: string, fresh: boolean): void {
    const last = this.#users[what];
    if (last && last.who !== who) {
      const name = what === "browser" ? "browser" : "simulator";
      if (Date.now() - last.at < idleMs) throw new Error(`Another task is using the ${name} right now. Go on with other work and try again in a few minutes; it is free when that task ends or leaves it alone for ${idleMs / 60_000} minutes.`);
      if (!fresh) throw new Error(`Another task used the ${name} meanwhile, so it no longer shows what you left. Open your page or app again first.`);
    }
    this.#users[what] = { who, at: Date.now() };
  }

  async browser(request: BrowserRequest, who = ""): Promise<Shot> {
    this.#take("browser", who, request.action === "open");
    const page = await this.#open();
    if (request.width || request.height || request.action === "open") {
      await page.send("Emulation.setDeviceMetricsOverride", { width: request.width ?? 1280, height: request.height ?? 800, deviceScaleFactor: 1, mobile: (request.width ?? 1280) < 600 });
    }
    const at = { x: request.x ?? 0, y: request.y ?? 0 };
    if (request.action === "open") {
      page.console = [];
      const result = await page.send("Page.navigate", { url: request.url });
      if (result.errorText) throw new Error(`The page did not load: ${result.errorText}`);
      await this.#settled(page);
    } else if (request.action === "click") {
      for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
      await this.#settled(page);
    } else if (request.action === "type") {
      await page.send("Input.insertText", { text: request.text ?? "" });
      await wait(300);
    } else if (request.action === "key") {
      if (!request.key) throw new Error("Give the key to press.");
      await this.#press(page, request.key);
      await this.#settled(page);
    } else if (request.action === "scroll") {
      await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY: request.direction === "up" ? -600 : 600 });
      await wait(500);
    }
    const { data } = await page.send("Page.captureScreenshot", { format: "png" });
    return { png: data, text: page.console.length > 0 ? `Console:\n${page.console.slice(-15).join("\n").slice(0, 3_000)}` : "No console errors." };
  }

  async ios(request: IosRequest, who = ""): Promise<Shot | string> {
    const simctl = (...args: string[]) => this.#run("/usr/bin/xcrun", ["simctl", ...args]);
    if (request.action === "list") return (await simctl("list", "devices", "available")).slice(0, 8_000);
    this.#take("ios", who, ["boot", "open_url", "launch"].includes(request.action));
    if (request.action === "boot") return `Booted: ${await this.#boot(request.device)}`;
    const udid = await this.#target();
    if (request.action === "open_url") await simctl("openurl", udid, request.url ?? "");
    if (request.action === "launch") await simctl("launch", udid, request.bundleId ?? "");
    if (request.action === "tap" || request.action === "type" || request.action === "swipe") {
      await this.#touch(udid, request);
      await wait(request.action === "swipe" ? 1_200 : 600); // the animation that follows
    } else if (request.action !== "screenshot") await wait(4_000); // an app or a page needs a moment to draw
    const folder = mkdtempSync(join(tmpdir(), "cc-shot-"));
    try {
      const file = join(folder, "screen.png");
      await simctl("io", udid, "screenshot", file);
      await this.#run("/usr/bin/sips", ["-Z", "1400", file]); // the full size would only cost tokens
      const png = readFileSync(file);
      this.#shownHeight = png.readUInt32BE(20);
      return { png: png.toString("base64"), text: "iOS Simulator." };
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  /** The iPhones and iPads that can be started, the newest system first. */
  async devices(): Promise<Device[]> {
    const { devices } = JSON.parse(await this.#run("/usr/bin/xcrun", ["simctl", "list", "devices", "available", "-j"])) as
      { devices: Record<string, { udid: string; name: string; state: string }[]> };
    const version = (system: string) => system.split("-").slice(1).map(Number).reduce((sum, part) => sum * 100 + part, 0);
    return Object.entries(devices)
      .map(([runtime, list]) => [runtime.split("SimRuntime.")[1] ?? runtime, list] as const)
      .filter(([system]) => system.startsWith("iOS"))
      .sort(([a], [b]) => version(b) - version(a))
      .flatMap(([system, list]) => list.map((d) => ({ udid: d.udid, name: d.name, system: system.replace("-", " ").replaceAll("-", "."), booted: d.state === "Booted", selected: d.udid === this.#device })));
  }

  /** Starts a device without waiting for it: the preview says so until the first picture comes. */
  select(device: string): void {
    this.#booting = device;
    this.#failed = null;
    this.#boot(device).catch((error: Error) => { this.#failed = error.message; }).finally(() => { this.#booting = null; });
  }

  /** `wanted` is a udid or a name. Without it: the device already in use, else the first iPhone. */
  async #boot(wanted: string | undefined): Promise<string> {
    const all = await this.devices();
    const same = wanted ? all.filter((d) => d.udid === wanted || d.name === wanted) : all.filter((d) => d.name.startsWith("iPhone"));
    const device = same.find((d) => d.selected) ?? same.find((d) => d.booted) ?? same[0];
    if (!device) throw new Error(wanted ? `No simulator named ${wanted}.` : "No iPhone simulator is installed.");
    await this.#run("/usr/bin/xcrun", ["simctl", "boot", device.udid]).catch((error: Error) => { if (!/current state: Booted/.test(error.message)) throw error; });
    await this.#run("/usr/bin/xcrun", ["simctl", "bootstatus", device.udid]);
    this.#use(device.udid);
    // The window, so the owner can also touch the device there; -g leaves the focus where it is.
    // Xcode 27 shows devices in DeviceHub; older versions have Simulator.
    await this.#run("/usr/bin/open", ["-g", "-b", "com.apple.dt.Devices"])
      .catch(() => this.#run("/usr/bin/open", ["-g", "-b", "com.apple.iphonesimulator"])).catch(() => {});
    return `${device.name} (${device.system})`;
  }

  #use(udid: string): void {
    if (udid === this.#device) return;
    this.#device = udid;
    this.#shownHeight = null;
    this.#stopStream();
    this.#latest.ios = { seq: this.#latest.ios.seq + 1, data: null };
  }

  /** The device in use; when it is gone, another booted one takes its place and stays. */
  async #target(): Promise<string> {
    const booted = (await this.devices()).filter((d) => d.booted);
    const device = booted.find((d) => d.selected) ?? booted[0];
    if (!device) throw new Error("No simulator is booted. Use boot first.");
    this.#use(device.udid);
    return device.udid;
  }

  async #size(udid: string): Promise<{ width_points: number; height_points: number }> {
    const known = this.#points.get(udid);
    if (known) return known;
    const { screen_dimensions: size } = JSON.parse(await this.#idb("describe", "--udid", udid, "--json")) as { screen_dimensions: { width_points: number; height_points: number } };
    this.#points.set(udid, size);
    return size;
  }

  #idb(...args: string[]): Promise<string> {
    const command = idb();
    if (!command) return Promise.reject(new Error("idb is not installed, so the Simulator can only be looked at."));
    this.#touched = true;
    return this.#run(command, args);
  }

  async #touch(udid: string, request: IosRequest): Promise<void> {
    const size = await this.#size(udid);
    if (request.action === "type") return void (await this.#idb("ui", "text", "--udid", udid, "--", request.text ?? ""));
    if (request.action === "swipe") {
      const [cx, cy] = [size.width_points / 2, size.height_points / 2];
      const [dx, dy] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[request.direction ?? "up"]!;
      const points = [cx - (dx! * cx) / 2, cy - (dy! * cy) / 2, cx + (dx! * cx) / 2, cy + (dy! * cy) / 2].map((v) => String(Math.round(v)));
      // A slow swipe: a fast one keeps scrolling, and the next tap would only stop it.
      return void (await this.#idb("ui", "swipe", "--udid", udid, "--duration", "0.6", ...points));
    }
    let point: { x: number; y: number } | null;
    if (request.x !== undefined && request.y !== undefined) {
      if (!this.#shownHeight) throw new Error("Take a screenshot first: x and y are read from it.");
      const scale = size.height_points / this.#shownHeight;
      point = { x: Math.round(request.x * scale), y: Math.round(request.y * scale) };
    } else {
      if (!request.text) throw new Error("Give the text to tap, or x and y from the last screenshot.");
      point = findElement(JSON.parse(await this.#idb("ui", "describe-all", "--udid", udid)) as Element[], request.text);
      if (!point) throw new Error(`Nothing on the screen reads “${request.text}”.`);
    }
    await this.#idb("ui", "tap", "--udid", udid, String(point.x), String(point.y));
  }

  /**
   * The newest picture for the owner's preview. Asking for it is what keeps the preview running.
   * For the simulator the answer waits up to a second for a picture newer than `after`.
   */
  async frame(source: "ios" | "browser", after: number): Promise<Frame> {
    this.#watched = Date.now();
    this.#sweep();
    let note: string | null = null;
    let url: string | null = null;
    if (source === "browser") {
      const page = this.#browser?.page;
      if (!page) note = tr("Przeglądarka jest zamknięta. Wpisz adres i naciśnij Enter.", "The browser is closed. Type an address and press Enter.");
      else {
        const { data } = await page.send("Page.captureScreenshot", { format: "jpeg", quality: 70 });
        this.#keep("browser", Buffer.from(data, "base64"));
        url = (await page.send("Runtime.evaluate", { expression: "location.href" })).result.value;
      }
    } else if (this.#booting) note = tr("Włączam symulator…", "Starting the simulator…");
    else {
      try {
        if (!this.#stream) await this.#startStream();
        if (this.#latest.ios.seq === after || !this.#latest.ios.data) await this.#nextPicture();
        if (!this.#latest.ios.data) note = tr("Czekam na obraz z symulatora…", "Waiting for a picture from the simulator…");
      } catch (error) {
        note = this.#failed ?? ((error as Error).message.startsWith("No simulator is booted") ? tr("Żaden symulator nie jest włączony. Wybierz urządzenie.", "No simulator is running. Choose a device.") : (error as Error).message);
      }
    }
    const latest = this.#latest[source];
    const fresh = latest.seq !== after && latest.data;
    return { seq: fresh ? latest.seq : after, image: fresh ? latest.data!.toString("base64") : null, note, url };
  }

  #keep(source: "ios" | "browser", data: Buffer): void {
    const latest = this.#latest[source];
    if (latest.data?.equals(data)) return;
    this.#latest[source] = { seq: latest.seq + 1, data };
    if (source === "ios") for (const done of this.#waiting) done();
  }

  #nextPicture(): Promise<void> {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); this.#waiting.delete(done); resolve(); };
      const timer = setTimeout(done, 1_000);
      this.#waiting.add(done);
    });
  }

  async #startStream(): Promise<void> {
    const udid = await this.#target();
    if (this.#stream) return;
    const command = idb();
    if (!command) throw new Error("idb is not installed, so there is no live picture.");
    this.#touched = true;
    const args = ["video-stream", "--udid", udid, "--format", "mjpeg", "--fps", "60", "--scale-factor", "0.5", "--compression-quality", "0.6"];
    const child = this.#children.start({ label: "simulator-stream", command, args, env: { HOME: homedir(), PATH: `${homedir()}/.local/bin:/opt/homebrew/bin:/usr/bin:/bin` } });
    this.#stream = { child, udid };
    let held: Buffer = Buffer.alloc(0);
    child.stdout!.on("data", (chunk: Buffer) => {
      const { frame, rest } = takeFrames(Buffer.concat([held, chunk]));
      held = rest.length > 4_000_000 ? Buffer.alloc(0) : rest;
      if (frame && this.#stream?.child === child) this.#keep("ios", Buffer.from(frame));
    });
    child.stderr!.resume();
    child.once("close", () => { if (this.#stream?.child === child) this.#stream = null; });
    void this.#first(udid);
  }

  /** The stream takes seconds to begin, so one screenshot is shown until it does. */
  async #first(udid: string): Promise<void> {
    const folder = mkdtempSync(join(tmpdir(), "cc-shot-"));
    try {
      const file = join(folder, "screen.jpg");
      await this.#run("/usr/bin/xcrun", ["simctl", "io", udid, "screenshot", "--type=jpeg", file]);
      await this.#run("/usr/bin/sips", ["-Z", "1400", file]);
      if (this.#stream?.udid === udid && !this.#latest.ios.data) this.#keep("ios", readFileSync(file));
    } catch {
      // The stream brings the picture anyway.
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  #stopStream(): void {
    const stream = this.#stream;
    this.#stream = null;
    if (stream?.child.pid) try { process.kill(-stream.child.pid, "SIGKILL"); } catch { /* gone */ }
  }

  /** The owner's clicks and keys, one after another in the order they were made. */
  input(source: "ios" | "browser", input: PreviewInput): Promise<void> {
    const done = this.#inputs.then(() => (source === "ios" ? this.#iosInput(input) : this.#browserInput(input)));
    this.#inputs = done.catch(() => {});
    return done;
  }

  async #iosInput(input: PreviewInput): Promise<void> {
    // Asking simctl which device is on takes as long as the tap itself; the one being watched is known.
    const udid = this.#stream?.udid ?? await this.#target();
    if (input.kind === "open") return void (await this.#run("/usr/bin/xcrun", ["simctl", "openurl", udid, input.url]));
    if (input.kind === "home") return void (await this.#idb("ui", "button", "--udid", udid, "HOME"));
    if (input.kind === "key") return void (await this.#idb("ui", "key", "--udid", udid, String(hid[input.key])));
    if (input.kind === "text") {
      if (!/^[\x20-\x7e]*$/.test(input.text)) throw new Error(tr("Symulator przyjmuje tu tylko znaki bez polskich liter. Wpisz je w oknie Simulatora.", "The simulator accepts only characters without Polish letters here. Type them in the Simulator window."));
      return void (await this.#idb("ui", "text", "--udid", udid, "--", input.text));
    }
    const size = await this.#size(udid);
    const at = (x: number, y: number) => [String(Math.round(x * size.width_points)), String(Math.round(y * size.height_points))];
    if (input.kind === "tap") await this.#idb("ui", "tap", "--udid", udid, ...at(input.x, input.y));
    else await this.#idb("ui", "swipe", "--udid", udid, "--duration", "0.3", ...at(input.x, input.y), ...at(input.toX, input.toY));
  }

  async #browserInput(input: PreviewInput): Promise<void> {
    this.#watched = Date.now();
    this.#sweep();
    if (input.kind === "open") {
      await this.browser({ action: "open", url: input.url, ...(input.phone ? { width: 390, height: 844 } : {}) });
      return;
    }
    const page = this.#browser?.page;
    if (!page || input.kind === "home") return;
    if (input.kind === "text") return void (await page.send("Input.insertText", { text: input.text }));
    if (input.kind === "key") return void (await this.#press(page, input.key));
    const { cssLayoutViewport: view } = await page.send("Page.getLayoutMetrics");
    const at = { x: input.x * view.clientWidth, y: input.y * view.clientHeight };
    if (input.kind === "tap") {
      for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
    } else {
      // A drag on the picture scrolls the page, as a finger would.
      await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: (input.x - input.toX) * view.clientWidth, deltaY: (input.y - input.toY) * view.clientHeight });
    }
  }

  async #press(page: Page, key: keyof typeof keys): Promise<void> {
    const { keyCode, ...typed } = keys[key];
    const event = { key, code: key, windowsVirtualKeyCode: keyCode };
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...event, ...typed });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  }

  /** A Claude session starts to use the screen. */
  hold(): void {
    this.#sessions++;
  }

  /** A session ended. What the owner is looking at stays. */
  release(who = ""): void {
    for (const user of Object.values(this.#users)) if (user.who === who) user.at = 0;
    this.#sessions--;
    if (this.#sessions <= 0 && Date.now() - this.#watched > unwatchedMs) this.close();
  }

  #sweep(): void {
    this.#sweeper ??= setInterval(() => {
      if (Date.now() - this.#watched <= unwatchedMs) return;
      if (this.#sessions <= 0) this.close();
      else this.#stopStream();
    }, unwatchedMs / 2).unref();
  }

  close(): void {
    if (this.#sweeper) clearInterval(this.#sweeper);
    this.#sweeper = null;
    this.#stopStream();
    // An old picture must not pass for the current one when the preview opens again.
    for (const source of ["ios", "browser"] as const) this.#latest[source] = { seq: this.#latest[source].seq + 1, data: null };
    // The helper idb leaves running between steps is why a step is fast; it goes with the last user.
    const command = this.#touched ? idb() : undefined;
    this.#touched = false;
    if (command) void this.#run(command, ["kill"]).catch(() => {});
    const browser = this.#browser;
    this.#browser = null;
    if (!browser) return;
    browser.page.close();
    try { process.kill(-browser.child.pid!, "SIGKILL"); } catch { /* gone */ }
    browser.child.once("close", () => rmSync(browser.profile, { recursive: true, force: true }));
  }

  /** Until the document is loaded, then a moment for the app in it to draw. */
  async #settled(page: Page): Promise<void> {
    await wait(300);
    for (let i = 0; i < 50; i++) {
      const state = await page.send("Runtime.evaluate", { expression: "document.readyState" }).catch(() => null);
      if (state?.result.value === "complete") break;
      await wait(200);
    }
    await wait(700);
  }

  #open(): Promise<Page> {
    if (this.#browser) return Promise.resolve(this.#browser.page);
    this.#starting ??= this.#launch().finally(() => { this.#starting = null; });
    return this.#starting;
  }

  async #launch(): Promise<Page> {
    const command = chrome.find((path) => existsSync(path));
    if (!command) throw new Error("Google Chrome is not installed.");
    const profile = mkdtempSync(join(tmpdir(), "cc-chrome-"));
    const args = ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "about:blank"];
    const child = this.#children.start({ label: "browser", command, args, env: { HOME: homedir() } });
    const address = await new Promise<string>((resolve, reject) => {
      let log = "";
      const timer = setTimeout(() => reject(new Error("The browser did not start.")), 20_000);
      child.stderr!.on("data", (chunk: Buffer) => {
        const found = /DevTools listening on (ws:\S+)/.exec((log = (log + chunk).slice(-4_000)));
        if (found) { clearTimeout(timer); resolve(found[1]!); }
      });
      child.once("close", () => reject(new Error("The browser stopped at start.")));
    });
    child.stdout!.resume();
    this.#browser = { child, page: await Page.connect(address), profile };
    return this.#browser.page;
  }

  #run(command: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const onStarted = (child: ChildProcess) => {
        const out: Buffer[] = [];
        const errors: Buffer[] = [];
        const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
        child.stdin?.end();
        child.stdout?.on("data", (c: Buffer) => out.push(c));
        child.stderr?.on("data", (c: Buffer) => errors.push(c));
        child.once("close", (code) => {
          clearTimeout(timer);
          if (code === 0) resolve(Buffer.concat(out).toString("utf8").slice(0, 2_000_000)); // the element tree of a screen is long
          else reject(new Error(Buffer.concat(errors).toString("utf8").trim().slice(0, 500) || `${command} failed`));
        });
      };
      this.#children.spawn({ label: "simulator", command, args, env: { HOME: homedir(), PATH: `${homedir()}/.local/bin:/opt/homebrew/bin:/usr/bin:/bin` }, onStarted }).catch(reject);
    });
  }
}
