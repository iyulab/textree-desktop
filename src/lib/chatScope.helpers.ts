import type { RootId } from './ipc';
import type { Citation } from './ask.helpers';

export type ChatScopeKind = 'file' | 'folder' | 'vault' | 'all';

/** What a chat answers from: a note, a folder or the whole of the open notes folder — or every notes folder in the sidebar. */
export interface ChatScope {
  kind: ChatScopeKind;
  path: string | null; // file/folder path relative to the vault; null for whole-vault and all folders
  label: string;
  /** With `all`: the folders asked, in the sidebar's order. */
  roots?: RootId[];
  /** With `all`: the names of the sidebar's folders, by id — a cited note says which folder it is in. */
  names?: Record<string, string>;
  /** With `all`: the names of the folders left out because they are not used with AI. */
  leftOut?: string[];
}

/** A notes folder of the sidebar, as the chat scope sees it. */
export interface ChatFolder {
  root: RootId;
  name: string;
  usedWithAi: boolean;
}

export const ALL_FOLDERS = 'All notes folders';

/**
 * The scope over every notes folder in the sidebar — offered only when there are several folders
 * and at least two of them are used with AI (with one, it is that folder's own scope).
 */
export function allFoldersScope(folders: ChatFolder[]): ChatScope | null {
  const used = folders.filter((f) => f.usedWithAi);
  if (folders.length < 2 || used.length < 2) return null;
  return {
    kind: 'all',
    path: null,
    label: ALL_FOLDERS,
    roots: used.map((f) => f.root),
    names: Object.fromEntries(folders.map((f) => [f.root, f.name])),
    leftOut: folders.filter((f) => !f.usedWithAi).map((f) => f.name),
  };
}

/** The folders a chat in `scope` searches: all its folders, or the open one. */
export function scopeRoots(scope: ChatScope, open: RootId): RootId[] {
  return scope.kind === 'all' && scope.roots?.length ? scope.roots : [open];
}

/** The hover line of the scope chip: what is searched, and which folders are left out and why. */
export function scopeTitle(scope: ChatScope): string {
  if (scope.kind !== 'all') return scope.path ?? 'Whole vault';
  const asked = (scope.roots ?? []).map((r) => scope.names?.[r] ?? r).join(', ');
  const left = scope.leftOut?.length ? ` · Not used with AI: ${scope.leftOut.join(', ')}` : '';
  return `${asked}${left}`;
}

/** A citation's key in its list — the same path can be in two folders. */
export function citationKey(c: Citation): string {
  return `${c.rootId ?? ''}\u0000${c.path}`;
}

/** How a citation reads: with all folders in scope, its folder's name first. */
export function citationLabel(c: Citation, scope: ChatScope): string {
  const folder = scope.kind === 'all' && c.rootId ? scope.names?.[c.rootId] : undefined;
  return folder ? `${folder} › ${c.path}` : c.path;
}
