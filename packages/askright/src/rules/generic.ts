import type { Rule, TestRunner } from '../core/index.js';
import { patternRule } from './pattern-rule.js';

const VERBS = 'add|create|fix|update|change|refactor|implement|build|make|remove|delete|rename|write|move|replace';
const REQUEST_VERB = new RegExp(`\\b(${VERBS})\\b`, 'i');
/** A request verb opening a clause: at the start, after punctuation (commas too) or a list marker, or after "and"/"then"/"also". */
const TASK_START = new RegExp(`(?:^|[.;!?,\\n]\\s*|^\\s*(?:[-*+]|\\d+[.)])\\s+|\\b(?:and|then|also)\\s+)(${VERBS})\\b`, 'gim');
/** The prompt says something is failing. */
const FAILURE =
  /\b(fix(?:ing)?\s+(?:the|this|that|an?)\s+(?:error|exception)s?|fail(?:s|ed|ing|ure)?|broken|crash(?:es|ed|ing)?|doesn['’]?t work|not working|won['’]?t (?:build|compile|start|run)|(?:get|gets|getting|got|see|seeing|shows?|showing|gives?|giving|throws?|throwing|hit|hitting)\s+(?:an?\s+|this\s+|the\s+|same\s+)?(?:error|exception)s?)\b/i;
/**
 * Detail that shows the failure: a fenced block of pasted output, a quoted message, an `XxxError:` line, a stack frame,
 * a compiler or framework error code (`TS2345`, `NG0100`), or an HTTP status. A backticked file name alone is not detail.
 */
const ERROR_DETAIL = /```|"[^"]{8,}"|\b\w*(?:Error|Exception)\b:?|^\s+at\s|\b(?:TS|NG)\d{3,5}\b|\b[45]\d\d\b/m;
const TARGET = /(`[^`]+`|\b[\w.-]+\/[\w./-]+|\b[\w-]+\.(tsx?|jsx?|mjs|cjs|vue|svelte|astro|html|s?css|json|ya?ml|toml|md|py|rb|go|rs|java|kt|swift|cs|php|sql|sh)\b|\b[A-Z][a-z0-9]+[A-Z]\w*)/;
const ACCEPTANCE = /\b(should|must|so that|expect|tests?|verify|make sure|ensure|done when)\b/i;

/**
 * True when the prompt moves away from the rival runner named by `hit` toward the project's own runner (`own`), so
 * naming the rival is the point, not a mistake. Only these count, with or without backticks around the names:
 * - removing it: "remove jest", "drop the karma setup", "uninstall jest"
 * - replacing it with the project's runner: "replace jest with vitest"
 * - moving it to the project's runner: "switch from jest to vitest", "convert the jest specs in `a.ts` to vitest"
 * - "use vitest instead of jest"
 * Moves toward the rival ("replace vitest with jest", "switch to jest") and mentions such as "jest tests with vitest
 * mocks" or "migrate `cart.ts` to ESM, then add jest tests" still count as asking for the rival.
 */
export function movesAwayFrom(text: string, hit: string, own: RegExp): boolean {
  const rival = `\`?\\b${hit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b\`?`;
  const target = `\`?(?:${own.source})\`?`;
  const words = '(?:[\\w`./-]+\\s+){0,3}?';
  // Within one clause: a dot only ends it at a sentence break, so `cart.test.ts` stays inside.
  const clause = '(?:[^.;\\n]|\\.(?=\\S)){0,60}?';
  const patterns = [
    `\\b(?:remov|drop|uninstall|delet)\\w*\\s+${words}${rival}`,
    `\\breplac\\w*\\s+${words}${rival}${clause}\\bwith\\s+${words}${target}`,
    `\\b(?:migrat|convert|switch|mov|port|rewrit)\\w*\\b${clause}${rival}${clause}\\b(?:to|into)\\s+${words}${target}`,
    `${target}${clause}\\binstead of\\s+${rival}`,
  ];
  return patterns.some((p) => new RegExp(p, 'i').test(text));
}

/** Words that name each runner. Jasmine also covers Karma, which runs Jasmine specs. */
const RUNNER_WORDS: Record<Exclude<TestRunner, 'none'>, RegExp> = {
  vitest: /\bvitest\b/i,
  jest: /\bjest\b/i,
  mocha: /\bmocha\b/i,
  jasmine: /\b(karma|jasmine)\b/i,
  rspec: /\brspec\b/i,
  minitest: /\bminitest\b/i,
};

/** Runners that compete for the same job; naming a runner from another ecosystem is not a mix-up. */
const RUNNER_ECOSYSTEM: Record<Exclude<TestRunner, 'none'>, string> = {
  vitest: 'js',
  jest: 'js',
  mocha: 'js',
  jasmine: 'js',
  rspec: 'ruby',
  minitest: 'ruby',
};

const AFFIRMATION =
  /^(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?|k|please|sounds good|looks good|lgtm|thanks?|thank you|ty|go ahead|go for it|continue|proceed|do it|perfect|great|nice|cool|correct|right|exactly|agreed|approved?)[\s,.!?]*)+$/i;
const CHECK_IN = /^(?:(?:are )?you (?:still )?there|still there|hello|hi|any updates?|status)[\s?.!]*$/i;
const OPTION_CHOICE = /^(?:option\s+)?(?:[a-z]|\d{1,2})[).:]?$/i;
/**
 * A reply that picks from choices the agent just offered, with up to two words of its own ("write both",
 * "go with the second one", "option a and b"). The choices live in the conversation, not in the prompt.
 */
const CHOICE_PICK =
  /^(?:[a-z]+\s+){0,2}(?:both|all|either(?:\s+one)?|neither|the\s+(?:first|second|third|fourth|fifth|last|latter|former)(?:\s+(?:one|options?|approach(?:es)?|versions?))?|options?\s+(?:[a-z]\b|\d{1,2})(?:\s+(?:and|&|\+)\s+(?:[a-z]\b|\d{1,2}))?)[\s.!]*$/i;
/**
 * A reply that starts a step of a plan the agent already knows: a short lead-in ending in a numbered step
 * ("Start Step 2", "continue with phase 1") or in "next step".
 */
const PLAN_STEP = /^[\w'’,\s]{0,30}?\b(?:next\s+(?:step|phase|part|task|item|one)|(?:step|phase|part|stage|task|item|milestone)\s*#?\d+[a-z]?)[\s.!?]*$/i;

/**
 * In-conversation replies, recognised by shape: affirmations, check-ins, option picks, choice picks,
 * plan-step starts and two-word replies without a request verb. What they refer to (the agent's question,
 * an agreed plan) lives in the conversation, so their brevity is not vagueness.
 */
export function isConversationalReply(text: string): boolean {
  const t = text.trim();
  if (AFFIRMATION.test(t) || CHECK_IN.test(t) || OPTION_CHOICE.test(t) || CHOICE_PICK.test(t) || PLAN_STEP.test(t)) return true;
  return t.split(/\s+/).length <= 2 && !REQUEST_VERB.test(t);
}

export const GENERIC_RULES: Rule[] = [
  patternRule({
    id: 'gen/vague-request',
    severity: 'warn',
    outcomeGated: true,
    guidance: 'Say what to change, where, and how you will know it worked. Short prompts force the agent to guess.',
    match: (text, event) => {
      // Mid-session, a short prompt rides on the conversation (a plan, a question the agent asked); only a
      // session-opening prompt leaves the agent with nothing but these words.
      if (event.openedSession !== true) return null;
      const words = text.trim().split(/\s+/).filter(Boolean);
      return words.length < 5 && !isConversationalReply(text) ? text.trim() : null;
    },
    message: 'Prompt is very short; the agent has to guess the intent.',
  }),
  patternRule({
    id: 'gen/no-target',
    severity: 'info',
    outcomeGated: true,
    guidance: 'Name the file, function or symbol to change (e.g. `src/cart/cart.ts` or `CartService`).',
    match: (text) => {
      if (text.trim().split(/\s+/).length < 5) return null;
      const verb = text.match(REQUEST_VERB)?.[0];
      return verb && !TARGET.test(text) ? verb : null;
    },
    message: (verb) => `"${verb}" request without a file or symbol to target.`,
  }),
  patternRule({
    id: 'gen/no-acceptance',
    severity: 'info',
    outcomeGated: true,
    guidance: 'Add a success criterion: "should …", "tests must pass", "done when …".',
    match: (text) => {
      if (text.trim().split(/\s+/).length < 5) return null;
      const verb = text.match(REQUEST_VERB)?.[0];
      return verb && !ACCEPTANCE.test(text) ? verb : null;
    },
    message: 'No acceptance criteria; the agent cannot tell when it is done.',
  }),
  patternRule({
    id: 'gen/fix-without-error',
    severity: 'warn',
    outcomeGated: true,
    guidance: 'Paste the exact error, failing test output or stack trace. The agent cannot see your terminal or browser.',
    match: (text) => {
      if (text.trim().split(/\s+/).length < 5) return null;
      const failure = text.match(FAILURE)?.[0];
      return failure && !ERROR_DETAIL.test(text) ? failure : null;
    },
    message: (word) => `Says it "${word}" but includes no error message or output.`,
  }),
  patternRule({
    id: 'gen/multiple-tasks',
    severity: 'info',
    outcomeGated: true,
    guidance: 'Give one task per prompt, or number the tasks and say which to do first, so each one can be checked.',
    match: (text) => {
      const verbs = [...text.matchAll(TASK_START)].map((m) => m[1]!.toLowerCase());
      return verbs.length >= 3 ? verbs.join(', ') : null;
    },
    message: (verbs) => `Asks for several separate changes (${verbs}) in one prompt.`,
  }),
  patternRule({
    id: 'gen/repeated-correction',
    severity: 'warn',
    guidance: 'When you correct the agent twice, the first prompt was missing context. Put that context up front next time.',
    match: (_text, event) => (event.followUps.length >= 2 ? event.followUps.join(' | ') : null),
    message: 'You corrected the agent several times after this prompt.',
  }),
  patternRule({
    id: 'gen/test-runner',
    severity: 'warn',
    guidance: 'Ask for tests in the runner this project uses, so the agent does not install a second one.',
    when: (p) => p.testRunner !== 'none',
    match: (text, _event, profile) => {
      if (profile.testRunner === 'none') return null;
      const ecosystem = RUNNER_ECOSYSTEM[profile.testRunner];
      const own = RUNNER_WORDS[profile.testRunner];
      for (const [runner, re] of Object.entries(RUNNER_WORDS) as Array<[Exclude<TestRunner, 'none'>, RegExp]>) {
        if (runner === profile.testRunner || RUNNER_ECOSYSTEM[runner] !== ecosystem) continue;
        const hit = text.match(re)?.[0];
        if (hit && !movesAwayFrom(text, hit, own)) return hit;
      }
      return null;
    },
    message: (hit, p) => `Mentioned ${hit}, but this project tests with ${p.testRunner}.`,
  }),
];
