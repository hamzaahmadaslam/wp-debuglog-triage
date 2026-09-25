import "./helpers/no-network.mjs";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { EntryParser, readEntries, toUtc } from "../src/parse.mjs";

async function entriesOf(text, parser = new EntryParser()) {
  const entries = [];
  for await (const entry of readEntries(Readable.from([text]), parser)) entries.push(entry);
  return entries;
}

test("reads WordPress timestamps, PHP levels and messages", async () => {
  const entries = await entriesOf(
    [
      "[26-Sep-2026 10:15:32 UTC] PHP Notice:  Undefined index: foo in /var/www/html/wp-content/plugins/a/a.php on line 3",
      '[26-Sep-2026 10:15:33 UTC] PHP Warning:  Undefined array key "x" in /var/www/html/wp-content/themes/t/functions.php on line 9',
      "[26-Sep-2026 10:15:34 UTC] PHP Deprecated:  Creation of dynamic property A::$b is deprecated in /var/www/html/wp-content/plugins/a/a.php on line 5",
      "[26-Sep-2026 10:15:35 UTC] PHP Fatal error:  Allowed memory size of 134217728 bytes exhausted in /var/www/html/wp-includes/x.php on line 1",
      '[26-Sep-2026 10:15:36 UTC] PHP Parse error:  syntax error, unexpected token "}" in /var/www/html/wp-content/themes/t/a.php on line 2',
      "[26-Sep-2026 10:15:37 UTC] WordPress database error Table 'wp_x' doesn't exist for query SELECT 1 made by wp",
      "[26-Sep-2026 10:15:38 UTC] my-plugin: synced 3 items",
      "[26-Sep-2026 12:15:39 Europe/Berlin] PHP Warning:  Constant X already defined in /var/www/html/wp-config.php on line 4",
      "[26-Sep-2026 10:15:40 Mars/Olympus] PHP Notice:  From an unknown zone in /var/www/html/wp-config.php on line 5",
    ].join("\n"),
  );
  assert.deepEqual(
    entries.map((e) => e.level),
    ["notice", "warning", "deprecated", "fatal", "parse", "database", "log", "warning", "notice"],
  );
  assert.equal(entries[0].time, Date.UTC(2026, 8, 26, 10, 15, 32));
  assert.equal(entries[0].label, "PHP Notice");
  assert.equal(entries[0].message, "Undefined index: foo in /var/www/html/wp-content/plugins/a/a.php on line 3");
  assert.equal(entries[5].label, "WordPress database error");
  assert.equal(entries[5].message, "Table 'wp_x' doesn't exist for query SELECT 1 made by wp");
  assert.equal(entries[6].message, "my-plugin: synced 3 items");
  // Berlin is two hours ahead of UTC in September; an unknown zone is read as UTC and flagged.
  assert.equal(entries[7].time, Date.UTC(2026, 8, 26, 10, 15, 39));
  assert.equal(entries[8].time, Date.UTC(2026, 8, 26, 10, 15, 40));
  assert.equal(entries[8].zoneAssumed, true);
  assert.equal(toUtc("05", "Jan", "2026", "09", "00", "00", "America/New_York").ms, Date.UTC(2026, 0, 5, 14, 0, 0));

  // A byte-order mark at the start of the file does not hide the first entry.
  const [first] = await entriesOf(`${String.fromCharCode(0xfeff)}[26-Sep-2026 10:00:00 UTC] PHP Notice:  x in /a/wp-content/plugins/p/p.php on line 1`);
  assert.deepEqual([first.level, first.time], ["notice", Date.UTC(2026, 8, 26, 10, 0, 0)]);
});

test("collects stack traces, Xdebug frames and continuation lines into the entry they belong to", async () => {
  const parser = new EntryParser();
  const entries = await entriesOf(
    [
      "A line before the first entry",
      "[26-Sep-2026 10:00:00 UTC] PHP Fatal error:  Uncaught Error: Call to undefined function f() in /srv/wp-content/plugins/p/p.php:12\r",
      "Stack trace:\r",
      "#0 /srv/wp-includes/class-wp-hook.php(324): p_init('')\r",
      "#1 [internal function]: do_thing(Array)\r",
      "#2 {main}\r",
      "  thrown in /srv/wp-content/plugins/p/p.php on line 12\r",
      "[26-Sep-2026 10:00:01 UTC] Array",
      "(",
      "    [a] => 1",
      ")",
      "[26-Sep-2026 10:00:02 UTC] PHP Warning:  Division by zero in /srv/wp-content/themes/t/x.php on line 3",
      "[26-Sep-2026 10:00:02 UTC] PHP Stack trace:",
      "[26-Sep-2026 10:00:02 UTC] PHP   1. {main}() /srv/index.php:0",
      "[26-Sep-2026 10:00:02 UTC] PHP   2. t_render() /srv/wp-content/themes/t/x.php:3",
      "PHP Notice:  Undefined index: q in /srv/wp-content/plugins/p/q.php on line 8",
    ].join("\n"),
    parser,
  );
  assert.equal(entries.length, 4);
  assert.equal(parser.skipped, 1);

  const [fatal, dump, warning, notice] = entries;
  assert.equal(fatal.frameCount, 3);
  assert.deepEqual(
    fatal.frames.map(({ file, line, call }) => ({ file, line, call })),
    [
      { file: "/srv/wp-includes/class-wp-hook.php", line: 324, call: "p_init('')" },
      { file: null, line: null, call: "do_thing(Array)" },
      { file: null, line: null, call: "{main}" },
    ],
  );
  assert.deepEqual(fatal.thrown, { file: "/srv/wp-content/plugins/p/p.php", line: 12 });
  assert.equal(fatal.message.endsWith("p.php:12"), true, "the carriage return is removed");

  assert.equal(dump.level, "log");
  assert.deepEqual(dump.extra, ["(", "    [a] => 1", ")"]);

  assert.equal(warning.frames.length, 2);
  assert.equal(warning.frames[1].file, "/srv/wp-content/themes/t/x.php");
  assert.equal(warning.frames[1].xdebug, true);

  assert.equal(notice.level, "notice");
  assert.equal(notice.time, null);
});
