// vmrun wrappers. Guest operations log in as GUEST_USER; encrypted VMs (any VM with a vTPM,
// e.g. Windows 11) also need the encryption password on every call.
import { config } from "./config.mjs";
import { run } from "./util.mjs";

const vmPasswordArgs = config.vmPassword ? ["-vp", config.vmPassword] : [];

export const vmrun = (args, timeoutMs = 120_000) => run(config.vmrun, ["-T", "ws", ...vmPasswordArgs, ...args], timeoutMs);

export const guestOp = (op, args, timeoutMs = 120_000) =>
  vmrun(["-gu", config.guestUser, "-gp", config.guestPassword, op, config.vmx, ...args], timeoutMs);

const HINTS = [
  [/ENOENT/, `vmrun.exe was not found at ${config.vmrun}: install VMware Workstation or set VMRUN.`],
  [/A password is required/i, "The VM is encrypted: set VM_PASS to its encryption password."],
  [/Incorrect password/i, "VM_PASS does not match the VM's encryption password."],
  [/cannot be found/i, "VMX does not point at an existing .vmx file."],
  [/not powered on/i, "Start the VM first (vm_power start)."],
  [/user name or password/i, "The guest rejected the login: check GUEST_USER and GUEST_PASS."],
  [/Tools .*not running/i, "VMware Tools is not responding in the guest. It cannot while the guest is frozen in the debugger or on a blue screen."],
];

export function describeFailure(what, r) {
  const hint = HINTS.find(([pattern]) => pattern.test(r.out))?.[1];
  return `${what} failed${r.timedOut ? " (timed out)" : ""}: ${r.out}${hint ? `\n${hint}` : ""}`;
}

/** Returns a successful vmrun result, or throws (the MCP SDK turns it into a tool error). */
export function check(what, r) {
  if (!r.ok) throw new Error(describeFailure(what, r));
  return r;
}

export async function isVmRunning() {
  const r = check("vmrun list", await vmrun(["list"], 30_000));
  const normalize = p => p.trim().replace(/\//g, "\\").toLowerCase();
  return r.out.split(/\r?\n/).some(line => normalize(line) === normalize(config.vmx));
}
