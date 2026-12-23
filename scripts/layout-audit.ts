// Measures the rendered layout of the real UI against a fake host: text that spills out of its box, text outside its container
// and unreadable contrast. It opens no window and shows nothing on screen. Run with `pnpm audit:layout`.
// With `--shots` (`pnpm demo:shots`) it measures nothing: it saves pictures of the demo data to docs/screenshots.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const desktop = join(root, "apps/desktop");
const url = "http://127.0.0.1:5190/";
const probe = readFileSync(join(desktop, "layout-audit/probe.js"), "utf8");
const shots = process.argv.includes("--shots");

interface Issues {
  spill: { where: string; text: string; by: number }[];
  exceeds: { where: string; inside: string; text: string; by: number }[];
  contrast: { where: string; text: string; ratio: number; need: number }[];
  truncated: { where: string; text: string; by: number; titled: boolean }[];
}

function findChromium(): string {
  const fromEnv = process.env["CC_AUDIT_CHROMIUM"];
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (existsSync(chrome)) return chrome;
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  const shells = existsSync(cache) ? readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-")).sort().reverse() : [];
  for (const dir of shells) {
    for (const arch of ["chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64"]) {
      const candidate = join(cache, dir, arch, "chrome-headless-shell");
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error("No headless Chromium found. Set CC_AUDIT_CHROMIUM, or run: npx playwright-core install chromium-headless-shell");
}

async function startServer(): Promise<ChildProcess> {
  const child = spawn("pnpm", ["exec", "vite", "--config", "layout-audit/vite.config.ts", ...(shots ? ["--mode", "demo"] : [])], { cwd: desktop, stdio: "ignore", detached: true });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url)).ok) return child;
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  stop(child);
  throw new Error("The preview server did not start.");
}

function stop(child: ChildProcess) {
  if (child.pid) {
    try { process.kill(-child.pid); } catch { /* already gone */ }
  }
}

const click = async (page: Page, selector: string) => {
  const target = page.locator(selector).first();
  if (await target.count()) await target.click();
};

/** One scenario = a way to put the app into a state worth measuring. */
const scenarios: { name: string; setup: (page: Page) => Promise<void> }[] = [
  { name: "Dziś", setup: async () => {} },
  {
    name: "Praca",
    setup: async (page) => {
      await page.getByRole("button", { name: "Praca", exact: true }).click();
      await click(page, ".run-item");
      await click(page, "button[aria-label='Wczytaj zmiany']");
    },
  },
  {
    name: "Praca / zmiany na boku",
    setup: async (page) => {
      await page.getByRole("button", { name: "Praca", exact: true }).click();
      await click(page, ".run-item");
      await click(page, "button[aria-label='Wczytaj zmiany']");
      // Drag the changes to the side, where they share the column with the details as tabs.
      const tab = page.getByRole("tab", { name: /Zmiany/ });
      if (await tab.count()) await tab.dragTo(page.locator("[data-dock='side']"));
    },
  },
  {
    name: "Praca / braki po kontroli",
    setup: async (page) => {
      await page.getByRole("button", { name: "Praca", exact: true }).click();
      await click(page, ".run-item:has-text('Przepisz walidator')");
      await page.getByText("Są braki, więc praca nie jest gotowa:").waitFor({ state: "attached" });
      await page.getByRole("tab", { name: /Zmiany/ }).click();
    },
  },
  { name: "Praca / pytanie przed startem", setup: async (page) => { await page.getByRole("button", { name: "Praca", exact: true }).click(); await click(page, ".run-item:has-text('popraw wyniki')"); await page.getByLabel("Zadanie z planu").waitFor(); } },
  { name: "Praca / nowe", setup: async (page) => { await page.getByRole("button", { name: "Praca", exact: true }).click(); await click(page, "button:has-text('Nowe zadanie'), button[aria-label='Nowe zadanie']"); } },
  {
    name: "Praca / lokalne",
    setup: async (page) => {
      await page.getByRole("button", { name: "Praca", exact: true }).click();
      await click(page, "[data-audit='job']");
    },
  },
  { name: "Praca / nowe lokalne", setup: async (page) => { await page.getByRole("button", { name: "Praca", exact: true }).click(); await click(page, "button:has-text('Nowe zadanie'), button[aria-label='Nowe zadanie']"); await click(page, "button:has-text('Tylko Qwen')"); } },
  {
    name: "Praca / schowane panele",
    setup: async (page) => {
      await page.getByRole("button", { name: "Praca", exact: true }).click();
      for (const key of ["Control+B", "Control+L", "Control+I"]) await page.keyboard.press(key);
    },
  },
  { name: "Praca / podgląd", setup: async (page) => { await page.getByRole("button", { name: "Praca", exact: true }).click(); await click(page, ".run-item"); await click(page, "[role='tab']:has-text('Podgląd')"); } },
  { name: "Nauka", setup: async (page) => { await page.getByRole("button", { name: "Nauka", exact: true }).click(); } },
  { name: "Projekty", setup: async (page) => { await page.getByRole("button", { name: "Projekty", exact: true }).click(); } },
  { name: "Praca / wybór z planu", setup: async (page) => { await page.getByRole("button", { name: "Praca", exact: true }).click(); await click(page, "button:has-text('Nowe zadanie'), button[aria-label='Nowe zadanie']"); await click(page, ".plan-picks summary"); } },
  { name: "Plan", setup: async (page) => { await page.locator("button[aria-label='Plan']").click(); } },
  { name: "Wiedza", setup: async (page) => { await page.getByRole("button", { name: "Wiedza", exact: true }).click(); await click(page, ".view[data-view='knowledge'] .proj-nav li button"); } },
  { name: "Plan / listy", setup: async (page) => { await page.locator("button[aria-label='Plan']").click(); await click(page, "button:has-text('Zadania i plany')"); } },
  { name: "Wiedza / edycja", setup: async (page) => { await page.getByRole("button", { name: "Wiedza", exact: true }).click(); await click(page, ".view[data-view='knowledge'] .proj-nav li button"); await click(page, "button:has-text('Edytuj lub usuń')"); } },
  { name: "Automatyzacje", setup: async (page) => { await page.getByRole("button", { name: "Automatyzacje", exact: true }).click(); await click(page, ".view[data-view='automations'] details > summary"); } },
  { name: "Automatyzacje / atlas", setup: async (page) => { await page.getByRole("button", { name: "Automatyzacje", exact: true }).click(); await click(page, "button:has-text('Sprzątanie atlasu')"); } },
  { name: "Workflow", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); } },
  {
    name: "Workflow / rozpoznanie",
    setup: async (page) => {
      await page.getByRole("button", { name: "Workflow", exact: true }).click();
      await page.locator("#wf-recognize").click();
      await page.getByRole("button", { name: "Usuń „dokończ”" }).first().click();
      await page.locator(".wf-panel button:visible", { hasText: "Wypróbuj" }).click();
      await page.locator(".trials summary").click();
    },
  },
  { name: "Workflow / sprawdzenie wyłączone", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); await page.locator("#wf-check").click(); await page.locator(".wf-panel [role='switch']:visible").first().click(); } },
  { name: "Workflow / łączniki", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); await page.locator("#wf-plugins").click(); await page.locator(".wf-connectors label").first().waitFor(); } },
  { name: "Workflow / historia", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); await page.locator("#wf-history").click(); } },
  {
    name: "Workflow / przepływ aplikacji",
    setup: async (page) => {
      await page.getByRole("button", { name: "Workflow", exact: true }).click();
      await page.getByRole("radio", { name: "Aplikacje" }).click();
      await page.locator("#fl-check").waitFor();
    },
  },
  {
    name: "Workflow / kółko myszy",
    setup: async (page) => {
      await page.getByRole("button", { name: "Workflow", exact: true }).click();
      await page.getByRole("radio", { name: "Aplikacje" }).click();
      const tile = page.locator("#fl-form");
      const before = (await tile.boundingBox())!;
      await page.mouse.move(before.x + 40, before.y + 40);
      await page.mouse.wheel(0, -100);
      await page.waitForTimeout(100);
      if ((await tile.boundingBox())!.width <= before.width) throw new Error("The wheel does not zoom the canvas.");
    },
  },
  { name: "Workflow / krok przepływu", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); await page.getByRole("radio", { name: "Aplikacje" }).click(); await page.locator("#fl-check").click(); } },
  { name: "Workflow / nowy przepływ", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); await page.getByRole("radio", { name: "Aplikacje" }).click(); await page.getByRole("button", { name: "Nowy przepływ" }).click(); } },
  { name: "Ustawienia", setup: async (page) => { await page.getByRole("button", { name: "Ustawienia", exact: true }).click(); } },
  { name: "Paleta ⌘K", setup: async (page) => { await page.keyboard.press("Control+K"); } },
];
const viewports = [{ width: 960, height: 600 }, { width: 1280, height: 800 }, { width: 1600, height: 900 }];

/** The pictures for the README: each one shows a thing the app does, on the demo data. */
const pictures: { file: string; setup: (page: Page) => Promise<void> }[] = [
  { file: "today", setup: async () => {} },
  { file: "approval", setup: async (page) => { await page.getByRole("button", { name: "Praca", exact: true }).click(); await click(page, ".run-item[data-audit='run']:has-text('Przypomnienia o podlewaniu')"); } },
  {
    file: "review-gaps",
    setup: async (page) => {
      await page.getByRole("button", { name: "Praca", exact: true }).click();
      await click(page, ".run-item[data-audit='run']:has-text('Eksport listy')");
      await page.getByText("Są braki, więc praca nie jest gotowa:").waitFor({ state: "attached" });
      await page.getByRole("tab", { name: /Zmiany/ }).click();
    },
  },
  { file: "workflow", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); } },
  { file: "app-flow", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); await page.getByRole("radio", { name: "Aplikacje" }).click(); await page.locator("#fl-check").click(); } },
  { file: "projects", setup: async (page) => { await page.getByRole("button", { name: "Projekty", exact: true }).click(); } },
];

const server = await startServer();
let failures = 0;
try {
  const browser = await chromium.launch({ executablePath: findChromium() });
  if (shots) {
    const folder = join(root, "docs/screenshots");
    mkdirSync(folder, { recursive: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    for (const picture of pictures) {
      const page = await context.newPage();
      await page.goto(url);
      await page.waitForSelector(".activity");
      await picture.setup(page);
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(folder, `${picture.file}.png`) });
      console.log(`docs/screenshots/${picture.file}.png`);
      await page.close();
    }
    await browser.close();
    stop(server);
    process.exit(0);
  }
  // The sizes are measured side by side; each one's report is printed whole.
  await Promise.all(viewports.map(async (viewport) => {
    const report: string[] = [];
    const print = (line: string) => void report.push(line);
    const context = await browser.newContext({ viewport });
    // What one scenario put away must not stay put away for the next one.
    await context.addInitScript("localStorage.clear()");
    for (const scenario of scenarios) {
      const page = await context.newPage();
      page.on("pageerror", (error) => print(`  page error: ${error.message}`));
      await page.goto(url);
      await page.waitForSelector(".activity");
      await scenario.setup(page);
      await page.waitForTimeout(350);
      const issues = (await page.evaluate(probe)) as Issues;
      const bad = issues.spill.length + issues.exceeds.length + issues.contrast.length;
      failures += bad;
      print(`\n${viewport.width}x${viewport.height}  ${scenario.name}: ${bad === 0 ? "ok" : `${bad} problemów`}${issues.truncated.length ? `, skróconych wielokropkiem: ${issues.truncated.length}` : ""}`);
      for (const item of issues.spill.slice(0, 8)) print(`  wylewa się  ${item.where} „${item.text}” o ${item.by}px`);
      for (const item of issues.exceeds.slice(0, 8)) print(`  poza ramką  ${item.where} w ${item.inside} „${item.text}” o ${item.by}px`);
      for (const item of issues.contrast.slice(0, 8)) print(`  kontrast ${item.ratio}:1 (trzeba ${item.need})  ${item.where} „${item.text}”`);
      for (const item of issues.truncated.filter((t) => !t.titled).slice(0, 4)) print(`  skrócone bez podpowiedzi  ${item.where} „${item.text}”`);
      await page.close();
    }
    // Behavior, not only geometry: opening runs makes tabs, and the close button removes them.
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForSelector(".activity");
    await page.getByRole("button", { name: "Praca", exact: true }).click();
    await page.locator(".run-item").nth(1).click();
    await page.locator(".run-item").nth(2).click();
    const before = await page.locator(".tab-item").count();
    await page.locator(".tab-item[data-selected] .tab-close").click();
    const after = await page.locator(".tab-item").count();
    const closed = before >= 3 && after === before - 1;
    if (!closed) failures += 1;
    print(`\n${viewport.width}x${viewport.height}  karty: ${closed ? `ok (${before} → ${after})` : `BŁĄD (${before} → ${after})`}`);
    await page.close();
    await context.close();
    console.log(report.join("\n"));
  }));
  await browser.close();
} finally {
  stop(server);
}
console.log(`\n${failures === 0 ? "Układ w porządku." : `Razem problemów: ${failures}`}`);
process.exit(failures === 0 ? 0 : 1);
