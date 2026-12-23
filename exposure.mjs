import { CliError } from "./cli.mjs";
import { KINDS } from "./selectors.mjs";

const HOUR_MS = 3_600_000;
const CLOCK_MARGIN_MS = 300_000;
const SHORTER_WINDOWS = [24, 1];
const TOO_MANY_REQUESTS = 429;
const BOUND = "source_bound_refused";
const RECORDED = new Set(["OBSERVED", "MEASURED"]);

const text = (value) => String(value && typeof value === "object" ? value.value : (value ?? ""));
const stateOf = (value) => text(value).replace(/^.*_EXPOSURE_STATE_/, "");

function part(source, fields) {
  if (!source || (RECORDED.has(stateOf(source.state)) && fields.records === undefined)) return { state: "UNAVAILABLE", reason: "not_returned", scopes: [], ids: [], people: 0, records: 0, unattributed: 0 };
  const state = stateOf(source.state);
  const recorded = RECORDED.has(state) && fields.records > 0;
  return {
    state: RECORDED.has(state) && !recorded ? "NOT_OBSERVED" : state,
    reason: text(source.reason),
    scopes: [...(source.missing_scopes ?? []), source.missing_scope].map(text).filter(Boolean),
    ids: recorded ? fields.ids.map(text) : [],
    people: recorded ? Number(fields.people) : 0,
    records: recorded ? Number(fields.records) : 0,
    unattributed: recorded ? Number(fields.unattributed) : 0,
  };
}

const routePart = (route) =>
  part(route, {
    ids: (route?.people ?? []).map((person) => person.person_id),
    people: route?.distinct_people ?? 0,
    records: route?.requests,
    unattributed: route?.unattributed_requests ?? 0,
  });

const populationPart = (observation) =>
  part(observation, {
    ids: observation?.population?.person_ids ?? [],
    people: observation?.population?.distinct_people ?? 0,
    records: observation?.population?.observations,
    unattributed: observation?.population?.unattributed_observations ?? 0,
  });

const READERS = {
  routes: (data, index) => ({ route: routePart(data.routes?.routes?.[index]) }),
  events: (data, index) => ({ event: populationPart(data.event_exposure?.events?.[index]?.observation) }),
  properties: (data, index) => ({ property: populationPart(data.event_exposure?.properties?.[index]?.observation) }),
  flags: (data, index) => ({ flag: populationPart(data.event_exposure?.flags?.[index]?.observation) }),
  files: (data, index) => ({
    file_logs: populationPart(data.files?.[index]?.logs),
    file_errors: populationPart(data.files?.[index]?.errors),
  }),
};

const LABELS = {
  routes: (item) => [item.method?.toUpperCase(), item.route, item.service && `(${item.service})`].filter(Boolean).join(" "),
  events: (item) => item,
  properties: (item) => [item.event, item.property].filter(Boolean).join(":"),
  flags: (item) => item,
  files: (item) => [item.file, item.function].filter(Boolean).join(" "),
};

export const isRead = (source) => source.state === "OBSERVED" || source.state === "MEASURED" || source.state === "NOT_OBSERVED";

function readAccounts(enrichments, recorded) {
  const result = { state: "MEASURED", importantState: "MEASURED", importantScope: "", keys: new Set(), important: new Set() };
  for (const { kind, index } of recorded) {
    const accounts = enrichments.find((item) => text(item.kind) === kind && item.input_index === index)?.accounts;
    const listed = Number(accounts?.distinct_accounts ?? 0) === accounts?.accounts?.length;
    const state = !accounts || (text(accounts.state) === "MEASURED" && !listed) ? "UNAVAILABLE" : text(accounts.state);
    if (state !== "MEASURED") return { ...result, state, importantState: state };
    if (text(accounts.financial_state) !== "MEASURED") {
      result.importantState = text(accounts.financial_state);
      result.importantScope = text(accounts.financial_missing_scopes?.[0]);
    }
    for (const account of accounts.accounts) {
      const key = JSON.stringify([text(account.type), text(account.key)]);
      result.keys.add(key);
      if (account.declaration?.important === true) result.important.add(key);
    }
  }
  return result;
}

export function summarise(data, picked) {
  const surfaces = KINDS.flatMap((kind) =>
    (picked[kind] ?? []).map((item, index) => {
      const sources = READERS[kind](data, index);
      const parts = Object.values(sources);
      const ids = new Set(parts.flatMap((source) => source.ids));
      return {
        kind,
        label: LABELS[kind](item),
        sources: Object.entries(sources).map(([name, source]) => ({ ...source, kind: name, index })),
        status: ids.size || parts.some((source) => source.records) ? "recorded" : parts.every(isRead) ? "not recorded" : "not read",
        ids,
        records: parts.reduce((sum, source) => sum + source.records, 0),
      };
    }),
  );
  const sources = surfaces.flatMap((surface) => surface.sources);
  const recorded = sources.filter((source) => source.records > 0);
  return {
    surfaces,
    people: new Set(surfaces.flatMap((surface) => [...surface.ids])),
    anyRead: sources.some(isRead),
    complete: sources.every((source) => isRead(source) && source.ids.length === source.people),
    unread: sources.filter((source) => !isRead(source)),
    unattributed: recorded.some((source) => source.unattributed > 0),
    accounts: readAccounts(data.enrichments ?? [], recorded),
  };
}

const boundRefused = (error) => error instanceof CliError && error.status === TOO_MANY_REQUESTS && /change exposure/i.test(error.message);

export async function readExposure(cli, { environment, hours, picked }) {
  const end = new Date(Math.floor((Date.now() - CLOCK_MARGIN_MS) / 60_000) * 60_000);
  let longest;
  let refusal;
  for (const window of [hours, ...SHORTER_WINDOWS.filter((shorter) => shorter < hours)]) {
    const start = new Date(end.getTime() - window * HOUR_MS);
    const at = (date) => date.toISOString().replace(".000Z", "Z");
    try {
      const reply = await cli.json(
        ["change", "exposure", "--request-timeout", "45s", "--environment", environment, "--start", at(start), "--end", at(end), "--from-file", "-"],
        JSON.stringify(picked),
      );
      const result = { ...summarise(reply.data, picked), window, start, end, requested: hours };
      longest ??= result;
      if (!result.unread.some((source) => source.reason === BOUND)) return result;
    } catch (error) {
      if (!boundRefused(error)) {
        if (longest) return longest;
        throw error;
      }
      refusal = error;
    }
  }
  if (longest) return longest;
  throw refusal;
}
