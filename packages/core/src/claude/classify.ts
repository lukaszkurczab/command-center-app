import { followUpSchema, jsonSchemaOf, pickedPluginsSchema, sortedOrderSchema } from "@command-center/contracts";
import type { ClassifyRequest } from "../ports.ts";

export interface PluginInfo { key: string; name: string; description: string }
/** Told apart from a plugin of the same name. */
export const connectorSuffix = " (connector)";
/** An open task of the project's vault; `prompt` is what the agent is given when the task is chosen. */
export interface TaskCandidate { id: string; title: string; status: string; prompt: string }

/** Sends one short question to Haiku; rejects when no answer came in time. */
export type AskHaiku = (request: ClassifyRequest) => Promise<unknown>;

/** The start of an order or a card says what it is about; the whole text still goes to the Claude that does the work. */
const maxText = 6_000;
const maxProposed = 5;

const pluginRule = "names from the plugin list that this job clearly needs, judged by what the job touches (mobile app, web, backend, notes). All that it needs, but usually none: each one costs context. A name with \"(connector)\" gives live access to that outside service: only when the job needs data or actions there.";
const orderRules = `You sort one order that the owner of a software project typed into a work app. You do not carry it out and do not answer it. Orders are mostly Polish, often short, with typos and missing diacritics.

kind:
- "task": the order means exactly one open task from the list, by its id (also misspelled, "ui70") or by what it is about.
- "choose": the order points at the plan without saying which task: continue, next, something from an area; or it names several tasks to do.
- "own": a job of its own that the list does not contain, or a question. A job that only sounds similar to a task is "own". So is an order to update the plan or a task's status.
tasks: ids from the list only. For "task" the one id. For "choose" up to 5 ids that fit the order, best first: when it says continue, started tasks ("w toku") first; when it says next, tasks ready to start first; when it names an area, only tasks of that area. For "own" empty.
title: what will be done, in Polish, 3 to 6 words, no id and no full stop.
plugins: ${pluginRule}`;
const cardRules = `You choose tools for one job in a software project. You do not carry it out and do not answer it.
plugins: ${pluginRule}`;
const followUpRules = `The owner of a software project works with a coding agent in one conversation. You read the owner's newest message before the agent does. You do not carry it out and do not answer it. Messages are mostly Polish, often short, with typos and missing diacritics.

plugins: ${pluginRule} Read a short answer ("tak", "zrób to") together with what the agent said last.
newTopic: true only when the message starts a different job that needs nothing from this conversation, so that a fresh one would do it as well and cheaper. An answer, a question about the work, a correction, a next step, testing, committing or anything else on the same feature or files is false. When in doubt, false.`;

const pluginList = (plugins: readonly PluginInfo[]) => `<plugins>\n${plugins.map((p) => `${p.name} | ${p.description.slice(0, 160)}`).join("\n")}\n</plugins>`;
/** Only plugins from the list, as keys; the model may answer with anything. */
const keysOf = (names: readonly string[], plugins: readonly PluginInfo[]) =>
  [...new Set(names.flatMap((name) => plugins.find((p) => p.name.toLowerCase() === name.trim().toLowerCase())?.key ?? []))];

export async function sortOrder(ask: AskHaiku, order: string, tasks: readonly TaskCandidate[], plugins: readonly PluginInfo[]) {
  const list = tasks.map((t) => `${t.id} | ${t.title.slice(0, 200)} | ${t.status.slice(0, 60)}`).join("\n");
  const answer = sortedOrderSchema.parse(await ask({
    system: orderRules, schema: jsonSchemaOf(sortedOrderSchema),
    prompt: `<open_tasks>\n${list}\n</open_tasks>\n${pluginList(plugins)}\n<order>\n${order.slice(0, maxText)}\n</order>`,
  }));
  const ids = [...new Set(answer.tasks.map((id) => id.trim().toLowerCase()))];
  return {
    kind: answer.kind, title: answer.title.replace(/\s+/g, " ").trim().slice(0, 120) || null, plugins: keysOf(answer.plugins, plugins),
    tasks: answer.kind === "own" ? [] : ids.flatMap((id) => tasks.find((t) => t.id.toLowerCase() === id) ?? []).slice(0, maxProposed),
  };
}

export async function pickPlugins(ask: AskHaiku, text: string, plugins: readonly PluginInfo[]): Promise<string[]> {
  const answer = await ask({ system: cardRules, schema: jsonSchemaOf(pickedPluginsSchema), prompt: `${pluginList(plugins)}\n<job>\n${text.slice(0, maxText)}\n</job>` });
  return keysOf(pickedPluginsSchema.parse(answer).plugins, plugins);
}

/** What the run is about so far: the first order and the end of the conversation. */
export interface Conversation { order: string; recent: readonly { from: "owner" | "agent"; text: string }[]; given: readonly string[] }

export async function readMessage(ask: AskHaiku, text: string, { order, recent, given }: Conversation, plugins: readonly PluginInfo[]): Promise<{ plugins: string[]; newTopic: boolean }> {
  const said = recent.map((m) => `[${m.from}] ${m.text}`).join("\n\n");
  const has = plugins.filter((p) => given.includes(p.key)).map((p) => p.name).join(", ") || "none";
  const answer = followUpSchema.parse(await ask({
    system: followUpRules, schema: jsonSchemaOf(followUpSchema),
    prompt: `${pluginList(plugins.filter((p) => !given.includes(p.key)))}\nThe agent already has: ${has}\n<first_order>\n${order.slice(0, 2_000)}\n</first_order>\n<conversation>\n${said}\n</conversation>\n<newest_message>\n${text.slice(0, maxText)}\n</newest_message>`,
  }));
  return { plugins: keysOf(answer.plugins, plugins), newTopic: answer.newTopic };
}
