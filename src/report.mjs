// Turns grouped and triaged results into the text report, the JSON report, and the dry-run output. Every word in
// the output comes from the log itself or from the fixed templates here; Jev only returns probabilities.
import { readFileSync } from "node:fs";
import { JEV_ENDPOINT } from "./jev.mjs";
import { KINDS, URGENCY, URGENCY_LABELS, questionsFor, stateFor } from "./questions.mjs";
import { describeSource } from "./source.mjs";

export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
// USD per million input tokens for jev-1.13 (TypeSafe's models page, 2026-09-26). Output tokens are free.
export const PRICE_PER_MILLION = 0.042;

const int = (n) => Math.round(n).toLocaleString("en-US");
const plural = (n, one, many = `${one}s`) => `${int(n)} ${n === 1 ? one : many}`;
const times = (n) => (n === 1 ? "once" : `${int(n)} times`);
const clock = (ms) => new Date(ms).toISOString().replace("T", " ").slice(0, 19);
const iso = (ms) => (ms == null ? null : new Date(ms).toISOString().replace(".000Z", "Z"));

export function costOf(tokens) {
  return (tokens * PRICE_PER_MILLION) / 1e6;
}

export function formatCost(usd) {
  if (usd <= 0) return "$0";
  if (usd >= 0.01) return `$${usd.toFixed(2)}`;
  return `$${usd.toFixed(1 - Math.floor(Math.log10(usd)))}`;
}

function topProbabilities(probabilities, name = (key) => key) {
  return Object.entries(probabilities ?? {})
    .filter(([, p]) => Number.isFinite(p) && p >= 0.005)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([key, p]) => `${name(key)} ${p.toFixed(2)}`)
    .join(", ");
}

function headerLines(log, file) {
  const { stats, groups } = log;
  const lines = [`File: ${file}`];
  const outside = stats.skipped ? `, ${int(stats.skipped)} outside any entry` : "";
  lines.push(`Entries: ${int(stats.entries)} in ${plural(groups.length, "group")} (${plural(stats.lines, "line")}${outside})`);
  if (stats.first !== null) lines.push(`Time span: ${clock(stats.first)} to ${clock(stats.last)} UTC`);
  if (stats.zoneAssumed) lines.push(`Note: ${plural(stats.zoneAssumed, "entry", "entries")} named an unknown time zone and were read as UTC.`);
  if (stats.overflow) {
    lines.push(`Note: the log has more than ${int(groups.length)} distinct messages; ${plural(stats.overflow, "later entry", "later entries")} with new messages were counted but not grouped.`);
  }
  return lines;
}

function seenLine(group) {
  const where = group.sourceLines.length ? `; source ${group.sourceLines.length === 1 ? "line" : "lines"} ${group.sourceLines.join(", ")}` : "";
  if (group.first === null) return `No timestamps${where}`;
  if (group.count === 1 || group.first === group.last) return `Seen ${clock(group.first)} UTC${where}`;
  return `Seen ${clock(group.first)} to ${clock(group.last)} UTC${where}`;
}

function groupBlock(group, threshold) {
  const pad = " ".repeat(group.id.length + 2);
  const urgency = group.urgency ? group.urgency.label : "no answer";
  const kind = group.kind ? group.kind.choice : "no answer";
  const lines = [`${group.id}  ${urgency}  ${kind}  ${describeSource(group.source)}  ${times(group.count)}`];
  lines.push(`${pad}${group.label}: ${group.message}`);
  lines.push(`${pad}${seenLine(group)}`);
  const parts = [];
  if (group.urgency) {
    const levels = topProbabilities(group.urgency.probabilities, (level) => URGENCY_LABELS[Number(level)] ?? level);
    parts.push(`Urgency ${group.urgency.score.toFixed(2)} of 3: ${levels}.`);
  }
  if (group.kind) parts.push(`Kind: ${topProbabilities(group.kind.probabilities)}.`);
  if (parts.length) lines.push(`${pad}${parts.join(" ")}`);
  if (group.decision === "review") lines.push(`${pad}Review: ${group.reviewReasons.join(", ")} (threshold ${threshold.toFixed(2)}).`);
  return lines.join("\n");
}

/** The human-readable report: triaged groups most urgent first, then the groups for review. */
export function reportText(log, outcome, ranked, meta) {
  const shown = meta.top ? ranked.slice(0, meta.top) : ranked;
  const triaged = ranked.filter((g) => g.decision === "triaged").length;
  const lines = [`wp-debuglog-triage ${VERSION}`, ...headerLines(log, meta.file)];
  if (!ranked.length) {
    lines.push("", "No log entries found.");
    return `${lines.join("\n")}\n`;
  }
  const tokens = outcome.usage.input_tokens;
  lines.push(`Jev: model ${outcome.model ?? meta.model}, ${plural(outcome.requests, "request")}, ${int(tokens)} input tokens (about ${formatCost(costOf(tokens))})`);
  lines.push(`Threshold ${meta.threshold.toFixed(2)}: ${int(triaged)} triaged, ${int(ranked.length - triaged)} for review`);
  if (shown.length < ranked.length) lines.push(`Showing the ${int(shown.length)} most urgent of ${plural(ranked.length, "group")}.`);
  const sections = [
    ["Triaged, most urgent first", shown.filter((g) => g.decision === "triaged")],
    [`For review, most urgent first (confidence below ${meta.threshold.toFixed(2)} or no answer)`, shown.filter((g) => g.decision !== "triaged")],
  ];
  for (const [title, groups] of sections) {
    if (!groups.length) continue;
    lines.push("", title);
    for (const group of groups) lines.push("", groupBlock(group, meta.threshold));
  }
  return `${lines.join("\n")}\n`;
}

function groupJson(group) {
  return {
    id: group.id,
    decision: group.decision ?? null,
    review_reasons: group.reviewReasons ?? [],
    urgency: group.urgency ?? null,
    kind: group.kind ?? null,
    label: group.label,
    log_level: group.level,
    count: group.count,
    first_seen: iso(group.first),
    last_seen: iso(group.last),
    source: {
      type: group.source.type,
      slug: group.source.slug ?? null,
      file: group.source.file ?? null,
      via: group.source.via ?? null,
      text_domain: group.source.textDomain ?? null,
      description: describeSource(group.source),
    },
    source_lines: group.sourceLines,
    message: group.message,
    stack_trace: group.stack.map((frame) => frame.text),
    stack_depth: group.stackDepth,
    first_log_line: group.firstLogLine,
    template: group.template,
  };
}

function summaryJson(log, meta) {
  return {
    tool: "wp-debuglog-triage",
    version: VERSION,
    file: meta.file,
    entries: log.stats.entries,
    lines: log.stats.lines,
    skipped_lines: log.stats.skipped,
    ungrouped_entries: log.stats.overflow,
    first_seen: iso(log.stats.first),
    last_seen: iso(log.stats.last),
  };
}

/** The JSON report: the same groups and order as the text report, with every probability. */
export function reportJson(log, outcome, ranked, meta) {
  const shown = meta.top ? ranked.slice(0, meta.top) : ranked;
  const triaged = ranked.filter((g) => g.decision === "triaged").length;
  const report = {
    ...summaryJson(log, meta),
    model: outcome.model ?? meta.model,
    requests: outcome.requests,
    usage: outcome.usage,
    threshold: meta.threshold,
    groups_total: ranked.length,
    triaged,
    review: ranked.length - triaged,
    groups: shown.map(groupJson),
  };
  return `${JSON.stringify(report, null, 2)}\n`;
}

const byCount = (groups) => [...groups].sort((a, b) => b.count - a.count || a.firstLogLine - b.firstLogLine);

/** What a run would send, without sending it: the requests, the two questions, and each group's state. */
export function dryRunText(log, requests, meta) {
  const lines = [`wp-debuglog-triage ${VERSION} (dry run: nothing was sent)`, ...headerLines(log, meta.file)];
  if (!requests.length) {
    lines.push("", "Nothing to send.");
    return `${lines.join("\n")}\n`;
  }
  const total = requests.reduce((sum, r) => sum + r.estimatedTokens, 0);
  lines.push("", `Would send ${plural(requests.length, "request")} to ${JEV_ENDPOINT} with model ${meta.model}:`);
  requests.forEach((request, i) => {
    lines.push(`  request ${i + 1}: ${plural(request.ids.length, "group")}, about ${int(request.estimatedTokens)} input tokens`);
  });
  lines.push(`Estimated total: about ${int(total)} input tokens, about ${formatCost(costOf(total))} at $${PRICE_PER_MILLION} per million input tokens`);

  const example = log.groups[0].id;
  lines.push("", `Questions for each group (shown for ${example}; every group gets the same two under its own key):`);
  for (const [key, question] of Object.entries(questionsFor(example))) {
    lines.push("", `${key} (${question.type}): ${question.instructions}`);
    if (question.type === "choice") for (const option of Object.keys(KINDS)) lines.push(`  ${option}: ${KINDS[option]}`);
    else URGENCY.forEach((level, i) => lines.push(`  ${i} ${URGENCY_LABELS[i]}: ${level}`));
  }

  const listed = byCount(log.groups);
  const shown = meta.top ? listed.slice(0, meta.top) : listed;
  lines.push("", "Groups, most frequent first, with the state sent for each (--dry-run --json prints the exact request bodies):");
  for (const group of shown) {
    const state = stateFor(group, log.stats.last);
    const pad = " ".repeat(group.id.length + 2);
    lines.push("", `${group.id}  ${state.level}  ${state.occurrences}  ${state.source}`);
    lines.push(`${pad}${state.message}`);
    for (const frame of state.stack_trace ?? []) lines.push(`${pad}  ${frame}`);
    if (state.seen_in_last_24_hours_of_log) lines.push(`${pad}seen in the last 24 hours of the log: ${state.seen_in_last_24_hours_of_log}`);
  }
  if (shown.length < listed.length) lines.push("", `${int(listed.length - shown.length)} more groups not shown.`);
  return `${lines.join("\n")}\n`;
}

/** The dry run as JSON, including the exact body of every request that would be sent. */
export function dryRunJson(log, requests, meta) {
  const total = requests.reduce((sum, r) => sum + r.estimatedTokens, 0);
  const listed = byCount(log.groups);
  const report = {
    ...summaryJson(log, meta),
    dry_run: true,
    endpoint: JEV_ENDPOINT,
    model: meta.model,
    groups_total: log.groups.length,
    estimated_input_tokens: total,
    estimated_cost_usd: Number(costOf(total).toPrecision(3)),
    requests: requests.map((request) => ({
      groups: request.ids,
      estimated_input_tokens: request.estimatedTokens,
      body: { model: meta.model, state: request.state, questions: request.questions },
    })),
    groups: (meta.top ? listed.slice(0, meta.top) : listed).map(groupJson),
  };
  return `${JSON.stringify(report, null, 2)}\n`;
}
