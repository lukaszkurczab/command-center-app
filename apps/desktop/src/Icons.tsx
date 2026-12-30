import type { ReactNode } from "react";

export type IconName = "bell" | "trash" | "today" | "work" | "jobs" | "settings" | "projects" | "plan" | "knowledge" | "workflow" | "learn" | "automations" | "home" | "link" | "search" | "menu" | "list" | "details"
  | "mic" | "stop" | "send" | "talk" | "speaker" | "play" | "next" | "plus" | "close" | "pause" | "refresh" | "merge" | "upload" | "check" | "columns" | "rows" | "back" | "forward" | "fold" | "unfold" | "plugin" | "tag" | "claude" | "more" | "dots" | "question" | "alert" | "file" | "edit" | "mail" | "reply" | "archive" | "chart" | "copy";

const shapes: Record<IconName, ReactNode> = {
  bell: <><path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z" /><path d="M10 21h4" /></>,
  today: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
  work: <><path d="M4 6l5 5-5 5" /><path d="M12 18h8" /></>,
  jobs: <><rect x="6" y="6" width="12" height="12" rx="2" /><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" /></>,
  settings: <><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></>,
  projects: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  plan: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>,
  workflow: <><circle cx="6" cy="5" r="2.5" /><circle cx="18" cy="12" r="2.5" /><circle cx="6" cy="19" r="2.5" /><path d="M8.5 5H12a3 3 0 0 1 3 3v1M8.5 19H12a3 3 0 0 0 3-3v-1" /></>,
  learn: <><path d="M3 8l9-4 9 4-9 4z" /><path d="M7 10v5c3 2.5 7 2.5 10 0v-5" /></>,
  knowledge: <><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" /><path d="M4 19V5" /></>,
  automations: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  home: <path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z" />,
  link: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>,
  menu: <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" /></>,
  list: <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />,
  details: <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M15 4v16" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></>,
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  send: <path d="M12 19V5M5 12l7-7 7 7" />,
  talk: <path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4" />,
  speaker: <><path d="M4 9v6h4l5 4V5L8 9z" /><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" /></>,
  play: <path d="M7 5l12 7-12 7z" />,
  next: <><path d="M5 5l9 7-9 7z" /><path d="M18 5v14" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />,
  pause: <path d="M9 5v14M15 5v14" />,
  refresh: <><path d="M20 12a8 8 0 1 1-2.5-5.8" /><path d="M20 4v5h-5" /></>,
  merge: <><circle cx="7" cy="6" r="2" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="15" r="2" /><path d="M7 8v8M7 8c0 5 4 7 8 7" /></>,
  upload: <><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 20h16" /></>,
  check: <path d="M5 13l4 4L19 7" />,
  columns: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M12 4v16" /></>,
  rows: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 9h10M7 15h10" /></>,
  back: <path d="M15 6l-6 6 6 6" />,
  forward: <path d="M9 6l6 6-6 6" />,
  fold: <path d="M7 4l5 5 5-5M7 20l5-5 5 5" />,
  unfold: <path d="M7 9l5-5 5 5M7 15l5 5 5-5" />,
  plugin: <><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0z" /><path d="M12 17v4" /></>,
  tag: <><path d="M4 4h8l8 8-8 8-8-8z" /><path d="M8.5 8.5h.01" /></>,
  claude: <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4" />,
  more: <path d="M5 6l6 6-6 6M13 6l6 6-6 6" />,
  dots: <><circle cx="5" cy="12" r="1.5" fill="currentColor" /><circle cx="12" cy="12" r="1.5" fill="currentColor" /><circle cx="19" cy="12" r="1.5" fill="currentColor" /></>,
  question: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.8M12 17h.01" /></>,
  file: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /></>,
  edit: <><path d="M4 20l1-4L16 5l3 3L8 19z" /><path d="M14 7l3 3" /></>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 8l9 6 9-6" /></>,
  reply: <path d="M10 7l-5 5 5 5M5 12h9a5 5 0 0 1 5 5v1" />,
  archive: <><rect x="3" y="4" width="18" height="5" rx="1" /><path d="M5 9v11h14V9M10 13h4" /></>,
  copy: <><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M16 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2" /></>,
  chart: <path d="M3 20h18M6 20v-6M11 20V5M16 20v-9M21 20v-4" />,
  alert: <><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17h.01" /></>,
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {shapes[name]}
    </svg>
  );
}
