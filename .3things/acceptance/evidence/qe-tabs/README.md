# Q / E 标签切换验收 · 4.11.0

2026-11-05，Mac Studio，窗口 1280×900。

- 先补 uiTabShortcuts 测试：旧实现 1 失败、14 通过；失败点为 E 没有切换标签。接入后 15 项通过。
- Jest 全量 66 集 662 项通过，包含 Q/E 的双向、循环、单标签、输入法、修饰键、编辑区域、已消费事件、菜单／弹窗、实际查看器旋转，以及 Q/E 切回独立滚动位置。相关 4 集 69 项也单独通过。
- `npm run check:unwired` 通过；`npm run build` 完整 .app 构建通过。已有 baseline 数据、React act 和 webpack 体积警告；缺少 Developer ID，跳过签名。
- 构建版、/Applications 安装版各 15 项真实窗口检查通过，见 built-verification.json、installed-verification.json。使用隔离 profile、220 张临时 PNG，实际 CDP 按键与滚轮，未修改用户图库。安装版搜索框通过 Q/E keyDown 的真实文本输入核对，不只是程序写 value。
- 安装版本经 Info.plist 核对为 4.11.0，安装与构建 app.asar SHA-256 均为 `613856232b8564186d92d9dcddd6dceef09d160f92776286b53e431f741c7489`。
- 正常日用 profile 原13标签保留；原生按键 E 从003-banana pro切到右邻P图用模特，Q切回原标签，已通过应用可访问性树核对（未改变用户筛选、图库与收藏）。
- 安装版界面见 installed-window.png（无布局变更，沿用既有壳层）；built-window.png 是同尺寸构建版证据。

执行记录：第一次菜单检查点击了滚动视口外的虚拟卡片，修正验证脚本为点击真实可见卡片后通过，未改产品代码。安装时跨盘 rename 返回 EXDEV，改用 ditto 保存旧版并核对归档哈希后安装；期间误跑的旧 4.10.2 在首个 E 切换检查失败，未将其计为新版本通过。最终脚本先核对 Info.plist，拒绝测试非 4.11.0 版本。

恢复副本：`/Volumes/1TB/99-管理/临时/backups/pav-qe-20261105/Photo Album Viewer 4.10.2.app`，manifest 同目录。用户确认 4.11.0 可日用后可清理本轮副本与任务临时目录；此前恢复副本维持各自条件。

临时验证脚本和构建／测试日志：`/Volumes/1TB/99-管理/临时/tasks/pav-qe-20261105/`。其 profile 和照片夹具已自动清理。运行方式：`node <该目录>/verify.mjs '/Applications/Photo Album Viewer.app/Contents/MacOS/Photo Album Viewer'`。长期回归使用仓库 Jest 测试。
