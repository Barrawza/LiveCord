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
  ArrowDownload24Regular,
  Attach24Regular,
  Dismiss16Regular,
  EmojiSmileSlight24Regular,
  Gif24Regular,
  Image24Regular,
  Search24Regular,
  Send24Filled,
  Video24Regular,
} from "@fluentui/react-icons";
import { isGifUrl, type Gif } from "../core/gifs";
import { MAX_VIDEO_BYTES, formatSize, formatTime, isImage, isVideo, startsGroup, typingLabel, uploadLimit } from "../core/format";
import { displayName, typingUsers, userName } from "../core/state";
import type { Message } from "../core/types";
import { openProfile, store, useAppState, useNow } from "../hooks";
import { UserAvatar } from "./common";
import { EmojiPicker } from "./EmojiPicker";
import { GifPicker } from "./GifPicker";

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
  toolbar: { display: "flex", justifyContent: "flex-end", padding: "2px 12px 0" },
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
  chip: { display: "inline-flex", alignItems: "center", gap: "6px", alignSelf: "flex-start", padding: "2px 4px 2px 10px", borderRadius: tokens.borderRadiusCircular, backgroundColor: tokens.colorNeutralBackground3 },
  status: { height: "20px", padding: "0 20px 4px", color: tokens.colorNeutralForeground3 },
});

function AttachmentView({ message }: { message: Message }) {
  const s = useStyles();
  const [failed, setFailed] = useState(false);
  const a = message.attachment;
  if (!a) return null;
  const api = store.getApi();
  if (!api) return null;
  if (isVideo(a.mime)) {
    return <video className={s.video} src={api.fileUrl(a.id)} controls preload="metadata" aria-label={a.filename} data-testid="video-attachment" />;
  }
  if (isImage(a.mime) && !failed) {
    return (
      <a href={api.fileUrl(a.id)} target="_blank" rel="noreferrer noopener" title={a.filename}>
        <img className={s.image} src={api.fileUrl(a.id)} alt={a.filename} loading="lazy" onError={() => setFailed(true)} />
      </a>
    );
  }
  const download = async () => {
    try {
      const blob = await api.fileBlob(a.id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = a.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      store.setNotice(e instanceof Error ? e.message : "Download failed");
    }
  };
  return (
    <div className={s.file}>
      <Attach24Regular />
      <div>
        <Text block>{a.filename}</Text>
        <Caption1>{formatSize(a.size)}</Caption1>
      </div>
      <Tooltip content="Download" relationship="label">
        <Button appearance="subtle" icon={<ArrowDownload24Regular />} onClick={() => void download()} aria-label={`Download ${a.filename}`} />
      </Tooltip>
    </div>
  );
}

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
  const [file, setFile] = useState<File | null>(null);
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
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  const dark = typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;

  useEffect(() => {
    setDraft("");
    setFile(null);
    setSearchOpen(false);
    setQuery("");
    setHits(null);
  }, [channelId]);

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
    const attached = file;
    if ((!text && !attached) || sending) return;
    setSending(true);
    setDraft(""); // clear right away so the input empties as the message appears
    try {
      setProgress(attached ? 0 : null);
      await store.sendMessage(channelId, text, attached ?? undefined, attached ? setProgress : undefined);
      setFile(null);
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
      await store.sendMessage(channelId, gif.url);
    } catch (e) {
      store.setNotice(e instanceof Error ? e.message : "Could not send the GIF");
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  const pickFile = (f: File | undefined) => {
    if (!f) return;
    const limit = uploadLimit(f);
    if (f.size > limit) {
      store.setNotice(`“${f.name}” is ${formatSize(f.size)}. The limit is ${formatSize(limit)}${isVideo(f.type) ? "" : " (videos can be up to 250 MB)"}.`);
      return;
    }
    if (f.size === 0) {
      store.setNotice(`“${f.name}” is empty.`);
      return;
    }
    setFile(f);
  };

  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  const onDrop = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 1) store.setNotice("One file per message: attached the first one.");
    pickFile(files[0]);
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
        <Tooltip content="Search messages" relationship="label">
          <Button appearance="subtle" size="small" icon={<Search24Regular />} aria-label="Search messages" aria-pressed={searchOpen} onClick={() => setSearchOpen((o) => !o)} />
        </Tooltip>
      </div>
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
      <div className={s.list} ref={listRef} role="log" aria-live="polite" style={searchOpen ? { display: "none" } : undefined}>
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
          const head = startsGroup(visible[i - 1], m);
          return (
            <div key={m.id} className={mergeClasses(s.row, head && s.rowStart, "msg-in")}>
              <div className={s.gutter}>
                {head ? <UserAvatar userId={m.author.id} name={displayName(m.author)} /> : <span className={s.hoverTime}>{formatTime(m.created_at, now).slice(-5)}</span>}
              </div>
              <div className={s.body}>
                {head && (
                  <div className={s.header}>
                    <button className={s.author} onClick={() => openProfile(m.author.id)} aria-label={`Open profile of ${displayName(m.author)}`}>{displayName(m.author)}</button>
                    <Caption1 style={{ color: tokens.colorNeutralForeground3 }}>{formatTime(m.created_at, now)}</Caption1>
                  </div>
                )}
                {isGifUrl(m.content) ? (
                  <a href={m.content.trim()} target="_blank" rel="noreferrer noopener">
                    <img className={s.gif} src={m.content.trim()} alt="GIF" loading="lazy" />
                  </a>
                ) : (
                  m.content && <Text className={s.text} block>{m.content}</Text>
                )}
                <AttachmentView message={m} />
              </div>
            </div>
          );
        })}
      </div>
      <div className={s.status} aria-live="polite">
        <Caption1>{typing}</Caption1>
      </div>
      <div className={s.composerWrap}>
        {progress !== null && <ProgressBar value={progress} aria-label="Upload progress" data-testid="upload-progress" />}
        {file && (
          <span className={s.chip}>
            <Attach24Regular />
            <Caption1>
              {file.name} ({formatSize(file.size)})
            </Caption1>
            <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} onClick={() => setFile(null)} aria-label="Remove attachment" />
          </span>
        )}
        <div className={s.composer}>
          <input
            ref={fileInput}
            type="file"
            data-testid="file-input"
            hidden
            onChange={(e) => {
              pickFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <input ref={photoInput} type="file" accept="image/*" hidden onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ""; }} />
          <input ref={videoInput} data-testid="video-input" type="file" accept="video/*" hidden onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ""; }} />
          <Menu>
            <MenuTrigger disableButtonEnhancement>
              <Button appearance="subtle" icon={<Add24Regular />} aria-label="Attach a file" />
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem icon={<Attach24Regular />} onClick={() => fileInput.current?.click()}>Upload a file (up to 25 MB)</MenuItem>
                <MenuItem icon={<Image24Regular />} onClick={() => photoInput.current?.click()}>Send a photo</MenuItem>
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
              const f = Array.from(e.clipboardData.files)[0];
              if (f) {
                e.preventDefault();
                pickFile(f);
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
              disabled={sending || (!draft.trim() && !file)}
              onClick={() => void send()}
              aria-label="Send message"
            />
          </Tooltip>
        </div>
      </div>
    </section>
  );
}
