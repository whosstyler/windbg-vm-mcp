# windbg-vm-mcp

An [MCP](https://modelcontextprotocol.io) server that lets an AI agent kernel-debug a Windows VM on
VMware Workstation: live debugging over KDNET with `kd.exe`, crash dump analysis, and full VM
control (power, snapshots, elevated guest commands, file copy, screenshots).

It ships with an [agent skill](skills/windbg-vm/SKILL.md) that teaches the agent the workflows
(driver test loop, live crash triage, post-mortem) and how to recover from the usual failures.

## Tools

| Tool | What it does |
|---|---|
| `vm_status` | Power state, VMware Tools state, guest IP, snapshots, debugger sessions |
| `vm_power` | Start, stop, reset, or suspend (soft or hard) |
| `vm_snapshot` | List, take, revert to, or delete snapshots |
| `vm_exec` | Run cmd or PowerShell elevated in the guest; returns exit code and output |
| `vm_copy` | Copy a file between host and guest |
| `vm_screenshot` | Capture the guest screen as PNG |
| `vm_fetch_dump` | Copy the newest minidump, and optionally `MEMORY.DMP`, to the host after a crash |
| `debugger_attach_live` | Start kd over KDNET, optionally breaking in |
| `debugger_break` | Break into the running target |
| `debugger_command` | Run kd commands at the `kd>` prompt |
| `debugger_wait` | Wait for the next `kd>` prompt (bugcheck, breakpoint, long command) |
| `debugger_continue` | Resume the target |
| `debugger_open_dump` | Open a crash dump and run `!analyze -v` |
| `debugger_close` | Close a debugger session (resumes a live target first) |
| `debugger_status` | Session states and recent kd output |

## Requirements

- Windows host with Node.js 20+
- VMware Workstation (provides `vmrun.exe`)
- WinDbg from the Microsoft Store (provides `kdX64.exe`) or the Windows SDK Debugging Tools (`kd.exe`)
- A Windows guest with VMware Tools installed
- For live debugging: KDNET enabled in the guest and Secure Boot off (see [Guest setup](#guest-setup-for-live-debugging))

## Install

```powershell
git clone https://github.com/whosstyler/windbg-vm-mcp
cd windbg-vm-mcp
npm install   # also builds helper\kdhelper.exe with the .NET Framework C# compiler
```

## Configure

Settings are read from environment variables, overridden by a JSON file with the same keys
(`config.json` next to `server.mjs`, or the path in `WINDBG_VM_CONFIG`). The file is gitignored;
start from [`config.example.json`](config.example.json).

| Setting | Required | Default | Meaning |
|---|---|---|---|
| `VMX` | yes | — | Path of the VM's `.vmx` file |
| `VM_PASS` | encrypted VMs | — | VM encryption password (Windows 11 VMs with a vTPM are always encrypted) |
| `GUEST_USER` / `GUEST_PASS` | guest tools | — | Guest account (an administrator) used for `vm_exec`, `vm_copy`, ... |
| `KDNET_KEY` | live debugging | — | KDNET key, same as the guest's `bcdedit /dbgsettings` |
| `KDNET_PORT` | no | `50000` | KDNET UDP port |
| `VMRUN` | no | VMware Workstation install dir | Path of `vmrun.exe` |
| `KD_PATH` | no | Store WinDbg `kdX64.exe`, else Windows Kits `kd.exe` | Path of kd |
| `SYMBOL_PATH` | no | `_NT_SYMBOL_PATH`, else `srv*C:\Symbols*https://msdl.microsoft.com/download/symbols` | Symbol path |
| `DUMP_DIR` | no | `dumps\` next to the `.vmx` | Where `vm_fetch_dump` stores dumps |

Register the server with your MCP client. Claude Code:

```powershell
claude mcp add windbg-vm -- node C:\path\to\windbg-vm-mcp\server.mjs
```

Any client with a JSON config:

```json
{
  "mcpServers": {
    "windbg-vm": {
      "command": "node",
      "args": ["C:\\path\\to\\windbg-vm-mcp\\server.mjs"]
    }
  }
}
```

Settings can go in that entry's `env` block instead of `config.json`. Some clients keep a server's
environment cached across restarts; `config.json` always takes effect.

## Install the skill

Copy [`skills/windbg-vm`](skills/windbg-vm) into your agent's skills directory, for example
`~/.claude/skills/windbg-vm/` for Claude Code. It contains no secrets: credentials stay in the
server config.

## Guest setup for live debugging

1. **Turn off Secure Boot.** With the VM powered off: VM Settings → Options → Advanced → untick
   *Enable secure boot*. With it on, Windows refuses `bcdedit /debug on` ("The value is protected by
   Secure Boot policy").
2. **Enable KDNET** in an elevated prompt in the guest (or with `vm_exec`):

   ```cmd
   bcdedit /debug on
   bcdedit /dbgsettings net hostip:<host IP> port:50000 key:<KDNET_KEY>
   ```

   `hostip` is the host's address on the VM's network. For a NAT VM, that is the IPv4 address of
   *VMware Network Adapter VMnet8* in the host's `ipconfig`. Port and key must match the server's
   `KDNET_PORT` and `KDNET_KEY`. The guest's virtual NIC must be one KDNET supports.
3. **Reboot the guest.** `debugger_attach_live` connects once it is up.

Take a snapshot of the prepared guest so experiments can always be rolled back.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `A password is required for this operation` | The VM is encrypted: set `VM_PASS` |
| `Incorrect password` | `VM_PASS` is wrong |
| Guest operations time out or Tools is `not running` | The guest is frozen in the debugger or on a blue screen: `debugger_continue` or `vm_power reset hard` |
| Live session stays at `waiting for the VM to connect` | KDNET is not enabled in the guest, the key/port differ, or `hostip` is unreachable from the guest |
| `kd exited` right after attaching | Another debugger owns the KDNET port: close WinDbg |
| `kdhelper.exe is missing` | `npm run build:helper` |

## License

[MIT](LICENSE)
