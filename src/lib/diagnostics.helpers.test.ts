import { describe, expect, it } from "vitest";
import { diagnosticsLine, needsNotice } from "./diagnostics.helpers";

describe("diagnostics", () => {
  it("tells the person once: only where something can be sent and they have not answered", () => {
    expect(needsNotice(null)).toBe(false);
    expect(needsNotice({ available: false, send: null })).toBe(false);
    expect(needsNotice({ available: true, send: null })).toBe(true);
    expect(needsNotice({ available: true, send: true })).toBe(false);
    expect(needsNotice({ available: true, send: false })).toBe(false);
  });

  it("never says diagnostics are on when nothing is sent", () => {
    expect(diagnosticsLine({ available: true, send: true })).toMatch(/^On\./);
    expect(diagnosticsLine({ available: true, send: false })).toMatch(/^Off\./);
    expect(diagnosticsLine({ available: true, send: null })).toMatch(/^Nothing is sent/);
    expect(diagnosticsLine({ available: false, send: true })).toMatch(/sends no diagnostics/);
  });
});
