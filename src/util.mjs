import { execFile } from "node:child_process";

const MAX_OUTPUT = 60_000;

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Runs a program to completion. Never rejects: failures come back as `{ ok: false, out }`. */
export function run(file, args, timeoutMs) {
  return new Promise(resolve => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 << 20 }, (err, stdout, stderr) => {
      const out = `${stdout ?? ""}${stderr ?? ""}`.trim();
      if (!err) return resolve({ ok: true, code: 0, out });
      resolve({ ok: false, code: typeof err.code === "number" ? err.code : -1, timedOut: Boolean(err.killed), out: out || err.message });
    });
  });
}

/** Keeps the head and tail of long output so tool results stay a manageable size. */
export function clip(s, max = MAX_OUTPUT) {
  if (s.length <= max) return s;
  const head = Math.floor(max / 3);
  return `${s.slice(0, head)}\n\n... [${s.length - max} characters omitted] ...\n\n${s.slice(s.length - (max - head))}`;
}

export const text = s => ({ content: [{ type: "text", text: s }] });
export const image = (data, mimeType) => ({ content: [{ type: "image", data, mimeType }] });

/** 20261207-093000 */
export const timestamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
