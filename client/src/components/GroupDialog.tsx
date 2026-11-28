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
  Text,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { Crown16Filled, PersonAdd24Regular, PersonDelete16Regular, SignOut24Regular } from "@fluentui/react-icons";
import { displayName } from "../core/state";
import { errorText } from "../core/store";
import type { User } from "../core/types";
import { openProfile, store, useAppState } from "../hooks";
import { UserAvatar } from "./common";

const useStyles = makeStyles({
  stack: { display: "flex", flexDirection: "column", gap: "10px" },
  member: { display: "flex", alignItems: "center", gap: "10px", padding: "4px 6px", borderRadius: tokens.borderRadiusMedium },
  grow: { flex: 1, minWidth: 0 },
  list: { display: "flex", flexDirection: "column", maxHeight: "260px", overflowY: "auto" },
  crown: { color: tokens.colorPaletteYellowForeground2, display: "inline-flex" },
});

/**
 * Members of a group chat. The person who made the group is its admin: they can add people and
 * remove (kick) others. Everyone can leave.
 */
export function GroupDialog({ open, channelId, onClose }: { open: boolean; channelId: number; onClose: () => void }) {
  const s = useStyles();
  const state = useAppState();
  const channel = state.dms.find((c) => c.id === channelId);
  const meId = state.session?.user.id ?? 0;
  const isAdmin = channel?.owner_id === meId;
  const members = channel?.members ?? [];
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<User[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    if (open) {
      setQuery("");
      setResults([]);
      setError(null);
    }
  }, [open]);

  useEffect(() => {
    const q = query.trim();
    if (!open || !isAdmin || !q) {
      setResults([]);
      return;
    }
    const mine = ++seq.current;
    const t = setTimeout(() => {
      store
        .getApi()
        ?.searchUsers(q)
        .then((r) => {
          if (seq.current === mine) setResults(r.filter((u) => !members.some((m) => m.id === u.id)));
        })
        .catch((e: unknown) => {
          if (seq.current === mine) setError(errorText(e));
        });
    }, 250);
    return () => clearTimeout(t);
  }, [query, open, isAdmin, members]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (!channel) return null;

  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface aria-label="Group members" data-testid="group-dialog">
        <DialogBody>
          <DialogTitle>{channel.name}</DialogTitle>
          <DialogContent className={s.stack}>
            <Caption1>
              {members.length} member{members.length === 1 ? "" : "s"}. {isAdmin ? "You made this group, so you can add and remove people." : "Only the person who made the group can add or remove people."}
            </Caption1>
            <div className={s.list}>
              {members.map((m) => (
                <div className={s.member} key={m.id} data-testid="group-member">
                  <UserAvatar userId={m.id} name={displayName(m)} online={m.id === meId ? state.connection === "open" : (state.online[m.id] ?? false)} />
                  <button
                    className={s.grow}
                    onClick={() => openProfile(m.id)}
                    style={{ background: "none", border: "none", color: "inherit", font: "inherit", textAlign: "left", cursor: "pointer", padding: 0 }}
                    aria-label={`Open profile of ${displayName(m)}`}
                  >
                    <Text block truncate wrap={false}>
                      {displayName(m)}
                      {m.id === meId ? " (you)" : ""}
                    </Text>
                  </button>
                  {channel.owner_id === m.id && (
                    <span className={s.crown} title="Group admin" aria-label="Group admin">
                      <Crown16Filled />
                    </span>
                  )}
                  {isAdmin && m.id !== meId && (
                    <Button size="small" appearance="subtle" icon={<PersonDelete16Regular />} disabled={busy} aria-label={`Remove ${displayName(m)} from the group`} onClick={() => void act(() => store.removeGroupMember(channelId, m.id))}>
                      Remove
                    </Button>
                  )}
                </div>
              ))}
            </div>
            {isAdmin && (
              <>
                <Field label="Add people" hint={members.length >= 20 ? "The group is full (20 people)." : "Search by username"}>
                  <Input value={query} onChange={(_, d) => setQuery(d.value)} placeholder="Search by username" disabled={members.length >= 20} />
                </Field>
                <div className={s.list}>
                  {results.map((u) => (
                    <div className={s.member} key={u.id} data-testid="group-candidate">
                      <UserAvatar userId={u.id} name={displayName(u)} />
                      <Text className={s.grow} truncate wrap={false}>{displayName(u)}</Text>
                      <Button size="small" appearance="primary" icon={<PersonAdd24Regular />} disabled={busy} onClick={() => void act(() => store.addGroupMembers(channelId, [u.id]).then(() => setQuery("")))}>
                        Add
                      </Button>
                    </div>
                  ))}
                </div>
              </>
            )}
            {error && (
              <Body1 style={{ color: tokens.colorPaletteRedForeground1 }} role="alert">
                {error}
              </Body1>
            )}
          </DialogContent>
          <DialogActions>
            <Button
              appearance="secondary"
              icon={<SignOut24Regular />}
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await store.removeGroupMember(channelId, meId);
                  onClose();
                })
              }
            >
              Leave group
            </Button>
            <Button appearance="primary" onClick={onClose}>
              Done
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
