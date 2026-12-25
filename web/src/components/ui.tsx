import { type ReactNode, useCallback, useEffect, useState } from "react";

import { explorerTx } from "../config";
import { errorMessage } from "../format";
import { Purl } from "../landing/Art";
import { MeshLand } from "../landing/MeshLand";
import { Icon } from "./icons";

export function Panel({
  title,
  subtitle,
  actions,
  children,
  className = "",
}: {
  title?: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel ${className}`}>
      {title ? (
        <header className="panel-head">
          <div>
            <h2>{title}</h2>
            {subtitle ? <p className="muted">{subtitle}</p> : null}
          </div>
          {actions ? <div className="panel-actions">{actions}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle: string; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        <p className="muted">{subtitle}</p>
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}

/** A page with nothing in it yet: says why, and what to do next. */
export function EmptyScene({ title, text, holdsKey, children }: { title: string; text: string; holdsKey?: boolean; children: ReactNode }) {
  return (
    <section className="scene">
      <MeshLand horizon={0.42} coins="sides" />
      <Purl mood="happy" holdsKey={holdsKey} className="scene-face" />
      <h2>{title}</h2>
      <p>{text}</p>
      <div className="scene-actions">{children}</div>
    </section>
  );
}

/** The panel never scrolls itself, only its body: a scrollbar on the panel would square off its round corners. */
export function Modal({ title, onClose, children, footer, wide = false }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className={wide ? "modal wide" : "modal"} role="dialog" aria-modal aria-label={title}>
        <header className="modal-head">
          <h2>{title}</h2>
          <button className="icon-button" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer ? <footer className="modal-foot">{footer}</footer> : null}
      </div>
    </div>
  );
}

export type Notice = { kind: "ok" | "error" | "info"; text: string; signature?: string };
type Toast = Notice & { id: number };

let toastId = 0;

const TOAST_MS = { ok: 7_000, info: 7_000, error: 9_000 };

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => setToasts((current) => current.filter((toast) => toast.id !== id)), []);
  // The same message again replaces the old toast instead of piling up under it.
  const notify = useCallback(
    (notice: Notice) =>
      setToasts((current) => [...current.filter((toast) => toast.text !== notice.text || toast.signature !== notice.signature).slice(-2), { ...notice, id: ++toastId }]),
    [],
  );
  return { toasts, notify, dismiss };
}

/** Closes itself; the countdown waits while someone is reading it with the pointer or keyboard on it. */
function ToastCard({ toast, dismiss }: { toast: Toast; dismiss: (id: number) => void }) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => dismiss(toast.id), TOAST_MS[toast.kind]);
    return () => clearTimeout(timer);
  }, [held, toast.id, toast.kind, dismiss]);
  return (
    <div
      className={`toast toast-${toast.kind}`}
      onPointerEnter={(event) => event.pointerType === "mouse" && setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span className="toast-dot" />
      <div className="toast-body">
        <span>{toast.text}</span>
        {toast.signature ? (
          <a href={explorerTx(toast.signature)} target="_blank" rel="noreferrer">
            View transaction <Icon name="external" size={13} />
          </a>
        ) : null}
      </div>
      <button className="icon-button" onClick={() => dismiss(toast.id)} aria-label="Dismiss">
        <Icon name="close" size={15} />
      </button>
    </div>
  );
}

export function Toasts({ toasts, dismiss }: { toasts: Toast[]; dismiss: (id: number) => void }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} dismiss={dismiss} />
      ))}
    </div>
  );
}

/** Runs an async action with a busy flag and turns the outcome into a toast. */
export function useRunner(notify: (notice: Notice) => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(
    async <T,>(label: string, action: () => Promise<T>, success?: (value: T) => Notice | null) => {
      setBusy(label);
      try {
        const value = await action();
        const notice = success?.(value);
        if (notice) notify(notice);
        return value;
      } catch (error) {
        notify({ kind: "error", text: errorMessage(error) });
        return undefined;
      } finally {
        setBusy(null);
      }
    },
    [notify],
  );
  return { busy, run };
}

export function CopyButton({ text, label = "Copy", className = "ghost small" }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className={className}
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      <Icon name={copied ? "check" : "copy"} size={15} />
      {copied ? "Copied" : label}
    </button>
  );
}

export function Meter({ used, total }: { used: number; total: number }) {
  const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0;
  return (
    <div className="meter" aria-label={`${pct.toFixed(1)}% used`}>
      <div className="meter-fill" style={{ width: `${Math.max(pct, used > 0 ? 1.5 : 0)}%` }} />
    </div>
  );
}

export function Choice<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="choices">
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          className={option.value === value ? "choice active" : "choice"}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
