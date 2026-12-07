import { describe, it, expect } from "vitest";
import { excludeSelf } from "./relatedNotes.helpers";

describe("excludeSelf", () => {
  it("removes the current note and maps fields", () => {
    const hits = [
      { path: "a.md", snippet: "", score: 0.9 },
      { path: "self.md", snippet: "", score: 1.0 },
    ];
    const out = excludeSelf(hits, "self.md");
    expect(out).toEqual([{ path: "a.md", score: 0.9 }]);
  });
  it("lists a note found by several of its passages once, by the best", () => {
    const hits = [
      { path: "long.md", snippet: "", score: 0.9 },
      { path: "b.md", snippet: "", score: 0.8 },
      { path: "long.md", snippet: "", score: 0.7 },
    ];
    expect(excludeSelf(hits, "self.md")).toEqual([
      { path: "long.md", score: 0.9 },
      { path: "b.md", score: 0.8 },
    ]);
  });
  it("is case-insensitive on path", () => {
    const hits = [{ path: "Self.MD", snippet: "", score: 1 }];
    expect(excludeSelf(hits, "self.md")).toEqual([]);
  });
});
