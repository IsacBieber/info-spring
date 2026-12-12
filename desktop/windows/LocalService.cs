using System;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Net;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

// 此类只读配置和服务锁。库的打开、写入、保存及锁文件的管理都交给 spring serve。
internal sealed class LocalService
{
    internal sealed class Endpoint
    {
        public int pid { get; set; }
        public int port { get; set; }
        public string token { get; set; }
        public string Url { get { return "http://127.0.0.1:" + port + "/"; } }
        public bool Matches(Endpoint other)
        {
            return other != null && other.pid == pid && other.port == port && other.token == token;
        }
    }

    private sealed class Config
    {
        public string home { get; set; }
        public string theme { get; set; }
    }
    private sealed class LibraryReply { public bool ok { get; set; } public Config result { get; set; } }

    private readonly string binary;
    private readonly string home;
    private readonly string lockPath;

    internal LocalService(string exe, string path)
    {
        binary = Path.GetFullPath(exe);
        home = Path.GetFullPath(path);
        lockPath = Path.Combine(home, "service.lock");
    }

    private static Config SavedSettings()
    {
        var profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var config = Environment.GetEnvironmentVariable("XDG_CONFIG_HOME") ?? Path.Combine(profile, ".config");
        var file = Path.Combine(config, "info-spring", "config.json");
        return File.Exists(file) ? new JavaScriptSerializer().Deserialize<Config>(File.ReadAllText(file)) : null;
    }

    internal static bool DarkAppearance()
    {
        try
        {
            var settings = SavedSettings();
            if (settings != null && settings.theme == "dark") return true;
            if (settings != null && settings.theme == "light") return false;
            return Object.Equals(Microsoft.Win32.Registry.GetValue(
                @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                "AppsUseLightTheme", 1), 0);
        }
        catch (IOException) { return false; }
        catch (ArgumentException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
    }

    // 与 backend/src/server/cli.ts 的 libraryHome 保持相同优先级。
    internal static string LibraryHome()
    {
        var value = Environment.GetEnvironmentVariable("SPRING_HOME");
        if (!String.IsNullOrWhiteSpace(value)) return Path.GetFullPath(value);
        var saved = SavedSettings();
        if (saved != null && !String.IsNullOrWhiteSpace(saved.home)) return Path.GetFullPath(saved.home.Trim());
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "info-spring");
    }

    internal Endpoint ReadLock()
    {
        try
        {
            var info = new JavaScriptSerializer().Deserialize<Endpoint>(File.ReadAllText(lockPath));
            return info != null && info.pid > 0 && info.port > 0 && info.port <= 65535 &&
                !String.IsNullOrEmpty(info.token) ? info : null;
        }
        catch (IOException) { return null; }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
    }

    private static bool Alive(Endpoint info)
    {
        if (info == null) return false;
        try { using (var p = Process.GetProcessById(info.pid)) return !p.HasExited; }
        catch (ArgumentException) { return false; }
    }

    // 回环地址固定，不跟随重定向，也不把请求交给代理。确认端口属于当前库。
    private bool Ready(Endpoint info)
    {
        if (!Alive(info)) return false;
        var request = (HttpWebRequest)WebRequest.Create(info.Url + "api/library");
        request.Proxy = null;
        request.AllowAutoRedirect = false;
        request.Timeout = request.ReadWriteTimeout = 1600;
        try
        {
            using (var r = (HttpWebResponse)request.GetResponse())
            using (var reader = new StreamReader(r.GetResponseStream(), Encoding.UTF8))
            {
                if (r.StatusCode != HttpStatusCode.OK) return false;
                var reply = new JavaScriptSerializer().Deserialize<LibraryReply>(reader.ReadToEnd());
                return reply != null && reply.ok && reply.result != null &&
                    !String.IsNullOrEmpty(reply.result.home) &&
                    String.Equals(Path.GetFullPath(reply.result.home).TrimEnd('\\'), home.TrimEnd('\\'),
                        StringComparison.OrdinalIgnoreCase) && info.Matches(ReadLock());
            }
        }
        catch (WebException) { return false; }
        catch (IOException) { return false; }
        catch (InvalidOperationException) { return false; }
        catch (ArgumentException) { return false; }
    }

    internal Endpoint Connect()
    {
        var existing = ReadLock();
        if (Ready(existing)) return existing;
        // 已有进程正在忙时只等待。不要让另一个进程同时打开库。
        if (!Alive(existing))
        {
            if (!File.Exists(binary)) throw new FileNotFoundException("找不到 " + binary);
            // 独立隐藏控制台让托盘能够安全地向本次启动的服务发送 Ctrl+C。
            var start = new ProcessStartInfo(binary, "serve") {
                WorkingDirectory = Path.GetDirectoryName(binary), WindowStyle = ProcessWindowStyle.Hidden,
                UseShellExecute = true
            };
            using (var child = Process.Start(start))
            {
                if (child == null) throw new InvalidOperationException("无法启动本机服务。");
                return WaitForService(child);
            }
        }
        return WaitForService(null);
    }

    private Endpoint WaitForService(Process child)
    {
        var timer = Stopwatch.StartNew();
        while (timer.ElapsedMilliseconds < 20000)
        {
            var info = ReadLock();
            if (Ready(info)) return info;
            // 若 MCP 抢先启动，仍有机会复用它取得的锁。
            if (child != null && child.HasExited && timer.ElapsedMilliseconds > 1800 && !Alive(info))
                throw new InvalidOperationException("服务提前退出，请检查库目录和可用空间。");
            Thread.Sleep(timer.ElapsedMilliseconds < 800 ? 25 : 150);
        }
        throw new TimeoutException("本机服务暂未就绪，请稍后重试。");
    }

    private static bool OwnsListener(Endpoint expected)
    {
        string query = "SELECT OwningProcess FROM MSFT_NetTCPConnection " +
            "WHERE LocalAddress='127.0.0.1' AND State=2 AND LocalPort=" + expected.port;
        using (var search = new ManagementObjectSearcher(@"root\StandardCimv2", query))
        using (var matches = search.Get())
            foreach (ManagementObject row in matches)
                using (row) if (Convert.ToInt32(row["OwningProcess"]) == expected.pid) return true;
        return false;
    }

    // 返回 false 只表示没有可安全发送 Ctrl+C 的控制台，不能自动强退共享服务。
    internal bool Stop(Endpoint expected, bool force)
    {
        if (expected == null || !Alive(expected)) return true;
        using (var process = Process.GetProcessById(expected.pid))
        {
            // 持有进程句柄，避免检查和停止之间 PID 被复用。
            var handle = process.Handle;
            using (var row = new ManagementObject("Win32_Process.Handle='" + expected.pid + "'"))
            {
                var command = (string)row["CommandLine"] ?? "";
                if (!String.Equals(process.MainModule.FileName, binary, StringComparison.OrdinalIgnoreCase)
                    || !command.TrimEnd().EndsWith(" serve", StringComparison.OrdinalIgnoreCase)
                    || !expected.Matches(ReadLock()) || !OwnsListener(expected) || !Ready(expected) || process.HasExited)
                    throw new InvalidOperationException("后台服务已变化或正忙，未停止任何进程。请重新打开后再试。");
            }
            if (force) process.Kill();
            else if (!ServiceConsole.Interrupt(expected.pid)) return false;
            if (!process.WaitForExit(5000))
                throw new TimeoutException("后台尚未退出。请稍后查看运行状态。");
            return true;
        }
    }
}
