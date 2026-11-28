import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  Body1,
  Button,
  Caption1,
  Input,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  ProgressBar,
  Spinner,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Subtitle2,
  Text,
  Textarea,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  Add24Regular,
  ArrowReply16Regular,
  Attach24Regular,
  Dismiss16Regular,
  Pin16Filled,
  Pin16Regular,
  Pin24Regular,
  PinOff16Regular,
  EmojiSmileSlight24Regular,
  Gif24Regular,
  Image24Regular,
  Search24Regular,
  Send24Filled,
  Video24Regular,
} from "@fluentui/react-icons";
import { isGifUrl, type Gif } from "../core/gifs";
import { MAX_VIDEO_BYTES, formatSize, formatTime, isVideo, startsGroup, typingLabel, uploadLimit } from "../core/format";
import { displayName, typingUsers, userName } from "../core/state";
import type { Message } from "../core/types";

const MAX_FILES = 10;
import { openProfile, store, useAppState, useNow } from "../hooks";
import { UserAvatar } from "./common";
import { EmojiPicker } from "./EmojiPicker";
import { GifPicker } from "./GifPicker";
import { MessageMedia } from "./MessageMedia";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", flex: 1, minWidth: 0, minHeight: 0, position: "relative" },
  list: { flex: 1, overflowY: "auto", padding: "8px 16px 0" },
  empty: { display: "grid", placeItems: "center", height: "100%", color: tokens.colorNeutralForeground3 },
  row: { display: "flex", gap: "12px", padding: "2px 8px", borderRadius: tokens.borderRadiusMedium, ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover } },
  rowStart: { marginTop: "12px" },
  gutter: { width: "32px", flexShrink: 0, display: "flex", justifyContent: "center" },
  hoverTime: { color: tokens.colorNeutralForeground4, fontSize: tokens.fontSizeBase100, visibility: "hidden", paddingTop: "4px" },
  body: { minWidth: 0, flex: 1 },
  header: { display: "flex", alignItems: "baseline", gap: "8px" },
  text: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  image: { maxWidth: "min(360px, 100%)", maxHeight: "300px", borderRadius: tokens.borderRadiusLarge, marginTop: "4px", display: "block" },
  file: {
    display: "inline-flex",
    alignItems: "center",
    gap: "8px",
    marginTop: "4px",
    padding: "8px 12px",
    borderRadius: tokens.borderRadiusLarge,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground3,
  },
  gif: { maxWidth: "min(320px, 100%)", maxHeight: "260px", borderRadius: tokens.borderRadiusLarge, marginTop: "4px", display: "block" },
  video: { maxWidth: "min(480px, 100%)", maxHeight: "340px", borderRadius: tokens.borderRadiusLarge, marginTop: "4px", display: "block", backgroundColor: "#000" },
  toolbar: { display: "flex", justifyContent: "flex-end", gap: "2px", padding: "2px 12px 0" },
  rowPos: { position: "relative" },
  replyMe: {
    backgroundColor: tokens.colorBrandBackground2,
    boxShadow: `inset 3px 0 0 ${tokens.colorBrandStroke1}`,
    ":hover": { backgroundColor: tokens.colorBrandBackground2Hover },
  },
  quote: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    maxWidth: "100%",
    padding: "1px 8px",
    marginBottom: "2px",
    background: "none",
    border: "none",
    borderLeft: `3px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: "2px",
    color: tokens.colorNeutralForeground3,
    font: "inherit",
    fontSize: tokens.fontSizeBase200,
    textAlign: "left",
    cursor: "pointer",
    ":hover": { color: tokens.colorNeutralForeground1 },
  },
  quoteText: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 },
  replyBar: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "4px 6px 4px 12px",
    borderRadius: "14px 14px 4px 4px",
    backgroundColor: tokens.colorNeutralBackground3,
    borderLeft: `3px solid ${tokens.colorBrandStroke1}`,
  },
  pinTag: { color: tokens.colorBrandForeground1, display: "inline-flex", verticalAlign: "middle" },
  searchPanel: { flex: 1, overflowY: "auto", padding: "8px 16px", display: "flex", flexDirection: "column", gap: "8px" },
  hit: { padding: "6px 10px", borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground3 },
  drop: {
    position: "absolute",
    inset: "8px",
    zIndex: 5,
    display: "grid",
    placeItems: "center",
    borderRadius: tokens.borderRadiusXLarge,
    border: `3px dashed ${tokens.colorBrandStroke1}`,
    backgroundColor: tokens.colorNeutralBackground1Hover,
    pointerEvents: "none",
    fontSize: tokens.fontSizeBase500,
  },
  author: { cursor: "pointer", background: "none", border: "none", padding: 0, font: "inherit", color: "inherit", fontWeight: 600, ":hover": { textDecorationLine: "underline" } },
  composerWrap: { padding: "8px 16px 12px", display: "flex", flexDirection: "column", gap: "6px", width: "100%", maxWidth: "920px", alignSelf: "center", boxSizing: "border-box" },
  composer: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    padding: "4px 6px",
    borderRadius: "22px",
    backgroundColor: tokens.colorNeutralBackground3,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    ":focus-within": { border: `1px solid ${tokens.colorBrandStroke1}` },
  },
  textarea: { flex: 1, backgroundColor: "transparent", border: "none", boxShadow: "none", outline: "none", "::after": { display: "none" } },
  popover: { padding: "8px" },
  chips: { display: "flex", flexWrap: "wrap", gap: "6px" },
  chip: { display: "inline-flex", alignItems: "center", gap: "6px", alignSelf: "flex-start", padding: "2px 4px 2px 10px", borderRadius: tokens.borderRadiusCircular, backgroundColor: tokens.colorNeutralBackground3 },
  status: { height: "20px", padding: "0 20px 4px", color: tokens.colorNeutralForeground3 },
});

export function ChatView({ channelId, title, subtitle }: { channelId: number; title: string; subtitle?: string }) {
  const s = useStyles();
  const state = useAppState();
  const now = useNow(1000);
  const messages = state.messages[channelId];
  const loaded = state.loaded[channelId];
  const hasMore = state.hasMore[channelId];
  const meId = state.session?.user.id ?? 0;

  const listRef = useRef<HTMLDivElement>(null);
  const prev = useRef<{ channelId: number; firstId?: number; lastId?: number; height: number }>({ channelId, height: 0 });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const photoInput = useRef<HTMLInputElement>(null);
  const videoInput = useRef<HTMLInputElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Message[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  const dark = typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;

  useEffect(() => {
    setDraft("");
    setFiles([]);
    setSearchOpen(false);
    setPinsOpen(false);
    setReplyTo(null);
    setQuery("");
    setHits(null);
  }, [channelId]);

  // Pinning: anyone in a DM or group; in a server only its owner (the server enforces the same rule).
  const guildOfChannel = state.guilds.find((g) => g.channels.some((c) => c.id === channelId));
  const canPin = !guildOfChannel || guildOfChannel.owner_id === meId;
  const pins = state.pins[channelId];

  const togglePins = () => {
    const open = !pinsOpen;
    setPinsOpen(open);
    if (open) {
      setSearchOpen(false);
      store.loadPins(channelId).catch((e: unknown) => store.setNotice(e instanceof Error ? e.message : "Could not load pinned messages"));
    }
  };

  const togglePin = (m: Message) =>
    store.setPinned(channelId, m.id, !m.pinned).catch((e: unknown) => store.setNotice(e instanceof Error ? e.message : "Could not change the pin"));

  const startReply = (m: Message) => {
    setReplyTo(m);
    textRef.current?.focus();
  };

  /** Scroll to the quoted message and flash it (only possible when it is loaded). */
  const jumpTo = (id: number) => {
    const el = document.getElementById(`msg-${id}`);
    if (!el) {
      store.setNotice("That message is further back: use “Load older messages” to reach it.");
      return;
    }
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.animate([{ backgroundColor: "rgba(255,200,0,0.35)" }, { backgroundColor: "transparent" }], { duration: 1600 });
  };

  const runSearch = async () => {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    try {
      setHits(await store.searchMessages(channelId, q));
    } catch (e) {
      store.setNotice(e instanceof Error ? e.message : "Search failed");
    } finally {
      setSearching(false);
    }
  };

  // Keep scroll sensible: jump to bottom on open and on own/near-bottom new messages;
  // preserve position when older history is prepended.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || !messages) return;
    const p = prev.current;
    const first = messages[0]?.id;
    const last = messages[messages.length - 1]?.id;
    if (p.channelId !== channelId || p.lastId === undefined) {
      el.scrollTop = el.scrollHeight;
    } else if (first !== undefined && p.firstId !== undefined && first < p.firstId) {
      el.scrollTop += el.scrollHeight - p.height;
    } else if (last !== p.lastId) {
      const nearBottom = p.height - el.scrollTop - el.clientHeight < 160;
      const mine = messages[messages.length - 1]?.author.id === meId;
      if (nearBottom || mine) el.scrollTop = el.scrollHeight;
    }
    prev.current = { channelId, firstId: first, lastId: last, height: el.scrollHeight };
  }, [messages, channelId, meId]);

  const loadOlder = useCallback(async () => {
    setLoadingOlder(true);
    try {
      await store.loadOlder(channelId);
    } catch (e) {
      store.setNotice(e instanceof Error ? e.message : "Could not load older messages");
    } finally {
      setLoadingOlder(false);
    }
  }, [channelId]);

  const send = async () => {
    const text = draft.trim();
    const attached = files;
    if ((!text && attached.length === 0) || sending) return;
    setSending(true);
    setDraft(""); // clear right away so the input empties as the message appears
    try {
      setProgress(attached.length ? 0 : null);
      const replying = replyTo?.id;
      await store.sendMessage(channelId, text, attached, attached.length ? setProgress : undefined, replying);
      setFiles([]);
      setReplyTo((cur) => (cur?.id === replying ? null : cur));
    } catch (e) {
      setDraft((d) => d || text); // give the text back unless the user already started typing again
      store.setNotice(e instanceof Error ? e.message : "Message failed to send");
    } finally {
      setSending(false);
      setProgress(null);
    }
  };

  const insertEmoji = (emoji: string) => {
    const el = textRef.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    const next = draft.slice(0, start) + emoji + draft.slice(end);
    if (next.length > 4000) return;
    setDraft(next);
    store.notifyTyping(channelId);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };

  const sendGif = async (gif: Gif) => {
    setGifOpen(false);
    try {
      await store.sendMessage(channelId, gif.url, undefined, undefined, replyTo?.id);
      setReplyTo(null);
    } catch (e) {
      store.setNotice(e instanceof Error ? e.message : "Could not send the GIF");
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape" && replyTo) {
      setReplyTo(null);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  /** Adds files to the message (up to 10), skipping any that are empty or over the size limit. */
  const pickFiles = (list: FileList | File[] | null | undefined) => {
    const incoming = Array.from(list ?? []);
    if (incoming.length === 0) return;
    const ok: File[] = [];
    for (const f of incoming) {
      const limit = uploadLimit(f);
      if (f.size > limit) {
        store.setNotice(`“${f.name}” is ${formatSize(f.size)}. The limit is ${formatSize(limit)}${isVideo(f.type) ? "" : " (videos can be up to 250 MB)"}.`);
      } else if (f.size === 0) {
        store.setNotice(`“${f.name}” is empty.`);
      } else ok.push(f);
    }
    setFiles((cur) => {
      const merged = [...cur, ...ok];
      if (merged.length > MAX_FILES) store.setNotice(`At most ${MAX_FILES} files per message: kept the first ${MAX_FILES}.`);
      return merged.slice(0, MAX_FILES);
    });
  };

  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  const onDrop = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    pickFiles(Array.from(e.dataTransfer.files));
    textRef.current?.focus();
  };

  const ignored = state.ignored;
  const visible = messages?.filter((m) => !ignored.includes(m.author.id));
  const typing = typingLabel(typingUsers(state, channelId, now).map((id) => userName(state, id)));

  return (
    <section
      className={s.root}
      aria-label={title}
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth.current++;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (hasFiles(e)) e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={onDrop}
    >
      {dragging && (
        <div className={s.drop} data-testid="drop-overlay">
          Drop to attach
        </div>
      )}
      <div className={s.toolbar}>
        <Tooltip content="Pinned messages" relationship="label">
          <Button appearance="subtle" size="small" icon={<Pin24Regular />} aria-label="Pinned messages" aria-pressed={pinsOpen} onClick={togglePins} />
        </Tooltip>
        <Tooltip content="Search messages" relationship="label">
          <Button
            appearance="subtle"
            size="small"
            icon={<Search24Regular />}
            aria-label="Search messages"
            aria-pressed={searchOpen}
            onClick={() => {
              setSearchOpen((o) => !o);
              setPinsOpen(false);
            }}
          />
        </Tooltip>
      </div>
      {pinsOpen && (
        <div className={s.searchPanel} data-testid="pins-panel">
          <Subtitle2>Pinned messages</Subtitle2>
          {pins === undefined && <Spinner size="tiny" />}
          {pins?.length === 0 && <Caption1>Nothing is pinned yet. Hover a message and press the pin button{canPin ? "" : " (only the server owner can pin here)"}.</Caption1>}
          {pins?.map((m) => (
            <div key={m.id} className={s.hit} data-testid="pin-item">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Caption1 style={{ flex: 1 }}>
                  {displayName(m.author)} · {formatTime(m.created_at, now)}
                </Caption1>
                {canPin && (
                  <Button size="small" appearance="subtle" icon={<PinOff16Regular />} aria-label="Unpin message" onClick={() => void togglePin(m)}>
                    Unpin
                  </Button>
                )}
              </div>
              {m.content && <Text block className={s.text}>{m.content}</Text>}
              {(m.attachments?.length ?? (m.attachment ? 1 : 0)) > 0 && <Caption1>📎 {m.attachments?.length ?? 1} attachment(s)</Caption1>}
            </div>
          ))}
        </div>
      )}
      {searchOpen && (
        <div className={s.searchPanel} data-testid="search-panel">
          <Input
            value={query}
            autoFocus
            placeholder="Search this conversation"
            aria-label="Search text"
            contentAfter={<Button size="small" appearance="transparent" icon={searching ? <Spinner size="tiny" /> : <Search24Regular />} aria-label="Run search" onClick={() => void runSearch()} />}
            onChange={(_, d) => setQuery(d.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void runSearch();
            }}
          />
          {hits?.length === 0 && <Caption1>No messages found.</Caption1>}
          {hits?.map((m) => (
            <div key={m.id} className={s.hit} data-testid="search-hit">
              <Caption1>
                {displayName(m.author)} · {formatTime(m.created_at, now)}
              </Caption1>
              <Text block className={s.text}>{m.content}</Text>
            </div>
          ))}
        </div>
      )}
      <div className={s.list} ref={listRef} role="log" aria-live="polite" style={searchOpen || pinsOpen ? { display: "none" } : undefined}>
        {!loaded && (
          <div className={s.empty}>
            <Spinner label="Loading messages…" />
          </div>
        )}
        {loaded && hasMore && (
          <div style={{ textAlign: "center", padding: "8px" }}>
            <Button appearance="subtle" onClick={() => void loadOlder()} disabled={loadingOlder}>
              {loadingOlder ? <Spinner size="tiny" /> : "Load older messages"}
            </Button>
          </div>
        )}
        {loaded && messages && messages.length === 0 && (
          <div className={s.empty}>
            <div style={{ textAlign: "center" }}>
              <Subtitle2 block>{title}</Subtitle2>
              <Body1>{subtitle ?? "This is the start of the conversation. Say hello!"}</Body1>
            </div>
          </div>
        )}
        {visible?.map((m, i) => {
          const quoted = m.reply_to ?? null;
          // a reply to something I wrote looks different for me (the person being answered)
          const toMe = !!quoted && quoted.author?.id === meId && m.author.id !== meId;
          const head = startsGroup(visible[i - 1], m) || !!quoted;
          return (
            <div
              key={m.id}
              id={`msg-${m.id}`}
              data-testid="message-row"
              data-reply-to-me={toMe ? "true" : undefined}
              data-pinned={m.pinned ? "true" : undefined}
              className={mergeClasses(s.row, s.rowPos, "msg-row", head && s.rowStart, toMe && s.replyMe, "msg-in")}
            >
              <div className="msg-actions" role="toolbar" aria-label="Reply and pin actions">
                <Tooltip content="Reply" relationship="label">
                  <Button size="small" appearance="subtle" icon={<ArrowReply16Regular />} aria-label="Reply" onClick={() => startReply(m)} />
                </Tooltip>
                {canPin && (
                  <Tooltip content={m.pinned ? "Unpin" : "Pin"} relationship="label">
                    <Button size="small" appearance="subtle" icon={m.pinned ? <PinOff16Regular /> : <Pin16Regular />} aria-label={m.pinned ? "Unpin message" : "Pin message"} onClick={() => void togglePin(m)} />
                  </Tooltip>
                )}
              </div>
              <div className={s.gutter}>
                {head ? <UserAvatar userId={m.author.id} name={displayName(m.author)} /> : <span className={s.hoverTime}>{formatTime(m.created_at, now).slice(-5)}</span>}
              </div>
              <div className={s.body}>
                {head && (
                  <div className={s.header}>
                    <button className={s.author} onClick={() => openProfile(m.author.id)} aria-label={`Open profile of ${displayName(m.author)}`}>{displayName(m.author)}</button>
                    <Caption1 style={{ color: tokens.colorNeutralForeground3 }}>{formatTime(m.created_at, now)}</Caption1>
                    {m.pinned && <span className={s.pinTag} title="Pinned" aria-label="Pinned"><Pin16Filled /></span>}
                    {toMe && <Caption1 style={{ color: tokens.colorBrandForeground1 }}>replied to you</Caption1>}
                  </div>
                )}
                {quoted && (
                  <button className={s.quote} data-testid="reply-quote" onClick={() => jumpTo(quoted.id)} aria-label="Go to the original message">
                    <ArrowReply16Regular />
                    {quoted.missing ? (
                      <span className={s.quoteText}>Original message was deleted</span>
                    ) : (
                      <>
                        <strong>{quoted.author ? displayName(quoted.author) : "?"}</strong>
                        <span className={s.quoteText}>{quoted.content || (quoted.has_attachment ? "Attachment" : "")}</span>
                      </>
                    )}
                  </button>
                )}
                {isGifUrl(m.content) ? (
                  <a href={m.content.trim()} target="_blank" rel="noreferrer noopener">
                    <img className={s.gif} src={m.content.trim()} alt="GIF" loading="lazy" />
                  </a>
                ) : (
                  m.content && <Text className={s.text} block>{m.content}</Text>
                )}
                <MessageMedia message={m} />
              </div>
            </div>
          );
        })}
      </div>
      <div className={s.status} aria-live="polite">
        <Caption1>{typing}</Caption1>
      </div>
      <div className={s.composerWrap}>
        {replyTo && (
          <div className={s.replyBar} data-testid="reply-bar">
            <ArrowReply16Regular />
            <Caption1 style={{ minWidth: 0, flex: 1 }} truncate wrap={false}>
              Replying to <strong>{displayName(replyTo.author)}</strong>: {replyTo.content || "Attachment"}
            </Caption1>
            <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} aria-label="Cancel reply" onClick={() => setReplyTo(null)} />
          </div>
        )}
        {progress !== null && <ProgressBar value={progress} aria-label="Upload progress" data-testid="upload-progress" />}
        {files.length > 0 && (
          <div className={s.chips} data-testid="attachment-chips">
            {files.map((f, i) => (
              <span className={s.chip} key={`${f.name}-${i}`}>
                <Attach24Regular />
                <Caption1>
                  {f.name} ({formatSize(f.size)})
                </Caption1>
                <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`} />
              </span>
            ))}
          </div>
        )}
        <div className={s.composer}>
          <input
            ref={fileInput}
            type="file"
            data-testid="file-input"
            hidden
            multiple
            onChange={(e) => {
              pickFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <input ref={photoInput} data-testid="photo-input" type="file" accept="image/*" multiple hidden onChange={(e) => { pickFiles(e.target.files); e.target.value = ""; }} />
          <input ref={videoInput} data-testid="video-input" type="file" accept="video/*" hidden onChange={(e) => { pickFiles(e.target.files); e.target.value = ""; }} />
          <Menu>
            <MenuTrigger disableButtonEnhancement>
              <Button appearance="subtle" icon={<Add24Regular />} aria-label="Attach a file" />
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem icon={<Attach24Regular />} onClick={() => fileInput.current?.click()}>Upload a file (up to 25 MB)</MenuItem>
                <MenuItem icon={<Image24Regular />} onClick={() => photoInput.current?.click()}>Send photos</MenuItem>
                <MenuItem icon={<Video24Regular />} onClick={() => videoInput.current?.click()}>Send a video (up to {formatSize(MAX_VIDEO_BYTES)})</MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
          <Textarea
            ref={textRef}
            className={s.textarea}
            style={{ border: "none", background: "transparent", boxShadow: "none" }}
            textarea={{ style: { backgroundColor: "transparent" } }}
            appearance="outline"
            resize="none"
            rows={1}
            value={draft}
            maxLength={4000}
            placeholder={`Message ${title}`}
            aria-label={`Message ${title}`}
            onChange={(_, d) => {
              setDraft(d.value);
              if (d.value) store.notifyTyping(channelId);
            }}
            onKeyDown={onKey}
            onPaste={(e) => {
              const pasted = Array.from(e.clipboardData.files);
              if (pasted.length) {
                e.preventDefault();
                pickFiles(pasted);
              }
            }}
          />
          <Tooltip content="Send a photo" relationship="label">
            <Button appearance="subtle" icon={<Image24Regular />} aria-label="Send a photo" onClick={() => photoInput.current?.click()} />
          </Tooltip>
          <Tooltip content="Send a video (up to 250 MB)" relationship="label">
            <Button appearance="subtle" icon={<Video24Regular />} aria-label="Send a video" onClick={() => videoInput.current?.click()} />
          </Tooltip>
          <Popover open={emojiOpen} onOpenChange={(_, d) => setEmojiOpen(d.open)} positioning="above-end" trapFocus>
            <PopoverTrigger disableButtonEnhancement>
              <Tooltip content="Emoji" relationship="label">
                <Button appearance="subtle" icon={<EmojiSmileSlight24Regular />} aria-label="Emoji" />
              </Tooltip>
            </PopoverTrigger>
            <PopoverSurface className={s.popover}>
              <EmojiPicker dark={dark} onPick={insertEmoji} />
            </PopoverSurface>
          </Popover>
          <Popover open={gifOpen} onOpenChange={(_, d) => setGifOpen(d.open)} positioning="above-end" trapFocus>
            <PopoverTrigger disableButtonEnhancement>
              <Tooltip content="GIF" relationship="label">
                <Button appearance="subtle" icon={<Gif24Regular />} aria-label="GIF" />
              </Tooltip>
            </PopoverTrigger>
            <PopoverSurface className={s.popover}>{gifOpen && <GifPicker onPick={(g) => void sendGif(g)} />}</PopoverSurface>
          </Popover>
          <Tooltip content="Send (Enter)" relationship="label">
            <Button
              appearance="primary"
              icon={sending ? <Spinner size="tiny" /> : <Send24Filled />}
              disabled={sending || (!draft.trim() && files.length === 0)}
              onClick={() => void send()}
              aria-label="Send message"
            />
          </Tooltip>
        </div>
      </div>
    </section>
  );
}
