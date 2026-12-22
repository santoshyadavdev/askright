import { ruleById } from '../rules/index.js';
import type { StoredEvent } from '../store/index.js';

export interface Ranked {
  event: StoredEvent;
  score: number;
}

export function weaknessScore(e: StoredEvent): number {
  const corrections = e.followUps.length + (e.interruptions ?? 0);
  // Accepted without a correction: the prompt worked. Findings that only predicted trouble from the
  // prompt's shape are refuted by that outcome, so they do not make it worth improving.
  const clean = e.outcome === 'accepted' && corrections === 0;
  // Abandoned after the agent itself failed, with no correction typed: the agent's fault, not the
  // prompt's, so shape-only findings don't count either and the whole prompt scores 0 unless a
  // content mismatch (such as the wrong test runner) is on it.
  const excused = e.outcome === 'abandoned' && (e.agentErrors ?? 0) > 0 && corrections === 0;
  const warns = e.findings.filter((f) => f.severity === 'warn' && !((clean || excused) && ruleById(f.ruleId)?.outcomeGated)).length;
  return corrections * 2 + warns + ((e.outcome === 'retried' || e.outcome === 'abandoned') && !excused ? 2 : 0);
}

export function rankEvents(events: StoredEvent[], limit = 10): Ranked[] {
  return events
    .map((event) => ({ event, score: weaknessScore(event) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || b.event.timestamp.localeCompare(a.event.timestamp))
    .slice(0, limit);
}
