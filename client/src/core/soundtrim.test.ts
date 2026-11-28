import { describe, expect, it } from "vitest";
import { clampRange, encodeWav, peaksOf, sliceChannels } from "./soundtrim";

describe("sound trimming", () => {
  it("keeps the selection inside the clip and within 20 seconds", () => {
    expect(clampRange(0, 30, 30)).toEqual({ start: 0, end: 20 });
    expect(clampRange(5, 40, 30)).toEqual({ start: 5, end: 25 });
    expect(clampRange(-3, 4, 10)).toEqual({ start: 0, end: 4 });
    expect(clampRange(9.99, 9.99, 10)).toEqual({ start: 9.9, end: 10 });
    expect(clampRange(2, 2, 10)).toEqual({ start: 2, end: 2.1 });
  });

  it("slices every channel by time", () => {
    const ch = Float32Array.from({ length: 100 }, (_, i) => i / 100);
    const [cut] = sliceChannels([ch], 100, 0.25, 0.5);
    expect(cut.length).toBe(25);
    expect(cut[0]).toBeCloseTo(0.25);
  });

  it("writes a valid 16-bit WAV with the right length", () => {
    const wav = encodeWav([new Float32Array(8000).fill(0.5), new Float32Array(8000).fill(-0.5)], 8000);
    const v = new DataView(wav);
    const tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
    expect([tag(0), tag(8), tag(12), tag(36)]).toEqual(["RIFF", "WAVE", "fmt ", "data"]);
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(8000);
    expect(v.getUint32(40, true)).toBe(8000 * 2 * 2);
    expect(wav.byteLength).toBe(44 + 8000 * 2 * 2);
    expect(v.getInt16(44, true)).toBeGreaterThan(16000);
    expect(v.getInt16(46, true)).toBeLessThan(-16000);
  });

  it("computes waveform peaks", () => {
    const ch = new Float32Array(100);
    ch[10] = 0.8;
    ch[90] = -1;
    const p = peaksOf(ch, 10);
    expect(p).toHaveLength(10);
    expect(p[1]).toBeCloseTo(0.8);
    expect(p[9]).toBe(1);
    expect(p[5]).toBe(0);
  });
});
