// VM tools: status, power, snapshots, guest commands, file copy, screenshots, crash dump retrieval.
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { config } from "../config.mjs";
import { SESSION_KINDS, dropLiveSession, sessionState } from "../kd.mjs";
import { clip, image, text, timestamp } from "../util.mjs";
import { check, describeFailure, guestOp, isVmRunning, vmrun } from "../vmware.mjs";

const GUEST_TEMP = "C:\\Windows\\Temp";
const GUEST_CMD = "C:\\Windows\\System32\\cmd.exe";
const SNAPSHOT_OPS = { list: "listSnapshots", take: "snapshot", revert: "revertToSnapshot", delete: "deleteSnapshot" };

const randomId = () => randomBytes(6).toString("hex");
const hostTemp = name => path.join(os.tmpdir(), `windbg-vm-${name}`);
const megabytes = bytes => `${(bytes / 1048576).toFixed(1)} MB`;

// vmrun reports a guest program's non-zero exit as a failure: "Guest program exited with non-zero exit code: N".
function guestExitCode(r) {
  if (r.ok) return 0;
  const m = r.out.match(/exit code:\s*(-?\d+)/i);
  if (!m) check("runProgramInGuest", r);
  return Number(m[1]);
}

export function registerVmTools(server) {
  server.registerTool(
    "vm_status",
    { description: "VM power state, VMware Tools state, guest IP, snapshots, and debugger session states.", inputSchema: {} },
    async () => {
      const running = await isVmRunning();
      const lines = [`VM: ${config.vmx}`, `Power: ${running ? "running" : "not running"}`];
      if (running) {
        const tools = await vmrun(["checkToolsState", config.vmx], 30_000);
        lines.push(`VMware Tools: ${tools.ok ? tools.out : describeFailure("checkToolsState", tools)}`);
        if (tools.ok && tools.out === "running") {
          const ip = await vmrun(["getGuestIPAddress", config.vmx], 30_000);
          lines.push(`Guest IP: ${ip.ok ? ip.out : "unknown"}`);
        }
      }
      const snaps = await vmrun(["listSnapshots", config.vmx], 30_000);
      const names = snaps.out.split(/\r?\n/).slice(1).join(", ") || "(none)"; // first line is "Total snapshots: N"
      lines.push(`Snapshots: ${snaps.ok ? names : describeFailure("listSnapshots", snaps)}`);
      for (const kind of SESSION_KINDS) lines.push(`Debugger ${kind}: ${sessionState(kind)}`);
      return text(lines.join("\n"));
    },
  );

  server.registerTool(
    "vm_power",
    {
      description:
        "Start, stop, reset, or suspend the VM. Use mode 'hard' when the guest is frozen (blue screen, broken into the debugger) because 'soft' needs VMware Tools.",
      inputSchema: {
        action: z.enum(["start", "stop", "reset", "suspend"]),
        mode: z.enum(["soft", "hard"]).default("soft").describe("stop/reset/suspend only"),
        gui: z.boolean().default(true).describe("start only: open the VM in the VMware Workstation window"),
      },
    },
    async ({ action, mode, gui }) => {
      const note = action === "stop" || action === "reset" ? dropLiveSession() : "";
      const args = action === "start" ? ["start", config.vmx, gui ? "gui" : "nogui"] : [action, config.vmx, mode];
      const r = check(`vmrun ${action}`, await vmrun(args, 180_000));
      return text(`${action}${action === "start" ? "" : ` (${mode})`} done.${note}${r.out ? `\n${r.out}` : ""}`);
    },
  );

  server.registerTool(
    "vm_snapshot",
    {
      description:
        "List, take, revert to, or delete VM snapshots. Reverting to a snapshot taken while powered off leaves the VM off; start it with vm_power afterwards.",
      inputSchema: {
        action: z.enum(["list", "take", "revert", "delete"]),
        name: z.string().optional().describe("snapshot name (required except for list)"),
      },
    },
    async ({ action, name }) => {
      if (action !== "list" && !name) throw new Error(`name is required to ${action} a snapshot`);
      const op = SNAPSHOT_OPS[action];
      const note = action === "revert" ? dropLiveSession() : "";
      const r = check(`vmrun ${op}`, await vmrun(action === "list" ? [op, config.vmx] : [op, config.vmx, name], 600_000));
      return text(`${r.out || `${action} '${name}' done.`}${note}`);
    },
  );

  server.registerTool(
    "vm_exec",
    {
      description:
        "Run a command or script inside the guest as the configured user (elevated) and return its exit code and combined stdout/stderr. Needs VMware Tools running.",
      inputSchema: {
        command: z.string().describe("cmd.exe batch text or PowerShell script text; multi-line allowed"),
        shell: z.enum(["cmd", "powershell"]).default("cmd"),
        timeout_s: z.number().int().min(1).max(3600).default(120),
      },
    },
    async ({ command, shell, timeout_s }) => {
      const id = randomId();
      const ext = shell === "cmd" ? "cmd" : "ps1";
      const hostScript = hostTemp(`${id}.${ext}`);
      const hostOut = hostTemp(`${id}.out`);
      const guestScript = `${GUEST_TEMP}\\mcp_${id}.${ext}`;
      const guestOut = `${GUEST_TEMP}\\mcp_${id}.out`;
      const script = shell === "cmd" ? `@echo off\r\n${command.replace(/\r?\n/g, "\r\n")}\r\n` : `\uFEFF${command}`;
      const runner =
        shell === "cmd"
          ? `/c ${guestScript} > ${guestOut} 2>&1`
          : `/c powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ${guestScript} > ${guestOut} 2>&1`;

      await fs.writeFile(hostScript, script, "utf8");
      try {
        check("Copying the script into the guest", await guestOp("copyFileFromHostToGuest", [hostScript, guestScript], 60_000));
        const exitCode = guestExitCode(await guestOp("runProgramInGuest", [GUEST_CMD, runner], (timeout_s + 30) * 1000));
        const down = await guestOp("copyFileFromGuestToHost", [guestOut, hostOut], 60_000);
        const output = down.ok ? await fs.readFile(hostOut, "utf8") : `(could not read output: ${down.out})`;
        return text(`exit code: ${exitCode}\n${clip(output.trimEnd())}`);
      } finally {
        await Promise.all([
          guestOp("deleteFileInGuest", [guestScript], 30_000),
          guestOp("deleteFileInGuest", [guestOut], 30_000),
          fs.rm(hostScript, { force: true }),
          fs.rm(hostOut, { force: true }),
        ]);
      }
    },
  );

  server.registerTool(
    "vm_copy",
    {
      description: "Copy a file between the host and the guest. Needs VMware Tools running.",
      inputSchema: {
        direction: z.enum(["to_guest", "from_guest"]),
        host_path: z.string(),
        guest_path: z.string(),
      },
    },
    async ({ direction, host_path, guest_path }) => {
      if (direction === "to_guest") {
        check("copy", await guestOp("copyFileFromHostToGuest", [host_path, guest_path], 900_000));
        return text(`Copied ${host_path} -> guest ${guest_path}`);
      }
      check("copy", await guestOp("copyFileFromGuestToHost", [guest_path, host_path], 900_000));
      return text(`Copied guest ${guest_path} -> ${host_path}`);
    },
  );

  server.registerTool(
    "vm_screenshot",
    { description: "Capture the VM's screen as a PNG image. Needs VMware Tools running (not available on a blue screen).", inputSchema: {} },
    async () => {
      const file = hostTemp(`${randomId()}.png`);
      try {
        check("captureScreen", await guestOp("captureScreen", [file], 60_000));
        return image((await fs.readFile(file)).toString("base64"), "image/png");
      } finally {
        await fs.rm(file, { force: true });
      }
    },
  );

  server.registerTool(
    "vm_fetch_dump",
    {
      description:
        "Copy crash dumps (C:\\Windows\\MEMORY.DMP and the newest minidump) from the guest to the host dumps folder, after the VM has rebooted from a crash. Returns host paths for debugger_open_dump.",
      inputSchema: { delete_from_guest: z.boolean().default(false).describe("delete the guest copies after a successful copy") },
    },
    async ({ delete_from_guest }) => {
      await fs.mkdir(config.dumpDir, { recursive: true });
      const ts = timestamp();
      const fetched = [];
      const notes = [];
      const fetch = async (guestPath, hostPath, timeoutMs) => {
        const r = await guestOp("copyFileFromGuestToHost", [guestPath, hostPath], timeoutMs);
        if (r.ok) fetched.push([guestPath, hostPath]);
        else notes.push(describeFailure(`Copying ${guestPath}`, r));
      };

      await fetch("C:\\Windows\\MEMORY.DMP", path.join(config.dumpDir, `MEMORY-${ts}.DMP`), 1_800_000);
      const minidump = await newestMinidump(notes);
      if (minidump) await fetch(`C:\\Windows\\Minidump\\${minidump}`, path.join(config.dumpDir, `${path.parse(minidump).name}-${ts}.dmp`), 300_000);

      if (!fetched.length) throw new Error(`No dumps copied.\n${notes.join("\n")}`);
      if (delete_from_guest) for (const [guestPath] of fetched) await guestOp("deleteFileInGuest", [guestPath], 60_000);
      const lines = [];
      for (const [guestPath, hostPath] of fetched) lines.push(`${guestPath} -> ${hostPath} (${megabytes((await fs.stat(hostPath)).size)})`);
      return text([...lines, ...notes.map(n => `note: ${n}`)].join("\n"));
    },
  );
}

/** File name of the newest C:\Windows\Minidump\*.dmp in the guest, or null. Problems are appended to `notes`. */
async function newestMinidump(notes) {
  const guestListing = `${GUEST_TEMP}\\mcp_minidumps_${randomId()}.txt`;
  const hostListing = hostTemp(`minidumps-${randomId()}.txt`);
  // dir exits 1 when there are no minidumps; the listing then holds "File Not Found" and no .dmp names.
  await guestOp("runProgramInGuest", [GUEST_CMD, `/c dir /b /o-d C:\\Windows\\Minidump\\*.dmp > ${guestListing} 2>&1`], 60_000);
  try {
    const down = await guestOp("copyFileFromGuestToHost", [guestListing, hostListing], 60_000);
    if (!down.ok) {
      notes.push(describeFailure("Listing minidumps", down));
      return null;
    }
    const names = (await fs.readFile(hostListing, "utf8")).split(/\r?\n/).map(s => s.trim());
    return names.find(name => /\.dmp$/i.test(name)) ?? null;
  } finally {
    await Promise.all([guestOp("deleteFileInGuest", [guestListing], 30_000), fs.rm(hostListing, { force: true })]);
  }
}
