import "./helpers/no-network.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_GROUPS, groupLog } from "../src/group.mjs";

const EXAMPLE = fileURLToPath(new URL("../examples/debug.log", import.meta.url));

test("streams a log from disk and groups it with counts, first and last seen, and sources", async () => {
  const { groups, stats } = await groupLog(EXAMPLE);
  assert.equal(stats.entries, 422);
  assert.equal(stats.skipped, 1, "the line saying the example is synthetic");
  assert.equal(groups.length, 18);
  assert.equal(stats.first, Date.UTC(2026, 8, 18, 3, 9, 4));
  assert.equal(stats.last, Date.UTC(2026, 8, 25, 23, 38, 1));

  const find = (text) => groups.find((g) => g.message.includes(text));
  const dynamic = find("Creation of dynamic property");
  assert.equal(dynamic.count, 100);
  assert.deepEqual([dynamic.source.type, dynamic.source.slug], ["plugin", "example-forms"]);

  const undefinedKey = find('Undefined array key "example_ref"');
  assert.equal(undefinedKey.count, 38);
  assert.deepEqual(undefinedKey.sourceLines, [212, 215], "one group across the line that moved");

  const fatal = find("example_gallery_legacy_thumb");
  assert.equal(fatal.count, 3);
  assert.equal(fatal.first, Date.UTC(2026, 8, 24, 10, 2, 11));
  assert.equal(fatal.last, Date.UTC(2026, 8, 25, 22, 40, 5));
  assert.equal(fatal.stackDepth, 10);
  assert.equal(fatal.stack[0].text, "wp-includes/shortcodes.php(434): example_gallery_shortcode(Array, '<str>', '<str>')");

  assert.equal(find("imported batch").count, 40, "progress lines with different numbers are one group");
  assert.equal(find("doesn't exist for query").count, 14, "queries with different values are one group");
  assert.deepEqual(groups.map((g) => g.id).slice(0, 3), ["g01", "g02", "g03"]);
});

test("reads a large log line by line and stops grouping at the limit of distinct messages", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "wp-debuglog-triage-"));
  const file = path.join(dir, "debug.log");
  try {
    const out = createWriteStream(file);
    const write = async (line) => {
      if (!out.write(`${line}\n`)) await once(out, "drain");
    };
    for (let i = 0; i < 60_000; i++) {
      const stamp = `[${String(1 + (i % 28)).padStart(2, "0")}-Aug-2026 10:${String(i % 60).padStart(2, "0")}:00 UTC]`;
      await write(`${stamp} PHP Deprecated:  Creation of dynamic property Big_${i % 3}::$x is deprecated in /x/wp-content/plugins/big/a.php on line ${40 + (i % 7)}`);
    }
    for (let i = 0; i < MAX_GROUPS + 2; i++) {
      await write(`[01-Sep-2026 00:00:00 UTC] PHP Warning:  Undefined array key "k${i}" in /x/wp-content/themes/t/f.php on line 1`);
    }
    out.end();
    await once(out, "finish");

    const { groups, stats } = await groupLog(file);
    assert.equal(stats.entries, 60_000 + MAX_GROUPS + 2);
    assert.equal(groups.length, MAX_GROUPS);
    assert.equal(stats.overflow, 5, "the three dynamic-property groups used three of the places");
    assert.deepEqual(groups.slice(0, 3).map((g) => g.count), [20_000, 20_000, 20_000]);
    assert.equal(groups[3].id, "g00004");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
