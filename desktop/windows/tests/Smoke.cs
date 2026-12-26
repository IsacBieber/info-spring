using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;

// 与桌面代码一同编译到单独的测试程序。始终创建临时库和独立的 WebView2 配置。
internal static class Smoke
{
    [StructLayout(LayoutKind.Sequential)]
    private struct TrayId
    {
        internal int size;
        internal IntPtr handle;
        internal int number;
        internal Guid guid;
    }

    [DllImport("shell32.dll")]
    private static extern int Shell_NotifyIconGetRect(ref TrayId id, out System.Drawing.Rectangle bounds);

    // 查询 Explorer 注册的通知区图标，折叠到溢出区也算成功。
    private static bool InTray(NotifyIcon icon)
    {
        const BindingFlags flags = BindingFlags.NonPublic | BindingFlags.Instance;
        var window = (NativeWindow)typeof(NotifyIcon).GetField("window", flags).GetValue(icon);
        var id = new TrayId { size = Marshal.SizeOf(typeof(TrayId)), handle = window.Handle,
            number = (int)typeof(NotifyIcon).GetField("id", flags).GetValue(icon) };
        System.Drawing.Rectangle rect;
        return Shell_NotifyIconGetRect(ref id, out rect) >= 0;
    }

    private static void Require(bool condition, string reason)
    {
        if (!condition) throw new Exception(reason);
    }

    private static async Task Until(Func<Task<bool>> check, string reason)
    {
        var t = Stopwatch.StartNew();
        while (!await check())
        {
            Require(t.ElapsedMilliseconds < 20000, reason);
            await Task.Delay(20);
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        var output = new StreamWriter(args[1]) { AutoFlush = true };
        Console.SetOut(output);
        Console.SetError(output);
        string temp = Path.Combine(Path.GetTempPath(), "InfoSpring-" + Guid.NewGuid().ToString("N"));
        string home = Path.Combine(temp, "临时库");
        Environment.SetEnvironmentVariable("SPRING_HOME", home);
        Environment.SetEnvironmentVariable("SPRING_SEMANTIC", "off");
        Environment.SetEnvironmentVariable("XDG_CONFIG_HOME", Path.Combine(temp, "settings"));
        var local = new LocalService(args[0], home);
        var path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "InfoSpring.exe");
        string key = Program.Key(home);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        int result = 1;
        var timer = Stopwatch.StartNew();
        using (var wake = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\InfoSpring.Open." + key))
        using (var window = new SpringWindow(local, Path.Combine(temp, "profile")))
        {
            window.Listen(wake);
            window.Shown += (s, e) => Console.WriteLine("First visible form: " + timer.ElapsedMilliseconds + " ms");
            var notify = (NotifyIcon)typeof(SpringWindow).GetField("tray",
                BindingFlags.Instance | BindingFlags.NonPublic).GetValue(window);
            window.BeginInvoke((Action)(async () => {
                try
                {
                    Require(notify.Visible && notify.Icon != null && InTray(notify) &&
                        notify.ContextMenuStrip.Items.Count >= 6, "tray");
                    Console.WriteLine("Windows tray icon registered");
                    Require(local.ReadLock() == null, "unexpected previous lock");
                    window.Open();
                    await Until(() => Task.FromResult(local.ReadLock() != null), "no service");
                    Console.WriteLine("Service lock: " + timer.ElapsedMilliseconds + " ms");
                    var first = local.ReadLock();
                    var web = window.Controls.OfType<WebView2>().Single();
                    await Until(async () => web.CoreWebView2 != null && web.Visible &&
                        await web.ExecuteScriptAsync("!!document.querySelector('#root aside')") == "true",
                        "no application content");
                    Console.WriteLine("React sidebar: " + timer.ElapsedMilliseconds + " ms");
                    Require(web.Source.AbsoluteUri == first.Url + DesktopPage.Document, "wrong address");
                    await Until(async () => await web.ExecuteScriptAsync(
                        "!!document.querySelector('meta[name=spring-token]') && !!document.querySelector('main .home-review')") == "true",
                        "desktop home did not load");
                    await web.ExecuteScriptAsync("document.querySelector('aside button[aria-label=评审]').click()");
                    await Until(async () => await web.ExecuteScriptAsync("!!document.querySelector('.review-layout')") == "true",
                        "review route did not load");
                    await web.ExecuteScriptAsync("document.querySelector('aside button[aria-label=首页]').click()");
                    await Until(async () => await web.ExecuteScriptAsync("!!document.querySelector('.home-review')") == "true",
                        "home route did not load");
                    await web.ExecuteScriptAsync("document.querySelector('aside button[aria-label=笔记]').click()");
                    await Until(async () => await web.ExecuteScriptAsync(
                        "Array.from(document.querySelectorAll('main button')).some(b=>b.innerText==='新建笔记')") == "true",
                        "note editor bundle did not load");
                    await web.ExecuteScriptAsync("Array.from(document.querySelectorAll('main button')).find(b=>b.innerText==='新建笔记').click()");
                    await Until(async () => await web.ExecuteScriptAsync("!!document.getElementById('note-title')") == "true",
                        "authenticated note creation failed");
                    await web.ExecuteScriptAsync("(()=>{const t=document.getElementById('note-title'); " +
                        "Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'桌面保存测试'); " +
                        "t.dispatchEvent(new Event('input',{bubbles:true})); " +
                        "window.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,cancelable:true}))})()");
                    await Until(async () => await web.ExecuteScriptAsync(
                        "!!document.querySelector('.note-save[data-state=saved] time[datetime]') && document.getElementById('note-title').value==='桌面保存测试'") == "true",
                        "missing save receipt");
                    await web.ExecuteScriptAsync("window.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,cancelable:true}))");
                    await Until(async () => await web.ExecuteScriptAsync("document.querySelector('.note-save').innerText.includes('没有新修改')") == "true",
                        "missing no-change receipt");
                    Require(await window.Saved(), "clean receipt must not block exit");
                    await web.ExecuteScriptAsync("document.querySelector('aside button[aria-label=搜索]').click()");
                    await Until(async () => await web.ExecuteScriptAsync("!!document.querySelector('.spring-search [cmdk-input]')") == "true",
                        "search dialog");
                    await web.ExecuteScriptAsync("(()=>{const q=document.querySelector('.spring-search [cmdk-input]'); " +
                        "Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(q,'桌面保存测试'); " +
                        "q.dispatchEvent(new Event('input',{bubbles:true}))})()");
                    await Until(async () => await web.ExecuteScriptAsync(
                        "document.querySelector('.search-hit mark')?.textContent==='桌面保存测试'") == "true", "saved title not indexed");
                    await web.ExecuteScriptAsync("document.querySelector('.search-hit').click()");
                    await Until(async () => await web.ExecuteScriptAsync("!document.querySelector('.spring-search')") == "true", "search selection");
                    Console.WriteLine("Desktop Ctrl+S, timestamp, no-change confirmation and search OK");
                    await web.ExecuteScriptAsync("document.querySelector('button[aria-label=置顶收藏]').click()");
                    await Until(async () => await web.ExecuteScriptAsync("!!document.querySelector('button[aria-label=取消置顶]')") == "true" &&
                        NotebookPreferences.Read(Path.Combine(temp, "profile")).Contains("note1"), "desktop notebook pin");
                    await web.ExecuteScriptAsync("document.querySelector('main button[aria-label=笔记总览]').click()");
                    await Until(async () => await web.ExecuteScriptAsync("!!document.querySelector('.note-hub')") == "true", "note overview");
                    await web.ExecuteScriptAsync("document.querySelector('.note-hub button[aria-label=回收站]').click()");
                    await Until(async () => await web.ExecuteScriptAsync("document.querySelector('main').innerText.includes('回收站是空的')") == "true",
                        "cannot read trash through /api/notes");
                    await web.ExecuteScriptAsync("Array.from(document.querySelectorAll('main button')).find(b=>b.innerText==='模板与导入').click()");
                    await Until(async () => await web.ExecuteScriptAsync("!!document.querySelector('[role=dialog] fieldset')") == "true","no template dialog");
                    await web.ExecuteScriptAsync("Array.from(document.querySelectorAll('[role=dialog] button')).find(b=>b.innerText==='创建并打开').click()");
                    await Until(async () => await web.ExecuteScriptAsync("document.getElementById('note-title')?.value==='会议纪要' && document.querySelector('.bn-editor')?.innerText.includes('行动项')") == "true",
                        "could not create meeting notes");
                    await web.ExecuteScriptAsync("document.querySelector('button[aria-label=查找与替换]').click()");
                    await Until(async () => await web.ExecuteScriptAsync("!!document.querySelector('input[aria-label=查找正文]')") == "true", "missing find bar");
                    await web.ExecuteScriptAsync("document.querySelector('.note-tabs button').click()");
                    await Until(async () => await web.ExecuteScriptAsync("!!document.querySelector('button[aria-label=取消置顶]')") == "true","return to pin");
                    await web.ExecuteScriptAsync("document.querySelector('button[aria-label=阅读排版]').click()");
                    await Until(async () => await web.ExecuteScriptAsync("!!document.querySelector('button[aria-label=增大字号]')") == "true", "no layout controls");
                    await web.ExecuteScriptAsync("document.querySelector('button[aria-label=增大字号]').click()");
                    await Until(async () => await web.ExecuteScriptAsync("getComputedStyle(document.querySelector('.bn-editor')).fontSize") == "\"19px\"" &&
                        NotebookPreferences.Read(Path.Combine(temp, "profile")).Contains("\"size\":19"), "desktop font size not saved");
                    await web.ExecuteScriptAsync("document.querySelector('button[aria-label=关闭排版]').click()");
                    Console.WriteLine("Note overview, trash, template creation, find bar and typography OK");
                    await web.ExecuteScriptAsync("document.querySelector('aside button[aria-label=首页]').click()");
                    await Until(async () => await web.ExecuteScriptAsync("!!document.querySelector('.home-review')") == "true",
                        "home after note creation");
                    Console.WriteLine("Bundled home, review, editor and authenticated note creation OK");
                    Require(first.Matches(await Task.Run(() => local.Connect())), "duplicate service");
                    await web.ExecuteScriptAsync("window.__smoke=42");
                    window.Close();
                    Require(!window.Visible && !window.IsDisposed, "close must hide");
                    var elapsed = Stopwatch.StartNew();
                    using (var second = Process.Start(new ProcessStartInfo(path) { UseShellExecute=false }))
                    {
                        await Until(() => Task.FromResult(window.Visible && second.HasExited), "duplicate launch");
                        Require(second.ExitCode == 0, "secondary instance failed");
                    }
                    Console.WriteLine("Desktop reopen: " + elapsed.ElapsedMilliseconds + " ms");
                    notify.ContextMenuStrip.Items[3].PerformClick();
                    Require(!window.Visible, "tray hide");
                    elapsed.Restart();
                    notify.ContextMenuStrip.Items[2].PerformClick();
                    Require(window.Visible, "tray open");
                    Console.WriteLine("Tray reopen: " + elapsed.ElapsedMilliseconds + " ms");
                    await Task.Delay(350);
                    Require(await web.ExecuteScriptAsync("window.__smoke") == "42", "lost page state");
                    Require(first.Matches(local.ReadLock()), "backend changed on reopen");
                    await web.ExecuteScriptAsync("let n=document.createElement('input'); n.id='note-title'; document.body.append(n); " +
                        "setTimeout(()=>{let f=document.createElement('footer');f.innerHTML='<div class=note-save data-state=saved></div>';document.body.append(f)},650)");
                    elapsed.Restart();
                    Require(await window.Saved() && elapsed.ElapsedMilliseconds >= 450, "note debounce");
                    await web.ExecuteScriptAsync("n.remove()");
                    var changed = new LocalService.Endpoint { pid = first.pid, port = first.port, token = "different" };
                    bool refused = false;
                    try { local.Stop(changed, false); } catch (InvalidOperationException) { refused = true; }
                    Require(refused && first.Matches(local.ReadLock()), "stale target accepted");
                    Require(await Task.Run(() => local.Stop(first, false)), "no isolated console");
                    Require(local.ReadLock() == null, "service did not clean up");
                    window.Open();
                    await Until(async () => local.ReadLock() != null && !first.Matches(local.ReadLock()) &&
                        web.Source.AbsoluteUri.StartsWith(local.ReadLock().Url) && web.Visible &&
                        await web.ExecuteScriptAsync("!!document.querySelector('#root aside')") == "true",
                        "did not reconnect to new port");
                    Console.WriteLine("Restart and reconnect succeeded");
                    await web.ExecuteScriptAsync("document.querySelector('aside button[aria-label=笔记]').click()");
                    await Until(async () => await web.ExecuteScriptAsync("!!document.querySelector('button[aria-label=取消置顶]') && !!document.getElementById('note-title')") == "true",
                        "lost active note or pin on port change");
                    await Until(async () => await web.ExecuteScriptAsync("document.querySelector('.bn-editor') && getComputedStyle(document.querySelector('.bn-editor')).fontSize") == "\"19px\"",
                        "lost typography on port change");
                    Console.WriteLine("Active note, pin and typography survived service restart");
                    await Task.Delay(200);
                    window.FormClosed += (sender, ev) => {
                        if (local.ReadLock() != null) result = 0;
                        else Console.Error.WriteLine("desktop exit stopped shared backend");
                    };
                    notify.ContextMenuStrip.Items[5].PerformClick();
                    return;
                }
                catch (Exception ex) { Console.Error.WriteLine(ex.ToString()); Application.ExitThread(); }
            }));
            Application.Run();
        }
        var remaining = local.ReadLock();
        if (remaining != null)
        {
            try { Require(local.Stop(remaining, false), "test service cleanup"); }
            catch (Exception e) { Console.Error.WriteLine(e); return 1; }
        }
        Console.WriteLine(result == 0 ? "PASS" : "FAIL");
        return result;
    }
}
