import { Icon, type IconName } from "./Icons.tsx";
import { type ReactNode, useEffect, useId, useState, type KeyboardEvent, type ButtonHTMLAttributes } from "react";
import { errorText } from "./texts.ts";

export function Section(
  { title, hint, action, wide, fold, className, children }:
  { title: string; hint?: string; action?: ReactNode; wide?: boolean; fold?: boolean; className?: string; children: ReactNode },
) {
  const id = useId();
  // A folded section keeps its title visible and hides the rest, so rarely used tools do not push the daily view down.
  if (fold) {
    return (
      <section aria-labelledby={id} className={["fold", className].filter(Boolean).join(" ")} data-wide={wide ? "" : undefined}>
        <details>
          <summary id={id}>{title}</summary>
          {hint && <p className="hint">{hint}</p>}
          {children}
        </details>
      </section>
    );
  }
  return (
    <section aria-labelledby={id} className={className} data-wide={wide ? "" : undefined}>
      <header>
        <h2 id={id}>{title}</h2>
        {action}
      </header>
      {hint && <p className="hint">{hint}</p>}
      {children}
    </section>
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

/** Asks again in place before an action that replaces data. */
export function ConfirmButton(props: { label: string; icon?: IconName; confirm: string; disabled?: boolean; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setAsking(false), 6000);
    return () => clearTimeout(timer);
  }, [asking]);
  return (
    <button
      type="button"
      className={asking ? "danger" : props.icon ? "icon-only" : ""}
      aria-label={asking ? undefined : props.icon && props.label}
      title={props.icon && props.label}
      disabled={props.disabled}
      onBlur={() => setAsking(false)}
      onClick={() => {
        setAsking(!asking);
        if (asking) props.onConfirm();
      }}
    >
      {asking ? props.confirm : props.icon ? <Icon name={props.icon} /> : props.label}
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
