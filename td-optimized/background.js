/* ============================================================
 * 同道抢单控制台·公海直连版 v2.1 — background service worker
 *
 * 通道A（页面通道）：cookie+XSRF 直连 crm4api（lock-with-control）
 * 通道B（Token通道）：open-agent Bearer Token（batch-import-ai-find-customer）
 *   - 无CORS、不依赖页面，任意标签页/后台值守均可发射
 *   - 智能预筛：list-without-owner-customer-ids 只打无归属客户
 *   - 公海池直连 v2.1：全搜索器并发合并 + 双端点拉取
 *     · 端点1 list-waitlockCus-bySearchTag（非分页，{customerId,customerName}对象数组，单次上限100，口径宽）
 *     · 端点2 list-waitlockCus-bySearchTag-extend（分页，须传employeeId，纯ID数组，500/页可翻）
 *   - chrome.alarms 后台值守：目标时刻即使CRM页被隐藏也能自动发射
 * ============================================================ */

/* ---------- 通道A：原有请求池 / 预热 / 中止 ---------- */
const pendingControllers = new Map();
const MAX_CONTROLLERS = 2000;

setInterval(() => {
  if (pendingControllers.size > MAX_CONTROLLERS) {
    const excess = Array.from(pendingControllers.keys()).slice(0, pendingControllers.size - MAX_CONTROLLERS);
    excess.forEach(id => {
      pendingControllers.get(id)?.abort();
      pendingControllers.delete(id);
    });
  }
}, 3 * 60 * 1000);

class RequestPool {
  constructor(max) {
    this.max = max;
    this.running = 0;
    this.queue = [];
    this.burstMode = false;
  }
  enableBurst() { this.burstMode = true; }
  disableBurst() { this.burstMode = false; }

  async run(fn, reqId, burst = false) {
    if (burst || this.burstMode) {
      return fn();
    }
    return new Promise(resolve => {
      this.queue.push({ fn, resolve, reqId });
      this.process();
    });
  }
  process() {
    while (this.running < this.max && this.queue.length) {
      this.running++;
      const task = this.queue.shift();
      task.fn().then(res => {
        task.resolve(res);
        this.running--;
        this.process();
      });
    }
  }
}
const reqPool = new RequestPool(6);

/* ---------- 通道B：Token 配置与存储 ---------- */
const TOKEN_BASE = "https://open-agent.tongdao.cn";
const STORE_TOKEN = "td2_token";
const STORE_SKILL = "td2_skill_id";
const STORE_EMPID = "td2_empid";            // 工号（extend分页端点必填）
const STORE_ARMED = "td2_armed";          // { targets:[{timeStr,ts}], pool:[ids], tagName }
const STORE_BURST_DONE = "td2_burst_done"; // 最近已发射的窗口key
const STORE_BURST_RESULT = "td2_burst_result"; // 后台值守发射结果
const DEFAULT_SKILL_NAME = "抢单自动锁客";

function getStore(key) {
  return chrome.storage.local.get(key).then(d => d[key]);
}
function setStore(key, val) {
  return chrome.storage.local.set({ [key]: val });
}
function getToken() {
  return getStore(STORE_TOKEN).then(t => t || "");
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

/* ---------- 命中提醒（桌面通知 + 扩展徽标） ---------- */
const HIT_NOTIFY_ID = "td2-hit";
function notifyHit(count, source = "") {
  if (!count) return;
  const when = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  const title = `🎯 同道抢单命中 ${count} 单！`;
  const msg = `${source ? source + "：" : ""}${when} 锁定 ${count} 个客户，速去 CRM 确认归属。`;
  try {
    chrome.notifications.create(HIT_NOTIFY_ID, {
      type: "basic",
      iconUrl: "icon128.png",
      title,
      message: msg,
      priority: 2,
      requireInteraction: true
    });
  } catch { /* 无图标文件时忽略 */ }
  try {
    chrome.action.setBadgeText({ text: String(count) });
    chrome.action.setBadgeBackgroundColor({ color: "#ff4d4f" });
    setTimeout(() => chrome.action.setBadgeText({ text: "" }), 3 * 60 * 1000);
  } catch { /* 徽标不可用时忽略 */ }
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function uniq(arr) {
  return Array.from(new Set((arr || []).map(String).filter(Boolean)));
}

/* ---------- 通道B：Token API 请求 ---------- */
async function tokenRequest(path, params = {}, method = "GET") {
  const token = await getToken();
  if (!token) throw new Error("NO_TOKEN");

  let url = TOKEN_BASE + path;
  const opts = {
    method,
    headers: {
      "Authorization": "Bearer " + token,
      "Accept": "application/json, text/plain, */*",
      "content-type": "application/x-www-form-urlencoded;charset=UTF-8"
    },
    cache: "no-store"
  };

  if (method === "GET") {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
      if (v !== undefined && v !== null && v !== "") qs.append(k, v);
    }
    const s = qs.toString();
    if (s) url += "?" + s;
  } else {
    opts.body = new URLSearchParams(params || {}).toString();
  }

  const res = await fetch(url, opts);
  if (res.status === 401 || res.status === 403) throw new Error("TOKEN_INVALID");
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { _raw: text, flag: 1 }; }
}

async function withRetry(fn, tries = 3, baseDelay = 300) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); }
    catch (e) {
      lastErr = e;
      if (e && e.message === "TOKEN_INVALID") throw e; // 失效不重试
      await sleep(baseDelay * (i + 1));
    }
  }
  throw lastErr;
}

/* ---------- 锁客 Skill 管理（自动获取/创建，缓存ID） ---------- */
async function ensureSkill(force = false) {
  let skillId = force ? "" : await getStore(STORE_SKILL);
  if (skillId) return skillId;

  // 只复用同名锁客 Skill，避免误用其它 Skill
  const list = await tokenRequest("/open/claw/skill/list", {});
  if (list && list.flag === 1 && Array.isArray(list.data)) {
    const hit = list.data.find(s => s.ruleName === DEFAULT_SKILL_NAME);
    if (hit && hit.id) { await setStore(STORE_SKILL, hit.id); return hit.id; }
  }

  // 未找到则创建
  const token = await getToken();
  const fd = new FormData();
  fd.append("ruleName", DEFAULT_SKILL_NAME);
  fd.append("ruleText", "抢单控制台自动创建的锁客规则，用于批量导入锁定客户");
  await fetch(TOKEN_BASE + "/open/claw/skill/upload", {
    method: "POST",
    headers: { "Authorization": "Bearer " + token },
    body: fd
  });

  const list2 = await tokenRequest("/open/claw/skill/list", {});
  const hit2 = (list2 && Array.isArray(list2.data) ? list2.data : []).find(s => s.ruleName === DEFAULT_SKILL_NAME);
  if (hit2 && hit2.id) { await setStore(STORE_SKILL, hit2.id); return hit2.id; }
  throw new Error("SKILL_CREATE_FAIL");
}

/* ---------- 批量导入锁定（串行分块，单次≤400，防并发导入报错） ---------- */
async function batchImportIds(ids, skillId) {
  const list = uniq(ids);
  if (!list.length) return { total: 0, hasOwner: [], grabbed: [], skipped: 0 };
  const chunks = chunk(list, 400);
  const result = { total: 0, hasOwner: [], grabbed: [], skipped: 0 };

  for (const c of chunks) {
    let resp = null;
    try {
      resp = await withRetry(() => tokenRequest(
        "/open/hpo/claw/customer/batch-import-ai-find-customer",
        { botSkillId: skillId, customerIds: c.join(",") },
        "POST"
      ), 3, 400);
    } catch (e) {
      result.skipped += c.length;
      continue;
    }
    const data = (resp && resp.data) || {};
    if (resp && resp.flag === 1) {
      result.total += Number(data.totalCount || c.length);
      const owned = Array.isArray(data.hasOwnerCustomerIds) ? data.hasOwnerCustomerIds.map(String) : [];
      result.hasOwner.push(...owned);
      const ownedSet = new Set(owned);
      result.grabbed.push(...c.filter(id => !ownedSet.has(String(id))));
    } else {
      result.skipped += c.length;
    }
    await sleep(150); // 服务端"导入处理中"并发保护，串行留间隔
  }
  return result;
}

/* ---------- 无归属预筛（分块，单次≤400） ---------- */
async function queryWithoutOwner(ids) {
  const list = uniq(ids);
  if (!list.length) return [];
  const out = [];
  for (const c of chunk(list, 400)) {
    let resp = null;
    try {
      resp = await withRetry(() => tokenRequest(
        "/open/hpo/claw/customer/list-without-owner-customer-ids",
        { customerIds: c.join(",") },
        "POST"
      ), 2, 250);
    } catch {
      continue; // 网络异常则跳过该块
    }
    if (resp && resp.flag === 1 && Array.isArray(resp.data)) {
      out.push(...resp.data.map(String));
    }
  }
  return uniq(out);
}

/* ---------- 公海池直连 v2.1（全搜索器合并 + 双端点拉取） ---------- */
const POOL_CONCURRENCY = 6;       // 搜索器并发数
const POOL_EXTEND_PAGES = 3;      // extend 端点最多翻页数
const POOL_EXTEND_PAGESIZE = 500; // extend 每页条数

// 兼容两种返回形态：[{customerId,customerName}] 对象数组 / [123,456] 纯ID数组
function extractPoolIds(data) {
  const out = [];
  if (!Array.isArray(data)) return out;
  for (const it of data) {
    if (it && typeof it === "object") {
      const id = it.customerId != null ? it.customerId : (it.id != null ? it.id : null);
      if (id != null && String(id) !== "undefined") out.push(String(id));
    } else if (it != null && String(it) !== "[object Object]") {
      out.push(String(it));
    }
  }
  return out;
}

// 单个搜索器：双端点合并拉取
async function pullSearcher(tagName, employeeId) {
  const ids = new Set();

  // 端点1：非分页（口径宽，单次上限100）
  try {
    const r1 = await withRetry(() => tokenRequest(
      "/open/hpo/claw/customer/list-waitlockCus-bySearchTag",
      { searchTagName: tagName }
    ), 2, 200);
    if (r1 && r1.flag === 1) extractPoolIds(r1.data).forEach(i => ids.add(i));
  } catch { /* 端点1失败不影响端点2 */ }

  // 端点2：extend 分页（须传 employeeId，否则报"用户ID不能为空"）
  if (employeeId) {
    for (let p = 1; p <= POOL_EXTEND_PAGES; p++) {
      try {
        const r2 = await tokenRequest(
          "/open/hpo/claw/customer/list-waitlockCus-bySearchTag-extend",
          { searchTagName: tagName, pageSize: POOL_EXTEND_PAGESIZE, curPage: p, employeeId }
        );
        if (!r2 || r2.flag !== 1) break;
        const page = extractPoolIds(r2.data);
        page.forEach(i => ids.add(i));
        if (page.length < POOL_EXTEND_PAGESIZE) break;
      } catch { break; }
      await sleep(50);
    }
  }
  return Array.from(ids);
}

async function fetchPool(tagName, employeeId = "") {
  // 1. 搜索器列表
  let tags = [];
  try {
    const tl = await withRetry(() => tokenRequest("/open/hpo/claw/customersearch/list-search-tag", { pageCode: 1 }), 2, 250);
    tags = (tl && tl.flag === 1 && Array.isArray(tl.data)) ? tl.data : [];
  } catch { return { tagName: "", ids: [], details: [], tags }; }

  // 2. 目标搜索器：tagName 逗号分隔可多选；空 = 全部合并
  let targets;
  if (tagName) {
    const wanted = String(tagName).split(",").map(s => s.trim()).filter(Boolean);
    targets = tags.filter(t => wanted.includes(t.tagName));
    wanted.forEach(w => {
      if (!targets.some(t => t.tagName === w)) targets.push({ tagName: w });
    });
    if (!targets.length) return { tagName: "", ids: [], details: [], tags };
  } else {
    targets = tags;
  }

  // 3. 并发拉取全部搜索器
  const details = [];
  const allIds = new Set();
  const queue = targets.slice();
  async function worker() {
    while (queue.length) {
      const t = queue.shift();
      const ids = await pullSearcher(t.tagName, employeeId);
      if (ids.length) {
        ids.forEach(i => allIds.add(i));
        details.push({ name: t.tagName, count: ids.length });
      }
    }
  }
  const workers = Array.from({ length: Math.min(POOL_CONCURRENCY, Math.max(queue.length, 1)) }, worker);
  await Promise.all(workers);

  details.sort((a, b) => b.count - a.count);
  return { tagName: tagName || "__ALL__", ids: Array.from(allIds), details, tags };
}

/* ---------- 后台值守（chrome.alarms） ---------- */
const WATCHDOG = "td-watchdog";

chrome.alarms.onAlarm.addListener(async (alarm) => {
  try {
    if (alarm.name === WATCHDOG) {
      rearmUpcoming();
      return;
    }
    if (alarm.name.startsWith("td-fire:")) {
      const ts = alarm.name.split(":")[1];
      const armed = await getStore(STORE_ARMED);
      if (!armed || !armed.pool || !armed.pool.length) return;
      const token = await getToken();
      if (!token) return;

      // 内容脚本若已在页面齐射，则跳过（先到先得）
      const done = await getStore(STORE_BURST_DONE);
      if (done === ts) return;
      await setStore(STORE_BURST_DONE, ts);

      const skillId = await ensureSkill().catch(() => "");
      if (!skillId) return;
      const res = await batchImportIds(armed.pool, skillId);
      await setStore(STORE_BURST_RESULT, { key: ts, time: Date.now(), res });
      notifyHit(res.grabbed.length, "后台值守");
    }
  } catch (e) { /* 后台值守失败静默，前台仍有通道 */ }
});

async function rearmUpcoming() {
  const armed = await getStore(STORE_ARMED);
  if (!armed || !Array.isArray(armed.targets) || !armed.targets.length) return;
  const now = Date.now();
  for (const t of armed.targets) {
    const ts = Number(t.ts);
    if (ts > now - 2000 && ts < now + 24 * 3600 * 1000) {
      const name = "td-fire:" + ts;
      const existing = await chrome.alarms.get(name);
      if (!existing) await chrome.alarms.create(name, { when: ts });
    }
  }
}

/* ---------- 消息路由 ---------- */
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message) return false;

  /* ===== 通道A：原有功能 ===== */
  if (message.type === "abortRequests") {
    const ids = Array.isArray(message.requestIds) ? message.requestIds : [];
    ids.forEach(id => {
      pendingControllers.get(id)?.abort();
      pendingControllers.delete(id);
    });
    sendResponse({ ok: true, aborted: ids.length });
    return false;
  }

  if (message.type === "setBurstMode") {
    reqPool.enableBurst();
    sendResponse({ ok: true });
    setTimeout(() => reqPool.disableBurst(), 5000);
    return false;
  }

  if (message.type === "warmupConn") {
    const { url, headers } = message;
    (async () => {
      try {
        const res = await fetch(url, {
          method: "HEAD",
          headers,
          credentials: "include",
          signal: AbortSignal.timeout(1500)
        });
        sendResponse({ ok: res.ok });
      } catch (e) {
        sendResponse({ ok: false, err: e.message });
      }
    })();
    return true;
  }

  if (message.type === "httpRequest") {
    const { url, options = {}, requestId, timeout = 5000, burst = false } = message;
    const task = async () => {
      const controller = new AbortController();
      const fetchOptions = { ...options, signal: controller.signal };
      const timeoutId = setTimeout(() => {
        controller.abort();
        pendingControllers.delete(requestId);
      }, timeout);
      if (requestId) pendingControllers.set(requestId, controller);
      try {
        const res = await fetch(url, fetchOptions);
        clearTimeout(timeoutId);
        const text = await res.text();
        let json = null;
        if (text.trim().startsWith('{') || text.trim().startsWith('[')) {
          try { json = JSON.parse(text); } catch {}
        }
        return {
          ok: res.ok,
          status: res.status,
          headers: Object.fromEntries(res.headers.entries()),
          text,
          json
        };
      } catch (err) {
        clearTimeout(timeoutId);
        return { ok: false, error: err.message };
      } finally {
        if (requestId) pendingControllers.delete(requestId);
      }
    };
    reqPool.run(task, requestId, burst).then(ret => sendResponse(ret));
    return true;
  }

  /* ===== 通道B：Token 通道 ===== */
  if (message.type === "tokenConfig") {
    const action = message.action;
    (async () => {
      try {
        if (action === "load") {
          const [token, skillId, empId] = await Promise.all([getToken(), getStore(STORE_SKILL), getStore(STORE_EMPID)]);
          sendResponse({ ok: true, token: token || "", skillId: skillId || "", employeeId: empId || "" });
        } else if (action === "save") {
          await setStore(STORE_TOKEN, (message.token || "").trim());
          if (message.employeeId !== undefined) {
            await setStore(STORE_EMPID, String(message.employeeId || "").trim());
          }
          await setStore(STORE_SKILL, "");
          let skillId = "";
          try { skillId = await ensureSkill(true); } catch {}
          sendResponse({ ok: true, skillId });
        } else if (action === "validate") {
          const list = await tokenRequest("/open/claw/skill/list", {});
          sendResponse({ ok: true, valid: list && list.flag === 1, count: (list && list.data) ? list.data.length : 0 });
        }
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }

  if (message.type === "tokenApi") {
    const { path, params, method } = message;
    tokenRequest(path, params || {}, method || "GET")
      .then(res => sendResponse({ ok: true, res }))
      .catch(e => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (message.type === "ensureSkill") {
    ensureSkill(!!message.force)
      .then(id => sendResponse({ ok: true, skillId: id }))
      .catch(e => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (message.type === "batchImport") {
    (async () => {
      try {
        const skillId = await ensureSkill();
        const res = await batchImportIds(message.ids, skillId);
        sendResponse({ ok: true, res });
        notifyHit(res.grabbed.length, "前台齐射");
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }

  if (message.type === "withoutOwner") {
    queryWithoutOwner(message.ids)
      .then(ids => sendResponse({ ok: true, ids }))
      .catch(e => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (message.type === "fetchPool") {
    (async () => {
      try {
        const empId = String(message.employeeId || await getStore(STORE_EMPID) || "").trim();
        const r = await fetchPool(message.tagName || "", empId);
        sendResponse({ ok: true, tagName: r.tagName, ids: r.ids, details: r.details, tags: r.tags });
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }

  if (message.type === "armSchedule") {
    (async () => {
      try {
        const armed = {
          targets: message.targets || [],
          pool: message.pool || [],
          tagName: message.tagName || ""
        };
        await setStore(STORE_ARMED, armed);
        await rearmUpcoming();
        const w = await chrome.alarms.get(WATCHDOG);
        if (!w) await chrome.alarms.create(WATCHDOG, { periodInMinutes: 0.5 });
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }

  if (message.type === "disarmSchedule") {
    (async () => {
      try {
        const armed = await getStore(STORE_ARMED);
        const alarms = await chrome.alarms.getAll();
        await Promise.all(alarms.map(a => chrome.alarms.clear(a.name)));
        await setStore(STORE_ARMED, null);
        sendResponse({ ok: true, hadPool: !!(armed && armed.pool && armed.pool.length) });
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }

  if (message.type === "markBurstDone") {
    setStore(STORE_BURST_DONE, String(message.key || ""))
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === "getBurstResult") {
    getStore(STORE_BURST_RESULT)
      .then(r => sendResponse({ ok: true, result: r || null }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  return false;
});
