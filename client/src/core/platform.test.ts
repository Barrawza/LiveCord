import { describe, expect, it } from "vitest";
import { isWindows11 } from "./platform";

describe("isWindows11", () => {
  it("recognises Windows 11 and rejects Windows 10 and junk", () => {
    expect(isWindows11("13.0.0")).toBe(true);
    expect(isWindows11("15.0.0")).toBe(true);
    expect(isWindows11("10.0.0")).toBe(false);
    expect(isWindows11("0.3.0")).toBe(false);
    expect(isWindows11("")).toBe(false);
    expect(isWindows11(undefined)).toBe(false);
    expect(isWindows11("abc")).toBe(false);
  });
});
