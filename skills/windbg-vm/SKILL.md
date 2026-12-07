---
name: windbg-vm
description: >-
  Drive and kernel-debug a Windows VM on VMware Workstation through the windbg-vm MCP server: run
  commands and copy files in the guest, screenshots, power and snapshots, live KDNET debugging
  with kd, and crash dump (BSOD) analysis. Use for driver testing, bugcheck investigation, or any
  task that touches the debug VM.
---

# windbg-vm

The windbg-vm MCP server owns one VM (its `VMX` setting). Credentials (`VM_PASS`, `GUEST_USER`,
`GUEST_PASS`) live in the server's config; never pass them in tool arguments or ask the user for them
unless a tool error says they are wrong.

Tool names below are the server's own; clients may prefix them (e.g. `mcp__windbg-vm__vm_exec`).

## Tools

| Tool | Does | Needs |
|---|---|---|
| `vm_status` | power, Tools state, guest IP, snapshots, debugger sessions | — |
| `vm_power` | `start` / `stop` / `reset` / `suspend`; `mode: hard` when the guest is frozen | — |
| `vm_snapshot` | `list` / `take` / `revert` / `delete` | — |
| `vm_exec` | cmd or PowerShell, **elevated**, in the guest; returns exit code + output | Tools |
| `vm_copy` | file host ↔ guest (`to_guest` / `from_guest`) | Tools |
| `vm_screenshot` | PNG of the guest screen | Tools |
| `vm_fetch_dump` | copy the newest minidump (`full: true` adds `MEMORY.DMP`) to the host after a crash reboot | Tools |
| `debugger_attach_live` | start kd over KDNET; `break_in` freezes the target | KDNET in guest |
| `debugger_break` | Ctrl+Break: stop the running target at `kd>` | live session |
| `debugger_command` | run kd commands at `kd>` (`;`-separated, no newlines) | stopped target |
| `debugger_wait` | block until the next `kd>` (bugcheck, breakpoint, long command) | session |
| `debugger_continue` | `g`; after a bugcheck, lets Windows write the dump | live session |
| `debugger_open_dump` | open a host dump file, runs `!analyze -v` | dump file |
| `debugger_close` / `debugger_status` | close a session / show state and recent kd output | — |

"Tools" = VMware Tools answering in the guest. It cannot answer while the guest is frozen at `kd>`
or on a blue screen: `debugger_continue` (or `vm_power reset hard`) first.

## Workflows

**Start of any task:** `vm_status`. Power off → `vm_power start`, then wait until Tools reports
`running` before guest operations.

**Guest work:** `vm_exec` for commands (multi-line scripts are fine; `shell: powershell` for PS),
`vm_copy` for files. Output comes back in the result; no need to redirect to files.

**Driver test loop:**
1. `vm_snapshot take` a known-good state before loading anything risky.
2. `debugger_attach_live` (no break_in) so a bugcheck stops in the debugger instead of rebooting.
3. `vm_copy to_guest` the .sys, then `vm_exec` `sc create <name> type= kernel binPath= C:\path\x.sys` and `sc start <name>`.
4. On a crash: `debugger_wait` → `debugger_command "!analyze -v"`, `k`, `lm`, `.frame`/`dv`, etc.
5. Done: `debugger_continue` (dump gets written), or `vm_snapshot revert` to get a clean guest back.

**Live crash triage:** `debugger_attach_live` → reproduce → `debugger_wait` until it breaks →
`debugger_command` (`k`, `r`, `!analyze -v`, `!thread`, `!pool <addr>`) → `debugger_continue` →
wait ~45 s for the dump → `vm_power reset hard` → re-attach after boot if needed.
Live `!analyze -v` over KDNET is slow (minutes on first symbol download); prefer the dump.

**Post-mortem:** after the guest rebooted from a crash: `vm_fetch_dump` → `debugger_open_dump` with the
returned host path → follow-ups with `debugger_command` `session: dump`. The minidump covers the
bugcheck, stack, registers, and loaded modules. Only use `full: true` when you need memory beyond the
crash stack (pool contents, other processes): vmrun copies about 2 MB/s, so a multi-GB `MEMORY.DMP`
takes most of an hour. Check its size first with `vm_exec` `dir C:\Windows\MEMORY.DMP`.

## Rules

- kd only accepts commands at `kd>`. If `debugger_command` says the target is running: `debugger_break`.
- `g`, `p`, `t`, `gu`… resume the target; follow them with `debugger_wait`, not another command.
- `vm_power stop/reset` and `vm_snapshot revert` close the live session; call `debugger_attach_live` again.
- Before finishing, never leave the VM frozen: `debugger_continue` or `debugger_close session: live`.
- Prefer `vm_snapshot revert` over manual cleanup after destructive experiments.

## Troubleshooting

| Symptom | Cause → fix |
|---|---|
| `A password is required` / `Incorrect password` | VM is encrypted (any VM with a vTPM, e.g. Windows 11) → set `VM_PASS` in the server config |
| `user name or password` | guest login rejected → fix `GUEST_USER` / `GUEST_PASS` |
| Tools `not running`, guest ops time out | guest frozen in the debugger or on a blue screen → `debugger_continue` / `vm_power reset hard`; otherwise Tools is stopped in the guest |
| live session stuck at `waiting for the VM to connect` | guest is not running KDNET: needs `bcdedit /debug on` + matching `/dbgsettings` and a reboot (see below) |
| `bcdedit /debug on` → "protected by Secure Boot policy" | Secure Boot blocks kernel debugging and test signing → power off, VM Settings → Options → Advanced → untick "Enable secure boot" |
| `kd exited` right after attach | another debugger (a WinDbg window) owns the KDNET UDP port → close it |
| `kdhelper.exe is missing` | run `npm run build:helper` in the server directory |

Guest KDNET setup (elevated, in the guest via `vm_exec` or console), then reboot:

```cmd
bcdedit /debug on
bcdedit /dbgsettings net hostip:<host IP on the VM network> port:<KDNET_PORT> key:<KDNET_KEY>
```

`hostip` is the host's address on the VM's network: for NAT, the host's "VMware Network Adapter
VMnet8" IPv4 from `ipconfig`. The port and key must match the server's `KDNET_PORT` / `KDNET_KEY`.
