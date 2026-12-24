# BiliLoader

BiliLoader 是一款为哔哩哔哩 PC 客户端实现的插件加载器。

纯个人兴趣项目，仅供学习交流使用。同时该项目处于早期开发阶段，部分接口随时可能会变更。

## 功能

- 插件管理（启停、卸载、本地 ZIP 导入、GitHub 仓库 / ZIP 链接 / 插件源安装与更新）
- 过滤广告 / 推广视频
- 过滤播放器右侧广告
- 视频高级过滤
- 图片浏览增强（动态 / 视频评论）
- 自定义视频 / 直播 CDN 线路
- 隐身进入直播间
- 多账号切换
- 解锁同时下载数量
- 自定义客户端休眠时间
- 禁用客户端自动更新
- 精简页面功能
- 显示 AV 号
- 去除分享链接跟踪参数

## 安装方法

将 BiliLoader 解压到固定目录并保留。完全退出哔哩哔哩后，按下表安装。安装脚本会自动查找客户端，使用客户端自带的运行环境离线安装。

| 平台 | 在 BiliLoader 目录中安装 | 安装后启动 |
| --- | --- | --- |
| Windows | 双击 `setup.cmd`，也可将客户端目录或 `哔哩哔哩.exe` 拖到脚本上 | 原来的哔哩哔哩快捷方式 |
| Linux（msojocs/bilibili-linux 解压版） | `sh setup.sh`，或 `sh setup.sh "/路径/到/bilibili"` 指定含 `app` 和 `electron` 的目录 | 应用菜单中的「哔哩哔哩 (BiliLoader)」 |
| macOS（实验性） | `sh setup.sh`，或 `sh setup.sh "/Applications/哔哩哔哩.app"` | 本地签名的副本 `~/Applications/哔哩哔哩 (BiliLoader).app` |

启动后在设置中查看 BiliLoader 标签页。已安装 Node.js 的用户也可以运行 `npm run setup`，或用 `npm run setup -- --app "客户端路径"` 指定安装位置。

Windows 通过客户端内置更新器安装新版后会自动恢复注入。独立安装包覆盖安装或 macOS 原版更新后，请重新运行安装脚本。Linux 移植版的启动入口直接加载原目录中的客户端，移动客户端后请重新运行脚本。

## 数据目录

BiliLoader 的用户数据目录：

- Windows: `%APPDATA%\BiliLoader`
- Linux / macOS: `~/.config/BiliLoader`

修改环境变量 `BILILOADER_PROFILE` 可以自定义数据目录。

```text
%APPDATA%\BiliLoader/
    ├─plugins/              // 用户插件目录
    ├─data/                 // 插件数据目录
    └─config.json           // BiliLoader 配置文件
```

> 内置插件位于代码目录的 `plugins/` 下，用户插件放在数据目录的 `plugins/` 下。同 ID 的用户插件会覆盖内置插件。

## 插件开发

插件目录结构：

```text
example-plugin/
    ├─src/
    │   ├─main.js           // 运行在 Electron 主进程下的插件入口
    │   ├─preload.js        // Electron 主进程与渲染进程交互的桥梁
    │   └─renderer.js       // 运行在 Electron 渲染进程下的页面脚本
    └─manifest.json         // 存放插件信息
```

## 特别鸣谢

[LiteLoaderQQNT](https://github.com/LiteLoaderQQNT/LiteLoaderQQNT) - 该项目受到了 LiteLoaderQQNT 的启发，感谢他们的开源工作。
