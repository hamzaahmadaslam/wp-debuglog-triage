// Cleans log text before it is grouped, shown or sent, and turns a cleaned message into the template that
// identifies its group.
//
// cleanMessage(): server paths become relative to the WordPress folder ("wp-content/plugins/...") and other
// paths keep only the file name; email addresses, public IP addresses, URL query strings and credentials, and
// values inside SQL queries are replaced with placeholders; WordPress's <strong>/<code>/<a> formatting is removed.
// templateOf(): line numbers, numbers, hashes and long quoted values become placeholders, so repeats of one
// message with different data share a template.
import { isIPv4, isIPv6 } from "node:net";

// Where a WordPress path starts to mean something. Bedrock keeps plugins and themes under app/.
const MARKER = String.raw`(?:wp-content|wp-includes|wp-admin|app\/(?:plugins|mu-plugins|themes|uploads))\/`;
const ROOT_FILE = String.raw`(?:wp-[a-z-]+|index|xmlrpc)\.php\b`;
// A path starts at the beginning of the text or after a space, bracket, quote, "=" or ",".
const START = String.raw`(?<=^|[\s(\[{'"=,])`;
// Paths that contain spaces (such as "Local Sites") are only recognised after " in ", " at ", an opening
// bracket or a quote; they cannot run past a bracket, quote or colon.
const OPENER = String.raw`(?<=\b(?:in|at) |[('"])`;
const DRIVE = String.raw`(?:[A-Za-z]:)?`;
const SPACED = String.raw`[^'"()<>:\n]*?`;
const PLAIN = String.raw`[^\s'"()<>:]`;
const BASENAME = String.raw`([^\s'"()<>:/]+\.php)\b`;

const PATH_RULES = [
  [new RegExp(`${OPENER}${DRIVE}\\/${SPACED}\\/(?=${MARKER})`, "g"), ""],
  [new RegExp(`${OPENER}${DRIVE}\\/${SPACED}\\/(?=${ROOT_FILE})`, "g"), ""],
  [new RegExp(`${START}${DRIVE}\\/(?:${PLAIN}*?\\/)?(?=${MARKER})`, "g"), ""],
  [new RegExp(`${START}${DRIVE}\\/(?:${PLAIN}*\\/)?(?=${ROOT_FILE})`, "g"), ""],
  [new RegExp(`${OPENER}${DRIVE}\\/${SPACED}\\/${BASENAME}`, "g"), ".../$1"],
  [new RegExp(`${START}${DRIVE}\\/(?:${PLAIN}*\\/)?${BASENAME}`, "g"), ".../$1"],
];
const WINDOWS_PATH = /[A-Za-z]:\\[^'"()<>\n]*?\.php\b|\\(?:wp-content|wp-includes|wp-admin)\\[^\s'"()<>]*/g;
const URL = /\b(https?|ftps?):\/\/(?:[^\s'"<>()/?#@]+@)?([^\s'"<>()/?#]+)([^\s'"<>()?#]*)(\?[^\s'"<>()#]*)?(#[^\s'"<>()]*)?/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const IPV4 = /(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])/g;
const IPV6 = /(?<![\w:])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![\w:])/g;
const WP_TAGS = /<\/?(?:strong|code|em|b|i|kbd)>|<br\s*\/?>|<a\s[^>]*>|<\/a>/gi;
const SQL_STRING = /'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.)*"/g;
// Log lines can carry text from visitors. Control characters (terminal escape sequences) and text-direction
// overrides could rewrite the terminal or disguise text when printed, so they are removed first.
const char = (code) => String.fromCharCode(code);
const INVISIBLE = new RegExp(`[\\x00-\\x08\\x0b-\\x1f\\x7f-\\x9f${char(0x202a)}-${char(0x202e)}${char(0x2066)}-${char(0x2069)}]`, "g");

/** True for addresses that point at a person or a public server (not loopback, private or link-local). */
export function isPublicIp(address) {
  if (isIPv4(address)) {
    const [a, b] = address.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    return true;
  }
  if (isIPv6(address)) {
    const lower = address.toLowerCase();
    if (lower === "::1" || lower === "::") return false;
    if (/^fe[89ab]/.test(lower) || /^f[cd]/.test(lower)) return false;
    return true;
  }
  return false;
}

// WordPress's caller lists ("made by ...") shorten includes by removing the content folder:
// include('/themes/example/page.php'). Putting "wp-content" back lets them be read like any other path.
const SHORT_INCLUDE = /\b((?:include|require)(?:_once)?\(')\/(plugins|mu-plugins|themes)\//g;

/** Relative WordPress paths and placeholders in place of personal or secret-looking values. */
export function cleanText(text) {
  let out = text
    .replace(INVISIBLE, "")
    .replace(WINDOWS_PATH, (path) => path.replace(/\\/g, "/"))
    .replace(SHORT_INCLUDE, "$1wp-content/$2/");
  for (const [pattern, replacement] of PATH_RULES) out = out.replace(pattern, replacement);
  out = out
    .replace(WP_TAGS, "")
    .replace(URL, (_, scheme, host, path, query) => `${scheme}://${host}${path}${query ? "?<query>" : ""}`)
    .replace(EMAIL, "<email>")
    .replace(IPV4, (ip) => (isPublicIp(ip) ? "<ip>" : ip))
    .replace(IPV6, (ip) => (isPublicIp(ip) ? "<ip>" : ip));
  return out.replace(/\s+/g, " ").trim();
}

/** cleanText(), plus the values in a database error's query and in "Duplicate entry '...'". */
export function cleanMessage(message, level) {
  let out = cleanText(message);
  if (level === "database") {
    out = out.replace(/Duplicate entry '(?:[^'\\]|\\.)*'/g, "Duplicate entry '<str>'");
    const at = out.indexOf(" for query ");
    if (at !== -1) {
      const madeBy = out.indexOf(" made by ", at);
      const end = madeBy === -1 ? out.length : madeBy;
      const query = out.slice(at, end).replace(SQL_STRING, (value) => `${value[0]}<str>${value[0]}`);
      out = out.slice(0, at) + query + out.slice(end);
    }
  }
  return out;
}

/** A stack frame's file and call, cleaned; string arguments are replaced because they can hold any data. */
export function cleanFrame(frame) {
  const hideStrings = (text) => text.replace(SQL_STRING, (value) => `${value[0]}<str>${value[0]}`);
  const file = frame.file ? cleanText(frame.file) : null;
  const call = frame.call ? cleanText(hideStrings(frame.call)) : null;
  const text = file ? `${file}(${frame.line}): ${call ?? ""}` : cleanText(hideStrings(frame.text));
  return { file, line: frame.line, call, text };
}

// An opening quote never follows a letter, digit or ")", which keeps "doesn't" and "eval()'d" out of it.
const QUOTED = /(?<![\w)])(["'])((?:(?!\1)[^\\]|\\.)*)\1/g;
const IDENTIFIER = /^[\w$\\.:\-/[\]>]{1,60}$/;

/**
 * The part of a cleaned message that stays the same between repeats. Line numbers, numbers, hex values,
 * hashes, UUIDs and quoted values that are not identifiers become placeholders; for database errors the
 * caller list ("made by ...") is dropped because one failing query can be reached from many places.
 */
export function templateOf(message, level) {
  let out = message;
  if (level === "database") out = out.replace(/ made by .*$/, "");
  out = out
    .replace(/ on line \d+/g, " on line <n>")
    .replace(/(\.php):\d+\b/g, "$1:<n>")
    .replace(/(\.php)\(\d+\)/g, "$1(<n>)")
    .replace(/\b0x[0-9a-f]+\b/gi, "<hex>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
    .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{16,}\b/gi, "<hash>")
    .replace(QUOTED, (quoted, mark, body) => (IDENTIFIER.test(body) || body === "<str>" ? quoted : `${mark}<str>${mark}`))
    .replace(/(?<![\w$\\<])\d+(?:\.\d+)*(?![\w>])/g, "<n>")
    // A list of values ("IN (1, 2, 3)", "VALUES ('a', 'b')") becomes its first placeholder, whatever its length.
    .replace(/(<n>|'<str>'|"<str>")(?:\s*,\s*(?:<n>|'<str>'|"<str>"))+/g, "$1");
  return out.replace(/\s+/g, " ").trim();
}
