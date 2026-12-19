using System;
using System.IO;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;

// 浏览器按端口分隔 localStorage。桌面版把笔记视图状态放在每个库独立的 WebView 配置目录里。
// 不保存笔记标题、正文或口令。限定来源和数据形状，不接受页面指定路径。
internal static class NotebookPreferences
{
    private const int Limit = 131072;
    private sealed class Message
    {
        public string token { get; set; }
        public string notebook { get; set; }
    }

    private static string FileName(string profile) { return Path.Combine(profile, "notebook-v1.json"); }

    internal static string Read(string profile)
    {
        try
        {
            var file = new FileInfo(FileName(profile));
            if (file.Exists && file.Length <= Limit) return File.ReadAllText(file.FullName);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        return "{}";
    }

    internal static void Register(CoreWebView2 core, Func<LocalService.Endpoint> active, string profile)
    {
        core.Settings.IsWebMessageEnabled = true;
        core.WebMessageReceived += (s, e) => {
            var endpoint = active();
            if (endpoint == null || e.Source.Split('#')[0] != endpoint.Url + DesktopPage.Document) return;
            var raw = e.WebMessageAsJson;
            if (raw == null || raw.Length > Limit) return;
            try
            {
                var serializer = new JavaScriptSerializer { MaxJsonLength = Limit, RecursionLimit = 8 };
                var message = serializer.Deserialize<Message>(raw);
                if (message == null || message.token != endpoint.token || string.IsNullOrEmpty(message.notebook)) return;
                // 笔记 ID 是 note + 数字。限制可写字符，拒绝额外字段、正文和任意字符串。
                var data = message.notebook;
                if (!System.Text.RegularExpressions.Regex.IsMatch(data,
                    @"\A(?:[\[\]{},:0-9]|""(?:tabs|pins|current|positions|paper|face|size|leading|width|note[0-9]+)"")+\z",
                    System.Text.RegularExpressions.RegexOptions.None, TimeSpan.FromMilliseconds(50))) return;
                var file = FileName(profile);
                string tmp = file + ".tmp";
                File.WriteAllText(tmp, data);
                if (File.Exists(file)) File.Replace(tmp, file, null);
                else File.Move(tmp, file);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            catch (System.Text.RegularExpressions.RegexMatchTimeoutException) { }
        };
    }
}
