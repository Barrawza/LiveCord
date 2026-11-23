import { useEffect, useRef } from "react";
import { Picker } from "emoji-picker-element";
import dataSource from "emoji-picker-element-data/en/emojibase/data.json?url";

/** Emoji grid with search and skin tones. The emoji database is bundled, so nothing is fetched from the internet. */
export function EmojiPicker({ onPick, dark }: { onPick: (emoji: string) => void; dark: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const cb = useRef(onPick);
  cb.current = onPick;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const picker = new Picker({ dataSource, locale: "en" });
    picker.classList.add(dark ? "dark" : "light");
    picker.style.width = "100%";
    picker.style.height = "340px";
    const on = (e: Event) => {
      const unicode = (e as CustomEvent<{ unicode?: string }>).detail?.unicode;
      if (unicode) cb.current(unicode);
    };
    picker.addEventListener("emoji-click", on);
    el.appendChild(picker);
    return () => {
      picker.removeEventListener("emoji-click", on);
      picker.remove();
    };
  }, [dark]);

  return <div ref={host} data-testid="emoji-picker" style={{ width: "340px", maxWidth: "100%" }} />;
}
