import { useEffect, useState } from "react";
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Caption1Strong,
  Divider,
  Subtitle2,
  Text,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  Add24Regular,
  Call24Regular,
  People24Regular,
  CallEnd24Regular,
  ChatAdd24Regular,
  Chat24Regular,
  NumberSymbol20Regular,
  PersonAdd24Regular,
  Speaker220Regular,
  Call16Filled,
} from "@fluentui/react-icons";
import { chatTitle, dmPeer } from "../core/format";
import { displayName, findChannel, userName, type State } from "../core/state";
import { detectGame } from "../core/desktop";
import { isDesktop } from "../core/updater";
import type { Channel, Guild } from "../core/types";
import { openProfile, store, useAppState, usePrefs } from "../hooks";
import { ChatView } from "./ChatView";
import { UserAvatar } from "./common";
import { CallBanner, IncomingCall, UpdateBanner } from "./CallUi";
import { SettingsDialog } from "./SettingsDialog";
import { FriendsDialog } from "./FriendsDialog";
import { ProfileHost } from "./ProfileDialog";
import { AddChannelDialog, AddServerDialog, InviteDialog, NewChatDialog } from "./Dialogs";
import { VoiceChannelView } from "./VoicePanel";
import { CallDock } from "./CallDock";
import { Lightbox } from "./Lightbox";
import { SoundTrimHost } from "./SoundTrimHost";
import { GroupDialog } from "./GroupDialog";
import { MicOff16Filled } from "@fluentui/react-icons";

const useStyles = makeStyles({
  root: { display: "flex", height: "100%", minWidth: 0 },
  left: { width: "312px", flexShrink: 0, display: "flex", flexDirection: "column", minHeight: 0, backgroundColor: "var(--lc-side)" },
  leftTop: { flex: 1, display: "flex", minHeight: 0 },
  rail: {
    backgroundColor: "var(--lc-rail)",
    width: "64px",
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "8px",
    padding: "10px 0",
    overflowY: "auto",
  },
  railBtn: {
    position: "relative",
    width: "46px",
    height: "46px",
    minWidth: "46px",
    padding: 0,
    borderRadius: "50%",
    transitionProperty: "border-radius, background-color, transform",
    transitionDuration: "160ms",
    ":hover": { borderRadius: "16px", transform: "translateY(-1px)" },
  },
  railActive: {
    borderRadius: "16px",
    backgroundImage: "linear-gradient(135deg, #7c70ee, #5b64e4)",
    color: "#fff",
    boxShadow: "0 6px 16px rgba(124,112,238,0.45)",
    ":hover": { backgroundImage: "linear-gradient(135deg, #8d82f6, #6a5ee0)" },
  },
  railBadge: { position: "absolute", right: "-2px", bottom: "-2px" },
  sidebar: { width: "248px", flexShrink: 0, display: "flex", flexDirection: "column", minHeight: 0, backgroundColor: "var(--lc-side)" },
  sidebarHeader: { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 12px 10px 16px", minHeight: "52px" },
  scroll: { flex: 1, overflowY: "auto", padding: "0 8px" },
  section: { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 8px 4px", color: tokens.colorNeutralForeground3 },
  chan: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    width: "100%",
    padding: "6px 8px",
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    background: "transparent",
    color: tokens.colorNeutralForeground2,
    font: "inherit",
    textAlign: "left",
    cursor: "pointer",
    ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover },
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  chanActive: { backgroundColor: tokens.colorBrandBackground2, boxShadow: `inset 3px 0 0 ${tokens.colorBrandBackground}`, color: tokens.colorNeutralForeground1, fontWeight: tokens.fontWeightSemibold },
  chanName: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  voiceUser: { display: "flex", alignItems: "center", gap: "6px", padding: "2px 8px 2px 30px", color: tokens.colorNeutralForeground3 },
  account: { display: "flex", alignItems: "center", gap: "8px", padding: "8px 10px", borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
  main: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    backgroundColor: tokens.colorNeutralBackground1,
    borderTopLeftRadius: "18px",
    boxShadow: tokens.shadow16,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRight: "none",
    borderBottom: "none",
    overflow: "hidden",
  },
  topbar: { display: "flex", alignItems: "center", gap: "8px", padding: "0 16px", minHeight: "52px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  body: { display: "flex", flex: 1, minHeight: 0 },
  members: { width: "220px", flexShrink: 0, flexDirection: "column", padding: "12px 8px", overflowY: "auto", borderLeft: `1px solid ${tokens.colorNeutralStroke2}` },
  member: { display: "flex", alignItems: "center", gap: "10px", padding: "5px 8px" },
  banner: { padding: "6px 16px", textAlign: "center", backgroundColor: tokens.colorPaletteYellowBackground2, color: tokens.colorNeutralForeground1 },
  notice: { padding: "6px 16px", display: "flex", justifyContent: "space-between", alignItems: "center", backgroundColor: tokens.colorPaletteRedBackground1, color: tokens.colorPaletteRedForeground1 },
  placeholder: { flex: 1, display: "grid", placeItems: "center", padding: "24px", textAlign: "center", color: tokens.colorNeutralForeground3 },
});

function RailButton({ label, active, onClick, children, unread }: { label: string; active?: boolean; onClick: () => void; children: React.ReactNode; unread?: number }) {
  const s = useStyles();
  return (
    <Tooltip content={label} relationship="label" positioning="after">
      <Button
        appearance={active ? "primary" : "subtle"}
        className={mergeClasses(s.railBtn, active && s.railActive)}
        onClick={onClick}
        aria-label={label}
        aria-current={active ? "page" : undefined}
      >
        {children}
        {unread ? (
          <Badge className={s.railBadge} size="small" color="danger" appearance="filled">
            {unread > 99 ? "99+" : unread}
          </Badge>
        ) : null}
      </Button>
    </Tooltip>
  );
}

function guildUnread(state: State, g: Guild): number {
  return g.channels.reduce((n, c) => n + (state.unread[c.id] ?? 0), 0);
}

function GuildSidebar({ guild, onAddChannel, onInvite }: { guild: Guild; onAddChannel: () => void; onInvite: () => void }) {
  const s = useStyles();
  const state = useAppState();
  const sel = state.selection;
  const selected = sel?.kind === "guild" ? sel.channelId : null;
  const isOwner = state.session?.user.id === guild.owner_id;
  const texts = guild.channels.filter((c) => c.kind === "text");
  const voices = guild.channels.filter((c) => c.kind === "voice");

  const open = (c: Channel) => void store.selectChannel({ kind: "guild", guildId: guild.id, channelId: c.id });

  return (
    <>
      <div className={s.sidebarHeader}>
        <Subtitle2 truncate wrap={false}>
          {guild.name}
        </Subtitle2>
        <Tooltip content="Invite people" relationship="label">
          <Button appearance="subtle" icon={<PersonAdd24Regular />} onClick={onInvite} aria-label="Invite people" />
        </Tooltip>
      </div>
      <div className={s.scroll}>
        <div className={s.section}>
          <Caption1Strong>TEXT CHANNELS</Caption1Strong>
          {isOwner && (
            <Tooltip content="Create channel" relationship="label">
              <Button size="small" appearance="subtle" icon={<Add24Regular />} onClick={onAddChannel} aria-label="Create channel" />
            </Tooltip>
          )}
        </div>
        {texts.map((c) => (
          <button key={c.id} className={mergeClasses(s.chan, selected === c.id && s.chanActive)} onClick={() => open(c)} aria-current={selected === c.id ? "page" : undefined}>
            <NumberSymbol20Regular />
            <span className={s.chanName}>{c.name}</span>
            {state.unread[c.id] ? <Badge size="small" color="danger">{state.unread[c.id]}</Badge> : null}
          </button>
        ))}
        <div className={s.section}>
          <Caption1Strong>VOICE CHANNELS</Caption1Strong>
        </div>
        {voices.map((c) => (
          <div key={c.id}>
            <button className={mergeClasses(s.chan, selected === c.id && s.chanActive)} onClick={() => open(c)} aria-current={selected === c.id ? "page" : undefined}>
              <Speaker220Regular />
              <span className={s.chanName}>{c.name}</span>
            </button>
            {(state.voice[c.id] ?? []).map((uid) => (
              <div className={s.voiceUser} key={uid} data-testid="voice-user">
                <UserAvatar userId={uid} name={userName(state, uid)} size={24} />
                <Caption1 truncate wrap={false} style={{ flex: 1 }}>{userName(state, uid)}</Caption1>
                {state.voiceFlags[uid]?.muted && <MicOff16Filled style={{ color: tokens.colorPaletteRedForeground1 }} aria-label="Muted" data-testid="muted-icon" />}
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

function DmSidebar({ onNewChat }: { onNewChat: () => void }) {
  const s = useStyles();
  const state = useAppState();
  const me = state.session?.user.id ?? 0;
  const selected = state.selection?.kind === "dm" ? state.selection.channelId : null;
  return (
    <>
      <div className={s.sidebarHeader}>
        <Subtitle2>Messages</Subtitle2>
        <Tooltip content="New message" relationship="label">
          <Button appearance="subtle" icon={<ChatAdd24Regular />} onClick={onNewChat} aria-label="New message" />
        </Tooltip>
      </div>
      <div className={s.scroll}>
        {state.dms.length === 0 && (
          <Body1 style={{ color: tokens.colorNeutralForeground3, padding: "8px" }}>No conversations yet. Start one with the button above.</Body1>
        )}
        {state.dms.map((c) => {
          const peer = dmPeer(c, me);
          const title = chatTitle(c, me);
          return (
            <button key={c.id} className={mergeClasses(s.chan, selected === c.id && s.chanActive)} onClick={() => void store.selectChannel({ kind: "dm", channelId: c.id })} aria-current={selected === c.id ? "page" : undefined}>
              <UserAvatar userId={peer?.id} name={title} online={peer ? (state.online[peer.id] ?? false) : undefined} size={28} />
              <span className={s.chanName}>
                {title}
                {peer && state.presence[peer.id]?.activity ? <Caption1 block>Playing {state.presence[peer.id]?.activity}</Caption1> : null}
              </span>
              {(state.voice[c.id]?.length ?? 0) > 0 && <Call16Filled style={{ color: tokens.colorPaletteGreenForeground1 }} aria-label="Call in progress" />}
              {c.kind === "group" && <Caption1>{c.members?.length}</Caption1>}
              {state.unread[c.id] ? <Badge size="small" color="danger">{state.unread[c.id]}</Badge> : null}
            </button>
          );
        })}
      </div>
    </>
  );
}

export function Shell() {
  const s = useStyles();
  const state = useAppState();
  const [addServer, setAddServer] = useState(false);
  const [addChannel, setAddChannel] = useState(false);
  const [invite, setInvite] = useState(false);
  const [newChat, setNewChat] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [friendsOpen, setFriendsOpen] = useState(false);
  const prefs = usePrefs();

  // message sound / Do Not Disturb live in the preferences; the store applies them
  useEffect(() => {
    store.setNotifyPrefs(prefs.messageSound, prefs.dnd);
  }, [prefs.messageSound, prefs.dnd]);

  // Desktop app: tell friends which game is running (checked every 30 s; off by the "Show the game I'm playing" switch)
  useEffect(() => {
    if (!isDesktop() || !prefs.showGame) {
      store.setActivity(null);
      return;
    }
    let alive = true;
    const tick = async () => {
      const game = await detectGame();
      if (alive) store.setActivity(game);
    };
    void tick();
    const id = setInterval(() => void tick(), 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [prefs.showGame]);

  const me = state.session?.user;
  const sel = state.selection;
  const guild = sel?.kind === "guild" ? state.guilds.find((g) => g.id === sel.guildId) : undefined;
  const channel = sel?.channelId != null ? findChannel(state, sel.channelId) : undefined;
  const dmUnread = state.dms.reduce((n, c) => n + (state.unread[c.id] ?? 0), 0);

  let title = "";
  let content: React.ReactNode = (
    <div className={s.placeholder}>
      <div>
        <Subtitle2 block>Welcome{me ? `, ${displayName(me)}` : ""}</Subtitle2>
        <Body1>{sel?.kind === "dm" ? "Pick a conversation or start a new one." : "Create a server or join one with an invite code using the + button."}</Body1>
      </div>
    </div>
  );
  if (channel && me) {
    if (channel.kind === "voice") {
      title = channel.name;
      content = <VoiceChannelView channelId={channel.id} name={channel.name} />;
    } else {
      title = channel.guild_id ? `# ${channel.name}` : chatTitle(channel, me.id);
      const chatName = channel.guild_id ? channel.name : chatTitle(channel, me.id);
      content = <ChatView key={channel.id} channelId={channel.id} title={chatName} subtitle={channel.guild_id ? `This is the start of #${channel.name}.` : undefined} />;
    }
  }

  return (
    <div className={s.root}>
      <div className={s.left}>
      <div className={s.leftTop}>
      <nav className={s.rail} aria-label="Servers">
        <RailButton label="Direct messages" active={sel?.kind === "dm"} onClick={() => void store.showDms()} unread={dmUnread}>
          <Chat24Regular />
        </RailButton>
        <Divider style={{ width: "32px", flexGrow: 0 }} />
        {state.guilds.map((g) => (
          <RailButton key={g.id} label={g.name} active={sel?.kind === "guild" && sel.guildId === g.id} onClick={() => void store.selectGuild(g.id)} unread={guildUnread(state, g)}>
            <Text weight="semibold">{g.name.slice(0, 2).toUpperCase()}</Text>
          </RailButton>
        ))}
        <RailButton label="Add a server" onClick={() => setAddServer(true)}>
          <Add24Regular />
        </RailButton>
      </nav>

      <aside className={s.sidebar} aria-label="Channels">
        {sel?.kind === "guild" && guild ? (
          <GuildSidebar guild={guild} onAddChannel={() => setAddChannel(true)} onInvite={() => setInvite(true)} />
        ) : sel?.kind === "dm" ? (
          <DmSidebar onNewChat={() => setNewChat(true)} />
        ) : (
          <div className={s.scroll} />
        )}
      </aside>
      </div>
      <CallDock onSettings={() => setSettings(true)} onFriends={() => setFriendsOpen(true)} />
      </div>

      <main className={s.main}>
        <UpdateBanner />
        {state.connection === "reconnecting" && <div className={s.banner} role="status">Connection lost. Reconnecting…</div>}
        {state.notice && (
          <div className={s.notice} role="alert">
            <Text>{state.notice}</Text>
            <Button size="small" appearance="transparent" onClick={() => store.setNotice(null)}>Dismiss</Button>
          </div>
        )}
        <div className={s.topbar}>
          <Subtitle2 as="h1" truncate wrap={false} style={{ margin: 0, flex: 1 }}>{title || "LiveCord"}</Subtitle2>
          {channel?.kind === "group" && (
            <Tooltip content="Group members" relationship="label">
              <Button appearance="subtle" icon={<People24Regular />} onClick={() => setGroupOpen(true)} aria-label="Group members" />
            </Tooltip>
          )}
          {channel && (channel.kind === "dm" || channel.kind === "group") && (
            state.myVoice?.channelId === channel.id ? (
              <Tooltip content="Leave call" relationship="label">
                <Button appearance="subtle" icon={<CallEnd24Regular />} onClick={() => store.leaveVoice()} aria-label="Leave call" />
              </Tooltip>
            ) : (
              <Tooltip content={(state.voice[channel.id]?.length ?? 0) > 0 ? "Join call" : "Start a call"} relationship="label">
                <Button appearance="subtle" icon={<Call24Regular />} onClick={() => void store.callChannel(channel.id)} aria-label={(state.voice[channel.id]?.length ?? 0) > 0 ? "Join call" : "Start a call"} />
              </Tooltip>
            )
          )}
        </div>
        {channel && (channel.kind === "dm" || channel.kind === "group") && <CallBanner channelId={channel.id} />}
        <div className={s.body}>
          {content}
          {guild && (
            <aside className={mergeClasses("members-panel", s.members)} aria-label="Members">
              <Caption1Strong style={{ padding: "0 8px 6px", color: tokens.colorNeutralForeground3 }}>
                MEMBERS — {guild.members.length}
              </Caption1Strong>
              {[...guild.members]
                .sort((a, b) => Number(state.online[b.id] ?? false) - Number(state.online[a.id] ?? false) || displayName(a).localeCompare(displayName(b)))
                .map((m) => (
                  <button className={s.member} key={m.id} onClick={() => openProfile(m.id)} aria-label={`Open profile of ${displayName(m)}`} style={{ background: "none", border: "none", color: "inherit", font: "inherit", textAlign: "left", cursor: "pointer" }}>
                    <UserAvatar userId={m.id} name={displayName(m)} online={m.id === me?.id ? state.connection === "open" : (state.online[m.id] ?? false)} />
                    <span style={{ minWidth: 0 }}>
                      <Text block truncate wrap={false}>{displayName(m)}</Text>
                      {state.presence[m.id]?.activity && state.online[m.id] ? <Caption1 block truncate>Playing {state.presence[m.id]?.activity}</Caption1> : null}
                    </span>
                  </button>
                ))}
            </aside>
          )}
        </div>
      </main>

      <AddServerDialog open={addServer} onClose={() => setAddServer(false)} />
      {guild && <AddChannelDialog open={addChannel} guildId={guild.id} onClose={() => setAddChannel(false)} />}
      {guild && <InviteDialog open={invite} guildId={guild.id} onClose={() => setInvite(false)} />}
      <NewChatDialog open={newChat} onClose={() => setNewChat(false)} />
      <SettingsDialog open={settings} onClose={() => setSettings(false)} />
      <FriendsDialog open={friendsOpen} onClose={() => setFriendsOpen(false)} />
      <ProfileHost />
      <IncomingCall />
      <Lightbox />
      <SoundTrimHost />
      {channel?.kind === "group" && <GroupDialog open={groupOpen} channelId={channel.id} onClose={() => setGroupOpen(false)} />}
    </div>
  );
}

export { userName };
