<script lang="ts">
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { onMount, tick, untrack } from "svelte";
  import {
    notesBackedUp,
    chooseFolder,
    openVault,
    closeRoot,
    revealRoot,
    registerRoot,
    type RootId,
    ensureDefaultVault,
    workspaceAdd,
    workspaceList,
    workspaceRemove,
    workspaceRelabel,
    workspaceSetAi,
    workspaceRelocate,
    type WorkspaceRoot,
    workspaceReorder,
    type Workspace,
    listTree,
    readNote,
    writeNote,
    createUntitledNote,
    createNoteWithContent,
    createFolder,
    renameNode,
    renameNoteUnique,
    deleteNode,
    moveNode,
    promoteNode,
    adoptNode,
    saveAttachment,
    searchContent,
    rebuildIndex,
    publishSite,
    publishToCloud,
    hasPublishToken,
    connectPublish,
    prepareAiModel,
    openLogDir,
    moveStateOutOfVault,
    prepareSidecar,
    keepStranded,
    forgetStranded,
    listStranded,
    listAlternatives,
    startAlternative,
    alternativeText,
    alternativeDraft,
    writeAlternativeDraft,
    addAlternativeVersion,
    type NoteAlternative,
    type TreeNode,
    type FolderHit,
    type MoveOut,
  } from "#lib/ipc.ts";
  import { worthShowing } from "#lib/migrationNotice.helpers.ts";
  import { getAiConsent } from "#lib/aiConsent.ts";
  import { getByoConfig } from "#lib/byoConfig.ts";
  import { decideStartup, LAST_VAULT_KEY } from "#lib/startup.helpers.ts";
  import { toPublishTokens } from "#lib/publish.helpers.ts";
  import { cloudPublishNotice, cloudPublishErrorNotice } from "#lib/cloudPublish.helpers.ts";
  import tokensCssRaw from "#lib/styles/tokens.css?raw";
  import { startSync } from "#lib/sync.ts";
  import { decideReopen } from "#lib/sync.helpers.ts";
  import { buildWikiResolver } from "#lib/wikilink.helpers.ts";
  import { folders, FolderState } from "#lib/folderState.svelte.ts";
  import { relatedNotes } from "#lib/relatedNotesStore.svelte.ts";
  import { theme } from "#lib/theme.svelte.ts";
  import { layout } from "#lib/layout.svelte.ts";
  import TreeView, { DRAG_MIME } from "#lib/TreeView.svelte";
  import { decodePicked, NOT_ACROSS_FOLDERS } from "#lib/treeDrag.helpers.ts";
  import { inListOrder, isFolderNotFound, isNestingRefusal, movedRoot, sidebarName } from "#lib/workspace.helpers.ts";
  import { moveVaultLists } from "#lib/vaultLocal.helpers.ts";
  import { contentSearchFolders, type ContentScope } from "#lib/palette.helpers.ts";
  import RootMenu from "#lib/RootMenu.svelte";
  import Editor from "#lib/Editor.svelte";
  import Backlinks from "#lib/Backlinks.svelte";
  import RelatedNotes from "#lib/RelatedNotes.svelte";
  import ChatView from "#lib/ChatView.svelte";
  import { chatStore, type ChatScope } from "#lib/chatStore.svelte.ts";
  import { allFoldersScope } from "#lib/chatScope.helpers.ts";
  import { aiHost } from "#lib/aiHost.svelte.ts";
  import { formatModelDownload } from "#lib/modelDownload.helpers.ts";
  import AddVersion from "#lib/AddVersion.svelte";
  import VersionHistory from "#lib/VersionHistory.svelte";
  import Alternatives from "#lib/Alternatives.svelte";
  import { noticeFor } from "#lib/alternatives.helpers.ts";
  import { DraftWriter } from "#lib/alternativeDraft.helpers.ts";
  import DeletedNotes from "#lib/DeletedNotes.svelte";
  import MigrationNotice from "#lib/MigrationNotice.svelte";
  import Settings from "#lib/Settings.svelte";
  import PublishConfirm from "#lib/PublishConfirm.svelte";
  import type { PublishDestination } from "#lib/publishConfirm.helpers.ts";
  import PageHeader from "#lib/PageHeader.svelte";
  import { parseFrontmatter, getField } from "#lib/frontmatter.helpers.ts";
  import { palette } from "#lib/paletteStore.svelte.ts";
  import Palette from "#lib/Palette.svelte";
  import AppMenu from "#lib/AppMenu.svelte";
  import TitleBar from "#lib/TitleBar.svelte";
  import { contextLabel } from "#lib/titlebar.helpers.ts";
  import { buildCommands, activeCommands, type PaletteActions } from "#lib/commands.ts";
  import { matchKeybinding, isFormFieldTag } from "#lib/keybinding.helpers.ts";
  import { mergeOrder, RECENT_KEY } from "#lib/nav.svelte.ts";
  import { describeSettingsOnOpen } from "#lib/settingsFile.helpers.ts";
  import { moveInArray, findFirstOpenableNote } from "#lib/nav.helpers.ts";
  import { checkForUpdate, type UpdateInfo } from "#lib/updater.ts";
  import UpdateBanner from "#lib/UpdateBanner.svelte";
  import DiagnosticsNotice from "#lib/DiagnosticsNotice.svelte";
  import { diagnostics } from "#lib/diagnostics.svelte.ts";
  import { detectSyncConflicts } from "#lib/syncConflict.helpers.ts";
  import { leaveRefusal } from "#lib/leaveRefusal.helpers.ts";
  import { buildFolderTable, type FolderTable } from "#lib/folderTable.helpers.ts";
  import FolderTableView from "#lib/FolderTable.svelte";
  import Icon from "#lib/Icon.svelte";
  import { friendlyError, type FriendlyError } from "#lib/friendlyError.helpers.ts";
  import { extractFirstH1, isUnnamed, sanitizeForFilename } from "#lib/h1sync.helpers.ts";
  import { NO_VAULT_HINT, NO_VAULT_PROMPT, NO_NOTE_PROMPT } from "#lib/emptyState.ts";
  import { backupStatus, NOT_BACKED_UP } from "#lib/backupStatus.helpers.ts";
  import BackupDialog from "#lib/BackupDialog.svelte";
  import { backupStore } from "#lib/remoteSync.svelte.ts";
  import { exchangeMessages, isNewFailure, needsAttention } from "#lib/remoteSync.helpers.ts";
  import { initialNoteSaveState, NoteSave, type LeaveOutcome, type Remap } from "#lib/noteSave.ts";
  import { COLLAPSE_KEY, tree as treeView } from "#lib/tree.svelte.ts";
  import {
    noteStem,
    parentDir,
    pathInside,
    remapAdopted,
    remapMoved,
    remapPromoted,
    remapRenamed,
    samePath,
  } from "#lib/vaultPaths.helpers.ts";

  // The open folder, named by the id every command that works in it takes; and where it is on
  // disk, which is what the person is shown and what this device remembers it by.
  let root = $state<RootId | null>(null);
  let rootPath = $state<string | null>(null);
  // What the app keeps for the open folder: favorites, recent and order, saved views, publish
  // choices, the backlink index, collapsed folders. Bound to that folder (`folderState.svelte.ts`).
  let here = $state<FolderState | null>(null);
  let updateInfo = $state<UpdateInfo | null>(null);
  // The open folder's tree; each open folder keeps its own (`FolderState.tree`).
  let tree = $derived<TreeNode[]>(here?.tree ?? []);
  let content = $state("");
  // Live document text — mirrors `content` on note load, then tracks edits so the page header
  // reflects frontmatter changes immediately (the editor owns its own doc; `content` is load-only).
  let liveDoc = $state("");
  // What the page shows about saving the open note; `save` decides it (see noteSave.ts).
  const saveState = $state(initialNoteSaveState());
  const save = new NoteSave(saveState, {
    root: () => root,
    activePath: () => activePath,
    write: (folder, path, text, expected) => writeNote(folder as RootId, path, text, expected),
    // refresh links from the saved note (relative key, no re-read)
    saved: (folder, path, text) => folders.get(folder as RootId)?.backlinks.updateSource(path, text),
    edited: () => {
      publishNotice = null; // an edit supersedes the last publish notice (the site is now stale)
    },
    removed: () => {
      conflictAttention = false;
    },
    // Like putting a note back: never overwrites, and when its folder is gone the copy goes to the
    // top of the vault — the edits matter more than the place.
    keepCopy: (vault, path, text) =>
      createNoteWithContent(vault as RootId, parentDir(path), noteStem(path), text)
        .catch(() => createNoteWithContent(vault as RootId, "", noteStem(path), text))
        .then((created) => {
          reloadPublishChoices();
          return created;
        }),
    landedOnOpen: (text) => applyReload(text),
    // Edits to a note left that could not be written yet outlast the app: kept with its settings.
    keepStranded: (vault, e) => keepStranded(vault as RootId, e.path, e.text, e.base),
    forgetStranded: (vault, id) => forgetStranded(vault as RootId, id),
    moved: (remap) => {
      if (!activePath) return;
      const to = remap(activePath);
      if (to !== activePath) followOpenNote(to);
    },
    ask: (question) => {
      if (question === "conflict") void drawAttentionToConflict();
      else if (question === "removed") void drawAttentionToRemoved();
      else void drawAttentionToFailure();
    },
  });
  $effect(() => {
    liveDoc = content;
  });
  // Reading view toggle (ephemeral, per-session) — clean read-only render vs. live-preview editing.
  let reading = $state(false);
  let activeName = $state("");
  let activePath = $state<string | null>(null);
  // Heading to scroll to after the next note load (set by a `[[note#heading]]` click; cleared on any
  // other open so a later plain navigation does not re-scroll).
  let pendingHeading = $state<string | null>(null);
  let startupError = $state<string | null>(null);
  // Path of a previously-opened vault that could not be reopened at startup (moved, deleted, or on a
  // disconnected drive). Set instead of silently creating a new default — that could mask a temporary
  // outage and look like the user's notes vanished. Drives a recovery prompt; null when no such failure.
  let staleVaultPath = $state<string | null>(null);
  // Absolute path where the default vault was created when Documents was unusable (fallback). Drives
  // a dismissible notice so the user knows where their notes live; null when no fallback happened.
  let vaultFallbackPath = $state<string | null>(null);
  let publishNotice = $state<{ kind: "ok" | "error"; text: string; detail?: string; onRetry?: () => void } | null>(null);
  let showAddVersion = $state(false);
  let showVersionHistory = $state(false);
  // Open alternatives of the notes in this folder, read from its history. Read again when the
  // folder opens, after an exchange, and after anything done to one.
  let alternatives = $state<NoteAlternative[]>([]);
  let comparing = $state<string | null>(null);
  let altNotice = $derived(noticeFor(alternatives, activePath));
  let comparingAlternative = $derived(
    comparing === null ? null : (alternatives.find((a) => a.id === comparing) ?? null),
  );
  // The alternative open in the editor in place of its note, when one is. What is typed goes to
  // its draft (outside the folder), never to the note; going back to the note leaves it there.
  type Viewing = { alternative: NoteAlternative; notePath: string; initial: string; writer: DraftWriter };
  let viewing = $state<Viewing | null>(null);
  let altLive = $state("");
  let altFailure = $state<string | null>(null);
  let viewingAlternative = $derived(
    viewing === null ? null : (alternatives.find((a) => a.id === viewing?.alternative.id) ?? viewing.alternative),
  );
  // The page header shows what is in the editor: the alternative's own title and icon while it is open.
  let frontmatter = $derived(parseFrontmatter(viewing ? altLive : liveDoc));

  /** Shows `alternative` in the editor in place of its note: its draft if one is kept, else its last version. */
  async function openAlternative(alternative: NoteAlternative) {
    const atRoot = root;
    const notePath = activePath;
    if (!atRoot || !notePath) return;
    altFailure = null;
    try {
      const [recorded, draft] = await Promise.all([
        alternativeText(atRoot, alternative.id),
        alternativeDraft(atRoot, alternative.id),
      ]);
      if (root !== atRoot || activePath !== notePath) return; // moved on meanwhile
      const initial = draft ?? recorded;
      content = liveDoc; // the note's editor is rebuilt from this when it comes back
      comparing = null;
      altLive = initial;
      viewing = {
        alternative,
        notePath,
        initial,
        writer: new DraftWriter(atRoot, alternative.id, (folder, id, text) => writeAlternativeDraft(folder as RootId, id, text), (e) => {
          altFailure = `What you typed in the alternative is not kept yet: ${friendlyError(e).summary}`;
        }),
      };
    } catch (e) {
      versionNotice = friendlyError(e).summary;
    }
  }

  function handleAltEdit(text: string) {
    altLive = text;
    viewing?.writer.schedule(text);
  }

  /**
   * Before leaving the open note — another note, another folder, a change to the tree. What was
   * typed into an alternative open in its place is written to its draft first: once the note is
   * left nothing holds that text but the draft, so when it cannot be written nothing leaves (the
   * failure is on screen). Then the note's own edits.
   */
  async function leaveNote(): Promise<LeaveOutcome> {
    if (viewing && !(await viewing.writer.flush())) return "failed";
    return save.beforeLeaving();
  }

  /** Back to the note. What was typed in the alternative stays in its draft — nothing is asked. */
  async function backToNote() {
    const was = viewing;
    if (!was) return;
    if (!(await was.writer.flush())) return; // not kept yet: stay, the failure is on screen
    if (viewing === was) {
      viewing = null;
      altFailure = null;
    }
  }

  /** Adds what the alternative holds on screen to it as a version. */
  async function addVersionOfAlternative() {
    const was = viewing;
    if (!was) return;
    altFailure = null;
    try {
      await was.writer.flush();
      const added = await addAlternativeVersion(was.writer.root as RootId, was.alternative.id, altLive, "Alternative version");
      versionNotice = added === null ? "The alternative already holds exactly this." : "Version added to the alternative.";
      await refreshAlternatives();
      if (root) void backupStore.syncIfConnected(root);
    } catch (e) {
      altFailure = friendlyError(e).summary;
    }
  }

  /** Before an alternative ends from the comparison: what was typed into it must be in its draft. */
  async function settleAlternativeDraft(id: string): Promise<boolean> {
    if (viewing?.alternative.id !== id) return true;
    return viewing.writer.flush();
  }

  // Leaving the note (or the folder) leaves the alternative too; what is owed is still written,
  // to the folder and alternative it was typed for.
  $effect(() => {
    const path = activePath;
    const folder = root;
    const was = untrack(() => viewing);
    if (was && (folder !== was.writer.root || path === null || !samePath(path, was.notePath))) {
      void was.writer.flush();
      viewing = null;
      altFailure = null;
    }
  });

  // Moves on whenever this folder's history may have changed — a version added, an exchange, an
  // alternative started or ended — so what is showing it reads it again.
  let historyRevision = $state(0);

  let alternativeReads = 0;
  async function refreshAlternatives() {
    const asking = root;
    const mine = ++alternativeReads;
    // Not a dependency of whatever effect called this: reading it there would call it again.
    untrack(() => historyRevision++);
    if (!asking) return;
    try {
      const found = await listAlternatives(asking);
      if (mine === alternativeReads && asking === root) {
        alternatives = found;
        // Ended — used or set aside, here or by an exchange: there is nothing left to show.
        if (viewing && !found.some((a) => a.id === viewing?.alternative.id)) {
          viewing = null;
          altFailure = null;
        }
      }
    } catch (e) {
      console.warn("Could not read alternatives:", e);
    }
  }
  $effect(() => {
    if (root) {
      alternatives = [];
      comparing = null;
      void refreshAlternatives();
    }
  });
  let showDeletedNotes = $state(false);
  /** What the folder gave up on this open, when it gave up anything. */
  let movedOut = $state<MoveOut | null>(null);
  /** What the last attempt to add a version came to. Not an error — it can also say nothing changed. */
  let versionNotice = $state<string | null>(null);
  // Backed up once the folder's remote held everything recorded here at the last exchange (it
  // receives refs/textree/*, which a plain push of branches would not send). Asked without the
  // network, so a stale answer can only ever be "not backed up".
  let backedUp = $state(false);
  let backupAsks = 0;
  // Whether each notes folder the sidebar shows is backed up, said on its row when several are
  // shown — the one in the title bar speaks only for the open folder, and a missing backup is not
  // to be hidden. Asked without the network, so it is cheap to ask again whenever the open folder's
  // answer is asked for. Each folder's answer lands on its own, and one that cannot be had counts
  // as not backed up — unknown is shown as the risk it may be, as in the title bar.
  let backedUpOf = $state<Record<string, boolean>>({});
  let backupOfAsks = 0;
  async function refreshBackupOfShown() {
    const mine = ++backupOfAsks;
    const folders = shown.length > 1 ? shown.map((f) => f.root) : [];
    // Unknown until answered: shown as not backed up, never as backed up.
    backedUpOf = Object.fromEntries(folders.map((id) => [id, backedUpOf[id] ?? false]));
    for (const id of folders) {
      void notesBackedUp(id as RootId)
        .catch(() => false)
        .then((answer) => {
          if (mine === backupOfAsks) backedUpOf = { ...backedUpOf, [id]: answer };
        });
    }
  }
  $effect(() => {
    void shown.map((f) => f.root).join("\n");
    untrack(() => void refreshBackupOfShown());
  });
  /** The mark on a folder's row: go to that folder and show where it could be backed up. */
  async function backUpFolder(state: FolderState) {
    if (await switchTo(state)) showBackup = true;
  }

  async function refreshBackup() {
    void refreshBackupOfShown();
    const asking = root;
    const mine = ++backupAsks;
    if (!asking) return;
    let answer = false;
    try {
      answer = await notesBackedUp(asking);
    } catch {
      answer = false; // unknown is shown as the risk it may be
    }
    if (mine === backupAsks && asking === root) backedUp = answer;
  }
  $effect(() => {
    if (root) {
      backedUp = false;
      // Untracked: asking also refreshes every shown folder's answer, which reads and writes
      // `backedUpOf` — tracked here, that write would wake this effect again, without end.
      untrack(() => void refreshBackup());
    }
  });
  const backup = $derived(backupStatus(backedUp));
  let showBackup = $state(false);
  // What the last exchange with the folder's repository did, when there is something to say.
  // Exchanges that change nothing say nothing.
  let backupNotice = $state<{ kind: "ok" | "error"; text: string; detail?: string } | null>(null);
  $effect(() => {
    const folder = root;
    untrack(() => void backupStore.select(folder));
  });
  // Exchanges run in the background and may finish after the folder was left: what they say is
  // only shown for the folder they were about. The watcher already reloads open notes from disk.
  // The background failure last said for each folder, so reopening a folder offline says it once.
  // What was said, not what happened: a failure while another folder was open was never seen.
  const failureSaid = new Map<string, FriendlyError>();
  backupStore.listen({
    exchanged: (folder, exchange) => {
      failureSaid.delete(folder);
      // Folders of one repository share its remote: an exchange for another of them can change
      // whether this one is backed up. Asking is cheap and needs no network.
      void refreshBackup();
      if (folder !== root) return;
      void refreshAlternatives();
      if (exchange.received.length > 0 || exchange.removed.length > 0) void refreshTree();
      // Choices travel on their own: they may have arrived from another device with no note.
      reloadPublishChoices();
      const said = exchangeMessages(exchange);
      if (said.length > 0) {
        backupNotice = { kind: needsAttention(exchange) ? "error" : "ok", text: said.join(" ") };
      }
    },
    failed: (folder, error, reason) => {
      if (folder !== root) return;
      void refreshBackup();
      // One the person asked for says so where they asked; a background one says it quietly, and
      // only once while it keeps failing the same way.
      if (reason === "background" && isNewFailure(failureSaid.get(folder) ?? null, error)) {
        failureSaid.set(folder, error);
        backupNotice = { kind: "error", text: `Couldn't back up: ${error.summary}`, detail: error.raw };
      }
    },
    connectionChanged: (folder) => {
      if (folder === root) void refreshBackup();
    },
  });
  let showSettings = $state(false);

  // Sync-conflict surfacing — derived from the live tree (no IPC). Non-destructive: we only
  // flag the duplicate copies a sync tool left behind; the user decides what to do; nothing is removed for them.
  let syncConflicts = $derived(detectSyncConflicts(tree));
  let conflictSig = $derived(syncConflicts.map((c) => c.path).join("|"));
  // Dismissal is keyed by the conflict set's signature, so the banner reappears if a NEW
  // conflict shows up after the user dismissed an earlier set.
  let dismissedConflictSig = $state("");
  let showSyncConflicts = $derived(syncConflicts.length > 0 && conflictSig !== dismissedConflictSig);

  // Saved views whose folder key doesn't belong to this vault root (moved vault / other device).
  // Surfaced so the views don't appear to silently vanish; reset per vault load.
  let dismissedForeignViews = $state(false);
  // What opening the folder's settings found: saved by a newer release (kept as they are), or files
  // that could not be read (kept aside, defaults used). Said once per open, dismissible.
  let settingsNotice = $state<string | null>(null);
  let showForeignViews = $derived((here?.views.foreignFolders.length ?? 0) > 0 && !dismissedForeignViews);

  // External change (M3) state.
  let reloadVersion = $state(0); // bump on external reload → force Editor re-creation

  // Structure editing (M4) state.
  let selectedNode = $state<TreeNode | null>(null);
  let mode = $state<"none" | "new-folder">("none");
  let nameInput = $state("");
  let opError = $state<FriendlyError | null>(null);
  // Explicit create-target override (e.g. new container after leaf promote). When set, used instead of selection-based inference.
  let createParent = $state<string | null>(null);

  let conflictAttention = $state(false);
  let conflictBanner = $state<HTMLElement | null>(null);

  let failureAttention = $state(false);
  let failureBanner = $state<HTMLElement | null>(null);

  async function drawAttentionToFailure() {
    failureAttention = false;
    await tick();
    failureAttention = true;
    failureBanner?.focus();
  }

  let removedAttention = $state(false);
  let removedBanner = $state<HTMLElement | null>(null);

  async function drawAttentionToRemoved() {
    removedAttention = false;
    await tick();
    removedAttention = true;
    removedBanner?.focus(); // as for the conflict banner: a stray keypress must not answer it
  }

  async function drawAttentionToConflict() {
    conflictAttention = false;
    await tick();
    conflictAttention = true;
    // The banner itself, not a button: a keypress meant for wherever they were going must not
    // answer the question — the first button discards their edits.
    conflictBanner?.focus();
  }

  function handleEdit(text: string) {
    liveDoc = text; // keep the page header in sync with in-editor frontmatter edits
    // The note has moved on from the state that was recorded, so what was said about it no
    // longer describes what is on screen.
    versionNotice = null;
    if (activePath) save.schedule(activePath, text);
  }

  // Counts openings. Opening no longer holds the window, so a folder that is slow to answer can be
  // left for another one — and then the later opening is the one that counts.
  let vaultLoads = 0;
  // The folder the latest opening is for: an opening it overtook lets its folder go only when it is
  // another one — the same folder opened again must stay open for the later opening.
  let latestOpening: string | null = null;

  // The notes folders the sidebar shows, each open, in the order the device's list keeps them.
  let shown = $state<FolderState[]>([]);
  // That order, as the ids of the device's list (`workspaceList` / `workspaceAdd`).
  let listOrder = $state<RootId[]>([]);
  // The names the person gave folders in the sidebar, by id.
  let listLabels = $state<Record<string, string | undefined>>({});
  // The folders the person keeps from AI, by id (the device's list says so per folder).
  let keptFromAi = $state<Set<string>>(new Set());
  // Counts the times the window was set to one folder alone (the test bridge): a folder opening in
  // the background from before then is not wanted in the sidebar.
  let aloneLoads = 0;

  // The device's notes folders that were not there when the window tried to open them — moved,
  // renamed or deleted, or on a drive that is not connected. The sidebar shows each where it was,
  // with «Locate…»; the window tries them again when it is focused.
  let missing = $state<WorkspaceRoot[]>([]);
  // The device's folders opening in the background, and those the person stopped this launch — a
  // step in the background shows that it is going on, and can be stopped.
  let opening = $state<WorkspaceRoot[]>([]);
  let notOpened = $state<WorkspaceRoot[]>([]);
  // Stops for the openings under way, by folder id.
  const stops = new Map<string, () => void>();

  // What the sidebar shows — open folders, folders opening or not opened, folders not found — in the
  // list's order.
  type SidebarEntry =
    | { id: string; f: FolderState; m?: undefined; wait?: undefined }
    | { id: string; f?: undefined; m: WorkspaceRoot; wait?: undefined }
    | { id: string; f?: undefined; m?: undefined; wait: { root: WorkspaceRoot; stopped: boolean } };
  const sidebarEntries = $derived(
    inListOrder<SidebarEntry>(
      [
        ...shown.map((f) => ({ id: f.root as string, f })),
        ...missing.map((m) => ({ id: m.id as string, m })),
        ...opening.map((r) => ({ id: r.id as string, wait: { root: r, stopped: false } })),
        ...notOpened.map((r) => ({ id: r.id as string, wait: { root: r, stopped: true } })),
      ],
      (e) => e.id,
      listOrder,
    ),
  );

  function takeList(ws: Workspace): void {
    listOrder = ws.roots.map((r) => r.id);
    listLabels = Object.fromEntries(ws.roots.map((r) => [r.id, r.label]));
    keptFromAi = new Set(ws.roots.filter((r) => r.ai === false).map((r) => r.id));
    shown = sortedByList(shown);
    missing = missing.filter((m) => listOrder.includes(m.id)); // one taken out of the sidebar
    notOpened = notOpened.filter((m) => listOrder.includes(m.id));
  }

  function markMissing(r: WorkspaceRoot): void {
    if (!missing.some((m) => m.id === r.id)) missing = [...missing, r];
  }

  function sortedByList(list: FolderState[]): FolderState[] {
    const rank = (f: FolderState) => {
      const i = listOrder.indexOf(f.root);
      return i === -1 ? Number.MAX_SAFE_INTEGER : i;
    };
    return [...list].sort((x, y) => rank(x) - rank(y));
  }

  function show(state: FolderState): void {
    if (!shown.includes(state)) shown = sortedByList([...shown, state]);
  }

  /** A folder this window opened but does not show or no longer shows (an opening overtaken, a
   *  folder taken out of the sidebar): its index and watch are let go, and so is what the window
   *  kept for it. Never the folder on screen. */
  function letGo(id: RootId): void {
    if (id === root) return;
    folders.drop(id);
    shown = shown.filter((f) => f.root !== id);
    const closed: Promise<void> = closeRoot(id)
      .catch((e) => console.warn("Could not close a folder not shown:", e))
      .finally(() => {
        if (closing.get(id) === closed) closing.delete(id);
      });
    closing.set(id, closed);
  }

  // Closings still on their way, by folder: opening the same folder again waits for its closing, or
  // the closing would overtake the new opening (or strip what it installed).
  const closing = new Map<RootId, Promise<void>>();
  // Openings started, by folder — the latest one decides whether the folder is let go.
  const attempts = new Map<RootId, number>();

  /** Makes an open folder the one the window works in. What was on screen belonged to the folder
   *  left — the open note, the selection, the mode, the chat, the related notes. The folder left
   *  stays open in the sidebar. The caller has left the open note (`leaveNote`). */
  function activate(state: FolderState): void {
    root = state.root;
    rootPath = state.path;
    here = state;
    show(state);
    backupNotice = null; // it was about the folder being left
    // A stale selectedNode would target the previous folder's path as the parent for creation or a
    // move, sending operations to the wrong place.
    closeEditor();
    selectedNode = null;
    cancelMode();
    chatStore.cancel();
    chatStore.started = false;
    layout.setMode("note");
    treeView.reset(); // what was focused or cut belonged to the folder left
    relatedNotes.clear(); // drop the previous folder's related panel
    dismissedForeignViews = false; // re-evaluate the foreign-views notice for the new folder
  }

  /** Goes to a folder the sidebar shows: the open note is left first (its edits kept). False when it
   *  could not be left, or the folder is no longer shown. */
  async function switchTo(state: FolderState): Promise<boolean> {
    if (state === here) return true;
    if ((await leaveNote()) !== "saved") return false;
    if (!shown.includes(state) || state === here) return state === here;
    activate(state);
    return true;
  }

  /** `fn`, run in `state`'s folder: the window goes to that folder first. */
  function inFolder<A extends unknown[]>(state: FolderState, fn: (...args: A) => unknown) {
    return async (...args: A): Promise<void> => {
      if (await switchTo(state)) await fn(...args);
    };
  }

  /**
   * Reads what the window keeps of a folder that has just opened: its settings (carried out of the
   * folder if an earlier version kept them there), publish choices, edits an earlier run could not
   * write, and what other devices sent. `say`: what it found is told on screen (the folder the
   * person opened, not one opening in the background).
   */
  async function prepareFolder(state: FolderState, wanted: () => boolean, say: boolean): Promise<void> {
    const id = state.root;
    const tell = (e: unknown) => {
      if (say && wanted()) opError = friendlyError(e);
      else console.warn(`Notes folder ${state.path}:`, e);
    };
    // Before anything reads settings: they may still be inside the folder from an earlier
    // version, and this is what carries them out. Keeping every file is its own guarantee.
    try {
      const moved = await moveStateOutOfVault(id);
      if (say && wanted()) movedOut = worthShowing(moved) ? moved : null;
    } catch (e) {
      tell(e); // a folder that could not be tidied still opens; the notes are what matter
    }
    if (!wanted()) return;
    // Settings a newer release saved are shown as defaults and never written over.
    let readOnly = false;
    try {
      readOnly = (await prepareSidecar(id)).readOnly;
    } catch (e) {
      tell(e); // the folder still opens; writing is refused where it must be
    }
    if (!wanted()) return;
    const setAside = await state.nav.load(readOnly); // load favorites/order settings
    const viewsSetAside = await state.views.load(readOnly); // saved folder views (views.json)
    if (viewsSetAside) setAside.push(viewsSetAside);
    try {
      await state.publish.load();
    } catch (e) {
      tell(e); // the folder still opens; the markers stay off
    }
    if (!wanted()) return;
    if (say) settingsNotice = describeSettingsOnOpen(readOnly, setAside);
    // Edits an earlier run could not write to this folder's notes: try them now.
    try {
      const kept = await listStranded(id);
      if (!wanted()) return;
      if (kept.length > 0) {
        save.adopt(id, kept);
        void save.flush();
      }
    } catch (e) {
      console.warn("Could not read edits kept from an earlier run:", e);
    }
    // Take in what other devices sent and send what was recorded here — in the background.
    void backupStore.syncIfConnected(id);
    state.prepared = true;
  }

  /**
   * Opens the folder at `path` without going to it: its tree, then what the window keeps of it. Null
   * when it is no longer wanted by the time it answers (`wanted`), in which case it is let go —
   * unless `keep()` says a later opening of the same folder needs it. Throws when it cannot open.
   */
  async function openFolder(
    path: string,
    wanted: () => boolean,
    keep: () => boolean,
    say: boolean,
  ): Promise<FolderState | null> {
    const id = await registerRoot(path);
    if (!wanted()) return null;
    await closing.get(id);
    if (!wanted()) return null;
    // A later opening of the same folder owns it from then on: this one, no longer wanted, does not
    // let it go — its closing would arrive after the later opening and undo it.
    const mine = (attempts.get(id) ?? 0) + 1;
    attempts.set(id, mine);
    const release = () => {
      if (!keep() && attempts.get(id) === mine) letGo(id);
    };
    const existing = folders.get(id);
    const state = existing ?? folders.of(id, () => new FolderState(id, path));
    let opened: TreeNode[];
    try {
      opened = await openVault(id);
    } catch (e) {
      if (!wanted()) {
        release(); // what it says is about a folder no longer wanted
        return null;
      }
      if (!existing && id !== root) folders.drop(id); // it did not open: nothing of it is kept
      throw e;
    }
    if (!wanted()) {
      release(); // opened after all, but not wanted any more
      return null;
    }
    state.tree = opened;
    // A folder opened again by the person is read again (its settings may have changed on disk).
    // Read again when the person opened it, and whenever it was not read yet — an opening stopped or
    // overtaken before it got this far leaves the state without it.
    if (!state.prepared || say) await prepareFolder(state, wanted, say);
    if (!wanted()) {
      release();
      return null;
    }
    return state;
  }

  /** Open a vault path and go to it (separate from the dialog — reused by the test bridge).
   *  `alone`: the sidebar shows this folder only — the others are closed (the test bridge, which
   *  opens one folder after another). Returns false when the switch did not happen: the open note's
   *  edits are not saved yet, or another folder was opened before this one answered. Until the folder
   *  answers, the screen stays on the folder it shows. */
  async function loadVault(path: string, alone = true): Promise<boolean> {
    // preserve unsaved edits before switching vault
    if ((await leaveNote()) !== "saved") return false;
    const mine = ++vaultLoads;
    if (alone) aloneLoads++;
    latestOpening = path;
    const overtaken = () => mine !== vaultLoads;
    const state = await openFolder(path, () => !overtaken(), () => latestOpening === path, true);
    if (!state) return false;
    // The note on screen stayed open while the folder was opening, and may have been typed in:
    // leaving it again is what keeps those edits (every way out of a note goes through here).
    if ((await leaveNote()) !== "saved" || overtaken()) {
      if (latestOpening !== path || !overtaken()) letGo(state.root); // opened, but not shown
      return false;
    }
    activate(state);
    if (alone) for (const other of [...shown]) if (other !== state) letGo(other.root);
    if (alone) {
      // One folder alone: nor does the sidebar show the ones not found, opening or not opened.
      missing = [];
      notOpened = [];
      for (const r of opening) stops.get(r.id)?.();
      opening = [];
    }
    return true;
  }

  /** Opens the device's other notes folders in the sidebar, one after another, in the background. */
  async function openListedFolders(roots: WorkspaceRoot[]): Promise<void> {
    const since = aloneLoads;
    const waiting = roots.filter((r) => !opening.some((o) => o.id === r.id));
    // Each folder is on one row: one tried again is opening, no longer not found or not opened.
    opening = [...opening, ...waiting];
    notOpened = notOpened.filter((n) => !waiting.some((r) => r.id === n.id));
    missing = missing.filter((m) => !waiting.some((r) => r.id === m.id));
    try {
      for (const r of waiting) {
        if (since !== aloneLoads) return; // the window was set to one folder meanwhile
        if (!opening.some((o) => o.id === r.id)) continue; // stopped before its turn
        let stopped = false;
        const halted = new Promise<void>((resolve) =>
          stops.set(r.id, () => {
            stopped = true;
            resolve();
          }),
        );
        const still = () => since === aloneLoads && !stopped;
        // Its row stops being «opening» in the same step it becomes the folder or «not found».
        const done = () => (opening = opening.filter((o) => o.id !== r.id));
        const attempt = openFolder(r.path, still, () => false, false).then(
          (state) => {
            if (state && still()) {
              done();
              show(state);
            }
          },
          (e) => {
            if (!still()) return;
            done();
            // A folder of the list that is not there (a disconnected drive) is shown as not found.
            if (isFolderNotFound(e)) markMissing(r);
            else console.warn(`Could not open the notes folder ${r.path}:`, e);
          },
        );
        // A folder that does not answer is not waited on once the person stops it: the rest open.
        await Promise.race([attempt, halted]);
        stops.delete(r.id);
        opening = opening.filter((o) => o.id !== r.id);
      }
    } finally {
      if (since !== aloneLoads) opening = opening.filter((o) => !waiting.some((r) => r.id === o.id));
    }
  }

  /** Stop: the folder is not opened this launch. It stays in the sidebar, to be opened later. */
  function stopOpening(r: WorkspaceRoot): void {
    opening = opening.filter((o) => o.id !== r.id);
    if (!notOpened.some((n) => n.id === r.id)) notOpened = [...notOpened, r];
    stops.get(r.id)?.();
  }

  /** Goes to the first of `roots` that opens, then opens the rest in the background. False when
   *  none opened. Folders not there are shown as not found. */
  async function startFromList(roots: WorkspaceRoot[]): Promise<boolean> {
    for (const [i, r] of roots.entries()) {
      try {
        if (await loadVault(r.path, false)) {
          await finalizeOpenedVault();
          void openListedFolders(roots.slice(i + 1));
          return true;
        }
      } catch (e) {
        if (isFolderNotFound(e)) markMissing(r);
        else console.warn(`Could not open the notes folder ${r.path}:`, e);
      }
    }
    return false;
  }

  /** «Locate…»: the person shows where a folder not found is now. It keeps its place and name in the
   *  sidebar, and what the app keeps for it (favorites, order, views, its remote, kept edits) moves
   *  with it. */
  async function locate(m: WorkspaceRoot): Promise<void> {
    const selected = await chooseFolder(`Locate ${sidebarName(m)}`);
    if (typeof selected !== "string") return;
    let done;
    try {
      done = await workspaceRelocate(m.id, selected);
    } catch (e) {
      opError = friendlyError(e);
      return;
    }
    moveVaultLists(localStorage, [RECENT_KEY, COLLAPSE_KEY], m.path, selected);
    if (localStorage.getItem(LAST_VAULT_KEY) === m.path) localStorage.setItem(LAST_VAULT_KEY, selected);
    missing = missing.filter((x) => x.id !== m.id);
    takeList(done.workspace);
    try {
      const state = await openFolder(selected, () => true, () => false, true);
      if (!state) return;
      if (here) show(state);
      else if ((await leaveNote()) === "saved") {
        activate(state);
        staleVaultPath = null;
        startupError = null;
        await finalizeOpenedVault();
      }
    } catch (e) {
      opError = friendlyError(e);
    }
    if (done.settings === "keptApart") {
      settingsNotice = `${sidebarName(m)} already had settings in its new place — those are used. The ones it had before were kept, not changed.`;
    }
  }

  /** Takes a folder not found out of the sidebar. Nothing is deleted. */
  async function forgetMissing(m: WorkspaceRoot): Promise<void> {
    try {
      takeList(await workspaceRemove(m.id));
    } catch (e) {
      opError = friendlyError(e);
    }
  }

  // Trying the folders not found again, so a drive connected meanwhile brings its folder back.
  let retrying = false;
  async function retryMissing(): Promise<void> {
    if (retrying || missing.length === 0) return;
    retrying = true;
    try {
      for (const m of [...missing]) {
        try {
          const state = await openFolder(m.path, () => true, () => false, false);
          if (!state) continue;
          missing = missing.filter((x) => x.id !== m.id);
          if (here) show(state);
          else if ((await leaveNote()) === "saved") {
            activate(state);
            staleVaultPath = null;
            startupError = null;
            await finalizeOpenedVault();
          }
        } catch (e) {
          if (!isFolderNotFound(e)) console.warn(`Could not open the notes folder ${m.path}:`, e);
        }
      }
    } finally {
      retrying = false;
    }
  }

  // The folder whose sidebar name is being typed, if any.
  let relabeling = $state<RootId | null>(null);

  /** Names a folder in the sidebar; an empty name goes back to the folder's own. */
  async function relabel(state: FolderState, label: string): Promise<void> {
    relabeling = null;
    try {
      takeList(await workspaceRelabel(state.root, label));
    } catch (e) {
      opError = friendlyError(e);
    }
  }

  /** Turns a folder's use with AI on or off. */
  async function setUsedWithAi(state: FolderState, ai: boolean): Promise<void> {
    try {
      takeList(await workspaceSetAi(state.root, ai));
    } catch (e) {
      opError = friendlyError(e);
    }
  }

  /** Moves a folder up (−1) or down (+1) in the sidebar. */
  async function moveInSidebar(state: FolderState, delta: number): Promise<void> {
    const order = shown.map((f) => f.root);
    const next = movedRoot(order, state.root, delta);
    if (next === order) return;
    try {
      takeList(await workspaceReorder([...next]));
    } catch (e) {
      opError = friendlyError(e);
    }
  }

  /** Takes a folder out of the sidebar. The folder and its notes stay where they are. */
  async function removeFromSidebar(state: FolderState): Promise<void> {
    if (state === here) {
      const next = shown.find((f) => f !== state);
      if (!next || !(await switchTo(next))) return; // the window always works in a folder
    }
    try {
      takeList(await workspaceRemove(state.root));
    } catch (e) {
      opError = friendlyError(e);
      return;
    }
    letGo(state.root);
  }

  /** Persist the opened vault as last-vault and auto-select the first note (wedge1 onboarding).
   *  Shared by startup, the default-vault recovery, and the manual folder picker so every successful
   *  open is remembered and lands on content instead of the "Select a note." empty state. */
  async function finalizeOpenedVault() {
    if (!rootPath) return;
    localStorage.setItem(LAST_VAULT_KEY, rootPath);
    // The device's list of notes folders keeps every folder opened — the sidebar will show them.
    // Best effort: a list that cannot be written must not stop the folder from opening.
    void workspaceAdd(rootPath)
      .then(takeList)
      .catch((e) => console.warn("Could not keep the notes folder in the list:", e));
    if (!activePath) {
      const first = findFirstOpenableNote(tree, "", here?.nav.order ?? {});
      if (first) await handleSelect(first);
    }
  }

  /** Create/open the default vault (first run or recovery), surfacing the fallback location if
   *  Documents was unusable. Throws if no candidate base could be created. */
  async function openDefaultVault() {
    const dv = await ensureDefaultVault();
    if (!(await loadVault(dv.path, false))) return;
    // Documents was unusable → the vault landed elsewhere. Surface where, so the user always
    // knows where their notes live (data sovereignty) instead of a silent relocation.
    if (dv.fellBack && rootPath) vaultFallbackPath = rootPath;
    await finalizeOpenedVault();
  }

  /** Recovery from a missing last vault: start fresh with the default vault instead of dead-ending. */
  async function startWithDefaultVault() {
    staleVaultPath = null;
    startupError = null;
    try {
      await openDefaultVault();
    } catch (e) {
      root = null;
      rootPath = null;
      here = null;
      startupError = String(e);
    }
  }

  /** «Add notes folder…»: the folder chosen joins the sidebar and the window goes to it. A folder
   *  inside one the sidebar shows, or holding one, is refused — its notes would be in two places. */
  async function chooseVault() {
    const selected = await chooseFolder("Add notes folder");
    if (typeof selected === "string") {
      try {
        takeList(await workspaceAdd(selected));
      } catch (e) {
        const said = friendlyError(e);
        if (isNestingRefusal(said.raw)) {
          opError = said;
          return;
        }
        console.warn("Could not keep the notes folder in the list:", e); // it still opens
      }
      if (!(await loadVault(selected, false))) return;
      // A successful manual open clears any prior startup failure and is remembered as last-vault.
      staleVaultPath = null;
      startupError = null;
      await finalizeOpenedVault();
    }
  }

  // True while a publish (to a folder or to the web) is in flight — shows the "Publishing…" banner
  // and keeps a second publish from starting alongside it.
  let publishing = $state(false);

  // The question asked before anything is published: what goes out, and where. Non-null while it is
  // on screen — no other publish starts meanwhile. `answer` settles the waiting publish.
  let publishConfirm = $state<{
    root: RootId;
    destination: PublishDestination;
    answer: (go: boolean) => void;
  } | null>(null);

  /** Asks whether to publish `vault` to `destination`; resolves true only on "Publish". */
  function confirmPublish(vault: RootId, destination: PublishDestination): Promise<boolean> {
    // The executor runs synchronously, so the dialog is claimed before the caller's first await.
    return new Promise((resolve) => {
      publishConfirm = {
        root: vault,
        destination,
        answer: (go) => {
          publishConfirm = null;
          resolve(go);
        },
      };
    });
  }

  /**
   * Publish the open vault to a static site at `out` (outside the vault), once the person has seen
   * what goes out and said so. Read-only over the source. The app's tokens are rewritten for
   * prefers-color-scheme so the site auto-themes. Split from the folder picker so the E2E bridge
   * can drive it without the native dialog; it settles when the publish ends or is declined.
   */
  async function publishToDir(out: string) {
    // Same busy flag as publishing to the web: the render can take a while (the first one after
    // install reads the renderer's files cold), and without it nothing on screen says it started.
    if (!root || publishing || publishConfirm) return;
    // What goes out is the folder the person was asked about, even if another opens meanwhile.
    const vault = root;
    if (!(await confirmPublish(vault, { kind: "folder", path: out }))) return;
    publishing = true;
    publishNotice = null;
    try {
      const result = await publishSite(vault, out, {
        tokensCss: toPublishTokens(tokensCssRaw),
      });
      publishNotice = {
        kind: "ok",
        text: `Published ${result.pageCount} page(s) → ${result.outDir}. Upload this folder to GitHub Pages or Cloudflare Pages to put it online.`,
      };
    } catch (e) {
      const fe = friendlyError(e);
      publishNotice = {
        kind: "error",
        text: `Publish failed: ${fe.summary}`,
        detail: fe.raw !== fe.summary ? fe.raw : undefined,
      };
    } finally {
      publishing = false;
    }
  }

  async function choosePublishTarget() {
    if (!root || publishing || publishConfirm) return;
    const out = await chooseFolder("Choose an empty folder to publish the site into");
    if (typeof out === "string") await publishToDir(out);
  }

  // True while the browser OAuth round-trip (connect_publish) is in flight — shows a distinct
  // "Connecting…" banner instead of "Publishing…".
  let cloudConnecting = $state(false);

  /**
   * Publish the open vault to the web (pub.textree.me): once the person has seen what goes out and
   * said so, sign in if no token is stored, then render + upload and show the resulting URL.
   * Read-only over the source (same canopy render as the local publish).
   */
  async function publishToWeb() {
    if (!root || publishing || publishConfirm) return;
    // Asked before signing in: someone who decides not to publish should not be sent to a browser.
    // The question claims the dialog synchronously, so two rapid invocations cannot both pass the
    // guard; after "Publish" nothing awaits before the busy flag is set.
    const vault = root;
    if (!(await confirmPublish(vault, { kind: "web" }))) return;
    publishing = true;
    publishNotice = null;
    try {
      // First-time publish: no token yet → run the in-app sign-in (browser OAuth loopback + PKCE)
      // instead of dead-ending on "paste a token". On success the token is stored; we continue.
      if (!(await hasPublishToken())) {
        cloudConnecting = true;
        try {
          await connectPublish();
        } finally {
          cloudConnecting = false;
        }
      }
      const result = await publishToCloud(vault, { tokensCss: toPublishTokens(tokensCssRaw) });
      publishNotice = cloudPublishNotice(result);
    } catch (e) {
      publishNotice = { ...cloudPublishErrorNotice(e), onRetry: () => void publishToWeb() };
    } finally {
      cloudConnecting = false;
      publishing = false;
    }
  }

  // ── Inline title editing ──────────────────────────────────────────
  let titleEditing = $state(false);
  let titleInput = $state("");
  // On Escape cancel, suppress once the commit from the blur that fires as the input disappears.
  let suppressTitleBlur = false;

  function startTitleEdit() {
    if (!activePath) return;
    titleInput = activeName;
    titleEditing = true;
  }

  /** Focus + select-all on mount (inline title input). Deferred to the next frame because
   *  `use:` actions run before `bind:value` populates the input — selecting synchronously
   *  would select the still-empty value, leaving the caret at the end once value lands. */
  function focusSelect(node: HTMLInputElement) {
    requestAnimationFrame(() => {
      node.focus();
      node.select();
    });
  }

  function cancelTitleEdit() {
    suppressTitleBlur = true; // so the following blur does not commit
    titleEditing = false;
  }

  /** Confirm title edit → rename the active note and follow the new path. */
  async function commitTitle() {
    // Ignore the blur right after an Escape cancel.
    if (suppressTitleBlur) {
      suppressTitleBlur = false;
      return;
    }
    // Re-entry guard: if Enter handles it first, titleEditing=false → ignore the following blur.
    if (!titleEditing) return;
    const name = titleInput.trim();
    titleEditing = false;
    if (!root || !activePath || !name || name === activeName) return;
    const node = findByBody(tree, activePath);
    if (!node) return;
    const left = await leaveNote(); // preserve unsaved edits before rename
    if (left === "asking") return;
    if (left === "failed" || left === "busy") {
      opError = friendlyError(leaveRefusal("Rename", left)); // like its failure below: a refusal is not a failed save
      return;
    }
    try {
      const vault = root;
      await relocate(
        async () =>
          remapRenamed(node.path, await renameNode(vault, node.path, name), node.kind !== "leaf"),
        node.path,
      );
      reloadPublishChoices();
      await refreshTree();
      selectedNode = null;
      opError = null;
    } catch (e) {
      opError = friendlyError(e);
    }
  }

  // ── T4: first H1 → filename, unnamed notes only (C70 safe sync) ─────
  // Fires on editor blur. Renames the open note to match its first H1 *only while it is still
  // named "Untitled"/"Untitled (n)". Once named, H1 edits never rename (protects inbound links —
  // fs_ops rename does not rewrite [[wikilinks]]). Reverse (filename→body), on-open and background
  // sync are never implemented. Best-effort: any failure leaves the filename unchanged.
  // In-flight sync promise (not a bool): a navigation handler can `await` it to guarantee the
  // rename completes before it switches notes, while the editor blur fires it fire-and-forget.
  // Concurrent callers coalesce onto the same run; it is idempotent once the note is named.
  let syncingName: Promise<void> | null = null;
  function maybeSyncH1Filename(): Promise<void> {
    return (syncingName ??= doSyncH1Filename().finally(() => {
      syncingName = null;
    }));
  }
  async function doSyncH1Filename() {
    if (!root || !activePath || !isUnnamed(activeName)) return;
    const h1 = extractFirstH1(liveDoc);
    if (!h1) return;
    const candidate = sanitizeForFilename(h1);
    if (!candidate || candidate === activeName) return;
    // Capture the target before any await: if the user navigates to another note during the
    // flush/rename, activePath changes — we must not rename (or follow) the wrong note.
    const pathToRename = activePath;
    try {
      await save.flush(); // persist the body (including the H1) to the current path before renaming
      if (save.pending) return; // unsaved edits could not be saved (or are in conflict) → skip the rename
      if (activePath !== pathToRename) return; // navigated away during flush → skip
      let newPath = pathToRename;
      const vault = root;
      await relocate(async () => {
        newPath = await renameNoteUnique(vault, pathToRename, candidate);
        return remapRenamed(pathToRename, newPath, false);
      }, pathToRename);
      reloadPublishChoices();
      await refreshTree();
      if (activePath === newPath) selectedNode = null; // still on the renamed note
      opError = null;
    } catch (e) {
      opError = friendlyError(e);
    }
  }

  /**
   * A structure change, through the save machine (an open note's edits go where the note went),
   * then everything kept by path follows it: favorites, recent, manual order, saved views and
   * collapsed folders.
   */
  async function relocate(change: () => Promise<Remap>, from?: string | string[]): Promise<void> {
    const done: { remap?: Remap } = {};
    const state = here; // the folder the change is made in
    await save.move(async () => (done.remap = await change()), from);
    if (!done.remap || !state) return;
    state.folds.follow(done.remap);
    await Promise.all([state.nav.follow(done.remap), state.views.follow(done.remap)]);
  }

  // ── Inline tree rename (T2) ────────────────────────────────────────
  let renamingPath = $state<string | null>(null);

  /** Start an inline rename of the given node (F2 / Rename button / palette). */
  function beginTreeRename(node: TreeNode | null) {
    if (!node) return;
    selectedNode = node;
    renamingPath = node.path;
  }

  function cancelTreeRename() {
    renamingPath = null;
  }

  /** Commit an inline tree rename. Returns null on success, FriendlyError on failure (input stays open). */
  async function commitTreeRename(
    node: TreeNode,
    rawName: string,
  ): Promise<FriendlyError | null> {
    if (!root) return null;
    const name = rawName.trim();
    if (!name || name === node.name) {
      renamingPath = null; // no-op cancel
      return null;
    }
    const left = await leaveNote(); // preserve unsaved edits before the structure change
    if (left === "asking") {
      return friendlyError("Rename canceled — first answer the question about the open note.");
    }
    if (left === "failed" || left === "busy") {
      return friendlyError(leaveRefusal("Rename", left));
    }
    try {
      const vault = root;
      // The open note, if it is the renamed one or inside it, stays open at its new path.
      await relocate(
        async () =>
          remapRenamed(node.path, await renameNode(vault, node.path, name), node.kind !== "leaf"),
        node.path,
      );
      reloadPublishChoices();
      await refreshTree();
      selectedNode = null;
      renamingPath = null; // success → exit edit mode
      return null;
    } catch (e) {
      return friendlyError(e); // keep renamingPath → input stays open, error shown inline
    }
  }

  /** Keyboard Delete: select the node and delete it (trash). */
  function handleDelete(node: TreeNode) {
    selectedNode = node;
    void deleteSelected();
  }

  async function handleSelect(node: TreeNode) {
    // Before navigating away, deterministically rename the (unnamed) note being left from its first
    // H1 — awaited so it completes before activePath changes (the blur handler may also fire it; the
    // promise coalesces, so this awaits the same run rather than racing it).
    await maybeSyncH1Filename();
    selectedNode = node; // structure-edit target (including folders)
    if (!root) return;
    pendingHeading = null; // a direct open does not scroll to a heading (cleared before the open)
    // preserve unsaved edits of the previous note before navigating anywhere
    const left = await leaveNote();
    if (left === "asking" || left === "failed") return;
    if (!node.body_path) {
      // A container with no folder note → show only its table; clear any stale open note so an
      // unrelated note doesn't linger above the folder's table.
      activePath = null;
      activeName = "";
      content = "";
      save.opened("");
      return;
    }
    const text = await readNote(root, node.body_path);
    if (activePath !== null && samePath(node.body_path, activePath)) {
      // The note already open, opened again (see decideReopen).
      const ownPending = save.pending !== null && samePath(save.pending.path, activePath);
      const action = decideReopen(ownPending, text, liveDoc);
      if (action === "keep") return;
      if (action === "rebuild") reloadVersion += 1;
    }
    content = text;
    activeName = node.name;
    activePath = node.body_path;
    save.opened(content);
  }

  // ── Structure editing (M4) ──────────────────────────────────────────────
  /**
   * The open note now lives at `path` — it, or a folder holding it, was moved or renamed. A new
   * path recreates the editor from `content`, so `content` must hold what is on screen now: left at
   * the text the note was opened with, the next keystroke would save that text over everything
   * typed since.
   */
  function followOpenNote(path: string) {
    content = liveDoc;
    activePath = path;
    activeName = noteStem(path);
  }

  /** A note or folder of one notes folder was put down in another: nothing moves, and the sidebar
   *  says why. */
  function refuseAcrossFolders(): void {
    opError = { summary: NOT_ACROSS_FOLDERS, raw: NOT_ACROSS_FOLDERS };
  }

  /** Reads the open folder's tree again — into that folder's state, even if another opens meanwhile. */
  async function refreshTree() {
    const state = here;
    if (state) state.tree = await listTree(state.root);
  }

  /**
   * Publish choices are carried along by a move and cleared where something is deleted or made,
   * where the file watcher does not look — so the sidebar reads them again after each such change
   * (and after each exchange), not when the tree happens to refresh.
   */
  function reloadPublishChoices() {
    const folder = root;
    const scope = here?.publish;
    if (!folder || !scope) return;
    void scope.load().catch((e) => {
      if (folder === root) opError = friendlyError(e);
    });
  }

  /** Reverse-lookup a node in the tree by body_path (to confirm the rename target for inline title editing). */
  function findByBody(nodes: TreeNode[], body: string): TreeNode | null {
    for (const n of nodes) {
      if (n.body_path && samePath(n.body_path, body)) return n;
      const c = findByBody(n.children, body);
      if (c) return c;
    }
    return null;
  }

  /** Parent directory for a new item. Explicit override (createParent) takes priority; otherwise
   *  a container = inside it, a leaf = sibling (parent), no selection = root. */
  function targetParent(): string {
    if (createParent !== null) return createParent;
    if (!selectedNode) return ""; // the top of the vault
    if (selectedNode.kind === "container") return selectedNode.path;
    return parentDir(selectedNode.path); // leaf selected → create as sibling
  }

  function closeEditor() {
    activePath = null;
    activeName = "";
    content = "";
    // Discards the edit context (including unsaved edits) and the errors about it, so a stale error
    // does not outlive a vault switch or a closed note.
    save.closed();
    // What the last version attempt came to was about the note being left, not this one.
    versionNotice = null;
    relatedNotes.clear();
  }

  function startMode(
    m: "new-folder",
    parentOverride: string | null = null,
  ) {
    createParent = parentOverride;
    mode = m;
    nameInput = "";
    opError = null;
  }

  /**
   * Add a new note under the selected leaf note (design §3.3 auto-promote).
   * Promotes leaf `foo.md` to container `foo/foo.md`, then immediately creates a new Untitled
   * note inside the new container. If the promoted leaf was open, follow the new body path.
   */
  async function startAddChild() {
    if (!root || !selectedNode || selectedNode.kind !== "leaf") return;
    const leaf = selectedNode.path;
    const left = await leaveNote(); // preserve current edits before promote
    if (left === "asking") return;
    if (left === "failed" || left === "busy") {
      opError = friendlyError(leaveRefusal("Operation", left));
      return;
    }
    try {
      const vault = root;
      let newDir = leaf;
      await relocate(async () => {
        newDir = await promoteNode(vault, leaf);
        return remapPromoted(leaf, newDir);
      }, leaf);
      reloadPublishChoices();
      await refreshTree();
      selectedNode = null;
      void createNewNote(newDir); // target the new container
    } catch (e) {
      opError = friendlyError(e);
    }
  }

  function cancelMode() {
    mode = "none";
    nameInput = "";
    createParent = null;
    opError = null;
  }

  /** Create a new "Untitled" note (no dialog), open it, and focus the header title for renaming. */
  async function createNewNote(parent: string) {
    if (!root) return;
    const left = await leaveNote(); // preserve current edits before structure change
    if (left === "asking") return;
    if (left === "failed" || left === "busy") {
      opError = friendlyError(leaveRefusal("Operation", left));
      return;
    }
    try {
      const p = await createUntitledNote(root, parent);
      reloadPublishChoices();
      await refreshTree();
      content = await readNote(root, p);
      activeName = noteStem(p);
      activePath = p;
      save.opened(content);
      selectedNode = null;
      // Wait for the .title header (and its input) to render before focusing.
      // No focus race: Editor remounts on the new docKey but Editor.svelte calls no
      // .focus()/autofocus (verified — only a `.cm-focused` style rule), and CodeMirror
      // does not autofocus by default, so a single tick is enough for .title-input focus.
      await tick();
      startTitleEdit();
    } catch (e) {
      opError = friendlyError(e);
    }
  }

  async function confirmMode() {
    if (!root) return;
    const name = nameInput.trim();
    if (!name) return;
    const left = await leaveNote(); // preserve current edits before structure change
    if (left === "asking") return;
    if (left === "failed" || left === "busy") {
      opError = friendlyError(leaveRefusal("Operation", left));
      return;
    }
    try {
      await createFolder(root, targetParent(), name);
      reloadPublishChoices();
      await refreshTree();
      mode = "none";
      nameInput = "";
      createParent = null;
    } catch (e) {
      opError = friendlyError(e);
    }
  }

  async function deleteSelected() {
    if (!root || !selectedNode) return;
    const target = selectedNode.path;
    const affectsOpen = activePath !== null && pathInside(activePath, target);
    const left = await leaveNote();
    if (left === "asking") return;
    if (left === "failed" || left === "busy") {
      opError = friendlyError(leaveRefusal("Delete", left));
      return;
    }
    try {
      await deleteNode(root, target);
      reloadPublishChoices();
      await refreshTree();
      if (affectsOpen) closeEditor();
      selectedNode = null;
      opError = null;
    } catch (e) {
      opError = friendlyError(e);
    }
  }

  /**
   * Move a node to another folder (destDir) via drag-and-drop. Silently ignores or notifies on
   * meaningless/impossible cases; otherwise delegates to `move_node` then refreshes the tree.
   */
  async function handleMove(src: string, destDir: string) {
    if (!root) return;
    if (samePath(src, destDir)) return; // dropped onto itself — no-op
    if (samePath(parentDir(src), destDir)) return; // already in that folder — no-op
    if (pathInside(destDir, src)) {
      opError = friendlyError("Cannot move a node into its own subfolder.");
      return;
    }
    const left = await leaveNote(); // preserve current edits before move
    if (left === "asking") return;
    if (left === "failed" || left === "busy") {
      opError = friendlyError(leaveRefusal("Move", left));
      return;
    }
    try {
      const vault = root;
      await relocate(async () => {
        return remapMoved(src, await moveNode(vault, src, destDir));
      }, src);
      reloadPublishChoices();
      await refreshTree();
      selectedNode = null;
      opError = null;
    } catch (e) {
      opError = friendlyError(e);
    }
  }

  /**
   * Drop onto a leaf note (adopt): promote leaf to a container and move src into it as a child.
   * The backend `adopt_node` handles this atomically (rolls back the promote on failure). If the
   * open note is the promoted leaf or inside the moved src, follow the new path.
   */
  async function handleAdopt(src: string, leaf: string) {
    if (!root) return;
    if (samePath(src, leaf)) return; // dropped onto itself — no-op
    if (pathInside(leaf, src)) {
      opError = friendlyError("Cannot move a node into its own descendant.");
      return;
    }
    const left = await leaveNote();
    if (left === "asking") return;
    if (left === "failed" || left === "busy") {
      opError = friendlyError(leaveRefusal("Operation", left));
      return;
    }
    try {
      const vault = root;
      await relocate(async () => {
        return remapAdopted(src, leaf, await adoptNode(vault, src, leaf));
      }, [src, leaf]);
      reloadPublishChoices();
      await refreshTree();
      selectedNode = null;
      opError = null;
    } catch (e) {
      opError = friendlyError(e);
    }
  }

  /**
   * Image paste: save the attachment to assets/ next to the current note and return the markdown link to insert.
   * On save failure, surface via saveError and return null (no insertion).
   */
  async function handleImagePaste(dataBase64: string, ext: string): Promise<string | null> {
    if (!root || !activePath) return null;
    try {
      const rel = await saveAttachment(root, activePath, dataBase64, ext);
      reloadPublishChoices();
      saveState.saveError = null;
      return `![](${rel})`;
    } catch (e) {
      saveState.saveError = friendlyError(e);
      return null;
    }
  }

  // ── External change reconciliation (sync.ts callbacks) ───────────────────────────────
  function applyReload(diskContent: string) {
    content = diskContent;
    reloadVersion += 1; // trigger Editor re-creation
    save.reloaded(diskContent);
  }

  /** Removed-note banner: put the note back where it was, holding the unsaved edits. */
  async function resolvePutBack() {
    const edit = save.pending;
    if (!root || !activePath || !edit) return;
    const vault = root;
    const path = activePath;
    const text = edit.text;
    const stem = noteStem(path);
    try {
      // Never overwrites: if something has taken the name meanwhile, the note comes back beside it.
      // When its folder went with it, the note comes back at the top of the vault instead — the
      // edits matter more than the place.
      const created = await createNoteWithContent(vault, parentDir(path), stem, text).catch(() =>
        createNoteWithContent(vault, "", stem, text),
      );
      reloadPublishChoices();
      const moved = !pathInside(created, path);
      if (moved) {
        content = save.pending?.text ?? text; // the editor is recreated for the new path
        activePath = created;
        activeName = noteStem(created);
      }
      save.putBack(text, moved ? created : null); // after the path: it follows the open note
      removedAttention = false;
      await refreshTree();
      if (save.pending) void save.flush();
    } catch (e) {
      saveState.saveError = friendlyError(e); // the edits stay where they are; the banner stays too
    }
  }

  /** Save-failure banner: let the unsaved edits go — the note goes back to what it last saved. */
  function resolveDiscardUnsaved() {
    failureAttention = false;
    applyReload(save.discardUnsaved());
  }

  /** Removed-note banner: let the unsaved edits go. */
  function resolveDiscardRemoved() {
    save.discardRemoved();
    removedAttention = false;
  }

  /** Conflict banner: overwrite with the copy on disk, discarding my edits. */
  function resolveTakeDisk() {
    const disk = save.takeDisk();
    if (disk !== null) applyReload(disk);
    conflictAttention = false;
  }

  /**
   * Conflict banner: keep my edits — they replace the copy on disk now. The copy being replaced is
   * the one the banner showed; if it changed yet again since, the save stops and asks once more.
   */
  function resolveKeepMine() {
    save.keepMine();
    conflictAttention = false;
  }

  /** Last folder name of the vault root path (for the compact sidebar header). Full path is in the title. */
  function vaultName(p: string): string {
    return p.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || p;
  }

  /** Ancestor folders of the open note (breadcrumb). Excludes the filename and the duplicate folder of a container note. */
  function breadcrumb(): string[] {
    if (!root || !activePath) return [];
    const parts = activePath.split("/").filter(Boolean);
    const file = parts.pop() ?? "";
    const stem = file.replace(/\.md$/i, "");
    // Container note (folder/folder.md): if the last folder equals the file stem, it is a duplicate → remove.
    if (parts.length && parts[parts.length - 1] === stem) parts.pop();
    return parts;
  }

  // ── Sidebar resize ──────────────────────────────────────────
  // Adjust width via pointer capture on the drag handle. Persist once on release (avoid localStorage
  // thrashing during drag). pointermove/up are pinned to the handle via setPointerCapture, not window.
  function startResize(e: PointerEvent) {
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const onMove = (ev: PointerEvent) => layout.setWidth(ev.clientX);
    const onUp = (ev: PointerEvent) => {
      handle.releasePointerCapture(ev.pointerId);
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      layout.persistWidth();
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
  }

  // ── Unified palette (P1a Task 11) ───────────────────────────────────
  interface FileEntry {
    name: string;
    path: string;
    kind: "leaf" | "container";
    /** The notes folder it is in, and that folder's name when the sidebar shows several. */
    root?: RootId;
    folder?: string;
  }

  function flattenTree(nodes: TreeNode[], at: Pick<FileEntry, "root" | "folder"> = {}, acc: FileEntry[] = []): FileEntry[] {
    for (const n of nodes) {
      acc.push({ name: n.name, path: n.path, kind: n.kind, ...at });
      if (n.children?.length) flattenTree(n.children, at, acc);
    }
    return acc;
  }

  // Every open folder's notes, each said with its folder when the sidebar shows several.
  let fileIndex = $derived<FileEntry[]>(
    shown.length > 1
      ? shown.flatMap((f) =>
          flattenTree(f.tree, { root: f.root, folder: sidebarName({ path: f.path, label: listLabels[f.root] }) }),
        )
      : flattenTree(tree, { root: root ?? undefined }),
  );

  /** Collect every note's `.md` path: leaf=own path, container=its folder note. */
  function collectNotePaths(nodes: TreeNode[], acc: string[] = []): string[] {
    for (const n of nodes) {
      if (n.kind === "leaf") acc.push(n.path);
      else if (n.body_path) acc.push(n.body_path);
      if (n.children?.length) collectNotePaths(n.children, acc);
    }
    return acc;
  }

  /** Wikilink resolution targets (vault-relative) — passed to the editor; resolve against the live tree. */
  let notePaths = $derived<string[]>(collectNotePaths(tree));

  /** Find the tree node for a note's `.md` path (leaf path or folder note). */
  function findNodeByNotePath(nodes: TreeNode[], notePath: string): TreeNode | null {
    for (const n of nodes) {
      if (n.body_path === notePath || (n.kind === "leaf" && n.path === notePath)) return n;
      const found = n.children?.length ? findNodeByNotePath(n.children, notePath) : null;
      if (found) return found;
    }
    return null;
  }

  /**
   * Open the note a wikilink resolves to (target is vault-relative). Reuses `handleSelect` (flush,
   * read, selection follow) so navigation behaves exactly like clicking the note in the tree.
   */
  async function handleWikiLink(relPath: string, heading: string | undefined) {
    const node = findNodeByNotePath(tree, relPath);
    if (!node) return;
    await handleSelect(node); // clears pendingHeading, then opens (recreates the editor)
    // Set after handleSelect so the editor recreation picks it up and scrolls once on load.
    pendingHeading = heading ?? null;
  }

  /**
   * Rebuild the vault-wide backlink index by reading every note's body once. Frontend scan (no new
   * IPC); the simplicity beats a Rust link graph at this scale: simplicity wins until it measurably does not.
   * A failed read degrades that note to empty rather than aborting the whole index.
   */
  async function rebuildBacklinks() {
    const r = root;
    const state = here;
    if (!r || !state) return;
    const paths = collectNotePaths(tree);
    const resolve = buildWikiResolver(paths).resolve;
    const notes = await Promise.all(
      paths.map(async (path) => ({
        path,
        body: await readNote(r, path).catch(() => ""),
      })),
    );
    state.backlinks.rebuild(notes, resolve);
  }

  // Rebuild the backlink index whenever the note set changes (vault load, create/rename/move/delete).
  // Edits to the open note are handled incrementally on save (see flush); this covers structure.
  $effect(() => {
    void notePaths;
    if (root) void rebuildBacklinks();
  });

  // Refresh the related-notes panel when the active note or scope changes.
  // Keyed on activePath + content (note open) + semanticScopePath (scope shift).
  // Uses `content` (load-only) rather than `liveDoc` to avoid firing on every keystroke.
  $effect(() => {
    const path = activePath;
    const body = content;
    const scope = semanticScopePath;
    const r = root;
    if (r && path) {
      void relatedNotes.load(r, path, body, scope);
    } else {
      relatedNotes.clear();
    }
  });

  // Stop the host generating when the user leaves Chat mode (mirror AskPanel's
  // onDestroy cancel — the shipped /ask I1 lesson: cancel must reach the host).
  $effect(() => {
    if (layout.mode !== "chat") chatStore.cancel();
  });

  // ── Frontmatter table (folder = DB, .md = row) — read-only first slice ────
  // Built from already-parsed frontmatter (no backend leakage; held in memory only). Reads each direct
  // child note's body once via the existing readNote IPC — same frontend-scan precedent as backlinks.
  let folderTable = $state<FolderTable | null>(null);
  async function buildFolderTableFor(node: TreeNode): Promise<void> {
    const r = root;
    if (!r) {
      folderTable = null;
      return;
    }
    const children = node.children.filter((c) => c.kind === "leaf" || c.body_path);
    const notes = await Promise.all(
      children.map(async (c) => {
        const notePath = c.kind === "leaf" ? c.path : (c.body_path as string);
        const body = await readNote(r, notePath).catch(() => "");
        return { name: c.name, path: notePath, frontmatter: parseFrontmatter(body).data };
      }),
    );
    // Guard a stale async result: if the selection moved on while we read, don't commit (a slower
    // earlier read could otherwise overwrite a newer folder's table).
    if (selectedNode?.path !== node.path) return;
    folderTable = buildFolderTable(notes);
  }
  // Recompute when the selection changes to a folder, or when the tree changes underneath it
  // (child added/renamed/deleted). Look the node up in the live tree to avoid a stale children ref.
  $effect(() => {
    const sel = selectedNode;
    void tree;
    if (root && sel && sel.kind === "container") {
      void buildFolderTableFor(findNode(tree, sel.path) ?? sel);
    } else {
      folderTable = null;
    }
  });

  const actions: PaletteActions = {
    openVault: () => { void chooseVault(); },
    toggleTheme: () => { theme.toggle(); },
    toggleSidebar: () => { layout.toggleCollapsed(); },
    toggleReading: () => { reading = !reading; },
    // Entering Chat must go through enterChat() so the session is started (a bare mode flip
    // would render ChatView with no active session). Leaving Chat is a plain mode switch.
    toggleMode: () => {
      if (layout.mode === "note") enterChat();
      else layout.setMode("note");
    },
    // Create at root: parentOverride=root targets the root regardless of selectedNode state.
    newNoteAtRoot: () => { if (root) void createNewNote(""); },
    newFolderAtRoot: () => { if (root) startMode("new-folder", ""); },
    hasSelection: () => selectedNode !== null,
    renameSelected: () => { beginTreeRename(selectedNode); },
    deleteSelected: () => { void deleteSelected(); },
    // Promote is leaf-only — meaningful only when the selected node is a leaf (also checked inside startAddChild).
    promoteSelected: () => { void startAddChild(); },
    toggleFavoriteSelected: () => {
      const p = selectedNode?.path ?? null;
      if (p) void here?.nav.toggleFavorite(p);
    },
    includeSelected: () => { if (selectedNode && here) void here.publish.choose(selectedNode.path, true).catch((e) => (opError = friendlyError(e))); },
    excludeSelected: () => { if (selectedNode && here) void here.publish.choose(selectedNode.path, false).catch((e) => (opError = friendlyError(e))); },
    followFolderSelected: () => { if (selectedNode && here) void here.publish.choose(selectedNode.path, null).catch((e) => (opError = friendlyError(e))); },
    selectedHasPublishChoice: () => selectedNode !== null && (here?.publish.explicit(selectedNode.path) ?? null) !== null,
    moveSelectedUp: () => reorderSelected(-1),
    moveSelectedDown: () => reorderSelected(1),
    rebuildIndex: () => {
      if (root) void rebuildIndex(root);
    },
    hasVault: () => root !== null,
    publishSite: () => { void choosePublishTarget(); },
    publishToWeb: () => { void publishToWeb(); },
    openDeletedNotes: () => { showDeletedNotes = true; },
    hasOpenNote: () => root !== null && activePath !== null,
    // While the alternative is in the editor, a version is added to what is being written there.
    addVersion: () => { void (viewing ? addVersionOfAlternative() : startAddVersion()); },
    openVersionHistory: () => { showVersionHistory = true; },
    startAlternative: () => { void beginAlternative(); },
    openLogDir: () => { void openLogDir(); },
    openSettings: () => { showSettings = true; },
  };

  /** Starts an alternative of the open note from its last version and opens it side by side. */
  async function beginAlternative() {
    if (!root || !activePath) return;
    versionNotice = null;
    try {
      const started = await startAlternative(root, activePath);
      await refreshAlternatives();
      await openAlternative(started);
    } catch (e) {
      versionNotice = friendlyError(e).summary;
    }
  }

  /**
   * Opens the dialog that records a version, after making sure the file on disk is the one the
   * version will be taken from — a version of a state that is still only in the editor would
   * record the wrong thing while looking like it worked.
   */
  async function startAddVersion() {
    if (!root || !activePath || saveState.removed) return; // nothing on disk to record
    versionNotice = null;
    // A version of what is on disk is only the right version once the disk has it.
    if (saveState.dirty && (await leaveNote()) !== "saved") return;
    showAddVersion = true;
  }

  let commands = $derived(activeCommands(buildCommands(actions)));

  /** Search the tree by TreeNode.path (null if not found). */
  function findNode(nodes: TreeNode[], p: string): TreeNode | null {
    for (const n of nodes) {
      if (n.path === p) return n;
      if (n.children?.length) {
        const c = findNode(n.children, p);
        if (c) return c;
      }
    }
    return null;
  }

  /**
   * Palette content search, over every shown notes folder or the open one alone (`scope`): hits
   * name notes, a folder's own note opens as its folder, and with several folders shown each hit
   * names its folder.
   */
  async function searchContentFromPalette(
    query: string,
    scope: ContentScope,
  ): Promise<(FolderHit & { folder?: string })[]> {
    const asked = contentSearchFolders(scope, shown, here);
    if (asked.length === 0) return [];
    const hits = await searchContent(
      asked.map((f) => f.root),
      query,
    );
    return hits.map((h) => {
      const f = asked.find((x) => x.root === h.rootId) ?? null;
      const treeOf = f?.tree ?? tree;
      return {
        ...h,
        path: findNodeByNotePath(treeOf, h.path)?.path ?? h.path,
        folder: shown.length > 1 && f ? sidebarName({ path: f.path, label: listLabels[f.root] }) : undefined,
      };
    });
  }

  /**
   * Scope path for semantic search — the folder the user is currently working in.
   * Priority: selected folder → parent of the open note → null (whole vault).
   * Relative to the vault (`""` at the top of it); the backend scopes the search to documents under it.
   */
  let semanticScopePath = $derived<string | null>(
    selectedNode?.kind === "container"
      ? selectedNode.path
      : activePath
        ? parentDir(activePath)
        : null,
  );

  /** Capture the current tree selection as a pinned chat scope. */
  function chatScopeFromSelection(): ChatScope {
    const sel = selectedNode;
    if (sel?.kind === "container") return { kind: "folder", path: sel.path, label: sel.name };
    if (sel?.kind === "leaf") return { kind: "file", path: sel.path, label: sel.name };
    return { kind: "vault", path: null, label: "Whole vault" };
  }

  /** Enter Chat mode; start a session pinned to the selection only if none is active. */
  function enterChat() {
    if (!chatStore.started) chatStore.startSession(chatScopeFromSelection());
    layout.setMode("chat");
  }

  /** New chat / re-scope: pin to the current selection and start fresh. */
  function newChatFromSelection() {
    chatStore.startSession(chatScopeFromSelection());
  }

  /** The chat scope over every notes folder in the sidebar, when it is offered (several folders, two or more used with AI). */
  const allFolders = $derived(
    allFoldersScope(
      shown.map((f) => ({
        root: f.root,
        name: sidebarName({ path: f.path, label: listLabels[f.root] }),
        usedWithAi: !keptFromAi.has(f.root),
      })),
    ),
  );

  /** Open a cited note — in its own notes folder — and return to Note mode (natural reading flow). */
  function openCitedNote(path: string, folder?: RootId) {
    layout.setMode("note");
    openFileFromPalette(path, folder);
  }

  /** Open a just-saved summary note in Note mode (refresh the tree so it appears in the sidebar). */
  async function openSavedNote(path: string) {
    reloadPublishChoices(); // it may have just been made
    await refreshTree();
    layout.setMode("note");
    openFileFromPalette(path);
  }

  /** Palette file selection → find the matching TreeNode and delegate to handleSelect.
   *  Takes a node's path (file/command/content modes) or a note's `.md` path (semantic hits, a
   *  folder's own note among them) so all modes converge here. */
  function openFileFromPalette(path: string, folder?: RootId): void {
    // A note of a folder no longer open is not looked for in another: the same path there is another note.
    const state = folder ? folders.get(folder) : here;
    if (!state) return;
    const node = findNode(state.tree, path) ?? findNodeByNotePath(state.tree, path);
    if (!node) return;
    // A note of another open folder: the window goes to that folder, as choosing it in its tree does.
    void inFolder(state, handleSelect)(node).then(() => {
      if (here === state) state.nav.pushRecent(node.path);
    });
  }

  /**
   * Move the selected node by delta slots (+1=down, -1=up) within its parent's sibling list and persist order.
   * The sibling array uses the same mergeOrder-applied order as the TreeView render —
   * the parentPath key also matches TreeView (root=root, otherwise the parent container path).
   */
  function reorderSelected(delta: number): void {
    const state = here;
    if (!root || !state || !selectedNode) return;
    const path = selectedNode.path;
    const parentPath = parentDir(path); // "" for a node at the top of the vault
    const parentNode = parentPath === "" ? null : findNode(tree, parentPath);
    const siblings = parentNode ? parentNode.children : tree;
    const ordered = mergeOrder(siblings, state.nav.order[parentPath] ?? [], (n) => n.path);
    const idx = ordered.findIndex((n) => n.path === path);
    if (idx === -1) return;
    const next = moveInArray(ordered, idx, delta);
    if (next === ordered) return; // boundary — no change
    void state.nav.setOrder(parentPath, next.map((n) => n.path));
  }

  function onGlobalKey(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "p") {
      e.preventDefault();
      palette.show();
      return;
    }
    // Don't let a command accelerator fire while the user is typing in a form field (the
    // rename / new-name input) — Ctrl+N there would clobber the in-progress action. The editor
    // (contenteditable) is intentionally not excluded: starting a new note while writing is the point.
    if (e.target instanceof HTMLElement && isFormFieldTag(e.target.tagName)) return;
    // Global command accelerators (e.g. Ctrl+N new note). Only active commands are matched, so a
    // disabled command's shortcut is inert. `commands` is already when()-filtered.
    const cmd = commands.find((c) => c.keybinding && matchKeybinding(c.keybinding, e));
    if (cmd) {
      e.preventDefault();
      void cmd.run();
    }
  }

  // On window close, flush unsaved edits to disk before actually closing (guarantees "always saved").
  onMount(() => {
    // E2E test bridge: bypasses the native folder dialog so Playwright can open a vault directly.
    // It exists in development and in the embedded build the end-to-end launcher makes
    // (`dev:e2e --embedded` sets VITE_TEXTREE_E2E); a shipped build is tree-shaken of it.
    if (import.meta.env.DEV || import.meta.env.VITE_TEXTREE_E2E === "1") {
      (window as unknown as { __textreeTest?: unknown }).__textreeTest = {
        // One folder alone in the sidebar, as the window was before it showed several.
        loadVault: (path: string) => loadVault(path),
        // A folder that joins the sidebar beside those it shows, as «Add notes folder…» does.
        addRoot: async (path: string) => {
          takeList(await workspaceAdd(path));
          return loadVault(path, false);
        },
        // The device's list read again and its folders not shown opened, as at startup.
        openList: async () => {
          const ws = await workspaceList();
          takeList(ws);
          await openListedFolders(ws.roots.filter((r) => !shown.some((f) => f.root === r.id)));
        },
        retryMissing,
        publishTo: publishToDir,
        // Non-destructive read used by E2E to branch safely around the machine-global OS
        // keychain token (no test teardown exists for it — see byo_secret.rs).
        hasPublishToken,
      };
    }

    // Decide the startup vault: restore the last one, or create/open the default on first run.
    // Effects (localStorage, IPC) live here; the decision itself is the pure decideStartup().
    void (async () => {
      const kept = await workspaceList().catch((e) => {
        console.warn("Could not read the list of notes folders:", e);
        return null;
      });
      if (kept?.setAside) console.warn("The list of notes folders could not be read; it was kept at", kept.setAside);
      if (kept) takeList(kept);
      const plan = decideStartup(
        localStorage.getItem(LAST_VAULT_KEY),
        kept?.roots.map((r) => r.path),
      );
      if (plan.action === "restore") {
        try {
          if (await loadVault(plan.path, false)) {
            await finalizeOpenedVault();
            // The device's other notes folders join the sidebar as they open.
            const others = (kept?.roots ?? []).filter((r) => r.id !== root);
            void openListedFolders(others);
          }
        } catch (e) {
          const listed = kept?.roots ?? [];
          if (isFolderNotFound(e)) {
            const lost = listed.find((r) => r.path === plan.path);
            if (lost) markMissing(lost);
            // Another of the device's folders opens instead; this one waits in the sidebar.
            if (await startFromList(listed.filter((r) => r.path !== plan.path))) return;
          }
          // The stored vault was moved/deleted, or is on a disconnected drive. Do NOT silently
          // create a new default over the user's intended vault — that could mask a temporary
          // outage and look like their notes vanished. Surface a recovery prompt instead
          // (open another folder, or start a fresh default vault).
          root = null;
          rootPath = null;
          here = null;
          staleVaultPath = plan.path;
          startupError = String(e);
        }
      } else {
        try {
          await openDefaultVault();
        } catch (e) {
          // First run and the default could not be created anywhere — land on the empty state.
          root = null;
          rootPath = null;
          here = null;
          startupError = String(e);
        }
      }
    })();

    // Auto-start the local-AI host if the user previously consented (device-local flag). On first
    // run / no consent the host stays unspawned until enabled in the ? palette. If BYO is
    // configured, spawn with that config instead of the bundled local model.
    if (getAiConsent()) {
      void prepareAiModel(getByoConfig() ?? undefined);
      aiHost.startPolling(); // durable cold-download indicator, independent of which view is open
    }

    const win = getCurrentWindow();
    // A drive connected, or a folder put back, while the window was in the background.
    const unlistenFocus = win.onFocusChanged(({ payload: focused }) => {
      if (focused) void retryMissing();
    });
    const unlistenClose = win.onCloseRequested(async (event) => {
      // What was typed into an alternative is written first; if it cannot be, the window stays open
      // with the failure on screen.
      if (viewing?.writer.pending) {
        event.preventDefault();
        if (!(await viewing.writer.flush())) return;
        if (!save.pending && save.stranded === 0 && save.writing === 0) {
          await win.destroy();
          return;
        }
      }
      if (!save.pending && save.stranded === 0 && save.writing === 0) return; // nothing to save → proceed with default close
      event.preventDefault();
      // Unsaved edits keep the window open, with the banner or warning saying why (see beforeClosing).
      if ((await save.beforeClosing()) === "close") await win.destroy();
    });

    // Subscribe to external file changes.
    const unlistenSyncP = startSync({
      root: () => root,
      activePath: () => activePath,
      activeDoc: () => liveDoc,
      isDirty: () => saveState.dirty,
      synced: () => save.synced,
      isOpen: (folder) => folders.get(folder) !== undefined,
      setTree: (folder, t) => {
        const state = folders.get(folder);
        if (state) state.tree = t;
      },
      reloadActive: applyReload,
      activeRemoved: () => save.markRemoved(),
      activePresent: () => {
        if (save.markPresent()) removedAttention = false;
      },
      conflict: (disk) => {
        save.markConflict(disk);
        removedAttention = false;
      },
    });

    void diagnostics.load();
    checkForUpdate().then((info) => {
      updateInfo = info;
    });

    return () => {
      void unlistenClose.then((un) => un());
      void unlistenFocus.then((un) => un());
      void unlistenSyncP.then((un) => un());
    };
  });
</script>

<svelte:window onkeydown={onGlobalKey} />
<Palette
  files={fileIndex}
  {commands}
  onOpenFile={openFileFromPalette}
  onRunCommand={(c) => c.run()}
  onSearchContent={searchContentFromPalette}
  vaultRoot={root}
  scopePath={semanticScopePath}
  nav={here?.nav ?? null}
  folderName={shown.length > 1 && here ? sidebarName({ path: here.path, label: listLabels[here.root] }) : null}
/>

{#if aiHost.download}
  {@const dl = formatModelDownload(aiHost.download)}
  {#if dl}
    <div class="ai-download-bar" role="status" aria-label="Local AI model download">
      <span class="ai-dl-label">{dl.label}</span>
      <div class="ai-dl-track" aria-hidden="true">
        <div class="ai-dl-fill" style="width:{dl.ratio * 100}%"></div>
      </div>
      {#if dl.detail}<span class="ai-dl-detail">{dl.detail}</span>{/if}
      <button class="ai-dl-cancel" onclick={() => aiHost.cancel()} disabled={aiHost.cancelling}>
        {aiHost.cancelling ? "Cancelling…" : "Cancel"}
      </button>
    </div>
  {/if}
{/if}

<div class="shell">
  <TitleBar
    label={contextLabel(layout.mode, activeName, rootPath ? vaultName(rootPath) : "")}
    collapsed={layout.collapsed}
    onToggleSidebar={() => layout.toggleCollapsed()}
    onOpenPalette={() => palette.show()}
  />
  <div class="app" style="--sidebar-width: {layout.width}px">
  {#if !layout.collapsed}
  <aside class="sidebar">
    <div class="sidebar-head">
      {#if root}
        <button
          class="vault-name"
          class:fit={here && sidebarEntries.length <= 1}
          onclick={chooseVault}
          title={`Add notes folder… — this one: ${rootPath}`}
        ><Icon name="folder" /><span class="vault-label">{vaultName(rootPath ?? "")}</span></button>
        {#if here && sidebarEntries.length <= 1}
          {@const one = here}
          <!-- One folder: its menu sits by its name, with what has meaning for a single folder. Keyed by
               the folder, so a menu left open does not carry over to the next one. -->
          {#key one.root}
            <RootMenu
              trigger="chevron"
              name={vaultName(rootPath ?? "")}
              onreveal={() => void revealRoot(one.root).catch((e) => (opError = friendlyError(e)))}
              usedWithAi={!keptFromAi.has(one.root)}
              onsetai={(ai) => void setUsedWithAi(one, ai)}
            />
          {/key}
        {/if}
      {/if}
      <AppMenu {commands} onRunCommand={(c) => c.run()} onOpenPalette={() => palette.show()} />
    </div>
    {#if root}
      <div class="toolbar" role="toolbar" aria-label="Note actions">
        <button onclick={() => void createNewNote(targetParent())} title="New note" aria-label="New note"
          ><Icon name="file-plus" /></button>
        <button onclick={() => startMode("new-folder")} title="New folder" aria-label="New folder"
          ><Icon name="folder-plus" /></button>
        <button
          onclick={startAddChild}
          disabled={selectedNode?.kind !== "leaf"}
          title="Promote the selected note to a folder and add a child note inside it"
          aria-label="Add child note"><Icon name="add-child" /></button>
        <span class="toolbar-sep" aria-hidden="true"></span>
        <button onclick={() => beginTreeRename(selectedNode)} disabled={!selectedNode} title="Rename"
          aria-label="Rename"><Icon name="pencil" /></button>
        <button onclick={deleteSelected} disabled={!selectedNode} title="Delete"
          aria-label="Delete"><Icon name="trash" /></button>
      </div>
      {#if mode !== "none"}
        <div class="name-edit">
          <input
            class="name-input"
            placeholder="Folder name"
            bind:value={nameInput}
            onkeydown={(e) => {
              if (e.key === "Enter") confirmMode();
              else if (e.key === "Escape") cancelMode();
            }}
          />
          <button onclick={confirmMode}>OK</button>
          <button onclick={cancelMode}>Cancel</button>
        </div>
      {/if}
      {#if opError}
        <p
          class="op-error"
          title={opError.raw !== opError.summary ? opError.raw : undefined}
        >⚠ {opError.summary}</p>
      {/if}
      <!-- Dropping outside a node (empty area) moves it to the vault root. Node drops are stopPropagation'd.
           This area is the "vault root drop zone" wrapping the tree, so it is marked as a group. -->
      {#if sidebarEntries.length > 1}
        <!-- Several notes folders: each under its own name; working in one makes it the folder the
             window is in (the note open in another is left first). -->
        {#each sidebarEntries as e (e.id)}
          {#if e.wait}
            {@const w = e.wait}
            <!-- A folder of the device's list opening in the background, or one stopped this launch. -->
            <section class="root-section" aria-label={sidebarName(w.root)}>
              <div class="root-head">
                <span class="root-name gone" title={w.root.path}
                  ><Icon name="folder" /><span class="vault-label">{sidebarName(w.root)}</span></span
                >
              </div>
              <div class="root-missing" title={w.root.path}>
                {#if w.stopped}
                  <p>Not opened</p>
                  <div class="root-missing-actions">
                    <button onclick={() => void openListedFolders([w.root])}>Open</button>
                    <button
                      onclick={() => void forgetMissing(w.root)}
                      title="The sidebar stops showing it. Nothing is deleted.">Remove from sidebar</button
                    >
                  </div>
                {:else}
                  <p role="status">Opening…</p>
                  <div class="root-missing-actions">
                    <button onclick={() => stopOpening(w.root)} title="Don't open this folder now. It stays in the sidebar."
                      >Stop</button
                    >
                  </div>
                {/if}
              </div>
            </section>
          {:else if e.m}
            {@const m = e.m}
            <!-- A folder of the device's list that is not there: where it was, and how to find it. -->
            <section class="root-section" aria-label={sidebarName(m)}>
              <div class="root-head">
                <span class="root-name gone" title={m.path}
                  ><Icon name="folder" /><span class="vault-label">{sidebarName(m)}</span></span
                >
              </div>
              <div class="root-missing" title={m.path}>
                <p>Notes folder not found</p>
                <div class="root-missing-actions">
                  <button onclick={() => void locate(m)} title="Show where this folder is now"
                    >Locate…</button
                  >
                  <button
                    onclick={() => void forgetMissing(m)}
                    title="The sidebar stops showing it. Nothing is deleted.">Remove from sidebar</button
                  >
                </div>
              </div>
            </section>
          {:else if e.f}
          {@const f = e.f}
          <section class="root-section" aria-label={sidebarName({ path: f.path, label: listLabels[f.root] })}>
            <div class="root-head" class:active={f === here}>
              <button
                class="root-fold"
                aria-expanded={!f.folds.isCollapsed("")}
                aria-label={f.folds.isCollapsed("") ? "Show notes" : "Hide notes"}
                title={f.folds.isCollapsed("") ? "Show notes" : "Hide notes"}
                onclick={() => f.folds.toggle("")}
                ><Icon name={f.folds.isCollapsed("") ? "chevron-right" : "chevron-down"} size={12} /></button>
              {#if relabeling === f.root}
                <!-- svelte-ignore a11y_autofocus -->
                <input
                  class="root-rename"
                  aria-label="Name in sidebar"
                  value={sidebarName({ path: f.path, label: listLabels[f.root] })}
                  autofocus
                  onkeydown={(e) => {
                    if (e.key === "Enter") void relabel(f, e.currentTarget.value);
                    else if (e.key === "Escape") relabeling = null;
                  }}
                  onblur={(e) => {
                    if (relabeling === f.root) void relabel(f, e.currentTarget.value);
                  }}
                />
              {:else}
                <button class="root-name" onclick={() => void switchTo(f)} title={f.path}
                  ><Icon name="folder" /><span class="vault-label"
                    >{sidebarName({ path: f.path, label: listLabels[f.root] })}</span
                  ></button>
              {/if}
              {#if backedUpOf[f.root] === false}
                <button
                  class="root-backup"
                  data-testid="root-not-backed-up"
                  aria-label={`${sidebarName({ path: f.path, label: listLabels[f.root] })}: ${NOT_BACKED_UP.label}`}
                  title={`${NOT_BACKED_UP.label} — ${NOT_BACKED_UP.tooltip}`}
                  onclick={() => void backUpFolder(f)}><Icon name="cloud-off" size={14} /></button
                >
              {/if}
              <RootMenu
                name={sidebarName({ path: f.path, label: listLabels[f.root] })}
                canMoveUp={shown[0] !== f}
                canMoveDown={shown[shown.length - 1] !== f}
                onrename={() => (relabeling = f.root)}
                onmove={(delta) => void moveInSidebar(f, delta)}
                onreveal={() => void revealRoot(f.root).catch((e) => (opError = friendlyError(e)))}
                onremove={() => void removeFromSidebar(f)}
                usedWithAi={!keptFromAi.has(f.root)}
                onsetai={(ai) => void setUsedWithAi(f, ai)}
              />
            </div>
            {#if !f.folds.isCollapsed("")}
              <div
                class="tree-root"
                role="group"
                aria-label="Top of this notes folder — drop here to move to the top"
                ondragover={(e) => {
                  e.preventDefault();
                  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                }}
                ondrop={(e) => {
                  e.preventDefault();
                  const picked = decodePicked(e.dataTransfer?.getData(DRAG_MIME));
                  if (!picked) return;
                  if (picked.root !== f.root) refuseAcrossFolders();
                  else void inFolder(f, handleMove)(picked.path, "");
                }}
              >
                <TreeView
                  folder={f}
                  top
                  nodes={f.tree}
                  parentPath={""}
                  onselect={inFolder(f, handleSelect)}
                  onmove={inFolder(f, handleMove)}
                  onadopt={inFolder(f, handleAdopt)}
                  onrename={inFolder(f, (node: TreeNode) => beginTreeRename(node))}
                  ondelete={inFolder(f, handleDelete)}
                  onfavorite={(node) => f.nav.toggleFavorite(node.path)}
                  oncommitrename={f === here ? commitTreeRename : async () => null}
                  oncancelrename={cancelTreeRename}
                  onforeign={refuseAcrossFolders}
                  editingPath={f === here ? renamingPath : null}
                  selectedPath={f === here ? (selectedNode?.path ?? null) : null}
                />
              </div>
            {/if}
          </section>
          {/if}
        {/each}
      {:else}
        <div
          class="tree-root"
          role="group"
          aria-label="Vault root — drop here to move to the root"
          ondragover={(e) => {
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
          }}
          ondrop={(e) => {
            e.preventDefault();
            const picked = decodePicked(e.dataTransfer?.getData(DRAG_MIME));
            if (!picked || !root) return;
            if (picked.root !== root) refuseAcrossFolders();
            else handleMove(picked.path, "");
          }}
        >
          {#if here}
            <TreeView
              folder={here}
              top
              nodes={tree}
              parentPath={""}
              onselect={handleSelect}
              onmove={handleMove}
              onadopt={handleAdopt}
              onrename={(node) => beginTreeRename(node)}
              ondelete={handleDelete}
              onfavorite={(node) => here?.nav.toggleFavorite(node.path)}
              oncommitrename={commitTreeRename}
              oncancelrename={cancelTreeRename}
              onforeign={refuseAcrossFolders}
              editingPath={renamingPath}
              selectedPath={selectedNode?.path ?? null}
            />
          {/if}
        </div>
      {/if}
    {:else}
      <p class="hint">{NO_VAULT_HINT}</p>
    {/if}
  </aside>
  <div
    class="resize-handle"
    role="separator"
    aria-orientation="vertical"
    aria-label="Resize sidebar"
    onpointerdown={startResize}
  ></div>
  {/if}
  <main class="content">
    {#if updateInfo}
      <UpdateBanner info={updateInfo} />
    {/if}
    <DiagnosticsNotice />
    {#if publishing}
      <div class="publish-banner publishing" role="status" aria-busy="true">
        <span>{cloudConnecting ? "Connecting… (sign in in the browser window that opened)" : "Publishing…"}</span>
      </div>
    {:else if publishNotice}
      <div class="publish-banner {publishNotice.kind}" role="status">
        <span title={publishNotice.detail}>{publishNotice.kind === "ok" ? "✓" : "⚠"} {publishNotice.text}</span>
        {#if publishNotice.onRetry}
          <button
            class="banner-retry"
            onclick={() => {
              // Snapshot onRetry before clearing the notice, then invoke — order is deliberate so the
              // banner clears immediately and the closure isn't lost when publishNotice is nulled.
              const retry = publishNotice?.onRetry;
              publishNotice = null;
              retry?.();
            }}
          >Retry</button>
        {/if}
        <button
          class="banner-dismiss"
          onclick={() => (publishNotice = null)}
          aria-label="Dismiss"
        ><Icon name="x" size={14} /></button>
      </div>
    {/if}
    {#if backupNotice}
      <div class="publish-banner {backupNotice.kind}" role="status" data-testid="backup-notice">
        <span title={backupNotice.detail}>{backupNotice.kind === "ok" ? "✓" : "⚠"} {backupNotice.text}</span>
        <button
          class="banner-dismiss"
          onclick={() => (backupNotice = null)}
          aria-label="Dismiss"
        ><Icon name="x" size={14} /></button>
      </div>
    {/if}
    {#if root && showSyncConflicts}
      <div class="conflict-banner" role="status" aria-label="Possible sync conflicts">
        <div class="conflict-head">
          <span>⚠ Possible sync conflicts — your sync tool kept duplicate copies. Nothing was changed; review them.</span>
          <button
            class="banner-dismiss"
            onclick={() => (dismissedConflictSig = conflictSig)}
            aria-label="Dismiss"
          >×</button>
        </div>
        <ul class="conflict-list">
          {#each syncConflicts as c (c.path)}
            <li>
              <button class="conflict-item" onclick={() => openFileFromPalette(c.path)} title={c.path}>
                {c.name}
              </button>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
    {#if root && vaultFallbackPath}
      <div class="conflict-banner" role="status" aria-label="Vault created in a fallback location">
        <div class="conflict-head">
          <span>ⓘ Your Documents folder couldn't be used, so your vault was created here: {vaultFallbackPath}</span>
          <button
            class="banner-dismiss"
            onclick={() => (vaultFallbackPath = null)}
            aria-label="Dismiss"
          >×</button>
        </div>
        <ul class="conflict-list">
          <li>
            <button class="conflict-item" onclick={() => { vaultFallbackPath = null; void chooseVault(); }}>
              Open a different folder…
            </button>
          </li>
        </ul>
      </div>
    {/if}
    {#if root && settingsNotice}
      <div class="conflict-banner" role="status" aria-label="Settings" data-testid="settings-notice">
        <div class="conflict-head">
          <span>⚠ {settingsNotice}</span>
          <button
            class="banner-dismiss"
            onclick={() => (settingsNotice = null)}
            aria-label="Dismiss"
          >×</button>
        </div>
      </div>
    {/if}
    {#if root && showForeignViews}
      <div class="conflict-banner" role="status" aria-label="Saved views from another location">
        <div class="conflict-head">
          <span>⚠ {here?.views.foreignFolders.length} saved table view group(s) were created in a different vault location and aren't shown here. Saved views are tied to the folder path, so moving the vault or opening it on another device unlinks them. Nothing was deleted.</span>
          <button
            class="banner-dismiss"
            onclick={() => (dismissedForeignViews = true)}
            aria-label="Dismiss"
          >×</button>
        </div>
      </div>
    {/if}
    {#if layout.mode === "chat" && root}
      <ChatView
        vault={root}
        tree={tree}
        onOpenNote={openCitedNote}
        onNewChat={newChatFromSelection}
        onAllFolders={allFolders ? () => chatStore.startSession(allFolders) : undefined}
        onBack={() => layout.setMode("note")}
        onSaved={openSavedNote}
      />
    {:else if !root}
      <div class="empty-state">
        <h1 class="empty-brand">Textree</h1>
        {#if staleVaultPath}
          <p class="empty-sub">Couldn't open your last vault — it may have moved, been deleted, or be on a disconnected drive.</p>
          <p class="empty-path">{staleVaultPath}</p>
          <div class="empty-actions">
            {#each missing.filter((m) => m.path === staleVaultPath) as m (m.id)}
              <button class="open-cta" onclick={() => void locate(m)}>Locate…</button>
            {/each}
            <button class="open-cta" onclick={chooseVault}>Open a folder</button>
            <button class="open-cta secondary" onclick={startWithDefaultVault}>Start with a default vault</button>
          </div>
        {:else}
          <p class="empty-sub">{NO_VAULT_PROMPT}</p>
          <button class="open-cta" onclick={chooseVault}>Open vault</button>
          {#if startupError}
            <p class="status error">⚠ Could not open vault: {startupError}</p>
          {/if}
        {/if}
      </div>
    {:else if activePath}
      <header class="title">
        <span class="crumbs">
          {#each breadcrumb() as seg}
            <span class="crumb">{seg}</span>
            <span class="sep">›</span>
          {/each}
          {#if titleEditing}
            <input
              class="title-input"
              use:focusSelect
              bind:value={titleInput}
              onkeydown={(e) => {
                if (e.key === "Enter") commitTitle();
                else if (e.key === "Escape") cancelTitleEdit();
              }}
              onblur={commitTitle}
            />
          {:else}
            <button
              class="note-name"
              onclick={startTitleEdit}
              title="Click to change the title (file name)"
            >{activeName}</button>
          {/if}
        </span>
        {#if saveState.saveError}
          <span
            class="status error"
            title={saveState.saveError.raw !== saveState.saveError.summary ? saveState.saveError.raw : undefined}
          >⚠ Save failed: {saveState.saveError.summary}</span>
        {:else if saveState.removed}
          <span class="status error">⚠ Moved/deleted externally</span>
        {:else if versionNotice}
          <span class="status" data-testid="version-notice">{versionNotice}</span>
        {/if}
        {#if backup}
          <button
            type="button"
            class="status backup-status"
            data-testid="backup-status"
            title={backup.tooltip}
            onclick={() => (showBackup = true)}
          >{backup.label}</button>
        {/if}
        <div class="title-tools">
          {#if !saveState.saveError && !saveState.removed}
            <span
              class="status"
              data-testid="save-status"
              title={saveState.stalled
                ? "Your edits are kept and will be written as soon as the folder responds."
                : undefined}
            >{saveState.stalled
                ? "● Still saving — the folder isn't answering"
                : saveState.dirty
                  ? "● Saving…"
                  : "Saved"}</span>
          {/if}
          <button
            class="icon-btn read-toggle"
            onclick={() => (reading = !reading)}
            title={reading ? "Switch to editing" : "Switch to reading view"}
            aria-label={reading ? "Switch to editing" : "Switch to reading view"}
            aria-pressed={reading}
          ><Icon name={reading ? "pencil" : "book-open"} /></button>
          <button
            class="icon-btn"
            onclick={enterChat}
            title="Switch to chat"
            aria-label="Switch to chat"
          ><Icon name="message-square" /></button>
        </div>
      </header>
      {#if saveState.conflictDisk !== null}
        <div
          class="banner"
          class:attention={conflictAttention}
          role="alert"
          tabindex="-1"
          data-testid="conflict-banner"
          bind:this={conflictBanner}
        >
          <span>This note also changed elsewhere while you have unsaved edits.</span>
          <span class="banner-actions">
            <button onclick={resolveTakeDisk}>Load the copy on disk</button>
            <button onclick={resolveKeepMine}>Keep my edits</button>
          </span>
        </div>
      {/if}
      {#if saveState.saveFailure && saveState.dirty && !saveState.removed && saveState.conflictDisk === null}
        <div
          class="banner"
          class:attention={failureAttention}
          role="alert"
          tabindex="-1"
          data-testid="save-failed-banner"
          bind:this={failureBanner}
        >
          <span>Your latest edits could not be saved: {saveState.saveFailure.summary}</span>
          <span class="banner-actions">
            <button onclick={() => void save.flush()}>Try again</button>
            <button onclick={resolveDiscardUnsaved}>Discard my edits</button>
          </span>
        </div>
      {/if}
      {#if saveState.removed && saveState.dirty}
        <div
          class="banner"
          class:attention={removedAttention}
          role="alert"
          tabindex="-1"
          data-testid="removed-banner"
          bind:this={removedBanner}
        >
          <span>This note was moved or deleted outside the app. Your unsaved edits are still here.</span>
          <span class="banner-actions">
            <button onclick={resolvePutBack}>Put it back with my edits</button>
            <button onclick={resolveDiscardRemoved}>Discard my edits</button>
          </span>
        </div>
      {/if}
      {#if viewingAlternative}
        <div class="banner" role="status" data-testid="alternative-viewing">
          <span>
            {viewingAlternative.arrived
              ? "You are looking at the version from elsewhere."
              : "You are writing the alternative of this note."}
          </span>
          <span class="banner-actions">
            {#if !viewingAlternative.arrived}
              <button onclick={() => void addVersionOfAlternative()} data-testid="alternative-add-version">Add version</button>
            {/if}
            {#if comparing === null}
              <button onclick={() => (comparing = viewingAlternative?.id ?? null)} data-testid="alternative-compare">Compare</button>
            {/if}
            <button onclick={() => void backToNote()} data-testid="alternative-back">Back to this note</button>
          </span>
        </div>
        {#if altFailure}
          <p class="hint" role="alert" data-testid="alternative-failure">{altFailure}</p>
        {/if}
      {:else if altNotice && comparing === null}
        <div class="banner" role="status" data-testid="alternative-notice">
          <span>{altNotice.text}</span>
          <span class="banner-actions">
            <button onclick={() => { if (altNotice) void openAlternative(altNotice.alternative); }} data-testid="alternative-open">Open it</button>
            <button onclick={() => (comparing = altNotice?.alternative.id ?? null)} data-testid="alternative-compare">Compare</button>
          </span>
        </div>
      {/if}
      {#if saveState.removed && !saveState.dirty}
        <p class="hint">This note was moved or deleted externally. Select another note.</p>
      {:else}
        <PageHeader
          icon={getField(frontmatter.data, "icon") ?? ""}
          title={getField(frontmatter.data, "title") ?? ""}
        />
        <div class="note-body">
          <div class="editor-pane">
            {#if viewing}
              <Editor
                docKey={`alternative:${viewing.alternative.id}`}
                initialDoc={viewing.initial}
                editable={!viewing.alternative.arrived}
                {reading}
                {notePaths}
                onchange={handleAltEdit}
                onImagePaste={handleImagePaste}
                onWikiLink={handleWikiLink}
              />
            {:else}
            <Editor
              docKey={`${activePath}@${reloadVersion}`}
              initialDoc={content}
              {reading}
              {notePaths}
              scrollToHeading={pendingHeading}
              onchange={handleEdit}
              onImagePaste={handleImagePaste}
              onWikiLink={handleWikiLink}
              onBlur={() => void maybeSyncH1Filename()}
            />
            {/if}
          </div>
          <Backlinks
            links={here?.backlinks.for(activePath) ?? []}
            onOpen={(p) => handleWikiLink(p, undefined)}
          />
          <RelatedNotes
            related={relatedNotes.items}
            onOpen={(p) => handleWikiLink(p, undefined)}
          />
        </div>
      {/if}
    {:else if selectedNode?.kind !== "container"}
      <p class="hint">{NO_NOTE_PROMPT}</p>
    {/if}
    {#if layout.mode === "note" && selectedNode?.kind === "container" && folderTable && here}
      <!-- Key by folder path so the (ephemeral) sort state resets when switching folders. -->
      {#key selectedNode.path}
        <FolderTableView
          table={folderTable}
          folder={selectedNode.path}
          views={here.views}
          onOpen={openFileFromPalette}
        />
      {/key}
    {/if}
    {#if showAddVersion && root && activePath}
      <AddVersion
        {root}
        paths={[activePath]}
        published={here?.publish.isIncluded(activePath) ?? false}
        onclose={() => { showAddVersion = false; }}
        ondone={(message) => {
          versionNotice = message;
          historyRevision++;
          void refreshBackup();
          // A new version is only on this computer until it reaches the repository.
          if (root) void backupStore.syncIfConnected(root);
        }}
      />
    {/if}
    {#if comparingAlternative && root && activePath && comparingAlternative.rel === activePath}
      {#key comparingAlternative.id}
        <Alternatives
          {root}
          path={activePath}
          alternative={comparingAlternative}
          current={liveDoc}
          shown={viewing?.alternative.id === comparingAlternative.id ? altLive : null}
          beforeEnding={() => settleAlternativeDraft(comparingAlternative.id)}
          onopen={viewing ? undefined : () => void openAlternative(comparingAlternative)}
          dirty={saveState.dirty}
          onclose={() => { comparing = null; }}
          onchanged={(noteChanged) => {
            void refreshAlternatives();
            void refreshBackup();
            if (noteChanged && activePath) void openSavedNote(activePath);
            if (root) void backupStore.syncIfConnected(root);
          }}
        />
      {/key}
    {/if}
    {#if showVersionHistory && root && activePath}
      <VersionHistory
        {root}
        path={activePath}
        revision={historyRevision}
        dirty={saveState.dirty}
        onclose={() => { showVersionHistory = false; }}
        onrestored={() => { if (activePath) void openSavedNote(activePath); }}
      />
    {/if}
    {#if movedOut}
      <MigrationNotice moved={movedOut} onclose={() => { movedOut = null; }} />
    {/if}
    {#if showDeletedNotes && root}
      <!-- Keyed on the folder: what the panel said about another folder does not carry over. -->
      {#key root}
        <DeletedNotes
          {root}
          {tree}
          onclose={() => { showDeletedNotes = false; }}
          onrestored={() => {
            reloadPublishChoices();
            void refreshTree();
          }}
        />
      {/key}
    {/if}
    {#if publishConfirm}
      <PublishConfirm
        root={publishConfirm.root}
        destination={publishConfirm.destination}
        onpublish={() => publishConfirm?.answer(true)}
        oncancel={() => publishConfirm?.answer(false)}
        settleOpenNote={async () => !saveState.dirty || (await leaveNote()) === "saved"}
        onadded={() => {
          void refreshBackup();
          // New versions are only on this computer until they reach the repository.
          if (root) void backupStore.syncIfConnected(root);
        }}
      />
    {/if}
    {#if showBackup && root}
      <BackupDialog {root} onclose={() => { showBackup = false; }} />
    {/if}
    <!-- No `&& root` guard (unlike the other panels): Settings is usable with no vault open — the Vault section's "Open vault" path needs it. -->
    {#if showSettings}
      <Settings
        {root}
        {rootPath}
        onOpenVault={() => { showSettings = false; void chooseVault(); }}
        onclose={() => { showSettings = false; }}
      />
    {/if}
  </main>
  </div>
</div>

<style>
  .shell {
    display: flex;
    flex-direction: column;
    height: 100vh;
  }
  .app {
    display: flex;
    flex: 1;
    min-height: 0;
    font-family: var(--font-ui);
    color: var(--text-normal);
    background: var(--bg-primary);
  }
  .sidebar {
    width: var(--sidebar-width);
    flex-shrink: 0;
    background: var(--bg-secondary);
    overflow: auto;
    padding: var(--sp-2);
  }
  /* Drag handle between the sidebar and the content. Narrow width, generous hit area (margin). */
  .resize-handle {
    flex-shrink: 0;
    width: 1px;
    background: var(--border);
    cursor: col-resize;
    position: relative;
    /* Lift above the content pane. The editor that follows is itself positioned, so with an auto
       z-index it paints later and swallows the half of the hit area that overhangs to the right,
       leaving only the sidebar-side half grabbable. */
    z-index: 1;
  }
  .resize-handle::after {
    /* Invisible wide hit area (±3px). */
    content: "";
    position: absolute;
    inset: 0 -3px;
  }
  .resize-handle:hover {
    background: var(--accent);
  }
  .sidebar-head {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    margin-bottom: var(--sp-2);
  }
  /* The only folder's menu (▾) sits right after its name; the app's menu keeps the far end. */
  .vault-name.fit {
    flex: 0 1 auto;
  }
  .sidebar-head :global(.app-menu) {
    margin-left: auto;
  }
  .vault-name {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    font: inherit;
    font-size: var(--font-size-small);
    font-weight: var(--font-weight-semibold);
    text-align: left;
    padding: var(--sp-1) var(--sp-2);
    cursor: pointer;
    color: var(--text-normal);
    background: none;
    border: none;
    border-radius: var(--radius-s);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    transition: background var(--transition-fast);
  }
  .vault-name:hover {
    background: var(--bg-hover);
  }
  .vault-name:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .vault-name :global(svg) {
    flex-shrink: 0;
    color: var(--text-muted);
  }
  .vault-label {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .content {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--bg-primary);
  }
  /* Editor + backlinks column. The editor pane grows and scrolls; the backlinks panel sits below. */
  .note-body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .editor-pane {
    flex: 1;
    min-height: 0;
  }
  .title {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
    padding: var(--sp-2) var(--sp-4);
    border-bottom: 1px solid var(--border);
  }
  .crumbs {
    display: flex;
    align-items: baseline;
    gap: var(--sp-1);
    min-width: 0;
    overflow: hidden;
  }
  .crumb {
    color: var(--text-muted);
    font-size: var(--font-size-small);
    white-space: nowrap;
  }
  .sep {
    color: var(--text-faint);
    font-size: var(--font-size-small);
  }
  .note-name {
    font: inherit;
    font-weight: var(--font-weight-semibold);
    color: var(--text-normal);
    background: none;
    border: none;
    padding: 2px var(--sp-1);
    margin: 0;
    cursor: text;
    border-radius: var(--radius-s);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: background var(--transition-fast);
  }
  .note-name:hover {
    background: var(--bg-hover);
  }
  .title-input {
    font: inherit;
    font-weight: var(--font-weight-semibold);
    color: var(--text-normal);
    background: var(--bg-primary);
    border: 1px solid var(--accent);
    border-radius: var(--radius-s);
    padding: 1px var(--sp-1);
    min-width: 0;
  }
  .title-input:focus {
    outline: none;
  }
  /* Reading/editing toggle. */
  .read-toggle {
    align-self: center;
  }
  .read-toggle[aria-pressed="true"] {
    color: var(--accent);
  }
  /* Chrome on demand: tools stay hidden until the header is hovered/focused,
     so a captured note shows just title + breadcrumb. */
  .title-tools {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    opacity: 0;
    transition: opacity 0.12s ease;
  }
  .title:hover .title-tools,
  .title:focus-within .title-tools {
    opacity: 1;
  }
  .status {
    font-size: var(--font-size-smallest);
    font-weight: var(--font-weight-normal);
    color: var(--text-muted);
  }
  /* Outside the hover-revealed tools on purpose: a missing backup has to stay in view. */
  .backup-status {
    margin-left: auto;
    padding: 0;
    border: none;
    background: none;
    font-family: inherit;
    cursor: pointer;
  }
  .backup-status:hover,
  .backup-status:focus-visible {
    color: var(--text-normal);
    text-decoration: underline;
  }
  .backup-status + .title-tools {
    margin-left: 0;
  }
  .status.error {
    color: var(--text-error);
  }
  .publish-banner {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: var(--sp-2) var(--sp-3);
    font-size: var(--font-size-small);
    border-bottom: 1px solid var(--border);
    background: var(--bg-secondary);
  }
  .publish-banner.ok {
    color: var(--accent);
  }
  .publish-banner.error {
    color: var(--text-error);
  }
  .publish-banner.publishing {
    color: var(--text-muted);
  }
  .banner-retry {
    border: 1px solid var(--border);
    background: none;
    color: inherit;
    cursor: pointer;
    font-size: var(--font-size-small);
    padding: var(--sp-1) var(--sp-2);
    border-radius: var(--radius-s);
    transition: background var(--transition-fast);
  }
  .banner-retry:hover {
    background: var(--bg-hover);
  }
  .publish-banner span {
    flex: 1;
  }
  .banner-dismiss {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    background: none;
    color: inherit;
    cursor: pointer;
    line-height: 1;
    padding: var(--sp-1);
    border-radius: var(--radius-s);
    opacity: 0.7;
    transition: opacity var(--transition-fast);
  }
  .banner-dismiss:hover {
    opacity: 1;
  }
  .banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    padding: var(--sp-2) var(--sp-3);
    background: var(--warning-bg);
    border-bottom: 1px solid var(--warning-border);
    font-size: var(--font-size-small);
    color: var(--warning-text);
  }
  /* Someone tried to leave the note before answering: the question has to be answered first. */
  .banner.attention {
    box-shadow: inset 0 0 0 2px var(--warning-border);
    animation: banner-attention 0.4s ease-in-out 2;
  }
  @keyframes banner-attention {
    50% {
      background: var(--warning-border);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .banner.attention {
      animation: none;
    }
  }
  .banner-actions {
    display: flex;
    gap: var(--sp-2);
    flex-shrink: 0;
  }
  .banner-actions button {
    font: inherit;
    padding: 3px var(--sp-2);
    cursor: pointer;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-s);
    background: var(--bg-primary);
    color: var(--text-normal);
  }
  .banner-actions button:hover {
    background: var(--bg-hover);
  }
  .conflict-banner {
    padding: var(--sp-2) var(--sp-3);
    background: var(--warning-bg);
    border-bottom: 1px solid var(--warning-border);
    font-size: var(--font-size-small);
    color: var(--warning-text);
  }
  .conflict-head {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
  }
  .conflict-head span {
    flex: 1;
  }
  .conflict-list {
    list-style: none;
    margin: var(--sp-1) 0 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1) var(--sp-2);
  }
  .conflict-item {
    font: inherit;
    cursor: pointer;
    padding: 0 var(--sp-2);
    border: 1px solid var(--warning-border);
    border-radius: var(--radius-s);
    background: var(--bg-primary);
    color: var(--text-normal);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .conflict-item:hover {
    background: var(--bg-hover);
  }
  /* Icon buttons (note-header read-toggle / chat). Square, borderless, highlighted only on hover. */
  .icon-btn {
    flex-shrink: 0;
    width: 26px;
    height: 26px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: var(--font-size-ui);
    cursor: pointer;
    color: var(--text-muted);
    background: none;
    border: none;
    border-radius: var(--radius-s);
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }
  .icon-btn:hover {
    background: var(--bg-hover);
    color: var(--text-normal);
  }
  /* Empty state (no vault open) — centered onboarding in the content. */
  .empty-state {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--sp-3);
    text-align: center;
    padding: var(--sp-8);
  }
  .empty-brand {
    margin: 0;
    font-size: 2.4em;
    font-weight: var(--font-weight-semibold);
    letter-spacing: -0.01em;
    color: var(--text-normal);
  }
  .empty-sub {
    margin: 0;
    color: var(--text-muted);
  }
  .open-cta {
    margin-top: var(--sp-2);
    padding: var(--sp-2) var(--sp-5);
    font: inherit;
    font-size: var(--font-size-ui);
    font-weight: var(--font-weight-medium);
    cursor: pointer;
    color: var(--text-on-accent);
    background: var(--accent);
    border: none;
    border-radius: var(--radius-m);
    transition: background var(--transition-fast);
  }
  .open-cta:hover {
    background: var(--accent-hover);
  }
  .empty-path {
    margin: 0;
    padding: var(--sp-1) var(--sp-2);
    max-width: 32rem;
    font-size: var(--font-size-smaller);
    color: var(--text-muted);
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: var(--radius-s);
    word-break: break-all;
  }
  .empty-actions {
    display: flex;
    gap: var(--sp-2);
    flex-wrap: wrap;
    justify-content: center;
  }
  .open-cta.secondary {
    color: var(--text-muted);
    background: var(--bg-secondary);
    border: 1px solid var(--border);
  }
  .open-cta.secondary:hover {
    background: var(--bg-secondary-alt);
  }
  .ai-download-bar {
    position: fixed;
    left: 50%;
    bottom: var(--sp-4);
    transform: translateX(-50%);
    z-index: 50;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    max-width: min(90vw, 40rem);
    padding: var(--sp-2) var(--sp-3);
    font-size: var(--font-size-smaller);
    color: var(--text-muted);
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: var(--radius-m);
    box-shadow: var(--shadow-m);
  }
  .ai-dl-label {
    white-space: nowrap;
  }
  .ai-dl-track {
    flex: 1;
    min-width: 6rem;
    height: var(--sp-1);
    background: var(--bg-secondary-alt);
    border-radius: var(--radius-s);
    overflow: hidden;
  }
  .ai-dl-fill {
    height: 100%;
    background: var(--accent);
    border-radius: var(--radius-s);
    transition: width var(--transition-normal);
  }
  .ai-dl-detail {
    white-space: nowrap;
  }
  .ai-dl-cancel {
    font: inherit;
    font-size: var(--font-size-smaller);
    cursor: pointer;
    color: var(--text-muted);
    background: transparent;
    border: 1px solid var(--border);
    border-radius: var(--radius-s);
    padding: 2px var(--sp-2);
  }
  .ai-dl-cancel:hover:not(:disabled) {
    background: var(--bg-secondary-alt);
  }
  .ai-dl-cancel:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .toolbar {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    margin-bottom: var(--sp-2);
  }
  .toolbar button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    cursor: pointer;
    color: var(--text-muted);
    background: none;
    border: none;
    border-radius: var(--radius-s);
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }
  .toolbar button:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--text-normal);
  }
  .toolbar button:disabled {
    opacity: 0.35;
    cursor: default;
  }
  /* Divides creation actions (note/folder/child) from edit actions (rename/delete). */
  .toolbar-sep {
    width: 1px;
    align-self: stretch;
    margin: var(--sp-1) var(--sp-1);
    background: var(--border);
  }
  /* Visible keyboard focus for the icon-only chrome controls (quality floor). */
  .toolbar button:focus-visible,
  .icon-btn:focus-visible,
  .banner-dismiss:focus-visible,
  .read-toggle:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .name-edit {
    display: flex;
    gap: var(--sp-1);
    margin-bottom: var(--sp-2);
  }
  .name-input {
    flex: 1;
    min-width: 0;
    font: inherit;
    font-size: var(--font-size-smaller);
    padding: 2px var(--sp-1);
    color: var(--text-normal);
    background: var(--bg-primary);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-s);
  }
  .name-input:focus {
    outline: none;
    border-color: var(--accent);
  }
  .name-edit button {
    font: inherit;
    font-size: var(--font-size-smaller);
    padding: 2px var(--sp-2);
    cursor: pointer;
    color: var(--text-normal);
    background: var(--bg-primary);
    border: 1px solid var(--border);
    border-radius: var(--radius-s);
  }
  .name-edit button:hover {
    background: var(--bg-hover);
  }
  .op-error {
    color: var(--text-error);
    font-size: var(--font-size-smaller);
    margin: 0 0 var(--sp-2);
  }
  .hint {
    color: var(--text-muted);
    padding: var(--sp-3);
  }
  /* Fill the remaining height so the empty area below the tree is also a drop target (move to root). */
  .tree-root {
    min-height: 80px;
  }
  .root-section + .root-section {
    border-top: 1px solid var(--border);
    margin-top: var(--sp-1);
    padding-top: var(--sp-1);
  }
  .root-section .tree-root {
    min-height: var(--sp-4);
  }
  .root-head {
    display: flex;
    align-items: center;
  }
  .root-name {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    font: inherit;
    font-size: var(--font-size-small);
    font-weight: var(--font-weight-semibold);
    text-align: left;
    padding: var(--sp-1) var(--sp-2);
    border: none;
    background: none;
    cursor: pointer;
    color: var(--text-muted);
  }
  .root-name.gone {
    cursor: default;
    opacity: 0.6;
  }
  .root-missing {
    padding: 0 var(--sp-2) var(--sp-1) var(--sp-5);
    font-size: var(--font-size-smaller);
    color: var(--text-muted);
  }
  .root-missing p {
    margin: 0 0 var(--sp-1);
  }
  .root-missing-actions {
    display: flex;
    gap: var(--sp-1);
    flex-wrap: wrap;
  }
  .root-missing-actions button {
    font: inherit;
    padding: var(--sp-1) var(--sp-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-s);
    background: none;
    color: var(--text-normal);
    cursor: pointer;
  }
  .root-missing-actions button:hover {
    background: var(--bg-hover);
  }
  .root-head.active .root-name {
    color: var(--text-normal);
  }
  /* Outside the row's menu on purpose: a missing backup stays in view (as in the title bar). */
  .root-backup {
    display: inline-flex;
    padding: var(--sp-1);
    color: var(--text-muted);
    background: none;
    border: none;
    border-radius: var(--radius-s);
    cursor: pointer;
  }
  .root-backup:hover {
    color: var(--text-normal);
    background: var(--bg-hover);
  }
  .root-backup:focus-visible {
    outline: 2px solid var(--accent);
  }
  .root-fold {
    display: inline-flex;
    padding: var(--sp-1);
    margin-left: var(--sp-1);
    color: var(--text-muted);
    background: none;
    border: none;
    border-radius: var(--radius-s);
    cursor: pointer;
  }
  .root-fold:hover {
    background: var(--bg-hover);
  }
  .root-fold:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .root-head .root-name {
    padding-left: 0;
  }
  .root-name:hover {
    background: var(--bg-hover);
  }
  .root-name:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .root-rename {
    flex: 1;
    min-width: 0;
    margin: 0 var(--sp-1);
    padding: var(--sp-1) var(--sp-2);
    font: inherit;
    font-size: var(--font-size-small);
    color: var(--text-normal);
    background: var(--bg-primary);
    border: 1px solid var(--accent);
    border-radius: var(--radius-s);
  }
  .tree-root:focus {
    outline: none;
  }
</style>
