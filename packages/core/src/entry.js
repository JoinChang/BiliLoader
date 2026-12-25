const { log } = require("./logger.js");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { getProfilePath } = require("./init/paths.js");

const MCP_DEBUG_CONTENT_TYPE = "application/vnd.bililoader.eval+json";
const MCP_DEBUG_MAX_BYTES = 1024 * 1024;

const profilePath = getProfilePath();

// 检查并应用待处理的更新
const { applyPendingUpdate } = require("./init/updater.js");
const homePath = path.resolve(__dirname, "../../..");
applyPendingUpdate(profilePath, homePath);

// 读取配置（仅读一次）
let globalConfig = {};
try {
  const configPath = path.join(profilePath, "config.json");
  if (fs.existsSync(configPath)) {
    globalConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
  }
} catch {}

// MCP 调试端口
if (globalConfig.enableMcpServer) {
  const { app } = require("electron");
  app.commandLine.appendSwitch("remote-debugging-port", String(globalConfig.mcpDebugPort || 9222));
  log(`MCP 调试端口已开启: ${globalConfig.mcpDebugPort || 9222}`);
}

// 初始化 BiliLoader 对象
log("初始化中...");
require("./init/main.js");

// 加载插件
const { loadPluginsIfEnabled } = require("./plugin_loader/manifest.js");
loadPluginsIfEnabled();

// 注入 BrowserWindow hook 和 Preload
require("./hooks/window.js");

// 主进程调试服务
if (globalConfig.enableMcpServer) {
  try {
    const { app } = require("electron");
    const debugPort = (globalConfig.mcpDebugPort || 9222) + 1;
    const expectedHost = `127.0.0.1:${debugPort}`;
    const debugToken = crypto.randomBytes(32).toString("hex");
    const expectedAuth = Buffer.from(`Bearer ${debugToken}`, "utf8");
    const tokenPath = path.join(profilePath, "mcp-debug.token");

    fs.mkdirSync(profilePath, { recursive: true });
    fs.writeFileSync(
      tokenPath,
      JSON.stringify({ port: debugPort, token: debugToken, pid: process.pid }),
      { encoding: "utf8", mode: 0o600 }
    );
    const cleanupTokenFile = () => {
      try {
        const current = JSON.parse(fs.readFileSync(tokenPath, "utf8"));
        if (current?.pid === process.pid) fs.rmSync(tokenPath, { force: true });
      } catch {}
    };
    app.once("will-quit", cleanupTokenFile);
    process.once("exit", cleanupTokenFile);

    require("http").createServer((req, res) => {
      if (req.method !== "POST") {
        res.writeHead(405);
        res.end();
        return;
      }
      if (req.headers.host !== expectedHost) {
        res.writeHead(403);
        res.end();
        return;
      }
      const secFetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
      if (req.headers.origin || (secFetchSite && secFetchSite !== "none")) {
        res.writeHead(403);
        res.end();
        return;
      }
      const contentType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
      if (contentType !== MCP_DEBUG_CONTENT_TYPE) {
        res.writeHead(415);
        res.end();
        return;
      }
      const authHeader = Buffer.from(String(req.headers.authorization || ""), "utf8");
      if (authHeader.length !== expectedAuth.length || !crypto.timingSafeEqual(authHeader, expectedAuth)) {
        res.writeHead(401);
        res.end();
        return;
      }

      const chunks = [];
      let receivedBytes = 0;
      let aborted = false;
      req.on("data", (chunk) => {
        if (aborted) return;
        receivedBytes += chunk.length;
        if (receivedBytes > MCP_DEBUG_MAX_BYTES) {
          aborted = true;
          res.writeHead(413);
          res.end();
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (aborted) return;
        res.setHeader("Content-Type", "application/json");
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (typeof payload?.expression !== "string") {
            res.writeHead(400);
            res.end(JSON.stringify({ ok: false, error: "缺少有效的 expression 字段" }));
            return;
          }
          globalThis.__require = require;
          const result = (0, eval)(payload.expression);
          Promise.resolve(result).then(val => {
            res.end(JSON.stringify({ ok: true, result: val }));
          }).catch(err => {
            res.end(JSON.stringify({ ok: false, error: err.message }));
          });
        } catch (e) {
          res.end(JSON.stringify({ ok: false, error: e.message }));
        }
      });
    }).listen(debugPort, "127.0.0.1", () => {
      log(`主进程调试服务已启动: http://127.0.0.1:${debugPort}`);
    });
  } catch {}
}

// 打开主程序
log("正在启动客户端...");
require("./hooks/clientVersion.js").startClient(globalConfig.blockAppUpdate);
