# 标签页滚动位置 · 4.9.1 验收

2026-11-04，Mac Studio。本轮原话与实施批准见 `../../2026-10-26-user-voice.md` 的当日追加及 `../../../plan-tab-scroll.md`。

## 结果

- 601/601 测试（61 个测试集），项目现有 Node 22.23.2；`npm run check:unwired` 与 `git diff --check` 通过。
- `npm run build` 完整通过，生成 arm64 `.app`；已安装到 `/Applications/Photo Album Viewer.app`，Info.plist 与构建产物版本均 4.9.1，app.asar SHA-256 一致。未制作 DMG/ZIP，未 push。
- 旧安装版 4.9.0 的真实窗口对照：9 项中仅 2 项通过、7 项失败，见 `baseline-verification.json`。修复后的构建版与安装版分别 9/9 通过，见 `built-verification.json`、`installed-verification.json`。
- 日用 profile 正常启动后，原 12 个标签完整保留；CUA 原生滚动「P图用模特」→ 切「P图用照片」→ 切回，前后 28 条虚拟可视照片记录完全一致；已恢复原当前标签「我的收藏」。见 `daily-app-verification.json`。
- 同尺寸 1280×900 对照图：`built-folder-a-before.png` / `built-folder-a-after.png`，`built-cos-list-before.png` / `built-cos-list-after.png`；安装版同名图以 `installed-` 开头。已读图检查文件夹前后可见文件与布局一致。

## 根因与修复

App 只保存标签导航历史，未持有各标签的滚动快照：不同目录切换会销毁滚动节点，同目录标签又复用同一实例。两条 COS 分页链路重新挂载只取第一批，恢复较深滚动距离会被短内容截断。

App 按标签、页面、搜索结果集保存内存快照；激活内容按此范围重新挂载。共用 hook 记住锚点、行内偏移与已加载数量，在数据和尺寸准备后恢复真实 DOM 的 scrollTop 并同步虚拟可视行。COS 先请求旧范围，受照片 IPC 的 1000 张上限截断时继续补页。关闭标签释放记忆；搜索词随页面保留以对应原内容。不写图库和数据库，不保存重启后的滚动位置。

同类路径检查覆盖 VirtualGrid、FolderList、useCosPagedList（署名/角色/套图）和 CosSetAlbumPage 独立照片分页，均接入；不是只修一种网格。非虚拟的收藏/总览页滚动不在本轮已批准范围与通过断言内，不宣称覆盖。

## 回归证据

`tests/unit/uiTabScroll.test.jsx` 新增 8 项：同目录独立位置、鼠标和 ⇧⌘]、不同目录列表及可见行、COS 多页、受服务端页大小限制的补页、搜索结果、锚点删除、套内照片多页与超过 1000 张。最初 5 项对旧代码全部失败；独立照片分页补例在修复前失败；页大小受限补例在补页处理前失败。日志保留在任务临时目录的 `red-tests.txt`、`album-red-tests.txt`、`capped-page-red.txt`；当前 8 项全部通过，全量结果见同目录 `all-tests-final.txt`。

真实窗口脚本 `scripts/evidence-tab-scroll.mjs` 用隔离 profile，只复制日用 COS 索引、来源与根配置；真实图库只读，普通文件夹使用临时照片。经真实 Electron IPC 读取，真实鼠标滚轮、标签点击与快捷键切换；退出清理隔离 profile 和临时照片，不修改日用 profile。脚本在最后一项统一以失败退出码报告任何失败，旧版对照确实非零退出。

可重复运行：

```sh
PAV_EVID_TEMP='/Volumes/1TB/99-管理/临时/tasks/pav-tab-scroll-position' node scripts/evidence-tab-scroll.mjs
PAV_APP='/Applications/Photo Album Viewer.app/Contents/MacOS/Photo Album Viewer' PAV_EVID_PREFIX=installed PAV_EVID_TEMP='/Volumes/1TB/99-管理/临时/tasks/pav-tab-scroll-position' node scripts/evidence-tab-scroll.mjs
```

## 环境与交付边界

最初全量测试在 Node 26 下因 mock-fs 不兼容失败；Node 22 下依赖符号链接又使 mock-fs 隔离树无法读取 sharp。改用项目已有 Node 22 和原依赖的完整本地副本后，601 项全部通过；没有改测试、降级验收或新增依赖。现有 React act、baseline-browser-mapping 提示仍在测试日志内。

构建保留既有 bundle 体积警告，缺少 Developer ID 证书时跳过签名；本机运行检查通过，未宣称完成签名分发。

旧 4.9.0 的单一应用恢复副本位于 `/Volumes/1TB/99-管理/临时/backups/pav-tab-scroll-position/`，manifest 记录安装主机、版本与保留条件；用户确认新版可用后清理。恢复仅替换 .app，不触碰图库与用户数据。主目录另一任务的两份在途文档保持原样，代码在独立功能分支提交，不合入脏的 main，不 push。

## 2026-11-04 主线合并复验

用户明确要求「合并 push」。在主目录收口两份待批准计划文档并合并功能分支；仅原话清单与进度卡发生冲突，两边有效记录均已保留。最近添加计划仍未实施，历史目标版本已标注需要重定。

本轮 Node 22.23.2 下 `npm test -- --runInBand`：61 个测试集、601 项测试全部通过；`npm run check:unwired`、`npm run build`、`git diff --check` 通过。合并后的 src、tests、scripts、package.json、package-lock.json、CHANGELOG 与原 `codex/tab-scroll-position` 完全一致。已有安装仍为 4.9.1；本轮只同步源码，未重装、未重新声称完成窗口验收或用户跨应用验收。构建仍因缺少 Developer ID 证书跳过签名，不生成 DMG/ZIP、不创建发布。GitHub 现有 Windows 工作流仅支持手动触发，此次 push 不自动运行 CI。

本轮测试与构建日志在 `/Volumes/1TB/99-管理/临时/tasks/pav-merge-491/`，用于核对本次合并，后续验收完成后可清理。


## 2026-11-04 · 4.10.2 重启恢复交付

用户「软件重启滚动位置会掉」，随后「可以」「批准，开始实施」，并提醒并发协调。计划见 `../../../plan-restart-scroll.md`。喜欢按钮任务先交付4.10.1，本修复纳入main ecab3a9后以4.10.2交付，未覆盖其样式和资料。

根因：标签会话只保存导航，滚动Map和页面搜索只在内存。现将校验后的锚点、偏移、加载范围、搜索、全部／喜欢筛选及标签内COS排序/来源随标签保存；连续滚动250ms合并写入，退出前同步读取真实容器位置。旧标签身份在启动时重映射，临时返回跳转不在重启时重放；旧会话继续可读。

- 红反例：新增5项重启回归先失败；4.10.0真实相同核心20项为9/20通过（尚未增加最后2项喜欢筛选检查），11项跨重启检查失败，报告无工具错误。`restart-baseline-verification.json`记录确切路径及各项结果。
- 自动回归：Node22.23.2下65个测试集645项全量通过；其中32项滚动/存档回归含超过1000张补页、同人物不同排序及来源、窗口列数改变、删除锚点/短列表、来源暂不可用、存储写入失败、加载下一页时退出及最后DOM位置。合入4.10.1并补齐喜欢筛选后55项相关回归再次通过。
- 完整构建：`npm run build`通过；`npm run check:unwired`、`git diff --check`通过。没有构建DMG/ZIP。
- 最终构建版与安装版均22/22真实窗口检查通过：同目录双标签、网格/列表、COS五页列表、套内照片、署名/角色页、搜索、全部／喜欢筛选与立即退出。每次退出等到进程结束，再以同profile启动新PID；文件列表和最后DOM位置另用真实主进程app.quit验证。截图1280×900，前后位置误差至多1px。参见 `restart-built-verification.json`、`restart-installed-verification.json`及同前缀截图。
- 合并能力：最终包另跑27项人物喜欢/套图顺序集成检查，以及生成2套夹具的普通/人物卡四状态和页头对照，全部通过；原喜欢值恢复。证据位于外部软件报告的implementation-evidence/restart-merged-built-verification.json和heart-consistency-evidence/restart-built-verification.json。
- 超1000张的恢复由组件回归验证；本轮真实在线套图未满足脚本的1200张门槛，未宣称完成此项真实媒体运行检查。

安装：当前主机Mac-Studio.local，`/Applications/Photo Album Viewer.app`版本4.10.2，asar与最终构建相同；已正常退出4.10.1后替换并启动，原收藏与人物偏好文件SHA256不变。日用原13标签保留。

本轮单份恢复应用：`/Volumes/1TB/99-管理/临时/backups/pav-restart-scroll-20261104/Photo Album Viewer 4.10.1.app`，manifest同目录；用户确认4.10.2可日用后可清理。回滚只替换应用，不触碰图库或用户profile。

测试、构建、安装哈希记录位于`/Volumes/1TB/99-管理/临时/tasks/pav-restart-scroll-20261104/`。成功的隔离profile和生成照片已清理；日志保留至本轮用户验收完成后可清理。构建仍有既有bundle体积警告，缺少Developer ID导致跳过签名；这是分发限制，本机运行验收通过。

复验：在仓库根使用项目Node22运行 `PAV_EVID_RESTART=1 PAV_EVID_PREFIX=restart-built PAV_EVID_TEMP='<agent-tmp任务目录>' node scripts/evidence-tab-scroll.mjs`；安装版额外指定 `PAV_APP='/Applications/Photo Album Viewer.app/Contents/MacOS/Photo Album Viewer'` 和 `PAV_EVID_PREFIX=restart-installed`。证据脚本在新文档启动前播种夹具，避免退出补写把夹具覆盖；不依赖手工关闭保存功能。

日用复验：保留原13个标签，在署名页滚动后用原生⌘Q退出，再正常打开并激活窗口，前后同一排「大大卷卷小卷／宮本桜／封疆疆v／小野寺地瓜／屿鱼」和偏移视觉一致。CUA后台打开时曾显示读取中，激活后显示已恢复；主进程采样为空闲，未据此修改产品加载逻辑。最后补齐原有全部／喜欢条件的序列化（该新增回归先红后绿），避免把喜欢列表的锚点恢复到全部列表。用户日用窗口已重新打开，未继续占用操控。

证据脚本另修正两处验收时序：新文档夹具标记到达且搜索结果网格就绪后才操作；心形对照启用页面焦点模拟，并等待悬停透明度达到1，避免把动画刚起始的0读成稳定终态。实际四状态标准保持不变。
