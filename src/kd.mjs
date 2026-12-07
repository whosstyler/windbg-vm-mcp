// kd.exe sessions: at most one "live" session (KDNET to the running VM) and one "dump" session.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { config } from "./config.mjs";
import { clip, run, sleep } from "./util.mjs";

export const SESSION_KINDS = ["live", "dump"];

const PROMPT_AT_END = /(?:^|\n)(?:\d+: )?kd> $/;
const TRAILING_PROMPT = /(?:\d+: )?kd> $/;
const RESUME_COMMAND = /^\s*(g|gh|gn|gu|p|pa|pc|pct|ph|pt|t|ta|tb|tc|tct|th|tt|wt|\.reboot|\.crash)\b/i;
const BUFFER_LIMIT = 4_000_000; // trim kd output to BUFFER_KEEP once it grows past this
const BUFFER_KEEP = 2_000_000;

export const resumesTarget = command => RESUME_COMMAND.test(command);
export const stripPrompt = s => s.replace(TRAILING_PROMPT, "").trimEnd();

class KdSession {
  constructor(kind, args) {
    if (!fs.existsSync(config.helper)) throw new Error(`${config.helper} is missing: run "npm run build:helper".`);
    this.kind = kind;
    this.buf = "";
    this.off = 0; // absolute output offset of buf[0]
    this.exitCode = null;
    this.resumeMark = 0; // output offset where the target last resumed or the last command started
    this.busy = false; // a non-resuming command was sent and has not returned to the prompt yet
    this.proc = spawn(config.kd, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const onData = d => this.append(d.toString("utf8"));
    this.proc.stdout.on("data", onData);
    this.proc.stderr.on("data", onData);
    this.proc.on("exit", code => (this.exitCode = code ?? -1));
    this.proc.on("error", e => {
      this.append(`\n[kd failed to start (${config.kd}): ${e.message}]\n`);
      this.exitCode = -1;
    });
    // If this server dies without cleaning up, the watchdog kills kd so it does not keep holding the KDNET port.
    if (this.proc.pid) {
      spawn(config.helper, ["watch", String(process.pid), String(this.proc.pid)], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    }
  }

  append(s) {
    this.buf += s;
    if (this.buf.length > BUFFER_LIMIT) {
      const cut = this.buf.length - BUFFER_KEEP;
      this.buf = this.buf.slice(cut);
      this.off += cut;
    }
  }

  pos() {
    return this.off + this.buf.length;
  }

  since(offset) {
    return this.buf.slice(Math.max(0, offset - this.off));
  }

  tail(chars) {
    return this.buf.slice(-chars);
  }

  get exited() {
    return this.exitCode !== null;
  }

  get connected() {
    return /Connected to target/.test(this.buf);
  }

  atPrompt(from = this.resumeMark) {
    return PROMPT_AT_END.test(this.since(from).slice(-256));
  }

  state() {
    if (this.exited) return `exited (code ${this.exitCode})`;
    if (this.atPrompt()) return "break (kd> prompt; commands accepted)";
    if (this.kind === "live" && !this.connected) return "waiting for the VM to connect (KDNET)";
    if (this.busy) return "busy (a debugger command is still executing; use debugger_wait to collect its output, or debugger_break to abort it)";
    return this.kind === "live" ? "running (target executing; use debugger_break or debugger_wait)" : "busy (command executing; use debugger_wait)";
  }

  async waitFor(test, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (test()) return true;
      if (this.exited) return false;
      await sleep(100);
    }
    return test();
  }

  send(line) {
    this.proc.stdin.write(`${line}\n`);
  }

  kill() {
    if (!this.exited) this.proc.kill();
  }
}

const sessions = { live: null, dump: null };

export const getSession = kind => sessions[kind];
export const sessionState = kind => sessions[kind]?.state() ?? "not open";

export function openSession(kind, args) {
  sessions[kind] = new KdSession(kind, args);
  return sessions[kind];
}

export function forgetSession(kind) {
  sessions[kind] = null;
}

/** The open session of `kind`, or the first open one (live first). Throws when there is none. */
export function pickSession(kind) {
  const open = k => sessions[k] && !sessions[k].exited;
  if (kind) {
    if (open(kind)) return sessions[kind];
    throw new Error(`No ${kind} debugger session is open. Call ${kind === "live" ? "debugger_attach_live" : "debugger_open_dump"} first.`);
  }
  const found = SESSION_KINDS.find(open);
  if (found) return sessions[found];
  throw new Error("No debugger session is open. Call debugger_attach_live (running VM) or debugger_open_dump (dump file) first.");
}

/** Ctrl+C on kd's hidden console, i.e. WinDbg's Ctrl+Break: freezes the target at a kd> prompt. */
export async function breakIn(s, timeoutMs) {
  const mark = s.pos();
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await run(config.helper, ["break", String(s.proc.pid)], 15_000);
    if (!r.ok) return { ok: false, error: `Sending the break to kd failed (code ${r.code}): ${r.out}` };
    if (await s.waitFor(() => s.atPrompt(mark), attempt ? timeoutMs : Math.min(timeoutMs, 15_000))) {
      s.resumeMark = mark;
      s.busy = false;
      return { ok: true, out: stripPrompt(s.since(mark)) };
    }
  }
  return { ok: false, error: `No kd> prompt after ${timeoutMs / 1000}s. State: ${s.state()}\n${clip(s.since(mark), 4000)}` };
}

/** Closes a session; a live target is resumed first so the VM is never left frozen. */
export async function closeSession(kind) {
  const s = sessions[kind];
  if (!s) return;
  sessions[kind] = null;
  if (s.exited) return;
  if (kind === "live") {
    if (s.busy && !s.atPrompt()) await breakIn(s, 15_000); // abort the running command; the target is halted under it
    if (s.atPrompt()) {
      s.send("g");
      await sleep(500);
    }
  }
  s.kill();
}

/** A reset, stop, or snapshot revert discards the guest kernel kd was attached to. Returns a note for the tool result. */
export function dropLiveSession() {
  const s = sessions.live;
  if (!s) return "";
  sessions.live = null;
  s.kill();
  return "\nThe live debugger session was closed; call debugger_attach_live again once the VM is running.";
}

export const closeAllSessions = () => Promise.all(SESSION_KINDS.map(closeSession));
export const killAllSessions = () => SESSION_KINDS.forEach(kind => sessions[kind]?.kill());
