# Architecture

Bridge 从桌面端读取任务状态和顺序。Bridge 不可用时，驱动从本机
app-server 和 rollout 获取任务。两个来源都可以使用本机周额度。

## Codex state

```text
Codex renderer Micro model
  ├─ 本机和 Codex 管理的 SSH 任务
  ├─ 任务来源 / 顺序 / 状态 / 选中项
  └─ thread → project / host assignment
                    │
             CDP cached snapshot (500ms)
                    │
             CodexStateAdapter ──────────────> D200 profile queue ──> USB HID
                    │
           任务回退或补充周额度
                    v
       NativeCodex(enable_remote=False)
          └─ 本机 app-server + rollout/kqueue
```

`CodexStateAdapter` 每 250ms 读取 sidecar 的内存缓存。sidecar 每 500ms
通过 CDP 更新一次，`/state` 请求只读缓存。

桌面端 26.1209.32027 使用数字命名的 Rspack 资源。Bridge 从当前页面的入口脚本
获取运行时，通过 Micro 灯光模型的特征定位槽位信号。在模型尚未加载时，
只加载对应的 Micro 模块。Bridge 从 React 当前树中匹配信号的作用域，读取
六个有序槽位与查询缓存。导航监听器或命令调度器缺失时，Bridge 报告未就绪。
旧版继续使用具名的 slot-signals 模块和 store。诊断字段
`bridgeSnapshot.renderer` 分别为 `signals` 和 `legacy`。

两种路径都将槽位引用缓存至多两秒。React 根节点被替换、信号图被释放、
读取失败或槽位 ID 不再依次为 0 到 5 时，立即重新发现。D200 只显示前五个
槽位，空位保留，后续任务不会向前补位。

CDP usage 会探测旧的 `rate-limit-status` 以及其他包含 rate-limit 数据的 query，
并兼容 camelCase/snake_case 包装与 window 字段。只有 weekly window 的时长和数值
成功验证时才标记 `usageAvailable=true`；这里显示当前 weekly window 的剩余百分比，
即以 OpenAI 当前 `usedPercent` 计算 `100 - usedPercent`。这只是当前余额，不预测
下一周期。five-hour window 可以随 weekly 一起保留，但不会单独驱动 D200 的
Usage 键。renderer 连接正常但 usage 不可用时，adapter 保留
Bridge slots/导航，并仅从本机 app-server 合并 usage；`usageSource` 明确记录为
`cdp` 或 `native`，因此 `connected=true` 不再阻止用量 fallback。D200 只渲染
`usageAvailable=true` 的数据，provider 失败时不会继续显示旧窗口。

冷启动时若 Bridge 不可用，驱动立即启动本机模式。已连接后若 Bridge 短暂
中断，驱动保留最后的画面五秒。恢复时优先使用 renderer 的任务，只在需要
补充额度时保留本机数据源。`--native-state` 诊断是唯一启用远端监控的入口。

本机模式优先使用桌面应用的 `Contents/Resources/codex-cli/bin/codex`，
兼容旧版 `Contents/Resources/codex` 和 PATH 中的 CLI。
`thread/list` 返回的已读状态与 rollout 生命周期共同决定按键状态。
对于只有压缩文件的任务，驱动保留清单信息，在原始 JSONL 恢复后重新注册
监听并限量读取文件尾。周额度查询在后台运行，避免网络请求阻塞任务更新。
一次性诊断和刷新会限时等待首个额度结果。

## Navigation and commands

`Codex Bridge.app` 通过 `com.openai.codex` 定位桌面应用。普通模式下已有
运行实例时会提示用户退出。冷启动时使用以下参数，确认本机调试端口返回
Codex 的主页面和同端口的回环 WebSocket 后才报告就绪。

```text
--remote-debugging-address=127.0.0.1
--remote-debugging-port=9222
--remote-allow-origins=http://127.0.0.1:9222
```

sidecar 监听 `127.0.0.1:17373`，复用主页面的 CDP 连接。新版 Bridge 将
实体键当前显示的任务 ID 通过 `navigate-to-route` 的 `threadSelection`
交给 Codex 解析项目和主机。正式 UUID 和 `client-new-thread:<uuid>` 都按
单个路径段编码。Fast、Fork、Pin、New、Submit、Steer 分别在按下时派发
一次对应的桌面命令。Mic 按下与抬起分别触发听写开始和结束。新版不会修改
Micro 的设备连接状态。

旧版 Bridge 保留 Micro 事件和对应控件路径。两种模式都禁止在 HTTP 超时
或 503 后重放动作。仅在明确切换到本机模式后，驱动才使用配置的快捷键与
`codex://threads/<id>` 本机链接。远端任务和 Steer 在该模式下停用。

## D200 input and output

按键读取永远优先于显示：

1. HID 读循环捕获按下/抬起并立即放入动作队列。
2. 动作线程向 Codex 分发，不等待渲染或 profile；agent 动作使用三个 worker。
3. key-down 在实际分发时若已排队超过两秒就过期丢弃；key-up 即使晚到仍会发送，
   避免 Micro action 停留在按下状态。
4. 状态线程只更新“最新目标”。
5. 渲染线程比较每个键的图片摘要，通过 `0x000d` 构建只含变化键的 sparse ZIP。
6. 连续变化覆盖旧目标，不排队重放中间状态。
7. HID 输出事务开始后不中断；每个包之前仍先处理按键。
8. ZIP 传输完成后，用固件激活命令一次提交像素、图片摘要和按键到 thread 的映射。
9. 事务期间若目标已经变化，当前 framebuffer 激活后直接构建最终目标，不重放中间版本。
10. 每个新 HID 会话都清空整帧及所有逐键摘要，只通过正常的 input-priority
    事务上传一次当前最新完整 profile；不先同步重放旧缓存，也不后台重建第二份
    reconnect ZIP。

固定功能键从磁盘预渲染素材读取并缓存。只有变化的任务键或 Usage 会进入线上的 sparse profile；未变化任务键与固定键不重新传输。D200 固件时钟不属于图片 profile，驱动每 30 秒发送 mode 1 保活。

未接入键盘时只重试 USB 探测。每次接入建立独立的队列、工作线程和状态
适配器。断开时丢弃旧会话的待处理动作。若 Mic 仍处于按下状态，驱动会
尝试补发释放事件。

## Installation boundary

安装器 `scripts/install.mjs` 先验证 Python 3.11+ 和 Node 20+，再安装
`hidapi` 和 Pillow。若旧虚拟环境指向已移除的解释器，安装器会先备份
该目录，依赖安装失败时恢复原目录。

安装器保留用户主题，复制驱动与资源，生成两个 LaunchAgent 并安装签名的
`~/Applications/Codex Bridge.app`。Bridge 优先使用 Homebrew 的稳定 Node
路径，也可通过 `CODEX_KEYBOARD_NODE` 覆盖。默认只补齐缺失且无冲突的
Fast、Fork 和 Mic 快捷键，可用 `--no-shortcuts` 跳过。

卸载器删除 openCodexMicro 以及已识别的旧 CodexKeyboard LaunchAgent 和运行目录。
