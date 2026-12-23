/** A Polish voice spells English words letter by letter, so they are written the way they sound. */
const sounds: Record<string, string> = {
  knowledge: "noledż", command: "komand", center: "senter", worktree: "łorktri", commit: "komit", merge: "merdż",
  push: "pusz", pull: "pul", branch: "brancz", build: "bild", review: "riwju", deploy: "diploj",
  runtime: "rantajm", backend: "bekend", frontend: "frontend", dashboard: "daszbord", workflow: "łorkfloł", plugin: "plagin",
  token: "tołken", update: "apdejt", release: "rilis", cache: "kesz", queue: "kju", skill: "skil",
  file: "fajl", hash: "hesz", resolver: "rizolwer", fixture: "fiksczer", require: "rikłajer", exact: "igzakt",
  only: "onli", content: "kontent", practice: "praktis", feedback: "fidbek", progress: "progres", round: "raund",
  recovery: "rikaweri", evidence: "ewidens", coding: "kołding", today: "tudej", track: "trak", option: "opszyn",
  source: "sors", application: "aplikejszyn", hard: "hard", active: "aktiw", interview: "interwju", key: "ki",
  binary: "bajneri", explicit: "eksplisyt", lifecycle: "lajfsajkl", challenge: "czelindż", completion: "komplyszyn", profile: "prołfajl",
  private: "prajwyt", algorithms: "algorytms", retry: "ritraj", question: "kłeszczyn", tree: "tri", durable: "djurabl",
  response: "rispons", request: "rikłest", provider: "prowajder", privacy: "prajwasi", activity: "aktiwiti", pending: "pending",
  artifact: "artifakt", primary: "prajmery", history: "histori", approach: "aprołcz", navigation: "nawigejszyn", fence: "fens",
  contract: "kontrakt", production: "prodakszyn", access: "akses", screen: "skrin", title: "tajtl", snapshot: "snapszot",
  due: "dju", choice: "czojs", exam: "egzam", search: "sercz", lock: "lok", module: "modjul",
  locale: "lokal", simulation: "symjulejszyn", receipt: "risit", language: "lengłydż", package: "pakidż", device: "diwajs",
  preview: "priwju", event: "iwent", workspace: "łorkspejs", edge: "edż", check: "czek", required: "rikłajerd",
  checkpoint: "czekpojnt", secondary: "sekenderi", index: "indeks", bound: "baund", stale: "stejl", proof: "pruf",
  fresh: "fresz", briefing: "brifing", find: "fajnd", free: "fri", playwright: "plejrajt", sidecar: "sajdkar",
  sandbox: "sandboks", storage: "storydż", shared: "szerd", learning: "lerning", action: "akszyn", missing: "mysyng",
  once: "łans", setup: "setap", login: "login", logout: "logaut", feature: "ficzer", issue: "iszju",
  state: "stejt", default: "difolt", settings: "setings", schema: "skima", type: "tajp", debug: "dibag",
  timeout: "tajmaut", webhook: "łebhuk", pipeline: "pajplajn", job: "dżob", jobs: "dżobs", run: "ran",
  runs: "rans", gate: "gejt", guard: "gard", health: "helf", Claude: "Klod", Qwen: "Kłen",
  Whisper: "Łisper", Codex: "Kodeks", Fable: "Fejbl", GitHub: "githab", Google: "gugl", Apple: "epl",
  iPhone: "ajfon", Firebase: "fajerbejs", README: "ridmi", AGENTS: "ejdżents", React: "riakt", Expo: "ekspo",
  Native: "nejtiw", JavaScript: "dżawaskrypt", TypeScript: "tajpskrypt", SQLite: "es kju lajt", LeetCode: "litkołd", MVP: "em wi pi",
  CLI: "si el aj", API: "a pe i", UI: "ju aj", UX: "ju iks", PR: "pi ar", CI: "si aj",
  SDK: "es de ka", JSON: "dżejson", APK: "a pe ka", EAS: "ijes", AWS: "a wu es", GCP: "dżi si pi",
  iOS: "ajos", AI: "ej aj", ID: "aj di",
};
/** Whole words, also with a Polish ending ("commitów", "worktree'a"), which is kept. */
const english = new RegExp(`(?<![\\p{L}])(${Object.keys(sounds).join("|")})(?=(?:['’]?(?:a|u|y|e|ie|em|ów|owi|ami|ach))?(?![\\p{L}]))`, "giu");
/** Borrowed verbs take Polish prefixes and endings ("zacommitowałem", "zmergować"), so these stems are replaced inside any word. */
const stems: Record<string, string> = {
  commit: "komit", merg: "merdż", push: "pusz", deploy: "diploj", build: "bild", review: "riwju",
  update: "apdejt", branch: "brancz", release: "rilis", cache: "kesz", debug: "dibag",
};
const inside = new RegExp(Object.keys(stems).join("|"), "giu");
const polish = (text: string) =>
  text
    .replace(english, (word) => sounds[Object.keys(sounds).find((k) => k.toLowerCase() === word.toLowerCase())!]!)
    .replace(inside, (stem) => stems[stem.toLowerCase()]!);

/** Markdown read aloud word for word is noise: code is skipped, marks and addresses dropped. */
export const spoken = (markdown: string) => polish(
  markdown.replace(/```[\s\S]*?```/g, " (kod) ").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/https?:\/\/\S+/g, "").replace(/[`*#>|]/g, "").trim());

export const rate = 16_000;

/** 16 kHz mono 16-bit, the only form whisper.cpp reads. */
export function toWav(samples: Float32Array): Uint8Array {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const tag = (at: number, text: string) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  tag(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); tag(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); tag(36, "data"); view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return new Uint8Array(view.buffer);
}

/**
 * Decides from the volume when the speaker has finished: a pause after speech is "done", no speech at all is "nothing".
 * shortcut: fixed thresholds; make them adapt to the room if it cuts off or never stops.
 */
export function endpointer(start: number): (rms: number, now: number) => "listen" | "done" | "nothing" {
  let spokeAt: number | null = null;
  return (rms, now) => {
    if (rms > 0.04 || (spokeAt !== null && rms > 0.02)) spokeAt = now;
    if (spokeAt === null) return now - start > 15_000 ? "nothing" : "listen";
    return now - spokeAt > 1_800 ? "done" : "listen";
  };
}
