import { describe, expect, it } from 'vitest';
import type { RootId } from './ipc';
import { allFoldersScope, citationKey, citationLabel, scopeRoots, scopeTitle, type ChatFolder } from './chatScope.helpers';

const f = (root: string, name: string, usedWithAi = true): ChatFolder => ({ root: root as RootId, name, usedWithAi });

describe('chat over all folders', () => {
  it('is offered only with several folders, two or more of them used with AI', () => {
    expect(allFoldersScope([f('a', 'Work')])).toBeNull();
    expect(allFoldersScope([f('a', 'Work'), f('b', 'Home', false)])).toBeNull();
    const scope = allFoldersScope([f('a', 'Work'), f('b', 'Home', false), f('c', 'Study')]);
    expect(scope?.kind).toBe('all');
    expect(scope?.roots).toEqual(['a', 'c']);
    expect(scope?.leftOut).toEqual(['Home']);
  });

  it('searches its folders; every other scope searches the open folder', () => {
    const all = allFoldersScope([f('a', 'Work'), f('c', 'Study')])!;
    expect(scopeRoots(all, 'z' as RootId)).toEqual(['a', 'c']);
    expect(scopeRoots({ kind: 'vault', path: null, label: 'Whole vault' }, 'z' as RootId)).toEqual(['z']);
  });

  it('says on the chip which folders are asked and which are left out', () => {
    const all = allFoldersScope([f('a', 'Work'), f('b', 'Home', false), f('c', 'Study')])!;
    expect(scopeTitle(all)).toBe('Work, Study · Not used with AI: Home');
    expect(scopeTitle({ kind: 'folder', path: 'projects', label: 'projects' })).toBe('projects');
  });

  it('names a cited note by its folder, and tells apart the same path in two folders', () => {
    const all = allFoldersScope([f('a', 'Work'), f('c', 'Study')])!;
    const inA = { rootId: 'a' as RootId, path: 'plan.md', snippet: '' };
    const inC = { rootId: 'c' as RootId, path: 'plan.md', snippet: '' };
    expect(citationLabel(inA, all)).toBe('Work › plan.md');
    expect(citationKey(inA)).not.toBe(citationKey(inC));
    expect(citationLabel(inA, { kind: 'vault', path: null, label: 'Whole vault' })).toBe('plan.md');
  });
});
