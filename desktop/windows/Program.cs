using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Info Spring")]
[assembly: AssemblyDescription("Info Spring 桌面端")]
[assembly: AssemblyProduct("Info Spring")]

internal static class Program
{
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    // 每个 Windows 会话、每个库只留一个桌面窗口。二次启动只通知现有进程。
    internal static string Key(string path)
    {
        using (var hash = SHA256.Create())
            return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(
                Path.GetFullPath(path).TrimEnd('\\').ToUpperInvariant())), 0, 12).Replace("-", "");
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            string home = LocalService.LibraryHome();
            string key = Key(home);
            bool background = args.Length == 1 && args[0] == "--tray";
            bool first;
            using (var wake = new EventWaitHandle(false, EventResetMode.AutoReset,
                @"Local\InfoSpring.Open." + key, out first))
            {
                if (!first)
                {
                    if (!background) wake.Set();
                    return 0;
                }
                Environment.SetEnvironmentVariable("SPRING_HOME", home);
                SetProcessDPIAware();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                var dir = AppDomain.CurrentDomain.BaseDirectory;
                var binary = Path.Combine(dir, @"..\bin\spring.exe");
                if (!File.Exists(binary)) binary = Path.Combine(dir, @"..\spring.exe");
                var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "InfoSpringDesktop", key);
                using (var app = new SpringWindow(new LocalService(binary, home), profile))
                {
                    app.Listen(wake);
                    if (!background) app.Open();
                    Application.Run();
                }
            }
            return 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show(ex.Message, "Info Spring", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
