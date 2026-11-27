import { useEffect, useRef, useState } from "react";
import {
  Body1,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  ProgressBar,
  Select,
  Slider,
  Spinner,
  Subtitle2,
  Switch,
  Tab,
  TabList,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { GATE_MAX_DB, GATE_MIN_DB, openMic, type AudioSettings, type MicHandle } from "../core/audio";
import { avatarFromFile } from "../core/image";
import { errorText } from "../core/store";
import { ACCENTS, type ThemeMode } from "../core/prefs";
import { getShellSettings, quitApp, setAutostart, setCloseToTray, type ShellSettings } from "../core/desktop";
import { ACCENT_HUES, accentSwatch } from "../theme";
import { appVersion, checkForUpdate, installUpdate, isDesktop, type UpdateInfo } from "../core/updater";
import { openProfile, prefsStore, store, useAppState, useAudioSettings, usePrefs } from "../hooks";
import { UserAvatar } from "./common";
import { SoundboardPanel } from "./SoundboardPanel";
import { playMessageSound } from "../core/sfx";

const useStyles = makeStyles({
  surface: { width: "min(560px, 94vw)" },
  panel: { display: "flex", flexDirection: "column", gap: "14px", paddingTop: "12px", minHeight: "320px" },
  profile: { display: "flex", alignItems: "center", gap: "16px" },
  row: { display: "flex", gap: "8px", flexWrap: "wrap" },
  meter: { display: "flex", flexDirection: "column", gap: "4px" },
  swatches: { display: "flex", gap: "10px", flexWrap: "wrap" },
});

function PasswordForm() {
  const s = useStyles();
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const submit = async () => {
    if (next.length < 8) return setMsg({ ok: false, text: "The new password must be at least 8 characters." });
    if (next !== again) return setMsg({ ok: false, text: "The two new passwords are different." });
    setBusy(true);
    setMsg(null);
    try {
      await store.changePassword(cur, next);
      setCur("");
      setNext("");
      setAgain("");
      setMsg({ ok: true, text: "Password changed. Other devices were signed out." });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={s.panel} style={{ minHeight: 0 }}>
      <Subtitle2>Change password</Subtitle2>
      <Field label="Current password"><Input type="password" value={cur} onChange={(_, d) => setCur(d.value)} autoComplete="current-password" aria-label="Current password" /></Field>
      <Field label="New password (8+ characters)"><Input type="password" value={next} onChange={(_, d) => setNext(d.value)} autoComplete="new-password" aria-label="New password" /></Field>
      <Field label="Repeat new password"><Input type="password" value={again} onChange={(_, d) => setAgain(d.value)} autoComplete="new-password" aria-label="Repeat new password" /></Field>
      <div className={s.row}>
        <Button appearance="primary" disabled={busy || !cur || !next} onClick={() => void submit()}>
          {busy ? <Spinner size="tiny" /> : "Change password"}
        </Button>
      </div>
      {msg && (
        <MessageBar intent={msg.ok ? "success" : "error"}>
          <MessageBarBody>{msg.text}</MessageBarBody>
        </MessageBar>
      )}
    </div>
  );
}

function Appearance() {
  const s = useStyles();
  const prefs = usePrefs();
  return (
    <div className={s.panel}>
      <Field label="Theme">
        <Select value={prefs.mode} onChange={(_, d) => prefsStore.set({ mode: d.value as ThemeMode })} aria-label="Theme">
          <option value="system">Follow Windows</option>
          <option value="dark">Dark</option>
          <option value="light">Light</option>
        </Select>
      </Field>
      <Field label="Colour theme (changes the whole app)">
        <div className={s.swatches} role="radiogroup" aria-label="Colour theme">
          {ACCENTS.map((a) => (
            <button
              key={a}
              role="radio"
              aria-checked={prefs.accent === a}
              aria-label={ACCENT_HUES[a].label}
              title={ACCENT_HUES[a].label}
              data-testid={`accent-${a}`}
              style={{
                width: 36,
                height: 36,
                borderRadius: "50%",
                cursor: "pointer",
                padding: 0,
                border: prefs.accent === a ? "3px solid currentColor" : "3px solid transparent",
                background:
                  a === "custom"
                    ? "conic-gradient(from 0deg, #f55, #fb3, #5d5, #3cf, #55f, #f5f, #f55)"
                    : accentSwatch(a, prefs.customHue),
              }}
              onClick={() => prefsStore.set({ accent: a })}
            />
          ))}
        </div>
      </Field>
      {prefs.accent === "custom" && (
        <Field label="Custom colour">
          <Slider
            min={0}
            max={359}
            value={prefs.customHue}
            onChange={(_, d) => prefsStore.set({ customHue: d.value })}
            aria-label="Custom colour"
            style={{ background: "linear-gradient(90deg, #f55, #fb3, #5d5, #3cf, #55f, #f5f, #f55)", borderRadius: 8 }}
          />
        </Field>
      )}
    </div>
  );
}

function SoundSettings() {
  const s = useStyles();
  const prefs = usePrefs();
  return (
    <div className={s.panel}>
      <Switch
        checked={prefs.messageSound}
        onChange={(_, d) => prefsStore.set({ messageSound: d.checked })}
        label="Play a sound when someone sends a message"
        data-testid="message-sound-switch"
      />
      <Switch
        checked={prefs.dnd}
        onChange={(_, d) => prefsStore.set({ dnd: d.checked })}
        label="Do Not Disturb (no message sounds; friends see a red dot)"
        data-testid="dnd-switch"
      />
      <div className={s.row}>
        <Button size="small" onClick={() => playMessageSound(0.35, Date.now(), true)}>Play the message sound</Button>
      </div>
      <SoundboardPanel />
    </div>
  );
}

function Profile({ onClose }: { onClose: () => void }) {
  const s = useStyles();
  const state = useAppState();
  const me = state.session?.user;
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (!me) return null;
  const editProfile = () => {
    onClose();
    openProfile(me.id);
  };

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    setMsg(null);
    try {
      await store.setAvatar(await avatarFromFile(f));
      setMsg({ ok: true, text: "Profile photo updated." });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await store.removeAvatar();
      setMsg({ ok: true, text: "Profile photo removed." });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={s.panel}>
      <div className={s.profile}>
        <UserAvatar userId={me.id} name={me.nickname?.trim() || me.username} size={96} zoomable />
        <div>
          <Subtitle2 block>{me.nickname?.trim() || me.username}</Subtitle2>
          <Caption1 block>@{me.username}</Caption1>
          <Caption1 style={{ color: tokens.colorNeutralForeground3 }}>Your photo is cropped to a square and shown next to your messages.</Caption1>
        </div>
      </div>
      <div className={s.row}>
        <input
          ref={file}
          type="file"
          hidden
          accept="image/png,image/jpeg,image/gif,image/webp"
          data-testid="avatar-input"
          onChange={(e) => {
            void pick(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <Button appearance="primary" disabled={busy} onClick={() => file.current?.click()}>
          {busy ? <Spinner size="tiny" /> : "Upload photo"}
        </Button>
        {me.avatar ? (
          <Button disabled={busy} onClick={() => void remove()}>
            Remove photo
          </Button>
        ) : null}
        <Button onClick={editProfile}>Edit nickname, bio &amp; connections</Button>
      </div>
      {msg && (
        <MessageBar intent={msg.ok ? "success" : "error"}>
          <MessageBarBody>{msg.text}</MessageBarBody>
        </MessageBar>
      )}
      <PasswordForm />
    </div>
  );
}

function levelFraction(db: number): number {
  return Math.min(1, Math.max(0, (db + 70) / 70));
}

function VoiceSettings() {
  const s = useStyles();
  const audio = useAudioSettings();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const prefs = usePrefs();
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState(-120);
  const [open, setOpen] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mic = useRef<MicHandle | null>(null);

  const set = (patch: Partial<AudioSettings>) => void store.setAudio({ ...audio, ...patch });

  const refreshDevices = async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices(all.filter((d) => d.kind === "audioinput" && d.deviceId));
      setOutputs(all.filter((d) => d.kind === "audiooutput" && d.deviceId));
    } catch {
      setDevices([]);
      setOutputs([]);
    }
  };

  useEffect(() => {
    void refreshDevices();
    return () => {
      mic.current?.stop();
      mic.current = null;
    };
  }, []);

  useEffect(() => {
    if (!testing) return;
    const id = setInterval(() => {
      setLevel(mic.current?.level() ?? -120);
      setOpen(mic.current?.gateOpen() ?? true);
    }, 60);
    return () => clearInterval(id);
  }, [testing]);

  // keep a running test in step with the switches
  useEffect(() => {
    void mic.current?.update(audio);
  }, [audio]);

  const toggleTest = async () => {
    setError(null);
    if (testing) {
      mic.current?.stop();
      mic.current = null;
      setTesting(false);
      setLevel(-120);
      return;
    }
    try {
      mic.current = await openMic(audio);
      setTesting(true);
      void refreshDevices(); // device names become available once permission is granted
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className={s.panel}>
      <Field label="Microphone" hint="A change applies the next time you join a call.">
        <Select value={audio.deviceId} onChange={(_, d) => set({ deviceId: d.value })} aria-label="Microphone">
          <option value="">System default</option>
          {devices.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || `Microphone ${i + 1}`}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Speakers / headphones" hint="Where you hear other people. Applies right away, even during a call.">
        <Select value={audio.outputDeviceId} onChange={(_, d) => set({ outputDeviceId: d.value })} aria-label="Speakers">
          <option value="">System default</option>
          {outputs.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || `Speakers ${i + 1}`}
            </option>
          ))}
        </Select>
      </Field>
      <Switch checked={prefs.showPing} onChange={(_, d) => prefsStore.set({ showPing: d.checked })} label="Show ping in calls" />
      <Switch
        checked={audio.noiseSuppression}
        onChange={(_, d) => set({ noiseSuppression: d.checked })}
        label="Noise suppression"
      />
      <Switch checked={audio.echoCancellation} onChange={(_, d) => set({ echoCancellation: d.checked })} label="Echo cancellation (use this without headphones)" />
      <Switch checked={audio.autoGainControl} onChange={(_, d) => set({ autoGainControl: d.checked })} label="Automatic volume" />
      <Switch
        checked={audio.noiseGate}
        onChange={(_, d) => set({ noiseGate: d.checked })}
        label="Noise gate (silence the mic while you are not talking)"
      />
      <Field label={`Gate sensitivity: ${audio.gateDb} dB`} hint="Move left if your voice gets cut off, right if background noise gets through.">
        <Slider
          min={GATE_MIN_DB}
          max={GATE_MAX_DB}
          step={1}
          value={audio.gateDb}
          disabled={!audio.noiseGate}
          onChange={(_, d) => set({ gateDb: d.value })}
          aria-label="Noise gate sensitivity"
        />
      </Field>
      <div className={s.meter}>
        <div className={s.row}>
          <Button onClick={() => void toggleTest()}>{testing ? "Stop test" : "Test microphone"}</Button>
          {testing && <Body1 data-testid="gate-state">{open ? "Sending sound" : "Silenced (below the gate)"}</Body1>}
        </div>
        <ProgressBar value={testing ? levelFraction(level) : 0} thickness="large" aria-label="Microphone level" />
        <Caption1 style={{ color: tokens.colorNeutralForeground3 }}>
          Speak while testing. The bar shows what other people would hear; you won&apos;t hear yourself.
        </Caption1>
      </div>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
    </div>
  );
}

function AppSettings() {
  const s = useStyles();
  const state = useAppState();
  const base = state.session?.baseUrl ?? "";
  const [version, setVersion] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const desktop = isDesktop();
  const prefs = usePrefs();
  const [shell, setShell] = useState<ShellSettings | null>(null);

  useEffect(() => {
    void getShellSettings().then(setShell);
  }, []);

  useEffect(() => {
    void appVersion().then(setVersion).catch(() => undefined);
  }, []);

  const check = async () => {
    setChecking(true);
    setStatus(null);
    try {
      const u = await checkForUpdate(base);
      setUpdate(u);
      setStatus(u ? null : "You have the latest version.");
    } catch (e) {
      setStatus(`Could not check for updates: ${errorText(e)}`);
    } finally {
      setChecking(false);
    }
  };

  const install = async () => {
    setInstalling(true);
    try {
      await installUpdate(base);
    } catch (e) {
      setStatus(`Update failed: ${errorText(e)}`);
      setInstalling(false);
    }
  };

  return (
    <div className={s.panel}>
      <Body1>Version {version ?? "(browser preview)"}</Body1>
      <Caption1 style={{ color: tokens.colorNeutralForeground3 }}>Server: {base}</Caption1>
      {desktop && shell && (
        <>
          <Switch checked={shell.autostart} label="Start LiveCord when Windows starts" onChange={(_, d) => { setShell({ ...shell, autostart: d.checked }); void setAutostart(d.checked); }} />
          <Switch checked={shell.closeToTray} label="Closing the window keeps LiveCord running in the tray" onChange={(_, d) => { setShell({ ...shell, closeToTray: d.checked }); void setCloseToTray(d.checked); }} />
          <Switch checked={prefs.showGame} label="Show the game I'm playing" onChange={(_, d) => prefsStore.set({ showGame: d.checked })} />
          <div className={s.row}>
            <Button onClick={() => void quitApp()}>Quit LiveCord completely</Button>
          </div>
        </>
      )}
      {desktop ? (
        <>
          <div className={s.row}>
            <Button disabled={checking || installing} onClick={() => void check()}>
              {checking ? <Spinner size="tiny" /> : "Check for updates"}
            </Button>
            {update && (
              <Button appearance="primary" disabled={installing} onClick={() => void install()}>
                {installing ? <Spinner size="tiny" /> : `Install ${update.version} and restart`}
              </Button>
            )}
          </div>
          {update && (
            <MessageBar intent="info">
              <MessageBarBody>
                Version {update.version} is available (you have {update.current}).{update.notes ? ` ${update.notes}` : ""}
              </MessageBarBody>
            </MessageBar>
          )}
          {status && <Body1>{status}</Body1>}
        </>
      ) : (
        <Body1>Automatic updates are available in the installed desktop app.</Body1>
      )}
    </div>
  );
}

export function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useStyles();
  const [tab, setTab] = useState<"profile" | "look" | "sounds" | "voice" | "app">("profile");
  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface className={s.surface}>
        <DialogBody>
          <DialogTitle>Settings</DialogTitle>
          <DialogContent>
            <TabList selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as typeof tab)}>
              <Tab value="profile">Account</Tab>
              <Tab value="look">Appearance</Tab>
              <Tab value="sounds">Sounds</Tab>
              <Tab value="voice">Voice &amp; audio</Tab>
              <Tab value="app">App</Tab>
            </TabList>
            {tab === "profile" && <Profile onClose={onClose} />}
            {tab === "look" && <Appearance />}
            {tab === "sounds" && <SoundSettings />}
            {tab === "voice" && <VoiceSettings />}
            {tab === "app" && <AppSettings />}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={onClose}>
              Done
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
