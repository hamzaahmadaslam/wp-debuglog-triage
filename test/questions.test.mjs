import "./helpers/no-network.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { groupLog } from "../src/group.mjs";
import { JEV_ENDPOINT, fixtureFetch } from "../src/jev.mjs";
import { BUDGET, KINDS, URGENCY, estimateTokens, planRequests, questionsFor } from "../src/questions.mjs";
import { KEY_ENV, runCli } from "./helpers/run.mjs";

const SMALL = fileURLToPath(new URL("./fixtures/small.log", import.meta.url));
const EXAMPLE = fileURLToPath(new URL("../examples/debug.log", import.meta.url));
const SNAPSHOT = new URL("./fixtures/request-body.json", import.meta.url);

test("sends one request whose body matches the snapshot, with the key only in the Authorization header", async () => {
  const { fetchImpl, calls } = fixtureFetch(() => ({ model: "fixture", answers: {}, usage: { input_tokens: 0 } }));
  const { code } = await runCli([SMALL], { env: KEY_ENV, fetchImpl });
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, JEV_ENDPOINT);
  assert.equal(calls[0].headers.authorization, "Bearer test-secret-value");
  assert.equal(calls[0].headers["content-type"], "application/json");
  assert.deepEqual(calls[0].body, JSON.parse(readFileSync(SNAPSHOT, "utf8")));
  assert.equal(JSON.stringify(calls[0].body).includes("test-secret-value"), false);
});

test("asks a six-way choice for the kind and a four-level score for the urgency of each group", () => {
  const questions = questionsFor("g07");
  assert.deepEqual(Object.keys(questions), ["g07_kind", "g07_urgency"]);
  assert.equal(questions.g07_kind.type, "choice");
  assert.deepEqual(Object.keys(questions.g07_kind.criteria), ["noise", "deprecation", "warning", "fatal", "security-relevant", "performance"]);
  assert.equal(questions.g07_kind.criteria, KINDS);
  assert.equal(questions.g07_urgency.type, "score");
  assert.equal(questions.g07_urgency.criteria.length, 4);
  assert.equal(questions.g07_urgency.criteria, URGENCY);
  for (const question of Object.values(questions)) assert.match(question.instructions, /`groups\.g07`/);
});

test("packs groups into as few requests as the token budget allows", async () => {
  const { groups, stats } = await groupLog(EXAMPLE);
  const ids = groups.map((g) => g.id);

  const one = planRequests(groups, stats.last);
  assert.equal(one.length, 1, "18 groups fit in one request");
  assert.deepEqual(one[0].ids, ids);
  assert.ok(one[0].estimatedTokens < BUDGET.request);

  const budget = { state: 1500, request: 3000 };
  const several = planRequests(groups, stats.last, { budget });
  assert.ok(several.length > 3);
  assert.deepEqual(several.flatMap((r) => r.ids), ids, "every group once, in order");
  for (const request of several) {
    const longest = Math.max(...Object.values(request.questions).map(estimateTokens));
    assert.ok(request.estimatedTokens <= budget.request);
    assert.ok(estimateTokens(request.state) + longest <= budget.state);
    assert.equal(Object.keys(request.questions).length, request.ids.length * 2);
    assert.deepEqual(Object.keys(request.state.groups), request.ids);
  }

  assert.equal(planRequests(groups, stats.last, { maxGroups: 5 }).length, 4, "--batch 5");
  assert.equal(planRequests(groups, stats.last, { budget: { state: 10, request: 10 } }).length, 18, "a group too big for the budget still goes, alone");
  assert.deepEqual(planRequests([], null), []);
});
