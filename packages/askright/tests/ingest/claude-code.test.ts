import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { claudeCode } from '../../src/ingest/claude-code.js';
import { buildEvents } from '../../src/ingest/events.js';

const home = fileURLToPath(new URL('../fixtures/agent-home', import.meta.url));

test('discovers session jsonl files', () => {
  const sources = claudeCode.discover(home);
  expect(sources).toHaveLength(1);
  expect(sources[0]).toMatch(/session-a\.jsonl$/);
});

test('reads prompts, ignores tool results/sidechains/commands, counts malformed records', () => {
  const { turns, skipped } = claudeCode.read(claudeCode.discover(home)[0]!);
  expect(skipped).toBe(2);
  expect(turns.filter((t) => !t.signal).map((t) => [t.role, t.text])).toEqual([
    ['user', 'Create a product list component using *ngFor'],
    ['assistant', 'Here is the component.'],
    ['user', 'no, use signals for the list'],
    ['assistant', 'Updated.'],
  ]);
  expect(turns[0]).toMatchObject({ agent: 'claude-code', sessionId: 'sess-a', cwd: '/work/shop' });

  const events = buildEvents(turns);
  expect(events).toHaveLength(1);
  // The fixture's Esc marker counts as one stop.
  expect(events[0]).toMatchObject({ outcome: 'retried', followUps: ['no, use signals for the list'], interruptions: 1 });
});

test('an API error record becomes an error signal, not a reply', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'ngc-cc-')), 'err.jsonl');
  const rec = (o: object) => JSON.stringify(o);
  writeFileSync(
    file,
    [
      rec({ type: 'user', sessionId: 's', timestamp: '2026-12-01T10:00:00.000Z', cwd: '/w', message: { role: 'user', content: 'Build the cart page' } }),
      rec({
        type: 'assistant',
        sessionId: 's',
        timestamp: '2026-12-01T10:00:05.000Z',
        cwd: '/w',
        isApiErrorMessage: true,
        message: { role: 'assistant', content: [{ type: 'text', text: 'API Error: 529' }], usage: { input_tokens: 0, output_tokens: 0 } },
      }),
      rec({ type: 'user', sessionId: 's', timestamp: '2026-12-01T10:00:10.000Z', cwd: '/w', message: { role: 'user', content: 'Build the cart page' } }),
      rec({ type: 'assistant', sessionId: 's', timestamp: '2026-12-01T10:00:20.000Z', cwd: '/w', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } }),
    ].join('\n') + '\n',
  );
  const { turns } = claudeCode.read(file);
  expect(turns.map((t) => t.signal ?? t.role)).toEqual(['user', 'error', 'user', 'assistant']);
  const events = buildEvents(turns);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ text: 'Build the cart page', agentErrors: 1, followUps: [], outcome: 'accepted', openedSession: true });
});

test('skips injected meta, compact-summary and interruption records', () => {
  const { turns } = claudeCode.read(claudeCode.discover(home)[0]!);
  const texts = turns.map((t) => t.text).join('\n');
  expect(texts).not.toContain('injected skill instructions');
  expect(texts).not.toContain('continued from a previous conversation');
  expect(texts).not.toContain('[Request interrupted by user');
});
