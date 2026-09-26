import { blocked } from "./helpers/no-network.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { OUTPUTS, exampleFetch, exampleOutput } from "../examples/fixture.mjs";
import * as reportExports from "../src/report.mjs";
import { KEY_ENV, runCli } from "./helpers/run.mjs";

// The example is run by its relative path so the output matches the files in examples/.
process.chdir(fileURLToPath(new URL("..", import.meta.url)));

test("--dry-run prints the questions and a token estimate and sends nothing, even with a key", async () => {
  const { fetchImpl, calls } = exampleFetch();
  const text = await runCli(["examples/debug.log", "--dry-run"], { env: KEY_ENV, fetchImpl });
  assert.equal(text.code, 0);
  assert.match(text.out, /\(dry run: nothing was sent\)/);
  assert.match(text.out, /Would send 1 request to https:\/\/api\.typesafe\.ai\/v1\/systemone with model jev-latest/);
  assert.match(text.out, /^Estimated total: about [\d,]+ input tokens$/m);
  assert.match(text.out, /g01_kind \(choice\): Which kind best describes the log message in `groups\.g01`\?/);
  assert.match(text.out, /g01_urgency \(score\): How soon should someone act on the log message in `groups\.g01`\?/);

  const json = await runCli(["examples/debug.log", "--dry-run", "--json"], { env: {}, fetchImpl });
  const report = JSON.parse(json.out);
  assert.equal(report.dry_run, true);
  assert.equal(report.requests.length, 1);
  assert.deepEqual(Object.keys(report.requests[0].body), ["model", "state", "questions"]);
  assert.equal(Object.keys(report.requests[0].body.questions).length, 36);
  assert.ok(report.estimated_input_tokens > 0);
  assert.equal(calls.length, 0);
});

test("the JSON report lists every group most urgent first, with its decision, probabilities and source", async () => {
  const { fetchImpl, calls } = exampleFetch();
  const { code, out } = await runCli(["examples/debug.log", "--json"], { env: KEY_ENV, fetchImpl });
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
  const report = JSON.parse(out);
  assert.deepEqual([report.groups_total, report.triaged, report.review, report.threshold], [18, 13, 5, 0.8]);
  const scores = report.groups.map((g) => g.urgency.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));

  const [top] = report.groups;
  assert.deepEqual([top.urgency.label, top.kind.choice, top.decision, top.count], ["now", "fatal", "triaged", 3]);
  assert.deepEqual([top.source.type, top.source.slug], ["plugin", "example-gallery"]);
  assert.equal(top.kind.probabilities.fatal, 0.99);
  assert.equal(top.urgency.probabilities["3"], 0.97);
  assert.equal(top.first_seen, "2026-09-24T10:02:11Z");

  const review = report.groups.filter((g) => g.decision === "review");
  assert.deepEqual(review.map((g) => g.review_reasons.length > 0), [true, true, true, true, true]);

  const topThree = JSON.parse((await runCli(["examples/debug.log", "--json", "--top", "3"], { env: KEY_ENV, fetchImpl })).out);
  assert.deepEqual(topThree.groups.map((g) => g.id), report.groups.slice(0, 3).map((g) => g.id));
  const lenient = JSON.parse((await runCli(["examples/debug.log", "--json", "--threshold", "0.45"], { env: KEY_ENV, fetchImpl })).out);
  assert.deepEqual([lenient.triaged, lenient.review], [16, 2]);
});

test("the text report prints probabilities with every label and the groups for review in their own section", async () => {
  const { fetchImpl } = exampleFetch();
  const { out } = await runCli(["examples/debug.log", "--top", "4"], { env: KEY_ENV, fetchImpl });
  assert.match(out, /^Threshold 0\.80: 13 triaged, 5 for review$/m);
  assert.match(out, /^Showing the 4 most urgent of 18 groups\.$/m);
  assert.match(out, /^g18 {2}now {2}fatal {2}plugin example-gallery {2}3 times$/m);
  assert.match(out, /Urgency 2\.97 of 3: now 0\.97, this week 0\.03\. Kind: fatal 0\.99, warning 0\.01\./);
  assert.match(out, /^For review, most urgent first/m);
  assert.match(out, /Review: urgency confidence 0\.49 \(threshold 0\.80\)\./);
});

test("every output gives token counts only, with no dollar cost, rate or price constant", async () => {
  const { fetchImpl } = exampleFetch();
  const outputs = {};
  for (const args of [[], ["--json"], ["--dry-run"], ["--dry-run", "--json"]]) {
    const { code, out } = await runCli(["examples/debug.log", ...args], { env: KEY_ENV, fetchImpl });
    assert.equal(code, 0);
    assert.doesNotMatch(out, /\$\s?\d|per million|cost/i, `output with options [${args.join(" ")}]`);
    outputs[args.join(" ")] = out;
  }
  assert.match(outputs[""], /^Jev: model fixture, 1 request, [\d,]+ input tokens$/m);
  assert.match(outputs["--dry-run"], /^Estimated total: about [\d,]+ input tokens$/m);
  assert.ok(JSON.parse(outputs["--json"]).usage.input_tokens > 0);
  assert.ok(JSON.parse(outputs["--dry-run --json"]).estimated_input_tokens > 0);
  assert.deepEqual(Object.keys(reportExports).filter((name) => /price|cost/i.test(name)), [], "src/report.mjs exports no price or cost");
});

test("reads standard input when the file is -", async () => {
  const stdin = Readable.from([readFileSync("test/fixtures/small.log")]);
  const { code, out } = await runCli(["-", "--dry-run", "--json"], { stdin });
  assert.equal(code, 0);
  const report = JSON.parse(out);
  assert.deepEqual([report.file, report.entries, report.groups_total, report.skipped_lines], ["-", 6, 4, 1]);
});

test("the files in examples/ are exactly what the code produces from the fixture answers", async () => {
  for (const [name, args] of Object.entries(OUTPUTS)) {
    const expected = readFileSync(`examples/${name}`, "utf8").replace(/\r\n/g, "\n");
    assert.equal(await exampleOutput(args), expected, `examples/${name} is out of date: run npm run example`);
  }
});

test("no test reached the network", () => {
  assert.deepEqual(blocked, []);
});
