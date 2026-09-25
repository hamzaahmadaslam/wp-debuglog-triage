// The two questions asked about every group, the state each group contributes, and how groups are packed into
// requests. Jev reads the state once per request and answers every question against it, so a request carries as
// many groups as fit the token budget, each under its own key ("groups.g07"), with two questions per group.
import { choice, score } from "./jev.mjs";
import { describeSource } from "./source.mjs";

export const KINDS = {
  noise:
    "Expected or harmless output with no effect on visitors, data or security, such as debug or progress lines a plugin writes on purpose.",
  deprecation:
    "Code uses a PHP or WordPress function, argument, hook or behaviour that is marked deprecated. It still works today but will break in a later version.",
  warning:
    "PHP or WordPress hit a problem and carried on: a missing array key, variable or property, a null or wrong-type value, or a failed file, database or remote request.",
  fatal:
    "The request stopped on a code error: an uncaught error or exception, a parse error, or a call to an undefined function, class or method. Running out of memory or time is performance, not fatal.",
  "security-relevant":
    "A sign of an attack, a compromise or an exposure: PHP running from the uploads folder, eval'd or obfuscated code, SQL errors from injected input, failed nonce or login checks, or file access outside the site.",
  performance:
    "The request ran into a resource limit or was slow: memory exhausted, maximum execution time exceeded, slow or repeated database queries, or remote requests that time out.",
};

export const URGENCY = [
  "No action needed: harmless output, or a notice with no visible effect on visitors, data or security.",
  "Routine maintenance: works today but should be fixed before the next PHP, WordPress or plugin update, or in the next cleanup.",
  "Fix this week: a feature fails or is degraded for some requests, or pages are slow.",
  "Fix now: the site or an important page is down, data may be lost or damaged, or the site may be under attack or exposed.",
];
export const URGENCY_LABELS = ["can wait", "routine", "this week", "now"];

const ABOUT =
  "Groups of entries from one WordPress debug.log. Each group is one message that was logged one or more times. Paths are relative to the WordPress folder.";

const MESSAGE_CHARS = 500; // characters of a group's message that are sent
const STACK_FRAMES = 6; // stack frames sent per group
const FRAME_CHARS = 200; // characters sent per frame
const DAY_MS = 24 * 60 * 60 * 1000;

// The model's limits (TypeSafe's models page, 2026-09-26): 32k tokens for the state plus the longest question,
// 64k for the state plus all questions. Token counts here are estimates, so requests are packed to 90% of each.
export const BUDGET = { state: 28_800, request: 57_600 };

/** A rough token count: one token per three characters of JSON, which overestimates English text. */
export function estimateTokens(value) {
  return Math.ceil(JSON.stringify(value).length / 3);
}

export function questionsFor(id) {
  return {
    [`${id}_kind`]: choice(`Which kind best describes the log message in \`groups.${id}\`?`, KINDS),
    [`${id}_urgency`]: score(`How soon should someone act on the log message in \`groups.${id}\`?`, URGENCY),
  };
}

/** How often a group occurred, as words: Jev reads words more reliably than counts. */
export function occurrences(count) {
  if (count <= 1) return "once";
  if (count < 10) return "a few times";
  if (count < 100) return "dozens of times";
  if (count < 1000) return "hundreds of times";
  return "thousands of times or more";
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

/** What is sent about one group. `logEnd` is the time of the log's last entry, when the log has timestamps. */
export function stateFor(group, logEnd) {
  const state = { level: group.label, message: clip(group.message, MESSAGE_CHARS) };
  const frames = group.stack.filter((frame) => frame.text !== "{main}");
  if (frames.length) state.stack_trace = frames.slice(0, STACK_FRAMES).map((frame) => clip(frame.text, FRAME_CHARS));
  state.source = describeSource(group.source);
  state.occurrences = occurrences(group.count);
  if (logEnd != null && group.last != null) state.seen_in_last_24_hours_of_log = group.last >= logEnd - DAY_MS ? "yes" : "no";
  return state;
}

/**
 * Packs groups into requests, in order, so that each stays under the budget: the state plus the longest
 * question under `budget.state`, and the state plus all questions under `budget.request`. `maxGroups` caps the
 * groups per request when a smaller state is wanted.
 */
export function planRequests(groups, logEnd, { budget = BUDGET, maxGroups = Infinity } = {}) {
  const requests = [];
  const empty = () => ({ ids: [], state: { about: ABOUT, groups: {} }, questions: {}, stateTokens: estimateTokens({ about: ABOUT, groups: {} }), questionTokens: 0 });
  let current = null;
  for (const group of groups) {
    const entry = stateFor(group, logEnd);
    const questions = questionsFor(group.id);
    const stateTokens = estimateTokens({ [group.id]: entry });
    const questionTokens = estimateTokens(questions);
    const longest = Math.max(...Object.values(questions).map(estimateTokens));
    if (
      current &&
      (current.ids.length >= maxGroups ||
        current.stateTokens + stateTokens + longest > budget.state ||
        current.stateTokens + stateTokens + current.questionTokens + questionTokens > budget.request)
    ) {
      requests.push(current);
      current = null;
    }
    current ??= empty();
    current.ids.push(group.id);
    current.state.groups[group.id] = entry;
    Object.assign(current.questions, questions);
    current.stateTokens += stateTokens;
    current.questionTokens += questionTokens;
  }
  if (current) requests.push(current);
  return requests.map(({ ids, state, questions }) => ({
    ids,
    state,
    questions,
    estimatedTokens: estimateTokens(state) + estimateTokens(questions),
  }));
}
