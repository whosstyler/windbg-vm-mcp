// Console helper for the windbg-vm MCP server (built by scripts/build-helper.mjs).
//   kdhelper break <kdPid>                 Ctrl+C on kd's hidden console = Ctrl+Break in WinDbg: break into the target.
//   kdhelper watch <serverPid> <kdPid>     Kill kd when the MCP server process exits without cleaning up.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

static class KdHelper
{
    const uint CTRL_C_EVENT = 0;

    [DllImport("kernel32.dll", SetLastError = true)] static extern bool FreeConsole();
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AttachConsole(uint processId);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GenerateConsoleCtrlEvent(uint ctrlEvent, uint processGroupId);

    static int Main(string[] args)
    {
        uint first, second;
        if (args.Length == 2 && args[0] == "break" && uint.TryParse(args[1], out first)) return Break(first);
        if (args.Length == 3 && args[0] == "watch" && uint.TryParse(args[1], out first) && uint.TryParse(args[2], out second)) return Watch(first, second);
        Console.Error.WriteLine("usage: kdhelper break <kdPid> | kdhelper watch <serverPid> <kdPid>");
        return 1;
    }

    static int Break(uint kdPid)
    {
        FreeConsole();
        if (!AttachConsole(kdPid)) return 2;
        SetConsoleCtrlHandler(IntPtr.Zero, true); // ignore the event in this process
        bool sent = GenerateConsoleCtrlEvent(CTRL_C_EVENT, 0);
        Thread.Sleep(200);
        FreeConsole();
        return sent ? 0 : 3;
    }

    static int Watch(uint serverPid, uint kdPid)
    {
        Process kd;
        try { kd = Process.GetProcessById((int)kdPid); } catch (ArgumentException) { return 0; }
        try { Process.GetProcessById((int)serverPid).WaitForExit(); } catch (ArgumentException) { }
        try { if (!kd.HasExited) kd.Kill(); } catch (InvalidOperationException) { } catch (System.ComponentModel.Win32Exception) { }
        return 0;
    }
}
