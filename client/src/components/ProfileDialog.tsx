import { useEffect, useState } from "react";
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
  Select,
  Spinner,
  Subtitle1,
  Text,
  Textarea,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { Dismiss16Regular } from "@fluentui/react-icons";
import { CONNECTIONS, connectionInfo, connectionLink } from "../core/connections";
import { openExternal } from "../core/desktop";
import { statusLabel } from "../core/presence";
import { displayName } from "../core/state";
import { errorText } from "../core/store";
import type { Profile, ProfileConnection } from "../core/types";
import { openProfile, store, useAppState, useProfileTarget } from "../hooks";
import { UserAvatar } from "./common";

const useStyles = makeStyles({
  surface: { width: "min(520px, 94vw)" },
  head: { display: "flex", gap: "16px", alignItems: "center" },
  section: { display: "flex", flexDirection: "column", gap: "6px", paddingTop: "12px" },
  actions: { display: "flex", gap: "8px", flexWrap: "wrap", paddingTop: "12px" },
  chips: { display: "flex", gap: "8px", flexWrap: "wrap" },
  person: { display: "inline-flex", gap: "6px", alignItems: "center", padding: "2px 10px 2px 4px", borderRadius: tokens.borderRadiusCircular, backgroundColor: tokens.colorNeutralBackground3, border: "none", cursor: "pointer", color: "inherit", font: "inherit" },
  link: { color: tokens.colorBrandForeground1, cursor: "pointer", background: "none", border: "none", padding: 0, font: "inherit", textAlign: "left", ":hover": { textDecorationLine: "underline" } },
  connRow: { display: "flex", gap: "6px" },
});

function ConnectionsList({ list }: { list: ProfileConnection[] }) {
  const s = useStyles();
  if (list.length === 0) return <Caption1>No connections added.</Caption1>;
  return (
    <div className={s.section} data-testid="profile-connections">
      {list.map((c, i) => {
        const info = connectionInfo(c.kind);
        const link = connectionLink(c.kind, c.value);
        return (
          <div key={i}>
            <Caption1>{info?.label ?? c.kind}: </Caption1>
            {link ? (
              <button className={s.link} onClick={() => void openExternal(link)}>
                {c.value}
              </button>
            ) : (
              <Text>{c.value}</Text>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Editor({ profile, onDone }: { profile: Profile; onDone: () => void }) {
  const s = useStyles();
  const [nickname, setNickname] = useState(profile.user.nickname ?? "");
  const [bio, setBio] = useState(profile.bio);
  const [conns, setConns] = useState<ProfileConnection[]>(profile.connections);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await store.saveProfile({ nickname: nickname.trim(), bio: bio.trim(), connections: conns.filter((c) => c.value.trim()).map((c) => ({ kind: c.kind, value: c.value.trim() })) });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const update = (i: number, patch: Partial<ProfileConnection>) => setConns((l) => l.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  return (
    <div className={s.section}>
      <Field label="Nickname" hint={`Shown instead of @${profile.user.username}. Leave empty to use your username.`}>
        <Input value={nickname} maxLength={32} onChange={(_, d) => setNickname(d.value)} aria-label="Nickname" />
      </Field>
      <Field label="About me" hint={`${bio.length}/300`}>
        <Textarea value={bio} maxLength={300} onChange={(_, d) => setBio(d.value)} aria-label="About me" rows={3} />
      </Field>
      <Field label="Connections" hint="Your social accounts. Others can click them.">
        <div className={s.section}>
          {conns.map((c, i) => (
            <div className={s.connRow} key={i}>
              <Select value={c.kind} onChange={(_, d) => update(i, { kind: d.value })} aria-label={`Connection ${i + 1} type`}>
                {CONNECTIONS.map((k) => (
                  <option key={k.kind} value={k.kind}>
                    {k.label}
                  </option>
                ))}
              </Select>
              <Input style={{ flex: 1 }} value={c.value} maxLength={100} placeholder={connectionInfo(c.kind)?.hint} onChange={(_, d) => update(i, { value: d.value })} aria-label={`Connection ${i + 1} name`} />
              <Button appearance="subtle" icon={<Dismiss16Regular />} aria-label={`Remove connection ${i + 1}`} onClick={() => setConns((l) => l.filter((_, j) => j !== i))} />
            </div>
          ))}
          {conns.length < 8 && (
            <Button size="small" onClick={() => setConns((l) => [...l, { kind: "twitter", value: "" }])}>
              Add a connection
            </Button>
          )}
        </div>
      </Field>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <div className={s.actions}>
        <Button appearance="primary" disabled={busy} onClick={() => void save()}>
          {busy ? <Spinner size="tiny" /> : "Save profile"}
        </Button>
        <Button onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

function Body({ userId }: { userId: number }) {
  const s = useStyles();
  const state = useAppState();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const me = state.session?.user.id;
  const mine = userId === me;

  const load = async () => {
    try {
      setProfile(await store.getProfile(userId));
    } catch (e) {
      setError(errorText(e));
    }
  };
  useEffect(() => {
    setProfile(null);
    setError(null);
    setEditing(false);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const act = async (fn: () => Promise<void>, done?: string) => {
    setError(null);
    try {
      await fn();
      if (done) setNote(done);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };

  if (error && !profile) return <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>;
  if (!profile) return <Spinner label="Loading profile…" />;
  const u = profile.user;
  const ignored = state.ignored.includes(userId);
  const info = mine ? undefined : state.presence[userId];

  if (editing) return <Editor profile={profile} onDone={() => { setEditing(false); void load(); }} />;
  return (
    <div>
      <div className={s.head}>
        <UserAvatar userId={u.id} name={displayName(u)} size={96} zoomable online={mine ? state.connection === "open" : (state.online[u.id] ?? false)} />
        <div>
          <Subtitle1 block data-testid="profile-name">{displayName(u)}</Subtitle1>
          <Caption1 block>@{u.username}</Caption1>
          {!mine && <Caption1 block>{statusLabel(info)}</Caption1>}
          {info?.activity && <Caption1 block data-testid="profile-activity">Playing {info.activity}</Caption1>}
        </div>
      </div>
      <div className={s.section}>
        <Caption1>About me</Caption1>
        <Body1 style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }} data-testid="profile-bio">{profile.bio || "Nothing here yet."}</Body1>
      </div>
      <div className={s.section}>
        <Caption1>Connections</Caption1>
        <ConnectionsList list={profile.connections} />
      </div>
      {!mine && (
        <>
          <div className={s.section}>
            <Caption1>Mutual friends ({profile.mutual_friends.length})</Caption1>
            <div className={s.chips} data-testid="mutual-friends">
              {profile.mutual_friends.map((f) => (
                <button key={f.id} className={s.person} onClick={() => openProfile(f.id)}>
                  <UserAvatar userId={f.id} name={displayName(f)} size={24} />
                  {displayName(f)}
                </button>
              ))}
              {profile.mutual_friends.length === 0 && <Caption1>None</Caption1>}
            </div>
          </div>
          <div className={s.section}>
            <Caption1>Mutual servers ({profile.mutual_guilds.length})</Caption1>
            <Body1>{profile.mutual_guilds.map((g) => g.name).join(", ") || "None"}</Body1>
          </div>
        </>
      )}
      {note && <MessageBar intent="success"><MessageBarBody>{note}</MessageBarBody></MessageBar>}
      {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      {mine ? (
        <div className={s.actions}>
          <Button appearance="primary" onClick={() => setEditing(true)}>
            Edit profile
          </Button>
        </div>
      ) : reporting ? (
        <div className={s.section}>
          <Field label={`Report ${displayName(u)}`} hint="Tell the person who runs the server what happened.">
            <Textarea value={reason} maxLength={500} rows={3} onChange={(_, d) => setReason(d.value)} aria-label="Report reason" />
          </Field>
          <div className={s.actions}>
            <Button appearance="primary" disabled={!reason.trim()} onClick={() => void act(async () => { await store.reportUser(userId, reason.trim()); setReporting(false); setReason(""); }, "Report sent. Thank you.")}>
              Send report
            </Button>
            <Button onClick={() => setReporting(false)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className={s.actions}>
          {profile.friendship === "none" && <Button appearance="primary" onClick={() => void act(() => store.requestFriend(userId), "Friend request sent.")}>Add friend</Button>}
          {profile.friendship === "pending_out" && <Button disabled>Request sent</Button>}
          {profile.friendship === "pending_in" && <Button appearance="primary" onClick={() => void act(() => store.acceptFriend(userId), "You are now friends.")}>Accept friend request</Button>}
          {profile.friendship === "friends" && <Button onClick={() => void act(() => store.removeFriend(userId), "Removed from friends.")}>Remove friend</Button>}
          <Button onClick={() => void act(async () => store.setIgnored(userId, !ignored), ignored ? "No longer ignored." : "Ignored: you won't see their messages on this PC.")}>{ignored ? "Stop ignoring" : "Ignore"}</Button>
          <Button onClick={() => void act(() => store.setBlocked(userId, !profile.blocked), profile.blocked ? "Unblocked." : "Blocked: they can't message or call you.")}>{profile.blocked ? "Unblock" : "Block"}</Button>
          <Button onClick={() => setReporting(true)}>Report</Button>
        </div>
      )}
    </div>
  );
}

/** Opens whenever anything calls openProfile(userId). */
export function ProfileHost() {
  const s = useStyles();
  const id = useProfileTarget();
  return (
    <Dialog open={id !== null} onOpenChange={(_, d) => !d.open && openProfile(null)}>
      <DialogSurface className={s.surface} aria-label="Profile">
        <DialogBody>
          <DialogTitle>Profile</DialogTitle>
          <DialogContent>{id !== null && <Body userId={id} />}</DialogContent>
          <DialogActions>
            <Button onClick={() => openProfile(null)}>Close</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
