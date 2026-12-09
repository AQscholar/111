// 模拟 v2.1 fetchPool 逻辑的冒烟测试（与 background.js 同算法）
const TOKEN = "db7e0B07C0Jzlq2h";
const EMPID = "110003290";
const BASE = "https://open-agent.tongdao.cn";
const POOL_CONCURRENCY = 6;

async function tokenRequest(path, params = {}, method = "GET") {
  let url = BASE + path;
  const opts = {
    method,
    headers: {
      "Authorization": "Bearer " + TOKEN,
      "Accept": "application/json, text/plain, */*",
      "content-type": "application/x-www-form-urlencoded;charset=UTF-8"
    }
  };
  if (method === "GET") {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.append(k, v);
    const s = qs.toString();
    if (s) url += "?" + s;
  } else {
    opts.body = new URLSearchParams(params).toString();
  }
  const res = await fetch(url, opts);
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { _raw: text, flag: 1 }; }
}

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

async function pullSearcher(tagName, employeeId) {
  const ids = new Set();
  let via1 = 0, via2 = 0;
  try {
    const r1 = await tokenRequest("/open/hpo/claw/customer/list-waitlockCus-bySearchTag", { searchTagName: tagName });
    if (r1 && r1.flag === 1) { via1 = extractPoolIds(r1.data).length; extractPoolIds(r1.data).forEach(i => ids.add(i)); }
  } catch {}
  if (employeeId) {
    for (let p = 1; p <= 3; p++) {
      try {
        const r2 = await tokenRequest("/open/hpo/claw/customer/list-waitlockCus-bySearchTag-extend",
          { searchTagName: tagName, pageSize: 500, curPage: p, employeeId });
        if (!r2 || r2.flag !== 1) break;
        const page = extractPoolIds(r2.data);
        via2 += page.length;
        page.forEach(i => ids.add(i));
        if (page.length < 500) break;
      } catch { break; }
    }
  }
  return { ids: Array.from(ids), via1, via2 };
}

(async () => {
  const t0 = Date.now();
  const tl = await tokenRequest("/open/hpo/claw/customersearch/list-search-tag", { pageCode: 1 });
  const tags = (tl && tl.flag === 1 && Array.isArray(tl.data)) ? tl.data : [];
  console.log(`搜索器总数: ${tags.length}`);

  const details = [];
  const allIds = new Set();
  const queue = tags.slice();
  async function worker() {
    while (queue.length) {
      const t = queue.shift();
      const r = await pullSearcher(t.tagName, EMPID);
      if (r.ids.length) {
        r.ids.forEach(i => allIds.add(i));
        details.push({ name: t.tagName, count: r.ids.length, via1: r.via1, via2: r.via2 });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(POOL_CONCURRENCY, queue.length) }, worker));

  details.sort((a, b) => b.count - a.count);
  console.log(`\n拉取耗时: ${Date.now() - t0}ms`);
  console.log(`合并后总弹药: ${allIds.size} 个客户`);
  console.log(`有弹药的搜索器: ${details.length} 个`);
  console.log("\n弹药分布（搜索器 | 总数 | 非分页端点 | extend端点）:");
  details.forEach(d => console.log(`  ${d.name.padEnd(10, '\u3000')} | ${String(d.count).padStart(4)} | ${String(d.via1).padStart(4)} | ${String(d.via2).padStart(4)}`));

  // 抽样验证ID合法性：随机抽3个查无归属状态（只读接口）
  const sample = Array.from(allIds).slice(0, 3);
  if (sample.length) {
    const r = await tokenRequest("/open/hpo/claw/customer/list-without-owner-customer-ids", { customerIds: sample.join(",") }, "POST");
    console.log(`\n抽样预筛（${sample.join(",")}）:`, JSON.stringify(r.data || r));
  }
})().catch(e => { console.error("FAIL:", e.message); process.exit(1); });
