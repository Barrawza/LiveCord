import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  Body1,
  Button,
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
  Radio,
  RadioGroup,
  Spinner,
  Tab,
  TabList,
  Tag,
  TagGroup,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { useAsyncAction, store, useAppState } from "../hooks";
import { UserAvatar } from "./common";
import type { User } from "../core/types";

const useStyles = makeStyles({
  form: { display: "flex", flexDirection: "column", gap: "12px" },
  results: { display: "flex", flexDirection: "column", maxHeight: "220px", overflowY: "auto" },
  resultRow: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "6px 8px",
    borderRadius: tokens.borderRadiusMedium,
    cursor: "pointer",
    border: "none",
    background: "transparent",
    color: "inherit",
    textAlign: "left",
    font: "inherit",
    ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover },
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  code: {
    fontFamily: "Consolas, monospace",
    fontSize: tokens.fontSizeBase400,
    padding: "10px 12px",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground3,
    userSelect: "all",
  },
});

function FormDialog({
  open,
  title,
  submitLabel,
  onClose,
  onSubmit,
  busy,
  error,
  disabled,
  children,
}: {
  open: boolean;
  title: string;
  submitLabel: string;
  onClose: () => void;
  onSubmit: () => void;
  busy: boolean;
  error: string | null;
  disabled?: boolean;
  children: ReactNode;
}) {
  const s = useStyles();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!busy && !disabled) onSubmit();
  };
  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface>
        <form onSubmit={submit}>
          <DialogBody>
            <DialogTitle>{title}</DialogTitle>
            <DialogContent className={s.form}>
              {children}
              {error && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" type="button" onClick={onClose}>
                Cancel
              </Button>
              <Button appearance="primary" type="submit" disabled={busy || disabled}>
                {busy ? <Spinner size="tiny" /> : submitLabel}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}

export function AddServerDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<"create" | "join">("create");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const { busy, error, run } = useAsyncAction();

  useEffect(() => {
    if (open) {
      setName("");
      setCode("");
    }
  }, [open]);

  const submit = async () => {
    const ok = await run(() => (tab === "create" ? store.createGuild(name) : store.joinGuild(code)));
    if (ok) onClose();
  };

  return (
    <FormDialog
      open={open}
      title="Add a server"
      submitLabel={tab === "create" ? "Create" : "Join"}
      onClose={onClose}
      onSubmit={() => void submit()}
      busy={busy}
      error={error}
      disabled={tab === "create" ? !name.trim() : !code.trim()}
    >
      <TabList selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as "create" | "join")}>
        <Tab value="create">Create</Tab>
        <Tab value="join">Join with invite</Tab>
      </TabList>
      {tab === "create" ? (
        <Field label="Server name">
          <Input value={name} onChange={(_, d) => setName(d.value)} autoFocus maxLength={100} />
        </Field>
      ) : (
        <Field label="Invite code" hint="Ask a member of the server to create one for you">
          <Input value={code} onChange={(_, d) => setCode(d.value)} autoFocus />
        </Field>
      )}
    </FormDialog>
  );
}

export function AddChannelDialog({
  open,
  guildId,
  onClose,
}: {
  open: boolean;
  guildId: number;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"text" | "voice">("text");
  const { busy, error, run } = useAsyncAction();

  useEffect(() => {
    if (open) {
      setName("");
      setKind("text");
    }
  }, [open]);

  return (
    <FormDialog
      open={open}
      title="Create channel"
      submitLabel="Create"
      onClose={onClose}
      onSubmit={() => void run(() => store.createChannel(guildId, name, kind)).then((ok) => ok && onClose())}
      busy={busy}
      error={error}
      disabled={!name.trim()}
    >
      <RadioGroup value={kind} onChange={(_, d) => setKind(d.value as "text" | "voice")} layout="horizontal">
        <Radio value="text" label="Text" />
        <Radio value="voice" label="Voice" />
      </RadioGroup>
      <Field label="Channel name">
        <Input value={name} onChange={(_, d) => setName(d.value)} autoFocus maxLength={100} />
      </Field>
    </FormDialog>
  );
}

export function InviteDialog({
  open,
  guildId,
  onClose,
}: {
  open: boolean;
  guildId: number;
  onClose: () => void;
}) {
  const s = useStyles();
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const { busy, error, run } = useAsyncAction();

  useEffect(() => {
    if (!open) return;
    setCode(null);
    setCopied(false);
    void run(async () => setCode(await store.createInvite(guildId)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, guildId]);

  const copy = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      store.setNotice("Could not copy automatically. Select the code and copy it with Ctrl+C.");
    }
  };

  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Invite people</DialogTitle>
          <DialogContent className={s.form}>
            <Body1>Share this code. People paste it under “Add a server → Join with invite”.</Body1>
            {busy && <Spinner size="small" />}
            {code && <div className={s.code}>{code}</div>}
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={() => void copy()} disabled={!code}>
              {copied ? "Copied" : "Copy code"}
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

export function NewChatDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useStyles();
  const state = useAppState();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<User[]>([]);
  const [picked, setPicked] = useState<User[]>([]);
  const [groupName, setGroupName] = useState("");
  const [searchError, setSearchError] = useState<string | null>(null);
  const seq = useRef(0);
  const { busy, error, run } = useAsyncAction();
  const me = state.session?.user.id;

  useEffect(() => {
    if (open) {
      setQuery("");
      setResults([]);
      setPicked([]);
      setGroupName("");
      setSearchError(null);
    }
  }, [open]);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      return;
    }
    const mine = ++seq.current;
    const t = setTimeout(() => {
      store
        .getApi()
        ?.searchUsers(q)
        .then((r) => {
          if (seq.current === mine) {
            setResults(r.filter((u) => u.id !== me));
            setSearchError(null);
          }
        })
        .catch((e: unknown) => {
          if (seq.current === mine) setSearchError(e instanceof Error ? e.message : "Search failed");
        });
    }, 250);
    return () => clearTimeout(t);
  }, [query, me]);

  const toggle = (u: User) =>
    setPicked((p) => (p.some((x) => x.id === u.id) ? p.filter((x) => x.id !== u.id) : [...p, u]));

  return (
    <FormDialog
      open={open}
      title="New message"
      submitLabel={picked.length > 1 ? "Create group" : "Start chat"}
      onClose={onClose}
      onSubmit={() =>
        void run(async () => {
          await store.openDm(
            picked.map((u) => u.id),
            picked.length > 1 ? groupName.trim() || undefined : undefined,
          );
        }).then((ok) => ok && onClose())
      }
      busy={busy}
      error={error ?? searchError}
      disabled={picked.length === 0}
    >
      <Field label="Find people" hint="Pick one person for a direct message, or several for a group (up to 20)">
        <Input value={query} onChange={(_, d) => setQuery(d.value)} autoFocus placeholder="Search by username" />
      </Field>
      {picked.length > 0 && (
        <TagGroup onDismiss={(_, d) => setPicked((p) => p.filter((u) => String(u.id) !== d.value))}>
          {picked.map((u) => (
            <Tag key={u.id} value={String(u.id)} dismissible>
              {u.username}
            </Tag>
          ))}
        </TagGroup>
      )}
      <div className={s.results} role="listbox" aria-label="Search results">
        {results.map((u) => (
          <button
            type="button"
            key={u.id}
            role="option"
            aria-selected={picked.some((x) => x.id === u.id)}
            className={s.resultRow}
            onClick={() => toggle(u)}
          >
            <UserAvatar userId={u.id} photo={u.avatar ?? null} name={u.username} online={state.online[u.id] ?? false} />
            <span>{u.username}</span>
            {picked.some((x) => x.id === u.id) && <Tag size="extra-small">Selected</Tag>}
          </button>
        ))}
        {query.trim() && results.length === 0 && !searchError && (
          <Body1 style={{ color: tokens.colorNeutralForeground3, padding: "6px 8px" }}>No people found</Body1>
        )}
      </div>
      {picked.length > 1 && (
        <Field label="Group name (optional)">
          <Input value={groupName} onChange={(_, d) => setGroupName(d.value)} maxLength={100} />
        </Field>
      )}
    </FormDialog>
  );
}
