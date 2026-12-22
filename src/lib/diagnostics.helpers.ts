// What the app says about diagnostics, and when. Pure — the state is in diagnostics.svelte.ts.
import type { Diagnostics } from "./ipc";

export const WHAT_IS_SENT =
  "Textree sends us a signal when it starts and a report when something in it fails — never your notes, file names, searches or location.";

/** Shown until the person has answered. A build that cannot send has nothing to tell. */
export function needsNotice(d: Diagnostics | null): boolean {
  return d !== null && d.available && d.send === null;
}

/** The Settings line: what is happening now, in words. */
export function diagnosticsLine(d: Diagnostics | null): string {
  if (d === null) return "";
  if (!d.available) return "This build sends no diagnostics.";
  if (d.send === null) return "Nothing is sent until you choose.";
  return d.send
    ? "On. What is sent is written first to a file in the app's log folder, where you can read it."
    : "Off. Nothing is sent, and what fails while this is off is never sent later.";
}
