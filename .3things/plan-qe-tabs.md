# Q / E 切换标签页

2026-11-05：用户「qe左右切换标签页」；「可以」确认准备范围并进入计划；「执行」批准下述实施与本机交付。原话见 acceptance/2026-10-26-user-voice.md 本日条目。

1. 复用 App.jsx 现有 cycleTab，Q 向左、E 向右，首尾循环，单标签不动。输入区域、输入法组合过程、菜单／弹窗和已消费事件不切换；带修饰键的组合键保持既有含义。查看器旋转不变。不改布局、图库或存储格式。
2. 在 shortcuts.js 的帮助表补齐双向说明。先用真实 App 组件测试证明旧版没有单键切换，再覆盖双向／首尾／单标签／输入／浮层／查看器旋转／旧组合键及位置恢复。
3. 更新 minor 版本、package-lock 和 CHANGELOG，运行 Jest、check:unwired、npm run build；安装至当前 Mac Studio 的 /Applications/Photo Album Viewer.app，隔离 profile 做真实按键与滚动恢复验证，另正常启动日用应用。完成后提交并以 --no-ff 合入本地 main，不 push。

主要风险是查看器和主窗口同时响应 Q/E，通过现有 dialog 保护和旋转实测验收。保留安装前的 4.10.2 应用直至用户确认 4.11.0 可日用；恢复旧 .app 无需变更图库或应用数据。
