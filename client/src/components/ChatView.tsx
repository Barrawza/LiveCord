import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  Body1,
  Button,
  Caption1,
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
import { ArrowDownload24Regular, Attach24Regular, Dismiss16Regular, EmojiSmileSlight24Regular, Gif24Regular, Send24Filled } from "@fluentui/react-icons";
import { isGifUrl, type Gif } from "../core/gifs";
import { MAX_UPLOAD_BYTES, formatSize, formatTime, isImage, startsGroup, typingLabel } from "../core/format";
import { typingUsers, userName } from "../core/state";
import type { Message } from "../core/types";
import { store, useAppState, useNow } from "../hooks";
import { UserAvatar } from "./common";
import { EmojiPicker } from "./EmojiPicker";
import { GifPicker } from "./GifPicker";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", flex: 1, minWidth: 0, minHeight: 0 },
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
  composerWrap: { padding: "8px 16px 4px", display: "flex", flexDirection: "column", gap: "6px" },
  composer: {
    display: "flex",
    alignItems: "flex-end",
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
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  const dark = typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;

  useEffect(() => {
    setDraft("");
    setFile(null);
  }, [channelId]);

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
      await store.sendMessage(channelId, text, attached ?? undefined);
      setFile(null);
    } catch (e) {
      setDraft((d) => d || text); // give the text back unless the user already started typing again
      store.setNotice(e instanceof Error ? e.message : "Message failed to send");
    } finally {
      setSending(false);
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
    if (f.size > MAX_UPLOAD_BYTES) {
      store.setNotice(`“${f.name}” is ${formatSize(f.size)}. The limit is ${formatSize(MAX_UPLOAD_BYTES)}.`);
      return;
    }
    if (f.size === 0) {
      store.setNotice(`“${f.name}” is empty.`);
      return;
    }
    setFile(f);
  };

  const typing = typingLabel(typingUsers(state, channelId, now).map((id) => userName(state, id)));

  return (
    <section className={s.root} aria-label={title}>
      <div className={s.list} ref={listRef} role="log" aria-live="polite">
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
        {messages?.map((m, i) => {
          const head = startsGroup(messages[i - 1], m);
          return (
            <div key={m.id} className={mergeClasses(s.row, head && s.rowStart, "msg-in")}>
              <div className={s.gutter}>
                {head ? <UserAvatar userId={m.author.id} name={m.author.username} /> : <span className={s.hoverTime}>{formatTime(m.created_at, now).slice(-5)}</span>}
              </div>
              <div className={s.body}>
                {head && (
                  <div className={s.header}>
                    <Text weight="semibold">{m.author.username}</Text>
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
            hidden
            onChange={(e) => {
              pickFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <Tooltip content="Attach a file (up to 25 MB)" relationship="label">
            <Button appearance="subtle" icon={<Attach24Regular />} onClick={() => fileInput.current?.click()} aria-label="Attach a file" />
          </Tooltip>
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
