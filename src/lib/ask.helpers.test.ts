import { describe, it, expect } from 'vitest';
import {
  hasUsableContext,
  selectContext,
  buildAskPrompt,
  extractCitations,
  buildChatMessages,
  fileToContext,
  resolveGenerationGate,
  generatorFailureMessage,
  pruneOrphanedAssistantTurn,
  dropTrailingAssistantTurn,
  answerEndNotice,
  returnQuestion,
  stillReadingNotice,
  type ChatTurn,
} from './ask.helpers';
import type { SemanticHit } from './ipc';

const hit = (path: string, score = 0.9) => ({ path, snippet: `snippet of ${path}`, score });
const hit2 = (path: string, snippet: string): SemanticHit => ({ path, snippet, score: 1 });
const u = (text: string): ChatTurn => ({ role: 'user', text, citations: [] });
const a = (text: string): ChatTurn => ({ role: 'assistant', text, citations: [] });

describe('a note found by several of its passages', () => {
  const root = (r: string) => r as NonNullable<SemanticHit['rootId']>;

  it('is cited once, by its best passage', () => {
    const cited = extractCitations([hit2('long.md', 'best'), hit2('b.md', 'b'), hit2('long.md', 'next')]);
    expect(cited.map((c) => [c.path, c.snippet])).toEqual([['long.md', 'best'], ['b.md', 'b']]);
  });

  it('is not taken for a note of the same path in another folder', () => {
    const hits = [{ ...hit2('a.md', '1'), rootId: root('x') }, { ...hit2('a.md', '2'), rootId: root('y') }];
    expect(extractCitations(hits)).toHaveLength(2);
  });

  it('still gives the model every passage', () => {
    const [, user] = buildAskPrompt('q', [hit2('long.md', 'first passage'), hit2('long.md', 'second passage')]);
    expect(user.content).toContain('first passage');
    expect(user.content).toContain('second passage');
  });
});

describe('a question asked while the folder is still being read', () => {
  it('says so, for one folder and for several', () => {
    expect(stillReadingNotice(1)).toBe('Still reading this folder — ask again in a moment.');
    expect(stillReadingNotice(2)).toBe('Still reading 2 folders — ask again in a moment.');
  });

  it('goes back to the composer and leaves the conversation before it as it was', () => {
    const answered: ChatTurn = { role: 'assistant', text: 'a', citations: [] };
    const back = returnQuestion([u('first'), answered, u('second')], '');
    expect(back).toEqual({ turns: [u('first'), answered], draft: 'second' });
  });

  it('never replaces what is already being typed', () => {
    const turns = [u('asked')];
    expect(returnQuestion(turns, 'typing')).toEqual({ turns, draft: 'typing' });
  });
});

describe('ask.helpers', () => {
  it('hasUsableContext is false for empty hits', () => {
    expect(hasUsableContext([])).toBe(false);
    expect(hasUsableContext([hit('a.md')])).toBe(true);
  });

  it('selectContext keeps top-5 by input order (already score-sorted)', () => {
    const hits = Array.from({ length: 8 }, (_, i) => hit(`n${i}.md`));
    expect(selectContext(hits).map(h => h.path)).toEqual(['n0.md','n1.md','n2.md','n3.md','n4.md']);
  });

  it('buildAskPrompt grounds the model in context and forbids hallucination', () => {
    const msgs = buildAskPrompt('What is X?', [hit('a.md')]);
    expect(msgs[0].role).toBe('system');
    expect(msgs[0].content.toLowerCase()).toContain('answer only using');  // grounding phrase
    expect(msgs[0].content.toLowerCase()).toContain("could not find"); // say not found
    expect(msgs.find(m => m.role === 'user')!.content).toContain('What is X?');
    expect(msgs.some(m => m.content.includes('a.md'))).toBe(true);  // source labeled in context
  });

  it('buildAskPrompt caps context to top-5 via selectContext', () => {
    const hits = Array.from({ length: 8 }, (_, i) => hit(`n${i}.md`));
    const msgs = buildAskPrompt('What is X?', hits);
    const userContent = msgs.find(m => m.role === 'user')!.content;
    // Verify only top-5 sources are included
    expect(userContent).toContain('n0.md');
    expect(userContent).toContain('n4.md');
    expect(userContent).not.toContain('n5.md');
    expect(userContent).not.toContain('n6.md');
    expect(userContent).not.toContain('n7.md');
  });

  it('extractCitations keeps the folder a hit came from', () => {
    const [c] = extractCitations([{ rootId: 'r' as SemanticHit['rootId'], path: 'a.md', snippet: 's', score: 1 }]);
    expect(c.rootId).toBe('r');
  });

  it('extractCitations maps fed hits to clickable citations', () => {
    expect(extractCitations([hit('a.md'), hit('b.md')]))
      .toEqual([{ path: 'a.md', snippet: 'snippet of a.md' }, { path: 'b.md', snippet: 'snippet of b.md' }]);
  });
});

describe('buildChatMessages', () => {
  it('starts with a single grounding system message', () => {
    const msgs = buildChatMessages([], 'What is X?', [hit2('a.md', 'X is a thing.')]);
    expect(msgs[0].role).toBe('system');
    expect(msgs[0].content.toLowerCase()).toContain('only');
  });

  it('includes prior turns in order between system and the current question', () => {
    const history: ChatTurn[] = [
      { role: 'user', text: 'First question', citations: [] },
      { role: 'assistant', text: 'First answer', citations: [] },
    ];
    const msgs = buildChatMessages(history, 'Follow-up', [hit2('a.md', 'ctx')]);
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(msgs[1].content).toBe('First question');
    expect(msgs[2].content).toBe('First answer');
    expect(msgs[3].content).toContain('Follow-up');
  });

  it('embeds the retrieved context into the current (last) user message', () => {
    const msgs = buildChatMessages([], 'Q?', [hit2('notes/a.md', 'the relevant snippet')]);
    const last = msgs[msgs.length - 1];
    expect(last.role).toBe('user');
    expect(last.content).toContain('notes/a.md');
    expect(last.content).toContain('the relevant snippet');
    expect(last.content).toContain('Q?');
  });

  it('trims history to the most recent maxHistory turns (drops oldest)', () => {
    const history: ChatTurn[] = Array.from({ length: 8 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `turn ${i}`,
      citations: [],
    }));
    const msgs = buildChatMessages(history, 'now', [hit2('a.md', 'c')], { maxHistory: 4 });
    const historyMsgs = msgs.slice(1, -1); // drop system + current user
    expect(historyMsgs).toHaveLength(4);
    expect(historyMsgs[0].content).toBe('turn 4'); // oldest 4 dropped
    expect(historyMsgs[3].content).toBe('turn 7');
  });

  it('buildAskPrompt equals buildChatMessages with empty history', () => {
    const hits = [hit2('a.md', 'snippet')];
    expect(buildAskPrompt('Q?', hits)).toEqual(buildChatMessages([], 'Q?', hits));
  });
});

describe('fileToContext', () => {
  it('returns one synthetic hit carrying the whole file body', () => {
    const out = fileToContext('notes/topic.md', 'Line one.\nLine two.');
    expect(out).toHaveLength(1);
    expect(out[0].path).toBe('notes/topic.md');
    expect(out[0].snippet).toBe('Line one.\nLine two.');
  });

  it('truncates a body longer than maxChars', () => {
    const body = 'x'.repeat(50);
    const out = fileToContext('a.md', body, 10);
    expect(out[0].snippet.length).toBe(10);
  });

  it('returns an empty array for an empty/whitespace body (no usable context)', () => {
    expect(fileToContext('a.md', '   \n  ')).toEqual([]);
  });
});

describe('resolveGenerationGate', () => {
  it('ready when host ready, generator ready, no error', () => {
    expect(resolveGenerationGate({ status: 'ready', generatorReady: true })).toBe('ready');
  });
  it('preparing when host ready but generator not yet ready', () => {
    expect(resolveGenerationGate({ status: 'ready', generatorReady: false })).toBe('preparing');
  });
  it('preparing while the host is still starting', () => {
    expect(resolveGenerationGate({ status: 'starting', generatorReady: false })).toBe('preparing');
  });
  it('error when host ready and a generator error is present', () => {
    expect(resolveGenerationGate({ status: 'ready', generatorReady: false, generatorError: 'boom' })).toBe('error');
  });
  it('error wins even if generatorReady is somehow true', () => {
    expect(resolveGenerationGate({ status: 'ready', generatorReady: true, generatorError: 'boom' })).toBe('error');
  });
  it('ignores a stale generator error while the host is not ready', () => {
    expect(resolveGenerationGate({ status: 'unavailable', generatorReady: false, generatorError: 'boom' })).toBe('preparing');
  });
});

describe('pruneOrphanedAssistantTurn', () => {
  it('drops a trailing assistant turn left orphaned by a generation error', () => {
    const turns = [u('Q1'), a('')]; // empty orphan from a failed run
    expect(pruneOrphanedAssistantTurn(turns, 'error')).toEqual([u('Q1')]);
  });

  it('drops a trailing half-finished assistant turn (mid-stream error)', () => {
    const turns = [u('Q1'), a('partial ans')];
    expect(pruneOrphanedAssistantTurn(turns, 'error')).toEqual([u('Q1')]);
  });

  it('drops a trailing partial assistant turn interrupted by cancel (mid-stream, generating)', () => {
    const turns = [u('Q1'), a('half-streamed ')]; // in-flight turn frozen by cancel()
    expect(pruneOrphanedAssistantTurn(turns, 'generating')).toEqual([u('Q1')]);
  });

  it('keeps a finalized assistant turn from a healthy run (status not error)', () => {
    const turns = [u('Q1'), a('full answer')];
    expect(pruneOrphanedAssistantTurn(turns, 'done')).toEqual(turns);
  });

  it('does not drop a trailing user turn when cancelled before any assistant turn (searching)', () => {
    const turns = [u('Q1')];
    expect(pruneOrphanedAssistantTurn(turns, 'generating')).toEqual(turns);
  });

  it('does not drop a trailing user turn even in the error state (generator-load failure: no orphan)', () => {
    const turns = [u('Q1')];
    expect(pruneOrphanedAssistantTurn(turns, 'error')).toEqual(turns);
  });

  it('leaves an empty conversation unchanged', () => {
    expect(pruneOrphanedAssistantTurn([], 'error')).toEqual([]);
  });
});

describe('dropTrailingAssistantTurn', () => {
  it('drops a trailing assistant turn regardless of status (Regenerate use case)', () => {
    const turns = [u('Q1'), a('full answer')];
    expect(dropTrailingAssistantTurn(turns)).toEqual([u('Q1')]);
  });

  it('drops a trailing empty assistant turn (Stop before any token arrived)', () => {
    const turns = [u('Q1'), a('')];
    expect(dropTrailingAssistantTurn(turns)).toEqual([u('Q1')]);
  });

  it('leaves turns unchanged when the trailing turn is a user turn', () => {
    const turns = [u('Q1')];
    expect(dropTrailingAssistantTurn(turns)).toEqual(turns);
  });

  it('leaves an empty conversation unchanged', () => {
    expect(dropTrailingAssistantTurn([])).toEqual([]);
  });

  it('preserves multi-turn history before the dropped trailing turn', () => {
    const turns = [u('Q1'), a('A1'), u('Q2'), a('A2')];
    expect(dropTrailingAssistantTurn(turns)).toEqual([u('Q1'), a('A1'), u('Q2')]);
  });
});

describe('answerEndNotice', () => {
  it('says an answer was cut off, and why, in plain words', () => {
    expect(answerEndNotice('length')).toBe('This answer reached its length limit.');
    expect(answerEndNotice('degeneration')).toBe('This answer stopped because it began repeating itself.');
  });

  it('says nothing under an answer that finished', () => {
    expect(answerEndNotice(undefined)).toBeNull();
  });
});

describe('generatorFailureMessage', () => {
  it('names the bundled model when no custom server is configured', () => {
    expect(generatorFailureMessage('model download failed', false)).toBe(
      'Local AI failed to start: model download failed',
    );
  });
  it('names the custom server when one is configured', () => {
    expect(generatorFailureMessage('an API key is required', true)).toBe(
      "The custom AI server can't be used: an API key is required",
    );
  });
});
