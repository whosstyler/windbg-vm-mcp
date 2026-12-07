// Settings come from environment variables, overridden by an optional JSON file with the same keys:
// $WINDBG_VM_CONFIG, or config.json in the package root. The file wins so that MCP clients which
// cache a server's environment still pick up edits.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function die(message) {
  console.error(`windbg-vm: ${message}`);
  process.exit(1);
}

function readConfigFile() {
  const explicit = process.env.WINDBG_VM_CONFIG;
  const file = explicit ?? path.join(ROOT, "config.json");
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT" && !explicit) return {};
    die(`cannot read config file ${file}: ${e.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    die(`invalid JSON in ${file}: ${e.message}`);
  }
}

// First candidate that exists, else the first one given (so errors name the expected location).
const firstExisting = (...candidates) => {
  const paths = candidates.filter(Boolean);
  return paths.find(p => fs.existsSync(p)) ?? paths[0];
};

const settings = { ...process.env, ...readConfigFile() };
if (!settings.VMX) die("VMX is required: the path of the VM's .vmx file (environment variable or config.json).");

const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";

export const config = Object.freeze({
  vmx: settings.VMX,
  vmPassword: settings.VM_PASS ?? "",
  guestUser: settings.GUEST_USER ?? "",
  guestPassword: settings.GUEST_PASS ?? "",
  vmrun:
    settings.VMRUN ??
    firstExisting(
      path.join(programFiles, "VMware", "VMware Workstation", "vmrun.exe"),
      path.join(programFilesX86, "VMware", "VMware Workstation", "vmrun.exe"),
    ),
  kd:
    settings.KD_PATH ??
    firstExisting(
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Microsoft", "WindowsApps", "kdX64.exe"),
      path.join(programFilesX86, "Windows Kits", "10", "Debuggers", "x64", "kd.exe"),
    ),
  kdnetPort: String(settings.KDNET_PORT ?? "50000"),
  kdnetKey: settings.KDNET_KEY ?? "",
  symbolPath: settings.SYMBOL_PATH ?? settings._NT_SYMBOL_PATH ?? "srv*C:\\Symbols*https://msdl.microsoft.com/download/symbols",
  dumpDir: settings.DUMP_DIR ?? path.join(path.dirname(settings.VMX), "dumps"),
  helper: path.join(ROOT, "helper", "kdhelper.exe"),
});
