import { createHash } from "node:crypto";

import { Cli } from "./cli.mjs";
import { readExposure } from "./exposure.mjs";
import { GitHub } from "./github.mjs";
import { registerRelease, uploadSourceMaps } from "./release.mjs";
import { releaseLine, renderReport } from "./report.mjs";
import { input, mask, notice, output, readEvent, summary, warning } from "./runner.mjs";
import { selectSurfaces } from "./selectors.mjs";

const MAX_WINDOW_HOURS = 168;

let failed = false;
const fail = (message) => {
  failed = true;
  warning(message);
  summary(`Anectico: ${message}`);
};

const isFork = (pull) => Boolean(pull) && pull.head?.repo?.full_name !== pull.base?.repo?.full_name;

function isPublic({ repository }) {
  const hidden = ["private", "internal"].includes(repository?.visibility) || (repository?.visibility === undefined && repository?.private === true);
  return !hidden;
}

function skipReason(event, apiKey) {
  if (process.env.GITHUB_EVENT_NAME === "pull_request_target") {
    return "this action does not run on pull_request_target, because that event gives secrets to a pull request from a fork; use pull_request";
  }
  if (!apiKey && isFork(event.pull_request)) return "GitHub gives no secrets to a pull request from a fork, so nothing was read";
  if (!apiKey) return "api-key is empty, so nothing was read or uploaded";
  if (!input("release") && !(event.pull_request && input("environment"))) {
    return "nothing to do: set release, or run on pull_request with environment";
  }
  return "";
}

async function publishRelease(cli, event) {
  const release = input("release");
  const directory = input("source-maps");
  const state = { release, registered: false };
  if (directory) {
    try {
      const { problems, ...counts } = await uploadSourceMaps(cli, { directory, release, dist: input("dist") });
      Object.assign(state, counts);
      problems.forEach(fail);
    } catch (error) {
      fail(`source maps were not uploaded: ${error.message}`);
    }
    output("source-maps-uploaded", state.uploaded ?? 0);
  }
  try {
    await registerRelease(cli, { release, deployAt: input("deploy-at"), event });
    state.registered = true;
  } catch (error) {
    fail(`the release was not registered: ${error.message}`);
  }
  summary(releaseLine(state));
}

async function reportReach(cli, event) {
  const pull = event.pull_request;
  const environment = input("environment");
  const hours = Number(input("window-hours") || MAX_WINDOW_HOURS);
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_WINDOW_HOURS) throw new Error("window-hours must be a whole number from 1 to 168");
  const github = new GitHub(input("github-token"));
  const { picked, gaps, limited } = selectSurfaces({
    changed: await github.changedFiles(pull.number),
    total: pull.changed_files ?? 0,
    root: input("root"),
    changeMap: input("change-map"),
    selectors: input("selectors"),
  });
  const result = Object.keys(picked).length ? await readExposure(cli, { environment, hours, picked }) : null;
  const counts = !isPublic(event) || input("public-counts") === "true";
  const report = renderReport({ name: input("name"), environment, sha: pull.head.sha, result, gaps, limited, counts });
  summary(report);
  if (result?.anyRead) {
    output("people", result.people.size);
    if (result.accounts.state === "MEASURED") output("accounts", result.accounts.keys.size);
    if (result.accounts.importantState === "MEASURED") output("important-accounts", result.accounts.important.size);
  }
  output("complete", Boolean(result?.complete && !limited));
  if (input("comment") !== "false") {
    const id = createHash("sha256").update(JSON.stringify([input("project"), environment, input("name")])).digest("hex").slice(0, 16);
    const marker = `<!-- anectico-change-exposure:${id} -->`;
    await github.putComment(pull.number, marker, `${marker}\n${report}`, result !== null);
  }
}

async function run() {
  const event = readEvent();
  const apiKey = input("api-key");
  mask(apiKey);
  const reason = skipReason(event, apiKey);
  if (reason) {
    notice(reason);
    summary(`Anectico: ${reason}.`);
    return output("status", "skipped");
  }
  const cli = new Cli({ apiKey, project: input("project") });
  try {
    await cli.prepare(input("cli-version"));
    if (input("release")) await publishRelease(cli, event);
    if (event.pull_request && input("environment")) {
      await reportReach(cli, event).catch((error) => fail(`who this change reaches was not reported: ${error.message}`));
    }
  } finally {
    cli.close();
  }
  output("status", failed ? "failed" : "ok");
}

await run().catch((error) => {
  fail(error.message);
  output("status", "failed");
});
process.exitCode = failed && input("fail-on-error") === "true" ? 1 : 0;
