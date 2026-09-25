// The command: reads the options, groups the log, asks Jev (unless --dry-run), and prints the report.
// run() returns the exit code and takes its streams, environment and fetch from `io`, so tests can run it
// in-process without a key or a network.
import { parseArgs } from "node:util";
import { DEFAULT_MODEL, JevError } from "./jev.mjs";
import { groupLog } from "./group.mjs";
import { planRequests } from "./questions.mjs";
import { VERSION, dryRunJson, dryRunText, reportJson, reportText } from "./report.mjs";
import { rank, triage } from "./triage.mjs";

export const USAGE = `Usage: wp-debuglog-triage <debug.log | -> [options]

Groups the entries of a WordPress debug.log, finds the core file, plugin or theme behind each group, and asks
Jev (TypeSafe) what kind of problem each group is and how soon it needs attention.

Options:
  --json             print JSON instead of the text report
  --threshold <p>    confidence from 0 to 1 below which a group goes to review (default 0.8)
  --top <n>          show only the n most urgent groups
  --batch <n>        send at most n groups per request (default: as many as fit the token budget)
  --dry-run          group the log and print the questions and a token estimate; nothing is sent
  -h, --help         show this help
  -v, --version      show the version

Environment:
  TYPESAFE_API_KEY   your TypeSafe key (not needed for --dry-run)
  TYPESAFE_MODEL     the model to ask (default ${DEFAULT_MODEL})

Use - as the file to read standard input. Exit codes: 0 done, 1 TypeSafe error, 2 bad options or input.
`;

const MISSING_KEY =
  "TYPESAFE_API_KEY is not set. Get a key at https://typesafe.ai and export it first, or use --dry-run to see what would be sent.\n";

const OPTIONS = {
  json: { type: "boolean", default: false },
  "dry-run": { type: "boolean", default: false },
  threshold: { type: "string" },
  top: { type: "string" },
  batch: { type: "string" },
  help: { type: "boolean", short: "h", default: false },
  version: { type: "boolean", short: "v", default: false },
};

function wholeNumber(value, name) {
  if (value === undefined) return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a whole number above 0.`);
  return n;
}

/** Parsed options, or an Error whose message says what is wrong. */
export function readOptions(argv) {
  const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  if (values.help || values.version) return { help: values.help, version: values.version };
  if (positionals.length !== 1) {
    throw new Error(positionals.length ? "Give one log file." : "Give the path to a debug.log, or - to read standard input.");
  }
  const threshold = values.threshold === undefined ? 0.8 : Number(values.threshold);
  if (values.threshold !== undefined && (values.threshold.trim() === "" || !(threshold >= 0 && threshold <= 1))) {
    throw new Error("--threshold must be a number from 0 to 1.");
  }
  return {
    file: positionals[0],
    json: values.json,
    dryRun: values["dry-run"],
    threshold,
    top: wholeNumber(values.top, "top"),
    batch: wholeNumber(values.batch, "batch"),
  };
}

function readProblem(error) {
  if (error?.code === "ENOENT") return "no such file";
  if (error?.code === "EISDIR") return "it is a folder, not a file";
  if (error?.code === "EACCES" || error?.code === "EPERM") return "permission denied";
  return error?.message ?? String(error);
}

export async function run(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;

  let options;
  try {
    options = readOptions(argv);
  } catch (error) {
    stderr.write(`${error.message}\n\n${USAGE}`);
    return 2;
  }
  if (options.help) {
    stdout.write(USAGE);
    return 0;
  }
  if (options.version) {
    stdout.write(`${VERSION}\n`);
    return 0;
  }

  const apiKey = env.TYPESAFE_API_KEY?.trim();
  if (!options.dryRun && !apiKey) {
    stderr.write(MISSING_KEY);
    return 2;
  }

  let log;
  try {
    log = await groupLog(options.file === "-" ? (io.stdin ?? process.stdin) : options.file);
  } catch (error) {
    stderr.write(`Cannot read ${options.file}: ${readProblem(error)}\n`);
    return 2;
  }

  const model = env.TYPESAFE_MODEL?.trim() || DEFAULT_MODEL;
  const requests = planRequests(log.groups, log.stats.last, { maxGroups: options.batch ?? Infinity });
  const meta = { file: options.file, model, threshold: options.threshold, top: options.top };
  if (options.dryRun) {
    stdout.write(options.json ? dryRunJson(log, requests, meta) : dryRunText(log, requests, meta));
    return 0;
  }

  let outcome = { model, usage: { input_tokens: 0, output_tokens: 0 }, requests: 0 };
  if (requests.length) {
    try {
      outcome = await triage(log.groups, requests, {
        threshold: options.threshold,
        apiKey,
        model,
        fetchImpl: io.fetchImpl ?? globalThis.fetch,
        ...io.jev,
      });
    } catch (error) {
      if (error instanceof JevError) {
        stderr.write(`${error.message}\n`);
        return 1;
      }
      throw error;
    }
  }
  const ranked = rank(log.groups);
  stdout.write(options.json ? reportJson(log, outcome, ranked, meta) : reportText(log, outcome, ranked, meta));
  return 0;
}
