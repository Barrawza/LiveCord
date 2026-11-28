import { useRef, useState } from "react";
import { Button, Caption1, Slider, Text, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import { Add24Regular, Delete16Regular, Play16Filled, Stop24Regular } from "@fluentui/react-icons";
import { MAX_SOUNDS, MAX_SOUND_SECONDS, checkSoundFile, previewSound } from "../core/soundboard";
import { trimQueue } from "../core/soundtrim";
import { errorText } from "../core/store";
import { prefsStore, soundStore, store, useAppState, usePrefs, useSounds } from "../hooks";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "10px", width: "min(320px, 80vw)" },
  grid: { display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "6px", maxHeight: "240px", overflowY: "auto" },
  clip: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    padding: "6px 8px",
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground3,
    cursor: "pointer",
    color: "inherit",
    font: "inherit",
    textAlign: "left",
    minWidth: 0,
    ":hover": { backgroundColor: tokens.colorBrandBackground2, border: `1px solid ${tokens.colorBrandStroke1}` },
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  clipName: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  row: { display: "flex", alignItems: "center", gap: "8px" },
  hint: { color: tokens.colorNeutralForeground3 },
});

/** The soundboard: upload short clips (up to 20 s) and play them into the call, so everybody hears them with your voice. */
export function SoundboardPanel() {
  const s = useStyles();
  const state = useAppState();
  const prefs = usePrefs();
  const { sounds, reload } = useSounds();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const inCall = state.myVoice !== null;

  /** Every picked file goes through the editor, where it can be cut down to the length limit. */
  const add = async (files: FileList | null) => {
    if (!files?.length) return;
    setError(null);
    const list = Array.from(files);
    let room = MAX_SOUNDS - sounds.length;
    const accepted: File[] = [];
    for (const f of list) {
      const problem = checkSoundFile(f, MAX_SOUNDS - room);
      if (problem) {
        setError(problem);
        continue;
      }
      accepted.push(f);
      room--;
    }
    if (accepted.length) trimQueue.push(accepted);
  };

  const play = async (id: string) => {
    setError(null);
    try {
      const data = await soundStore.data(id);
      if (!data) return setError("That sound is missing. Remove it and add it again.");
      if (inCall) {
        const ok = await store.playSound(id, data, prefs.soundboardVolume);
        if (!ok) setError("Could not play the sound into the call.");
      } else {
        await previewSound(data, prefs.soundboardVolume);
      }
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className={s.root} data-testid="soundboard">
      <div className={s.row}>
        <Text weight="semibold" style={{ flex: 1 }}>Soundboard</Text>
        <input ref={input} type="file" accept="audio/*" multiple hidden data-testid="sound-input" onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
        <Button size="small" appearance="primary" icon={<Add24Regular />} onClick={() => input.current?.click()}>
          Add sound
        </Button>
        {inCall && (
          <Tooltip content="Stop all sounds" relationship="label">
            <Button size="small" appearance="subtle" icon={<Stop24Regular />} onClick={() => store.stopSounds()} aria-label="Stop all sounds" />
          </Tooltip>
        )}
      </div>
      <Caption1 className={s.hint}>
        {inCall ? "Click a sound: everyone in the call hears it together with your voice." : "Join a call to play sounds for others. Clicking here only previews them for you."} Max {MAX_SOUND_SECONDS} seconds each: longer files can be trimmed when you add them.
      </Caption1>
      {sounds.length === 0 ? (
        <Caption1>No sounds yet. Add an MP3, WAV or OGG file.</Caption1>
      ) : (
        <div className={s.grid}>
          {sounds.map((snd) => (
            <div key={snd.id} style={{ display: "flex", gap: 2, alignItems: "center", minWidth: 0 }}>
              <button className={s.clip} onClick={() => void play(snd.id)} title={`${snd.name} (${snd.seconds}s)`} data-testid="sound-clip">
                <Play16Filled />
                <span className={s.clipName}>{snd.name}</span>
                <Caption1>{snd.seconds}s</Caption1>
              </button>
              <Tooltip content="Remove" relationship="label">
                <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={`Remove ${snd.name}`} onClick={() => void soundStore.remove(snd.id).then(reload)} />
              </Tooltip>
            </div>
          ))}
        </div>
      )}
      <div className={s.row}>
        <Caption1>Volume</Caption1>
        <Slider style={{ flex: 1 }} min={0} max={100} value={Math.round(prefs.soundboardVolume * 100)} onChange={(_, d) => prefsStore.set({ soundboardVolume: d.value / 100 })} aria-label="Soundboard volume" />
      </div>
      {error && <Caption1 style={{ color: tokens.colorPaletteRedForeground1 }} role="alert">{error}</Caption1>}
    </div>
  );
}
