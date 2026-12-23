import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { CliError } from "./cli.mjs";

const MAX_MAP_BYTES = 8 << 20;
const PARALLEL_UPLOADS = 4;
const REFUSED_INPUT = 2;

function findMaps(root) {
  const found = [];
  const walk = (directory, prefix) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== "node_modules") walk(join(directory, entry.name), `${prefix}${entry.name}/`);
      else if (entry.isFile() && entry.name.endsWith(".map") && !entry.name.endsWith(".css.map")) {
        found.push({ filename: prefix + entry.name, path: join(directory, entry.name) });
      }
    }
  };
  walk(root, "");
  return found;
}

export async function uploadSourceMaps(cli, { directory, release, dist }) {
  const maps = findMaps(directory);
  const problems = maps.length ? [] : [`no source map was found in ${directory}`];
  const queue = [...maps];
  let uploaded = 0;
  let stopped = null;

  const worker = async () => {
    while (queue.length && !stopped) {
      const map = queue.shift();
      if (statSync(map.path).size > MAX_MAP_BYTES) {
        problems.push(`${map.filename} is over the limit of 8 MiB`);
        continue;
      }
      const body = { release, filename: map.filename, content: readFileSync(map.path, "utf8"), ...(dist && { dist }) };
      try {
        await cli.json(["symbols", "upload-sourcemap", "--file", "-"], JSON.stringify(body));
        uploaded++;
      } catch (error) {
        if (error instanceof CliError && error.exitCode === REFUSED_INPUT) problems.push(`${map.filename} was refused: ${error.message}`);
        else stopped ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_UPLOADS }, worker));
  if (stopped) problems.push(`${maps.length - uploaded} of ${maps.length} source maps were not uploaded: ${stopped.message}`);
  return { uploaded, found: maps.length, problems };
}

export async function registerRelease(cli, { release, deployAt, event }) {
  const env = process.env;
  const fields = {
    commit: event.pull_request?.head?.sha ?? env.GITHUB_SHA,
    ref: env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME,
    author: env.GITHUB_ACTOR,
    url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
    "deploy-at": deployAt,
  };
  const flags = Object.entries(fields).flatMap(([name, value]) => (value ? [`--${name}=${value}`] : []));
  const send = async (confirm) => (await cli.json(["releases", "create", ...flags, ...confirm, "--", release])).structuredContent ?? {};
  const preview = await send([]);
  const answer = preview.outcome === "preview" ? await send([`--confirm-token=${preview.preview?.confirm_token}`]) : preview;
  if (answer.outcome !== "applied") throw new Error(`Anectico answered "${answer.outcome ?? "nothing"}" instead of "applied"`);
}
