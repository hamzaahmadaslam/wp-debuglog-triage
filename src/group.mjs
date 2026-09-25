// Groups a log's entries: one group per repeated message, with how often and when it was seen and which part of
// the site it comes from. Entries arrive one at a time, so memory grows with the number of groups, not the log.
import { cleanFrame, cleanMessage, templateOf } from "./clean.mjs";
import { EntryParser, readEntries } from "./parse.mjs";
import { guessOwners, primaryPath, sourceOf } from "./source.mjs";

export const MAX_GROUPS = 20_000; // distinct messages kept; later new ones are only counted
const MAX_STACK = 8; // stack frames kept per group
const MAX_MESSAGE = 1000; // characters kept of a group's message
const MAX_SOURCE_LINES = 12; // source line numbers listed per group
const CACHE_SIZE = 5000; // raw messages whose cleaned form is remembered

export function createGrouper() {
  const groups = new Map();
  const cache = new Map();
  const stats = { entries: 0, first: null, last: null, zoneAssumed: 0, overflow: 0, lines: 0, skipped: 0 };

  function cleaned(entry) {
    const cacheKey = `${entry.level}\n${entry.message}`;
    let hit = cache.get(cacheKey);
    if (!hit) {
      const message = cleanMessage(entry.message, entry.level).slice(0, MAX_MESSAGE);
      hit = { message, template: templateOf(message, entry.level), at: primaryPath(message) };
      if (cache.size >= CACHE_SIZE) cache.clear();
      cache.set(cacheKey, hit);
    }
    return hit;
  }

  function add(entry) {
    stats.entries++;
    if (entry.zoneAssumed) stats.zoneAssumed++;
    if (entry.time !== null) {
      if (stats.first === null || entry.time < stats.first) stats.first = entry.time;
      if (stats.last === null || entry.time > stats.last) stats.last = entry.time;
    }
    const { message, template, at } = cleaned(entry);
    const key = `${entry.level}\n${template}`;
    let group = groups.get(key);
    if (!group) {
      if (groups.size >= MAX_GROUPS) {
        stats.overflow++;
        return;
      }
      const frames = entry.frames.some((f) => f.xdebug) ? [...entry.frames].reverse() : entry.frames;
      const stack = frames.map(cleanFrame);
      group = {
        id: null,
        key,
        level: entry.level,
        label: entry.label,
        template,
        message,
        stack: stack.slice(0, MAX_STACK),
        stackDepth: entry.frameCount,
        source: sourceOf(message, stack, entry.level),
        count: 0,
        first: null,
        last: null,
        sourceLines: new Set(),
        firstLogLine: entry.line,
      };
      groups.set(key, group);
    }
    group.count++;
    if (entry.time !== null) {
      if (group.first === null || entry.time < group.first) group.first = entry.time;
      if (group.last === null || entry.time > group.last) group.last = entry.time;
    }
    if (at?.line != null && at.path === group.source.file && group.sourceLines.size < MAX_SOURCE_LINES) {
      group.sourceLines.add(at.line);
    }
  }

  function finish() {
    const list = [...groups.values()];
    const width = Math.max(2, String(list.length).length);
    list.forEach((group, i) => {
      group.id = `g${String(i + 1).padStart(width, "0")}`;
      group.sourceLines = [...group.sourceLines].sort((a, b) => a - b);
      if (!group.sourceLines.length && group.source.line != null) group.sourceLines = [group.source.line];
    });
    guessOwners(list);
    return { groups: list, stats };
  }

  return { add, finish, stats };
}

/** Reads a log (a path, or a stream such as standard input) and returns its groups in order of first appearance. */
export async function groupLog(input) {
  const parser = new EntryParser();
  const grouper = createGrouper();
  for await (const entry of readEntries(input, parser)) grouper.add(entry);
  grouper.stats.lines = parser.lineNo;
  grouper.stats.skipped = parser.skipped;
  return grouper.finish();
}
