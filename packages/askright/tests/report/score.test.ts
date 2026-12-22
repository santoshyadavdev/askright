import { expect, test } from 'vitest';
import type { Finding } from '../../src/core/index.js';
import { rankEvents, weaknessScore } from '../../src/report/index.js';
import type { StoredEvent } from '../../src/store/index.js';

/** gen/vague-request is outcome-gated: a clean outcome refutes it. gen/test-runner is not. */
const warn: Finding = { ruleId: 'gen/vague-request', severity: 'warn', message: 'm', evidence: 'e' };
const runnerWarn: Finding = { ruleId: 'gen/test-runner', severity: 'warn', message: 'm', evidence: 'e' };
const info: Finding = { ruleId: 'gen/no-target', severity: 'info', message: 'm', evidence: 'e' };

const ev = (id: string, over: Partial<StoredEvent> = {}): StoredEvent => ({
  id,
  agent: 'claude-code',
  sessionId: 's',
  timestamp: '2026-10-03T08:00:00.000Z',
  repo: null,
  text: id,
  followUps: [],
  outcome: 'accepted',
  findings: [],
  ...over,
});

test('weaknessScore weights corrections, warnings and bad outcomes', () => {
  expect(weaknessScore(ev('clean', { findings: [info] }))).toBe(0);
  expect(weaknessScore(ev('abandoned', { outcome: 'abandoned' }))).toBe(2);
  expect(weaknessScore(ev('retried', { outcome: 'retried', followUps: ['no', 'no'], findings: [warn] }))).toBe(7);
});

test('an accepted prompt without corrections refutes shape-only warnings', () => {
  expect(weaknessScore(ev('accepted-shape', { findings: [warn, info] }))).toBe(0);
  // A content mismatch (wrong test runner) stays worth improving even when the agent obliged.
  expect(weaknessScore(ev('accepted-runner', { findings: [runnerWarn] }))).toBe(1);
  // A troubled outcome keeps the shape warning: the prediction came true.
  expect(weaknessScore(ev('retried-shape', { outcome: 'retried', followUps: ['no'], findings: [warn] }))).toBe(5);
  expect(weaknessScore(ev('pending-shape', { outcome: 'pending', findings: [warn] }))).toBe(1);
});

test('abandoned after agent errors, with nothing corrected, is not the prompt\'s fault', () => {
  expect(weaknessScore(ev('agent-error', { outcome: 'abandoned', agentErrors: 2 }))).toBe(0);
  // Shape warnings don't count either: the agent failed before the prompt could prove anything.
  expect(weaknessScore(ev('agent-error-shape', { outcome: 'abandoned', agentErrors: 1, findings: [warn] }))).toBe(0);
  // A content mismatch still counts even then.
  expect(weaknessScore(ev('agent-error-runner', { outcome: 'abandoned', agentErrors: 1, findings: [runnerWarn] }))).toBe(1);
  expect(weaknessScore(ev('abandoned-anyway', { outcome: 'abandoned' }))).toBe(2);
});

test('rankEvents drops zero scores, sorts by score then recency, and limits', () => {
  const events = [
    ev('zero'),
    ev('one-old', { findings: [runnerWarn], timestamp: '2026-10-01T00:00:00.000Z' }),
    ev('one-new', { findings: [runnerWarn], timestamp: '2026-10-02T00:00:00.000Z' }),
    ev('seven', { outcome: 'retried', followUps: ['a', 'b'], findings: [warn] }),
  ];
  expect(rankEvents(events).map((r) => [r.event.id, r.score])).toEqual([
    ['seven', 7],
    ['one-new', 1],
    ['one-old', 1],
  ]);
  expect(rankEvents(events, 1)).toHaveLength(1);
});
