// Debugger tools: live KDNET kernel debugging and crash dump analysis with kd.exe.
import fs from "node:fs/promises";
import { z } from "zod";
import { config } from "../config.mjs";
import {
  SESSION_KINDS,
  breakIn,
  closeSession,
  forgetSession,
  getSession,
  openSession,
  pickSession,
  resumesTarget,
  sessionState,
  stripPrompt,
} from "../kd.mjs";
import { clip, sleep, text } from "../util.mjs";

const sessionKind = z.enum(SESSION_KINDS);

export function registerDebuggerTools(server) {
  server.registerTool(
    "debugger_attach_live",
    {
      description:
        "Start kd.exe as the kernel debugger for the VM over KDNET. The VM connects within seconds when running (or when it next boots). With break_in the target is frozen at a kd> prompt; otherwise it keeps running and bugchecks/breakpoints break in automatically.",
      inputSchema: {
        break_in: z.boolean().default(false),
        wait_s: z.number().int().min(1).max(600).default(30).describe("how long to wait for the VM to connect"),
      },
    },
    async ({ break_in, wait_s }) => {
      const existing = getSession("live");
      if (existing && !existing.exited) return text(`Live session already open: ${existing.state()}`);
      if (!config.kdnetKey) throw new Error("KDNET_KEY is not set: use the key from the guest's `bcdedit /dbgsettings`.");

      const s = openSession("live", ["-k", `net:port=${config.kdnetPort},key=${config.kdnetKey}`, "-y", config.symbolPath]);
      const connected = await s.waitFor(() => s.connected, wait_s * 1000);
      if (connected) await sleep(2000); // let kd finish its connect banner
      let note = "";
      if (connected && s.atPrompt(0)) {
        note = "The target was already stopped when kd connected (left frozen by an earlier debugger, or halted at a breakpoint/exception). Inspect it, then debugger_continue.\n";
      } else if (connected && break_in) {
        const b = await breakIn(s, 60_000);
        if (!b.ok) note = `Break-in failed: ${b.error}\n`;
      }
      const output = clip(s.since(0), 6000);
      if (s.exited) {
        forgetSession("live");
        throw new Error(`kd exited (code ${s.exitCode}). Another debugger (e.g. a WinDbg window) may own UDP port ${config.kdnetPort}.\n${output}`);
      }
      if (!connected) {
        note += `The VM did not connect within ${wait_s}s; kd keeps listening and connects when the VM boots with KDNET enabled (see vm_status).\n`;
      }
      return text(`State: ${s.state()}\n${note}\n${output}`);
    },
  );

  server.registerTool(
    "debugger_break",
    {
      description: "Interrupt the running target (like Ctrl+Break in WinDbg) so debugger commands can run.",
      inputSchema: { timeout_s: z.number().int().min(1).max(300).default(30) },
    },
    async ({ timeout_s }) => {
      const s = pickSession("live");
      if (s.atPrompt()) return text("Already broken in (kd> prompt).");
      const b = await breakIn(s, timeout_s * 1000);
      if (!b.ok) throw new Error(b.error);
      return text(clip(b.out));
    },
  );

  server.registerTool(
    "debugger_command",
    {
      description:
        "Run a debugger command at the kd> prompt (e.g. '!analyze -v', 'k', 'lm', 'r', '!process 0 0', 'dt nt!_EPROCESS'). Separate several commands with ';'. Execution commands (g, p, t, gu...) resume the target: follow with debugger_wait.",
      inputSchema: {
        command: z.string().min(1),
        session: sessionKind.optional().describe("defaults to the open session (live first)"),
        timeout_s: z.number().int().min(1).max(3600).default(300),
      },
    },
    async ({ command, session, timeout_s }) => {
      const s = pickSession(session);
      if (/[\r\n]/.test(command)) throw new Error("Use ';' to separate commands, not newlines.");
      if (!s.atPrompt()) throw new Error(`The debugger is not at a kd> prompt. State: ${s.state()}`);

      const mark = s.pos();
      const resumes = resumesTarget(command);
      s.send(command);
      const done = await s.waitFor(() => s.atPrompt(mark), (resumes ? Math.min(timeout_s, 5) : timeout_s) * 1000);
      s.resumeMark = mark;
      s.busy = !resumes && !done;
      const output = s.since(mark);
      if (done) return text(clip(stripPrompt(output)) || "(no output)");
      const why = resumes ? "Target is running." : `Command still executing after ${timeout_s}s.`;
      return text(`${clip(output)}\n[${why} Use debugger_wait to wait for the next kd> prompt, or debugger_break to interrupt.]`);
    },
  );

  server.registerTool(
    "debugger_continue",
    { description: "Resume the target ('g'). After a bugcheck this lets Windows write the crash dump.", inputSchema: {} },
    async () => {
      const s = pickSession("live");
      if (!s.atPrompt() && s.busy) {
        const b = await breakIn(s, 30_000); // abort the still-running command first
        if (!b.ok) throw new Error(`Could not abort the running command: ${b.error}`);
      }
      if (!s.atPrompt()) return text(`Target is not stopped. State: ${s.state()}`);
      const mark = s.pos();
      s.send("g");
      await sleep(1500);
      s.resumeMark = mark;
      s.busy = false;
      const output = s.since(mark).trim();
      return text(`Resumed. State: ${s.state()}${output ? `\n${clip(output, 4000)}` : ""}`);
    },
  );

  server.registerTool(
    "debugger_wait",
    {
      description:
        "Wait until the debugger is back at a kd> prompt: the running target hit a bugcheck, breakpoint, or exception, or a long command finished. Returns everything kd printed since the target resumed.",
      inputSchema: {
        timeout_s: z.number().int().min(1).max(3600).default(300),
        session: sessionKind.optional(),
      },
    },
    async ({ timeout_s, session }) => {
      const s = pickSession(session);
      const stopped = await s.waitFor(() => s.atPrompt(), timeout_s * 1000);
      if (stopped) s.busy = false;
      const output = clip(stripPrompt(s.since(s.resumeMark)));
      if (!stopped) return text(`No break within ${timeout_s}s. State: ${s.state()}\n${output}`);
      return text(output || "(at kd> prompt)");
    },
  );

  server.registerTool(
    "debugger_open_dump",
    {
      description: "Open a crash dump file (host path) in kd, optionally running !analyze -v. Follow up with debugger_command session 'dump'.",
      inputSchema: {
        path: z.string(),
        analyze: z.boolean().default(true),
        timeout_s: z.number().int().min(10).max(3600).default(900),
      },
    },
    async ({ path: dumpPath, analyze, timeout_s }) => {
      await fs.access(dumpPath).catch(() => {
        throw new Error(`Dump not found: ${dumpPath}`);
      });
      await closeSession("dump");
      const s = openSession("dump", ["-z", dumpPath, "-y", config.symbolPath]);
      if (!(await s.waitFor(() => s.atPrompt(0), timeout_s * 1000))) {
        throw new Error(`Dump did not finish loading. State: ${s.state()}\n${clip(s.since(0), 6000)}`);
      }
      const header = clip(stripPrompt(s.since(0)), 8000);
      if (!analyze) return text(header);

      const mark = s.pos();
      s.send("!analyze -v");
      const done = await s.waitFor(() => s.atPrompt(mark), timeout_s * 1000);
      s.resumeMark = mark;
      const pending = done ? "" : "\n[!analyze still running; use debugger_wait session 'dump']";
      return text(`${header}\n\n0: kd> !analyze -v\n${clip(stripPrompt(s.since(mark)))}${pending}`);
    },
  );

  server.registerTool(
    "debugger_close",
    {
      description: "Close a debugger session. Closing the live session resumes the VM first so it is not left frozen.",
      inputSchema: { session: sessionKind },
    },
    async ({ session }) => {
      if (!getSession(session)) return text(`No ${session} session open.`);
      await closeSession(session);
      return text(`Closed ${session} session.`);
    },
  );

  server.registerTool(
    "debugger_status",
    {
      description: "State of the live and dump debugger sessions plus the most recent kd output.",
      inputSchema: { tail_chars: z.number().int().min(0).max(60000).default(3000) },
    },
    async ({ tail_chars }) => {
      const lines = [];
      for (const kind of SESSION_KINDS) {
        lines.push(`== ${kind}: ${sessionState(kind)}`);
        const s = getSession(kind);
        if (s && tail_chars) lines.push(s.tail(tail_chars));
      }
      return text(lines.join("\n"));
    },
  );
}
