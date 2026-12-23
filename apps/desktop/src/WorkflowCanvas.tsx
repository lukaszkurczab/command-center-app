import type { StageId } from "@command-center/contracts";
import { Canvas } from "./Canvas.tsx";
import { Icon, type IconName } from "./Icons.tsx";

export type NodeId = StageId | "order" | "choose" | "claude" | "merge" | "waiting";
/** `off`: the step is skipped with the current settings. */
export interface NodeView { note: string; off?: boolean; changed?: boolean; tone?: "wait" | "bad" }
interface Node { name: string; icon: IconName; by: "you" | "app" | "claude"; kind?: "agent" | "part"; /** Middle of the tile, and its top. */ x: number; y: number }

/** The order of steps is fixed in the runtime (ADR-077), so their places are too. */
export const nodes: Record<NodeId, Node> = {
  order: { name: "Twoje polecenie", icon: "send", by: "you", x: 80, y: 150 },
  recognize: { name: "Rozpoznanie zadania", icon: "search", by: "app", x: 235, y: 150 },
  choose: { name: "Potwierdzenie", icon: "list", by: "you", x: 415, y: 16 },
  title: { name: "Tytuł", icon: "tag", by: "app", x: 560, y: 150 },
  claude: { name: "Claude pracuje", icon: "claude", by: "claude", kind: "agent", x: 770, y: 150 },
  model: { name: "Model", icon: "jobs", by: "app", kind: "part", x: 646, y: 350 },
  instructions: { name: "Instrukcje", icon: "knowledge", by: "app", kind: "part", x: 770, y: 350 },
  plugins: { name: "Pluginy i łączniki", icon: "plugin", by: "app", kind: "part", x: 894, y: 350 },
  check: { name: "Sprawdzenie wyniku", icon: "check", by: "app", x: 980, y: 150 },
  merge: { name: "Scalenie", icon: "merge", by: "app", x: 1200, y: 60 },
  waiting: { name: "Czeka na Ciebie", icon: "pause", by: "you", x: 1200, y: 250 },
};
const size = { width: 1274, height: 480 };
const halfWidth = { step: 70, agent: 100, part: 58 };

/** Connections; `needs` lists the steps that must be on for a run to go this way. */
const edges: { d: string; needs?: NodeId[]; part?: boolean; when?: { text: string; x: number; y: number } }[] = [
  { d: "M128 198H181" },
  { d: "M283 174C330 174 305 64 361 64", needs: ["choose"], when: { text: "zgadnięte", x: 318, y: 118 } },
  { d: "M463 64C510 64 465 186 506 186", needs: ["choose"] },
  { d: "M283 198H506", needs: ["recognize"], when: { text: "znane zadanie", x: 394, y: 198 } },
  { d: "M283 222C325 222 295 322 345 322H575C635 322 600 222 664 222", when: { text: "zwykłe polecenie", x: 450, y: 322 } },
  { d: "M608 198H664", needs: ["recognize"] },
  { d: "M870 198H926" },
  { d: "M1028 186C1090 186 1085 108 1146 108" },
  { d: "M1028 210C1090 210 1085 298 1146 298", needs: ["check"], when: { text: "są braki", x: 1098, y: 258 } },
  { d: "M710 246C710 300 646 290 646 350", needs: ["model"], part: true },
  { d: "M770 246V350", needs: ["instructions"], part: true },
  { d: "M830 246C830 300 894 290 894 350", needs: ["plugins"], part: true },
];

export function WorkflowCanvas({ views, selected, panelOpen, onSelect }: { views: Record<NodeId, NodeView>; selected: NodeId | null; panelOpen: boolean; onSelect: (id: NodeId) => void }) {
  return (
    <Canvas size={size} selected={selected && `wf-${selected}`} panelOpen={panelOpen} legend={<><span data-by="you">Ty</span><span data-by="app">aplikacja</span><span data-by="claude">Claude</span></>}>
      <svg width={size.width} height={size.height} aria-hidden="true">
        <defs><marker id="wf-tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path className="wf-tip" d="M0 0L8 4L0 8z" /></marker></defs>
        {edges.map(({ d, needs, part }) => <path key={d} className="wf-edge" d={d} data-part={part ? "" : undefined} data-off={needs?.some((id) => views[id].off) ? "" : undefined} markerEnd={part ? undefined : "url(#wf-tip)"} />)}
      </svg>
      {edges.map(({ when, needs }) => when && <span key={when.text} className="wf-when" data-off={needs?.some((id) => views[id].off) ? "" : undefined} style={{ left: when.x, top: when.y }}>{when.text}</span>)}
      {(Object.keys(nodes) as NodeId[]).map((id) => {
        const { name, icon, by, kind, x, y } = nodes[id];
        const { note, off, changed, tone } = views[id];
        const caption = (
          <>
            <span className="wf-name">{name}</span>
            <span className="wf-note" data-tone={tone}>{off && !tone ? "pomijane" : note}</span>
            {changed && <span className="wf-note" data-tone="changed">zmienione</span>}
          </>
        );
        return (
          <button key={id} id={`wf-${id}`} type="button" className="wf-node" data-by={by} data-kind={kind} data-off={off ? "" : undefined} aria-pressed={selected === id} style={{ left: x - halfWidth[kind ?? "step"], top: y }} onClick={() => onSelect(id)}>
            <span className="wf-tile"><Icon name={icon} />{kind === "agent" && <span>{caption}</span>}</span>
            {kind !== "agent" && caption}
          </button>
        );
      })}
    </Canvas>
  );
}
