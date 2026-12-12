# openCodexMicro

**把 Ulanzi D200 变成 Codex Micro，再加上足以完整操控 Codex Desktop 的常用按键。**

[English](README.md)

![Ulanzi D200 上的 openCodexMicro](docs/images/codex-keyboard-hero.png)

openCodexMicro 为 Codex Desktop 提供一块专用硬件控制面板：直接查看最近任务的运行状态，一键切换任务，并把最高频的 Codex 操作放到手边。

## 实现的功能

| 功能 | 行为 |
| --- | --- |
| 五个实时任务键 | 跟随 Codex Micro 的任务来源，支持本机和 Codex 管理的 SSH 任务，显示空闲、运行、完成、等待输入或审批、错误等状态 |
| 一键切换任务 | 打开实体按键当前显示的准确任务 |
| Codex 常用控制 | Fast、Pin、New、Fork、Steer、Mic 和 Submit |
| Usage 显示 | 展示 OpenAI 当前周窗口的剩余额度，不预测未来周期 |
| 时钟与 Focus | 保留 D200 固件时钟，按下可聚焦 Codex |
| Renderer 原生集成 | 直接读取 Codex 的任务顺序、状态和选中项，由 Codex 解析对应项目和主机 |
| 响应式显示 | 只传输发生变化的键，并始终优先处理实体输入 |
| HID 恢复 | 每次 daemon 启动或 D200 重连都把 framebuffer 视为未知，完整上传当前 profile 后再提交新的按键映射 |

![openCodexMicro 平面键位示意图](docs/images/open-codex-micro-layout.png)

![桌面环境中的 openCodexMicro](docs/images/codex-keyboard-workspace.png)

这是非官方项目，目前支持 **macOS、Codex Desktop 和 Ulanzi D200**。
整个项目由 Codex 纯 vibe coding 完成。

## 安装

要求：

- 已安装 Codex Desktop 的 macOS
- 通过 USB 连接的 Ulanzi D200
- Node.js 20+
- 支持 `venv` 的 Python 3.11+

克隆仓库后运行：

```bash
npm install
npm run setup
```

安装器会创建独立 Python 环境、安装 `hidapi` 和 Pillow、注册 D200 与 Bridge
两个用户级 LaunchAgent，并把 **Codex Bridge.app** 安装到 `~/Applications`。
安装器会自动迁移旧版 CodexKeyboard，保留自定义主题。

默认会为本机模式补齐 Fast、Fork 和 Mic 缺失的快捷键。已有自定义、明确禁用的命令
和已占用的组合键都会保留。要跳过快捷键设置，可运行
`npm run setup -- --no-shortcuts`。加上 `--no-start` 可让两个服务保持停止状态。

## 连接 Codex

先完全退出桌面应用，再打开 **Codex Bridge.app**。启动器会根据应用标识找到
Codex，包括名称为 ChatGPT.app 的版本，并启用仅绑定回环地址的调试端口。

Bridge 每 500 毫秒读取一次 Codex Micro 的六个任务槽位。D200 显示前五个，
保留空位，顺序由 Codex 的任务来源设置决定，默认为 Most Recent。
按键会打开当前显示的任务，也支持 `client-new-thread:<uuid>` 临时任务。
在桌面版 26.1209.32027 中，Micro 设置页可能显示未检测到设备。可访问
`http://127.0.0.1:17373/health`，确认 `codexConnected` 为 `true`。

Fast、Fork、Pin、New、Submit 和 Steer 每次按下只触发一次 Codex 命令。
按住 Mic 开始听写，松开停止。Bridge 请求超时后，驱动不会重复发送动作。

直接打开桌面应用时，D200 显示本机任务，功能键使用 Codex 快捷键。此时 Mic
切换语音静音，Steer 需要通过 Bridge 使用，以免 Enter 组合键误发或排队。
启动时连不上 Bridge 会立即进入本机模式。已连接后断线则等待五秒再切换。
只有显式运行 `--native-state` 诊断才会启动旧版 SSH 监视器。

权限、日志、诊断、更新、迁移和卸载方法见 [安装与运行](docs/setup-and-operations.md)。

## 配置

本机模式直接使用 Codex Desktop 的快捷键。升级后如果按 Mic 打开了页面评论，
请将原来的 `Command+Alt+M` 改为未占用的组合键，例如 `Command+Alt+Shift+M`。

快捷键覆盖：

```text
~/.codex/keybindings.json
```

Submit 行为：

```text
~/.codex/config.toml
```

主题覆盖：

```text
~/Library/Application Support/openCodexMicro/icon-theme.json
```

快捷键和 Desktop 设置会在按键时读取，通常无需重启驱动；主题变化需要刷新设备画面。

支持的 command、快捷键格式、Submit/Steer 行为、实体键位调整和主题选项见 [配置详解](docs/configuration.md)。

版本说明见 [CHANGELOG.md](CHANGELOG.md)。

仓库还包含三个可复用的 Codex skill：

| Skill | 用途 |
| --- | --- |
| [`install-open-codex-micro`](skills/install-open-codex-micro/SKILL.md) | 安装或更新，确认是否修改快捷键，提示权限，并选择是否启动 daemon |
| [`customize-open-codex-micro-icons`](skills/customize-open-codex-micro-icons/SKILL.md) | 替换或生成任务键和功能键图标 |
| [`remap-open-codex-micro-keys`](skills/remap-open-codex-micro-keys/SKILL.md) | 移动现有按键或实现新的按键动作 |

## 文档

- [配置详解](docs/configuration.md)
- [安装与运行](docs/setup-and-operations.md)
- [架构说明](docs/architecture.md)
- [D200 协议说明](docs/d200-standalone.md)
- [工程约束](docs/errors.md)

## License

项目采用 [MIT License](LICENSE)。第三方归属见
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
