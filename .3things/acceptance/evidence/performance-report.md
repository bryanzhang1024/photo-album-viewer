# Photo Album Viewer 性能基线报告

生成时间：2026-11-06T16:12:49.163Z
版本：4.13.1
状态：可用于完整比较

| 场景 | 状态 | 证据 |
|---|---|---|
| 启动到首屏可用 | measured | 1 组 |
| 高负载标签切换 | measured | 4 组 |
| 长列表滚动与恢复 | measured | 1 组 |
| 缩略图生成与队列 | measured | 1 组 |
| 长时间运行内存 | measured | 1 组 |

## 规则

- measured 表示已有可比较的结构化性能数据。
- verification-only 表示已有功能验证，但还没有用户可感知的性能指标。
- missing 表示本轮没有采集到该场景数据。
- 只有所有 required 场景为 measured 时，报告才可作为完整基线。
