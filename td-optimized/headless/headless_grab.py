#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
同道抢单·无头浏览器版 v1.0
============================
基于扩展版（冲他妈的2）双通道逻辑的独立运行版本：
  - 通道A 页面通道：cookie+XSRF 直连 crm4api（lock-with-control），与扩展版行为一致
  - 通道B Token通道：open-agent Bearer Token（batch-import-ai-find-customer），批量锁定
  - 智能预筛：list-without-owner-customer-ids 只打无归属客户
  - 命中复核：发射后重新预筛，确认实际拿下数量
  - 时间校准：crm4api Date 头多采样取中位数
  - 通知：企业微信 Webhook（可选）

架构说明（关键设计）：
  无头浏览器（Playwright）只在两个"依赖页面"的环节介入：
    1. --login  建立/刷新登录态（cookie + XSRF），存 session/storage_state.json
    2. --pool   打开公海池页面，监听接口响应捕获客户ID，存 session/pool.json
  日常到点发射（--once / --daemon）阶段为纯 HTTP（httpx），浏览器无需常驻：
    登录态导出为 cookie 串后，页面通道用 httpx 模拟浏览器请求即可，资源占用极小。

用法：
  python headless_grab.py --login            # 首次：打开浏览器手动登录，保存登录态
  python headless_grab.py --pool             # 打开公海池页面抓取弹药（客户ID）
  python headless_grab.py --once             # 立即执行一轮双通道抢单
  python headless_grab.py --daemon           # 常驻，到点自动发射（推荐配合 --pool 缓存弹药）
  python headless_grab.py --dry-run          # 演练：mock 响应跑通全流程（零依赖）
  参数：--config 指定配置文件（默认 ./config.json）；--ids 直接指定弹药 ID
"""

import argparse
import json
import os
import queue
import random
import sys
import threading
import time
from datetime import datetime
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
CONFIG_PATH = APP_DIR / "config.json"
SESSION_DIR = APP_DIR / "session"
LOG_DIR = APP_DIR / "logs"

# ---------------- 接口常量（与扩展版完全一致） ----------------
OPEN_AGENT_BASE = "https://open-agent.tongdao.cn"
LOCK_URL = "https://crm4api.tongdao.cn/customerlock/lock-with-control.json"
RESULT_URL = "https://crm4api.tongdao.cn/customerlock/get-lock-result.json"
POOL_KEYWORDS = (
    "waitlockcust/list", "list-waitlockCus", "customer-pool/list",
    "list-wait-strong", "terdynamic/list", "waitlock/list", "gonghai/list"
)
DEFAULT_SKILL_NAME = "抢单自动锁客"

# ---------------- 全局状态 ----------------
_server_offset_ms = 0.0
_stdout_lock = threading.Lock()

# ---------------- 基础工具 ----------------
def uniq(seq):
    seen, out = set(), []
    for x in seq or []:
        s = str(x).strip()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
    return out

def chunk(seq, size):
    return [seq[i:i + size] for i in range(0, len(seq), size)]

def now_str():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")

def log(msg, level="INFO", file_only=False):
    line = f"[{now_str()}] [{level}] {msg}"
    if not file_only:
        with _stdout_lock:
            print(line, flush=True)
    try:
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        with open(LOG_DIR / f"grab-{datetime.now().strftime('%Y%m%d')}.log", "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass

def hit_log(msg):
    """醒目命中日志"""
    log("🎯 " + msg, "HIT")

def server_now_ms():
    return int(time.time() * 1000) + _server_offset_ms

# ---------------- 配置 ----------------
DEFAULTS = {
    "token": "",                       # open-agent Bearer Token（vacs.tongdao.cn 申请；也可用环境变量 TD_TOKEN）
    "employee_id": "110003290",        # CRM 员工编号
    "skill_name": "抢单自动锁客",       # 锁客 Skill 名（同名复用/自动创建）
    "crm_base": "https://newcrm.tongdao.cn",
    "target_times": ["11:44:57", "11:59:57", "12:59:57"],
    "search_tag": "",                  # 公海池搜索器名（留空则自动选择）
    "pool_url": "",                    # 公海池页面 URL（--pool 用；留空则打开 CRM 首页手动导航）
    "pool_pages": 60,                  # 公海池最大翻页数
    "page_concurrency": 6,             # 页面通道并发
    "page_chunk": 60,                  # 页面通道单请求 ID 数（≤60）
    "page_retry": 2,                   # 页面通道重试次数
    "burst": False,                    # 页面通道爆发模式（0 延迟重试 + 4s 超时）
    "shard_count": 0,                 # 独立长连接分片数（0=与 page_concurrency 相同）
    "http2": True,                    # 尝试 HTTP/2 多路复用（服务端不支持自动回落）
    "warm_stages": [60, 30, 10, 2],   # 多档预热：建连接后各档自检/补连接/重校时
    "staged_fire": True,              # 预装发射：最后预热档完成弹药装填+线程驻留，T-0 只做 event.set()
    "fire_channel": "page",            # 发射通道：page=仅页面直连(默认) / token=仅Token / both=双通道
    "token_chunk": 400,                # Token 通道单次导入 ID 数（≤400）
    "pre_warm_seconds": 60,            # 到点前预热提前量
    "verify_wait_seconds": 3,          # 命中复核等待
    "wecom_webhook": "",               # 企业微信 Webhook（命中/失败推送）
    "notify_hit_only": True,           # 仅命中时推送，不推送过程日志
}

def load_config(path):
    cfg = dict(DEFAULTS)
    if Path(path).exists():
        try:
            with open(path, encoding="utf-8") as f:
                cfg.update(json.load(f))
        except Exception as e:
            log(f"配置文件解析失败: {e}", "ERROR")
            sys.exit(1)
    # 环境变量 TD_TOKEN 优先
    env_token = os.environ.get("TD_TOKEN", "").strip()
    if env_token:
        cfg["token"] = env_token
    return cfg

# ---------------- 时间校准（秒边界检测 + 中位数兜底） ----------------
def _sample_server_date(client):
    """单次采样：返回 (本地中点时刻ms, 服务器Date头秒级时间戳ms) 或 None"""
    import email.utils
    try:
        t0 = time.time() * 1000
        r = client.head(LOCK_URL, follow_redirects=False, timeout=4)
        t1 = time.time() * 1000
        date_h = r.headers.get("date")
        if not date_h:
            return None
        st = email.utils.parsedate_to_datetime(date_h).timestamp() * 1000
        return ((t0 + t1) / 2, st, t1 - t0)
    except Exception:
        return None

def calibrate_server_time(client, quick=False):
    """校准本地时钟与服务器的偏差。

    优先用"秒边界检测"：Date 头只精确到秒，但连续采样中服务器秒数跳变的那一刻
    是精确已知的（新秒的起点），用跳变前后两次采样的本地时刻取中点，
    误差可压到采样间隔的一半（约 ±20ms）。采样窗口 2.6s 内必然包含一次跳秒。
    找不到跳变时退回旧的中位数法。
    """
    global _server_offset_ms
    samples = []
    window = 1.2 if quick else 2.6
    deadline = time.time() + window
    while time.time() < deadline:
        s = _sample_server_date(client)
        if s:
            samples.append(s)
        time.sleep(0.04)

    # 1) 秒边界检测：找服务器秒数跳变的相邻采样对
    edge_offsets = []
    for (m0, st0, _), (m1, st1, _) in zip(samples, samples[1:]):
        if st1 > st0:
            # 跳变发生在本地时刻 m0~m1 之间，跳变瞬间服务器时间恰为 st1
            edge_offsets.append(st1 - (m0 + m1) / 2)
    if edge_offsets:
        edge_offsets.sort()
        _server_offset_ms = round(edge_offsets[len(edge_offsets) // 2])
        log(f"时间校准完成（秒边界法），偏差 {_server_offset_ms}ms（{len(samples)}次采样，{len(edge_offsets)}次跳变）")
        return

    # 2) 兜底：中位数法（误差受 Date 头 1s 粒度影响）
    offsets = [st - mid for mid, st, _ in samples]
    if offsets:
        offsets.sort()
        _server_offset_ms = round(offsets[len(offsets) // 2])
        log(f"时间校准完成（中位数兜底），偏差 {_server_offset_ms}ms（{len(samples)}次采样）", "WARN")
    else:
        log("校准失败，使用本地时间", "WARN")

def target_timestamp(time_str):
    h, m, s = time_str.split(":")
    d = datetime.fromtimestamp(server_now_ms() / 1000)
    d = d.replace(hour=int(h), minute=int(m), second=0, microsecond=0)
    return int(d.timestamp() * 1000) + round(float(s) * 1000)  # 秒支持小数，如 11:44:59.5

def next_target(cfg, grace_ms=0):
    now = server_now_ms()
    tss = sorted(target_timestamp(t) for t in cfg["target_times"])
    for ts in tss:
        if ts > now:
            return ts
    # 宽限期：刚过点的窗口仍算当前目标。防止预热档工作（校准 1.2s 等）
    # 恰好跨过 T-0 时，next_target 直接跳到明天导致当天窗口整窗丢失。
    if grace_ms and tss and 0 <= now - tss[-1] < grace_ms:
        return tss[-1]
    return tss[0] + 24 * 3600 * 1000

# ---------------- Token 通道（open-agent，纯 HTTP） ----------------
def _import_httpx():
    try:
        import httpx
        return httpx
    except ImportError:
        log("缺少 httpx，请安装: pip install -i https://pypi.tuna.tsinghua.edu.cn/simple httpx", "ERROR")
        sys.exit(1)

def make_client(cfg, cookies=None):
    httpx = _import_httpx()
    headers = {
        "Accept": "application/json, text/plain, */*",
        "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36",
    }
    if cookies:
        headers["Cookie"] = cookies
    return httpx.Client(headers=headers, timeout=10.0, follow_redirects=False)

def token_request(client, path, params=None, method="GET", token=""):
    if not token:
        raise RuntimeError("NO_TOKEN")
    headers = {"Authorization": "Bearer " + token}
    url = OPEN_AGENT_BASE + path
    if method == "GET":
        r = client.get(url, params=params or {}, headers=headers)
    else:
        r = client.post(url, data=params or {}, headers=headers)
    if r.status_code in (401, 403):
        raise RuntimeError("TOKEN_INVALID")
    try:
        return r.json()
    except Exception:
        # 非 JSON 响应（网关错误页等）不能当作成功
        log(f"接口返回非JSON（HTTP {r.status_code}）: {r.text[:80]}", "WARN")
        return {"_raw": r.text, "flag": 0}

def with_retry(fn, tries=3, base_delay=300):
    last = None
    for i in range(tries):
        try:
            return fn()
        except RuntimeError as e:
            last = e
            if str(e) == "TOKEN_INVALID":
                raise
            time.sleep(base_delay * (i + 1) / 1000)
        except Exception as e:
            last = e
            time.sleep(base_delay * (i + 1) / 1000)
    raise last

def ensure_skill(client, cfg, cached_skill_id=""):
    """同名锁客 Skill 复用/创建，返回 skill_id"""
    if cached_skill_id:
        return cached_skill_id
    token = cfg["token"]
    skill_name = cfg.get("skill_name") or DEFAULT_SKILL_NAME
    lst = with_retry(lambda: token_request(client, "/open/claw/skill/list", token=token), 2, 250)
    if lst and lst.get("flag") == 1 and isinstance(lst.get("data"), list):
        hit = next((s for s in lst["data"] if s.get("ruleName") == skill_name), None)
        if hit and hit.get("id"):
            return str(hit["id"])
    # 同名不存在则创建
    httpx = _import_httpx()
    r = httpx.post(OPEN_AGENT_BASE + "/open/claw/skill/upload",
                   headers={"Authorization": "Bearer " + token},
                   data={"ruleName": skill_name, "ruleText": "抢单控制台自动创建的锁客规则，用于批量导入锁定客户"},
                   timeout=10)
    lst2 = with_retry(lambda: token_request(client, "/open/claw/skill/list", token=token), 2, 250)
    hit2 = next((s for s in (lst2.get("data") if lst2 and isinstance(lst2.get("data"), list) else [])
                 if s.get("ruleName") == skill_name), None)
    if hit2 and hit2.get("id"):
        return str(hit2["id"])
    raise RuntimeError("SKILL_CREATE_FAIL")

def batch_import_ids(client, cfg, ids, skill_id):
    """批量导入锁定：400/块串行，3次重试，块间150ms。返回 {total, hasOwner, grabbed, skipped}"""
    ids = uniq(ids)
    result = {"total": 0, "hasOwner": [], "grabbed": [], "skipped": 0}
    if not ids:
        return result
    for c in chunk(ids, cfg["token_chunk"]):
        try:
            resp = with_retry(lambda: token_request(
                client, "/open/hpo/claw/customer/batch-import-ai-find-customer",
                {"botSkillId": skill_id, "customerIds": ",".join(c)}, "POST", cfg["token"]),
                3, 400)
        except Exception:
            result["skipped"] += len(c)
            continue
        data = (resp or {}).get("data") or {}
        if resp and resp.get("flag") == 1:
            result["total"] += int(data.get("totalCount") or len(c))
            owned = [str(x) for x in (data.get("hasOwnerCustomerIds") or [])]
            result["hasOwner"].extend(owned)
            owned_set = set(owned)
            result["grabbed"].extend(x for x in c if x not in owned_set)
        else:
            result["skipped"] += len(c)
        time.sleep(0.15)
    return result

def query_without_owner(client, cfg, ids):
    """智能预筛：返回无归属客户 ID 列表"""
    ids = uniq(ids)
    out = []
    if not ids:
        return out
    for c in chunk(ids, cfg["token_chunk"]):
        try:
            resp = with_retry(lambda: token_request(
                client, "/open/hpo/claw/customer/list-without-owner-customer-ids",
                {"customerIds": ",".join(c)}, "POST", cfg["token"]), 2, 250)
        except Exception:
            continue
        if resp and resp.get("flag") == 1 and isinstance(resp.get("data"), list):
            out.extend(str(x) for x in resp["data"])
    return uniq(out)

def fetch_search_tags(client, cfg):
    try:
        resp = with_retry(lambda: token_request(
            client, "/open/hpo/claw/customersearch/list-search-tag",
            {"pageCode": 1}, "GET", cfg["token"]), 2, 250)
        if resp and resp.get("flag") == 1 and isinstance(resp.get("data"), list):
            return [t.get("tagName") for t in resp["data"] if t.get("tagName")]
    except Exception:
        pass
    return []

# ---------------- 登录态 / 公海池弹药（Playwright 无头浏览器） ----------------
def _import_playwright():
    try:
        from playwright.sync_api import sync_playwright
        return sync_playwright
    except ImportError:
        log("缺少 playwright，请安装: pip install -i https://pypi.tuna.tsinghua.edu.cn/simple playwright", "ERROR")
        sys.exit(1)

def storage_path():
    SESSION_DIR.mkdir(parents=True, exist_ok=True)
    return str(SESSION_DIR / "storage_state.json")

def build_cookie_str(cookies_list):
    """从 Playwright cookies 构建 Cookie header"""
    return "; ".join(f"{c['name']}={c['value']}" for c in cookies_list)

def extract_xsrf(cookies_list):
    names = ("XSRF-TOKEN", "xsrf-token", "_csrf", "csrfToken")
    for c in cookies_list:
        if c["name"] in names:
            return c["value"]
    return ""

def run_login(cfg, headless=False):
    """打开浏览器手动登录 CRM，成功后保存 storage_state"""
    sync_playwright = _import_playwright()
    log("启动浏览器，请在打开的窗口中登录 CRM（登录成功后本命令自动结束）...")
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=headless)
        ctx = browser.new_context()
        page = ctx.new_page()
        page.goto(cfg["crm_base"] + "/", wait_until="domcontentloaded", timeout=60000)
        # 轮询检测登录成功（出现 XSRF cookie 且跳离登录页）
        deadline = time.time() + 300
        while time.time() < deadline:
            time.sleep(1)
            cookies = ctx.cookies()
            xsrf = extract_xsrf(cookies)
            if xsrf and "login" not in page.url.lower():
                break
        ctx.storage_state(path=storage_path())
        c = ctx.cookies()
        log(f"登录态已保存（cookie {len(c)} 条，XSRF={extract_xsrf(c)[:8]}...）", "SUCCESS")
        browser.close()

def open_login_ctx(headless=True):
    """以已保存登录态打开无头浏览器上下文；登录态缺失时提示 --login"""
    sync_playwright = _import_playwright()
    sp = storage_path()
    if not Path(sp).exists():
        log("未找到登录态，请先运行: python headless_grab.py --login", "ERROR")
        sys.exit(1)
    pw = sync_playwright().start()
    try:
        browser = pw.chromium.launch(headless=headless)
        ctx = browser.new_context(storage_state=sp)
        return pw, browser, ctx
    except Exception as e:
        pw.stop()
        log(f"浏览器启动失败: {e}", "ERROR")
        sys.exit(1)

def check_login_valid(cfg):
    """用已保存的 cookie 探测 crm4api 是否仍有效（HEAD lock 接口看 200 且非登录跳转）"""
    sp = storage_path()
    if not Path(sp).exists():
        return False, "无登录态"
    try:
        with open(sp, encoding="utf-8") as f:
            state = json.load(f)
        cookies = state.get("cookies", [])
        if not cookies:
            return False, "登录态为空"
        cookie_str = build_cookie_str(cookies)
        xsrf = extract_xsrf(cookies)
        client = make_client(cfg, cookies=cookie_str)
        headers = {}
        if xsrf:
            headers["x-xsrf-token"] = xsrf
        r = client.head(LOCK_URL, headers=headers, follow_redirects=False, timeout=5)
        ok = r.status_code == 200
        return ok, f"crm4api HTTP {r.status_code}"
    except Exception as e:
        return False, str(e)

def capture_pool(cfg):
    """无头浏览器打开公海池页面，监听接口响应捕获客户ID，保存 session/pool.json"""
    pw, browser, ctx = open_login_ctx(headless=True)
    collected = {}
    collected_lock = threading.Lock()
    try:
        page = ctx.new_page()
        def on_response(resp):
            url = resp.url
            if not any(kw in url for kw in POOL_KEYWORDS):
                return
            try:
                body = resp.json()
            except Exception:
                return
            lst = None
            d = body.get("data") if isinstance(body, dict) else None
            if isinstance(d, dict):
                lst = d.get("list") or d.get("rows") or d.get("records")
            elif isinstance(d, list):
                lst = d
            elif isinstance(body, list):
                lst = body
            ids = []
            for item in lst or []:
                if not isinstance(item, dict):
                    continue
                cid = item.get("customerId") or item.get("customer_id") or item.get("id") or item.get("custId")
                if cid is not None and str(cid).strip():
                    ids.append(str(cid).strip())
                if isinstance(item.get("customer"), dict):
                    c2 = item["customer"].get("customerId")
                    if c2 is not None:
                        ids.append(str(c2).strip())
            if ids:
                with collected_lock:
                    merged = uniq(collected.get("ids", []) + ids)
                    collected["ids"] = merged
                log(f"捕获公海池响应 {len(ids)} 个（累计 {len(collected['ids'])}）")
        page.on("response", on_response)
        url = cfg.get("pool_url") or (cfg["crm_base"] + "/")
        log(f"打开 {url}（请导航到公海池/客户池列表页；滚动翻页会自动捕获）...")
        page.goto(url, wait_until="domcontentloaded", timeout=60000)
        # 滚动 3 屏触发懒加载
        for _ in range(3):
            page.mouse.wheel(0, 2000)
            time.sleep(1.5)
        time.sleep(3)
        ids = uniq(collected.get("ids", []))
        if not ids:
            # 兜底：从页面文本正则提取
            html = page.content()
            import re
            cands = set(re.findall(r'customerId["\':=\s]+(\d{5,})', html))
            ids = uniq(sorted(cands))
            if ids:
                log(f"DOM 兜底提取 {len(ids)} 个客户ID")
        if ids:
            (SESSION_DIR).mkdir(parents=True, exist_ok=True)
            with open(SESSION_DIR / "pool.json", "w", encoding="utf-8") as f:
                json.dump({"ids": ids, "updated": now_str()}, f, ensure_ascii=False, indent=2)
            log(f"弹药已保存 session/pool.json，共 {len(ids)} 个客户ID", "SUCCESS")
        else:
            log("未捕获到任何客户ID，请确认已打开公海池列表并加载出数据", "WARN")
    finally:
        browser.close()
        pw.stop()

def load_pool_ids():
    p = SESSION_DIR / "pool.json"
    if not p.exists():
        return []
    try:
        with open(p, encoding="utf-8") as f:
            return uniq(json.load(f).get("ids", []))
    except Exception:
        return []


def excel_names_to_pool(excel_path, cfg):
    """读取客户名单 Excel，用 Token 通道把客户名转成客户ID，存 session/pool.json

    Excel 格式约定（与用户每日导入 CRM 的名单一致）：
      Sheet1 每行一个公司名，允许首行有数字序号/表头，自动跳过。
    """
    if not Path(excel_path).exists():
        log(f"Excel 不存在: {excel_path}", "ERROR")
        sys.exit(1)
    try:
        from openpyxl import load_workbook
    except ImportError:
        log("缺少 openpyxl，请先安装：pip install -i https://pypi.tuna.tsinghua.edu.cn/simple openpyxl", "ERROR")
        sys.exit(1)

    # 1) 读客户名
    wb = load_workbook(excel_path, read_only=True)
    names = []
    for ws in wb.worksheets:
        if not names:
            for row in ws.iter_rows(values_only=True):
                v = row[0] if row else None
                if v is None:
                    continue
                s = str(v).strip()
                if not s:
                    continue
                # 跳过纯数字序号/表头行
                if s.isdigit() or s.lower() in ("客户名", "公司名", "客户名称", "企业名称", "name"):
                    continue
                names.append(s)
    wb.close()
    names = list(dict.fromkeys(names))  # 去重保序
    if not names:
        log("Excel 中未解析到任何客户名（Sheet1 每行一个公司名）", "ERROR")
        sys.exit(1)
    log(f"Excel 解析出 {len(names)} 个客户名")

    # 2) Token 通道逐名转 ID（只读查询，安全）
    token = cfg.get("token") or os.environ.get("TD_TOKEN", "")
    if not token:
        log("未配置 Token：请在 config.json 填 token 或用环境变量 TD_TOKEN", "ERROR")
        sys.exit(1)
    client = make_client(cfg)
    hits, missed = [], []
    for i, name in enumerate(names, 1):
        try:
            body = with_retry(lambda _n=name: token_request(
                client, "/open/hpo/claw/customer/list-by-customer-name",
                {"customerName": _n}, method="POST", token=token), 2, 250)
            items = (body.get("data") or []) if isinstance(body, dict) else []
            if items and items[0].get("customerId"):
                hits.append((str(items[0]["customerId"]), name))
                log(f"  [{i}/{len(names)}] {name} → ID {items[0]['customerId']}", "SUCCESS")
            else:
                missed.append(name)
                log(f"  [{i}/{len(names)}] {name} → 未命中（CRM 无此客户）", "WARN")
        except RuntimeError as e:
            if str(e) == "TOKEN_INVALID":
                log("Token 失效，请重新申请后在 config.json 更新", "ERROR")
                sys.exit(1)
            missed.append(name)
            log(f"  [{i}/{len(names)}] {name} → 查询失败: {e}", "WARN")
        except Exception as e:
            missed.append(name)
            log(f"  [{i}/{len(names)}] {name} → 查询异常: {e}", "WARN")

    ids = [i for i, _ in hits]
    if ids:
        save_pool_ids(ids, priority=ids)  # Excel 名单是点名目标，标记为优先（发射时前置）
        log(f"弹药已保存 session/pool.json，共 {len(ids)} 个客户ID（未命中 {len(missed)} 个）", "SUCCESS")
        if missed:
            log("未命中名单: " + "、".join(missed[:10]) + ("…" if len(missed) > 10 else ""), "WARN")
    else:
        log("没有客户转换成功，未写入弹药。请确认 Excel 里的公司名与 CRM 客户名一致", "ERROR")
        sys.exit(1)

# ---------------- 页面通道（httpx 模拟浏览器，cookie+XSRF） ----------------
def page_lock_batch(client, cfg, xsrf, ids, referer):
    """单块页面通道锁单请求。返回 (ok_flag, result_summary, lock_key, req_time)"""
    body = {"customerIds[]": ids}
    headers = {
        "x-xsrf-token": xsrf,
        "x-client-type": "web",
        "x-requested-with": "XMLHttpRequest",
        "referer": referer,
        "origin": cfg["crm_base"],
        "accept": "application/json, text/plain, */*",
        "connection": "keep-alive",
    }
    timeout = 4.0 if cfg["burst"] else 6.0
    try:
        r = client.post(LOCK_URL, data=body, headers=headers, timeout=timeout)
    except Exception as e:
        # 传输层失败：请求大概率未送达，重试（重复提交同一批ID是幂等的，服务端按已锁定/有归属处理）
        return {"error": f"网络异常: {e}", "retryable": True}
    try:
        j = r.json()
    except Exception:
        # 收到响应但非JSON（网关错误页等）：无法确认是否已处理，按可重试
        return {"error": f"HTTP {r.status_code}: {r.text[:80]}", "retryable": True}
    if r.status_code >= 500:
        return {"error": f"HTTP {r.status_code}", "retryable": True}
    if not (r.status_code == 200 and j.get("flag") == 1):
        text = r.text[:80]
        # 服务端已给出业务判定：仅"繁忙/限流"（未真正处理）可重试，其余为最终结果
        retryable = any(k in text for k in ("繁忙", "限流"))
        return {"error": f"HTTP {r.status_code}: {text}", "retryable": retryable}
    data = j.get("data") or {}
    lst = data.get("resultList") or []
    if lst:
        success = sum(1 for it in lst if it.get("lockResult"))
        return {"ok": True, "success": success, "total": len(lst),
                "summary": [f"{it.get('customerName') or it.get('customerId')}:{'成功' if it.get('lockResult') else '失败'}"
                            for it in lst]}
    if str(data.get("bizCode")) == "3" and data.get("lockKey"):
        return {"ok": True, "processing": True, "lockKey": data.get("lockKey"),
                "reqTime": data.get("reqTime"), "ids": ids}
    return {"ok": True, "accepted": True, "bizCode": data.get("bizCode")}

def page_query_result(client, cfg, xsrf, ids, lock_key, req_time):
    body = {"customerIds[]": ids, "reqTime": req_time or "", "lockKey": lock_key or ""}
    headers = {
        "x-xsrf-token": xsrf, "x-client-type": "web", "x-requested-with": "XMLHttpRequest",
        "referer": cfg["crm_base"] + "/", "origin": cfg["crm_base"],
        "accept": "application/json, text/plain, */*",
    }
    try:
        r = client.post(RESULT_URL, data=body, headers=headers, timeout=8)
        j = r.json()
    except Exception:
        return 0
    if r.status_code == 200 and j.get("flag") == 1 and isinstance(j.get("data"), dict):
        lst = j["data"].get("resultList") or []
        return sum(1 for it in lst if it.get("lockResult"))
    return 0

def try_lock_chunk(client, cfg, xsrf, ids_chunk, referer):
    """单块锁定（含重试与"处理中"二次查询）。发射路径共用的原子单元。

    返回 {"ok", "success", "submitted", "processing"} 或 {"ok":False, "error":...}
    """
    for attempt in range(cfg["page_retry"] + 1):
        r = page_lock_batch(client, cfg, xsrf, ids_chunk, referer)
        if r.get("ok"):
            if r.get("processing"):
                got = page_query_result(client, cfg, xsrf, r["ids"], r["lockKey"], r["reqTime"])
                if cfg["burst"]:
                    time.sleep(0.2)
                    got = max(got, page_query_result(client, cfg, xsrf, r["ids"], r["lockKey"], r["reqTime"]))
                return {"ok": True, "success": got, "submitted": len(ids_chunk),
                        "processing": {"ids": r["ids"], "lockKey": r["lockKey"],
                                       "reqTime": r["reqTime"], "got": got}}
            return {"ok": True, "success": r.get("success", 0), "submitted": len(ids_chunk)}
        if not r.get("retryable") or attempt >= cfg["page_retry"]:
            return {"ok": False, "error": r.get("error", "未知错误")}
        delay = 0 if cfg["burst"] else (0.05 + random.random() * 0.05)
        if delay:
            time.sleep(delay)

def fire_page_channel(shards, cfg, xsrf, ids, referer):
    """页面通道爆发：多连接分片 + 分块并发 + 重试（常规路径，未预装时的兜底）。

    shards: [{"client":..,"alive":True}, ...]（多连接分片）；也兼容传单个 client。
    返回 {success, submitted, errors, processing, first_ms, total_ms}
    """
    ids = uniq(ids)
    if not ids or not xsrf:
        return {"success": 0, "submitted": 0, "errors": 0, "processing": [], "skip": not bool(xsrf),
                "first_ms": 0, "total_ms": 0}
    if not isinstance(shards, list):
        shards = [{"client": shards, "alive": True}]
    chunks = chunk(ids, cfg["page_chunk"])
    # 并发上限 = 连接数（每个线程独占一条已预热连接）
    conc = max(1, min(cfg["page_concurrency"], len(shards)))
    log(f"[页面通道] {len(ids)} 个目标，分 {len(chunks)} 块，并发 {conc}（连接 {len(shards)} 条），重试 {cfg['page_retry']}")
    success = submitted = errors = 0
    cnt_lock = threading.Lock()
    processing_chunks = []  # 异步处理中的块，供发射后二次复核
    chunk_q = queue.Queue()
    for c in chunks:
        chunk_q.put(c)
    lat = []
    t_start = time.time()

    def work(shard):
        nonlocal success, submitted, errors
        client = shard["client"]
        while True:
            try:
                ids_chunk = chunk_q.get_nowait()
            except queue.Empty:
                return
            out = try_lock_chunk(client, cfg, xsrf, ids_chunk, referer)
            with cnt_lock:
                if out["ok"]:
                    success += out.get("success", 0)
                    submitted += out.get("submitted", 0)
                    if out.get("processing"):
                        processing_chunks.append(out["processing"])
                else:
                    errors += 1
                    log(f"[页面通道] 块失败: {out.get('error')}", "WARN")
                lat.append((time.time() - t_start) * 1000)

    threads = [threading.Thread(target=work, args=(s,)) for s in shards[:conc]]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    done = lat
    return {"success": success, "submitted": submitted, "errors": errors, "processing": processing_chunks,
            "first_ms": round(min(done), 1) if done else 0, "total_ms": round((time.time() - t_start) * 1000, 1)}

def make_shard_client(cfg, cookies=None, use_http2=True):
    """建一个"绑定单条长连接"的客户端：max_connections=1，保证该连接预热后一直复用"""
    httpx = _import_httpx()
    headers = {
        "Accept": "application/json, text/plain, */*",
        "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36",
    }
    if cookies:
        headers["Cookie"] = cookies
    limits = httpx.Limits(max_connections=1, max_keepalive_connections=1, keepalive_expiry=300)
    try:
        return httpx.Client(headers=headers, timeout=10.0, follow_redirects=False,
                            limits=limits, http2=use_http2)
    except Exception:
        # 未安装 h2 时回退 HTTP/1.1
        return httpx.Client(headers=headers, timeout=10.0, follow_redirects=False,
                            limits=limits, http2=False)

def prepare_page_channel(cfg, shard_count=None):
    """建立并预热 N 条独立长连接（每分片一条，握手全部提前完成）。

    相比单连接版本：并发线程各自独占一条已握手连接，发射瞬间没有任何
    TCP/TLS 握手和连接池排队开销。
    返回 {"shards","xsrf","cookie_str"}；失败返回 None。
    """
    sp = storage_path()
    if not Path(sp).exists():
        log("[页面通道] 无登录态，请先运行 --login", "ERROR")
        return None
    try:
        with open(sp, encoding="utf-8") as f:
            state = json.load(f)
    except Exception as e:
        log(f"[页面通道] 登录态读取失败: {e}", "ERROR")
        return None
    cookies = state.get("cookies", [])
    cookie_str = build_cookie_str(cookies)
    xsrf = extract_xsrf(cookies)
    if not xsrf:
        log("[页面通道] 未找到 XSRF cookie，请重新 --login", "ERROR")
        return None

    n = int(shard_count or cfg.get("shard_count") or 0) or cfg["page_concurrency"]
    n = max(1, n)
    if n < cfg["page_concurrency"]:
        log(f"[页面通道] 分片数 {n} < 并发 {cfg['page_concurrency']}，实际并发受连接数限制", "WARN")
    use_http2 = bool(cfg.get("http2", True))
    shards, alive_cnt, total_ms = [], 0, 0.0
    for i in range(n):
        client = make_shard_client(cfg, cookie_str, use_http2)
        info = {"client": client, "idx": i, "alive": False, "http_version": None, "warm_ms": 0}
        t0 = time.time()
        try:
            r = client.head(LOCK_URL, headers={"x-xsrf-token": xsrf}, follow_redirects=False, timeout=5)
            info["alive"] = r.status_code < 500
            info["http_version"] = getattr(r, "http_version", None)
        except Exception as e:
            log(f"[分片 {i+1}] 预热失败: {e}", "WARN")
        info["warm_ms"] = round((time.time() - t0) * 1000, 1)
        total_ms += info["warm_ms"]
        alive_cnt += 1 if info["alive"] else 0
        shards.append(info)
    proto = next((s["http_version"] for s in shards if s.get("http_version")), "未知")
    log(f"[页面通道] 建立 {len(shards)} 条独立长连接（{proto}），可用 {alive_cnt}，握手总耗时 {total_ms:.0f}ms")
    return {"shards": shards, "xsrf": xsrf, "cookie_str": cookie_str, "created": time.time()}

def refresh_shards(page, cfg):
    """多档预热：检查每条连接是否还活着，失效的当场重建"""
    if not page:
        return page
    rebuilt = 0
    for s in page["shards"]:
        try:
            r = s["client"].head(LOCK_URL, headers={"x-xsrf-token": page["xsrf"]},
                                 follow_redirects=False, timeout=5)
            s["alive"] = r.status_code < 500
            s["http_version"] = getattr(r, "http_version", s.get("http_version"))
        except Exception:
            s["alive"] = False
        if not s["alive"]:
            try:
                s["client"].close()
            except Exception:
                pass
            s["client"] = make_shard_client(cfg, page["cookie_str"], bool(cfg.get("http2", True)))
            s["alive"] = True
            rebuilt += 1
    if rebuilt:
        log(f"[预热] 重建 {rebuilt} 条失效连接")
    page["alive_count"] = sum(1 for s in page["shards"] if s["alive"])
    return page

def verify_page_channel(client, cfg, xsrf, processing_chunks):
    """发射后复核：对"处理中"的块重新查询锁定结果，返回新增确认数"""
    extra = 0
    for pc in processing_chunks:
        got = page_query_result(client, cfg, xsrf, pc["ids"], pc["lockKey"], pc["reqTime"])
        if got > pc.get("got", 0):
            extra += got - pc["got"]
            pc["got"] = got
    return extra

# ---------------- 预装发射（v3.0） ----------------
def save_pool_ids(ids, priority=None):
    """弹药落盘 session/pool.json。

    priority: 优先目标 ID（--ids / --excel 指定的名单）。发射时优先目标排在最前，
    竞争激烈的整点释放里，最想要的客户随第一波请求出去。
    """
    SESSION_DIR.mkdir(parents=True, exist_ok=True)
    d = {"ids": uniq(ids), "priority_ids": uniq(priority) if priority else [], "updated": now_str()}
    with open(SESSION_DIR / "pool.json", "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=2)

def load_pool_detail():
    """读弹药明细 {"ids", "priority_ids"}（向后兼容旧格式：无 priority_ids 字段时为空）"""
    p = SESSION_DIR / "pool.json"
    out = {"ids": [], "priority_ids": []}
    if not p.exists():
        return out
    try:
        with open(p, encoding="utf-8") as f:
            d = json.load(f)
        out["ids"] = uniq(d.get("ids", []))
        out["priority_ids"] = uniq(d.get("priority_ids", []))
    except Exception:
        pass
    return out

def build_fire_plan(ids, cfg, priority=None):
    """发射计划：优先目标前置 → 按块大小切分。返回 {"chunks": [[id,...],...], "count": n}"""
    ids = uniq(ids)
    if priority:
        prio = set(str(x) for x in priority)
        head = [i for i in ids if i in prio]
        if head and len(head) < len(ids):
            log(f"[发射计划] 优先目标 {len(head)} 个前置（总 {len(ids)}）")
            ids = head + [i for i in ids if i not in prio]
    return {"chunks": chunk(ids, cfg["page_chunk"]), "count": len(ids)}

class StagedFire:
    """预装发射：把"读弹药→优先级排序→分块→线程创建"全部提前到预热阶段完成。

    发射时刻（T-0）的关键路径只剩 event.set()：驻留线程被唤醒后直接在
    已预热的长连接上发第一波请求，无磁盘 IO、无 JSON 解析、无线程创建。
    块队列动态分配（谁先打完谁取下一块），保持与常规路径相同的负载均衡。
    """

    def __init__(self, cfg, page, ids, priority=None):
        self.cfg = cfg
        self.page = page
        self.ids = uniq(ids)
        self.xsrf = page["xsrf"]
        self.referer = cfg["crm_base"] + "/"
        if priority is None:
            priority = load_pool_detail()["priority_ids"]
        self.plan = build_fire_plan(self.ids, cfg, priority)
        self.event = threading.Event()
        self.cnt_lock = threading.Lock()
        self.success = self.submitted = self.errors = 0
        self.processing = []
        self.lat = []
        self.wake_lat = []
        self.t_fire = None
        self.threads = []
        self._spawn()

    def _spawn(self):
        shards = [s for s in self.page["shards"] if s.get("alive", True)] or self.page["shards"]
        n = max(1, min(self.cfg["page_concurrency"], len(shards), len(self.plan["chunks"])))
        self.chunk_q = queue.Queue()
        for c in self.plan["chunks"]:
            self.chunk_q.put(c)
        for i in range(n):
            t = threading.Thread(target=self._worker, args=(shards[i],), daemon=True)
            self.threads.append(t)
        for t in self.threads:
            t.start()
        log(f"[预装] {self.plan['count']} 个目标 / {len(self.plan['chunks'])} 块，"
            f"{len(self.threads)} 线程驻留等待发射信号")

    def _worker(self, shard):
        self.event.wait()
        with self.cnt_lock:
            self.wake_lat.append((time.time() - self.t_fire) * 1000)
        client = shard["client"]
        while True:
            try:
                ids_chunk = self.chunk_q.get_nowait()
            except queue.Empty:
                return
            out = try_lock_chunk(client, self.cfg, self.xsrf, ids_chunk, self.referer)
            with self.cnt_lock:
                if out["ok"]:
                    self.success += out.get("success", 0)
                    self.submitted += out.get("submitted", 0)
                    if out.get("processing"):
                        self.processing.append(out["processing"])
                else:
                    self.errors += 1
                    log(f"[页面通道] 块失败: {out.get('error')}", "WARN")
                self.lat.append((time.time() - self.t_fire) * 1000)

    def fire(self):
        """发射：唤醒全部驻留线程并等待完成。返回与 fire_page_channel 同构的结果。"""
        self.t_fire = time.time()
        self.event.set()
        for t in self.threads:
            t.join()
        return {"success": self.success, "submitted": self.submitted, "errors": self.errors,
                "processing": self.processing,
                "first_ms": round(min(self.lat), 1) if self.lat else 0,
                "total_ms": round(max(self.lat), 1) if self.lat else 0,
                "release_ms": round(max(self.wake_lat), 2) if self.wake_lat else 0}

# ---------------- 通知（企业微信 Webhook） ----------------
def notify_hit(cfg, grabbed, source=""):
    if not grabbed:
        return
    text = f"🎯 同道抢单命中 {grabbed} 单！"
    if source:
        text += f"\n通道：{source}"
    text += f"\n时间：{now_str()}"
    log(text, "HIT")
    if cfg.get("wecom_webhook"):
        wecom_send(cfg["wecom_webhook"], text)

def notify_fail(cfg, msg):
    if cfg.get("notify_hit_only"):
        return
    log(msg, "WARN")
    if cfg.get("wecom_webhook"):
        wecom_send(cfg["wecom_webhook"], f"⚠️ 同道抢单：{msg}")

def wecom_send(webhook, text):
    httpx = _import_httpx()
    try:
        httpx.post(webhook, json={"msgtype": "markdown", "markdown": {"content": text}}, timeout=8)
    except Exception as e:
        log(f"企业微信推送失败: {e}", "WARN")

# ---------------- 抢单编排 ----------------
def run_once(cfg, ids, dry_run=False, window_key="manual", source="手动", warm=None, staged=None):
    """按 fire_channel 分发：page=页面直连（默认）/ token|both=旧双通道逻辑"""
    if cfg.get("fire_channel", "page") == "page":
        return run_once_page(cfg, ids, dry_run, window_key, source, warm, staged)
    return run_once_legacy(cfg, ids, dry_run, window_key, source)

def run_once_page(cfg, ids, dry_run=False, window_key="manual", source="手动", warm=None, staged=None):
    """页面通道直连发射：cookie+XSRF 直打 crm4api lock-with-control，全程不走 Token。

    与旧流程的区别：
      - 发射前不做预筛。公海客户是到点才释放的，到点瞬间预筛可能把刚释放但
        服务端状态未同步的客户误判为"有归属"而整轮不发；lock-with-control 本身
        逐客户返回锁定结果，已有归属的会被服务端直接判失败，无需预筛。
      - 复核按服务端逐客户判定（resultList / get-lock-result），
        不再用"无归属数量变化"推算，避免把别人抢走的算成自己命中。
      - 连接在预热窗口已建好（warm），到点零握手直接发。
      - staged（预装）：弹药/分块/线程已提前就绪，T-0 只做 event.set()。
    """
    ids = uniq(ids)
    log(f"===== 开始抢单（{source} / 页面直连）目标 {len(ids)} 个 =====")
    if not ids:
        log("弹药为空：请先 --pool 捕获公海池，或用 --ids 指定", "ERROR")
        return None

    if dry_run:
        confirmed = min(2, len(ids))
        log(f"[页面直连-dry] 模拟直发 {len(ids)} 个目标，确认拿下 {confirmed}")
        notify_hit(cfg, confirmed, "页面直连(dry)")
        summary = {"time": now_str(), "window": window_key, "target": len(ids),
                   "page_success": confirmed, "confirmed": confirmed, "dry_run": True}
        try:
            with open(SESSION_DIR / "last_result.json", "w", encoding="utf-8") as f:
                json.dump(summary, f, ensure_ascii=False, indent=2)
        except Exception:
            pass
        return summary

    if staged is not None:
        # 预装发射：弹药与线程已就绪，唤醒即发
        page_result = staged.fire()
        page = staged.page
        log(f"[页面直连·预装] 提交 {page_result['submitted']}，成功 {page_result['success']}，"
            f"失败块 {page_result['errors']}，处理中 {len(page_result['processing'])} 块"
            f"（线程唤醒 {page_result.get('release_ms', 0)}ms，首发响应 {page_result.get('first_ms', 0)}ms，"
            f"全部完成 {page_result.get('total_ms', 0)}ms）")
    else:
        page = warm or prepare_page_channel(cfg)
        if not page:
            return None
        page_result = fire_page_channel(page["shards"], cfg, page["xsrf"], ids, cfg["crm_base"] + "/")
        log(f"[页面直连] 提交 {page_result['submitted']}，成功 {page_result['success']}，"
            f"失败块 {page_result['errors']}，处理中 {len(page_result['processing'])} 块"
            f"（首发响应 {page_result.get('first_ms', 0)}ms，全部完成 {page_result.get('total_ms', 0)}ms）")

    confirmed = page_result["success"]
    if page_result["processing"]:
        time.sleep(cfg["verify_wait_seconds"])
        # 复核用 0 号分片的连接（发射已完成，该连接空闲）
        extra = verify_page_channel(page["shards"][0]["client"], cfg, page["xsrf"], page_result["processing"])
        if extra:
            confirmed += extra
            log(f"🎯 命中复核：处理中块二次确认 +{extra}，累计确认 {confirmed}", "HIT")
    if confirmed > 0:
        notify_hit(cfg, confirmed, "页面直连")
    elif page_result["submitted"]:
        log("未命中：目标均已有归属或服务端仍在处理", "WARN")

    summary = {
        "time": now_str(), "window": window_key, "target": len(ids),
        "page_success": page_result["success"], "page_submitted": page_result["submitted"],
        "errors": page_result["errors"], "confirmed": confirmed, "dry_run": False,
    }
    try:
        with open(SESSION_DIR / "last_result.json", "w", encoding="utf-8") as f:
            json.dump(summary, f, ensure_ascii=False, indent=2)
    except Exception:
        pass
    log(f"===== 本轮结束：页面直连提交 {page_result['submitted']}，确认拿下 {confirmed} =====")
    return summary

def run_once_legacy(cfg, ids, dry_run=False, window_key="manual", source="手动"):
    """旧版双通道流程（fire_channel=token/both 时用）：预筛 → Token齐射 → 页面齐射 → 复核"""
    log(f"===== 开始抢单（{source}）目标 {len(ids)} 个 =====")
    ids = uniq(ids)
    if not ids:
        log("弹药为空：请先 --pool 捕获公海池，或用 --ids 指定", "ERROR")
        return None

    # 1) Token 通道准备（dry-run 强制模拟，演练完整链路）
    token_client = None
    token_ready = bool(cfg["token"]) or dry_run
    if token_ready and not dry_run:
        token_client = make_client(cfg)
        try:
            skill_id = ensure_skill(token_client, cfg)
            log(f"[Token通道] Skill 就绪 id={skill_id}")
        except RuntimeError as e:
            if str(e) == "TOKEN_INVALID":
                log("[Token通道] Token 失效，请重新申请或更新 config", "ERROR")
                token_ready = False
            else:
                log(f"[Token通道] Skill 准备失败: {e}", "ERROR")
                token_ready = False

    # 2) 智能预筛
    before_ownerless = ids
    if token_ready:
        if dry_run:
            before_ownerless = [x for x in ids if not x.endswith("0")]
            log(f"[智能预筛-dry] 过滤后 {len(before_ownerless)} 个无归属")
        else:
            before_ownerless = query_without_owner(token_client, cfg, ids)
            log(f"[智能预筛] {len(ids)} → {len(before_ownerless)} 个无归属")
    else:
        log("[智能预筛] Token 未配置，跳过（全量走页面通道）", "WARN")

    # 3) Token 通道发射
    token_grabbed = 0
    if token_ready and before_ownerless:
        if dry_run:
            token_grabbed = min(2, len(before_ownerless))
            log(f"[Token通道-dry] 模拟锁定 {token_grabbed} 个")
        else:
            res = batch_import_ids(token_client, cfg, before_ownerless, skill_id)
            token_grabbed = len(res["grabbed"])
            log(f"[Token通道] 导入 {res['total']}，锁定 {token_grabbed}，已有归属 {len(res['hasOwner'])}，跳过 {res['skipped']}")
        notify_hit(cfg, token_grabbed, "Token通道")
    elif not token_ready:
        log("[Token通道] 跳过（未配置）", "WARN")

    # 4) 页面通道发射
    page_result = {"success": 0, "submitted": 0, "errors": 0}
    if not dry_run:
        sp = storage_path()
        if Path(sp).exists():
            with open(sp, encoding="utf-8") as f:
                state = json.load(f)
            cookies = state.get("cookies", [])
            cookie_str = build_cookie_str(cookies)
            xsrf = extract_xsrf(cookies)
            if xsrf:
                page_client = make_client(cfg, cookies=cookie_str)
                page_result = fire_page_channel(page_client, cfg, xsrf, ids, cfg["crm_base"] + "/")
                log(f"[页面通道] 提交 {page_result['submitted']}，成功 {page_result['success']}，失败块 {page_result['errors']}")
            else:
                log("[页面通道] 未找到 XSRF cookie，跳过（请重新 --login）", "WARN")
        else:
            log("[页面通道] 无登录态，跳过（请先 --login）", "WARN")
    else:
        page_result = {"success": 1, "submitted": 2, "errors": 0}
        log("[页面通道-dry] 模拟提交 2 块、成功 1")

    # 5) 命中复核（Token 通道预筛口径）
    confirmed = 0
    if token_ready and before_ownerless:
        time.sleep(cfg["verify_wait_seconds"])
        if dry_run:
            after = [x for x in before_ownerless if x.endswith("0")]
            confirmed = len(before_ownerless) - len(after)
            log(f"[命中复核-dry] {len(before_ownerless)} → {len(after)}，确认拿下 {confirmed}")
        else:
            after = query_without_owner(token_client, cfg, before_ownerless)
            confirmed = len(before_ownerless) - len(after)
            if confirmed > 0:
                log(f"🎯 命中复核：{len(before_ownerless)} → {len(after)}，确认拿下 {confirmed} 个！", "HIT")
            else:
                log(f"命中复核：{len(before_ownerless)} → {len(after)}，无归属变化（处理中或已被抢）", "WARN")

    summary = {
        "time": now_str(), "window": window_key, "target": len(ids),
        "ownerless": len(before_ownerless),
        "token_grabbed": token_grabbed, "page_success": page_result["success"],
        "confirmed": confirmed, "dry_run": dry_run,
    }
    try:
        with open(SESSION_DIR / "last_result.json", "w", encoding="utf-8") as f:
            json.dump(summary, f, ensure_ascii=False, indent=2)
    except Exception:
        pass
    log(f"===== 本轮结束：Token锁定 {token_grabbed} + 页面成功 {page_result['success']} + 复核确认 {confirmed} =====")
    return summary

# ---------------- 常驻调度 ----------------
def daemon_loop(cfg, dry_run=False):
    if not cfg["target_times"]:
        log("config 未配置 target_times，无法调度（可改用 --once 或 --ids）", "ERROR")
        sys.exit(1)
    if dry_run:
        log("dry-run 模式：模拟到点发射（不会发真实请求）")
    log(f"守护启动，目标时间: {cfg['target_times']}，预热提前 {cfg['pre_warm_seconds']}s")
    # 启动时校验登录态与 Token
    if not dry_run:
        ok, why = check_login_valid(cfg)
        log(f"登录态检查: {why}")
        if not ok:
            log("登录态可能失效，建议重新运行 --login", "WARN")
        if cfg["token"]:
            try:
                tclient = make_client(cfg)
                ensure_skill(tclient, cfg)
                log("[Token通道] Token 校验通过")
            except RuntimeError as e:
                log(f"[Token通道] {e}", "ERROR")
    fired = {}
    warm_state = {}    # 窗口 -> 预热好的页面通道 {"shards","xsrf",...}
    staged_state = {}  # 窗口 -> 预装好的发射（弹药+分块+驻留线程）
    stages_done = {}   # 窗口 -> 已完成的预热档位
    while True:
        try:
            nt = next_target(cfg, grace_ms=10000)
            remain = nt - server_now_ms()
            key = str(nt)
            if remain <= 0:
                # 到点发射（窗口去重：同一时间戳只发射一次）
                if key not in fired:
                    fired[key] = True
                    log(f"⏰ 到点发射（偏差 {-remain}ms）")
                    staged = staged_state.pop(key, None)
                    ids = staged.ids if staged else load_pool_ids()
                    run_once(cfg, ids, dry_run=dry_run, window_key=key, source="后台值守",
                             warm=warm_state.pop(key, None), staged=staged)
                    # 清理过期窗口状态，避免长期挂机内存增长
                    cutoff = nt - 24 * 3600 * 1000
                    for k in list(warm_state):
                        if k.isdigit() and int(k) < cutoff:
                            warm_state.pop(k, None)
                    for k in list(staged_state):
                        if k.isdigit() and int(k) < cutoff:
                            staged_state.pop(k, None)
                continue
            if remain <= 120:
                continue  # 最后 120ms 忙等，消除睡眠粒度误差
            # 多档预热：T-60 建连接，之后每档自检+补连接+重校时
            stages = sorted((cfg.get("warm_stages") or [cfg["pre_warm_seconds"]]), reverse=True)
            done_stages = stages_done.setdefault(key, set())
            for st in stages:
                if st in done_stages or remain > st * 1000:
                    continue
                done_stages.add(st)
                if dry_run:
                    continue
                try:
                    page = warm_state.get(key)
                    if page is None:
                        page = prepare_page_channel(cfg)
                        if page:
                            warm_state[key] = page
                            calibrate_server_time(page["shards"][0]["client"], quick=True)
                            log(f"[预热 T-{st}s] 已建立 {len(page['shards'])} 条长连接，协议 "
                                f"{next((s.get('http_version') for s in page['shards'] if s.get('http_version')), '未知')}")
                    else:
                        page = refresh_shards(page, cfg)
                        calibrate_server_time(page["shards"][0]["client"], quick=True)
                        log(f"[预热 T-{st}s] 连接自检完成，可用 {page.get('alive_count')} 条，"
                            f"时钟偏差 {_server_offset_ms}ms")
                    # 最后一档预热时预装发射：读弹药→优先级前置→分块→线程驻留
                    if cfg.get("staged_fire", True) and page and st == stages[-1]:
                        ids = load_pool_ids()
                        if ids:
                            staged_state[key] = StagedFire(cfg, page, ids)
                        else:
                            log("[预装] 弹药为空，到点走常规路径", "WARN")
                except Exception as e:
                    log(f"预热异常: {e}", "WARN")
            # 预热档工作可能耗时（校准 1.2s 等），结束后必须用新时刻重算，
            # 否则按旧的 remain 睡眠会直接睡过 T-0
            remain = nt - server_now_ms()
            if remain <= 0:
                continue  # 已到点/过点，回到循环顶进入发射分支（宽限期内）
            time.sleep(min(0.5, max(0.005, (remain - 100) / 1000)))
        except KeyboardInterrupt:
            log("守护停止")
            break
        except Exception as e:
            log(f"调度异常: {e}", "ERROR")
            time.sleep(2)

# ---------------- CLI ----------------
def main():
    ap = argparse.ArgumentParser(description="同道抢单·无头浏览器版")
    ap.add_argument("--config", default=str(CONFIG_PATH), help="配置文件路径（默认 ./config.json）")
    ap.add_argument("--login", action="store_true", help="打开浏览器手动登录，保存登录态")
    ap.add_argument("--pool", action="store_true", help="无头打开公海池页面，捕获客户ID存 session/pool.json")
    ap.add_argument("--excel", metavar="FILE", help="读取客户名单 Excel（每行一个公司名），Token 转客户ID存 session/pool.json")
    ap.add_argument("--once", action="store_true", help="立即执行一轮双通道抢单")
    ap.add_argument("--daemon", action="store_true", help="常驻守护，到点自动发射")
    ap.add_argument("--ids", help="直接指定弹药ID（逗号分隔），跳过 --pool")
    ap.add_argument("--dry-run", action="store_true", help="演练模式：mock 响应跑通全流程，不发真实请求")
    ap.add_argument("--check-login", action="store_true", help="仅检查登录态与Token有效性")
    ap.add_argument("--skip-calibrate", action="store_true", help="跳过时间校准")
    args = ap.parse_args()

    cfg = load_config(args.config)
    log(f"配置加载: {args.config}")
    if cfg.get("token"):
        log(f"Token 已配置（{cfg['token'][:6]}...{cfg['token'][-4:]}）")
    else:
        log("Token 未配置（通道B不可用）；可填 config.json 的 token 或设环境变量 TD_TOKEN", "WARN")

    if args.login:
        run_login(cfg, headless=False)
        return

    if args.pool:
        capture_pool(cfg)
        return

    if args.excel:
        excel_names_to_pool(args.excel, cfg)
        return

    if args.check_login:
        ok, why = check_login_valid(cfg)
        log(f"登录态: {'有效' if ok else '无效'}（{why}）")
        if cfg["token"]:
            try:
                tclient = make_client(cfg)
                ensure_skill(tclient, cfg)
                log("Token: 有效", "SUCCESS")
            except RuntimeError as e:
                log(f"Token: {str(e)}", "ERROR")
        return

    if not args.skip_calibrate and not args.dry_run:
        c = make_client(cfg, cookies=build_cookie_str(
            json.load(open(storage_path(), encoding="utf-8")).get("cookies", []))
        ) if Path(storage_path()).exists() else make_client(cfg)
        calibrate_server_time(c)

    if args.daemon:
        daemon_loop(cfg, dry_run=args.dry_run)
        return

    if args.once or args.dry_run:
        ids = []
        if args.ids:
            ids = uniq(args.ids.split(","))
            save_pool_ids(ids, priority=ids)  # 手动指定的目标标记为优先（发射时前置）
        else:
            ids = load_pool_ids()
            if not ids and not args.dry_run:
                log("session/pool.json 为空，建议先运行 --pool 或 --ids 指定弹药", "WARN")
        if args.dry_run and not ids:
            ids = ["9999999901", "9999999902", "9999999903", "9999999910"]
        run_once(cfg, ids, dry_run=args.dry_run, source="--once")
        return

    ap.print_help()

if __name__ == "__main__":
    main()
