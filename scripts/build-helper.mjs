// Builds helper/kdhelper.exe with the C# compiler that ships with .NET Framework 4 (part of Windows).
// Runs on `npm install`; a missing compiler only warns so the install still succeeds.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "helper", "kdhelper.cs");
const output = path.join(root, "helper", "kdhelper.exe");
const windir = process.env.WINDIR ?? "C:\\Windows";
const csc = ["Framework64", "Framework"]
  .map(dir => path.join(windir, "Microsoft.NET", dir, "v4.0.30319", "csc.exe"))
  .find(p => fs.existsSync(p));

if (!csc) {
  console.warn("windbg-vm-mcp: csc.exe (.NET Framework 4) not found, so helper/kdhelper.exe was not built; the debugger tools need it.");
  process.exit(0);
}
execFileSync(csc, ["/nologo", "/optimize+", `/out:${output}`, source], { stdio: "inherit" });
console.log(`windbg-vm-mcp: built ${output}`);
