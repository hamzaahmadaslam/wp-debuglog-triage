// Reads a WordPress debug.log one line at a time and turns it into entries: one per logged message, with its
// timestamp, PHP level, message and any stack trace that followed it. Nothing is held in memory but the entry
// being read, so a log of any size streams through.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createInterface } from "node:readline";

const BOM = String.fromCharCode(0xfeff); // a byte-order mark some editors put at the start of a file
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

// PHP's error_log() starts every entry with "[26-Sep-2026 10:15:32 UTC] ". WordPress sets UTC; code that runs
// before WordPress loads (wp-config.php) can log in the server's own zone.
const STAMP = /^\[(\d{1,2})-([A-Z][a-z]{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})(?: ([^\]]+))?\] ?(.*)$/;

// The labels PHP writes before a message ("PHP Warning:  ..."), mapped to one level per kind of report.
const PHP_LEVELS = new Map([
  ["Fatal error", "fatal"],
  ["Recoverable fatal error", "fatal"],
  ["Catchable fatal error", "fatal"],
  ["Parse error", "parse"],
  ["Warning", "warning"],
  ["Notice", "notice"],
  ["Strict Standards", "notice"],
  ["Deprecated", "deprecated"],
  ["Unknown error", "unknown"],
]);
const PHP_MESSAGE = new RegExp(`^PHP (${[...PHP_LEVELS.keys()].join("|")}):\\s+(.*)$`);
const DB_MESSAGE = /^WordPress database error (.*)$/;
// Xdebug writes its own stack trace as separate timestamped lines ("PHP Stack trace:", "PHP   1. {main}() ...").
const XDEBUG_STACK = /^PHP Stack trace:\s*$/;
const XDEBUG_FRAME = /^PHP\s+(\d+)\.\s+(.*?)(?:\s+((?:[A-Za-z]:)?[\\/][^\s]*?):(\d+))?\s*$/;
// PHP's own stack trace lines after an uncaught exception.
const FRAME = /^#(\d+) (.*)$/;
const THROWN = /^\s*thrown in (.+?) on line (\d+)\s*$/;

const MAX_MESSAGE = 4000; // characters kept of one message
const MAX_FRAMES = 50; // stack frames kept per entry
const MAX_EXTRA = 20; // other continuation lines kept per entry

const zoneFormats = new Map();

/** Minutes east of UTC for `zone` at the instant `ms`, or null when the zone name is unknown. */
export function zoneOffset(zone, ms) {
  if (!zone || /^(?:UTC|GMT|UCT|Z|Etc\/UTC|Etc\/GMT|Universal|Zulu)$/i.test(zone)) return 0;
  const numeric = /^(?:UTC|GMT)?([+-])(\d{2}):?(\d{2})$/.exec(zone);
  if (numeric) return (numeric[1] === "-" ? -1 : 1) * (Number(numeric[2]) * 60 + Number(numeric[3]));
  let format = zoneFormats.get(zone);
  if (format === undefined) {
    try {
      format = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" });
    } catch {
      format = null;
    }
    if (zoneFormats.size >= 100) zoneFormats.clear();
    zoneFormats.set(zone, format);
  }
  if (!format) return null;
  const name = format.formatToParts(new Date(ms)).find((part) => part.type === "timeZoneName")?.value ?? "";
  const offset = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  return offset ? (offset[1] === "-" ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3])) : 0;
}

/** Milliseconds since the epoch (UTC) for the parts of a log timestamp, and whether the zone had to be assumed. */
export function toUtc(day, month, year, hour, minute, second, zone) {
  const wall = Date.UTC(Number(year), MONTHS[month], Number(day), Number(hour), Number(minute), Number(second));
  if (!Number.isFinite(wall) || MONTHS[month] === undefined) return null;
  const first = zoneOffset(zone, wall);
  if (first === null) return { ms: wall, zoneAssumed: true };
  const offset = zoneOffset(zone, wall - first * 60_000); // second pass settles the daylight-saving edge
  return { ms: wall - offset * 60_000, zoneAssumed: false };
}

/** Splits the text after the timestamp into a level, the label PHP or WordPress used, and the message. */
export function classify(text) {
  const php = PHP_MESSAGE.exec(text);
  if (php) return { level: PHP_LEVELS.get(php[1]), label: `PHP ${php[1]}`, message: php[2] };
  const db = DB_MESSAGE.exec(text);
  if (db) return { level: "database", label: "WordPress database error", message: db[1] };
  return { level: "log", label: "Log line without a PHP level", message: text };
}

/** One PHP stack frame: "#3 /path/file.php(324): call(args)", "#1 [internal function]: call()", "#4 {main}". */
export function parseFrame(index, text) {
  const frame = { index: Number(index), file: null, line: null, call: null, text };
  if (text === "{main}") return { ...frame, call: "{main}" };
  const internal = /^\[internal function\]: (.*)$/.exec(text);
  if (internal) return { ...frame, call: internal[1] };
  const located =
    /^(.+?\.php(?:\(\d+\) : eval\(\)'d code)?)\((\d+)\): (.*)$/.exec(text) ?? /^(.*)\((\d+)\): (.*)$/.exec(text);
  if (located) return { ...frame, file: located[1], line: Number(located[2]), call: located[3] };
  return frame;
}

function newEntry(lineNo, stamp, text) {
  const { level, label, message } = classify(text);
  const time = stamp ? toUtc(stamp[1], stamp[2], stamp[3], stamp[4], stamp[5], stamp[6], stamp[7]) : null;
  return {
    line: lineNo,
    time: time ? time.ms : null,
    zoneAssumed: time ? time.zoneAssumed : false,
    level,
    label,
    message: message.slice(0, MAX_MESSAGE),
    frames: [],
    frameCount: 0,
    thrown: null,
    extra: [],
    extraCount: 0,
  };
}

function addFrame(entry, frame) {
  entry.frameCount++;
  if (entry.frames.length < MAX_FRAMES) entry.frames.push(frame);
}

function xdebugFrame(match) {
  const [, index, call, file, line] = match;
  const text = file ? `${file}(${line}): ${call}` : call;
  // Xdebug numbers frames from the outermost call; PHP's own traces start at the innermost.
  return { index: Number(index), file: file ?? null, line: line ? Number(line) : null, call, text, xdebug: true };
}

/**
 * Feeds lines in with push(); it returns the previous entry each time a new one starts, and end() returns the
 * last one. Lines before the first entry that are not PHP messages are counted as skipped.
 */
export class EntryParser {
  constructor() {
    this.current = null;
    this.lineNo = 0;
    this.skipped = 0;
  }

  push(raw) {
    this.lineNo++;
    let line = this.lineNo === 1 && raw.startsWith(BOM) ? raw.slice(1) : raw;
    if (line.endsWith("\r")) line = line.slice(0, -1);
    const stamp = STAMP.exec(line);
    if (stamp) {
      const text = stamp[8];
      if (this.current && XDEBUG_STACK.test(text)) return null;
      const xdebug = this.current && XDEBUG_FRAME.exec(text);
      if (xdebug) {
        addFrame(this.current, xdebugFrame(xdebug));
        return null;
      }
      const done = this.current;
      this.current = newEntry(this.lineNo, stamp, text);
      return done;
    }
    // A PHP or database message without a timestamp still starts an entry of its own.
    if (PHP_MESSAGE.test(line) || DB_MESSAGE.test(line)) {
      const done = this.current;
      this.current = newEntry(this.lineNo, null, line);
      return done;
    }
    if (!this.current) {
      this.skipped++;
      return null;
    }
    this.continueEntry(line);
    return null;
  }

  continueEntry(line) {
    const entry = this.current;
    if (/^(?:PHP )?Stack trace:\s*$/.test(line) || line.trim() === "") return;
    const frame = FRAME.exec(line);
    if (frame) return addFrame(entry, parseFrame(frame[1], frame[2]));
    const xdebug = XDEBUG_FRAME.exec(line);
    if (xdebug) return addFrame(entry, xdebugFrame(xdebug));
    const thrown = THROWN.exec(line);
    if (thrown) {
      entry.thrown = { file: thrown[1], line: Number(thrown[2]) };
      return;
    }
    entry.extraCount++;
    if (entry.extra.length < MAX_EXTRA) entry.extra.push(line.slice(0, 500));
  }

  end() {
    const done = this.current;
    this.current = null;
    return done;
  }
}

/** Lines of a file path, or of a readable stream such as standard input, one at a time. */
export async function* readLines(input) {
  if (typeof input === "string") {
    const info = await stat(input);
    if (info.isDirectory()) throw Object.assign(new Error("it is a folder, not a file"), { code: "EISDIR" });
  }
  const stream = typeof input === "string" ? createReadStream(input, { encoding: "utf8" }) : input;
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  let failure = null;
  stream.on("error", (error) => {
    failure = error;
    reader.close();
  });
  for await (const line of reader) yield line;
  if (failure) throw failure;
}

/** Every entry in `input` (a path or a stream), in file order. */
export async function* readEntries(input, parser = new EntryParser()) {
  for await (const line of readLines(input)) {
    const done = parser.push(line);
    if (done) yield done;
  }
  const last = parser.end();
  if (last) yield last;
}
