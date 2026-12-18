import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AutoLock } from "../core/session/autolock";
import { OAuthError, type ReturnResult } from "../core/sync/oauth";
import { DEFAULT_SETTINGS, store, type Settings } from "../core/storage/store";
import { clearClipboard } from "./clipboard";
import { AppProvider } from "./context";
import { Keyhole } from "./Icon";
import { LockScreen } from "./LockScreen";
import { errorMessage } from "./messages";
import { nav } from "./nav";
import { connectMessage } from "./drive-messages";
import { session, sync } from "./services";
import { SetupScreen } from "./SetupScreen";
import { UpdateBanner } from "./UpdateBanner";
import { Workspace } from "./Workspace";
import s from "./Gate.module.css";

const MINUTE = 60_000;

export function App({ returned }: { returned: ReturnResult }) {
  const snap = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [bootError, setBootError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [returnShown, setReturnShown] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const { phase } = snap;

  useEffect(() => {
    store
      .loadSettings()
      .then(setSettings)
      .then(() => session.boot())
      .then(() => {
        if (returned.kind === "silent") return returned.token ? sync.connect(returned.token) : undefined;
        if (returned.kind === "redirect") return sync.connect(returned.token);
        if (returned.kind === "error") setNotice(connectMessage(new OAuthError(returned.code)));
      })
      .catch((e: unknown) => setBootError(errorMessage(e)));
  }, [returned]);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      void store.saveSettings(next).catch(() => {}); // 保存できなくても、今回の表示には反映する
      return next;
    });
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === "system") delete root.dataset["theme"];
    else root.dataset["theme"] = settings.theme;
  }, [settings.theme]);

  useEffect(() => {
    const color = getComputedStyle(document.documentElement);
    const probe = document.createElement("span");
    probe.hidden = true;
    document.body.append(probe);
    probe.style.color = color.getPropertyValue(phase === "unlocked" ? "--bg" : "--door");
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", getComputedStyle(probe).color);
    probe.remove();
  }, [phase, settings.theme]);

  /* ロックと解錠の切り替わり */
  const wasPhase = useRef(phase);
  useEffect(() => {
    const from = wasPhase.current;
    wasPhase.current = phase;
    if (phase === "locked" && from === "unlocked") {
      nav.reset();
      void clearClipboard();
    }
    if (phase === "unlocked" && from !== "unlocked") {
      nav.reset();
      setOpening(true);
      setReturnShown(true);
      setNotice(null);
    }
  }, [phase]);

  /* 自動ロック */
  const { idleMinutes, backgroundMinutes } = settings;
  const autoLock = useRef<AutoLock | null>(null);
  const limits = useRef({ idleMs: 0, backgroundMs: 0 });
  limits.current = { idleMs: idleMinutes * MINUTE, backgroundMs: backgroundMinutes * MINUTE };
  useEffect(() => autoLock.current?.setLimits(limits.current), [idleMinutes, backgroundMinutes]);
  useEffect(() => {
    if (phase !== "unlocked") return;
    const lock = new AutoLock(limits.current, () => void session.lock());
    autoLock.current = lock;
    const activity = () => lock.activity();
    const events = ["pointerdown", "keydown", "wheel", "touchmove"] as const;
    for (const e of events) window.addEventListener(e, activity, { passive: true, capture: true });
    const visibility = () => (document.visibilityState === "hidden" ? lock.hidden() : lock.visible());
    document.addEventListener("visibilitychange", visibility);
    const warn = (e: BeforeUnloadEvent) => {
      if (session.getSnapshot().saveState !== "saved") e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      lock.stop();
      autoLock.current = null;
      for (const e of events) window.removeEventListener(e, activity, { capture: true });
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("beforeunload", warn);
    };
  }, [phase]);

  /* 背面に回ったら中身を覆う。戻る操作で復元されたページは必ずロックする */
  useEffect(() => {
    const veil = () =>
      document.documentElement.toggleAttribute("data-veiled", document.visibilityState === "hidden");
    const restored = (e: PageTransitionEvent) => {
      if (e.persisted) void session.lock();
    };
    document.addEventListener("visibilitychange", veil);
    window.addEventListener("pageshow", restored);
    return () => {
      document.removeEventListener("visibilitychange", veil);
      window.removeEventListener("pageshow", restored);
    };
  }, []);

  return (
    <AppProvider session={session} settings={settings} updateSettings={updateSettings} scope={phase}>
      {phase === "loading" && (
        <main className={s.gate}>
          <div className={s.mark}>
            <Keyhole />
          </div>
          {bootError && (
            <p className={s.gateError} role="alert">
              {bootError}
            </p>
          )}
        </main>
      )}
      <UpdateBanner />
      {phase === "setup" && (
        <SetupScreen
          resumeDrive={returned.kind === "redirect" || returned.kind === "error"}
          notice={notice}
        />
      )}
      {phase === "locked" && (
        <LockScreen
          notice={
            notice ??
            (returned.kind === "redirect" && !returnShown
              ? "Google Drive につながりました。開くと同期します。"
              : null)
          }
        />
      )}
      {phase === "unlocked" && (
        <>
          <Workspace snap={snap} />
          {opening && <div className={s.door} aria-hidden="true" onAnimationEnd={() => setOpening(false)} />}
        </>
      )}
    </AppProvider>
  );
}
