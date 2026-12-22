import { addUsage, emptyUsage, stableId, type Outcome, type PromptEvent, type PromptUsage, type RawTurn } from '../core/index.js';

const CORRECTION =
  /^\s*(no\b|nope\b|don['’]?t\b|do not\b|instead\b|actually\b|wrong\b|still\b|stop\b|that['’]?s (not|wrong)|it (didn['’]?t|doesn['’]?t|still)|not (what|like)|why did you)|\buse .+ instead\b|\bthat (broke|failed)\b/i;

/** Openings that look like a correction but aren't: politeness ("no worries") or adding to the request ("actually, also"). */
const NOT_CORRECTION =
  /^\s*(no (worries|problem|prob|rush|thanks)\b|actually,?\s+(also|and|one more|(can|could) you also|let['’]?s also|please also)\b)/i;
/** Corrections that can appear anywhere in the message. */
const CORRECTION_ANYWHERE = /\buse .+ instead\b|\bthat (broke|failed)\b/i;

export function isCorrection(text: string): boolean {
  return NOT_CORRECTION.test(text) ? CORRECTION_ANYWHERE.test(text) : CORRECTION.test(text);
}

/** The same text sent again: the developer retrying after something failed, not new information. */
export function isResubmission(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  return norm(a) !== '' && norm(a) === norm(b);
}

/**
 * A whole message that only complains that the agent failed, adding nothing to the task. Typed after an agent
 * error it retries the agent, unlike a message that revises the task ("no, use signals"), which is a real
 * correction even right after an error.
 */
const FAILURE_COMPLAINT =
  /^(?:(?:ugh|hmm|ok(?:ay)?|no)[,.!\s]+)*(?:still (?:failing|failed|broken|erroring|stuck|not working|the same|nothing)|(?:it|that) (?:still )?(?:didn['’]?t work|doesn['’]?t work|failed|broke|errored|crashed)|same (?:error|thing|issue|problem)|(?:try|do it|run it) again|try that again|retry|again|you (?:errored|crashed|failed)|(?:api )?error(?:ed)?|didn['’]?t work|not working)(?:,? again)?[\s.!?]*$/i;

export function isFailureComplaint(text: string): boolean {
  return FAILURE_COMPLAINT.test(text.trim());
}

interface Draft {
  first: RawTurn;
  followUps: string[];
  replied: boolean;
  interruptions: number;
  agentErrors: number;
  opened: boolean;
  usage: PromptUsage | null;
}

/** Whether two working directories belong to the same repo. Default: the same directory. */
export type SameRepo = (a: string | null, b: string | null) => boolean;

/**
 * Group a session's turns into prompts. A correction only joins the earlier prompt when both were made in the same
 * repo: a follow-up from another repo would otherwise be stored, redacted and shared under the first repo.
 */
export function buildEvents(turns: RawTurn[], sameRepo: SameRepo = (a, b) => a === b): PromptEvent[] {
  const sessions = new Map<string, RawTurn[]>();
  for (const t of turns) {
    const key = `${t.agent}\u0000${t.sessionId}`;
    const list = sessions.get(key) ?? [];
    list.push(t);
    sessions.set(key, list);
  }

  const events: PromptEvent[] = [];
  for (const list of sessions.values()) {
    list.sort((a, b) => a.index - b.index);
    let current: Draft | null = null;
    let repliedSinceUser = false;
    // The agent failed on its own since the developer last typed, so their next message reacts to that failure.
    let errorSinceUser = false;
    // Any turn at all before this one: the agent already has context, so the next prompt does not open the session.
    let seenAny = false;
    const drafts: Draft[] = [];

    for (const t of list) {
      if (t.signal === 'usage') {
        // Tokens count on the prompt being answered: its first answer until a correction or interruption, then
        // corrections. Usage before any prompt (a resumed session) belongs to no prompt.
        if (current && t.usage) {
          const u = (current.usage ??= { first: emptyUsage(), corrections: emptyUsage() });
          if (current.followUps.length || current.interruptions) u.corrections = addUsage(u.corrections, t.usage);
          else u.first = addUsage(u.first, t.usage);
        }
        seenAny = true;
        continue;
      }
      if (t.signal === 'interrupt') {
        if (current) current.interruptions++;
        // The agent was working on it, so a correction typed right after counts as a follow-up.
        repliedSinceUser = true;
        seenAny = true;
        continue;
      }
      if (t.signal === 'error') {
        if (current) current.agentErrors++;
        repliedSinceUser = true;
        errorSinceUser = true;
        seenAny = true;
        continue;
      }
      if (t.role === 'assistant') {
        if (current) current.replied = true;
        repliedSinceUser = true;
        errorSinceUser = false;
        seenAny = true;
        continue;
      }
      // After the agent itself failed, a resend of the prompt or of the latest correction, or a bare failure
      // complaint, retries the agent: it is not a correction of the prompt and starts no prompt of its own.
      // A message that revises the task is still a correction, and outside the error path nothing is merged,
      // so a deleted prompt's id keeps matching what a rescan emits and its text never reattaches to a
      // surviving prompt.
      const retriesAgent =
        current !== null &&
        errorSinceUser &&
        sameRepo(current.first.cwd, t.cwd) &&
        ([current.first.text, ...current.followUps.slice(-1)].some((prior) => isResubmission(prior, t.text)) ||
          isFailureComplaint(t.text));
      if (!retriesAgent) {
        if (current && repliedSinceUser && isCorrection(t.text) && sameRepo(current.first.cwd, t.cwd)) {
          current.followUps.push(t.text);
        } else {
          current = { first: t, followUps: [], replied: false, interruptions: 0, agentErrors: 0, opened: !seenAny, usage: null };
          drafts.push(current);
        }
      }
      repliedSinceUser = false;
      errorSinceUser = false;
      seenAny = true;
    }

    for (const d of drafts) {
      const outcome: Outcome = d.followUps.length > 0 || d.interruptions > 0 ? 'retried' : d.replied ? 'accepted' : 'abandoned';
      events.push({
        id: stableId(d.first.agent, d.first.sessionId, d.first.key ?? d.first.index),
        agent: d.first.agent,
        sessionId: d.first.sessionId,
        timestamp: d.first.timestamp,
        repo: d.first.cwd,
        text: d.first.text,
        followUps: d.followUps,
        outcome,
        ...(d.interruptions > 0 ? { interruptions: d.interruptions } : {}),
        ...(d.opened ? { openedSession: true } : {}),
        ...(d.agentErrors > 0 ? { agentErrors: d.agentErrors } : {}),
        ...(d.usage ? { usage: d.usage } : {}),
      });
    }
  }
  return events;
}
