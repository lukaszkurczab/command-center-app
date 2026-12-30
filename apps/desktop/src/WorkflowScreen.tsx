import { Fragment, type ReactNode } from "react";
import { type Mood, Scene } from "./ui.tsx";

/** One view of the Workflow screen: its bar, the one thing in front, facts on glass, and the drawing with all the room that is left. `id` keeps the pictures of the two mounted views apart. */
export function WorkflowScreen({ id, mood, bar, lead, facts, children }: { id: string; mood: Mood; bar: ReactNode; lead: ReactNode; facts?: ReactNode; children?: ReactNode }) {
  return (
    <div className="screen wf" data-mood={mood}>
      <Scene><Terraces id={id} /></Scene>
      <div className="wf-bar">{bar}</div>
      <header className="wf-head"><div className="lead">{lead}</div>{facts}</header>
      <div className="wf-body">{children}</div>
    </div>
  );
}

const terraces = [
  { rim: "M600 214 H880 C940 214 930 140 990 136 H1130 C1190 132 1180 66 1240 62 C1360 54 1480 60 1700 54", top: 54, light: 0.5, blur: 8 },
  { rim: "M700 300 H1000 C1060 300 1050 228 1110 224 H1250 C1310 220 1300 152 1360 148 C1450 142 1560 146 1700 142", top: 142, light: 0.6, blur: 4 },
  { rim: "M860 380 H1130 C1190 380 1180 310 1240 306 H1370 C1430 302 1420 238 1480 234 C1540 230 1620 232 1700 230", top: 230, light: 0.6, blur: 3 },
];
/** Work goes down from stage to stage: broad steps, one flight behind another, lit from above. */
function Terraces({ id }: { id: string }) {
  return (
    <>
      <defs>
        <radialGradient id={`terrace-sky-${id}`} cx="1420" cy="20" r="560" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity="0.55" /><stop offset="0.45" stopColor="currentColor" stopOpacity="0.15" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></radialGradient>
        {terraces.map(({ top, light, blur }, i) => (
          <Fragment key={blur}>
            <linearGradient id={`terrace-${id}-${i}`} x1="0" y1={top} x2="0" y2={top + 240} gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity={light} /><stop offset="0.3" stopColor="currentColor" stopOpacity={light / 2.5} /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></linearGradient>
            <filter id={`terrace-blur-${id}-${i}`} x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation={blur} /></filter>
          </Fragment>
        ))}
      </defs>
      <rect width="1600" height="480" fill={`url(#terrace-sky-${id})`} />
      {terraces.map(({ rim, blur }, i) => (
        <g key={blur} filter={`url(#terrace-blur-${id}-${i})`}>
          <path d={`${rim} V560 H620 Z`} fill="#0a1230" fillOpacity="0.7" />
          <path d={`${rim} V560 H620 Z`} fill={`url(#terrace-${id}-${i})`} />
        </g>
      ))}
    </>
  );
}
