// Sends the planned requests to Jev one after another, reads each answer back onto its group, and decides which
// groups are clear enough to report as triaged. A group goes to review when either answer's confidence is below
// the threshold or an answer is missing; nothing is dropped.
import { askJev } from "./jev.mjs";
import { KINDS, URGENCY_LABELS } from "./questions.mjs";

function readKind(answer) {
  if (!answer || answer.type !== "choice" || !Object.hasOwn(KINDS, answer.choice)) return null;
  if (!Number.isFinite(answer.confidence) || typeof answer.probabilities !== "object") return null;
  return { choice: answer.choice, confidence: answer.confidence, probabilities: answer.probabilities };
}

function readUrgency(answer) {
  if (!answer || answer.type !== "score" || !Number.isFinite(answer.score) || !Number.isFinite(answer.confidence)) return null;
  // The score is a probability-weighted position from 0 to 3; rounding it gives the level it is closest to.
  const level = Math.min(URGENCY_LABELS.length - 1, Math.max(0, Math.round(answer.score)));
  return {
    label: URGENCY_LABELS[level],
    level,
    score: answer.score,
    confidence: answer.confidence,
    probabilities: typeof answer.probabilities === "object" && answer.probabilities ? answer.probabilities : {},
  };
}

/** Marks a group "triaged" when both answers exist and reach the threshold, otherwise "review" with reasons. */
export function decide(group, threshold) {
  const reasons = [];
  if (!group.kind) reasons.push("no kind answer from Jev");
  else if (group.kind.confidence < threshold) reasons.push(`kind confidence ${group.kind.confidence.toFixed(2)}`);
  if (!group.urgency) reasons.push("no urgency answer from Jev");
  else if (group.urgency.confidence < threshold) reasons.push(`urgency confidence ${group.urgency.confidence.toFixed(2)}`);
  group.decision = reasons.length ? "review" : "triaged";
  group.reviewReasons = reasons;
  return group;
}

/** Copies the answers for one group out of a response's `answers` map. */
export function applyAnswers(group, answers, threshold) {
  group.kind = readKind(answers?.[`${group.id}_kind`]);
  group.urgency = readUrgency(answers?.[`${group.id}_urgency`]);
  return decide(group, threshold);
}

/** Asks Jev every planned request. Options other than `threshold` go to askJev (key, model, fetch, retries). */
export async function triage(groups, requests, { threshold, ...jevOptions }) {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const usage = { input_tokens: 0, output_tokens: 0 };
  let model = null;
  for (const request of requests) {
    const response = await askJev(request.state, request.questions, jevOptions);
    model = typeof response.model === "string" ? response.model : model;
    usage.input_tokens += Number(response.usage?.input_tokens) || 0;
    usage.output_tokens += Number(response.usage?.output_tokens) || 0;
    for (const id of request.ids) applyAnswers(byId.get(id), response.answers, threshold);
  }
  return { model, usage, requests: requests.length };
}

/** Most urgent first; ties go to the group seen more often, then to the one that appeared first in the log. */
export function rank(groups) {
  return [...groups].sort(
    (a, b) =>
      (b.urgency?.score ?? -1) - (a.urgency?.score ?? -1) || b.count - a.count || a.firstLogLine - b.firstLogLine,
  );
}
