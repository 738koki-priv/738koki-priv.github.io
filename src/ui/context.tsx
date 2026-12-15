import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Session } from "../core/session/session";
import type { Settings } from "../core/storage/store";
import { copySecurely } from "./clipboard";
import { Icon } from "./Icon";
import s from "./shared.module.css";

interface ConfirmOptions {
  title: string;
  body: string;
  action: string;
  cancel?: string;
  danger?: boolean;
}
interface ToastOptions {
  text: string;
  tone?: "ok" | "error";
  action?: { label: string; run: () => void };
}

interface AppContext {
  session: Session;
  settings: Settings;
  updateSettings: (patch: Partial<Settings>) => void;
  toast: (t: ToastOptions) => void;
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  copy: (text: string) => void;
}

const Ctx = createContext<AppContext | null>(null);

export function useApp(): AppContext {
  const value = useContext(Ctx);
  if (!value) throw new Error("AppProvider is missing");
  return value;
}

interface Props {
  session: Session;
  settings: Settings;
  updateSettings: (patch: Partial<Settings>) => void;
  /** 変わるとトーストと確認を閉じる。ロックした画面に前の表示を残さないため */
  scope: string;
  children: ReactNode;
}

export function AppProvider({ session, settings, updateSettings, scope, children }: Props) {
  const [toastState, setToast] = useState<(ToastOptions & { n: number }) | null>(null);
  const [ask, setAsk] = useState<(ConfirmOptions & { done: (ok: boolean) => void }) | null>(null);
  const counter = useRef(0);

  const toast = useCallback((t: ToastOptions) => setToast({ ...t, n: ++counter.current }), []);
  const confirm = useCallback(
    (o: ConfirmOptions) => new Promise<boolean>((done) => setAsk({ ...o, done })),
    [],
  );
  const { clipboardSeconds } = settings;
  const copy = useCallback(
    (text: string) => {
      copySecurely(text, clipboardSeconds).then(
        () =>
          toast({
            text: clipboardSeconds ? `コピーしました（${clipboardSeconds}秒後に消去）` : "コピーしました",
          }),
        () => toast({ text: "コピーできませんでした。もう一度押してください", tone: "error" }),
      );
    },
    [clipboardSeconds, toast],
  );

  useEffect(() => {
    if (!toastState) return;
    const t = setTimeout(() => setToast(null), toastState.action ? 8000 : 3500);
    return () => clearTimeout(t);
  }, [toastState]);

  const askRef = useRef(ask);
  askRef.current = ask;
  useEffect(() => {
    setToast(null);
    askRef.current?.done(false);
    setAsk(null);
  }, [scope]);

  const value = useMemo(
    () => ({ session, settings, updateSettings, toast, confirm, copy }),
    [session, settings, updateSettings, toast, confirm, copy],
  );
  const answer = (ok: boolean) => {
    ask?.done(ok);
    setAsk(null);
  };

  return (
    <Ctx value={value}>
      {children}
      <div className={s.toastArea} role="status" aria-live="polite">
        {toastState && (
          <div key={toastState.n} className={s.toast} data-tone={toastState.tone ?? "ok"}>
            <Icon name={toastState.tone === "error" ? "alert" : "check"} size={18} />
            <span>{toastState.text}</span>
            {toastState.action && (
              <button
                type="button"
                onClick={() => {
                  toastState.action?.run();
                  setToast(null);
                }}
              >
                {toastState.action.label}
              </button>
            )}
          </div>
        )}
      </div>
      {ask && <ConfirmDialog {...ask} answer={answer} />}
    </Ctx>
  );
}

function ConfirmDialog(o: ConfirmOptions & { answer: (ok: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog
      ref={ref}
      className={s.dialog}
      aria-labelledby="confirm-title"
      onCancel={(e) => {
        e.preventDefault();
        o.answer(false);
      }}
    >
      <h2 id="confirm-title">{o.title}</h2>
      <p>{o.body}</p>
      <div className={s.dialogActions}>
        <button type="button" className={s.button} onClick={() => o.answer(false)}>
          {o.cancel ?? "やめる"}
        </button>
        <button type="button" className={o.danger ? s.danger : s.primary} onClick={() => o.answer(true)}>
          {o.action}
        </button>
      </div>
    </dialog>
  );
}
