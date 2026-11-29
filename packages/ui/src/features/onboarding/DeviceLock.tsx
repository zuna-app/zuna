// A password of the device's own (@zuna/core/device-lock): the screen that asks for it as the
// app starts, and the dialog Settings turn it on, change it and turn it off with. The native
// app's are apps/desktop/src/ui/onboarding/unlock.rs and ui/settings/device_password.rs.

import { AlertTriangle } from "lucide-react";
import { useState, type FormEvent } from "react";
import { ConfirmPasswordField, Logo, Modal, PasswordField, Spinner } from "@/components/ui";
import { t } from "@/lib/i18n";
import { MIN_PASSWORD } from "@/lib/format";
import { usePasswordStrength } from "@/lib/password";
import { platform } from "@/platform";
import { useApp } from "@/state/store";

/**
 * What a password manager files this under. Not an account's username, so that it never
 * offers an account's password here, nor saves this one as an account's.
 */
const DEVICE_USERNAME = "Zuna device";

/** The password asked for at every load of the app, before anything is decrypted or connects. */
export function UnlockScreen() {
  const boot = useApp((state) => state.boot);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [erasing, setErasing] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    const refused = await boot(password);
    if (refused) {
      setError(refused);
      setBusy(false);
    }
  };

  if (erasing) {
    return (
      <div className="onboarding">
        <div className="onboarding-card">
          <div className="col onboarding-step" style={{ gap: 14 }}>
            <div className="step-header">
              <div className="step-icon">
                <AlertTriangle size={26} style={{ color: "var(--red)" }} />
              </div>
              <h1>{t("onboarding.unlock.eraseTitle")}</h1>
              <p>{t("onboarding.unlock.eraseDevice")}</p>
            </div>
            <div className="row" style={{ gap: 10 }}>
              <button className="btn btn-large grow" onClick={() => setErasing(false)}>
                {t("common.cancel")}
              </button>
              <button className="btn btn-danger btn-large grow" onClick={() => void platform.eraseDevice()}>
                {t("onboarding.unlock.erase")}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="onboarding">
      <div className="onboarding-card">
        <form onSubmit={submit} className="col onboarding-step" style={{ gap: 14 }}>
          <div className="step-header">
            <div className="hero-logo">
              <Logo size={56} />
            </div>
            <h1>{t("onboarding.unlock.title")}</h1>
            <p>{t("onboarding.unlock.deviceLead")}</p>
          </div>
          <input type="text" name="username" autoComplete="username" value={DEVICE_USERNAME} readOnly hidden />
          <PasswordField
            aria-label={t("onboarding.unlock.devicePassword")}
            placeholder={t("onboarding.unlock.devicePassword")}
            name="device-password"
            autoComplete="current-password"
            autoFocus
            value={password}
            error={error}
            onChange={(event) => {
              setPassword(event.target.value);
              setError(null);
            }}
          />
          <button className="btn btn-primary btn-large btn-block" disabled={!password || busy}>
            {busy ? <Spinner /> : t("onboarding.unlock.button")}
          </button>
          <div className="step-links">
            <button type="button" className="link-button" onClick={() => setErasing(true)}>
              {t("onboarding.unlock.erase")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/**
 * A new password for the device, typed twice and rated as an account's is at sign-up, and
 * whether it's good enough to take.
 */
export function useNewDevicePassword() {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const strength = usePasswordStrength(password);
  const ready = password.length >= MIN_PASSWORD && strength.score >= 2 && confirm === password;
  const fields = (label: string) => (
    <>
      <input type="text" name="username" autoComplete="username" value={DEVICE_USERNAME} readOnly hidden />
      <PasswordField
        label={label}
        name="new-device-password"
        autoComplete="new-password"
        value={password}
        hint={password ? strength.label : t("settings.security.passwordMinimum", { count: MIN_PASSWORD })}
        onChange={(event) => setPassword(event.target.value)}
      />
      <ConfirmPasswordField label={t("settings.devicePassword.confirm")} password={password} value={confirm} onChange={(event) => setConfirm(event.target.value)} />
    </>
  );
  return { password, ready: () => ready && strength.accepts(), canSubmit: ready, fields };
}

export type DevicePasswordMode = "on" | "change" | "off";

/** Turning the device's password on, changing it with the one it has, or turning it off with it. */
export function DevicePasswordDialog({ mode, onClose }: { mode: DevicePasswordMode; onClose: () => void }) {
  const setDevicePassword = useApp((state) => state.setDevicePassword);
  const removeDevicePassword = useApp((state) => state.removeDevicePassword);
  const toast = useApp((state) => state.toast);
  const [current, setCurrent] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const next = useNewDevicePassword();
  const title = { on: t("settings.devicePassword.turnOnTitle"), change: t("settings.devicePassword.changeTitle"), off: t("settings.devicePassword.turnOffTitle") }[mode];
  const text = { on: t("settings.devicePassword.turnOnText"), change: t("settings.devicePassword.changeText"), off: t("settings.devicePassword.turnOffText") }[mode];
  const action = { on: t("settings.devicePassword.turnOn"), change: t("settings.devicePassword.change"), off: t("settings.devicePassword.turnOff") }[mode];
  const canSubmit = (mode === "on" || !!current) && (mode === "off" || next.canSubmit);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit || busy || (mode !== "off" && !next.ready())) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "off") await removeDevicePassword(current);
      else await setDevicePassword(mode === "change" ? current : null, next.password);
      toast({ on: t("settings.devicePassword.turnedOn"), change: t("settings.devicePassword.changed"), off: t("settings.devicePassword.turnedOff") }[mode]);
      onClose();
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose} width={440}>
      <form className="col device-password-form" style={{ gap: 14 }} onSubmit={submit}>
        <p className="muted" style={{ fontSize: 13.5 }}>{text}</p>
        {mode !== "on" && (
          <>
            {mode === "off" && <input type="text" name="username" autoComplete="username" value={DEVICE_USERNAME} readOnly hidden />}
            <PasswordField
              label={t("settings.devicePassword.current")}
              name="device-password"
              autoComplete="current-password"
              autoFocus
              value={current}
              onChange={(event) => {
                setCurrent(event.target.value);
                setError(null);
              }}
            />
          </>
        )}
        {mode !== "off" && next.fields(mode === "change" ? t("settings.devicePassword.new") : t("settings.devicePassword.password"))}
        {error && <div className="field-error">{error}</div>}
        <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button className={`btn ${mode === "off" ? "btn-danger" : "btn-primary"}`} disabled={!canSubmit || busy}>
            {busy ? <Spinner /> : action}
          </button>
        </div>
      </form>
    </Modal>
  );
}
