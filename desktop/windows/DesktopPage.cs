using System;
using System.IO;
using System.Reflection;
using System.Text;
using Microsoft.Web.WebView2.Core;

// 桌面端带自己的静态前端。只响应当前库的主页和打包资产，所有 API 都由原本的本机服务处理。
internal static class DesktopPage
{
    internal const string Document = "desktop.html";
    private static readonly Assembly Bundle = typeof(DesktopPage).Assembly;

    private static string ContentType(string path)
    {
        switch (Path.GetExtension(path))
        {
            case ".js": return "text/javascript; charset=utf-8";
            case ".css": return "text/css; charset=utf-8";
            case ".woff2": return "font/woff2";
            case ".woff": return "font/woff";
            case ".ico": return "image/x-icon";
            case ".svg": return "image/svg+xml";
            case ".png": return "image/png";
            default: return null;
        }
    }

    internal static void Register(CoreWebView2 core, CoreWebView2Environment env, Func<LocalService.Endpoint> active, string profile)
    {
        core.AddWebResourceRequestedFilter("http://127.0.0.1:*/" + Document, CoreWebView2WebResourceContext.Document);
        core.AddWebResourceRequestedFilter("http://127.0.0.1:*/assets/*", CoreWebView2WebResourceContext.All);
        core.AddWebResourceRequestedFilter("https://fonts.googleapis.com/*", CoreWebView2WebResourceContext.Stylesheet);
        core.WebResourceRequested += (s, e) => {
            var endpoint = active();
            if (endpoint == null || e.Request.Method != "GET") return;
            var url = e.Request.Uri;
            if (url.StartsWith("https://fonts.googleapis.com/", StringComparison.Ordinal))
            {
                e.Response = env.CreateWebResourceResponse(new MemoryStream(), 200, "OK", "Content-Type: text/css");
                return;
            }
            if (!url.StartsWith(endpoint.Url, StringComparison.Ordinal)) return;
            string path = url.Substring(endpoint.Url.Length);
            var stream = new MemoryStream();
            string headers;
            if (path == Document)
            {
                // 和服务的 indexPage 同源、同一口令。每次启动在内存中生成，不写入文件或 URL。
                Guid token;
                if (!Guid.TryParseExact(endpoint.token, "D", out token)) return;
                using (var reader = new StreamReader(Bundle.GetManifestResourceStream("web.index.html"), Encoding.UTF8))
                {
                    string html = reader.ReadToEnd().Replace("</head>",
                        "<meta name=\"spring-token\" content=\"" + endpoint.token + "\">" +
                        "<meta name=\"spring-notebook\" content=\"" + System.Net.WebUtility.HtmlEncode(NotebookPreferences.Read(profile)) + "\"></head>");
                    byte[] bytes = Encoding.UTF8.GetBytes(html);
                    stream.Write(bytes, 0, bytes.Length);
                }
                headers = "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nX-Frame-Options: DENY";
            }
            else
            {
                if (!path.StartsWith("assets/", StringComparison.Ordinal)) return;
                var type = ContentType(path);
                if (type == null) return;
                using (var asset = Bundle.GetManifestResourceStream("web." + path))
                {
                    if (asset == null) return;
                    asset.CopyTo(stream);
                }
                headers = "Content-Type: " + type + "\r\nCache-Control: private, max-age=31536000, immutable";
            }
            stream.Position = 0;
            e.Response = env.CreateWebResourceResponse(stream, 200, "OK", headers + "\r\nX-Content-Type-Options: nosniff");
        };
    }
}
