const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { getProfilePath } = require("./init/paths.js");

const MCP_DEBUG_CONTENT_TYPE = "application/vnd.bililoader.eval+json";
const MCP_DEBUG_MAX_BYTES = 1024 * 1024;

const profilePath = getProfilePath();

// 只在暂存更新存在时预加载更新器。成功后从磁盘重新执行入口及其核心依赖。
if (fs.existsSync(path.join(profilePath, "pending-update"))) {
  const { applyPendingUpdate } = require("./init/updater.js");
  if (applyPendingUpdate(profilePath, path.resolve(__dirname, "../../.."))) {
    for (const file of Object.keys(require.cache)) {
      if (file.startsWith(__dirname + path.sep)) delete require.cache[file];
    }
    return require(__filename);
  }
}

const { log } = require("./logger.js");

// 读取配置（仅读一次）
let globalConfig = {};
try {
  const configPath = path.join(profilePath, "config.json");
  if (fs.existsSync(configPath)) {
    globalConfig = JSON.parse(fs.readFileSync(configPath, "utf-8")) ?? {};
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
try {
  require("./plugin_loader/manager.js").applyPendingChanges();
  loadPluginsIfEnabled();
} catch (error) {
  log("插件加载中断，继续启动客户端:", error.message);
}

// 注入 BrowserWindow hook 和 Preload
require("./hooks/window.js");

// 主进程调试服务
if (globalConfig.enableMcpServer) {
  try {
    const { app } = require("electron");
    const debugPort = Number(globalConfig.mcpDebugPort || 9222) + 1;
    const expectedHost = `127.0.0.1:${debugPort}`;
    const debugToken = crypto.randomBytes(32).toString("hex");
    const expectedAuth = Buffer.from(`Bearer ${debugToken}`, "utf8");
    const tokenPath = path.join(profilePath, "mcp-debug.token");

    const cleanupTokenFile = () => {
      try {
        const current = JSON.parse(fs.readFileSync(tokenPath, "utf8"));
        if (current?.pid === process.pid && current.token === debugToken) {
          fs.rmSync(tokenPath, { force: true });
        }
      } catch (error) {
        if (error.code !== "ENOENT") log("清理主进程调试令牌失败:", error.message);
      }
    };

    const server = require("http").createServer((req, res) => {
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
    });
    server.on("error", (error) => log("主进程调试服务出错:", error.message));
    server.listen(debugPort, "127.0.0.1", () => {
      try {
        fs.mkdirSync(profilePath, { recursive: true });
        fs.writeFileSync(
          tokenPath,
          JSON.stringify({ port: debugPort, token: debugToken, pid: process.pid }),
          { encoding: "utf8", mode: 0o600 }
        );
      } catch (error) {
        server.close();
        log("保存主进程调试令牌失败:", error.message);
        return;
      }
      // 客户端可能在 before-quit 后直接结束进程，等同步监听器有机会取消退出后再清理。
      app.on("before-quit", (event) => {
        setImmediate(() => {
          if (!event.defaultPrevented) cleanupTokenFile();
        });
      });
      app.once("will-quit", cleanupTokenFile);
      process.once("exit", cleanupTokenFile);
      log(`主进程调试服务已启动: http://127.0.0.1:${debugPort}`);
    });
  } catch (error) {
    log("启动主进程调试服务失败:", error.message);
  }
}

// 打开主程序
log("正在启动客户端...");
require("./hooks/clientVersion.js").startClient(globalConfig.blockAppUpdate);
