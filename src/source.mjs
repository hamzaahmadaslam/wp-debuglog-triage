// Works out which part of a WordPress site a message comes from, using the file paths in the cleaned message
// and its stack trace: WordPress core, a plugin, a must-use plugin, a theme, a drop-in, a PHP file in uploads
// (which should never run), wp-config.php, or another file.

// A relative path from cleanText(), optionally followed by a line: "file.php:12", "on line 12", "file.php(12)".
const PATH = /(?<![\w./@+~%-])((?:\.\.\.\/)?(?:[\w.@+~%-]+\/)*[\w.@+~%-]+\.php)(?:\((\d+)\) : eval\(\)'d code)?(?::(\d+)| on line (\d+)|\((\d+)\))?/g;
const OUTPUT_STARTED = /output started at ((?:[\w.@+~%-]+\/)*[\w.@+~%-]+\.php)(?::(\d+))?/;
// Notices that WordPress core raises about someone else's code (_doing_it_wrong(), _deprecated_function() and
// friends). The file in the message is core's; the caller is not in the log.
const CORE_NOTICE = /was called incorrectly|deprecated since version/i;
const TEXT_DOMAIN = /Translation loading for the ([\w-]+) domain/;
const OWNED = new Set(["plugin", "mu-plugin", "theme", "drop-in", "uploads"]);

/** Which part of WordPress a relative path belongs to. */
export function attributeFile(path) {
  const file = path;
  let m;
  if ((m = /^(?:wp-content|app)\/plugins\/([^/]+)\//.exec(path))) return { type: "plugin", slug: m[1], file };
  if ((m = /^(?:wp-content|app)\/plugins\/([^/]+)\.php$/.exec(path))) return { type: "plugin", slug: m[1], file };
  if ((m = /^(?:wp-content|app)\/mu-plugins\/([^/]+?)(?:\.php)?(?:\/|$)/.exec(path))) return { type: "mu-plugin", slug: m[1], file };
  if ((m = /^(?:wp-content|app)\/themes\/([^/]+)\//.exec(path))) return { type: "theme", slug: m[1], file };
  if (/^(?:wp-content|app)\/uploads\//.test(path)) return { type: "uploads", slug: null, file };
  if ((m = /^wp-content\/([^/]+\.php)$/.exec(path))) return { type: "drop-in", slug: m[1], file };
  if ((m = /^wp-content\/([^/]+)\//.exec(path))) return { type: "other", slug: `wp-content/${m[1]}`, file };
  if (/^(?:wp-includes|wp-admin)\//.test(path)) return { type: "core", slug: null, file };
  if (path === "wp-config.php") return { type: "config", slug: null, file };
  if (/^(?:wp-[a-z-]+|index|xmlrpc)\.php$/.test(path)) return { type: "core", slug: null, file };
  return { type: "other", slug: null, file };
}

/** Every path in a cleaned message, in order, with the line number after it when there is one. */
export function findPaths(message) {
  // For eval()'d code, m[2] is the line of the file that called eval(); the later number is inside the eval'd text.
  return [...message.matchAll(PATH)].map((m) => ({
    path: m[1],
    line: Number(m[2] ?? m[3] ?? m[4] ?? m[5]) || null,
    hasLine: Boolean(m[2] || m[3] || m[4] || m[5]),
  }));
}

/**
 * The path that best names the code responsible: the "output started at" file for "headers already sent",
 * otherwise the last path with a line number (PHP puts the error location at the end of the message).
 */
export function primaryPath(message) {
  const started = OUTPUT_STARTED.exec(message);
  if (started) return { path: started[1], line: started[2] ? Number(started[2]) : null, via: "output started at" };
  const paths = findPaths(message);
  if (!paths.length) return null;
  const located = paths.filter((p) => p.hasLine);
  const pick = (located.length ? located : paths).at(-1);
  return { path: pick.path, line: pick.line, via: "path" };
}

const UNKNOWN = { type: "unknown", slug: null, file: null, line: null, via: null };

// A database error has no location of its own. Its caller list can include the plugin or theme file that ran the
// query; the innermost one (last in the list) is the closest to it. Core files in the list say nothing.
function callerSource(message) {
  const madeBy = / made by (.*)$/.exec(message);
  if (!madeBy) return { ...UNKNOWN };
  const owned = findPaths(madeBy[1])
    .map((p) => attributeFile(p.path))
    .filter((s) => OWNED.has(s.type));
  return owned.length ? { ...owned.at(-1), line: null, via: "caller list" } : { ...UNKNOWN };
}

/**
 * The source of one cleaned message. When the message points at core or at no file, the first stack frame in a
 * plugin, theme, drop-in or uploads file names the code that called it.
 */
export function sourceOf(message, frames = [], level = null) {
  if (level === "database") return callerSource(message);
  const primary = primaryPath(message);
  let source = primary ? { ...attributeFile(primary.path), line: primary.line, via: primary.via } : { ...UNKNOWN };
  if (!OWNED.has(source.type) && source.type !== "config") {
    const frame = frames.find((f) => f.file && OWNED.has(attributeFile(f.file).type));
    if (frame) return { ...attributeFile(frame.file), line: frame.line, via: "stack trace" };
  }
  if (source.type === "core" && CORE_NOTICE.test(message)) {
    source = { ...source, via: "core notice" };
    const domain = TEXT_DOMAIN.exec(message);
    if (domain) source.textDomain = domain[1];
  }
  return source;
}

// Names a message offers when it has no path: the callers of a failing query (innermost last in WordPress's
// "made by" list) or the prefix of a custom log line ("example-importer: ...").
function namesIn(group) {
  if (group.level === "database") {
    const madeBy = / made by (.*)$/.exec(group.message);
    if (!madeBy) return [];
    return madeBy[1]
      .split(", ")
      .reverse()
      .map((call) => call.split(/->|::|\(/)[0].trim())
      .filter(Boolean)
      .map((name) => ({ name, via: "function name" }));
  }
  if (group.level === "log") {
    const prefix = /^\[?([A-Za-z][\w-]*)\]?:? /.exec(group.message);
    return prefix ? [{ name: prefix[1], via: "line prefix" }] : [];
  }
  return [];
}

/**
 * For groups without a file path, guesses the plugin or theme from a function name or line prefix that
 * matches the slug of a plugin or theme seen elsewhere in the same log. Guesses are marked as such.
 */
export function guessOwners(groups) {
  const known = new Map();
  for (const group of groups) {
    const { type, slug } = group.source;
    if ((type === "plugin" || type === "mu-plugin" || type === "theme") && slug) known.set(slug.toLowerCase(), { type, slug });
  }
  if (!known.size) return;
  for (const group of groups) {
    if (group.source.type !== "unknown") continue;
    for (const { name, via } of namesIn(group)) {
      const normal = name.toLowerCase().replace(/_/g, "-");
      let best = null;
      for (const [slug, owner] of known) {
        if ((normal === slug || normal.startsWith(`${slug}-`)) && (!best || slug.length > best.slug.length)) best = owner;
      }
      if (best) {
        group.source = { type: best.type, slug: best.slug, file: null, line: null, via };
        break;
      }
    }
  }
}

/** A short phrase for the report and for the state sent to Jev. */
export function describeSource(source) {
  const base = {
    plugin: `plugin ${source.slug}`,
    "mu-plugin": `must-use plugin ${source.slug}`,
    theme: `theme ${source.slug}`,
    "drop-in": `drop-in ${source.slug}`,
    uploads: `PHP file in the uploads folder (${source.file})`,
    config: "wp-config.php",
    core: "WordPress core",
    other: source.slug ? `other file in ${source.slug}` : `other file ${source.file ?? ""}`.trim(),
    unknown: "unknown (no file path in the message)",
  }[source.type];
  switch (source.via) {
    case "stack trace":
      return `${base} (from the stack trace)`;
    case "caller list":
      return `${base} (from the list of callers)`;
    case "output started at":
      return `${base} (where output started)`;
    case "function name":
      return `${base} (guessed from a function name)`;
    case "line prefix":
      return `${base} (guessed from the line prefix)`;
    case "core notice":
      return source.textDomain
        ? `${base}, reporting code that uses the text domain ${source.textDomain}`
        : `${base}, reporting a call from code the log does not name`;
    default:
      return base;
  }
}
