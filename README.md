# wp-debuglog-triage

A command-line tool for WordPress developers and maintainers that turns a `debug.log` into a short list of
problems, each tied to the plugin, theme or core file behind it and ranked by how soon it needs attention.

On a busy site the log grows by thousands of lines a day. Most of them are the same few deprecation notices, and
the one fatal error that matters sits somewhere in the middle. Grouping repeats and reading file paths is exact
work, so the tool does it in code. Deciding whether a group is harmless noise, a deprecation, a warning, a fatal
error, a security sign or a performance problem, and how urgent it is, takes judgment. Jev answers those two
questions with probabilities, and a group it is unsure about goes to a review list instead of being ranked as if
the answer were certain.

## How it uses Jev

The log is read line by line, so a large file never has to fit in memory. Every entry is parsed in code: the timestamp, the PHP
level (Notice, Warning, Deprecated, Fatal error, Parse error), WordPress database errors, lines a plugin wrote
itself, and stack traces. Entries that differ only in line numbers, numbers, hashes or long quoted values form
one group, and each group is attributed to WordPress core, a plugin, a must-use plugin, a theme, a drop-in,
`wp-config.php` or a PHP file in the uploads folder.

Then Jev gets two questions per group:

- a choice of kind: `noise`, `deprecation`, `warning`, `fatal`, `security-relevant` or `performance`, each with
  a one-line description (running out of memory or time counts as performance, not fatal);
- a score of urgency on four levels: can wait, routine maintenance, fix this week, fix now.

The groups go into as few requests as TypeSafe's limits allow (32k tokens for the state plus the longest question,
64k for the whole request). Each group sits under its own key in the state, such as `groups.g07`, and its two
questions point at that key. The 18 groups of the example fit in one request.

A group whose kind or urgency confidence is below the threshold (0.8 unless you set `--threshold`) goes to the
review section. Every group is printed with its probabilities. Jev is TypeSafe AI's System One model: it answers
typed questions with probabilities and writes no text, so every word in the report comes from your log or from
fixed text in this tool.

## Install

```sh
npm install -g github:hamzaahmadaslam/wp-debuglog-triage
```

It needs Node 20 or later and installs no other packages.

## Usage

```sh
export TYPESAFE_API_KEY="..."
wp-debuglog-triage wp-content/debug.log
wp-debuglog-triage wp-content/debug.log --top 10
wp-debuglog-triage wp-content/debug.log --json > triage.json
wp-debuglog-triage wp-content/debug.log --dry-run
ssh example-host cat /srv/site/wp-content/debug.log | wp-debuglog-triage -
```

| Option            | What it does                                                                       |
| ----------------- | ---------------------------------------------------------------------------------- |
| `--json`          | Print JSON instead of the text report                                              |
| `--threshold <p>` | Confidence from 0 to 1 below which a group goes to review (default 0.8)            |
| `--top <n>`       | Show only the n most urgent groups                                                 |
| `--batch <n>`     | Send at most n groups per request (default: as many as fit the token budget)       |
| `--dry-run`       | Group the log, then print the questions and a token estimate; nothing is sent      |
| `-h`, `--help`    | Show the help                                                                      |
| `-v`, `--version` | Show the version                                                                   |

`TYPESAFE_API_KEY` holds your key and is not needed for `--dry-run`. `TYPESAFE_MODEL` picks the model
(`jev-latest` by default). Use `-` as the file to read standard input. The exit code is 0 when the report is
printed, 1 for a TypeSafe error (refused key, invalid request, rate limit, overload, timeout) and 2 for a missing
key, bad options or a file that cannot be read.

### How groups are formed

Two entries share a group when their level and message match after line numbers, numbers, hex values, hashes and
quoted values that are not identifiers are set aside. So `Undefined array key "example_ref" ... on line 212` and
the same warning on line 215 after a theme update are one group, and so are memory errors with different byte
counts. Short quoted identifiers stay: `Undefined array key "a"` and `Undefined array key "b"` are two groups.
Database errors are compared without the values in their query and without WordPress's list of callers.

### How a group is attributed

- `wp-includes/`, `wp-admin/` and the files in the WordPress folder are core; `wp-content/plugins/<slug>/` is a
  plugin, `mu-plugins/` a must-use plugin, `themes/<slug>/` a theme, a PHP file directly in `wp-content` (such as
  `object-cache.php`) a drop-in, and anything under `wp-content/uploads/` is flagged, because PHP should never run
  from there. Bedrock's `app/plugins` layout and Windows paths work too.
- "Headers already sent" points at the file where the output started.
- A fatal error raised inside core points at the first plugin or theme frame in its stack trace.
- Notices that WordPress raises through `_doing_it_wrong()` and its deprecation helpers stay with core, because
  the calling code is not in the log. The report says so and names the text domain when the message includes it.
- A database error points at the plugin or theme in WordPress's list of callers. Failing that, and for lines a
  plugin writes itself, a function name or line prefix that matches a plugin or theme seen elsewhere in the same
  log is used, and the report marks it as a guess.

## Example

The example log is synthetic: [`examples/debug.log`](examples/debug.log) has 422 entries invented for this README,
and every path, plugin, theme and value in it is made up. The output below came from `npm run example`, which runs
the tool with hand-written fixture answers ([`examples/answers.json`](examples/answers.json)) in place of Jev, so
the probabilities are illustrations and the model shows as `fixture`. A live run gives its own numbers.

```sh
wp-debuglog-triage examples/debug.log
```

```text
wp-debuglog-triage 1.0.0
File: examples/debug.log
Entries: 422 in 18 groups (479 lines, 1 outside any entry)
Time span: 2026-09-18 03:09:04 to 2026-09-25 23:38:01 UTC
Jev: model fixture, 1 request, 12,954 input tokens (about $0.00054)
Threshold 0.80: 13 triaged, 5 for review

Triaged, most urgent first

g18  now  fatal  plugin example-gallery  3 times
     PHP Fatal error: Uncaught Error: Call to undefined function example_gallery_legacy_thumb() in wp-content/plugins/example-gallery/includes/render.php:88
     Seen 2026-09-24 10:02:11 to 2026-09-25 22:40:05 UTC; source line 88
     Urgency 2.97 of 3: now 0.97, this week 0.03. Kind: fatal 0.99, warning 0.01.

g17  now  security-relevant  PHP file in the uploads folder (wp-content/uploads/2026/09/cache-3f9a.php)  6 times
     PHP Warning: Undefined variable $o in wp-content/uploads/2026/09/cache-3f9a.php(2) : eval()'d code on line 1
     Seen 2026-09-24 05:42:53 to 2026-09-25 20:09:45 UTC; source line 2
     Urgency 2.95 of 3: now 0.95, this week 0.05. Kind: security-relevant 0.94, warning 0.06.

g12  now  fatal  plugin example-importer (from the stack trace)  2 times
     PHP Fatal error: Uncaught Error: Object of class WP_Error could not be converted to string in wp-includes/formatting.php:1098
     Seen 2026-09-21 01:32:40 to 2026-09-23 01:33:09 UTC; source line 61
     Urgency 2.88 of 3: now 0.88, this week 0.12. Kind: fatal 0.98, warning 0.02.

[...]

g04  routine  deprecation  plugin example-forms  100 times
     PHP Deprecated: Creation of dynamic property Example_Forms_Field::$label is deprecated in wp-content/plugins/example-forms/includes/class-field.php on line 41
     Seen 2026-09-18 05:29:06 to 2026-09-25 23:33:17 UTC; source line 41
     Urgency 0.96 of 3: routine 0.92, can wait 0.06, this week 0.02. Kind: deprecation 0.97, warning 0.02, noise 0.01.

[...]

For review, most urgent first (confidence below 0.80 or no answer)

g15  now  fatal  theme example-theme  once
     PHP Parse error: syntax error, unexpected token "}" in wp-content/themes/example-theme/inc/template-tags.php on line 58
     Seen 2026-09-22 14:03:10 UTC; source line 58
     Urgency 2.62 of 3: now 0.62, this week 0.38. Kind: fatal 0.99, warning 0.01.
     Review: urgency confidence 0.49 (threshold 0.80).
```

The full outputs are in [`examples/report.txt`](examples/report.txt), [`examples/report.json`](examples/report.json)
and [`examples/dry-run.txt`](examples/dry-run.txt).

## What leaves your machine

Nothing, unless you run the tool with a key and without `--dry-run`. Then it sends POST requests to
`https://api.typesafe.ai/v1/systemone`, and nowhere else. Each request carries:

- your key, in the `Authorization` header;
- the model name, one fixed sentence saying the state holds grouped entries from a WordPress debug.log, and the
  two questions per group shown by `--dry-run`;
- for each group: its level (such as `PHP Warning`), the group's first message (cleaned, at most 500
  characters), up to six stack trace frames (cleaned, at most 200 characters each), a phrase naming the source
  (such as `plugin example-gallery`), how often the group occurred in words (`once`, `a few times`,
  `dozens of times` and so on), and whether it was seen in the last 24 hours of the log.

Cleaning happens on your machine before anything is shown or sent. Server paths are cut back to the WordPress
folder (`wp-content/...`, `wp-includes/...`) and other paths to the file name. Email addresses become `<email>`,
public IP addresses become `<ip>` (loopback and private addresses stay), URL query strings become `?<query>` and
user names or passwords in URLs are dropped. Values in SQL queries and string arguments in stack frames become
`'<str>'`. WordPress's `<strong>`, `<code>` and link markup is removed, and so are control characters and
text-direction marks, which could otherwise change your terminal when the report prints.

Timestamps, exact counts, the rest of the log and anything else on your machine are not sent. The tool makes no
other network requests, such as telemetry or update checks. `--dry-run --json` prints the exact body of every
request it would send.

## Limits

- It sees the log and nothing else. It cannot tell whether a plugin is still active, whether an error has been
  fixed since, or which PHP version ran.
- Attribution comes from file paths. Core notices about a caller, database errors without a plugin in the caller
  list, and custom lines without a known prefix stay with core or "unknown".
- Grouping can merge two different bugs that print the same message from the same file.
- Jev judges each group from its text and does not read your code. Log lines can hold text an attacker wrote (a
  URL, a form value); Jev reads the state as data, but such text can still move an answer. Check every
  security-relevant group yourself.
- PHP writes the time zone name with each entry and WordPress logs in UTC. An unknown zone name is read as UTC and
  the report says how many entries that affected.
- Up to 20,000 distinct messages are grouped. After that, entries with new messages are counted but not grouped.
- The token counts from `--dry-run` are estimates (one token per three characters). After a run the report shows
  the count TypeSafe returned.
- TypeSafe's notes on jev-1.13 say accuracy falls as the state fills with detail unrelated to a question, and a
  request here can hold up to about 80 groups. If answers look off, send fewer groups per request with `--batch`.
- English messages work best.

## Cost

TypeSafe charges $0.042 per million input tokens for jev-1.13, and output tokens are free. The tool estimates
about 720 input tokens per group, most of it the text of the two questions. The example's 18 groups are one
request of about 12,950 tokens, about $0.0005. A log with 500 distinct groups would be about 360,000 tokens in 7
requests, about $0.015. Run `--dry-run` first to see the estimate for your own log.

## Development

`npm test` runs 25 tests with Node's test runner. They need no key: a fixture stands in for Jev, and any attempt to
reach the network fails the test. `npm run example` rebuilds the files in `examples/`, and a test checks that they
match the code.

## License

MIT. Made by [Hamza Ahmad Aslam](https://hamzaahmadaslam.com), WordPress and web performance engineer.
