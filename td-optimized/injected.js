(function () {
  if (window.__tongdaoLockPanelInjected) return;
  window.__tongdaoLockPanelInjected = true;
  const POST_SOURCE = "tongdao-lock-panel";
  const LOCK_URL = "https://crm4api.tongdao.cn/customerlock/lock-with-control.json";
  const RESULT_URL = "https://crm4api.tongdao.cn/customerlock/get-lock-result.json";
  const ANALY_URL = "https://crm4api.tongdao.cn/customer/analy-customernames.json";
  // 公海池/待开发列表接口关键字（页面侧自动捕获）
  const POOL_KEYWORDS = [
    "waitlockcust/list",
    "list-waitlockCus",
    "customer-pool/list",
    "list-wait-strong",
    "terdynamic/list",
    "waitlock/list",
    "gonghai/list"
  ];

  let capturedCustomerIds = [];
  let capturedPoolIds = [];
  const customerIdCache = { ids: [], timestamp: 0, expire: 30 * 1000 };
  const postQueue = new Map();
  const POST_THROTTLE = 20;
  let postTimer = null;
  const activeControllers = new Map();
  let globalLockSuccess = false;

  function forceLog(msg, type = "info") {
    window.postMessage({
      source: POST_SOURCE,
      type: "log-msg",
      payload: { msg, type }
    }, "*");
  }

  function post(type, payload) {
    const key = `${type}-${JSON.stringify(payload)}`;
    postQueue.set(key, { type, payload });
    if (!postTimer) {
      postTimer = setTimeout(() => {
        postQueue.forEach(item => {
          window.postMessage({ source: POST_SOURCE, type: item.type, payload: item.payload }, "*");
        });
        postQueue.clear();
        postTimer = null;
      }, POST_THROTTLE);
    }
  }

  function uniqueIds(ids) {
    return Array.from(new Set((Array.isArray(ids) ? ids : []).map(i => String(i).trim()).filter(Boolean)));
  }

  // 从公海池列表行数据中提取客户ID（兼容多种返回结构）
  function extractPoolIds(list) {
    if (!Array.isArray(list)) return [];
    const ids = new Set();
    const pick = item => {
      if (!item) return;
      const id = item.customerId ?? item.customer_id ?? item.id ?? item.custId;
      if (id !== undefined && id !== null && id !== "") ids.add(String(id));
      if (item.customer && item.customer.customerId) ids.add(String(item.customer.customerId));
    };
    list.forEach(pick);
    return Array.from(ids);
  }

  function extractXsrfToken() {
    const names = ["XSRF-TOKEN", "xsrf-token", "_csrf", "csrfToken"];
    const cookies = document.cookie ? document.cookie.split("; ") : [];
    const map = new Map(cookies.map(entry => {
      const eq = entry.indexOf("=");
      const k = eq >= 0 ? entry.slice(0, eq) : entry;
      const v = eq >= 0 ? decodeURIComponent(entry.slice(eq + 1)) : "";
      return [k, v];
    }));
    for (const n of names) if (map.has(n)) return map.get(n);
    return "";
  }

  function extractCustomerIdsFromText(text) {
    if (!text) return [];
    const set = new Set();
    const regs = [
      /customerId["':=\s]+(\d{5,})/g,
      /锁定客户\[(\d{5,})\]/g,
      /customerIds(?:\[\])?["':=\s]+(\d{5,})/g,
      /customer_id["':=\s]+(\d{5,})/g,
      /custId["':=\s]+(\d{5,})/g,
      /"id":\s*"(\d{5,})"/g
    ];
    for (const r of regs) {
      let m;
      while ((m = r.exec(text))) set.add(m[1]);
    }
    return Array.from(set);
  }

  function collectIdsFromReact() {
    const ids = new Set();
    const walk = (node, depth = 0) => {
      if (!node || depth > 15) return;
      const props = node.memoizedProps || node.props || (node._currentElement?.props);
      if (props) {
        if (props.customerId) ids.add(String(props.customerId));
        if (Array.isArray(props.customerIds)) props.customerIds.forEach(id => ids.add(String(id)));
        if (props.data?.customerId) ids.add(String(props.data.customerId));
        if (Array.isArray(props.list)) {
          props.list.forEach(item => item?.customerId && ids.add(String(item.customerId)));
        }
      }
      if (node.child) walk(node.child, depth + 1);
      if (node.sibling) walk(node.sibling, depth + 1);
      if (node.return && depth === 0) walk(node.return, depth + 1);
    };
    document.querySelectorAll("button, div[class*='table'], tr").forEach(el => {
      const keys = Reflect.ownKeys(el);
      const instKey = keys.find(k => k.startsWith("__reactInternalInstance$"));
      if (instKey) walk(el[instKey]);
    });
    return Array.from(ids);
  }

  function updateCapturedIds(ids) {
    const newIds = uniqueIds(ids);
    if (newIds.length > capturedCustomerIds.length) {
      capturedCustomerIds = newIds;
      customerIdCache.ids = newIds;
      customerIdCache.timestamp = Date.now();
      post("page-params", extractParams());
    }
  }

  let observerTimer = null;
  const observer = new MutationObserver(() => {
    if (observerTimer) clearTimeout(observerTimer);
    observerTimer = setTimeout(() => {
      const html = document.documentElement.innerHTML;
      const ids = extractCustomerIdsFromText(html);
      if (ids.length) updateCapturedIds(ids);
    }, 100);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });

  function extractParams() {
    const url = new URL(window.location.href);
    if (Date.now() - customerIdCache.timestamp < customerIdCache.expire && customerIdCache.ids.length) {
      return {
        pageUrl: location.href,
        pageKey: url.searchParams.get("key") || "",
        xsrfToken: extractXsrfToken(),
        customerIds: customerIdCache.ids
      };
    }
    let ids = capturedCustomerIds;
    if (!ids.length) ids = collectIdsFromReact();
    if (!ids.length) ids = extractCustomerIdsFromText(document.documentElement?.innerHTML || "");
    const key = url.searchParams.get("key");
    if (key && !ids.length) {
      fetchAnalyData(key).then(fetched => {
        if (fetched.length) updateCapturedIds(fetched);
      });
    }
    customerIdCache.ids = uniqueIds(ids);
    customerIdCache.timestamp = Date.now();
    return {
      pageUrl: location.href,
      pageKey: key || "",
      xsrfToken: extractXsrfToken(),
      customerIds: customerIdCache.ids
    };
  }

  function fetchWithTimeout(url, options, timeout = 5000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
  }

  async function fetchAnalyData(key) {
    try {
      const res = await fetchWithTimeout(ANALY_URL, {
        method: "POST", credentials: "include",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-xsrf-token": extractXsrfToken(),
          "x-client-type": "web",
          "x-requested-with": "XMLHttpRequest",
          "referer": location.href,
          "accept": "application/json, text/plain, */*"
        },
        body: "key=" + encodeURIComponent(key)
      }, 5000);
      if (!res.ok) return [];
      const json = await res.json();
      if (!json?.data?.forms) return [];
      const ids = [];
      for (const f of json.data.forms) if (f.customerId) ids.push(String(f.customerId));
      return uniqueIds(ids);
    } catch (e) {
      forceLog(`解析接口请求异常: ${e.message}，将使用页面DOM兜底提取ID`, "warn");
      return [];
    }
  }

  function buildResultSummary(list) {
    return list.map(item => `${item.customerName || item.customerId}:${item.lockResult ? "成功" : "失败(" + (item.lockResultMsg || "未知") + ")"}`);
  }

  async function queryLockResult(customerIds, xsrfToken, lockKey, reqTime, reqId) {
    const ids = uniqueIds(customerIds);
    const fd = new URLSearchParams();
    ids.forEach(id => fd.append("customerIds[]", id));
    fd.append("reqTime", reqTime || "");
    fd.append("lockKey", lockKey || "");
    try {
      const res = await fetchWithTimeout(RESULT_URL, {
        method: "POST", credentials: "include",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-xsrf-token": xsrfToken,
          "x-client-type": "web",
          "x-requested-with": "XMLHttpRequest",
          "referer": location.href,
          "accept": "application/json, text/plain, */*"
        },
        body: fd.toString()
      }, 8000);
      const json = await res.json().catch(() => null);
      if (!(res.ok && json?.flag === 1 && json.data)) {
        post("log-msg", { msg: `[#${reqId}] 查询结果失败`, type: "error" });
        return;
      }
      const list = Array.isArray(json.data.resultList) ? json.data.resultList : [];
      if (list.some(i => i.lockResult)) {
        globalLockSuccess = true;
        window.postMessage({ source: POST_SOURCE, type: "lock-success", payload: {} }, "*");
      }
      post("log-msg", {
        msg: `[#${reqId}] 结果：${buildResultSummary(list).join(" | ")}`,
        type: list.some(i => !i.lockResult) ? "warn" : "success"
      });
    } catch (e) {
      post("log-msg", { msg: `[#${reqId}] 查询结果异常: ${e.message}`, type: "error" });
    }
  }

  function captureRequest(url, options, responsePayload) {
    if (![LOCK_URL, RESULT_URL, ANALY_URL].includes(url)) {
      // 公海池列表接口捕获
      if (responsePayload && POOL_KEYWORDS.some(kw => url.includes(kw))) {
        let list = [];
        const d = responsePayload.data;
        if (d) {
          if (Array.isArray(d.list)) list = d.list;
          else if (Array.isArray(d.rows)) list = d.rows;
          else if (Array.isArray(d.records)) list = d.records;
          else if (Array.isArray(d)) list = d;
        } else if (Array.isArray(responsePayload)) {
          list = responsePayload;
        }
        const poolIds = extractPoolIds(list);
        if (poolIds.length) {
          const merged = uniqueIds([...capturedPoolIds, ...poolIds]);
          if (merged.length > capturedPoolIds.length) {
            capturedPoolIds = merged;
            post("pool-ids", { ids: capturedPoolIds, source: url.split("/").pop() });
          }
        }
      }
      return;
    }
    if (url === ANALY_URL && responsePayload?.data?.forms) {
      const ids = [];
      for (const f of responsePayload.data.forms) if (f.customerId) ids.push(String(f.customerId));
      if (ids.length) updateCapturedIds(ids);
    }
    if ([LOCK_URL, RESULT_URL].includes(url) && responsePayload?.data) {
      const list = Array.isArray(responsePayload.data.resultList) ? responsePayload.data.resultList : [];
      if (list.some(i => i.lockResult)) {
        globalLockSuccess = true;
        window.postMessage({ source: POST_SOURCE, type: "lock-success", payload: {} }, "*");
      }
    }
  }

  const originalFetch = window.fetch;
  window.fetch = async function patchedFetch(input, init) {
    const url = typeof input === "string" ? input : input?.url;
    const resp = await originalFetch.apply(this, arguments);
    try {
      const clone = resp.clone();
      clone.json().then(payload => captureRequest(url, init, payload)).catch(() => {});
    } catch {}
    return resp;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function patchedOpen(method, url) {
    this.__tdUrl = url;
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function patchedSend(body) {
    this.addEventListener("load", () => {
      try {
        const json = JSON.parse(this.responseText);
        captureRequest(this.__tdUrl, { body }, json);
      } catch {}
    });
    return origSend.apply(this, arguments);
  };

  function abortAllRequests() {
    activeControllers.forEach(c => c.abort());
    activeControllers.clear();
    globalLockSuccess = false;
    forceLog("已重置所有请求状态与成功标记", "info");
  }

  // 升级版错误判断
  function isRetryableError(text, status, burst = false) {
    if (status >= 500) return true;
    if (text.includes("繁忙") || text.includes("超时") || text.includes("限流")) return true;
    if (burst && status === 429) return "backoff"; // 限流退避
    return false;
  }

  // 升级版：爆发模式0延迟重试
  async function executeLockWithRetry(params, retryLeft) {
    if (globalLockSuccess) return;
    const { customerIds, xsrfToken, reqId, burst = false } = params;
    const controller = new AbortController();
    const timeout = burst ? 4000 : 6000;
    const timeoutId = setTimeout(() => controller.abort(), timeout);
    activeControllers.set(reqId, controller);

    try {
      let ids = uniqueIds(customerIds);
      if (!ids.length) {
        forceLog(`[#${reqId}] 无可用客户ID，请求终止！`, "error");
        return;
      }

      // 参数预序列化，减少运行时耗时
      const fd = new URLSearchParams();
      ids.forEach(id => fd.append("customerIds[]", id));
      const bodyStr = fd.toString();

      const res = await fetch(LOCK_URL, {
        method: "POST", credentials: "include",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-xsrf-token": xsrfToken,
          "x-client-type": "web",
          "x-requested-with": "XMLHttpRequest",
          "referer": location.href,
          "origin": location.origin,
          "accept": "application/json, text/plain, */*",
          "connection": "keep-alive"
        },
        body: bodyStr,
        signal: controller.signal,
        priority: burst ? "high" : "auto",
        cache: "no-store"
      });
      clearTimeout(timeoutId);

      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}

      if (res.ok && json?.flag === 1) {
        const data = json.data || {};
        const list = Array.isArray(data.resultList) ? data.resultList : [];
        const processing = Number(data.bizCode) === 3 && !list.length;

        if (list.length) {
          if (list.some(i => i.lockResult)) {
            globalLockSuccess = true;
            window.postMessage({ source: POST_SOURCE, type: "lock-success", payload: {} }, "*");
          }
          post("log-msg", {
            msg: `[#${reqId}] ${buildResultSummary(list).join(" | ")}`,
            type: list.some(i => !i.lockResult) ? "warn" : "success"
          });
        } else if (processing && data.lockKey && data.reqTime) {
          post("log-msg", { msg: `[#${reqId}] 后台处理中，自动拉取结果`, type: "info" });
          // 爆发模式下高频轮询结果
          queryLockResult(ids, xsrfToken, data.lockKey, data.reqTime, reqId);
          if (burst) {
            setTimeout(() => queryLockResult(ids, xsrfToken, data.lockKey, data.reqTime, reqId + "-r"), 200);
          }
        } else {
          post("log-msg", { msg: `[#${reqId}] 提交成功，bizCode=${data.bizCode}`, type: "info" });
        }
      } else {
        const errMsg = `[#${reqId}] 请求失败 HTTP${res.status}: ${text.slice(0, 60)}`;
        const retryType = isRetryableError(text, res.status, burst);

        if (retryLeft > 0 && retryType) {
          const delay = retryType === "backoff" ? 30 : (burst ? 0 : 50 + Math.random() * 50);
          if (delay > 0) {
            post("log-msg", { msg: `${errMsg}，${delay}ms后重试`, type: "warn" });
            await new Promise(r => setTimeout(r, delay));
          }
          await executeLockWithRetry(params, retryLeft - 1);
        } else {
          forceLog(errMsg, "error");
        }
      }
    } catch (err) {
      clearTimeout(timeoutId);
      if (err.name === "AbortError") {
        post("log-msg", { msg: `[#${reqId}] 请求已取消`, type: "warn" });
      } else if (retryLeft > 0) {
        const delay = burst ? 0 : 50 + Math.random() * 50;
        post("log-msg", { msg: `[#${reqId}] 网络异常，${delay}ms后重试: ${err.message}`, type: "warn" });
        if (delay > 0) await new Promise(r => setTimeout(r, delay));
        await executeLockWithRetry(params, retryLeft - 1);
      } else {
        forceLog(`[#${reqId}] 请求彻底失败: ${err.message}`, "error");
      }
    } finally {
      activeControllers.delete(reqId);
    }
  }

  async function executeLockRequest(payload) {
    const { maxRetry = 2 } = payload;
    await executeLockWithRetry(payload, maxRetry);
  }

  window.addEventListener("message", e => {
    if (e.source !== window || e.data?.source !== POST_SOURCE) return;
    const data = e.data;
    if (data.type === "request-page-params") post("page-params", extractParams());
    else if (data.type === "request-pool-ids") post("pool-ids", { ids: capturedPoolIds, source: "cache" });
    else if (data.type === "execute-lock-request") executeLockRequest(data.payload);
    else if (data.type === "abort-all-requests") abortAllRequests();
    else if (data.type === "reset-success") {
      globalLockSuccess = false;
      forceLog("成功标记已重置", "info");
    }
  });

  setTimeout(() => {
    const reactIds = collectIdsFromReact();
    if (reactIds.length) {
      updateCapturedIds(reactIds);
      forceLog(`已从页面组件提取到 ${reactIds.length} 个客户ID`, "success");
    }
  }, 1000);

  forceLog("抢单脚本注入成功（终极爆发版）", "info");
  post("page-params", extractParams());
})();