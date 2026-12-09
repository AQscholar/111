# 同道抢单·无头浏览器版

把「冲他妈的2」扩展的双通道抢单逻辑抽成独立命令行程序：不依赖浏览器 UI、可定时无人值守、可放服务器。

## v2.0 变更（多连接分片直发）

与 v1.1 的差别在**传输层**，请求量、分块大小、并发数完全不变（所以效率不会低于原版）：

- **多连接分片**：预热阶段建立 N 条独立长连接（默认 N = 并发数 6），每条绑定单连接
  （`max_connections=1`），发射时每个线程独占一条已握手连接。
  v1.1 只预热了 1 条连接，另外 5 个线程要在到点瞬间各自做一次 TCP+TLS 握手。
- **HTTP/2 自适应**：尝试 h2 多路复用，服务端不支持时自动回落 HTTP/1.1（日志会显示实际协议）。
- **多档预热**：`warm_stages: [60,30,10,2]`。T-60 建连接，之后每档自检连接、
  重建失效连接并重新校时，最后一档在 T-2s 完成，到点直接发。
- **故障自愈**：预热自检发现连接已死会当场重建；发射中连接失效该块会重建后重试。
- **发射计时**：日志新增"首发响应 xxx ms / 全部完成 xxx ms"，可直接对比优化效果。

沙盒实测（本地模拟 crm4api，新建连接握手成本按 80ms 模拟）：

| | 预热 | 发射期新增连接 | 首发响应 | 全部完成 |
|---|---|---|---|---|
| v1.1 单连接共享池 | 1 条 | **5 条** | ~85ms | 102ms |
| v2.0 多连接分片 | 6 条 | **0 条** | 3.6ms | 55ms |

真实网络里握手成本 = 1~2 个 RTT（50~200ms），v2.0 把这部分开销全部挪到了预热阶段。

## v1.1 变更（页面直连版）

- **默认不走 Token**：`fire_channel: "page"`（config.json），发射全程只用 cookie+XSRF 直连
  crm4api `lock-with-control`，不依赖 open-agent Token，也不依赖浏览器。
  需要旧双通道时改回 `"both"`。
- **取消到点预筛**：公海客户到点才释放，到点预筛会把刚释放的客户误判为"有归属"导致整轮不发。
  现在到点直接全量直发，已有归属的由服务端逐客户判失败。
- **连接预热**：到点前 60s（`pre_warm_seconds`）建好连接并完成 TCP+TLS 握手，到点零握手直接发。
- **精确到点**：最后 120ms 忙等，消除原来 200~500ms 的睡眠粒度误差。
- **秒边界校时**：利用服务器 Date 头跳秒时刻反推偏差，实测误差 ±20ms 以内
  （原中位数法受 Date 头 1s 粒度影响可达数百 ms）。
- **复核改为逐客户口径**：用服务端 resultList / get-lock-result 判定，
  不再用"无归属数量变化"推算（旧口径会把别人抢走的算成自己命中）。
- **重试收紧**：仅传输层失败、5xx、"繁忙/限流"重试；服务端已给出业务判定的不再重发。
- **修复**：非 JSON 响应不再被误判为成功；并发计数加锁。

弹药来源（均不依赖 Token）：`--pool` 页面捕获 / `--ids` 手动指定。
`--excel` 名单转 ID 仍需 Token（只读查询），不用可忽略。

## 架构

```
┌─────────────────────────────────────────────────────────┐
│  登录态（--login）   公海池弹药（--pool）   ← 无头浏览器介入│
│     │                     │                              │
│     ▼                     ▼                              │
│   session/storage_state.json   session/pool.json         │
│                                                          │
│   到点发射（--once / --daemon）＝ 纯 HTTP，浏览器已退出    │
│   ├─ 通道B Token通道：智能预筛 → batch-import 批量锁定     │
│   └─ 通道A 页面通道：cookie+XSRF → lock-with-control      │
│   ├─ 命中复核（3s 后重新预筛对比）                        │
│   └─ 通知：企业微信 Webhook（可选）                       │
└─────────────────────────────────────────────────────────┘
```

与扩展版的区别：扩展在浏览器里常驻、页面通道走页面 fetch；无头版把**登录态与弹药获取**两件"必须依赖页面"的事交给无头浏览器，**发射阶段纯 HTTP**，资源占用极小，适合挂机。

## 安装

```bash
# 国内源（清华镜像）
pip install -i https://pypi.tuna.tsinghua.edu.cn/simple playwright httpx
python -m playwright install chromium   # 首次安装浏览器内核
```

> 若本机已有 Chrome 且不想下载内核：把 `headless_grab.py` 里 `p.chromium.launch(headless=...)` 改为 `p.chromium.launch(channel="chrome", headless=...)` 即可复用系统 Chrome。

## 配置

复制 `config.example.json` 为 `config.json` 并填写：

| 字段 | 说明 |
|---|---|
| `token` | open-agent Bearer Token（vacs.tongdao.cn 申请）。也可用环境变量 `TD_TOKEN` |
| `target_times` | 目标发射时刻 `HH:MM:SS`（按服务器时间，秒要留提前量） |
| `pool_url` | 公海池页面 URL（`--pool` 用；留空则打开 CRM 首页手动导航） |
| `search_tag` | 公海池搜索器名（预留，暂用于标识） |
| `wecom_webhook` | 企业微信机器人 Webhook，命中/异常推送 |
| `page_concurrency` / `page_chunk` / `page_retry` | 页面通道并发/分块/重试 |
| `burst` | true=爆发模式（0 延迟重试 + 4s 超时 + 结果二次轮询） |

## 使用流程

```bash
# 0. 最常用：读客户名单 Excel → Token 转客户ID 作为弹药（无需登录态、无需公海池页面）
python headless_grab.py --excel "D:/.../8.13.xlsx"
#    Excel 格式：Sheet1 每行一个公司名（与导入 CRM 的名单一致，自动跳过数字序号/表头）
#    只读查询接口，8 个客户约 1 秒完成，结果存 session/pool.json

# 1. 首次：建立登录态（会弹出浏览器，手动登录 CRM，保存后自动关闭）
#    ⚠️ 仅当你要用 --pool（页面捕获公海池）或页面通道（通道A）时才需要；
#    --excel + Token通道 完全不依赖登录态
python headless_grab.py --login

# 2. 抓取弹药（二选一）：
#    2a. Excel 名单转 ID（推荐，见第 0 步）
#    2b. 公海池页面捕获：打开公海池页面，监听接口自动捕获客户ID
python headless_grab.py --pool
#    （滚动/翻页越多，弹药越足；ID 存 session/pool.json）

# 3a. 立即抢一轮（验证链路）
python headless_grab.py --once

# 3b. 常驻挂机（到点自动发射，推荐）
python headless_grab.py --daemon
```

辅助命令：

```bash
python headless_grab.py --check-login        # 检查登录态与 Token 是否有效
python headless_grab.py --ids 1001,1002      # 手动指定弹药（跳过 --excel/--pool）
python headless_grab.py --dry-run            # 演练：mock 响应跑通全流程（零依赖）
python headless_grab.py --daemon --dry-run   # 演练守护调度
```

## 与扩展版对比

| 能力 | 扩展版 | 无头版 |
|---|---|---|
| 双通道齐射 | ✅ | ✅（同一套接口与分块/重试逻辑） |
| 智能预筛 | ✅ | ✅ |
| 命中复核 | ✅ | ✅ |
| 时间校准 | ✅ | ✅（Date 头多采样中位数） |
| 后台值守 | chrome.alarms | 自研调度循环（窗口去重） |
| 桌面通知/徽标/声音 | ✅ | 企业微信 Webhook 推送 |
| 公海池直连（504 未通） | 页面捕获 | 页面监听捕获（--pool）／**Excel 名单转 ID（--excel，推荐）** |
| 运行形态 | 需浏览器挂着 | 纯进程，可放服务器/计划任务 |

## 注意

- **Token 是敏感凭据**：只存 config.json 或环境变量，别提交到仓库/分享。
- **首次务必 `--dry-run` 演练**，确认流程无报错再实弹；批量锁定接口是写操作，勿用真实客户 ID 测试。
- **`--excel` 只读查询，安全**：仅调 `list-by-customer-name` 把客户名转 ID，不触任何写接口。
- **每天首次运行前建议 `--check-login`**：cookie 过期需重新 `--login`（浏览器登录态一般数天有效；且单点登录互斥——在其他设备登录会把本会话顶掉）。
- 到点发射时若 Token 通道为主力、页面通道为补充；两者窗口去重，不会重复发射。
- 服务端导入接口有并发保护（块间 150ms 间隔），不要自行调小。
