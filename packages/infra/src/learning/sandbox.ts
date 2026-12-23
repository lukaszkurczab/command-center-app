import variant from "@jitl/quickjs-singlefile-cjs-release-sync";
import type { TestReport } from "@command-center/contracts";
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } from "quickjs-emscripten-core";

export interface TestCase { name: string; args: unknown[]; expected: unknown; hidden?: boolean; unordered?: boolean }
export interface Suite { entry: string; cases: TestCase[] }

const testMs = 2_000;
const memoryBytes = 128 * 1024 * 1024;
const outputChars = 100_000;

/**
 * Runs the owner's solution in QuickJS compiled to WebAssembly (ADR-068). The interpreter is given nothing: no files,
 * no network, no modules, only a `console.log` that collects text. Expected values stay outside it.
 */
export async function runSuite(code: string, suite: Suite): Promise<TestReport> {
  if (!/^[A-Za-z_$][\w$]*$/.test(suite.entry)) throw new Error("The tests name no function");
  const quickjs = await newQuickJSWASMModuleFromVariant(variant as never);
  const report: TestReport = { outcome: "passed", cases: [], output: "" };
  let hiddenCount = 0;
  for (const test of suite.cases) {
    // A fresh interpreter per case, never disposed: the whole process ends right after.
    const runtime = quickjs.newRuntime();
    runtime.setMemoryLimit(memoryBytes);
    runtime.setMaxStackSize(1024 * 1024);
    runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + testMs));
    const vm = runtime.newContext();
    const log = vm.newFunction("log", (...args) => {
      // Nothing printed during a hidden case is kept: it could repeat the input.
      if (!test.hidden && report.output.length < outputChars) report.output += `${args.map((a) => String(vm.dump(a))).join(" ")}\n`.slice(0, outputChars - report.output.length);
    });
    const console = vm.newObject();
    vm.setProp(console, "log", log);
    vm.setProp(vm.global, "console", console);
    const run = vm.evalCode(`${code}\n;JSON.stringify(${suite.entry}(...${JSON.stringify(test.args)}))`);
    let passed = false;
    let message: string | null = null;
    if (run.error) {
      const error = vm.dump(run.error) as { name?: string; message?: string } | string;
      const said = typeof error === "string" ? error : `${error.name ?? "Error"}: ${error.message ?? ""}`;
      if (/interrupted/.test(said)) report.outcome = "timeout";
      else if (/out of memory/.test(said)) report.outcome = "memory";
      message = said.slice(0, 300);
    } else {
      const text = vm.dump(run.value) as string | undefined;
      const got: unknown = typeof text === "string" ? JSON.parse(text) : undefined;
      passed = same(got, test.expected, test.unordered === true);
      if (!passed) message = `otrzymane ${String(text).slice(0, 200)}, oczekiwane ${JSON.stringify(test.expected).slice(0, 200)}`;
    }
    const name = test.hidden ? `ukryty ${++hiddenCount}` : test.name;
    report.cases.push({ name, hidden: test.hidden === true, passed, message: test.hidden ? null : message });
    if (!passed && report.outcome === "passed") report.outcome = run.error ? "error" : "failed";
    if (report.outcome === "timeout" || report.outcome === "memory") break;
  }
  return report;
}

const sorted = (value: unknown) => (Array.isArray(value) ? value.map((v) => JSON.stringify(v)).sort() : value);
const same = (got: unknown, expected: unknown, unordered: boolean) =>
  JSON.stringify(unordered ? sorted(got) : got) === JSON.stringify(unordered ? sorted(expected) : expected);

/** The child process: one request on stdin, one report on stdout. */
export async function runnerMain(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const { code, suite } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { code: string; suite: Suite };
  const report = await runSuite(code, suite);
  await new Promise<void>((resolve) => process.stdout.write(JSON.stringify(report), () => resolve()));
}
