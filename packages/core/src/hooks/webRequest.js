const log = require("../init/clientLog.js");

// 每个 session 只有一个监听位置。保留客户端最近的注册，最后一条规则关闭时还原。
const rules = new Set();
const sessions = new Map();

function patternToRegExp(pattern) {
  if (pattern === "<all_urls>") return /^/;
  const m = /^([^:]+):\/\/([^/]*)(\/.*)$/.exec(pattern);
  if (!m) return null;

  const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  const scheme = m[1] === "*" ? "https?" : esc(m[1]);

  let host;
  if (m[2] === "*") host = "[^/]*";
  else if (m[2].startsWith("*.")) host = "(?:[^/]*\\.)?" + esc(m[2].slice(2));
  else host = esc(m[2]);

  const path = esc(m[3]).replace(/\*/g, ".*");
  return new RegExp(`^${scheme}://${host}(?::\\d+)?${path}$`);
}

function install(state) {
  const active = [...rules].filter(rule => rule.active);
  if (!active.length) {
    if (state.installed) {
      state.real(...state.clientArgs);
      state.installed = false;
    }
    return;
  }
  const [filter, listener] = state.clientArgs.length === 2
    ? state.clientArgs : [null, state.clientArgs[0]];
  const clientUrls = listener ? filter?.urls || ["<all_urls>"] : [];
  const clientPatterns = clientUrls.map(patternToRegExp).filter(Boolean);
  const urls = new Set([...active.flatMap(rule => rule.patterns), ...clientUrls]);
  state.real({ urls: [...urls] }, (details, callback) => {
    for (const rule of active) {
      if (!rule.matchers.some(re => re.test(details.url))) continue;
      try {
        const result = rule.handler(details);
        if (result) return callback(result);
      } catch (error) {
        log.error(`[BiliLoader] 插件 ${rule.id} 的网络规则执行失败`, error);
      }
    }
    if (listener && clientPatterns.some(re => re.test(details.url))) {
      return listener(details, callback);
    }
    callback({});
  });
  state.installed = true;
}

exports.observeSession = session => {
  if (!rules.size || sessions.has(session)) return;
  const wr = session.webRequest;
  const original = wr.onBeforeRequest;
  const state = { original, real: original.bind(wr), clientArgs: [null], installed: false };
  state.register = (...args) => {
    state.clientArgs = args;
    if (!state.installed) return state.real(...args);
    install(state);
  };
  wr.onBeforeRequest = state.register;
  sessions.set(session, state);
  install(state);
};

exports.addRule = (id, { patterns, handler, enabled }, config) => {
  const matchers = patterns.map(patternToRegExp);
  if (!patterns.length || matchers.includes(null)) throw new Error("网络请求匹配模式无效");
  if (typeof handler !== "function" || typeof enabled !== "function") throw new Error("网络请求规则缺少处理函数");
  const rule = { id, patterns, handler, matchers, active: enabled() };
  rules.add(rule);
  for (const state of sessions.values()) install(state);
  const unsubscribe = config.onChange(() => {
    const active = enabled();
    if (active === rule.active) return;
    rule.active = active;
    for (const state of sessions.values()) install(state);
  });
  return () => {
    unsubscribe();
    rules.delete(rule);
    for (const [session, state] of sessions) {
      install(state);
      if (!rules.size && session.webRequest.onBeforeRequest === state.register) {
        session.webRequest.onBeforeRequest = state.original;
      }
    }
    if (!rules.size) sessions.clear();
  };
};
