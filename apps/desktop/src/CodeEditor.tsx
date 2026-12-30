import { tr } from "@command-center/contracts";
import { javascript } from "@codemirror/lang-javascript";
import { oneDark } from "@codemirror/theme-one-dark";
import { indentWithTab } from "@codemirror/commands";
import { keymap } from "@codemirror/view";
import { basicSetup, EditorView } from "codemirror";
import { useEffect, useRef } from "react";

/** CodeMirror for one JavaScript solution. `id` changes replace the text; typing only reports it. ⌘↵ runs the tests. */
export function CodeEditor({ id, value, onChange, onRun }: { id: string; value: string; onChange: (code: string) => void; onRun: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ onChange, onRun });
  latest.current = { onChange, onRun };
  useEffect(() => {
    const view = new EditorView({
      doc: value,
      parent: host.current!,
      extensions: [
        keymap.of([{ key: "Mod-Enter", run: () => { latest.current.onRun(); return true; } }, indentWithTab]),
        basicSetup, javascript(), oneDark,
        EditorView.contentAttributes.of({ "aria-label": tr("Rozwiązanie", "Solution") }),
        EditorView.updateListener.of((update) => { if (update.docChanged) latest.current.onChange(update.state.doc.toString()); }),
      ],
    });
    return () => view.destroy();
  }, [id]);
  return <div ref={host} className="code-editor" />;
}
