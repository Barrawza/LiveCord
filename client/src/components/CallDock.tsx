import { useEffect, useState, useSyncExternalStore } from "react";
import { trimQueue } from "../core/soundtrim";
import {
  Button,
  Caption1,
  Menu,
  MenuDivider,
  MenuItem,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Text,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  CallEnd24Filled,
  ChevronUp16Regular,
  Headphones24Regular,
  HeadphonesSoundWave24Regular,
  Mic24Regular,
  MicOff24Filled,
  People24Regular,
  Settings24Regular,
  ShareScreenStart24Regular,
  ShareScreenStop24Regular,
  SoundWaveCircle24Regular,
  Speaker224Regular,
} from "@fluentui/react-icons";
import { chatTitle } from "../core/format";
import { statusLabel } from "../core/presence";
import { displayName, findChannel } from "../core/state";
import { openProfile, prefsStore, store, useAppState, useAudioSettings, usePrefs } from "../hooks";
import { UserAvatar } from "./common";
import { GoLiveDialog } from "./GoLiveDialog";
import { SoundboardPanel } from "./SoundboardPanel";

const useStyles = makeStyles({
  dock: {
    margin: "0 8px 8px",
    borderRadius: "14px",
    overflow: "hidden",
    backgroundColor: "var(--lc-card)",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    boxShadow: tokens.shadow8,
    flexShrink: 0,
  },
  call: { padding: "10px 12px 10px", display: "flex", flexDirection: "column", gap: "8px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  head: { display: "flex", alignItems: "center", gap: "10px" },
  bars: { display: "flex", alignItems: "flex-end", gap: "2px", height: "18px", width: "20px", flexShrink: 0 },
  bar: { width: "4px", borderRadius: "2px", backgroundColor: tokens.colorNeutralForeground4 },
  headText: { flex: 1, minWidth: 0 },
  green: { color: tokens.colorPaletteGreenForeground1 },
  hang: { color: tokens.colorNeutralForeground2, ":hover": { color: tokens.colorPaletteRedForeground1 } },
  tools: { display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "6px" },
  tool: { height: "38px", minWidth: 0, width: "100%", backgroundColor: tokens.colorNeutralBackground1, ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover } },
  toolOn: { backgroundColor: tokens.colorBrandBackground, color: tokens.colorNeutralForegroundOnBrand, ":hover": { backgroundColor: tokens.colorBrandBackgroundHover, color: tokens.colorNeutralForegroundOnBrand } },
  user: { display: "flex", alignItems: "center", gap: "8px", padding: "8px 8px 8px 10px" },
  who: { flex: 1, minWidth: 0, cursor: "pointer", background: "none", border: "none", color: "inherit", font: "inherit", textAlign: "left", padding: 0 },
  split: { display: "inline-flex", alignItems: "center", borderRadius: tokens.borderRadiusMedium },
  chev: { minWidth: "18px", width: "18px", padding: 0, height: "32px", borderRadius: tokens.borderRadiusMedium },
  off: { color: tokens.colorPaletteRedForeground1 },
});

/** Signal-strength bars for the round trip time (ms): more bars = better connection. */
function PingBars({ ms }: { ms: number | null }) {
  const s = useStyles();
  const level = ms === null ? 0 : ms < 80 ? 4 : ms < 160 ? 3 : ms < 300 ? 2 : 1;
  const color = level >= 3 ? tokens.colorPaletteGreenBackground3 : level === 2 ? tokens.colorPaletteYellowBackground3 : tokens.colorPaletteRedBackground3;
  return (
    <span className={s.bars} aria-hidden="true">
      {[1, 2, 3, 4].map((i) => (
        <span key={i} className={s.bar} style={{ height: `${i * 25}%`, backgroundColor: i <= level ? color : undefined, opacity: i <= level ? 1 : 0.4 }} />
      ))}
    </span>
  );
}

function useDevices(kind: "audioinput" | "audiooutput", active: boolean): MediaDeviceInfo[] {
  const [list, setList] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    if (!active || !navigator.mediaDevices?.enumerateDevices) return;
    let alive = true;
    void navigator.mediaDevices.enumerateDevices().then((all) => {
      if (alive) setList(all.filter((d) => d.kind === kind && d.deviceId !== "default" && d.deviceId !== "communications"));
    });
    return () => {
      alive = false;
    };
  }, [kind, active]);
  return list;
}

function DeviceMenu({ kind, children }: { kind: "audioinput" | "audiooutput"; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const audio = useAudioSettings();
  const state = useAppState();
  const devices = useDevices(kind, open);
  const input = kind === "audioinput";
  const current = input ? audio.deviceId : audio.outputDeviceId;
  const key = input ? "deviceId" : "outputDeviceId";
  return (
    <Menu
      open={open}
      onOpenChange={(_, d) => setOpen(d.open)}
      checkedValues={{ [key]: [current] }}
      onCheckedValueChange={(_, d) => void store.setAudio({ ...audio, [key]: d.checkedItems[0] ?? "" })}
    >
      <MenuTrigger disableButtonEnhancement>{children as React.ReactElement}</MenuTrigger>
      <MenuPopover>
        <MenuList>
          <Caption1 style={{ padding: "4px 12px", color: tokens.colorNeutralForeground3 }}>{input ? "Microphone" : "Speakers / headphones"}</Caption1>
          <MenuItemRadio name={key} value="">System default</MenuItemRadio>
          {devices.map((d, i) => (
            <MenuItemRadio key={d.deviceId} name={key} value={d.deviceId}>
              {d.label || `${input ? "Microphone" : "Speaker"} ${i + 1}`}
            </MenuItemRadio>
          ))}
          {input && state.myVoice && <Caption1 style={{ padding: "4px 12px" }}>A new microphone is used from your next call.</Caption1>}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

/**
 * The bottom-left panel, spanning the server rail and the channel list: while in a call it shows
 * "Voice Connected" with the connection quality, screen share / soundboard buttons and hang up;
 * below it is you (mic, headphones, settings).
 */
export function CallDock({ onSettings, onFriends }: { onSettings: () => void; onFriends: () => void }) {
  const s = useStyles();
  const state = useAppState();
  const prefs = usePrefs();
  const [live, setLive] = useState(false);
  const trimming = useSyncExternalStore(trimQueue.subscribe, () => trimQueue.get().length > 0);
  const [boardOpen, setBoardOpen] = useState(false);
  const me = state.session?.user;
  const mv = state.myVoice;

  let where = "";
  if (mv) {
    const ch = findChannel(state, mv.channelId);
    const guild = state.guilds.find((g) => g.channels.some((c) => c.id === mv.channelId));
    where = guild && ch ? `${ch.name} / ${guild.name}` : ch ? chatTitle(ch, me?.id ?? 0) : "voice";
  }
  const ping = state.ping.peer ?? state.ping.server;
  const online = state.connection === "open";
  const sub = mv ? "In a call" : !online ? "Offline" : prefs.dnd ? "Do Not Disturb" : statusLabel({ online: true, idle: false, mobile: false, dnd: false, activity: null });

  return (
    <div className={s.dock} role="region" aria-label="Voice and account" data-testid="call-dock">
      {mv && (
        <div className={s.call} role="status" aria-label="Voice connected" data-testid="voice-bar">
          <div className={s.head}>
            <Tooltip content={ping === null ? "Measuring connection…" : `Connection: ${ping} ms`} relationship="label">
              <span>
                <PingBars ms={ping} />
              </span>
            </Tooltip>
            <div className={s.headText}>
              <Text weight="semibold" block className={s.green}>Voice Connected</Text>
              <Caption1 truncate wrap={false} block>{where}</Caption1>
            </div>
            <Tooltip content="Disconnect" relationship="label">
              <Button appearance="subtle" className={s.hang} icon={<CallEnd24Filled />} onClick={() => store.leaveVoice()} aria-label="Leave voice channel" data-testid="dock-hangup" />
            </Tooltip>
          </div>
          <div className={s.tools}>
            <Tooltip content={mv.sharing ? "Stop sharing" : "Share your screen (Go Live)"} relationship="label">
              <Button
                className={mergeClasses(s.tool, mv.sharing && s.toolOn)}
                icon={mv.sharing ? <ShareScreenStop24Regular /> : <ShareScreenStart24Regular />}
                aria-label={mv.sharing ? "Stop sharing screen" : "Share screen"}
                aria-pressed={mv.sharing}
                data-testid="dock-share"
                onClick={() => (mv.sharing ? void store.toggleScreenShare() : setLive(true))}
              />
            </Tooltip>
            {/* while the trim editor is open the soundboard stays where it is (its focus trap would fight the editor's) */}
            <Popover open={boardOpen} onOpenChange={(_, d) => !trimming && setBoardOpen(d.open)} positioning="above-start" trapFocus={!trimming}>
              <PopoverTrigger disableButtonEnhancement>
                <Tooltip content="Soundboard" relationship="label">
                  <Button className={s.tool} icon={<SoundWaveCircle24Regular />} aria-label="Soundboard" data-testid="dock-soundboard" />
                </Tooltip>
              </PopoverTrigger>
              <PopoverSurface>{boardOpen && <SoundboardPanel />}</PopoverSurface>
            </Popover>
            <Tooltip content="Open the call" relationship="label">
              <Button
                className={s.tool}
                icon={<People24Regular />}
                aria-label="Open the call"
                onClick={() => {
                  const ch = findChannel(state, mv.channelId);
                  if (!ch) return;
                  const guild = state.guilds.find((g) => g.channels.some((c) => c.id === ch.id));
                  void store.selectChannel(guild ? { kind: "guild", guildId: guild.id, channelId: ch.id } : { kind: "dm", channelId: ch.id });
                }}
              />
            </Tooltip>
          </div>
        </div>
      )}
      <div className={s.user}>
        {me && <UserAvatar userId={me.id} name={displayName(me)} online={online} size={36} />}
        <button className={s.who} onClick={() => me && openProfile(me.id)} title="Open my profile">
          <Text weight="semibold" block truncate wrap={false}>{me ? displayName(me) : ""}</Text>
          <Caption1 block truncate wrap={false} style={{ color: mv ? tokens.colorPaletteGreenForeground1 : tokens.colorNeutralForeground3 }} data-testid="dock-status">{sub}</Caption1>
        </button>
        <span className={s.split}>
          <Tooltip content={mv?.muted ? "Unmute" : "Mute"} relationship="label">
            <Button
              appearance="subtle"
              icon={mv?.muted ? <MicOff24Filled className={s.off} /> : <Mic24Regular />}
              disabled={!mv}
              onClick={() => store.toggleMute()}
              aria-label={mv?.muted ? "Unmute microphone" : "Mute microphone"}
              aria-pressed={mv?.muted ?? false}
              data-testid="dock-mute"
            />
          </Tooltip>
          <DeviceMenu kind="audioinput">
            <Button appearance="subtle" className={s.chev} icon={<ChevronUp16Regular />} aria-label="Choose microphone" />
          </DeviceMenu>
        </span>
        <span className={s.split}>
          <Tooltip content={mv?.deafened ? "Undeafen" : "Deafen"} relationship="label">
            <Button
              appearance="subtle"
              icon={mv?.deafened ? <HeadphonesSoundWave24Regular className={s.off} /> : <Headphones24Regular />}
              disabled={!mv}
              onClick={() => store.toggleDeafen()}
              aria-label={mv?.deafened ? "Undeafen" : "Deafen"}
              aria-pressed={mv?.deafened ?? false}
              data-testid="dock-deafen"
            />
          </Tooltip>
          <DeviceMenu kind="audiooutput">
            <Button appearance="subtle" className={s.chev} icon={<ChevronUp16Regular />} aria-label="Choose speakers" />
          </DeviceMenu>
        </span>
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Button appearance="subtle" icon={<Settings24Regular />} aria-label="Settings and account" data-testid="dock-settings" />
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem icon={<People24Regular />} onClick={onFriends}>Friends</MenuItem>
              <MenuItem onClick={() => me && openProfile(me.id)}>My profile</MenuItem>
              <MenuItem icon={<Speaker224Regular />} onClick={() => prefsStore.set({ dnd: !prefs.dnd })} data-testid="dnd-toggle">
                {prefs.dnd ? "Turn off Do Not Disturb" : "Do Not Disturb"}
              </MenuItem>
              <MenuItem onClick={onSettings}>Settings</MenuItem>
              <MenuDivider />
              <MenuItem onClick={() => void store.logout()}>Sign out</MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      </div>
      <GoLiveDialog open={live} onClose={() => setLive(false)} />
    </div>
  );
}
