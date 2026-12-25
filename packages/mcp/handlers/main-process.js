// 主进程 JS 执行（通过 entry.js 启动的 HTTP 调试服务）
const fs = require("fs");
const http = require("http");
const path = require("path");
const { text } = require("./utils.js");
const { getProfilePath } = require("../../core/src/init/paths.js");

const MCP_DEBUG_CONTENT_TYPE = "application/vnd.bililoader.eval+json; charset=utf-8";

function getDebugPort() {
  return parseInt(process.env.CDP_PORT || "9222", 10) + 1;
}

function readDebugToken(expectedPort) {
  const tokenPath = path.join(getProfilePath(), "mcp-debug.token");
  const raw = JSON.parse(fs.readFileSync(tokenPath, "utf8"));
  if (!raw || typeof raw.token !== "string" || !raw.token) {
    throw new Error("主进程调试令牌格式无效");
  }
  if (raw.port && raw.port !== expectedPort) {
    throw new Error(`调试端口不匹配（令牌端口 ${raw.port}，当前目标 ${expectedPort}）`);
  }
  return raw.token;
}

async function handleExecuteMainJs(args) {
  const { expression } = args;
  const port = getDebugPort();
  let token;
  try {
    token = readDebugToken(port);
  } catch (e) {
    return text(`无法读取主进程调试令牌: ${e.message}\n请确认已启用 MCP 调试服务器并重启哔哩哔哩客户端`);
  }

  return new Promise((resolve) => {
    const payload = JSON.stringify({ expression });
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method: "POST",
      headers: {
        "Content-Type": MCP_DEBUG_CONTENT_TYPE,
        "Authorization": `Bearer ${token}`,
        "Content-Length": Buffer.byteLength(payload),
      },
    }, (res) => {
      let data = "";
      res.on("data", c => data += c);
      res.on("end", () => {
        try {
          const result = JSON.parse(data);
          if (result.ok) {
            const val = result.result;
            if (typeof val === "object" && val !== null) {
              resolve(text(JSON.stringify(val, null, 2)));
            } else {
              resolve(text(String(val ?? "undefined")));
            }
          } else {
            resolve(text(`错误: ${result.error}`));
          }
        } catch (e) {
          resolve(text(data || `连接失败: ${e.message}`));
        }
      });
    });

    req.on("error", (e) => {
      resolve(text(`无法连接主进程调试服务 (127.0.0.1:${port}): ${e.message}\n请确认已启用 MCP 调试服务器`));
    });

    req.setTimeout(30000, () => {
      req.destroy();
      resolve(text("主进程执行超时"));
    });

    req.write(payload);
    req.end();
  });
}

module.exports = { handleExecuteMainJs };
