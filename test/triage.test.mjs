import "./helpers/no-network.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyAnswers, rank } from "../src/triage.mjs";

const group = (id, count = 1, firstLogLine = 1) => ({ id, count, firstLogLine });
const answers = (id, kindConfidence, urgencyConfidence, score = 2.9) => ({
  [`${id}_kind`]: { type: "choice", choice: "fatal", probabilities: { fatal: 0.9, warning: 0.1 }, confidence: kindConfidence },
  [`${id}_urgency`]: { type: "score", score, probabilities: { 2: 0.1, 3: 0.9 }, confidence: urgencyConfidence },
});

test("decides triaged or review from the confidence at, above and below the threshold", () => {
  assert.equal(applyAnswers(group("g01"), answers("g01", 0.81, 0.95), 0.8).decision, "triaged");
  assert.equal(applyAnswers(group("g01"), answers("g01", 0.8, 0.8), 0.8).decision, "triaged", "at the threshold");

  const below = applyAnswers(group("g01"), answers("g01", 0.79, 0.95), 0.8);
  assert.equal(below.decision, "review");
  assert.deepEqual(below.reviewReasons, ["kind confidence 0.79"]);

  const both = applyAnswers(group("g01"), answers("g01", 0.5, 0.3), 0.8);
  assert.deepEqual(both.reviewReasons, ["kind confidence 0.50", "urgency confidence 0.30"]);
  assert.equal(applyAnswers(group("g01"), answers("g01", 0.5, 0.3), 0.3).decision, "triaged", "a lower threshold");

  const decided = applyAnswers(group("g01"), answers("g01", 0.9, 0.9, 2.4), 0.8);
  assert.deepEqual([decided.kind.choice, decided.urgency.level, decided.urgency.label], ["fatal", 2, "this week"]);
  assert.equal(decided.kind.probabilities.fatal, 0.9, "probabilities are kept for the report");
});

test("sends a group with a missing, malformed or unknown answer to review", () => {
  assert.deepEqual(applyAnswers(group("g02"), {}, 0.8).reviewReasons, ["no kind answer from Jev", "no urgency answer from Jev"]);
  assert.equal(applyAnswers(group("g02"), undefined, 0.8).decision, "review");
  const odd = {
    g02_kind: { type: "choice", choice: "not-an-option", probabilities: {}, confidence: 1 },
    g02_urgency: { type: "score", score: "high", confidence: 1 },
  };
  const result = applyAnswers(group("g02"), odd, 0.8);
  assert.equal(result.decision, "review");
  assert.equal(result.kind, null);
  assert.equal(result.urgency, null);
});

test("ranks by urgency score, then by count, then by first appearance, with unanswered groups last", () => {
  const scored = (id, score, count, line) => ({ ...group(id, count, line), urgency: { score } });
  const ranked = rank([scored("a", 1.2, 5, 1), scored("b", 2.9, 1, 2), scored("c", 1.2, 9, 3), group("d", 50, 4), scored("e", 1.2, 9, 0)]);
  assert.deepEqual(
    ranked.map((g) => g.id),
    ["b", "e", "c", "a", "d"],
  );
});
