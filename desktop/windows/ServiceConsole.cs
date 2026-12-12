using System;
using System.Runtime.InteropServices;
using System.Threading;

internal static class ServiceConsole
{
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AttachConsole(uint pid);
    [DllImport("kernel32.dll")] static extern bool FreeConsole();
    [DllImport("kernel32.dll")] static extern uint GetConsoleProcessList([Out] uint[] processes, uint count);
    private delegate bool ControlHandler(uint signal);
    private static readonly ManualResetEvent Received = new ManualResetEvent(false);
    private static readonly ControlHandler IgnoreInterrupt = signal => {
        if (signal != 0) return false;
        Received.Set();
        return true;
    };
    [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(ControlHandler handler, bool add);
    [DllImport("kernel32.dll")] static extern bool GenerateConsoleCtrlEvent(uint signal, uint group);

    // CTRL+C 会发给同一控制台的所有进程。只在服务独占的控制台上发送。
    internal static bool Interrupt(int pid)
    {
        if (!AttachConsole((uint)pid)) return false;
        try
        {
            uint self = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
            var list = new uint[4];
            if (GetConsoleProcessList(list, 4) != 2 ||
                Array.IndexOf(list, self) < 0 || Array.IndexOf(list, (uint)pid) < 0) return false;
            // 不设置可继承的“忽略 Ctrl+C”标志，否则重启的后台将无法接收下一次退出请求。
            Received.Reset();
            if (!SetConsoleCtrlHandler(IgnoreInterrupt, true) || !GenerateConsoleCtrlEvent(0, 0)) return false;
            // 先等本进程处理完同一条广播，避免提前脱离控制台触发默认退出处理。
            Received.WaitOne(1500);
            return true;
        }
        finally { FreeConsole(); }
    }
}
