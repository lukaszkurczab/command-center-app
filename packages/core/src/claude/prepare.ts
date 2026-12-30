import { tr } from "@command-center/contracts";
import type { TaskBrief, WorkflowStages } from "@command-center/contracts";
import { errorMessage } from "../errors.ts";
import { type AskHaiku, connectorSuffix, type Conversation, pickPlugins, type PluginInfo, readMessage, sortOrder, type TaskCandidate } from "./classify.ts";

export const taskTitle = (task: { id: string; title: string }, { format }: WorkflowStages["title"]): string =>
  format.replace(/\{(id|title)\}/g, (_, field: "id" | "title") => task[field]).slice(0, 120);

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** An empty list matches nothing. */
const anyOf = (words: readonly string[], each = (word: string) => word.split(/\s+/).map(escaped).join("\\s+")) => (words.length > 0 ? words.map(each).join("|") : "(?!)");

/** Sent from a plan: it brings its own card. */
const fromPlan = (order: string) => /^Zadanie [^\n:]+: /.test(order);

/** What the agent is told when the order only points at the plan. Ids alone: a title such as "Napraw CI" would read as the owner's consent (`grantsOf`). */
const pickFromPlan = (tasks: readonly TaskCandidate[]) => [
  "Polecenie wskazuje plan projektu, ale nie jedno konkretne zadanie. Ustal je sam, bez pytania właściciela: przeczytaj AGENTS.md projektu, a potem plan i bieżący stan w sejfie. O kolejności decyduje plan. Przy „kontynuuj” najpierw dokończ zadanie, które jest w toku. Jeśli polecenie zawęża obszar albo samo opisuje pracę, trzymaj się go.",
  `Otwarte zadania, których nie robi inna praca: ${tasks.map((t) => t.id).join(", ")}. Zadań z planu spoza tej listy nie bierz. Pomiń te, które czekają na decyzję właściciela albo są zablokowane.`,
  "Zanim zaczniesz, napisz w osobnej linii „Zadanie: <numer>”, a pod nią jednym zdaniem, dlaczego to. Potem wykonaj je w całości według jego opisu w sejfie. Jeśli żadnego nie da się teraz zacząć, niczego nie zmieniaj i napisz dlaczego.",
].join("\n\n");

/** The task the agent says it picked (`pickFromPlan` asks for the line). */
export function pickedTask<T extends { id: string }>(text: string, open: readonly T[]): T | null {
  const said = /^Zadanie:\s*(\S+)/im.exec(text.replace(/[*_`]/g, ""))?.[1]?.replace(/[.,;:]+$/, "").toLowerCase();
  return open.find((t) => t.id.replace(/[*_`]/g, "").toLowerCase() === said) ?? null;
}

/** Which open task an order means, by rules alone (ADR-076): the one it names, any that comes next in the plan, or none. */
export function recognizeTask(order: string, candidates: readonly TaskCandidate[], rules: WorkflowStages["recognize"]): { task: TaskCandidate } | "plan" | null {
  if (candidates.length === 0 || fromPlan(order)) return null;
  // The order starts with the task itself ("UI-70", "Wykonaj zadanie UI-70, ale bez zmian w API"), so a task only mentioned is not one.
  const named = new RegExp(`^(?:(${anyOf(rules.taskWords)})\\s+)?(?:(?:zadanie|zadania|task)\\s+)?([\\p{L}\\p{N}]+(?:[-.][\\p{L}\\p{N}]+)+)(?![\\p{L}\\p{N}-])(.*)$`, "isu");
  const [, verb, id = "", rest = ""] = named.exec(order) ?? [];
  const task = candidates.find((c) => c.id.toLowerCase() === id.toLowerCase());
  // Two tasks in one order, or a sentence about a task, go to the agent as written.
  const another = candidates.some((c) => c !== task && rest.toLowerCase().split(/[^\p{L}\p{N}.-]+/u).some((word) => word.replace(/\.$/, "") === c.id.toLowerCase()));
  if (task && !another && (verb !== undefined || /^[\s.!]*$/.test(rest))) return { task };
  if (id !== "") return null;
  // A few words that only point at the plan and say nothing of their own.
  const next = new RegExp(`(?<!\\p{L})(?:${anyOf(rules.nextPhrases, (phrase) => phrase.split(/\s+/).map(escaped).join("\\p{L}*\\s+"))})`, "iu");
  const goOn = new RegExp(`^(?:${anyOf(rules.continueWords)})(?!\\p{L})`, "iu");
  const vague = order.split(/\s+/).length <= rules.vagueWords && (next.test(order) || goOn.test(order));
  return vague ? "plan" : null;
}

/** The plugins and connectors an order names. */
export function pluginsNamed(order: string, plugins: readonly PluginInfo[]): string[] {
  const words = (text: string) => ` ${text.toLowerCase().split(/[^\p{L}\p{N}_-]+/u).filter(Boolean).join(" ")} `;
  const said = words(order);
  return plugins.filter((p) => said.includes(words(p.name.replace(connectorSuffix, "")))).map((p) => p.key);
}

/** Each stage reads what it needs itself, so a vault or plugin folder that cannot be read costs only that stage. */
export interface PrepareSources { plugins: () => readonly PluginInfo[] | Promise<readonly PluginInfo[]>; tasks: () => Promise<readonly TaskCandidate[]> }

type Problems = string[];
const attempt = async <T>(enabled: boolean, name: string, without: T, problems: Problems, work: () => T | Promise<T>): Promise<T> => {
  if (!enabled) return without;
  try {
    return await work();
  } catch (error) {
    problems.push(tr(`Etap „${name}” nie zadziałał, więc praca idzie bez niego: ${errorMessage(error)}`, `The “${name}” stage did not work, so the task goes on without it: ${errorMessage(error)}`));
    return without;
  }
};
/** Haiku only adds to the rules: whatever goes wrong with it, the work goes on without it. */
const asked = async <T>(problems: Problems, work: () => Promise<T>): Promise<T | null> => {
  try {
    return await work();
  } catch (error) {
    problems.push(tr(`Haiku nie pomógł przy tym poleceniu, więc zdecydowały same reguły: ${errorMessage(error).slice(0, 200)}`, `Haiku could not help with this prompt, so the rules alone decided: ${errorMessage(error).slice(0, 200)}`));
    return null;
  }
};

/** The plugins a task gets: those its text names, and those that Haiku finds it needs. */
export async function choosePlugins(text: string, plugins: PrepareSources["plugins"], stage: WorkflowStages["plugins"], ask: AskHaiku | null): Promise<{ plugins: string[]; problems: string[] }> {
  const problems: Problems = [];
  const known = await attempt<readonly PluginInfo[]>(stage.enabled, tr("Pluginy", "Plugins"), [], problems, plugins);
  const picked = stage.smart && ask && known.length > 0 ? await asked(problems, () => pickPlugins(ask, text, known)) : null;
  return { plugins: [...new Set([...pluginsNamed(text, known), ...(picked ?? [])])], problems };
}

/** What a follow-up needs besides what the run has, and whether it is a job of its own. Only ever adds; the owner decides about the topic. */
export async function readFollowUp(
  text: string, about: Conversation, plugins: PrepareSources["plugins"], stages: Pick<WorkflowStages, "recognize" | "plugins">, haiku: AskHaiku,
): Promise<{ plugins: string[]; newTopic: boolean; problems: string[] }> {
  const problems: Problems = [];
  const topic = stages.recognize.enabled && stages.recognize.smart;
  const known = await attempt<readonly PluginInfo[]>(stages.plugins.enabled, "Pluginy", [], problems, plugins);
  const offered = stages.plugins.smart ? known : [];
  const read = topic || offered.length > 0 ? await asked(problems, () => readMessage(haiku, text, about, offered)) : null;
  return { plugins: [...new Set([...pluginsNamed(text, known), ...(read?.plugins ?? [])])], newTopic: topic && read?.newTopic === true, problems };
}

/**
 * What the app adds to an order before Claude starts, one stage of the workflow after another (ADR-077). A task the order
 * names is found by rules; the rest is read by Haiku when `haiku` is given, and a task it finds always waits for the owner's
 * click (ADR-078). An order that only points at the plan leaves the choice to the agent, which can read the vault (ADR-080).
 * Null when there is nothing to add.
 */
export async function prepareTask(
  prompt: string, sources: PrepareSources, stages: Pick<WorkflowStages, "recognize" | "plugins" | "title">, haiku: AskHaiku | null = null,
): Promise<TaskBrief | null> {
  const order = prompt.trim();
  let ask = haiku;
  const problems: Problems = [];
  const { recognize } = stages;
  const tasks = await attempt(recognize.enabled, tr("Rozpoznanie zadania", "Task recognition"), [], problems, sources.tasks);
  const ruled = recognizeTask(order, tasks, recognize);
  const task = ruled && ruled !== "plan" ? ruled.task : null;
  const leaveToAgent = (plugins: string[]): TaskBrief => ({
    task: null, title: null, prompt: pickFromPlan(tasks), plugins, tasks: [], problems,
    open: tasks.map((t) => ({ id: t.id, title: stages.title.enabled ? taskTitle(t, stages.title) : null })),
  });

  if (haiku && recognize.enabled && recognize.smart && !ruled && !fromPlan(order)) {
    const known = await attempt<readonly PluginInfo[]>(stages.plugins.enabled, "Pluginy", [], problems, sources.plugins);
    const sorted = await asked(problems, () => sortOrder(haiku, order, tasks, stages.plugins.smart ? known : []));
    if (sorted?.kind === "choose" && tasks.length > 0) return leaveToAgent([...new Set([...pluginsNamed(order, known), ...sorted.plugins])]);
    const [meant] = sorted?.tasks ?? [];
    if (meant) {
      const rest = tasks.filter((t) => t !== meant);
      return { task: null, title: null, prompt: null, plugins: [], problems, tasks: offer([meant, ...rest].slice(0, recognize.maxOffered)), guess: { kind: "task", proposed: 1 } };
    }
    if (sorted?.kind === "own") {
      const plugins = [...new Set([...pluginsNamed(order, known), ...sorted.plugins])];
      const title = stages.title.enabled ? sorted.title : null;
      return title || plugins.length > 0 || problems.length > 0 ? { task: null, title, prompt: null, plugins, tasks: [], problems } : null;
    }
    // No usable answer: the rules decide, and the plugins only by name, so that a second question does not double the wait.
    ask = null;
  }

  // Which plugins the task needs is not known before the agent picks it, so only those named in the order.
  if (ruled === "plan") ask = null;
  const chosen = await choosePlugins(task ? `${order}\n\n${task.prompt}` : order, sources.plugins, stages.plugins, ask);
  problems.push(...chosen.problems);
  if (ruled === "plan") return leaveToAgent(chosen.plugins);
  const title = task && (await attempt(stages.title.enabled, tr("Tytuł", "Title"), null, problems, () => taskTitle(task, stages.title)));
  if (!ruled && chosen.plugins.length === 0 && problems.length === 0) return null;
  return { task: task?.id ?? null, title, prompt: task?.prompt ?? null, plugins: chosen.plugins, problems, tasks: [] };
}

const offer = (tasks: readonly TaskCandidate[]) => tasks.map(({ id, title, status }) => ({ id, title: title.slice(0, 200), status: status.slice(0, 60) }));
