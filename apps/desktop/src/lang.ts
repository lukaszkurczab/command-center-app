import { type Language, setLanguage } from "@command-center/contracts";

const key = "language";

// Imported before everything else: other modules make their texts as they load. The setting itself comes from the
// runtime later, so the window starts in the language it had last time.
const saved: Language = localStorage.getItem(key) === "en" ? "en" : "pl";
setLanguage(saved);
document.documentElement.lang = saved;

/** Shows the whole window in the stored language; a reload, because texts are made once, as modules load. */
export function showLanguage(language: Language): void {
  if (language === saved) return;
  localStorage.setItem(key, language);
  // Without storage the reload would start in the old language again, and repeat for ever.
  if (localStorage.getItem(key) === language) window.location.reload();
}
