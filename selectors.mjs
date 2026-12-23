import { existsSync, readFileSync } from "node:fs";
import { posix } from "node:path";

export const KINDS = ["routes", "events", "properties", "flags", "files"];
const LIMITS = { routes: 50, events: 50, properties: 50, flags: 20, files: 50 };
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|go|py|rs|php|java|kts?|scala|swift|mm?|dart|rb|cs|ex|exs)$/i;

export const count = (number, noun) => `${number} ${noun}${number === 1 ? "" : "s"}`;

function readJson(path, label) {
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`${label} is missing or is not valid JSON`);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must hold one JSON object`);
  return value;
}

function checkSelectors(value, label, extra = []) {
  for (const [name, items] of Object.entries(value)) {
    if (extra.includes(name)) continue;
    if (!KINDS.includes(name)) throw new Error(`${label} has an unknown field "${name}"`);
    if (!Array.isArray(items)) throw new Error(`"${name}" in ${label} must be an array`);
    const type = name === "events" || name === "flags" ? "string" : "object";
    if (items.some((item) => item === null || typeof item !== type)) throw new Error(`"${name}" in ${label} holds an item that is not a ${type}`);
  }
  return value;
}

export function globMatches(glob, path) {
  const source = glob
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map((part) => ({ "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]" })[part] ?? part.replaceAll(/[\\^$.*+?()[\]{}|]/g, "\\$&"))
    .join("");
  return new RegExp(`^${source}$`).test(path);
}

function readChangeMap(path) {
  if (!existsSync(path)) return null;
  const label = "the change map";
  const { rules } = readJson(path, label);
  if (!Array.isArray(rules)) throw new Error(`${label} needs an array "rules"`);
  for (const rule of rules) {
    if (!Array.isArray(rule?.paths) || !rule.paths.every((glob) => typeof glob === "string")) {
      throw new Error(`every rule in ${label} needs an array "paths" of path patterns`);
    }
    checkSelectors(rule, label, ["paths", "note"]);
  }
  return rules;
}

const normalizePath = (path) => posix.normalize(String(path)).replace(/^\/+/, "");

function identity(kind, item) {
  if (kind === "routes") {
    const route = String(item.route).replaceAll(/(?<=\/)(?:\{[^/]*\}|:[^/]+|<[^/]*>)(?=\/|$)/g, "{}").replace(/(?<=.)\/$/, "");
    return JSON.stringify([item.service, item.method?.toUpperCase(), route]);
  }
  if (kind === "properties") return JSON.stringify([item.event, item.property]);
  if (kind === "files") return JSON.stringify([normalizePath(item.file), item.function]);
  return JSON.stringify(item);
}

function recordedPath(path, root) {
  const relative = path.slice(root.length);
  return relative.includes("/") ? relative : path;
}

export function selectSurfaces({ changed, total, root, changeMap, selectors }) {
  const chosen = Object.fromEntries(KINDS.map((kind) => [kind, new Map()]));
  const gaps = [];
  let limited = false;
  const add = (source) => {
    for (const kind of KINDS) {
      for (const item of source[kind] ?? []) {
        const key = identity(kind, item);
        if (!chosen[kind].has(key)) chosen[kind].set(key, item);
      }
    }
  };

  const prefix = root ? `${normalizePath(root).replace(/\/$/, "")}/` : "";
  const code = changed.filter((file) => CODE.test(file.filename) || CODE.test(file.previous_filename ?? ""));
  const inRoot = code.filter((file) => (file.previous_filename ?? file.filename).startsWith(prefix));
  const past = inRoot.filter((file) => file.status !== "added" && file.status !== "copied");

  const mapped = new Set();
  try {
    const rules = readChangeMap(changeMap);
    for (const rule of rules ?? []) {
      const hits = changed.filter((file) => rule.paths.some((glob) => [file.filename, file.previous_filename].some((path) => path && globMatches(glob, path))));
      if (hits.length) add(rule);
      hits.forEach((file) => mapped.add(file));
    }
    const unmapped = inRoot.filter((file) => !mapped.has(file)).length;
    if (rules === null && !selectors) gaps.push("Routes, events, properties and flags were not checked: the repository has no change map.");
    else if (unmapped && rules !== null) gaps.push(`${count(unmapped, "changed code file")} matched no rule in the change map, so the routes, events and flags behind ${unmapped === 1 ? "it" : "them"} may be missing here.`);
  } catch (error) {
    gaps.push(`Routes, events, properties and flags from the change map were not checked: ${error.message}.`);
    limited = true;
  }
  if (selectors) {
    try {
      add(checkSelectors(readJson(selectors, "the selectors file"), "the selectors file"));
    } catch (error) {
      gaps.push(`The selectors file was not used: ${error.message}.`);
      limited = true;
    }
  }
  add({ files: past.toSorted((a, b) => b.changes - a.changes).map((file) => ({ file: recordedPath(file.previous_filename ?? file.filename, prefix) })) });

  if (inRoot.length > past.length) gaps.push(`${count(inRoot.length - past.length, "new code file")} ${inRoot.length - past.length === 1 ? "has" : "have"} no past activity to read.`);
  if (total > changed.length) {
    gaps.push(`GitHub listed ${changed.length} of ${total} changed files; the others were not checked.`);
    limited = true;
  }
  const picked = {};
  for (const kind of KINDS) {
    const items = [...chosen[kind].values()];
    if (items.length > LIMITS[kind]) {
      gaps.push(`${items.length - LIMITS[kind]} of ${items.length} ${kind} were not checked: one read takes at most ${LIMITS[kind]}.`);
      limited = true;
    }
    if (items.length) picked[kind] = items.slice(0, LIMITS[kind]);
  }
  return { picked, gaps, limited };
}
