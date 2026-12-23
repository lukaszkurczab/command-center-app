import type { Connector } from "../ports.ts";
import { connectorSuffix, type PluginInfo } from "./classify.ts";

const prefix = "connector:";
const keyOf = ({ name }: Connector) => `${prefix}${name}`;
// The way Claude Code itself spells names in `mcp__server__tool`.
const plain = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, "_");
/** The prefix keeps a connector from taking the name of the app's own tools. */
export const connectorServer = ({ name }: Connector): string => `account_${plain(name)}`;

/** Connectors in the same list as plugins, so a task is given both in one way. */
export const connectorsAsPlugins = (connectors: readonly Connector[]): PluginInfo[] =>
  connectors.map((c) => ({ key: keyOf(c), name: `${c.name}${connectorSuffix}`, description: `Tools: ${c.tools.map((t) => t.name).join(", ")}` }));

export const connectorsGiven = (keys: readonly string[], connectors: readonly Connector[]): Connector[] => connectors.filter((c) => keys.includes(keyOf(c)));
/** Names of the connectors a run counts on that it cannot have now. */
export const connectorsMissing = (keys: readonly string[], given: readonly Connector[]): string[] =>
  keys.filter((key) => key.startsWith(prefix) && !given.some((c) => keyOf(c) === key)).map((key) => key.slice(prefix.length));

export interface ConnectorTool { connector: string; tool: string; readOnly: boolean }
/** Every tool a run may call through its connectors, by the name the policy sees. */
export const connectorTools = (connectors: readonly Connector[]): Map<string, ConnectorTool> =>
  new Map(connectors.flatMap((c) => c.tools.map((t) => [`mcp__${connectorServer(c)}__${plain(t.name)}`, { connector: c.name, tool: t.name, readOnly: t.readOnly }] as const)));
