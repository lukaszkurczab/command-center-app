export const languages = ["pl", "en"] as const;
export type Language = (typeof languages)[number];

let current: Language = "pl";
/** The window and the runtime each set it once at the start; the runtime also when the setting changes. */
export const setLanguage = (language: Language): void => { current = language; };
export const language = (): Language => current;

/** A text of the app in both languages. Both are required, so a missing translation does not compile. */
export const tr = (pl: string, en: string): string => (current === "en" ? en : pl);

/** British English: like the Polish one it has a 24-hour clock, the day before the month and Monday first. */
export const locale = (): string => (current === "en" ? "en-GB" : "pl-PL");
