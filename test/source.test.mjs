import "./helpers/no-network.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanFrame, cleanMessage } from "../src/clean.mjs";
import { attributeFile, describeSource, guessOwners, sourceOf } from "../src/source.mjs";

test("attributes files to core, plugins, must-use plugins, themes, drop-ins, uploads and wp-config.php", () => {
  const cases = {
    "wp-includes/class-wp-hook.php": ["core", null],
    "wp-admin/includes/file.php": ["core", null],
    "wp-settings.php": ["core", null],
    "xmlrpc.php": ["core", null],
    "wp-content/plugins/demo-forms/includes/a.php": ["plugin", "demo-forms"],
    "wp-content/plugins/hello-demo.php": ["plugin", "hello-demo"],
    "app/plugins/demo-bedrock/a.php": ["plugin", "demo-bedrock"],
    "wp-content/mu-plugins/demo-loader.php": ["mu-plugin", "demo-loader"],
    "wp-content/mu-plugins/demo-loader/inc/a.php": ["mu-plugin", "demo-loader"],
    "wp-content/themes/demo-theme/functions.php": ["theme", "demo-theme"],
    "wp-content/object-cache.php": ["drop-in", "object-cache.php"],
    "wp-content/uploads/2026/09/x.php": ["uploads", null],
    "wp-content/cache/page/a.php": ["other", "wp-content/cache"],
    "wp-config.php": ["config", null],
    ".../vendor-thing.php": ["other", null],
  };
  for (const [path, [type, slug]] of Object.entries(cases)) {
    const source = attributeFile(path);
    assert.deepEqual([source.type, source.slug], [type, slug], path);
  }
});

test("follows 'output started at', stack traces, core notices and caller lists to the code responsible", () => {
  const of = (message, level = "warning", frames = []) => sourceOf(cleanMessage(message, level), frames.map(cleanFrame), level);

  const headers = of(
    "Cannot modify header information - headers already sent by (output started at /x/wp-content/themes/demo-theme/functions.php:1) in /x/wp-includes/pluggable.php on line 1450",
  );
  assert.deepEqual([headers.type, headers.slug, headers.line, headers.via], ["theme", "demo-theme", 1, "output started at"]);

  const typeError = of(
    "Uncaught TypeError: demo_f(): Argument #1 ($a) must be of type array, string given, called in /x/wp-includes/class-wp-hook.php on line 324 and defined in /x/wp-content/plugins/demo-forms/f.php:15",
    "fatal",
  );
  assert.deepEqual([typeError.type, typeError.slug, typeError.line], ["plugin", "demo-forms", 15]);

  const viaStack = of("Uncaught Error: Object of class WP_Error could not be converted to string in /x/wp-includes/formatting.php:1098", "fatal", [
    { file: "/x/wp-includes/formatting.php", line: 4717, call: "_wp_specialchars(Object(WP_Error), 3)" },
    { file: "/x/wp-content/plugins/demo-import/report.php", line: 61, call: "esc_html(Object(WP_Error))" },
  ]);
  assert.deepEqual([viaStack.type, viaStack.slug, viaStack.line, viaStack.via], ["plugin", "demo-import", 61, "stack trace"]);

  const textDomain = of(
    "Function _load_textdomain_just_in_time was called <strong>incorrectly</strong>. Translation loading for the <code>demo-seo</code> domain was triggered too early. in /x/wp-includes/functions.php on line 6121",
    "notice",
  );
  assert.deepEqual([textDomain.type, textDomain.via, textDomain.textDomain], ["core", "core notice", "demo-seo"]);
  assert.equal(describeSource(textDomain), "WordPress core, reporting code that uses the text domain demo-seo");

  const plainCore = of("Maximum execution time of 30 seconds exceeded in /x/wp-includes/class-wpdb.php on line 2349", "fatal");
  assert.deepEqual([plainCore.type, plainCore.via], ["core", "path"]);

  // WordPress's caller list names core files (ignored) and shortened includes of plugins and themes (used).
  const query = of("Table 'wp_x' doesn't exist for query SELECT 1 made by require('wp-blog-header.php'), include('/themes/demo-theme/page.php'), demo_list", "database");
  assert.deepEqual([query.type, query.slug, query.via], ["theme", "demo-theme", "caller list"]);
  assert.equal(of("Table 'wp_x' doesn't exist for query SELECT 1 made by require('wp-blog-header.php'), wp", "database").type, "unknown");
});

test("guesses the owner of path-less groups only from slugs seen elsewhere in the same log, and says so", () => {
  const groups = [
    { level: "fatal", message: "", source: { type: "plugin", slug: "demo-forms" } },
    { level: "fatal", message: "", source: { type: "plugin", slug: "demo" } },
    { level: "database", message: "Table 'x' doesn't exist for query SELECT 1 made by wp, WP_Hook->do_action, Demo_Forms_Router->route", source: { type: "unknown" } },
    { level: "log", message: "demo-forms: synced 3 entries", source: { type: "unknown" } },
    { level: "log", message: "[other-tool] started", source: { type: "unknown" } },
  ];
  guessOwners(groups);
  assert.deepEqual([groups[2].source.slug, groups[2].source.via], ["demo-forms", "function name"], "the longest matching slug wins");
  assert.deepEqual([groups[3].source.slug, groups[3].source.via], ["demo-forms", "line prefix"]);
  assert.equal(groups[4].source.type, "unknown");
  assert.equal(describeSource(groups[2].source), "plugin demo-forms (guessed from a function name)");
});
