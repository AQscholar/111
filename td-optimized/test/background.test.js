/* ============================================================
 * background.js 模拟测试台（Node + chrome mock）
 *
 * 覆盖：
 *  1. tokenConfig save/validate/load
 *  2. ensureSkill 复用同名 Skill / 自动创建
 *  3. batchImportIds 分块(≤400)、hasOwner 拆分
 *  4. queryWithoutOwner 分块预筛
 *  5. fetchPool 搜索器列表 + 分页拉取
 *  6. armSchedule / rearmUpcoming / watchdog 创建
 *  7. td-fire 闹钟触发批量发射
 *  8. markBurstDone 防重复发射
 *  9. disarmSchedule 撤防
 * 10. Token 失效(401) 报错路径
 *
 * 运行：node test/background.test.js
 * ============================================================ */
const fs = require("fs");
const path = require("path");

/* ---------- 统计 ---------- */
let pass = 0, fail = 0;
function assert(cond, msg) {
  if (cond) { pass++; console.log("  \u2713 " + msg); }
  else { fail++; console.error("  \u2717 " + msg); }
}

/* ---------- in-memory storage ---------- */
const store = new Map();
const chrome = {
  storage: {
    local: {
      async get(key) {
        return { [key]: store.has(key) ? store.get(key) : undefined };
      },
      async set(obj) {
        for (const [k, v] of Object.entries(obj)) store.set(k, v);
      }
    }
  },
  runtime: {
    onMessage: {
      addListener(fn) { chrome._msgHandler = fn; }
    }
  },
  notifications: {
    create: (...a) => { chrome._notifyCalls.push(a); }
  },
  action: {
    setBadgeText: (...a) => { chrome._badgeCalls.push(a); },
    setBadgeBackgroundColor: () => {}
  },
  alarms: {
    onAlarm: { addListener(fn) { chrome._alarmListener = fn; } },
    async create(name, opts) { alarmMap.set(name, { name, ...opts }); },
    async get(name) { return alarmMap.has(name) ? { name } : null; },
    async getAll() { return [...alarmMap.keys()].map(n => ({ name: n })); },
    async clear(name) { alarmMap.delete(name); return true; }
  }
};
const alarmMap = new Map();
global.chrome = chrome;

/* ---------- fetch mock（可切换模式） ---------- */
let fetchMode = "ok";
const fetchCalls = [];
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  fetchCalls.push({ url: u, method: opts.method || "GET", body: opts.body });
  if (fetchMode === "invalid") return { status: 401, ok: false, text: async () => "unauthorized" };
  if (fetchMode === "networkError") throw new Error("network down");

  let status = 200, body = null;
  const paramsOf = (str) => new URLSearchParams((str || "").split("?")[1] || "");

  if (u.includes("/open/claw/skill/list")) {
    body = { flag: 1, data: [
      { id: "sk_1", ruleName: "\u62a2\u5355\u81ea\u52a8\u9501\u5ba2" },
      { id: "sk_other", ruleName: "\u522b\u7684\u89c4\u5219" }
    ] };
  } else if (u.includes("/open/claw/skill/upload")) {
    body = { flag: 1 };
  } else if (u.includes("/batch-import-ai-find-customer")) {
    const p = new URLSearchParams(String(opts.body || ""));
    const ids = (p.get("customerIds") || "").split(",").filter(Boolean);
    const hasOwner = ids.filter(id => id.endsWith("0"));
    const grabbed = ids.filter(id => !id.endsWith("0"));
    body = { flag: 1, data: { totalCount: grabbed.length, hasOwnerCustomerIds: hasOwner } };
  } else if (u.includes("/list-without-owner-customer-ids")) {
    const p = new URLSearchParams(String(opts.body || ""));
    const ids = (p.get("customerIds") || "").split(",").filter(Boolean);
    body = { flag: 1, data: ids.filter(id => !id.endsWith("0")) };
  } else if (u.includes("/list-search-tag")) {
    body = { flag: 1, data: [{ tagName: "\u516c\u6d77\u6c60A" }, { tagName: "\u516c\u6d77\u6c60B" }] };
  } else if (u.includes("/list-waitlockCus-bySearchTag-extend")) {
    const p = paramsOf(u);
    const cur = Number(p.get("curPage") || 1);
    const size = Number(p.get("pageSize") || 100);
    if (cur === 1) body = { flag: 1, data: Array.from({ length: size }, (_, i) => `p1_${i}`) };
    else body = { flag: 1, data: Array.from({ length: 50 }, (_, i) => `p2_${i}`) };
  } else {
    status = 404;
    body = { flag: 0 };
  }
  return {
    status, ok: status < 400,
    text: async () => JSON.stringify(body),
    headers: new Map()
  };
};

/* ---------- 加载 background.js ---------- */
const bgCode = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
eval(bgCode);

/* ---------- 测试工具 ---------- */
function sendMessage(msg) {
  return new Promise(resolve => {
    let responded = false;
    const sendResponse = (resp) => { responded = true; resolve(resp); };
    const ret = chrome._msgHandler({ ...msg }, {}, sendResponse);
    if (ret === false && !responded) setTimeout(() => resolve(null), 10);
  });
}
function fireAlarm(name) {
  return chrome._alarmListener({ name });
}
const batchCalls = () => fetchCalls.filter(c => c.url.includes("/batch-import-ai-find-customer"));
const reset = () => { store.clear(); fetchCalls.length = 0; fetchMode = "ok"; alarmMap.clear(); chrome._notifyCalls = []; chrome._badgeCalls = []; };

const bigIds = (n) => Array.from({ length: n }, (_, i) => String(i + 1));

/* ============================================================ */
(async () => {
  console.log("\n== 1. tokenConfig save / validate / load ==");
  reset();
  let r = await sendMessage({ type: "tokenConfig", action: "save", token: "Bearer_ABC" });
  assert(r.ok && r.skillId === "sk_1", `save ok, 复用同名 Skill id=${r.skillId}`);
  assert(store.get("td2_token") === "Bearer_ABC", "token 已持久化");
  assert(store.get("td2_skill_id") === "sk_1", "skillId 已缓存");

  r = await sendMessage({ type: "tokenConfig", action: "validate" });
  assert(r.ok && r.valid === true && r.count === 2, `validate ok, valid=${r.valid} count=${r.count}`);

  r = await sendMessage({ type: "tokenConfig", action: "load" });
  assert(r.ok && r.token === "Bearer_ABC" && r.skillId === "sk_1", "load 返回 token+skillId");

  console.log("\n== 2. ensureSkill 同名复用 ==");
  reset();
  store.set("td2_token", "Bearer_ABC");
  r = await sendMessage({ type: "ensureSkill", force: true });
  assert(r.ok && r.skillId === "sk_1", "force 刷新后仍复用同名 Skill（不误用 sk_other）");
  assert(batchCalls().length === 0, "ensureSkill 不触发导入");

  console.log("\n== 3. batchImport 分块 400 与 hasOwner 拆分 ==");
  reset();
  store.set("td2_token", "Bearer_ABC");
  store.set("td2_skill_id", "sk_1");
  const ids1000 = bigIds(1000);
  r = await sendMessage({ type: "batchImport", ids: ids1000 });
  const chunkSizes = batchCalls().map(c => new URLSearchParams(String(c.body)).get("customerIds").split(",").length);
  assert(r.ok && r.res.total === 900, `total=900（100 个尾号0已被占有） 实际=${r.res.total}`);
  assert(r.res.grabbed.length === 900, `grabbed=900 实际=${r.res.grabbed.length}`);
  assert(r.res.hasOwner.length === 100, `hasOwner=100 实际=${r.res.hasOwner.length}`);
  assert(batchCalls().length === 3, `分块数=3 实际=${batchCalls().length}`);
  assert(batchCalls().every(c => c.method === "POST"), "批次导入必须为 POST（防回归）");
  assert(chunkSizes.every(s => s <= 400), `每块≤400 实际=[${chunkSizes}]`);
  assert(new Set(r.res.grabbed).size === 900, "grabbed 无重复");

  console.log("\n== 4. withoutOwner 预筛分块 ==");
  reset();
  store.set("td2_token", "Bearer_ABC");
  r = await sendMessage({ type: "withoutOwner", ids: ids1000 });
  assert(r.ok && r.ids.length === 900, `预筛返回900 实际=${r.ids.length}`);
  assert(r.ids.every(id => !id.endsWith("0")), "预筛结果均为无归属");
  assert(fetchCalls.filter(c => c.url.includes("/list-without-owner-customer-ids")).every(c => c.method === "POST"), "预筛必须为 POST（防回归）");

  console.log("\n== 5. fetchPool 搜索器 + 分页 ==");
  reset();
  store.set("td2_token", "Bearer_ABC");
  r = await sendMessage({ type: "fetchPool", tagName: "" });
  assert(r.ok && r.tagName === "\u516c\u6d77\u6c60A", `自动选首个搜索器 实际=${r.tagName}`);
  assert(r.ids.length === 150, `分页拉取150（100+50） 实际=${r.ids.length}`);
  assert(r.tags.length === 2, `返回搜索器列表 实际=${r.tags.length}`);

  r = await sendMessage({ type: "fetchPool", tagName: "\u516c\u6d77\u6c60B" });
  assert(r.ok && r.tagName === "\u516c\u6d77\u6c60B" && r.ids.length === 150, "指定 tagName 直拉");

  console.log("\n== 6. armSchedule 建立闹钟 ==");
  reset();
  const future = Date.now() + 5000;
  r = await sendMessage({
    type: "armSchedule",
    targets: [{ timeStr: "11:44:57", ts: future }],
    pool: ["1", "2", "3", "40"],
    tagName: "\u516c\u6d77\u6c60A"
  });
  assert(r.ok, "armSchedule ok");
  assert(alarmMap.has("td-fire:" + future), "td-fire 闹钟已创建");
  assert(alarmMap.has("td-watchdog"), "watchdog 闹钟已创建");

  // 重复 arm 同一目标 → 不重复创建
  r = await sendMessage({ type: "armSchedule", targets: [{ timeStr: "11:44:57", ts: future }], pool: ["1"] });
  const fireAlarmCount = [...alarmMap.keys()].filter(k => k.startsWith("td-fire:")).length;
  assert(fireAlarmCount === 1, `重复 arm 不重复建闹钟 实际=${fireAlarmCount}`);

  console.log("\n== 7. td-fire 触发批量发射 ==");
  reset();
  store.set("td2_token", "Bearer_ABC");
  store.set("td2_skill_id", "sk_1");
  store.set("td2_armed", { targets: [{ timeStr: "11:44:57", ts: future }], pool: ["1", "2", "3", "40"], tagName: "A" });
  await fireAlarm("td-fire:" + future);
  assert(batchCalls().length === 1, "闹钟触发 1 次批量导入");
  const res = store.get("td2_burst_result");
  assert(res && res.key === String(future) && res.res.grabbed.length === 3, "发射结果已记录 grabbed=3");
  assert(store.get("td2_burst_done") === String(future), "窗口已标记 done");
  assert(chrome._notifyCalls.length === 1, `命中提醒已发出 实际=${chrome._notifyCalls.length}`);
  assert(chrome._badgeCalls[0] && chrome._badgeCalls[0][0].text === "3", "徽标显示命中数 3");

  console.log("\n== 7b. 未命中不提醒 ==");
  reset();
  store.set("td2_token", "Bearer_ABC");
  store.set("td2_skill_id", "sk_1");
  store.set("td2_armed", { targets: [{ timeStr: "x", ts: future }], pool: ["10", "20"], tagName: "A" }); // 全被占有
  await fireAlarm("td-fire:" + future);
  assert(chrome._notifyCalls.length === 0, "grabbed=0 不弹提醒");

  console.log("\n== 8. markBurstDone 防重复发射 ==");
  const callsBefore = batchCalls().length;
  await fireAlarm("td-fire:" + future); // 第二次触发同一窗口
  assert(batchCalls().length === callsBefore, "同窗口二次触发被跳过（先到先得）");

  // 页面先标记 done → 后台也不发射
  reset();
  store.set("td2_token", "Bearer_ABC");
  store.set("td2_skill_id", "sk_1");
  store.set("td2_armed", { targets: [{ timeStr: "x", ts: future }], pool: ["1", "2"] });
  store.set("td2_burst_done", String(future));
  await fireAlarm("td-fire:" + future);
  assert(batchCalls().length === 0, "页面已发射，后台闹钟跳过");

  console.log("\n== 9. disarmSchedule 撤防 ==");
  reset();
  store.set("td2_token", "Bearer_ABC");
  store.set("td2_armed", { targets: [], pool: ["1"], tagName: "" });
  alarmMap.set("td-fire:1", { name: "td-fire:1" });
  alarmMap.set("td-watchdog", { name: "td-watchdog" });
  r = await sendMessage({ type: "disarmSchedule" });
  assert(r.ok && r.hadPool === true, "撤防返回 hadPool=true");
  assert(alarmMap.size === 0, "所有闹钟已清除");
  assert(store.get("td2_armed") === null, "armed 已清空");

  console.log("\n== 10. Token 失效 / 网络异常 ==");
  reset();
  store.set("td2_token", "Bearer_ABC");
  fetchMode = "invalid";
  r = await sendMessage({ type: "tokenConfig", action: "validate" });
  assert(r.ok === false && r.error === "TOKEN_INVALID", `401 → TOKEN_INVALID 实际=${r.error}`);

  fetchMode = "networkError";
  store.set("td2_skill_id", "");
  r = await sendMessage({ type: "ensureSkill", force: true });
  assert(r.ok === false, "网络异常 ensureSkill 返回失败（重试3次后）");

  console.log("\n== 11. 无 Token 短路 ==");
  reset();
  r = await sendMessage({ type: "batchImport", ids: ["1"] });
  assert(r.ok === false && r.error === "NO_TOKEN", `无 Token → NO_TOKEN 实际=${r.error}`);

  console.log("\n== 12. tokenApi 透传 ==");
  reset();
  store.set("td2_token", "Bearer_ABC");
  r = await sendMessage({ type: "tokenApi", path: "/open/claw/skill/list", params: {} });
  assert(r.ok && r.res.flag === 1, "tokenApi 透传成功");

  /* ---------- 汇总 ---------- */
  console.log(`\n========== 结果：${pass} 通过 / ${fail} 失败 ==========`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("测试崩溃:", e); process.exit(2); });
