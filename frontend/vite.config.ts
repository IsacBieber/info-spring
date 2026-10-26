import path from "node:path"
import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"

// 开发时：/api 转给本机的 Info Spring 服务（端口在 ~/info-spring/service.lock 里，用 SPRING_PORT 传进来），
// 写操作的口令用 VITE_SPRING_TOKEN 给。服务只认同源的写请求，所以转发时去掉浏览器带的 Origin。
const port = process.env.SPRING_PORT

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  server: port
    ? {
        proxy: {
          "/api": {
            target: `http://127.0.0.1:${port}`,
            configure: (proxy) => proxy.on("proxyReq", (req) => req.removeHeader("origin")),
          },
        },
      }
    : undefined,
})
