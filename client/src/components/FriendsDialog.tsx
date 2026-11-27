import { useState } from "react";
import { Button, Caption1, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Input, Tab, TabList, Text, makeStyles } from "@fluentui/react-components";
import { displayName } from "../core/state";
import { errorText } from "../core/store";
import type { User } from "../core/types";
import { openProfile, store, useAppState } from "../hooks";
import { UserAvatar } from "./common";

const useStyles = makeStyles({
  surface: { width: "min(520px, 94vw)" },
  list: { display: "flex", flexDirection: "column", gap: "6px", paddingTop: "10px", minHeight: "220px" },
  row: { display: "flex", alignItems: "center", gap: "10px" },
  grow: { flex: 1, minWidth: 0, cursor: "pointer", background: "none", border: "none", textAlign: "left", color: "inherit", font: "inherit", padding: 0 },
});

export function FriendsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useStyles();
  const state = useAppState();
  const [tab, setTab] = useState<"friends" | "requests" | "blocked" | "add">("friends");
  const [name, setName] = useState("");
  const [result, setResult] = useState<User[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { friends, incoming, outgoing } = state.friends;
  const known = (id: number) => state.guilds.flatMap((g) => g.members).concat(state.dms.flatMap((d) => d.members ?? [])).find((m) => m.id === id);

  const person = (u: User, buttons: React.ReactNode) => (
    <div className={s.row} key={u.id} data-testid="friend-row">
      <UserAvatar userId={u.id} name={displayName(u)} online={state.online[u.id] ?? false} />
      <button className={s.grow} onClick={() => openProfile(u.id)}>
        <Text block>{displayName(u)}</Text>
        <Caption1>{state.presence[u.id]?.activity ? `Playing ${state.presence[u.id]?.activity}` : `@${u.username}`}</Caption1>
      </button>
      {buttons}
    </div>
  );
  const run = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      setMsg(errorText(e));
    }
  };
  const search = async () => {
    setMsg(null);
    try {
      const r = (await store.getApi()?.searchUsers(name.trim())) ?? [];
      setResult(r.filter((u) => u.id !== state.session?.user.id));
      if (r.length === 0) setMsg("Nobody found with that name.");
    } catch (e) {
      setMsg(errorText(e));
    }
  };

  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface className={s.surface}>
        <DialogBody>
          <DialogTitle>Friends</DialogTitle>
          <DialogContent>
            <TabList selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as typeof tab)}>
              <Tab value="friends">All ({friends.length})</Tab>
              <Tab value="requests">Requests ({incoming.length + outgoing.length})</Tab>
              <Tab value="blocked">Blocked ({state.blocked.length})</Tab>
              <Tab value="add">Add friend</Tab>
            </TabList>
            <div className={s.list}>
              {tab === "friends" && (friends.length === 0 ? <Caption1>No friends yet. Open someone&apos;s profile and press “Add friend”.</Caption1> : friends.map((u) => person(u, <Button size="small" onClick={() => void run(() => store.removeFriend(u.id))}>Remove</Button>)))}
              {tab === "requests" && (
                <>
                  {incoming.map((u) =>
                    person(u, <><Button size="small" appearance="primary" onClick={() => void run(() => store.acceptFriend(u.id))}>Accept</Button><Button size="small" onClick={() => void run(() => store.removeFriend(u.id))}>Decline</Button></>),
                  )}
                  {outgoing.map((u) => person(u, <Button size="small" onClick={() => void run(() => store.removeFriend(u.id))}>Cancel</Button>))}
                  {incoming.length + outgoing.length === 0 && <Caption1>No pending requests.</Caption1>}
                </>
              )}
              {tab === "blocked" && (state.blocked.length === 0 ? <Caption1>You haven&apos;t blocked anyone.</Caption1> : state.blocked.map((id) => {
                const u = known(id) ?? { id, username: `user ${id}` };
                return person(u, <Button size="small" onClick={() => void run(() => store.setBlocked(id, false))}>Unblock</Button>);
              }))}
              {tab === "add" && (
                <>
                  <Input value={name} placeholder="Username" aria-label="Find a user" onChange={(_, d) => setName(d.value)} onKeyDown={(e) => e.key === "Enter" && void search()} contentAfter={<Button size="small" appearance="transparent" onClick={() => void search()}>Search</Button>} />
                  {result?.map((u) => person(u, <Button size="small" appearance="primary" onClick={() => void run(() => store.requestFriend(u.id))}>Add</Button>))}
                </>
              )}
              {msg && <Caption1>{msg}</Caption1>}
            </div>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Close</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
