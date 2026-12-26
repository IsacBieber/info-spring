using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class SpringWindow : Form
{
    private readonly LocalService service;
    private readonly string profile;
    private readonly NotifyIcon tray;
    private readonly ContextMenuStrip menu = new ContextMenuStrip();
    private readonly Label message = new Label();
    private readonly LinkLabel retry = new LinkLabel();
    private readonly Panel cover = new Panel();
    private WebView2 web;
    private LocalService.Endpoint current;
    private RegisteredWaitHandle registration;
    private bool connecting, quitting, closing;

    internal SpringWindow(LocalService local, string dataPath)
    {
        service = local;
        profile = dataPath;
        Text = "Info Spring";
        Icon = new Icon(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "InfoSpring.ico"), 32, 32);
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        Font = new Font("Microsoft YaHei UI", 10);
        bool dark = LocalService.DarkAppearance();
        BackColor = dark ? Color.FromArgb(20, 20, 20) : Color.FromArgb(248, 248, 250);
        ForeColor = dark ? Color.FromArgb(237, 237, 238) : Color.FromArgb(32, 33, 38);
        var area = Screen.FromPoint(Cursor.Position).WorkingArea;
        Size = new Size(Math.Min(1250, area.Width - 48), Math.Min(830, area.Height - 48));
        MinimumSize = new Size(600, 400);
        BuildCover(dark);

        var status = menu.Items.Add("Info Spring");
        status.Enabled = false;
        menu.Items.Add(new ToolStripSeparator());
        var open = menu.Items.Add("打开 Info Spring", null, (s,e) => Open());
        open.Font = new Font(menu.Font, FontStyle.Bold);
        var hide = menu.Items.Add("隐藏窗口", null, (s,e) => Hide());
        menu.Items.Add(new ToolStripSeparator());
        var quit = menu.Items.Add("退出桌面端（保留后台）", null, async (s,e) => await Quit(false));
        var stop = menu.Items.Add("停止后台并退出…", null, async (s,e) => await Quit(true));
        menu.Opening += (s,e) => {
            status.Text = connecting ? "正在连接本机服务…" : ServiceStatus();
            hide.Enabled = Visible;
            stop.Enabled = !connecting && !quitting;
            quit.Enabled = !quitting;
        };
        tray = new NotifyIcon { Icon = Icon, Text = Text, ContextMenuStrip = menu, Visible = true };
        tray.MouseClick += (s,e) => { if (e.Button == MouseButtons.Left) Open(); };
        FormClosing += (s,e) => {
            if (e.CloseReason == CloseReason.UserClosing && !closing) { e.Cancel = true; Hide(); }
        };
        FormClosed += (s,e) => Application.ExitThread();
    }

    private string ServiceStatus()
    {
        try
        {
            var info = service.ReadLock();
            if (info != null)
                using (var p = Process.GetProcessById(info.pid))
                    if (!p.HasExited && p.ProcessName == "spring") return "本机服务运行中   ·   " + info.port;
        }
        catch (Exception) { }
        return "本机服务未连接";
    }

    private void BuildCover(bool dark)
    {
        cover.Dock = DockStyle.Fill;
        cover.BackColor = BackColor;
        var logo = new PictureBox { Size = new Size(76, 76), SizeMode = PictureBoxSizeMode.Zoom };
        using (var icon = new Icon(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "InfoSpring.ico"), 96, 96))
            logo.Image = icon.ToBitmap();
        var title = new Label { Text = Text, AutoSize = true, Font = new Font("Segoe UI", 17, FontStyle.Bold) };
        message.Text = "正在打开本地知识库…";
        message.ForeColor = dark ? Color.FromArgb(172, 172, 178) : Color.FromArgb(101, 101, 112);
        message.TextAlign = ContentAlignment.TopCenter;
        retry.Text = "重新连接";
        retry.LinkColor = dark ? Color.FromArgb(172, 175, 255) : Color.FromArgb(76, 80, 200);
        retry.AutoSize = true;
        retry.Visible = false;
        retry.LinkClicked += (s,e) => Open();
        cover.Controls.AddRange(new Control[] { logo, title, message, retry });
        cover.Resize += (s,e) => {
            int x = cover.Width / 2, y = cover.Height / 2;
            logo.Location = new Point(x - logo.Width/2, y - 113);
            title.Location = new Point(x - title.PreferredWidth/2, y - 26);
            message.SetBounds(30, y + 24, Math.Max(30, cover.Width - 60), 62);
            retry.Location = new Point(x - retry.PreferredWidth/2, y + 94);
        };
        Controls.Add(cover);
    }

    internal void Listen(EventWaitHandle wake)
    {
        var handle = Handle;
        registration = ThreadPool.RegisterWaitForSingleObject(wake, (state, timeout) => {
            try { BeginInvoke((Action)Open); }
            catch (InvalidOperationException) { } // 正在退出
        }, null, Timeout.Infinite, false);
    }

    internal void Open()
    {
        if (quitting || closing) return;
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        if (!connecting) Connect();
    }

    // 窗口先显示。WebView 和后端并行启动，恢复窗口时不重新加载已连接的页面。
    private async void Connect()
    {
        connecting = true;
        retry.Visible = false;
        message.Text = "正在打开本地知识库…";
        try
        {
            var endpoint = Task.Run(() => service.Connect());
            var browser = PrepareBrowser();
            await Task.WhenAll(endpoint, browser);
            if (closing) return;
            var next = await endpoint;
            if (next.Matches(current) && !cover.Visible) return;
            if (current != null && !await Saved()) return;
            current = next;
            cover.Show();
            web.CoreWebView2.Navigate(current.Url + DesktopPage.Document);
        }
        catch (Exception e) { if (!closing) Error(e.Message); }
        finally { connecting = false; }
    }

    private void Error(string reason)
    {
        message.Text = reason;
        retry.Visible = true;
        cover.Show();
        cover.BringToFront();
    }

    private async Task PrepareBrowser()
    {
        if (web != null && web.CoreWebView2 != null) return;
        if (web != null) web.Dispose();
        web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor };
        Controls.Add(web);
        cover.BringToFront();
        var env = await CoreWebView2Environment.CreateAsync(null, profile);
        if (closing) return;
        await web.EnsureCoreWebView2Async(env);
        if (closing) return;
        var core = web.CoreWebView2;
        core.Settings.AreHostObjectsAllowed = false;
        // 仅接收本窗口的笔记视图偏好，不开放宿主对象或系统操作。
        NotebookPreferences.Register(core, () => current, profile);
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        DesktopPage.Register(core, env, () => current, profile);
        core.NavigationStarting += (s,e) => {
            if (current != null && e.Uri.StartsWith(current.Url, StringComparison.Ordinal)) return;
            e.Cancel = true;
            if (e.IsUserInitiated) ExternalLink(e.Uri);
        };
        core.NewWindowRequested += (s,e) => {
            e.Handled = true;
            if (e.IsUserInitiated) ExternalLink(e.Uri);
        };
        core.DOMContentLoaded += (s,e) => {
            if (current != null && core.Source.StartsWith(current.Url, StringComparison.Ordinal))
            {
                cover.Hide();
                if (Visible) web.Focus();
            }
        };
        core.NavigationCompleted += (s,e) => {
            if (!e.IsSuccess && e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                Error("无法打开本地知识库，请重新连接。");
        };
        core.WindowCloseRequested += (s,e) => Hide();
    }

    private static void ExternalLink(string value)
    {
        Uri url;
        if (!Uri.TryCreate(value, UriKind.Absolute, out url) ||
            (url.Scheme != "https" && url.Scheme != "http")) return;
        try { Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true }); }
        catch (System.ComponentModel.Win32Exception) { }
    }

    // 编辑器有 600 ms 自动保存延迟。仅在即将销毁页面时检查，不影响普通隐藏和恢复。
    internal async Task<bool> Saved()
    {
        if (web == null || web.CoreWebView2 == null) return true;
        // 按 Ctrl+S 后短暂显示“没有新修改”。退出判断只看保存状态，不能依赖界面文案。
        const string check = "!document.documentElement.hasAttribute('data-note-pending') && !document.querySelector('[data-review-dirty=true]') && (!document.querySelector('#note-title') || " +
            "!!document.querySelector('footer .note-save:is([data-state=saved],[data-state=newer])'))";
        try
        {
            for (int i = 0; i < 8; ++i)
            {
                if (await web.ExecuteScriptAsync(check) == "true") return true;
                await Task.Delay(250);
            }
        }
        catch (InvalidOperationException) { }
        return MessageBox.Show("笔记可能未保存或评审意见尚未提交。继续会丢失这些修改，仍要继续吗？",
            Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
    }

    private async Task Quit(bool stop)
    {
        if (quitting || closing) return;
        quitting = true;
        try
        {
            var target = stop ? service.ReadLock() : null;
            if (target != null && MessageBox.Show(
                "将停止这个库的共享后台并退出桌面端。其他窗口将断开，下一次 MCP 访问库时会自动启动后台。继续吗？",
                Text, MessageBoxButtons.OKCancel, MessageBoxIcon.Question,
                MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
            if (web != null) web.Enabled = false;
            if (!await Saved()) return;
            if (target != null && !await Task.Run(() => service.Stop(target, false)))
            {
                if (MessageBox.Show("该后台没有独立控制台，无法正常通知退出。强制停止可能中断写入，请先确认其他窗口和 MCP 已停止操作。是否强制停止？",
                    Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning,
                    MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
                await Task.Run(() => service.Stop(target, true));
            }
            closing = true;
            Close();
        }
        catch (Exception e) { MessageBox.Show(e.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Warning); }
        finally
        {
            if (!closing && web != null && !web.IsDisposed) web.Enabled = true;
            quitting = false;
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            if (registration != null) registration.Unregister(null);
            if (tray != null) tray.Dispose();
            menu.Dispose();
        }
        base.Dispose(disposing);
    }
}
