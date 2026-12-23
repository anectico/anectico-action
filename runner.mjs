import { appendFileSync, readFileSync } from "node:fs";

const escapeCommand = (value) => String(value).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

const append = (variable, value) => {
  if (process.env[variable]) appendFileSync(process.env[variable], `${value}\n`);
};

export const input = (name) => (process.env[`INPUT_${name.toUpperCase()}`] ?? "").trim();
export const notice = (message) => console.log(`::notice title=Anectico::${escapeCommand(message)}`);
export const warning = (message) => console.log(`::warning title=Anectico::${escapeCommand(message)}`);
export const mask = (value) => value && console.log(`::add-mask::${escapeCommand(value)}`);
export const output = (name, value) => append("GITHUB_OUTPUT", `${name}=${String(value ?? "").replaceAll(/[\r\n]/g, " ")}`);
export const summary = (markdown) => append("GITHUB_STEP_SUMMARY", markdown);

export function readEvent() {
  const path = process.env.GITHUB_EVENT_PATH;
  return path ? JSON.parse(readFileSync(path, "utf8")) : {};
}
