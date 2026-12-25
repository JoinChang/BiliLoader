// 运行在 Electron Preload 环境下的插件脚本
contextBridge.exposeInMainWorld("__account_switcher__", {
  getAccounts: () => ctx.ipc.invoke("getAccounts"),
  getCurrentMid: () => ctx.ipc.invoke("getCurrentMid"),
  saveCurrentAccount: () => ctx.ipc.invoke("saveCurrentAccount"),
  switchAccount: (mid) => ctx.ipc.invoke("switchAccount", mid),
  removeAccount: (mid) => ctx.ipc.invoke("removeAccount", mid),
  addAccount: () => ctx.ipc.invoke("addAccount"),
  onAccountsChanged: (callback) => {
    ipcRenderer.on("BiliLoader.account-switcher.accountsChanged", callback);
    return () => ipcRenderer.removeListener("BiliLoader.account-switcher.accountsChanged", callback);
  },
});
