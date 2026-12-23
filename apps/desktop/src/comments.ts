export interface LineComment { path: string; line: number; old: boolean; text: string; comment: string }

/** One follow-up out of all the comments: where, what the line says and what to do about it. */
export const commentsPrompt = (comments: readonly LineComment[]): string =>
  ["Popraw według komentarzy do zmian:", ...comments.map((c) => `- ${c.path}:${c.line}${c.old ? " (wiersz usunięty, numer sprzed zmian)" : ""}\n  Wiersz: ${c.text.trim().slice(0, 300)}\n  Komentarz: ${c.comment.trim()}`)].join("\n");
