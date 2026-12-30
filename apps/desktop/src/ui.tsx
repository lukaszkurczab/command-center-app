import { tr } from "@command-center/contracts";
import { Icon, type IconName } from "./Icons.tsx";
import { type ReactNode, useEffect, useId, useState, type KeyboardEvent, type ButtonHTMLAttributes } from "react";
import { errorText, runStages } from "./texts.ts";

export function Section(
  { title, hint, action, fold, className, children }:
  { title: string; hint?: string; action?: ReactNode; fold?: boolean; className?: string; children: ReactNode },
) {
  const id = useId();
  // A folded section keeps its title visible and hides the rest, so rarely used tools do not push the daily view down.
  if (fold) {
    return (
      <section aria-labelledby={id} className={["fold", className].filter(Boolean).join(" ")}>
        <details>
          <summary id={id}>{title}</summary>
          {hint && <p className="hint">{hint}</p>}
          {children}
        </details>
      </section>
    );
  }
  return (
    <section aria-labelledby={id} className={className}>
      <header>
        <h2 id={id}>{title}</h2>
        {action}
      </header>
      {hint && <p className="hint">{hint}</p>}
      {children}
    </section>
  );
}

/** What the light of a screen says: something waits for the owner, Claude is working, or all is quiet. */
export type Mood = "wait" | "live" | "calm";

/**
 * A screen under a full-bleed picture. The mood sets `--light`, which colours the picture and the light around it.
 * `scene` is SVG content on a 1600 × 480 canvas; a narrow window cuts its left side, which lies under the text anyway.
 */
export function Screen({ mood, scene, children }: { mood: Mood; scene: ReactNode; children: ReactNode }) {
  return (
    <div className="screen" data-mood={mood}>
      <Scene>{scene}</Scene>
      <div className="screen-body">{children}</div>
    </div>
  );
}

/** The picture on its own, for a screen that lays out its own body (Work). */
export const Scene = ({ children }: { children: ReactNode }) => <svg className="scene" viewBox="0 0 1600 480" preserveAspectRatio="xMaxYMin slice" aria-hidden="true">{children}</svg>;

const stageText = { done: tr("zrobione", "done"), now: tr("trwa", "in progress"), wait: tr("czeka na Ciebie", "waiting for you"), bad: "problem", todo: tr("przed nami", "ahead") } as const;
/** How far a run has got, as a line of steps. */
export function RunStages({ run }: { run: Parameters<typeof runStages>[0] }) {
  return (
    <ol className="run-stages" aria-label={tr("Etapy pracy", "Stages of the task")}>
      {runStages(run).map((s) => <li key={s.label} data-state={s.state} title={`${s.label}: ${stageText[s.state]}`}>{s.label}</li>)}
    </ol>
  );
}

/** A labelled control. The hint stays outside the label, so screen readers do not read it as the name. */
export function Field({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div>
      <label>{label}{children}</label>
      <p className="hint">{hint}</p>
    </div>
  );
}

/** Runs an action, blocks repeated clicks and keeps the last error next to the control that caused it. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export function ErrorLine({ text }: { text: string | null }) {
  return <div role="alert">{text && <p className="error">{text}</p>}</div>;
}

/** Asks again in place before an action that replaces data. An icon stands for the label unless the button is `named`. */
export function ConfirmButton(props: { label: string; icon?: IconName; named?: boolean; confirm: string; disabled?: boolean; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setAsking(false), 6000);
    return () => clearTimeout(timer);
  }, [asking]);
  return (
    <button
      type="button"
      className={asking ? "danger" : props.icon && !props.named ? "icon-only" : ""}
      aria-label={asking ? undefined : props.icon && props.label}
      title={props.icon && props.label}
      disabled={props.disabled}
      onBlur={() => setAsking(false)}
      onClick={() => {
        setAsking(!asking);
        if (asking) props.onConfirm();
      }}
    >
      {asking ? props.confirm : props.icon ? <><Icon name={props.icon} />{props.named && props.label}</> : props.label}
    </button>
  );
}

/** In a box that sends: Enter sends the form, Shift+Enter is a new line. A letter still being composed is left alone. */
export function sendOnEnter(event: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) {
  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
  event.preventDefault();
  const form = event.currentTarget.form;
  // `requestSubmit` ignores a disabled button: nothing to send, or already sending.
  if (form && !form.querySelector("button[type=submit]:disabled")) form.requestSubmit();
}

/** A button that shows only an icon; its name is what a screen reader reads and the pointer shows. */
export function IconButton({ icon, label, className, title, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string }) {
  return <button type="button" {...rest} className={`icon-only${className ? ` ${className}` : ""}`} aria-label={label} title={title ?? label}><Icon name={icon} /></button>;
}
