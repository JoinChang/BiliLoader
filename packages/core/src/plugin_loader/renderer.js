export const rendererErrors = Object.create(null);

function report(id, stage, error) {
  rendererErrors[id] = stage + "：" + (error?.message || String(error));
  console.error(`[Renderer] 插件 ${id} ${stage} 执行失败`, error);
}

function scopedContext(ctx, signal) {
  return {
    ...ctx,
    signal,
    onDispose(cleanup) {
      const dispose = () => {
        try {
          cleanup();
        } catch (error) {
          report(ctx.pluginId, "清理资源", error);
        }
      };
      if (signal.aborted) dispose();
      else signal.addEventListener("abort", dispose, { once: true });
    },
  };
}

export class PluginRendererLoader {
  // 每个插件串行处理自己的导航。只有声明依赖的插件才等待彼此。
  jobs = new Map();
  scopes = new Map();

  initialize() {
    for (const id of BiliLoader.pluginOrder) {
      const scope = { lifetime: new AbortController(), page: null };
      this.scopes.set(id, scope);
      const plugin = BiliLoader.plugins[id];
      const deps = plugin.manifest.dependencies || [];
      const ready = Promise.all(deps.map(dep => this.jobs.get(dep)));
      this.jobs.set(id, ready.then(() => {
        if (!scope.lifetime.signal.aborted) return this.activate(id, plugin, scope.lifetime);
      }));
    }
    this.unsubscribe = BiliLoader.api.onPluginsStopped(ids => {
      for (const id of ids) {
        rendererErrors[id] = "主进程已停止此插件";
        this.stop(id);
      }
    });
    return Promise.all(this.jobs.values());
  }

  async activate(id, plugin, controller) {
    const preloadError = window.BiliLoaderPreloadErrors?.[id];
    if (preloadError) report(id, "preload", preloadError);
    if (preloadError || BiliLoader.pluginErrors[id]) return;
    const failed = plugin.manifest.dependencies?.find(dep => rendererErrors[dep] || BiliLoader.pluginErrors[dep]);
    if (failed) {
      report(id, "依赖加载失败", failed);
      return;
    }
    const path = plugin.path.injects.renderer;
    if (!path) return;
    try {
      const module = await import(`bililoader:///${path}`);
      if (controller.signal.aborted) return;
      const config = new window.BiliConfigManager(id, module.configDefaults);
      const ctx = scopedContext({
        pluginId: id,
        manifest: plugin.manifest,
        config,
        assets: new window.BiliAssetsManager(id),
      }, controller.signal);
      ctx.onDispose(() => config.dispose());
      await config.load();
      if (controller.signal.aborted) return;
      await module.onReady?.(ctx);
      if (!controller.signal.aborted) return { id, module, ctx, page: null };
    } catch (error) {
      controller.abort();
      report(id, "initialize", error);
    }
  }

  async call(entry, hook, arg, signal) {
    if (!entry.module[hook]) return;
    try {
      await entry.module[hook](arg, scopedContext(entry.ctx, signal));
    } catch (error) {
      if (!signal.aborted || error?.name !== "AbortError") report(entry.id, hook, error);
    }
  }

  async loadPage(entry, page) {
    if (!entry || page.signal.aborted) return entry;
    const scope = this.scopes.get(entry.id);
    if (!scope) return;
    if (entry.page) {
      await this.call(entry, "onPageUnloaded", entry.page.url, entry.page.signal);
      entry.page = null;
    }
    if (scope.lifetime.signal.aborted) return;
    if (page.signal.aborted) return entry;
    // 单个插件停止时只取消自己的页面任务，其他插件仍在使用当前路由。
    const controller = new AbortController();
    scope.page = controller;
    const { signal } = controller;
    page.signal.addEventListener("abort", () => controller.abort(), { once: true, signal });
    entry.page = { url: page.url, signal };
    await this.call(entry, "onPageLoaded", page.url, signal);
    if (signal.aborted) return entry;
    const view = await page.view;
    if (view && !signal.aborted && entry.module.onSettingsPageLoaded) {
      await this.call(entry, "onSettingsPageLoaded", view.forPlugin(signal), signal);
    }
    return entry;
  }

  navigate(page) {
    for (const [id, previous] of this.jobs) {
      const deps = BiliLoader.plugins[id].manifest.dependencies || [];
      const next = Promise.all([previous, ...deps.map(dep => this.jobs.get(dep))]);
      this.jobs.set(id, next.then(([entry]) => this.loadPage(entry, page)));
    }
    return Promise.all(this.jobs.values());
  }

  stop(id) {
    const scope = this.scopes.get(id);
    if (!scope) return;
    this.scopes.delete(id);
    this.jobs.delete(id);
    scope.page?.abort();
    scope.lifetime.abort();
  }

  dispose() {
    this.unsubscribe();
    for (const id of [...this.scopes.keys()].reverse()) this.stop(id);
  }
}
