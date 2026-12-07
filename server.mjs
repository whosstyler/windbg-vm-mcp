#!/usr/bin/env node
// windbg-vm MCP server: kernel-debug a VMware Workstation VM over KDNET with kd.exe, analyze crash
// dumps, and drive the VM (power, snapshots, guest commands, file copy, screenshots).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import fs from "node:fs";
import path from "node:path";
import { ROOT, config } from "./src/config.mjs";
import { closeAllSessions, killAllSessions } from "./src/kd.mjs";
import { registerDebuggerTools } from "./src/tools/debugger.mjs";
import { registerVmTools } from "./src/tools/vm.mjs";

const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

const INSTRUCTIONS = [
  `Kernel debugger (kd.exe over KDNET) and VMware control for the VM ${path.basename(config.vmx, ".vmx")}.`,
  "Guest work: vm_exec runs cmd or PowerShell elevated in the guest, vm_copy moves files, vm_screenshot shows the screen. They need VMware Tools, so they fail while the guest is frozen in the debugger or on a blue screen.",
  "Live crash workflow: vm_status -> vm_power start if off -> debugger_attach_live -> reproduce (vm_exec, or let the user act) -> debugger_wait until the target breaks (bugchecks break in automatically) -> debugger_command 'k', 'lm', '!analyze -v', etc. -> debugger_continue lets Windows write MEMORY.DMP (wait ~45s; the VM then stays on the blue screen) -> vm_power reset hard (closes the live session; re-attach after boot).",
  "Live !analyze -v is slow over KDNET (minutes the first time while symbols download); analyzing the dump is much faster.",
  "Dump workflow: vm_fetch_dump copies the newest minidump to the host after the VM rebooted from a crash (add full: true for MEMORY.DMP; it can be many GB at ~2 MB/s) -> debugger_open_dump runs !analyze -v -> debugger_command with session 'dump' for follow-ups.",
  "Commands only run at the kd> prompt; while the target runs, use debugger_break first. Only one debugger can own the KDNET port: close any WinDbg window first if debugger_attach_live cannot connect.",
].join("\n");

const server = new McpServer({ name: "windbg-vm", version }, { instructions: INSTRUCTIONS });
registerVmTools(server);
registerDebuggerTools(server);

async function shutdown() {
  await closeAllSessions();
  process.exit(0);
}
process.stdin.on("end", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("exit", killAllSessions);

await server.connect(new StdioServerTransport());
console.error(`windbg-vm ${version} ready (VMX=${config.vmx}, kd=${config.kd})`);
