import { isRead } from "./exposure.mjs";
import { count, KINDS } from "./selectors.mjs";

const MAX_ROWS = 60;
const MAX_LABEL = 120;
const NAMES = {
  routes: ["Routes", "requests"],
  events: ["Events", "events"],
  properties: ["Properties", "events with it"],
  flags: ["Flags", "exposures"],
  files: ["Code files", "logs and errors"],
};
const SOURCES = { route: "Routes", event: "Events", property: "Properties", flag: "Flags", file_logs: "Logs by code file", file_errors: "Errors by code file" };

const plain = (value) => String(value).replaceAll(/[\p{Cc}\p{Cf}<>@`|[\]\\*_]/gu, " ").trim();
const number = (value) => value.toLocaleString("en-US");
const plural = (value, one, many) => `${number(value)} ${value === 1 ? one : many}`;
const minute = (date) => `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;

function code(value) {
  const clean = String(value).replaceAll(/[\p{Cc}\p{Cf}`]/gu, " ").trim();
  const short = clean.length > MAX_LABEL ? `${clean.slice(0, MAX_LABEL)}…` : clean;
  return `\`${short.replaceAll("|", "\\|")}\``;
}

function windowName(hours) {
  if (hours % 24 === 0 && hours > 24) return `${hours / 24} days`;
  return plural(hours, "hour", "hours");
}

const HIDDEN = "This repository is public, so how many people, accounts and records there were is left out. Set `public-counts: true` on the action to show it here.";

const REASONS = {
  source_bound_refused: "did not fit in one exact read. Set `window-hours` lower",
  identity_boundary_unavailable: "could not be matched to confirmed people. Run the job again in a few minutes",
  requested_history_unavailable: "are not kept for the whole window. Set `window-hours` lower",
};

function unreadLine(kind, source, amount) {
  const subject = `${SOURCES[kind]} (${amount})`;
  if (REASONS[source.reason]) return `${subject} ${REASONS[source.reason]}.`;
  if (source.state !== "WITHHELD") return `${subject} could not be read this time.`;
  const scope = source.scopes[0];
  return `${subject} were withheld: ${scope ? `the key has no \`${scope}\`` : "the key has no `agents:content:read`, or the project's content policy refuses them"}.`;
}

function unreadLines(unread) {
  const groups = new Map();
  for (const source of unread) {
    const key = [source.kind, source.state, source.reason, source.scopes[0]].join(" ");
    groups.set(key, { source, amount: (groups.get(key)?.amount ?? 0) + 1 });
  }
  return [...groups.values()].map(({ source, amount }) => unreadLine(source.kind, source, amount));
}

function headline(result, environment, atLeast, counts) {
  const window = `${minute(result.start)} to ${minute(result.end)}`;
  const where = `in ${code(environment)} from ${window}`;
  if (!counts && !result.anyRead) return `The recorded activity on what this pull request changes could not be read, ${where}.`;
  if (!counts) return `Anectico read the recorded activity on what this pull request changes, ${where}. ${HIDDEN}`;
  const people = result.people.size;
  if (!result.anyRead) return `The people this pull request touches could not be counted ${where}.`;
  if (!people) {
    const named = result.surfaces.some((surface) => surface.records) ? "Activity was recorded, but none of it names a person," : "Nobody was recorded";
    return `${named} on the parts of this change that could be read, ${where}. That does not mean they are unused.`;
  }
  const { accounts } = result;
  let reach = `${atLeast ? "At least " : ""}**${plural(people, "person", "people")}**`;
  if (accounts.state === "MEASURED") {
    reach += ` and **${plural(accounts.keys.size, "account", "accounts")}**`;
    if (accounts.importantState === "MEASURED") reach += ` (${number(accounts.important.size)} marked important)`;
  }
  return `${reach} ${people === 1 && accounts.state !== "MEASURED" ? "was" : "were"} recorded on what this pull request changes, ${where}.`;
}

function kindTable(surfaces, counts) {
  const rows = KINDS.flatMap((kind) => {
    const own = surfaces.filter((surface) => surface.kind === kind);
    if (!own.length) return [];
    const amount = (status) => own.filter((surface) => surface.status === status).length;
    const people = new Set(own.flatMap((surface) => [...surface.ids])).size;
    const gap = own.some((surface) => surface.sources.some((source) => !isRead(source)));
    const shown = gap ? (people ? `at least ${number(people)}` : "not read") : number(people);
    return [`| ${NAMES[kind][0]} | ${own.length} | ${amount("recorded")} | ${amount("not recorded")} | ${amount("not read")} | ${shown} |`];
  });
  const table = ["| Checked | Total | Recorded | Not recorded | Not read | People |", "| --- | ---: | ---: | ---: | ---: | ---: |", ...rows];
  return (counts ? table : table.map((row) => row.replace(/[^|]*\|$/, ""))).join("\n");
}

function surfaceTable(surfaces, counts) {
  const sorted = counts ? surfaces.toSorted((a, b) => b.ids.size - a.ids.size || b.records - a.records) : surfaces;
  const rows = sorted.slice(0, MAX_ROWS).map((surface) => {
    if (!counts) return `| ${code(surface.label)} | ${surface.status} |`;
    const people = surface.status === "recorded" ? number(surface.ids.size) : surface.status;
    const records = surface.records ? `${number(surface.records)} ${NAMES[surface.kind][1]}` : "";
    return `| ${code(surface.label)} | ${people} | ${records} |`;
  });
  const rest = sorted.length > MAX_ROWS ? `\n\n${sorted.length - MAX_ROWS} more are not listed.` : "";
  const header = counts ? "| Surface | People | Records |\n| --- | ---: | ---: |" : "| Surface | Past activity |\n| --- | --- |";
  const overlap = counts ? "One person can be on several rows, so do not add the rows up.\n\n" : "";
  return `<details>\n<summary>Each surface</summary>\n\n${header}\n${rows.join("\n")}${rest}\n\n${overlap}</details>`;
}

export function renderReport({ name, environment, sha, result, gaps, limited, counts }) {
  const title = `### Who this change reaches${name ? `: ${plain(name)}` : ""}`;
  const measured = `Measured for commit ${code(sha.slice(0, 7))}.`;
  if (!result) {
    return [title, "No changed file, change map rule or selector names something Anectico can read, so nobody was counted.", ...gaps.map((gap) => `- ${plain(gap)}`), measured].join("\n\n");
  }
  const notes = gaps.map(plain);
  if (result.window < result.requested) {
    const reason = counts ? " hold more activity than one exact read can count, so this covers" : " could not be read in one exact read, so this covers";
    notes.unshift(`The last ${windowName(result.requested)}${reason} the last ${windowName(result.window)}.`);
  }
  notes.push(...unreadLines(result.unread));
  if (counts && result.people.size) {
    if (result.accounts.state !== "MEASURED") {
      notes.push(result.accounts.state === "WITHHELD" ? "Accounts were withheld: the key has no `groups:read`, or a policy refuses them." : "Accounts could not be read this time.");
    } else if (result.accounts.importantState !== "MEASURED") {
      const { importantScope } = result.accounts;
      notes.push(`Which accounts are marked important was not read${importantScope ? `: the key has no ${code(importantScope)}` : " this time, or a policy refuses it"}.`);
    }
  }
  if (counts && result.unattributed) notes.push("Some of the activity names no person, so the people behind it are not counted.");
  if (result.surfaces.some((surface) => surface.kind === "files")) notes.push("A code file is seen only through logs and errors that name it. A run that left neither is not seen.");
  const sections = [title, headline(result, environment, limited || !result.complete, counts), kindTable(result.surfaces, counts), surfaceTable(result.surfaces, counts)];
  if (notes.length) sections.push(`**Not read or not counted**\n\n${notes.map((note) => `- ${note}`).join("\n")}`);
  sections.push(`${measured} This is recorded past activity. It does not predict who the change will reach once it ships.`);
  return sections.join("\n\n");
}

export const releaseLine = ({ release, registered, uploaded, found }) =>
  `**Release ${code(release)}**: ${registered ? "registered" : "not registered"}${found === undefined ? "" : `, ${uploaded} of ${count(found, "source map")} uploaded`}.`;
