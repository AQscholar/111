# 同道抢单·无头浏览器版 v3.0（预装发射版）

把「冲他妈的2」扩展的抢单逻辑抽成独立命令行程序：不依赖浏览器 UI、可定时无人值守、可放服务器。
发射全程只用 cookie+XSRF 直连 crm4api `lock-with-control`，不依赖 Token。

## 使用流程

```bash
pip install -r requirements.txt
python -m playwright install chromium

python headless_grab.py --login            # 首次：登录 CRM 保存登录态
python headless_grab.py --pool             # 抓弹药（公海池页面捕获客户ID）
python headless_grab.py --ids 1001,1002    # 或手动指定（自动标记为优先目标）
python headless_grab.py --excel 名单.xlsx  # 或 Excel 名单转 ID（需 Token，标记优先）
python headless_grab.py --check-login      # 每天首次运行前检查
python headless_grab.py --once --dry-run   # 演练（零依赖，不发真实请求）
python headless_grab.py --daemon           # 常驻挂机（推荐）
```

## v3.0 变更（预装发射）

- **预装发射（`staged_fire: true`）**：T-2s 完成弹药装填 + 优先级前置 + 分块 +
  线程驻留，T-0 只剩 `event.set()`——零磁盘 IO、零 JSON 解析、零线程创建。
  块队列动态分配，负载均衡与常规路径相同。
- **优先目标前置**：`--ids` / `--excel` 指定的名单存为 `priority_ids`，
  发射时排在第一波请求里。`--pool` 抓的全量弹药不标记优先。
- **修复 v2.0 潜伏 bug**：服务端返回"处理中"（bizCode 3）时复核步骤 KeyError 崩溃。
- **修复 v1.0 起的丢窗口 bug**：预热档工作（校准 1.2s）若跨过 T-0，
  调度器直接跳到明天、当天整窗丢失。现改为档位工作后重算时刻 + 10s 宽限补射。
- **发射遥测**：日志输出"线程唤醒 / 首发响应 / 全部完成"耗时。

## v2.0 变更（多连接分片直发）

- **多连接分片**：预热阶段建立 N 条独立长连接（每条 `max_connections=1`），
  发射时每线程独占一条已握手连接（v1.1 只预热 1 条，其余 5 线程到点才握手）。
- **HTTP/2 自适应**：尝试 h2 多路复用，不支持自动回落（日志显示实际协议）。
- **多档预热**：`warm_stages: [60,30,10,2]`，每档自检连接、重建失效连接、重校时。
- **故障自愈**：预热自检发现死连接当场重建。

## v1.1 变更（页面直连版）

- **默认不走 Token**（`fire_channel: "page"`）：发射全程 cookie+XSRF 直连。
- **取消到点预筛**：公海客户到点才释放，预筛会把刚释放客户误判为"有归属"；
  服务端 lock-with-control 本身逐客户判定，无需预筛。
- **精确到点**：最后 120ms 忙等；时刻支持小数秒（如 `11:44:59.5`）。
- **秒边界校时**：利用服务器 Date 头跳秒反推偏差，实测 ±20ms 内
  （原中位数法受 1s 粒度影响可达数百 ms）。
- **复核逐客户口径**：用服务端 resultList / get-lock-result 判定，
  不再用"无归属数量变化"推算（旧口径会把别人抢走的算成自己命中）。
- **重试收紧**：仅传输层失败、5xx、"繁忙/限流"重试。
- **修复**：非 JSON 响应不再被误判为成功。

## 沙盒实测（2120 目标 / 36 块 / 6 连接，15 轮中位）

| 指标 | v2.0 路径 | v3.0 预装 |
|---|---|---|
| T-0 客户端准备工作 | ~2ms（读盘+去重+分块+起线程） | **0**（提前到 T-2s） |
| 首请求到达服务器 | 5.5ms | **4.0ms** |
| 全部 36 块到达 | 226ms | 226ms（持平） |
| 发射期新建连接 | 0 | 0 |

沙盒磁盘快（~2ms）；Windows 实机遇杀毒扫描时读盘可达 10-50ms，预装收益更大。
端到端验证：daemon 预热→预装→到点引爆，到点偏差 0ms，100/100 锁定。

## 配置说明（关键项）

| 字段 | 说明 |
|---|---|
| `target_times` | 目标发射时刻 `HH:MM:SS(.5)`，按校准后的服务器时间 |
| `fire_channel` | page=页面直连(默认) / token / both=旧双通道 |
| `staged_fire` | 预装发射开关（false 回退 v2.0 行为） |
| `shard_count` | 长连接分片数（0=与 page_concurrency 相同） |
| `http2` | HTTP/2 尝试（自动回落） |
| `warm_stages` | 多档预热时刻表（秒） |
| `page_concurrency` / `page_chunk` / `page_retry` | 并发 6 / 块 60 / 重试 2（勿加大：服务端有并发保护） |
| `wecom_webhook` | 企业微信机器人 Webhook，命中推送 |

## 注意

- **Token 是敏感凭据**：只存 config.json 或环境变量 TD_TOKEN，别提交/分享。
- **首次务必 `--dry-run` 演练**；`--excel` 只读查询安全；锁定是写操作，勿用真实 ID 测试。
- 登录态数天有效；单点登录互斥——其他设备登录会顶掉本会话。
- 分享本项目前删掉 `session/`（登录 Cookie）与 config.json 里的 token。
- 弹药（session/pool.json）有时效，公海客户被锁/释放后旧 ID 作废，发射前重新抓取。
