import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const INSTALL_BASE = "https://get.anectico.com/cli";
const CALL_TIMEOUT_MS = 60_000;
const INSTALL_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 64 << 20;

function execute(command, args, env, timeout, stdin = "") {
  return new Promise((resolve) => {
    const child = execFile(command, args, { env, timeout, killSignal: "SIGKILL", maxBuffer: MAX_OUTPUT_BYTES }, (error, stdout, stderr) => {
      const code = typeof error?.code === "number" ? error.code : -1;
      resolve({ code: error ? code : 0, timedOut: Boolean(error?.killed), stdout, stderr });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
  });
}

function publicEnvironment() {
  const secret = /^(INPUT_|ACTIONS_|GITHUB_TOKEN$|GH_TOKEN$|ANECTICO_API_KEY$)/i;
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !secret.test(name)));
}

export class CliError extends Error {
  constructor(result) {
    let body = {};
    try {
      body = JSON.parse(result.stderr.slice(result.stderr.indexOf("{"), result.stderr.lastIndexOf("}") + 1));
    } catch {
      body = {};
    }
    super(result.timedOut ? "Anectico did not answer in time" : (body.message ?? (result.stderr.trim() || "the Anectico CLI failed")));
    this.exitCode = result.code;
    this.status = body.status ?? 0;
  }
}

export class Cli {
  constructor({ apiKey, project }) {
    this.work = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), "anectico-"));
    this.env = {
      ...publicEnvironment(),
      ANECTICO_API_KEY: apiKey,
      ANECTICO_PROJECT: project,
      ANECTICO_CONFIG_DIR: join(this.work, "config"),
    };
    this.command = "anectico";
  }

  async prepare(version) {
    const wanted = version.replace(/^v/, "");
    const present = await execute(this.command, ["version", "--output", "json"], publicEnvironment(), CALL_TIMEOUT_MS);
    if (present.code === 0 && (!wanted || JSON.parse(present.stdout).version?.replace(/^v/, "") === wanted)) return;
    if (process.platform === "win32") {
      throw new Error("the Anectico CLI installs itself on Linux and macOS runners only; put anectico.exe on PATH first");
    }
    const base = process.env.ANECTICO_INSTALL_BASE_URL || INSTALL_BASE;
    const response = await fetch(`${base}/install.sh`, { redirect: "error", signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`the Anectico CLI installer answered HTTP ${response.status}`);
    const script = join(this.work, "install.sh");
    writeFileSync(script, await response.text(), { mode: 0o600 });
    const directory = join(this.work, "bin");
    const installed = await execute(
      "sh",
      wanted ? [script, "--version", wanted] : [script],
      { ...publicEnvironment(), ANECTICO_INSTALL_DIR: directory },
      INSTALL_TIMEOUT_MS,
    );
    if (installed.code !== 0) throw new Error(`the Anectico CLI could not be installed: ${installed.stderr.trim()}`);
    this.command = join(directory, "anectico");
    this.env.PATH = `${directory}${delimiter}${this.env.PATH ?? ""}`;
  }

  async json(args, stdin) {
    const result = await execute(this.command, [...args.slice(0, 2), "--output", "json", ...args.slice(2)], this.env, CALL_TIMEOUT_MS, stdin);
    if (result.code !== 0) throw new CliError(result);
    return JSON.parse(result.stdout);
  }

  close() {
    rmSync(this.work, { recursive: true, force: true });
  }
}
