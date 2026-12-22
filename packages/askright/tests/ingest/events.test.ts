import { describe, expect, test } from 'vitest';
import type { RawTurn } from '../../src/core/index.js';
import { buildEvents, isCorrection, isFailureComplaint, isResubmission } from '../../src/ingest/events.js';

const turn = (index: number, role: RawTurn['role'], text: string, sessionId = 's1'): RawTurn => ({
  agent: 'claude-code',
  sessionId,
  index,
  timestamp: `2026-10-01T10:00:0${index}.000Z`,
  role,
  text,
  cwd: '/work/shop',
});

describe('isCorrection', () => {
  test.each([
    ['no, use signals for the list', true],
    ["don't use NgModule", true],
    ['it didn\'t compile', true],
    ['Actually make it a pipe', true],
    ['please use inject() instead', true],
    ['still failing', true],
    ['Now add tests for it', false],
    ['Add a login form', false],
    ['no worries, take your time', false],
    ['No problem. Now add tests', false],
    ['actually, also add a footer', false],
    ['Actually can you also update the README', false],
    ['no worries, but use signals instead', true],
    ['actually that is wrong', true],
  ])('%s -> %s', (text, expected) => {
    expect(isCorrection(text)).toBe(expected);
  });

  test('accepts typographic apostrophes', () => {
    expect(isCorrection('don’t use NgModule')).toBe(true);
  });
});

describe('buildEvents', () => {
  test('groups corrections after a reply as follow-ups', () => {
    const events = buildEvents([
      turn(0, 'user', 'Create a product list'),
      turn(1, 'assistant', 'done'),
      turn(2, 'user', 'no, use signals'),
      turn(3, 'assistant', 'fixed'),
      turn(4, 'user', 'Now add tests'),
    ]);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      text: 'Create a product list',
      followUps: ['no, use signals'],
      outcome: 'retried',
      repo: '/work/shop',
      agent: 'claude-code',
      sessionId: 's1',
      timestamp: '2026-10-01T10:00:00.000Z',
    });
    expect(events[1]).toMatchObject({ text: 'Now add tests', followUps: [], outcome: 'abandoned' });
  });

  test('a correction without an intervening reply starts a new event', () => {
    const events = buildEvents([turn(0, 'user', 'Add a form'), turn(1, 'user', 'no wait, a dialog')]);
    expect(events.map((e) => e.text)).toEqual(['Add a form', 'no wait, a dialog']);
  });

  test('accepted when replied without corrections; ids are stable and per-session', () => {
    const turns = [turn(1, 'assistant', 'hi'), turn(0, 'user', 'Add a form'), turn(0, 'user', 'Other', 's2')];
    const a = buildEvents(turns);
    const b = buildEvents([...turns].reverse());
    expect(a.find((e) => e.sessionId === 's1')?.outcome).toBe('accepted');
    expect(a.map((e) => e.id).sort()).toEqual(b.map((e) => e.id).sort());
    expect(new Set(a.map((e) => e.id)).size).toBe(2);
  });
});

describe('isResubmission', () => {
  test.each([
    ['Add a login form', 'add a  login form.', true],
    ['Add a login form', 'ADD A LOGIN FORM!', true],
    ['Add a login form', 'Add a logout form', false],
    ['   ', '   ', false],
  ])('%s vs %s -> %s', (a, b, expected) => {
    expect(isResubmission(a, b)).toBe(expected);
  });
});

describe('isFailureComplaint', () => {
  test.each([
    ['still failing', true],
    ['Still not working!', true],
    ['same error again', true],
    ['that broke', true],
    ['it didn’t work', true],
    ['try again', true],
    ['no, still failing', true],
    ['no, use signals for the list', false],
    ['still failing, use the legacy builder instead', false],
    ['add retry logic', false],
  ])('%s -> %s', (text, expected) => {
    expect(isFailureComplaint(text)).toBe(expected);
  });
});

describe('session position and agent errors', () => {
  const error = (index: number): RawTurn => ({ ...turn(index, 'assistant', ''), signal: 'error' });

  test('only the first prompt of a session opens it', () => {
    const events = buildEvents([
      turn(0, 'user', 'Create a product list'),
      turn(1, 'assistant', 'done'),
      turn(2, 'user', 'Now add tests'),
      turn(0, 'user', 'Other session', 's2'),
    ]);
    expect(events.map((e) => [e.text, e.openedSession ?? false])).toEqual([
      ['Create a product list', true],
      ['Now add tests', false],
      ['Other session', true],
    ]);
  });

  test('a prompt after a resumed session\'s history does not open it', () => {
    const events = buildEvents([turn(0, 'assistant', 'earlier reply'), turn(1, 'user', 'Now add tests')]);
    expect(events[0]?.openedSession).toBeUndefined();
  });

  test('an agent error is counted and the resend is swallowed', () => {
    const events = buildEvents([
      turn(0, 'user', 'Create a product list'),
      error(1),
      turn(2, 'user', 'Create a product list'),
      turn(3, 'assistant', 'done'),
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ text: 'Create a product list', followUps: [], agentErrors: 1, outcome: 'accepted' });
  });

  test('a complaint typed right after an agent error is not a correction of the prompt', () => {
    const events = buildEvents([
      turn(0, 'user', 'Create a product list'),
      error(1),
      turn(2, 'user', 'still failing'),
      turn(3, 'assistant', 'done'),
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ followUps: [], agentErrors: 1, outcome: 'accepted' });
  });

  test('a resend of the latest correction after an agent error is not a second correction', () => {
    const events = buildEvents([
      turn(0, 'user', 'Create a product list'),
      turn(1, 'assistant', 'done'),
      turn(2, 'user', 'no, use signals'),
      error(3),
      turn(4, 'user', 'no, use signals'),
      turn(5, 'assistant', 'fixed'),
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ followUps: ['no, use signals'], agentErrors: 1, outcome: 'retried' });
  });

  test('a revision typed right after an agent error is still a correction', () => {
    const events = buildEvents([
      turn(0, 'user', 'Create a product list'),
      error(1),
      turn(2, 'user', 'no, use signals for the list'),
      turn(3, 'assistant', 'done'),
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ followUps: ['no, use signals for the list'], agentErrors: 1, outcome: 'retried' });
  });

  test('a correction after a real reply still counts, even when an error came earlier', () => {
    const events = buildEvents([
      turn(0, 'user', 'Create a product list'),
      error(1),
      turn(2, 'user', 'Create a product list'),
      turn(3, 'assistant', 'done'),
      turn(4, 'user', 'no, use signals'),
    ]);
    expect(events[0]).toMatchObject({ followUps: ['no, use signals'], agentErrors: 1, outcome: 'retried' });
  });

  test('a resend after a successful reply stays its own prompt, so deleting it by id holds', () => {
    const events = buildEvents([
      turn(0, 'user', 'Create a product list'),
      turn(1, 'assistant', 'done'),
      turn(2, 'user', 'create a product list'),
      turn(3, 'assistant', 'done again'),
    ]);
    expect(events.map((e) => e.text)).toEqual(['Create a product list', 'create a product list']);
  });

  test('a new prompt after an error is still its own prompt', () => {
    const events = buildEvents([turn(0, 'user', 'Create a product list'), error(1), turn(2, 'user', 'Build the checkout page instead of that')]);
    expect(events.map((e) => e.text)).toEqual(['Create a product list', 'Build the checkout page instead of that']);
    expect(events[0]).toMatchObject({ agentErrors: 1, outcome: 'abandoned' });
  });
});

describe('follow-ups across repos', () => {
  const inRepo = (t: RawTurn, cwd: string): RawTurn => ({ ...t, cwd });
  const turns = [
    turn(0, 'user', 'Add a login form'),
    turn(1, 'assistant', 'Added it.'),
    inRepo(turn(2, 'user', 'no, use signals'), '/work/billing'),
  ];

  test('a correction made in another repo starts its own prompt', () => {
    const events = buildEvents(turns);
    expect(events.map((e) => [e.text, e.repo, e.followUps])).toEqual([
      ['Add a login form', '/work/shop', []],
      ['no, use signals', '/work/billing', []],
    ]);
  });

  test('a correction from a subfolder of the same repo still joins the prompt', () => {
    const sub = [...turns.slice(0, 2), inRepo(turn(2, 'user', 'no, use signals'), '/work/shop/src/app')];
    const events = buildEvents(sub, (a, b) => a?.split('/')[2] === b?.split('/')[2]);
    expect(events).toHaveLength(1);
    expect(events[0]!.followUps).toEqual(['no, use signals']);
  });
});
