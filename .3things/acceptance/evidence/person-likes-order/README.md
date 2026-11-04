# 4.10.0 人物喜欢与来源顺序验收

授权、行为规格见 `../../../plan-person-likes-order.md`；本轮软件唯一写入者A，收藏资料唯一发布者C。媒体只读。

- 项目Node22.23.2下64个测试集、623项测试通过。后续仅通用收藏tooltip文案修正，16项相关UI回归通过。
- 测试先覆盖缺失的人物喜欢、逐套别名映射、单套置顶、来源顺序、分页版本竞态、返回定位、同人物两标签排序、旧标签名称ID兼容，再实现对应行为。
- `npm run check:unwired`、`git diff --check`与完整`npm run build`通过，产物为dist/mac-arm64中的完整.app；未生成DMG或ZIP。构建仍无Developer ID证书，沿用原项目本机运行方式。
- 真实窗口脚本：`scripts/evidence-person-likes-order.mjs`，用本机真实索引和只读媒体，隔离profile中的个人偏好和收藏副本。构建版与安装版各26项，检查v3回执/哈希、10108套索引、新轩萧107、33人喜欢、樱落19套、来源排序、未知、白心、搜索、返回、两标签、三种旧排序、深浅色和最小窗口。
- 实际结果、截图、安装回执及日用profile核验集中在 `/Volumes/1TB/99-管理/报告/cos-parallel-software-20261104/`；其中 `implementation-evidence/{built,installed}-verification.json` 保留实际读取的发布ID、哈希与窗口断言，`实施结果.md`为最终入口。

原型17项检查是第一阶段证据，不代替这次产品验收。此前Node26因旧mock-fs不兼容导致全量失败，按项目已有Node22重新跑通，未更改依赖或降低断言。截图检查曾错误等待仅文字露出的上一行离屏懒加载图；`built-cover-diagnostic.json`证明真正可见7套均完整解码，改为用封面矩形判断可见范围，没有改产品缩略图或图库。

运行：

```sh
PAV_EVID_TEMP='/Volumes/1TB/99-管理/临时/tasks/pav-person-preferences-20261104' node scripts/evidence-person-likes-order.mjs
PAV_APP='/Applications/Photo Album Viewer.app/Contents/MacOS/Photo Album Viewer' PAV_EVID_PREFIX=installed PAV_EVID_TEMP='/Volumes/1TB/99-管理/临时/tasks/pav-person-preferences-20261104' node scripts/evidence-person-likes-order.mjs
```

脚本结束会退出本次隔离测试进程，成功时删除对应隔离profile；失败时留诊断。日用应用与其标签保持独立，不用脚本重置真实profile。

## 4.10.1 按钮一致性修复

用户16:26纠正后，人物卡常显白色的旧期望作废。`scripts/evidence-heart-consistency.mjs`在只含2套生成夹具的真实Electron中比较普通/人物卡的默认、悬停、喜欢、取消四状态及页头；旧4.10.0已实际跑失败，4.10.1必须通过，且不扫用户图库。相关16项UI测试和完整.app构建仍需通过。

全量证据脚本已去掉“喜欢仍白色”的错误期望，并串入上述四状态真实窗口回归。此patch只跑相关状态和组件检查，不重复旧26项导航/全库恢复。最终回执、截图与红绿数据见外部报告目录 `喜欢按钮统一修复.md` 和 `heart-consistency-evidence/`。
