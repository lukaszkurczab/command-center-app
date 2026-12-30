import type { ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { tr } from "@command-center/contracts";
import { AppError, type BridgeEvent, type CalendarAccess, type CalendarBridge } from "@command-center/core";
import type { ChildProcesses } from "../process/child-processes.ts";

/** The helper answers in Polish; these codes of its have an English text too. */
const inEnglish: Record<string, string> = { denied: "No access to the calendar", readonly: "This calendar is read-only", gone: "This event no longer exists" };

/** The calendar of macOS through the small helper shipped next to the runtime (ADR-044). */
export class MacCalendar implements CalendarBridge {
  readonly #children: ChildProcesses;
  readonly #binary: string;
  constructor(children: ChildProcesses, binary: string) {
    this.#children = children;
    this.#binary = binary;
  }

  async access() {
    return (await this.#call<{ access: CalendarAccess }>({ command: "access" })).access;
  }
  async request() {
    return (await this.#call<{ access: CalendarAccess }>({ command: "request" })).access;
  }
  calendars() {
    return this.#call<Awaited<ReturnType<CalendarBridge["calendars"]>>>({ command: "calendars" });
  }
  events(calendarIds: string[], from: number, to: number) {
    return this.#call<BridgeEvent[]>({ command: "events", calendarIds, from, to });
  }
  get(id: string) {
    return this.#call<BridgeEvent | null>({ command: "get", id });
  }
  save(event: Parameters<CalendarBridge["save"]>[0]) {
    return this.#call<BridgeEvent>({ command: "save", ...event });
  }
  async remove(id: string) {
    await this.#call({ command: "remove", id });
  }

  #call<T>(command: Record<string, unknown>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const onStarted = (child: ChildProcess) => {
        const out: Buffer[] = [];
        child.stdout?.on("data", (d: Buffer) => out.push(d));
        child.stderr?.resume();
        // The system question waits for the owner; everything else is quick.
        const timer = setTimeout(() => child.kill("SIGKILL"), command["command"] === "request" ? 180_000 : 30_000);
        child.once("close", () => {
          clearTimeout(timer);
          try {
            const answer = JSON.parse(Buffer.concat(out).toString("utf8")) as T & { error?: { code: string; message: string } };
            if (answer?.error) reject(new AppError("VALIDATION", tr(answer.error.message, inEnglish[answer.error.code] ?? answer.error.message)));
            else resolve(answer);
          } catch {
            reject(new AppError("INTERNAL", "The calendar helper did not answer"));
          }
        });
        child.stdin?.on("error", () => {});
        child.stdin?.end(JSON.stringify(command));
      };
      this.#children.spawn({ label: "calendar", command: this.#binary, args: [], env: { HOME: homedir() }, onStarted }).catch(reject);
    });
  }
}
