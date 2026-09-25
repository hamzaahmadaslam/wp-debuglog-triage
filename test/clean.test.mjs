import "./helpers/no-network.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanFrame, cleanMessage, templateOf } from "../src/clean.mjs";

const BACKSLASH = String.fromCharCode(92);
// Addresses on reserved example domains, built here so no address sits in the repository as text.
const EMAIL = ["visitor", "example.test"].join("@");

test("cleans paths, email addresses, public IPs, URL queries and SQL values before anything is shown or sent", () => {
  const clean = (text, level = "warning") => cleanMessage(text, level);

  assert.equal(
    clean("Undefined index: a in /home/someone/sites/demo/wp-content/plugins/p/p.php on line 4"),
    "Undefined index: a in wp-content/plugins/p/p.php on line 4",
  );
  assert.equal(
    clean("include(/Users/Some One/Local Sites/demo/app/public/wp-content/mu-plugins/m/x.php): Failed to open stream in /Users/Some One/Local Sites/demo/app/public/wp-content/mu-plugins/m.php on line 2"),
    "include(wp-content/mu-plugins/m/x.php): Failed to open stream in wp-content/mu-plugins/m.php on line 2",
  );
  const windows = ["C:", "sites", "demo", "wp-content", "themes", "t", "functions.php"].join(BACKSLASH);
  assert.equal(clean(`Undefined variable $x in ${windows} on line 9`), "Undefined variable $x in wp-content/themes/t/functions.php on line 9");
  assert.equal(clean("Oops in /srv/www/demo/current/web/app/plugins/p/p.php on line 1"), "Oops in app/plugins/p/p.php on line 1");
  assert.equal(clean("Constant X already defined in /var/www/html/wp-config.php on line 3"), "Constant X already defined in wp-config.php on line 3");
  assert.equal(clean("require(/opt/private/lib/Thing.php): Failed in /home/someone/lib/loader.php on line 5"), "require(.../Thing.php): Failed in .../loader.php on line 5");

  assert.equal(
    clean(`Mail to ${EMAIL} from 203.0.113.9 and 2001:db8::7 kept 127.0.0.1, 10.0.0.2 and ::1 at 10:15:32`),
    "Mail to <email> from <ip> and <ip> kept 127.0.0.1, 10.0.0.2 and ::1 at 10:15:32",
  );
  assert.equal(
    clean("file_get_contents(https://user:secret@api.example.test/v1/items?key=abc&x=1#top): Failed to open stream"),
    "file_get_contents(https://api.example.test/v1/items?<query>): Failed to open stream",
  );
  assert.equal(
    clean("Function f was called <strong>incorrectly</strong>. See <a href=\"https://example.test/doc\">the docs</a>. <code>demo</code>"),
    "Function f was called incorrectly. See the docs. demo",
  );
  assert.equal(
    clean(`Duplicate entry '${EMAIL}' for key 'email' for query INSERT INTO wp_t (email, name) VALUES ('${EMAIL}', 'Some One') made by do_action('init'), include('/themes/t/page.php'), Demo->save`, "database"),
    "Duplicate entry '<str>' for key 'email' for query INSERT INTO wp_t (email, name) VALUES ('<str>', '<str>') made by do_action('init'), include('wp-content/themes/t/page.php'), Demo->save",
  );
  // Terminal escape sequences and text-direction overrides from a visitor's input never reach the screen.
  const escape = String.fromCharCode(27);
  const override = String.fromCharCode(0x202e);
  assert.equal(clean(`Undefined index: a${escape}[2J${escape}]0;title${String.fromCharCode(7)}b${override}cba`), "Undefined index: a[2J]0;titlebcba");
  assert.deepEqual(
    cleanFrame({ file: "/var/www/html/wp-content/plugins/p/p.php", line: 3, call: `p_mail('${EMAIL}', 'secret words')`, text: "" }),
    { file: "wp-content/plugins/p/p.php", line: 3, call: "p_mail('<str>', '<str>')", text: "wp-content/plugins/p/p.php(3): p_mail('<str>', '<str>')" },
  );
});

test("gives repeats that differ only in line numbers and values the same template", () => {
  const same = (a, b, level = "warning") => assert.equal(templateOf(cleanMessage(a, level), level), templateOf(cleanMessage(b, level), level));
  const different = (a, b, level = "warning") =>
    assert.notEqual(templateOf(cleanMessage(a, level), level), templateOf(cleanMessage(b, level), level));

  same("Undefined array key \"a\" in /x/wp-content/themes/t/f.php on line 12", "Undefined array key \"a\" in /y/wp-content/themes/t/f.php on line 15");
  same(
    "Allowed memory size of 268435456 bytes exhausted (tried to allocate 20480 bytes) in /x/wp-content/plugins/p/b.php on line 97",
    "Allowed memory size of 134217728 bytes exhausted (tried to allocate 4096 bytes) in /x/wp-content/plugins/p/b.php on line 97",
  );
  same("Uncaught Error: boom in /x/wp-content/plugins/p/p.php:88", "Uncaught Error: boom in /x/wp-content/plugins/p/p.php:90");
  same('Undefined array key "Some Long Title" in /x/wp-content/themes/t/f.php on line 1', 'Undefined array key "Another Title" in /x/wp-content/themes/t/f.php on line 1');
  same("Session 5f2b9c1e8a7d6e5f4a3b2c1d0e9f8a7b expired", "Session 0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d expired", "log");
  same(
    "Table 'db.wp_t' doesn't exist for query SELECT * FROM wp_t WHERE id IN (1, 2, 3) made by wp, A->run",
    "Table 'db.wp_t' doesn't exist for query SELECT * FROM wp_t WHERE id IN (7) made by wp, B->other",
    "database",
  );

  different('Undefined array key "a" in /x/wp-content/themes/t/f.php on line 1', 'Undefined array key "b" in /x/wp-content/themes/t/f.php on line 1');
  different(
    "Table 'db.wp_t' doesn't exist for query SELECT * FROM wp_t WHERE slug = 'a' made by wp",
    "Table 'db.wp_t' doesn't exist for query DELETE FROM wp_t WHERE title = 'b' made by wp",
    "database",
  );
  different("Undefined variable $x in /x/wp-content/plugins/a/a.php on line 1", "Undefined variable $x in /x/wp-content/plugins/b/a.php on line 1");
  different("Uncaught Error: boom in /x/wp-content/plugins/p/p.php:1", "Uncaught Error: bang in /x/wp-content/plugins/p/p.php:1");
});
