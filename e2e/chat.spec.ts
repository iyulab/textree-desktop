/**
 * E2E — Chat workspace: multi-turn streaming + graceful degradation.
 *
 * Two run profiles (gate by env var — cannot share a single app instance):
 *
 *   HOST PRESENT:   TEXTREE_ASK_E2E=host   + app launched with TEXTREE_HOST_EXE set.
 *   HOST ABSENT:    TEXTREE_ASK_E2E=absent  + app launched WITHOUT TEXTREE_HOST_EXE.
 *   (default)       Both groups skip if the var is unset — prevents accidental noise in
 *                   the normal suite.
 *
 * Tests connect to the already-running Tauri app via CDP (the port dev:e2e chose) exactly as
 * all other E2E specs do. The ChatView only renders when Chat mode is active; every
 * test must open a vault, click a treeitem, and enter Chat mode first.
 *
 * Selectors come from ChatView.svelte:
 *   - Panel section:     section[aria-label="Chat about your notes"]
 *   - Consent button:    button "Enable local AI Q&A"  (text; no aria-label)
 *   - Question input:    aria-label="Question"
 *   - Send button:       aria-label="Send question"    (visible text is "Ask")
 *   - Stop button:       aria-label="Stop generating"  (same button while an answer streams; text "Stop")
 *   - Turn bubbles:      .chat-bubble
 *   - Assistant bubble:  .chat-turn.assistant .chat-bubble
 *   - Citations:         .chat-citation
 *   - Status:            [role="status"]
 *   - Error:             [role="alert"]
 *   - Chat toggle:       Ctrl+Shift+M (global shortcut) or button[aria-label="Switch to chat"] in .title header
 */
import { test, expect, type Browser, type Locator, type Page } from "@playwright/test";
import {
  connectToApp,
  loadVault,
  createTempVault,
  removeTempVault,
  readVaultFile,
  tauriInvoke,
} from "./helpers";

// ── Profile detection ────────────────────────────────────────────────────────
const PROFILE = process.env["TEXTREE_ASK_E2E"] ?? "";

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Poll host_status via Tauri IPC until status === "ready" AND generatorReady (max timeoutMs).
 * Used by the host-present profile to gate Q&A tests on model readiness.
 *
 * The generator loads lazily — the app only triggers it on the first question (chatStore.run
 * → prepare_generation). This prerequisite sends no question, so it must kick generation off
 * itself once the host is Ready; otherwise generatorReady never becomes true and the gate
 * would time out even on a healthy host.
 */
async function pollHostReady(page: Page, timeoutMs = 300_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const payload = await tauriInvoke<{ status: string; generatorReady: boolean }>(
      page,
      "host_status",
    ).catch(() => ({ status: "unavailable", generatorReady: false }));
    if (payload.status === "ready" && payload.generatorReady) return;
    if (payload.status === "ready" && !payload.generatorReady) {
      // Kick off the lazy generator load (idempotent; safe to call repeatedly).
      await tauriInvoke(page, "prepare_generation").catch(() => {});
    }
    if (payload.status === "unavailable") {
      throw new Error("Host status became unavailable while waiting for ready");
    }
    await new Promise<void>((r) => setTimeout(r, 2_000));
  }
  throw new Error(`Host did not reach "ready" + generatorReady within ${timeoutMs / 1000}s`);
}

/**
 * Set the generation consent flag in localStorage so the panel skips the
 * consent gate and renders the question input directly.
 */
async function setGenerationConsent(page: Page, value: boolean): Promise<void> {
  await page.evaluate(
    (v) => localStorage.setItem("ai-generation-consent", v ? "true" : "false"),
    value,
  );
}

/**
 * Clear localStorage keys related to AI consent so each test starts clean.
 */
async function clearAiConsent(page: Page): Promise<void> {
  await page.evaluate(() => {
    localStorage.removeItem("ai-generation-consent");
    localStorage.removeItem("ai-consent");
  });
}

// ── Vault fixture — short notes that yield a clear answer about photosynthesis ──

const ASK_VAULT_FILES: Record<string, string> = {
  "photosynthesis.md": [
    "# Photosynthesis",
    "",
    "Photosynthesis is the process by which plants convert sunlight into energy.",
    "Chlorophyll in leaves absorbs light and drives the conversion of CO2 and water into glucose.",
    "Oxygen is released as a by-product during photosynthesis.",
    "",
  ].join("\n"),
  "chlorophyll.md": [
    "# Chlorophyll",
    "",
    "Chlorophyll is the green pigment in plant cells responsible for capturing sunlight.",
    "It is found inside chloroplasts and is essential for photosynthesis.",
    "Without chlorophyll, plants cannot convert light into chemical energy.",
    "",
  ].join("\n"),
  "glucose.md": [
    "# Glucose",
    "",
    "Glucose is the sugar molecule produced by photosynthesis.",
    "Plants use glucose as a primary energy source for growth and metabolism.",
    "Excess glucose is stored as starch.",
    "",
  ].join("\n"),
};

// ── Helper: switch the open note into Chat mode ──────────────────────────────

async function enterChatMode(page: Page): Promise<void> {
  // The content-bar (.mode-btn "Chat") was removed; the canonical entry point is the
  // global Ctrl+Shift+M shortcut (mod+shift+m in commands.ts). The shortcut fires via
  // svelte:window onkeydown regardless of which non-form element has focus — safe to
  // call after any treeitem click or editor interaction (both are non-form elements).
  await page.keyboard.press("Control+Shift+M");
  await expect(page.locator('section[aria-label="Chat about your notes"]')).toBeVisible({
    timeout: 5_000,
  });
}

// ── Helper: ask until the answer cites what the question is about ──────────────

/**
 * A folder is indexed for the AI in the background when it opens (`reindex_vault`), so a question
 * asked at once can find nothing yet ("Still reading this folder", or "No related notes found" before
 * the AI helper has been told of the folder). Ask again until `cited` shows —
 * the same absorption the semantic spec gives the palette.
 */
async function askUntilCited(page: Page, panel: Locator, question: string, cited: Locator): Promise<void> {
  const nothing = panel.getByText(/^(No related notes found for this question\.|Still reading .+ — ask again in a moment\.)$/);
  await expect(async () => {
    await panel.getByRole("textbox", { name: /question/i }).fill(question);
    await page.getByRole("button", { name: /Send question/i }).click();
    await expect(nothing).toBeHidden({ timeout: 10_000 });
    await expect(cited.first().or(nothing)).toBeVisible({ timeout: 4 * 60_000 });
    await expect(cited.first()).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 4.5 * 60_000, intervals: [5_000] });
}

// ── HOST-PRESENT: multi-turn streaming + citations ───────────────────────────

let browser: Browser;
let page: Page;

test.describe("host-present: chat streams answers, keeps multi-turn history", () => {
  test.skip(PROFILE !== "host", "Set TEXTREE_ASK_E2E=host + launch with TEXTREE_HOST_EXE.");

  test.beforeAll(async () => {
    ({ browser, page } = await connectToApp());
  });

  test.afterAll(async () => {
    await browser?.close();
  });

  test("host reaches ready with generator loaded (prerequisite)", async () => {
    test.setTimeout(5 * 60_000 + 10_000);
    await pollHostReady(page, 5 * 60_000);
    const payload = await tauriInvoke<{ status: string; generatorReady: boolean }>(
      page,
      "host_status",
    );
    expect(payload.status).toBe("ready");
    expect(payload.generatorReady).toBe(true);
  });

  test("chat answers a question and shows citations; a follow-up keeps history", async () => {
    test.setTimeout(5 * 60_000);
    const vault = createTempVault(ASK_VAULT_FILES);
    try {
      await loadVault(page, vault);
      await expect(page.getByRole("treeitem", { name: /photosynthesis/i })).toBeVisible({
        timeout: 10_000,
      });
      await setGenerationConsent(page, true);
      await page.getByRole("treeitem", { name: /photosynthesis/i }).click();
      await expect(page.locator(".cm-content")).toBeVisible({ timeout: 5_000 });

      await enterChatMode(page);
      const panel = page.locator('section[aria-label="Chat about your notes"]');
      const input = panel.getByRole("textbox", { name: /question/i });
      await expect(input).toBeVisible({ timeout: 5_000 });

      // Turn 1 — cited, so its notes were found; the answer streamed non-trivial text.
      await askUntilCited(page, panel, "What is photosynthesis?", panel.locator(".chat-citation"));
      const answers = panel.locator(".chat-turn.assistant .chat-bubble");
      expect((await answers.last().innerText()).trim().length).toBeGreaterThan(10);

      const bubblesAfterTurn1 = await panel.locator(".chat-bubble").count();
      const answersAfterTurn1 = await answers.count();

      // Turn 2 — a SECOND assistant response must stream in (not just the user bubble),
      // and prior bubbles must be retained (history accumulates, not replaced).
      await input.fill("And what is the by-product?");
      await page.getByRole("button", { name: /Send question/i }).click();
      await expect
        .poll(async () => answers.count(), { timeout: 4 * 60_000 })
        .toBeGreaterThan(answersAfterTurn1);
      await expect(panel.locator(".chat-bubble").count()).resolves.toBeGreaterThan(
        bubblesAfterTurn1,
      );
    } finally {
      await clearAiConsent(page);
      removeTempVault(vault);
    }
  });

  test("Stop halts a streaming answer in place and keeps the partial text", async () => {
    test.setTimeout(6 * 60_000);
    const vault = createTempVault(ASK_VAULT_FILES);
    try {
      await loadVault(page, vault);
      await expect(page.getByRole("treeitem", { name: /photosynthesis/i })).toBeVisible({
        timeout: 10_000,
      });
      await setGenerationConsent(page, true);
      await page.getByRole("treeitem", { name: /photosynthesis/i }).click();
      await expect(page.locator(".cm-content")).toBeVisible({ timeout: 5_000 });

      await enterChatMode(page);
      const panel = page.locator('section[aria-label="Chat about your notes"]');
      const input = panel.getByRole("textbox", { name: /question/i });
      await expect(input).toBeVisible({ timeout: 5_000 });

      // A deliberately open-ended prompt so the answer streams long enough to interrupt.
      await input.fill("Explain photosynthesis in detail, step by step, at length.");
      await page.getByRole("button", { name: /Send question/i }).click();

      // While the answer streams, the send button toggles into a Stop control.
      const stopBtn = page.getByRole("button", { name: /Stop generating/i });
      await expect(stopBtn).toBeVisible({ timeout: 5 * 60_000 });

      // Wait until some text has streamed in, then stop mid-stream.
      await expect
        .poll(
          async () =>
            (await panel.locator(".chat-turn.assistant .chat-bubble").innerText()).trim().length,
          { timeout: 4 * 60_000 },
        )
        .toBeGreaterThan(5);
      await stopBtn.click();

      // Reverts to Ask (no longer busy), partial answer is preserved, and nothing errors.
      await expect(page.getByRole("button", { name: /Send question/i })).toBeVisible({
        timeout: 5_000,
      });
      await expect(page.locator('[role="alert"]')).toHaveCount(0);
      const afterLen = (
        await panel.locator(".chat-turn.assistant .chat-bubble").innerText()
      ).trim().length;
      expect(afterLen).toBeGreaterThan(0);
      // After Stop the answer is frozen — no more tokens arrive. Assert the rendered text is stable
      // (representation-agnostic: raw partial length vs rendered length are not comparable now that
      // completed answers render markdown).
      const settled = (await panel.locator(".chat-turn.assistant .chat-bubble").innerText()).trim();
      await page.waitForTimeout(1000);
      const settledAgain = (await panel.locator(".chat-turn.assistant .chat-bubble").innerText()).trim();
      expect(settledAgain).toBe(settled);
      expect(settledAgain.length).toBeGreaterThan(0);
    } finally {
      await clearAiConsent(page);
      removeTempVault(vault);
    }
  });

  test("Regenerate discards the last answer and streams a fresh one in its place", async () => {
    test.setTimeout(6 * 60_000);
    const vault = createTempVault(ASK_VAULT_FILES);
    try {
      await loadVault(page, vault);
      await expect(page.getByRole("treeitem", { name: /photosynthesis/i })).toBeVisible({
        timeout: 10_000,
      });
      await setGenerationConsent(page, true);
      await page.getByRole("treeitem", { name: /photosynthesis/i }).click();
      await expect(page.locator(".cm-content")).toBeVisible({ timeout: 5_000 });

      await enterChatMode(page);
      const panel = page.locator('section[aria-label="Chat about your notes"]');
      const input = panel.getByRole("textbox", { name: /question/i });
      await expect(input).toBeVisible({ timeout: 5_000 });

      await input.fill("What is glucose?");
      await page.getByRole("button", { name: /Send question/i }).click();
      await expect
        .poll(
          async () =>
            (await panel.locator(".chat-turn.assistant .chat-bubble").innerText()).trim().length,
          { timeout: 4 * 60_000 },
        )
        .toBeGreaterThan(10);
      await expect(page.getByRole("button", { name: /Send question/i })).toBeVisible({
        timeout: 4 * 60_000,
      });

      const regenBtn = page.getByRole("button", { name: /Regenerate response/i });
      await expect(regenBtn).toBeVisible({ timeout: 5_000 });
      const turnCountBefore = await panel.locator(".chat-turn").count();

      await regenBtn.click();

      // A fresh generation starts: the send control toggles to Stop and Regenerate hides
      // while busy (status leaves 'done').
      await expect(page.getByRole("button", { name: /Stop generating/i })).toBeVisible({
        timeout: 5_000,
      });
      await expect(regenBtn).toBeHidden();

      await expect(page.getByRole("button", { name: /Send question/i })).toBeVisible({
        timeout: 4 * 60_000,
      });
      // The assistant turn was replaced in place, not appended — turn count unchanged.
      expect(await panel.locator(".chat-turn").count()).toBe(turnCountBefore);
      const finalLen = (
        await panel.locator(".chat-turn.assistant .chat-bubble").innerText()
      ).trim().length;
      expect(finalLen).toBeGreaterThan(10);
      await expect(page.locator('[role="alert"]')).toHaveCount(0);
    } finally {
      await clearAiConsent(page);
      removeTempVault(vault);
    }
  });

  test("Regenerate after Stop starts a fresh full answer", async () => {
    test.setTimeout(6 * 60_000);
    const vault = createTempVault(ASK_VAULT_FILES);
    try {
      await loadVault(page, vault);
      await expect(page.getByRole("treeitem", { name: /photosynthesis/i })).toBeVisible({
        timeout: 10_000,
      });
      await setGenerationConsent(page, true);
      await page.getByRole("treeitem", { name: /photosynthesis/i }).click();
      await expect(page.locator(".cm-content")).toBeVisible({ timeout: 5_000 });

      await enterChatMode(page);
      const panel = page.locator('section[aria-label="Chat about your notes"]');
      const input = panel.getByRole("textbox", { name: /question/i });
      await expect(input).toBeVisible({ timeout: 5_000 });

      await input.fill("Explain photosynthesis in detail, step by step, at length.");
      await page.getByRole("button", { name: /Send question/i }).click();

      const stopBtn = page.getByRole("button", { name: /Stop generating/i });
      await expect(stopBtn).toBeVisible({ timeout: 5 * 60_000 });
      await expect
        .poll(
          async () =>
            (await panel.locator(".chat-turn.assistant .chat-bubble").innerText()).trim().length,
          { timeout: 4 * 60_000 },
        )
        .toBeGreaterThan(5);
      await stopBtn.click();

      const regenBtn = page.getByRole("button", { name: /Regenerate response/i });
      await expect(regenBtn).toBeVisible({ timeout: 5_000 });
      await regenBtn.click();

      await expect(page.getByRole("button", { name: /Stop generating/i })).toBeVisible({
        timeout: 5_000,
      });
      await expect(page.getByRole("button", { name: /Send question/i })).toBeVisible({
        timeout: 4 * 60_000,
      });
      const finalLen = (
        await panel.locator(".chat-turn.assistant .chat-bubble").innerText()
      ).trim().length;
      expect(finalLen).toBeGreaterThan(10);
      await expect(page.locator('[role="alert"]')).toHaveCount(0);
    } finally {
      await clearAiConsent(page);
      removeTempVault(vault);
    }
  });

  test("Shift+Enter inserts a newline in the composer; Enter alone sends", async () => {
    test.setTimeout(6 * 60_000);
    const vault = createTempVault(ASK_VAULT_FILES);
    try {
      await loadVault(page, vault);
      await expect(page.getByRole("treeitem", { name: /photosynthesis/i })).toBeVisible({
        timeout: 10_000,
      });
      await setGenerationConsent(page, true);
      await page.getByRole("treeitem", { name: /photosynthesis/i }).click();
      await expect(page.locator(".cm-content")).toBeVisible({ timeout: 5_000 });

      await enterChatMode(page);
      const panel = page.locator('section[aria-label="Chat about your notes"]');
      const input = panel.getByRole("textbox", { name: /question/i });
      await expect(input).toBeVisible({ timeout: 5_000 });

      const singleRowHeight = await input.evaluate((el) => el.getBoundingClientRect().height);

      await input.click();
      await input.type("What is glucose?");
      await input.press("Shift+Enter");
      await input.type("Please be brief.");

      // Still composing — nothing sent yet, newline preserved in the draft, and the box grew.
      await expect(panel.locator(".chat-turn.user")).toHaveCount(0);
      expect(await input.inputValue()).toBe("What is glucose?\nPlease be brief.");
      const grownHeight = await input.evaluate((el) => el.getBoundingClientRect().height);
      expect(grownHeight).toBeGreaterThan(singleRowHeight);

      await input.press("Enter");

      // Enter (no Shift) sends: a user turn appears with both lines, assistant streams.
      await expect(panel.locator(".chat-turn.user")).toHaveCount(1);
      await expect
        .poll(
          async () =>
            (await panel.locator(".chat-turn.assistant .chat-bubble").innerText()).trim().length,
          { timeout: 4 * 60_000 },
        )
        .toBeGreaterThan(5);
      await expect(page.getByRole("button", { name: /Send question/i })).toBeVisible({
        timeout: 4 * 60_000,
      });
    } finally {
      await clearAiConsent(page);
      removeTempVault(vault);
    }
  });

  test("streaming answer stays pinned to the bottom; scroll-up reveals the jump button", async () => {
    test.setTimeout(6 * 60_000);
    const vault = createTempVault(ASK_VAULT_FILES);
    try {
      await loadVault(page, vault);
      await expect(page.getByRole("treeitem", { name: /photosynthesis/i })).toBeVisible({
        timeout: 10_000,
      });
      await setGenerationConsent(page, true);
      await page.getByRole("treeitem", { name: /photosynthesis/i }).click();
      await expect(page.locator(".cm-content")).toBeVisible({ timeout: 5_000 });

      await enterChatMode(page);
      const panel = page.locator('section[aria-label="Chat about your notes"]');
      const input = panel.getByRole("textbox", { name: /question/i });
      await expect(input).toBeVisible({ timeout: 5_000 });

      await input.fill("Explain photosynthesis in detail, step by step, at length.");
      await page.getByRole("button", { name: /Send question/i }).click();

      // Wait for content to stream, then for the run to finish (button reverts to Ask).
      await expect
        .poll(
          async () =>
            (await panel.locator(".chat-turn.assistant .chat-bubble").innerText()).trim().length,
          { timeout: 4 * 60_000 },
        )
        .toBeGreaterThan(10);
      await expect(page.getByRole("button", { name: /Send question/i })).toBeVisible({
        timeout: 4 * 60_000,
      });

      const turns = panel.locator(".chat-turns");
      // Autofollow invariant: as content grew, the effect kept the transcript pinned to the end.
      // Holds trivially if it never overflowed, and is a real regression guard if it did.
      const pinned = await turns.evaluate(
        (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 48,
      );
      expect(pinned).toBe(true);

      // Jump button is meaningful only when the transcript overflows.
      const overflows = await turns.evaluate((el) => el.scrollHeight - el.clientHeight > 48);
      const scrollBtn = panel.locator(".chat-scrollbtn");
      if (overflows) {
        // The reader scrolls up with the wheel — their own hand, which is what unpins.
        await turns.hover();
        await page.mouse.wheel(0, -5000);
        await expect(scrollBtn).toBeVisible({ timeout: 3_000 });
        await scrollBtn.click();
        await expect(scrollBtn).toBeHidden({ timeout: 3_000 });
        const repinned = await turns.evaluate(
          (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 48,
        );
        expect(repinned).toBe(true);
      } else {
        // Not overflowing → nothing to jump to → button must stay hidden.
        await expect(scrollBtn).toBeHidden();
      }
    } finally {
      await clearAiConsent(page);
      removeTempVault(vault);
    }
  });

  test("clicking a citation opens that note and returns to Note mode", async () => {
    test.setTimeout(5 * 60_000);
    const vault = createTempVault(ASK_VAULT_FILES);
    try {
      await loadVault(page, vault);
      await expect(page.getByRole("treeitem", { name: /glucose/i })).toBeVisible({
        timeout: 10_000,
      });
      await setGenerationConsent(page, true);
      await page.getByRole("treeitem", { name: /glucose/i }).click();
      await expect(page.locator(".cm-content")).toBeVisible({ timeout: 5_000 });

      await enterChatMode(page);
      const panel = page.locator('section[aria-label="Chat about your notes"]');
      await askUntilCited(page, panel, "What is glucose?", panel.locator(".chat-citation"));

      const first = panel.locator(".chat-citation").first();
      const citedPath = await first.getAttribute("title");
      expect(citedPath).toBeTruthy();
      await first.click();
      // Returns to Note mode → editor visible.
      await expect(page.locator(".cm-content")).toBeVisible({ timeout: 5_000 });
      const stem = citedPath!.replace(/\\/g, "/").split("/").pop()!.replace(/\.md$/, "");
      await expect(page.locator(".title")).toContainText(stem, { timeout: 5_000 });
    } finally {
      await clearAiConsent(page);
      removeTempVault(vault);
    }
  });
});

// ── HOST-PRESENT: asking while the folder is still being read ───────────────

test.describe("host-present: a question asked while the folder is being read", () => {
  test.skip(PROFILE !== "host", "Set TEXTREE_ASK_E2E=host + launch with TEXTREE_HOST_EXE.");

  test.beforeAll(async () => {
    ({ browser, page } = await connectToApp());
  });

  test.afterAll(async () => {
    await browser?.close();
  });

  test("says it is still reading, and one Enter asks the same question again", async () => {
    test.setTimeout(10 * 60_000);
    await pollHostReady(page, 5 * 60_000);
    // One long note: nothing of the folder can be found until all of it is read.
    const passages = Array.from(
      { length: 2_500 },
      (_, i) => `Entry ${i}: the lighthouse keeper trimmed lamp ${i * 7} and logged a wind of ${i % 40} knots.`,
    );
    const vault = createTempVault({ "lighthouse/log.md": `# Lighthouse log\n\n${passages.join("\n\n")}\n` });
    try {
      await setGenerationConsent(page, true);
      await loadVault(page, vault);
      // A chat about a folder searches the index; one about a note reads the note itself.
      await page.getByRole("treeitem", { name: /lighthouse/i }).click();
      await enterChatMode(page);
      const panel = page.locator('section[aria-label="Chat about your notes"]');
      await expect(panel.locator(".chat-chip")).toContainText("lighthouse");

      const question = "What did the lighthouse keeper trim?";
      const input = panel.getByRole("textbox", { name: /question/i });
      await input.fill(question);
      await input.press("Enter");
      await expect(panel.getByText("Still reading this folder — ask again in a moment.")).toBeVisible({
        timeout: 15_000,
      });
      await expect(input).toHaveValue(question);
      await expect(panel.locator(".chat-turn")).toHaveCount(0);

      await askUntilCited(page, panel, question, panel.locator(".chat-citation"));
      await expect(panel.locator(".chat-turn.user")).toHaveCount(1);
    } finally {
      await clearAiConsent(page);
      removeTempVault(vault);
    }
  });
});

// ── HOST-PRESENT: a chat over every notes folder in the sidebar ─────────────

test.describe("host-present: a chat over all notes folders answers from the other folder", () => {
  test.skip(PROFILE !== "host", "Set TEXTREE_ASK_E2E=host + launch with TEXTREE_HOST_EXE.");

  test.beforeAll(async () => {
    ({ browser, page } = await connectToApp());
  });

  test.afterAll(async () => {
    await browser?.close();
  });

  test("a citation of a note in the other folder names that folder and opens the note there", async () => {
    test.setTimeout(5 * 60_000);
    await pollHostReady(page, 5 * 60_000);
    const work = createTempVault(ASK_VAULT_FILES);
    const home = createTempVault({
      "sourdough.md": [
        "# Sourdough",
        "",
        "A sourdough starter is fed equal weights of flour and water once a day.",
        "Kept at room temperature, its wild yeast and bacteria stay active and the bread rises.",
        "",
      ].join("\n"),
    });
    const homeLabel = home.split("/").pop()!;
    try {
      await loadVault(page, work);
      const added = await page.evaluate(
        (p) =>
          (window as unknown as { __textreeTest: { addRoot: (p: string) => Promise<boolean> } }).__textreeTest.addRoot(p),
        home,
      );
      expect(added).toBe(true);
      await expect(page.getByRole("region", { name: new RegExp(homeLabel) })).toBeVisible();
      await setGenerationConsent(page, true);
      await page.getByRole("treeitem", { name: /glucose/i }).click();
      await expect(page.locator(".cm-content")).toBeVisible({ timeout: 5_000 });

      await enterChatMode(page);
      const panel = page.locator('section[aria-label="Chat about your notes"]');
      await panel.getByRole("button", { name: "All notes folders" }).click();
      await expect(panel.locator(".chat-chip")).toContainText("All notes folders");
      // A summary is of one folder's scope: not offered here.
      await expect(panel.getByRole("button", { name: /Summarize/ })).toHaveCount(0);

      const cited = panel.locator(".chat-citation").filter({ hasText: `${homeLabel} › sourdough.md` });
      await askUntilCited(page, panel, "How often is a sourdough starter fed?", cited);
      await expect(cited).toHaveCount(1);

      await cited.click();
      await expect(page.locator(".cm-content")).toContainText("wild yeast", { timeout: 5_000 });
    } finally {
      await clearAiConsent(page);
      await loadVault(page, work); // alone again, for the specs after this one
      removeTempVault(work);
      removeTempVault(home);
    }
  });
});

// ── HOST-PRESENT: Save to note (folder summary → new note) ──────────────────

const SAVE_TO_NOTE_VAULT_FILES: Record<string, string> = {
  "garden/soil.md": [
    "# Soil",
    "",
    "Healthy garden soil is loose, dark, and rich in organic matter.",
    "Compost improves soil structure and feeds beneficial microbes.",
    "",
  ].join("\n"),
  "garden/watering.md": [
    "# Watering",
    "",
    "Most vegetables need about an inch of water per week.",
    "Watering deeply and less often encourages stronger root growth.",
    "",
  ].join("\n"),
};

test.describe("host-present: Save to note writes and opens a summary note", () => {
  test.skip(PROFILE !== "host", "Set TEXTREE_ASK_E2E=host + launch with TEXTREE_HOST_EXE.");

  let saveBrowser: Browser;
  let savePage: Page;

  test.beforeAll(async () => {
    ({ browser: saveBrowser, page: savePage } = await connectToApp());
  });

  test.afterAll(async () => {
    await saveBrowser?.close();
  });

  test("Save to note writes the summary to a new note and opens it", async () => {
    // Must comfortably exceed the sum of this test's own inner waits: pollHostReady (up to
    // 5 * 60_000) + the summary-stream expect.poll (up to 4 * 60_000) + the smaller fixed
    // timeouts below (~35s) + margin. Otherwise the outer timeout can fire first and mask a
    // real pass/fail behind a generic "test timeout exceeded".
    test.setTimeout(10 * 60_000);
    const vault = createTempVault(SAVE_TO_NOTE_VAULT_FILES);
    try {
      // Consent must be set before ChatView renders so the scopebar (and Summarize button) shows.
      await setGenerationConsent(savePage, true);
      await loadVault(savePage, vault);
      await expect(savePage.getByRole("treeitem", { name: /garden/i })).toBeVisible({
        timeout: 10_000,
      });

      // Select the folder (container node) so the chat scope pins to it, not to a single file —
      // mirrors folder-table.spec.ts's folder selection (chatScopeFromSelection() in +page.svelte
      // reads selectedNode.kind === "container" into a { kind: 'folder' } scope).
      await savePage.getByRole("treeitem", { name: /garden/i }).click();
      await enterChatMode(savePage);
      const panel = savePage.locator('section[aria-label="Chat about your notes"]');

      // Ensure the local generator is actually loaded before triggering a real summary —
      // otherwise Summarize would just sit in the 'preparing' gate.
      await pollHostReady(savePage, 5 * 60_000);

      const summarizeBtn = panel.getByRole("button", { name: "Summarize this scope" });
      await expect(summarizeBtn).toBeVisible({ timeout: 5_000 });
      await summarizeBtn.click();

      // Assistant summary turn streams in; wait for non-trivial content (same threshold the
      // multi-turn Q&A test above uses) before treating the summary as ready to save.
      await expect
        .poll(
          async () =>
            (await panel.locator(".chat-turn.assistant .chat-bubble").innerText()).trim().length,
          { timeout: 4 * 60_000 },
        )
        .toBeGreaterThan(10);

      const saveBtn = panel.getByRole("button", { name: "Save summary to a new note" });
      await expect(saveBtn).toBeVisible({ timeout: 5_000 });
      await saveBtn.click();

      // Lands in Note mode with the new summary note open: header title + editor visible.
      // The scope is the "garden" folder (chatScopeFromSelection() sets label = the selected
      // container node's name), so createNoteWithContent's target is
      // "garden/Summary of garden.md" (no collision on a fresh temp vault -> no " (1)" suffix).
      await expect(savePage.locator(".title")).toContainText("Summary of", { timeout: 10_000 });
      await expect(savePage.locator(".cm-content")).toBeVisible({ timeout: 5_000 });
      // The H1 is always in the initial viewport, so this lightly confirms Note mode rendered
      // the right document without relying on CodeMirror's virtualized viewport for content
      // further down the page.
      await expect(savePage.locator(".cm-content")).toContainText("# Summary of");

      // Assert the real proof of "writes the summary to a new note": the on-disk file. CodeMirror
      // 6 (constructed without viewportMargin: Infinity in src/lib/Editor.svelte) only renders the
      // viewport + margin, and "## Sources" sits at the bottom of a long summary note, so asserting
      // it via .cm-content can fail on a correct implementation once the note is long enough to be
      // virtualized. Reading the file directly is both flake-proof and more on-spec for this test.
      const noteContent = readVaultFile(vault, "garden/Summary of garden.md");
      expect(noteContent).toContain("# Summary of");
      expect(noteContent).toContain("## Sources");
    } finally {
      await clearAiConsent(savePage);
      removeTempVault(vault);
    }
  });
});

// ── HOST-ABSENT: graceful degradation ────────────────────────────────────────

test.describe("host-absent: chat degrades calmly, Note mode stays functional", () => {
  test.skip(
    PROFILE !== "absent",
    "Set TEXTREE_ASK_E2E=absent + launch WITHOUT TEXTREE_HOST_EXE.",
  );

  let absentBrowser: Browser;
  let absentPage: Page;

  test.beforeAll(async () => {
    ({ browser: absentBrowser, page: absentPage } = await connectToApp());
  });

  test.afterAll(async () => {
    await absentBrowser?.close();
  });

  test("host status is unavailable when no host exe is set", async () => {
    const payload = await tauriInvoke<{ status: string; generatorReady: boolean }>(
      absentPage,
      "host_status",
    );
    expect(payload.status).toBe("unavailable");
    expect(payload.generatorReady).toBe(false);
  });

  test("chat shows the consent gate calmly when not consented", async () => {
    const vault = createTempVault({ "lone.md": "# Lone\n\nJust a lone note.\n" });
    try {
      await loadVault(absentPage, vault);
      await clearAiConsent(absentPage);
      await absentPage.getByRole("treeitem", { name: /lone/i }).click();
      await expect(absentPage.locator(".cm-content")).toBeVisible({ timeout: 5_000 });
      await enterChatMode(absentPage);
      await expect(
        absentPage.getByRole("button", { name: /Enable local AI Q&A/i }),
      ).toBeVisible({ timeout: 3_000 });
      await expect(absentPage.locator('[role="alert"]')).toHaveCount(0);

      // Regression: the consent gate must still offer a way back to the note
      // (previously only the consented scopebar had a back button).
      const backButton = absentPage.getByRole("button", { name: /back to note/i });
      await expect(backButton).toBeVisible();
      await backButton.click();
      await expect(absentPage.locator(".cm-content")).toBeVisible({ timeout: 5_000 });
    } finally {
      removeTempVault(vault);
    }
  });

  test("chat shows 'preparing' (not a crash) when consented but host absent", async () => {
    const vault = createTempVault({
      "query-target.md": "# Query Target\n\nContent here.\n",
    });
    try {
      await setGenerationConsent(absentPage, true);
      await loadVault(absentPage, vault);
      await absentPage.getByRole("treeitem", { name: /query-target/i }).click();
      await expect(absentPage.locator(".cm-content")).toBeVisible({ timeout: 5_000 });
      await enterChatMode(absentPage);
      const panel = absentPage.locator('section[aria-label="Chat about your notes"]');
      const input = panel.getByRole("textbox", { name: /question/i });
      await input.fill("What topics are covered?");
      await absentPage.getByRole("button", { name: /Send question/i }).click();
      const statusMsg = absentPage.locator('[role="status"]');
      await expect(statusMsg).toBeVisible({ timeout: 5_000 });
      expect(await statusMsg.innerText()).toMatch(/preparing|Local AI/i);
      await expect(absentPage.locator('[role="alert"]')).toHaveCount(0);
    } finally {
      await clearAiConsent(absentPage);
      removeTempVault(vault);
    }
  });

  test("Note mode (editor + tree) stays fully functional with host absent", async () => {
    const vault = createTempVault({ "alpha.md": "# Alpha\n\nAlpha content.\n" });
    try {
      await loadVault(absentPage, vault);
      await absentPage.getByRole("treeitem", { name: /alpha/i }).click();
      await expect(absentPage.locator(".cm-content")).toBeVisible({ timeout: 5_000 });
      await absentPage.locator(".cm-content").click();
      await absentPage.keyboard.press("Control+End");
      await absentPage.keyboard.type(" host-absent-edit");
      await expect.poll(() => readVaultFile(vault, "alpha.md")).toContain("host-absent-edit");
    } finally {
      removeTempVault(vault);
    }
  });

  test("Summarize degrades gracefully (preparing state, no crash) without a host", async () => {
    // Consent must be set before ChatView renders so the scopebar (and Summarize button) is shown.
    const vault = createTempVault({ "summary-target.md": "# Summary Target\n\nSome content.\n" });
    try {
      await setGenerationConsent(absentPage, true);
      await loadVault(absentPage, vault);
      await absentPage.getByRole("treeitem", { name: /summary-target/i }).click();
      await expect(absentPage.locator(".cm-content")).toBeVisible({ timeout: 5_000 });
      await enterChatMode(absentPage);

      // Summarize button is visible inside the consented scopebar.
      const btn = absentPage.getByRole("button", { name: "Summarize this scope" });
      await expect(btn).toBeVisible({ timeout: 3_000 });
      await btn.click();

      // Host is absent → gate resolves to 'preparing' (status: "unavailable" → resolveGenerationGate).
      // The panel shows a [role="status"] message and no [role="alert"] (graceful, not a crash).
      const statusMsg = absentPage.locator('[role="status"]');
      await expect(statusMsg).toBeVisible({ timeout: 5_000 });
      expect(await statusMsg.innerText()).toMatch(/preparing|Local AI/i);
      await expect(absentPage.locator('[role="alert"]')).toHaveCount(0);

      // The chat panel (section) must still be visible — no navigation away or crash.
      await expect(
        absentPage.locator('section[aria-label="Chat about your notes"]'),
      ).toBeVisible();
    } finally {
      await clearAiConsent(absentPage);
      removeTempVault(vault);
    }
  });
});

// ── HOST-PRESENT: Summarize (human gate) ─────────────────────────────────────
//
// HUMAN GATE (host-present, real model — cannot be automated without a live host + loaded model):
//
// Manual procedure:
//   1. Launch the app with TEXTREE_HOST_EXE set and TEXTREE_ASK_E2E=host.
//   2. Open a vault with multiple notes (a folder with several .md files works best).
//   3. Click the folder in the tree to set it as the Chat scope.
//   4. Enter Chat mode; wait for the model to finish preparing (the status message clears).
//   5. Click "Summarize" (aria-label="Summarize this scope").
//   6. Verify: a synthetic user turn "Summarize "<folder-name>"" appears immediately.
//   7. Verify: an assistant turn streams tokens until 'done'; the bubble contains a coherent summary.
//   8. Verify: citations (.chat-citation) list the notes that contributed context.
//   9. Verify: the "Copy" button (aria-label="Copy summary") copies the assistant text to the clipboard.
//  10. Large folder (e.g. 20+ notes): verify the summary message or citation list shows "N of M notes"
//      truncation notice (budget-concat limit applied).
//
// Expected: no [role="alert"], chat panel stays visible throughout, summary is non-trivial text.
