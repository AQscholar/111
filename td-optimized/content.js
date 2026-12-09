// ============================================================
// 同道抢单控制台·公海直连版 v2.1 — content.js
// 通道A：页面通道（cookie+XSRF lock-with-control，页面内爆发）
// 通道B：Token通道（open-agent Bearer，batch-import 批量锁定）
// 特性：全搜索器公海池直连 / 双端点合并 / 智能预筛 / 双通道齐射 / 后台值守 / 命中复核
// ============================================================

// 极简扁平样式（云电脑友好）
const styleEl = document.createElement('style');
styleEl.textContent = `
.td-lock-container {
  position: fixed;
  top: 80px;
  right: 15px;
  width: 420px;
  background: #fff;
  border: 1px solid #ccc;
  border-radius: 4px;
  z-index: 999999;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  font-family: Arial, sans-serif;
  font-size: 13px;
  color: #333;
}
.td-lock-header {
  padding: 8px 12px;
  background: #f0f0f0;
  border-bottom: 1px solid #ccc;
  cursor: move;
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-weight: bold;
}
.td-status-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #999;
  margin-right: 6px;
  vertical-align: middle;
}
.td-status-dot.running { background: #52c41a; }
.td-status-dot.burst { background: #ff4d4f; animation: blink 0.5s infinite; }
@keyframes blink { 50% { opacity: 0.3; } }
.td-toggle-btn {
  background: none;
  border: none;
  color: #1890ff;
  cursor: pointer;
  font-size: 12px;
  padding: 2px 6px;
}
.td-lock-body {
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.td-info-card {
  background: #fafafa;
  border: 1px solid #e8e8e8;
  border-radius: 3px;
  padding: 8px;
  font-size: 12px;
  color: #666;
  line-height: 1.7;
  word-break: break-all;
}
.td-info-card strong { color: #333; font-weight: normal; }
.td-countdown { color: #ff4d4f; font-weight: bold; font-family: Consolas, monospace; }
.td-setting-row {
  display: flex;
  gap: 8px;
  font-size: 12px;
  color: #666;
}
.td-setting-item {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.td-setting-item input {
  padding: 4px 6px;
  border: 1px solid #d9d9d9;
  border-radius: 2px;
  font-size: 12px;
  box-sizing: border-box;
  width: 100%;
}
.td-setting-item select {
  padding: 3px 4px;
  border: 1px solid #d9d9d9;
  border-radius: 2px;
  font-size: 12px;
  width: 100%;
}
.td-btn-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.td-btn {
  padding: 6px 10px;
  border-radius: 3px;
  border: 1px solid #d9d9d9;
  cursor: pointer;
  font-size: 12px;
  flex: 1;
  background: #fafafa;
  color: #333;
  white-space: nowrap;
}
.td-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.td-btn-primary { background: #52c41a; color: #fff; border-color: #52c41a; }
.td-btn-danger { background: #ff4d4f; color: #fff; border-color: #ff4d4f; }
.td-btn-warn { background: #faad14; color: #fff; border-color: #faad14; }
.td-btn-burst { background: #722ed1; color: #fff; border-color: #722ed1; }
.td-btn-token { background: #1890ff; color: #fff; border-color: #1890ff; }
.td-log-area {
  height: 170px;
  overflow-y: auto;
  background: #1e1e1e;
  color: #d4d4d4;
  padding: 6px 8px;
  border-radius: 3px;
  font-size: 11px;
  font-family: Consolas, monospace;
  line-height: 1.5;
  white-space: pre-wrap;
}
.td-log-error { color: #ff4d4f; }
.td-log-success { color: #52c41a; }
.td-log-warn { color: #faad14; }
.td-log-info { color: #999; }
.td-token-line {
  display: flex;
  gap: 6px;
}
.td-token-line input {
  flex: 1;
  padding: 5px 6px;
  border: 1px solid #d9d9d9;
  border-radius: 2px;
  font-size: 12px;
  min-width: 0;
}
.td-token-line button {
  padding: 5px 10px;
  border-radius: 2px;
  border: 1px solid #d9d9d9;
  background: #fafafa;
  cursor: pointer;
  font-size: 12px;
  white-space: nowrap;
}
.td-token-line button.td-btn-token { background: #1890ff; color: #fff; border-color: #1890ff; }
.td-token-line button:disabled { opacity: 0.5; cursor: not-allowed; }
.td-ch-line {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 12px;
  color: #666;
  flex-wrap: wrap;
}
.td-ch-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 10px;
  background: #f5f5f5;
  border: 1px solid #e8e8e8;
  font-size: 11px;
}
.td-ch-tag .dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; background: #999; }
.td-ch-tag.on .dot { background: #52c41a; }
.td-ch-tag.off .dot { background: #ff4d4f; }
.td-target-inputs {
  display: flex;
  gap: 4px;
  flex: 1;
}
.td-target-inputs input {
  flex: 1;
  min-width: 0;
  padding: 4px 4px;
  border: 1px solid #d9d9d9;
  border-radius: 2px;
  font-size: 12px;
  text-align: center;
}
.td-lock-container.collapsed .td-lock-body { display: none; }
.td-lock-container.collapsed { width: 200px; }
.td-hit-banner {
  display: none;
  align-items: center;
  gap: 8px;
  margin: 0 0 8px;
  padding: 8px 10px;
  border: 1px solid #faad14;
  border-radius: 4px;
  background: linear-gradient(90deg, #fff7e6, #fffbe6);
  color: #ad6800;
  font-size: 13px;
  font-weight: 600;
  box-shadow: 0 2px 8px rgba(250, 173, 20, 0.35);
  cursor: pointer;
}
.td-hit-banner.show { display: flex; animation: td-hit-pulse 0.6s ease 2; }
.td-hit-banner .hit-num {
  min-width: 28px;
  height: 28px;
  line-height: 28px;
  text-align: center;
  border-radius: 50%;
  background: #fa541c;
  color: #fff;
  font-size: 15px;
}
.td-hit-banner .hit-close { margin-left: auto; color: #ad6800; font-size: 14px; opacity: 0.7; }
.td-hit-banner .hit-close:hover { opacity: 1; }
@keyframes td-hit-pulse {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(1.03); }
}
`;
(document.head || document.documentElement).appendChild(styleEl);

// 注入页面脚本
const script = document.createElement("script");
script.src = chrome.runtime.getURL("injected.js");
script.onload = function () { this.remove(); };
(document.head || document.documentElement).appendChild(script);

// ========== 全局状态配置（双通道终极版） ==========
let panelState = {
  isDragging: false,
  isCollapsed: false,
  isRunning: false,
  pageParams: null,
  requestCount: 0,
  timerScheduler: null,
  backupTimer: null,
  hiddenTimer: null,
  countdownTimer: null,
  autoTaskEnable: true,
  // 三个抢单时间点（可编辑）
  targetTimes: ["11:44:57", "11:59:57", "12:59:57"],
  triggeredMap: {},
  todayKey: "",
  serverTimeOffset: 0,
  lastCalibrateTime: 0,

  // 基础参数
  concurrentNum: 2,
  retryTimes: 1,
  baseInterval: 200,

  // 爆发版核心参数
  burstMode: false,
  burstConcurrency: 8,
  burstInterval: 50,
  burstDuration: 3000,
  preLaunchMs: 500,
  burstMaxRetry: 3,
  preWarmedStage: 0,
  keepAliveTimer: null,

  // 双通道状态
  tokenStatus: "未配置",        // 未配置 | 已配置 | 失效
  skillId: "",
  employeeId: "",               // 工号（extend分页端点必填）
  poolIds: [],                  // 公海池（Token直连，替换式刷新）
  pagePoolIds: [],              // 页面捕获的公海池（与API池分离）
  searchTags: [],
  searchTagName: "",
  poolDetails: [],              // 各搜索器弹药分布
  autoPool: true,               // 到点前自动拉池
  smartFilter: true,            // 智能预筛（只打无归属）
  preparedMap: {},              // 每个目标时间的准备标记
  stats: { preFilter: 0, ownerless: 0, tokenGrabbed: 0, legacyConfirmed: 0 },

  lockSuccess: false,
  silentMode: false
};

let runTimer = null;
let logBuffer = [];
let container, statusDot, toggleBtn, body, logArea, startBtn, stopBtn, clearBtn, superBurstBtn, infoDiv;
let intervalInput, concurrencyInput, retryInput, burstConcInput, preLaunchInput, autoSwitchBtn, calibrateBtn, testBtn;
let tokenInput, tokenSaveBtn, tokenTestBtn, tokenLinkBtn, empIdInput, poolSelect, poolFetchBtn, autoPoolBtn, timeInputs, applyTimeBtn;
let hitBanner, hitNumSpan;

// ========== 工具 ==========
function sendMsg(msg) {
  return new Promise(resolve => {
    try {
      chrome.runtime.sendMessage(msg, resolve);
    } catch { resolve(null); }
  });
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function uniqueIds(ids) {
  return Array.from(new Set((Array.isArray(ids) ? ids : []).map(i => String(i).trim()).filter(Boolean)));
}
function chunkArr(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// ========== 命中提醒（横幅 + 声音） ==========
let hitBannerTimer = null;
function showHitBanner(count) {
  if (!count || !hitBanner) return;
  hitNumSpan.innerText = String(count);
  hitBanner.classList.add("show");
  clearTimeout(hitBannerTimer);
  hitBannerTimer = setTimeout(() => hitBanner.classList.remove("show"), 8000);
  playHitSound();
}
function playHitSound() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const beep = (freq, t0, dur) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "square";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + t0);
      gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t0 + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + t0);
      osc.stop(ctx.currentTime + t0 + dur + 0.05);
    };
    beep(880, 0, 0.12);   // 命中双音：高→低
    beep(660, 0.16, 0.22);
    setTimeout(() => ctx.close(), 1000);
  } catch { /* 无音频环境时忽略 */ }
}

// ========== UI创建 ==========
function createUI() {
  if (document.getElementById("tongdao-lock-panel")) return;
  container = document.createElement("div");
  container.id = "tongdao-lock-panel";
  container.className = "td-lock-container";

  // 标题栏
  const header = document.createElement("div");
  header.className = "td-lock-header";
  const titleWrap = document.createElement("span");
  statusDot = document.createElement("span");
  statusDot.className = "td-status-dot";
  const titleText = document.createElement("span");
  titleText.innerText = "抢单控制台·公海直连v2.1";
  titleWrap.appendChild(statusDot);
  titleWrap.appendChild(titleText);
  toggleBtn = document.createElement("button");
  toggleBtn.className = "td-toggle-btn";
  toggleBtn.innerText = "收起";
  header.appendChild(titleWrap);
  header.appendChild(toggleBtn);

  body = document.createElement("div");
  body.className = "td-lock-body";

  // 命中横幅（金色大提示，点击关闭）
  hitBanner = document.createElement("div");
  hitBanner.className = "td-hit-banner";
  hitNumSpan = document.createElement("span");
  hitNumSpan.className = "hit-num";
  hitNumSpan.innerText = "0";
  const hitText = document.createElement("span");
  hitText.className = "hit-text";
  hitText.innerText = "锁定成功！";
  const hitClose = document.createElement("span");
  hitClose.className = "hit-close";
  hitClose.innerText = "✕";
  hitBanner.appendChild(hitNumSpan);
  hitBanner.appendChild(hitText);
  hitBanner.appendChild(hitClose);
  hitBanner.addEventListener("click", () => hitBanner.classList.remove("show"));
  body.appendChild(hitBanner);

  // 信息卡
  infoDiv = document.createElement("div");
  infoDiv.className = "td-info-card";
  infoDiv.innerText = "等待参数获取...";
  body.appendChild(infoDiv);

  // ==== Token 通道配置 ====
  const tokenLine = document.createElement("div");
  tokenLine.className = "td-token-line";
  tokenInput = document.createElement("input");
  tokenInput.type = "text";
  tokenInput.placeholder = "粘贴 open-agent Token（vacs.tongdao.cn 申请）";
  tokenInput.autocomplete = "off";
  tokenSaveBtn = document.createElement("button");
  tokenSaveBtn.className = "td-btn-token";
  tokenSaveBtn.innerText = "保存Token";
  tokenTestBtn = document.createElement("button");
  tokenTestBtn.innerText = "校验";
  tokenLinkBtn = document.createElement("button");
  tokenLinkBtn.innerText = "申请页";
  tokenLine.appendChild(tokenInput);
  tokenLine.appendChild(tokenSaveBtn);
  tokenLine.appendChild(tokenTestBtn);
  tokenLine.appendChild(tokenLinkBtn);
  body.appendChild(tokenLine);

  // 通道状态行
  const chLine = document.createElement("div");
  chLine.className = "td-ch-line";
  chLine.id = "tdChLine";
  body.appendChild(chLine);

  // ==== 公海池行（工号 + 搜索器 + 拉取） ====
  const poolRow = document.createElement("div");
  poolRow.className = "td-setting-row";
  empIdInput = document.createElement("input");
  empIdInput.type = "text";
  empIdInput.placeholder = "工号";
  empIdInput.title = "员工工号（extend分页拉池必填）";
  empIdInput.style.cssText = "flex:0 0 64px;padding:4px 6px;border:1px solid #d9d9d9;border-radius:2px;font-size:12px;";
  poolSelect = document.createElement("select");
  const ph = document.createElement("option");
  ph.value = "";
  ph.textContent = "合并全部搜索器(推荐)";
  poolSelect.appendChild(ph);
  poolFetchBtn = document.createElement("button");
  poolFetchBtn.className = "td-btn td-btn-token";
  poolFetchBtn.innerText = "拉取公海池";
  poolFetchBtn.style.flex = "0 0 auto";
  autoPoolBtn = document.createElement("button");
  autoPoolBtn.className = "td-btn td-btn-warn";
  autoPoolBtn.innerText = "自动拉池:开";
  autoPoolBtn.style.flex = "0 0 auto";
  poolRow.appendChild(empIdInput);
  poolRow.appendChild(poolSelect);
  poolRow.appendChild(poolFetchBtn);
  poolRow.appendChild(autoPoolBtn);
  body.appendChild(poolRow);

  // ==== 目标时间行（可编辑） ====
  const timeRow = document.createElement("div");
  timeRow.className = "td-setting-row";
  const timeWrap = document.createElement("div");
  timeWrap.className = "td-target-inputs";
  timeInputs = [];
  panelState.targetTimes.forEach((t, i) => {
    const inp = document.createElement("input");
    inp.type = "text";
    inp.value = t;
    inp.title = "抢单时间点 HH:MM:SS";
    timeWrap.appendChild(inp);
    timeInputs.push(inp);
  });
  applyTimeBtn = document.createElement("button");
  applyTimeBtn.className = "td-btn td-btn-warn";
  applyTimeBtn.innerText = "应用时间";
  applyTimeBtn.style.flex = "0 0 auto";
  timeRow.appendChild(timeWrap);
  timeRow.appendChild(applyTimeBtn);
  body.appendChild(timeRow);

  // 基础设置行
  const settingRow1 = document.createElement("div");
  settingRow1.className = "td-setting-row";
  const item1 = createSettingItem("间隔(ms)", "200", "intervalInput");
  const item2 = createSettingItem("普通并发", "2", "concurrencyInput");
  const item3 = createSettingItem("重试次数", "1", "retryInput");
  settingRow1.appendChild(item1);
  settingRow1.appendChild(item2);
  settingRow1.appendChild(item3);
  body.appendChild(settingRow1);

  // 爆发设置行
  const settingRow2 = document.createElement("div");
  settingRow2.className = "td-setting-row";
  const item4 = createSettingItem("爆发并发", "8", "burstConcInput");
  const item5 = createSettingItem("提前发射(ms)", "500", "preLaunchInput");
  settingRow2.appendChild(item4);
  settingRow2.appendChild(item5);
  body.appendChild(settingRow2);

  // 按钮第一行
  const btnRow1 = document.createElement("div");
  btnRow1.className = "td-btn-row";
  startBtn = createBtn("开始抢单", "td-btn-primary");
  stopBtn = createBtn("停止(Esc)", "td-btn-danger", true);
  superBurstBtn = createBtn("双通道爆发", "td-btn-burst");
  btnRow1.appendChild(startBtn);
  btnRow1.appendChild(stopBtn);
  btnRow1.appendChild(superBurstBtn);
  body.appendChild(btnRow1);

  // 按钮第二行
  const btnRow2 = document.createElement("div");
  btnRow2.className = "td-btn-row";
  clearBtn = createBtn("清日志", "");
  autoSwitchBtn = createBtn("关自动", "");
  calibrateBtn = createBtn("校时间", "td-btn-warn");
  testBtn = createBtn("测触发", "");
  btnRow2.appendChild(clearBtn);
  btnRow2.appendChild(autoSwitchBtn);
  btnRow2.appendChild(calibrateBtn);
  btnRow2.appendChild(testBtn);
  body.appendChild(btnRow2);

  // 日志区
  logArea = document.createElement("div");
  logArea.className = "td-log-area";
  body.appendChild(logArea);

  container.appendChild(header);
  container.appendChild(body);
  document.body.appendChild(container);
  bindEvents(header);

  // 启动倒计时刷新
  startCountdownLoop();
  // 初始化通道状态
  refreshTokenState();
  refreshChannelLine();
}

function createSettingItem(label, defaultValue, varName) {
  const div = document.createElement("div");
  div.className = "td-setting-item";
  div.innerHTML = `<span>${label}</span>`;
  const input = document.createElement("input");
  input.type = "number";
  input.value = defaultValue;
  input.min = "1";
  div.appendChild(input);
  if (varName === "intervalInput") intervalInput = input;
  if (varName === "concurrencyInput") concurrencyInput = input;
  if (varName === "retryInput") retryInput = input;
  if (varName === "burstConcInput") burstConcInput = input;
  if (varName === "preLaunchInput") preLaunchInput = input;
  return div;
}

function createBtn(text, className, disabled = false) {
  const btn = document.createElement("button");
  btn.className = `td-btn ${className}`;
  btn.innerText = text;
  btn.disabled = disabled;
  return btn;
}

// ========== 通道状态UI ==========
function refreshChannelLine() {
  const line = document.getElementById("tdChLine");
  if (!line) return;
  const tokenOn = panelState.tokenStatus === "已配置";
  const tokenCls = tokenOn ? "on" : (panelState.tokenStatus === "失效" ? "off" : "");
  const pageOn = !!panelState.pageParams?.xsrfToken || !!panelState.pageParams?.customerIds?.length;
  line.innerHTML = `
    <span class="td-ch-tag ${pageOn ? "on" : ""}"><span class="dot"></span>页面通道 ${pageOn ? "就绪" : "待命"}</span>
    <span class="td-ch-tag ${tokenCls}"><span class="dot"></span>Token通道 ${panelState.tokenStatus}</span>
    ${panelState.skillId ? `<span class="td-ch-tag"><span class="dot"></span>Skill#${panelState.skillId}</span>` : ""}
  `;
}

// ========== Token 管理 ==========
async function refreshTokenState() {
  const r = await sendMsg({ type: "tokenConfig", action: "load" });
  if (r && r.ok && r.token) {
    panelState.tokenStatus = "已配置";
    panelState.skillId = r.skillId || "";
    panelState.employeeId = r.employeeId || "";
    tokenInput.value = r.token;
    if (panelState.employeeId) empIdInput.value = panelState.employeeId;
  } else {
    panelState.tokenStatus = "未配置";
    panelState.skillId = "";
  }
  refreshChannelLine();
}

function persistEmpId() {
  const v = (empIdInput.value || "").trim();
  panelState.employeeId = v;
  if (v && panelState.tokenStatus === "已配置") {
    sendMsg({ type: "tokenConfig", action: "save", token: tokenInput.value.trim(), employeeId: v }).catch(() => {});
  }
}

async function saveToken() {
  const t = (tokenInput.value || "").trim();
  if (!t) { forceLog("请先粘贴 Token", "warn"); return; }
  tokenSaveBtn.disabled = true;
  tokenSaveBtn.innerText = "保存中...";
  try {
    const r = await sendMsg({ type: "tokenConfig", action: "save", token: t, employeeId: (empIdInput.value || "").trim() });
    if (r && r.ok) {
      panelState.tokenStatus = "已配置";
      panelState.skillId = r.skillId || "";
      forceLog(`Token 保存成功${r.skillId ? `，锁客Skill #${r.skillId}` : "（自动创建Skill中）"}`, "success");
    } else {
      panelState.tokenStatus = r && r.error === "TOKEN_INVALID" ? "失效" : "未配置";
      forceLog(`Token 保存失败: ${r ? r.error : "无响应"}`, "error");
    }
  } finally {
    tokenSaveBtn.disabled = false;
    tokenSaveBtn.innerText = "保存Token";
    refreshChannelLine();
  }
}

async function testToken() {
  const t = (tokenInput.value || "").trim();
  if (!t) { forceLog("请先粘贴 Token", "warn"); return; }
  tokenTestBtn.disabled = true;
  tokenTestBtn.innerText = "校验中...";
  try {
    const r = await sendMsg({ type: "tokenConfig", action: "save", token: t, employeeId: (empIdInput.value || "").trim() });
    if (r && r.ok) {
      panelState.tokenStatus = "已配置";
      panelState.skillId = r.skillId || "";
      forceLog(`Token 有效，Skill #${r.skillId || "?"}`, "success");
    } else {
      panelState.tokenStatus = "失效";
      forceLog(`Token 无效: ${r ? r.error : "无响应"}`, "error");
    }
  } finally {
    tokenTestBtn.disabled = false;
    tokenTestBtn.innerText = "校验";
    refreshChannelLine();
  }
}

// ========== 公海池管理 ==========
async function loadSearchTags() {
  const r = await sendMsg({
    type: "tokenApi",
    path: "/open/hpo/claw/customersearch/list-search-tag",
    params: { pageCode: 1 }
  });
  if (r && r.ok && r.res && r.res.flag === 1 && Array.isArray(r.res.data)) {
    panelState.searchTags = r.res.data;
    poolSelect.innerHTML = "";
    const ph = document.createElement("option");
    ph.value = "";
    ph.textContent = "合并全部搜索器(推荐)";
    poolSelect.appendChild(ph);
    panelState.searchTags.forEach(tag => {
      const opt = document.createElement("option");
      opt.value = tag.tagName;
      opt.textContent = tag.tagName;
      poolSelect.appendChild(opt);
    });
    if (panelState.searchTagName) poolSelect.value = panelState.searchTagName;
    return panelState.searchTags;
  }
  return [];
}

async function fetchPoolManual() {
  if (panelState.tokenStatus !== "已配置") {
    forceLog("请先配置 Token 再拉取公海池", "warn");
    return;
  }
  poolFetchBtn.disabled = true;
  poolFetchBtn.innerText = "拉取中...";
  try {
    const tagName = poolSelect.value || "";
    const empId = (empIdInput.value || "").trim();
    const r = await sendMsg({ type: "fetchPool", tagName, employeeId: empId });
    if (r && r.ok) {
      // 替换式刷新：旧弹药直接丢弃（避免陈旧ID堆积浪费预筛与导入额度）
      panelState.poolIds = uniqueIds(r.ids);
      panelState.poolDetails = r.details || [];
      panelState.searchTagName = tagName || "__ALL__";
      if (r.tags && r.tags.length) {
        const cur = tagName;
        poolSelect.innerHTML = "";
        const ph = document.createElement("option");
        ph.value = "";
        ph.textContent = "合并全部搜索器(推荐)";
        poolSelect.appendChild(ph);
        r.tags.forEach(tag => {
          const opt = document.createElement("option");
          opt.value = tag.tagName;
          opt.textContent = tag.tagName;
          poolSelect.appendChild(opt);
        });
        if (cur) poolSelect.value = cur;
      }
      const dist = panelState.poolDetails.slice(0, 6).map(d => `${d.name} ${d.count}`).join(" | ");
      forceLog(`公海池拉取完成：${tagName ? `「${tagName}」` : "全部搜索器合并"}共 ${panelState.poolIds.length} 个客户`, "success");
      if (dist) forceLog(`弹药分布：${dist}${panelState.poolDetails.length > 6 ? " ..." : ""}`, "info");
      if (!panelState.poolIds.length) {
        forceLog("⚠️ 弹药为空！检查各搜索器的释放日期筛选是否过期（CRM-公海池-搜索器管理）", "warn");
      }
      refreshChannelLine();
      updateInfo();
      armBackgroundSchedule();
    } else {
      forceLog(`公海池拉取失败: ${r ? r.error : "无响应"}`, "error");
    }
  } finally {
    poolFetchBtn.disabled = false;
    poolFetchBtn.innerText = "拉取公海池";
  }
}

async function autoPullPool(second = false) {
  if (!panelState.autoPool || panelState.tokenStatus !== "已配置") return;
  if (!panelState.searchTags.length) await loadSearchTags().catch(() => {});
  const empId = (empIdInput.value || panelState.employeeId || "").trim();
  const tagName = poolSelect.value || panelState.searchTagName || "";
  const r = await sendMsg({ type: "fetchPool", tagName: tagName === "__ALL__" ? "" : tagName, employeeId: empId });
  if (r && r.ok && r.ids) {
    // 替换式刷新（发射前预筛会剔除已有归属，无需保留旧弹药）
    panelState.poolIds = uniqueIds(r.ids);
    panelState.poolDetails = r.details || [];
    forceLog(`[自动${second ? "·二次" : ""}] 公海池已刷新：${panelState.poolIds.length} 个（${(r.details || []).length} 个搜索器有弹药）`, "info");
    updateInfo();
    armBackgroundSchedule();
  }
}

// ========== 事件绑定 ==========
function bindEvents(header) {
  // 拖拽
  let startX = 0, startY = 0, initialX = 0, initialY = 0;
  header.addEventListener("mousedown", (e) => {
    if (e.target === toggleBtn) return;
    panelState.isDragging = true;
    startX = e.clientX;
    startY = e.clientY;
    const rect = container.getBoundingClientRect();
    initialX = rect.left;
    initialY = rect.top;
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  });
  function onMouseMove(e) {
    if (!panelState.isDragging) return;
    container.style.left = `${initialX + e.clientX - startX}px`;
    container.style.top = `${initialY + e.clientY - startY}px`;
    container.style.right = "auto";
  }
  function onMouseUp() {
    panelState.isDragging = false;
    document.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("mouseup", onMouseUp);
  }

  // 收起展开
  toggleBtn.addEventListener("click", () => {
    panelState.isCollapsed = !panelState.isCollapsed;
    container.classList.toggle("collapsed", panelState.isCollapsed);
    toggleBtn.innerText = panelState.isCollapsed ? "展开" : "收起";
  });

  // Token 按钮
  tokenSaveBtn.addEventListener("click", saveToken);
  tokenTestBtn.addEventListener("click", testToken);
  tokenLinkBtn.addEventListener("click", () => {
    window.open("https://vacs.tongdao.cn/visa/persionaccesstoken/list", "_blank");
  });

  // 公海池按钮
  poolFetchBtn.addEventListener("click", fetchPoolManual);
  autoPoolBtn.addEventListener("click", () => {
    panelState.autoPool = !panelState.autoPool;
    autoPoolBtn.innerText = `自动拉池:${panelState.autoPool ? "开" : "关"}`;
    forceLog(panelState.autoPool ? "已开启自动拉池（到点前60秒）" : "已关闭自动拉池", panelState.autoPool ? "success" : "warn");
  });
  poolSelect.addEventListener("change", () => {
    panelState.searchTagName = poolSelect.value;
  });
  empIdInput.addEventListener("change", persistEmpId);

  // 目标时间应用
  applyTimeBtn.addEventListener("click", () => {
    const times = timeInputs.map(inp => inp.value.trim()).filter(Boolean);
    if (!times.length) { forceLog("目标时间不能为空", "warn"); return; }
    const valid = times.every(t => /^\d{1,2}:\d{1,2}:\d{1,2}$/.test(t));
    if (!valid) { forceLog("时间格式应为 HH:MM:SS", "error"); return; }
    panelState.targetTimes = times;
    panelState.triggeredMap = {};
    forceLog(`目标时间已更新：${times.join(" / ")}，触发记录已重置`, "success");
    armBackgroundSchedule();
  });

  // 参数同步
  intervalInput.addEventListener("change", () => {
    panelState.baseInterval = Math.max(50, parseInt(intervalInput.value) || 200);
  });
  concurrencyInput.addEventListener("change", () => {
    panelState.concurrentNum = Math.min(4, Math.max(1, parseInt(concurrencyInput.value) || 2));
  });
  retryInput.addEventListener("change", () => {
    panelState.retryTimes = Math.min(2, Math.max(0, parseInt(retryInput.value) || 1));
  });
  burstConcInput.addEventListener("change", () => {
    panelState.burstConcurrency = Math.min(16, Math.max(1, parseInt(burstConcInput.value) || 8));
  });
  preLaunchInput.addEventListener("change", () => {
    panelState.preLaunchMs = Math.min(2000, Math.max(0, parseInt(preLaunchInput.value) || 500));
  });

  // 按钮事件
  startBtn.addEventListener("click", () => startGrabbing(false));
  stopBtn.addEventListener("click", stopGrabbing);
  superBurstBtn.addEventListener("click", () => startGrabbing(true));
  clearBtn.addEventListener("click", () => {
    logArea.innerHTML = "";
    panelState.requestCount = 0;
  });
  autoSwitchBtn.addEventListener("click", () => {
    panelState.autoTaskEnable = !panelState.autoTaskEnable;
    if (panelState.autoTaskEnable) {
      startTimeScheduler();
      autoSwitchBtn.innerText = "关自动";
      forceLog("已开启定点自动抢单", "success");
    } else {
      stopTimeScheduler();
      autoSwitchBtn.innerText = "开自动";
      forceLog("已关闭定点自动抢单", "warn");
      sendMsg({ type: "disarmSchedule" }).catch(() => {});
    }
  });
  calibrateBtn.addEventListener("click", () => calibrateServerTime(false));
  testBtn.addEventListener("click", () => {
    forceLog("测试触发：模拟双通道爆发抢单启动", "success");
    startGrabbing(true);
  });

  // ESC停止
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && panelState.isRunning) stopGrabbing();
  });

  // 页面可见性监听
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && panelState.autoTaskEnable) {
      calibrateServerTime(true);
      checkAndTrigger();
    }
  });

  // 消息接收（页面脚本）
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.source !== "tongdao-lock-panel") return;
    if (event.data.type === "page-params") {
      panelState.pageParams = event.data.payload;
      refreshChannelLine();
      updateInfo();
    } else if (event.data.type === "log-msg") {
      log(event.data.payload.msg, event.data.payload.type);
    } else if (event.data.type === "lock-success") {
      handleLockSuccess();
    } else if (event.data.type === "pool-ids") {
      const ids = uniqueIds(event.data.payload?.ids);
      if (ids.length) {
        panelState.pagePoolIds = uniqueIds([...panelState.pagePoolIds, ...ids]);
        forceLog(`页面捕获公海池 ${ids.length} 个（页面池累计 ${panelState.pagePoolIds.length}）`, "info");
        updateInfo();
      }
    }
  });

  // 后台值守结果回查
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "bg-burst-result") {
      forceLog(`[后台值守] 发射完成：锁定 ${msg.res?.grabbed?.length || 0} 个`, "success");
    }
  });
}

// ========== 日志系统 ==========
function forceLog(msg, type = "info") {
  const t = new Date();
  const timeStr = `${t.toLocaleTimeString().split(" ")[0]}.${String(t.getMilliseconds()).padStart(3, "0")}`;
  const line = document.createElement("div");
  line.className = `td-log-${type}`;
  line.innerText = `[${timeStr}] ${msg}`;
  logArea.appendChild(line);
  logArea.scrollTop = logArea.scrollHeight;
  if (logArea.childNodes.length > 300) {
    for (let i = 0; i < 100; i++) logArea.removeChild(logArea.firstChild);
  }
}

function log(msg, type = "info") {
  if (panelState.silentMode && type === "info") {
    logBuffer.push({ msg, type, time: Date.now() });
    return;
  }
  forceLog(msg, type);
}

function flushSilentLogs() {
  if (logBuffer.length === 0) return;
  const frag = document.createDocumentFragment();
  logBuffer.forEach(item => {
    const t = new Date(item.time);
    const timeStr = `${t.toLocaleTimeString().split(" ")[0]}.${String(t.getMilliseconds()).padStart(3, "0")}`;
    const line = document.createElement("div");
    line.className = `td-log-${item.type}`;
    line.innerText = `[${timeStr}] ${item.msg}`;
    frag.appendChild(line);
  });
  logArea.appendChild(frag);
  logArea.scrollTop = logArea.scrollHeight;
  logBuffer = [];
}

// ========== 时间校准（双源采样：页面通道 + Token通道） ==========
async function calibrateServerTime(quick = false) {
  const count = quick ? 2 : 5;
  forceLog(`正在${quick ? "快速" : ""}校准服务器时间（${count}次采样）...`, "info");
  const offsets = [];
  for (let i = 0; i < count; i++) {
    const start = Date.now();
    try {
      const res = await fetch("https://crm4api.tongdao.cn/customerlock/lock-with-control.json", {
        method: "HEAD",
        credentials: "include",
        cache: "no-store"
      });
      const end = Date.now();
      const serverDate = new Date(res.headers.get("date")).getTime();
      const latency = (end - start) / 2;
      offsets.push(serverDate - (start + latency));
    } catch {}
    await new Promise(r => setTimeout(r, quick ? 50 : 100));
  }
  // Token通道第二采样源（若已配置）
  if (panelState.tokenStatus === "已配置") {
    try {
      const start = Date.now();
      const r = await sendMsg({ type: "tokenApi", path: "/open/claw/skill/list", params: {} });
      const end = Date.now();
      if (r && r.ok && r.res && r.res.flag === 1) {
        const latency = (end - start) / 2;
        // 用本地Date估算误差（无date头时以本地为准，仅作参考）
        const serverDate = end;
        offsets.push(serverDate - (start + latency));
      }
    } catch {}
  }
  if (offsets.length > 0) {
    offsets.sort((a, b) => a - b);
    const mid = Math.floor(offsets.length / 2);
    panelState.serverTimeOffset = Math.round(offsets[mid]);
    panelState.lastCalibrateTime = Date.now();
    forceLog(`时间校准完成，偏差 ${panelState.serverTimeOffset}ms（${offsets.length}次采样）`, "success");
    updateInfo();
  } else {
    forceLog("校准失败，使用本地时间", "warn");
  }
}

// ========== 阶梯式连接预热（页面通道） ==========
async function warmUpConnection(stage = 1) {
  if (!panelState.pageParams) return;
  const xsrf = panelState.pageParams.xsrfToken;
  try {
    await sendMsg({
      type: "warmupConn",
      url: "https://crm4api.tongdao.cn/customerlock/lock-with-control.json",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-xsrf-token": xsrf,
        "x-client-type": "web",
        "x-requested-with": "XMLHttpRequest",
        "connection": "keep-alive"
      }
    });
    panelState.preWarmedStage = Math.max(panelState.preWarmedStage, stage);
    if (stage === 3) forceLog("终极预热完成，连接池已满载", "success");
    else if (stage === 2) forceLog("二阶预热完成，连接保活中", "info");
    else forceLog("一阶预热完成", "info");
    updateInfo();
  } catch {
    log("预热失败", "warn");
  }
}

// Token通道预热（一次轻量调用，打热TLS链路）
async function warmTokenChannel() {
  if (panelState.tokenStatus !== "已配置") return;
  try {
    await sendMsg({ type: "tokenApi", path: "/open/claw/skill/list", params: {} });
    log("Token通道预热完成", "info");
  } catch {}
}

// 启动连接保活心跳
function startKeepAlive() {
  if (panelState.keepAliveTimer) return;
  panelState.keepAliveTimer = setInterval(() => {
    if (panelState.preWarmedStage >= 2) {
      warmUpConnection(2).catch(() => {});
    }
  }, 5000);
}

function stopKeepAlive() {
  if (panelState.keepAliveTimer) {
    clearInterval(panelState.keepAliveTimer);
    panelState.keepAliveTimer = null;
  }
}

// ========== 时间工具 ==========
function getServerNow() {
  return Date.now() + panelState.serverTimeOffset;
}

function getTodayKey() {
  const d = new Date(getServerNow());
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function getTargetTimestamp(timeStr) {
  const [h, m, s] = timeStr.split(":").map(Number);
  const d = new Date(getServerNow());
  d.setHours(h, m, s, 0);
  return d.getTime();
}

function getNextTarget() {
  const now = getServerNow();
  const targets = panelState.targetTimes.map(t => getTargetTimestamp(t)).sort((a, b) => a - b);
  for (const ts of targets) {
    if (ts > now) return ts;
  }
  return targets[0] + 24 * 60 * 60 * 1000;
}

function getCurrentTargetStr(now) {
  const t = new Date(now || getServerNow());
  const pad = n => String(n).padStart(2, "0");
  return `${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;
}

// 后台值守调度：把目标时间+公海池同步给background
async function armBackgroundSchedule() {
  const targets = panelState.targetTimes.map(t => ({ timeStr: t, ts: getTargetTimestamp(t) }));
  const r = await sendMsg({
    type: "armSchedule",
    targets,
    pool: panelState.poolIds,
    tagName: panelState.searchTagName
  });
  if (r && r.ok) {
    forceLog(`后台值守已布防：${targets.length} 个定点（Token通道可用时即使页面隐藏也会发射）`, "info");
  }
}

// ========== 核心触发逻辑（三段式 + 双通道预备） ==========
function checkAndTrigger() {
  const now = getServerNow();
  const today = getTodayKey();

  // 跨天重置
  if (panelState.todayKey !== today) {
    panelState.todayKey = today;
    panelState.triggeredMap = {};
    panelState.preWarmedStage = 0;
    panelState.preparedMap = {};
    forceLog(`新的一天，触发记录已重置`, "info");
  }

  // 遍历目标时间：预热 + 预备 + 触发
  for (const timeStr of panelState.targetTimes) {
    if (panelState.triggeredMap[timeStr]) continue;
    const targetTs = getTargetTimestamp(timeStr);
    const diff = targetTs - now;

    // 三阶预热（页面通道）
    if (diff < 30000 && panelState.preWarmedStage < 1) {
      warmUpConnection(1);
      startKeepAlive();
    }
    if (diff < 10000 && panelState.preWarmedStage < 2) {
      warmUpConnection(2);
      if (Date.now() - panelState.lastCalibrateTime > 60000) {
        calibrateServerTime(true);
      }
    }
    if (diff < 3000 && panelState.preWarmedStage < 3) {
      warmUpConnection(3);
    }

    // 预备阶段：拉公海池 + Token预热 + 智能预筛（每个目标时间只做一次）
    if (diff > 0 && diff < 60000 && !panelState.preparedMap[timeStr + ":pool"]) {
      panelState.preparedMap[timeStr + ":pool"] = true;
      if (panelState.autoPool && panelState.tokenStatus === "已配置") {
        autoPullPool().then(() => armBackgroundSchedule()).catch(() => {});
      }
    }
    // 二次拉池：T-15s 再刷新一次，捕捉临近释放的最新名单（接口快，~2秒完成）
    if (diff > 0 && diff < 15000 && !panelState.preparedMap[timeStr + ":pool2"]) {
      panelState.preparedMap[timeStr + ":pool2"] = true;
      if (panelState.autoPool && panelState.tokenStatus === "已配置") {
        autoPullPool(true).catch(() => {});
      }
    }
    if (diff > 0 && diff < 10000 && !panelState.preparedMap[timeStr + ":warm"]) {
      panelState.preparedMap[timeStr + ":warm"] = true;
      warmTokenChannel();
      armBackgroundSchedule();
    }

    // 爆发预备模式
    if (diff > 0 && diff < 3000 && !panelState.burstMode) {
      panelState.burstMode = true;
      sendMsg({ type: "setBurstMode" });
      statusDot.classList.add("burst");
      forceLog(`距定点 ${timeStr} 不足3秒，进入爆发预备模式`, "info");
    }

    // 提前发射触发（预发射阶段）
    if (diff <= panelState.preLaunchMs && diff > 0 && !panelState.triggeredMap[timeStr]) {
      panelState.triggeredMap[timeStr] = true;
      forceLog(`提前发射启动！目标 ${timeStr}，抢占先机`, "success");
      if (panelState.isRunning) stopGrabbing();
      startGrabbing(true, "prelaunch", timeStr);
      return;
    }

    // 正式到达触发（巅峰爆发）
    if (now >= targetTs && now - targetTs < 2000) {
      if (!panelState.triggeredMap[timeStr]) {
        panelState.triggeredMap[timeStr] = true;
        forceLog(`到达定点 ${timeStr}，双通道巅峰爆发全开！`, "success");
        if (panelState.isRunning) stopGrabbing();
        startGrabbing(true, "peak", timeStr);
      }
      return;
    }
  }
}

// ========== 定时调度器 ==========
function startTimeScheduler() {
  if (panelState.timerScheduler) return;
  forceLog(`定点调度器已启动，目标时段：${panelState.targetTimes.join(" / ")}`, "info");
  function loop() {
    if (!panelState.autoTaskEnable) return;
    checkAndTrigger();
    panelState.timerScheduler = setTimeout(loop, 200);
  }
  loop();
  // 1秒兜底定时器
  panelState.backupTimer = setInterval(() => {
    if (panelState.autoTaskEnable) checkAndTrigger();
  }, 1000);
  // 页面隐藏时的快速兜底（后台标签页setInterval最低~1s，聊胜于无）
  panelState.hiddenTimer = setInterval(() => {
    if (document.hidden && panelState.autoTaskEnable) checkAndTrigger();
  }, 100);
}

function stopTimeScheduler() {
  if (panelState.timerScheduler) {
    clearTimeout(panelState.timerScheduler);
    panelState.timerScheduler = null;
  }
  if (panelState.backupTimer) {
    clearInterval(panelState.backupTimer);
    panelState.backupTimer = null;
  }
  if (panelState.hiddenTimer) {
    clearInterval(panelState.hiddenTimer);
    panelState.hiddenTimer = null;
  }
  stopKeepAlive();
}

// ========== 倒计时显示 ==========
function startCountdownLoop() {
  function update() {
    updateInfo();
    panelState.countdownTimer = requestAnimationFrame(update);
  }
  update();
}

function formatCountdown(ms) {
  if (ms < 0) return "已过";
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const msPart = String(ms % 1000).padStart(3, "0");
  return `${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}.${msPart}`;
}

// ========== 信息面板更新 ==========
function updateInfo() {
  if (!infoDiv) return;
  if (!panelState.pageParams && !panelState.poolIds.length) {
    infoDiv.innerText = "等待参数获取...";
    return;
  }
  const p = panelState.pageParams;
  const now = new Date(getServerNow());
  const nowTime = `${String(now.getHours()).padStart(2,"0")}:${String(now.getMinutes()).padStart(2,"0")}:${String(now.getSeconds()).padStart(2,"0")}.${String(now.getMilliseconds()).padStart(3,"0")}`;
  const nextTs = getNextTarget();
  const diff = nextTs - getServerNow();
  const countdownStr = formatCountdown(diff);
  const pageCount = p ? (p.customerIds?.length || 0) : 0;
  const s = panelState.stats;

  infoDiv.innerHTML = `
    <div><strong>页面客户:</strong> ${pageCount} | <strong>公海池:</strong> ${panelState.poolIds.length}+${panelState.pagePoolIds.length} | <strong>预筛:</strong> ${s.ownerless} | <strong>命中:</strong> ${s.tokenGrabbed + s.legacyConfirmed}</div>
    <div><strong>下轮倒计时:</strong> <span class="td-countdown">${countdownStr}</span></div>
    <div><strong>预热:</strong> ${panelState.preWarmedStage}/3 | <strong>服务时间:</strong> ${nowTime}</div>
  `;
}

// ========== 智能预筛：只保留无归属客户 ==========
async function smartPrefilter(ids) {
  const list = uniqueIds(ids);
  if (!list.length) return [];
  panelState.stats.preFilter = list.length;
  if (panelState.tokenStatus !== "已配置" || !panelState.smartFilter) {
    panelState.stats.ownerless = list.length;
    return list;
  }
  const r = await sendMsg({ type: "withoutOwner", ids: list });
  if (r && r.ok && Array.isArray(r.ids)) {
    panelState.stats.ownerless = r.ids.length;
    forceLog(`[智能预筛] ${list.length} 个客户中无归属 ${r.ids.length} 个，只打这些`, "info");
    return r.ids;
  }
  forceLog("[智能预筛] 接口异常，退回全量发射", "warn");
  panelState.stats.ownerless = list.length;
  return list;
}

// ========== Token通道发射（批量导入锁定） ==========
async function fireTokenChannel(ids, windowKey) {
  const list = uniqueIds(ids);
  if (!list.length || panelState.tokenStatus !== "已配置") return;
  // 先声明该窗口已由前台接管，避免后台值守重复发射
  await sendMsg({ type: "markBurstDone", key: windowKey }).catch(() => {});
  forceLog(`[Token通道] 批量导入 ${list.length} 个客户...`, "info");
  const r = await sendMsg({ type: "batchImport", ids: list });
  if (r && r.ok && r.res) {
    const res = r.res;
    panelState.stats.tokenGrabbed += res.grabbed.length;
    forceLog(
      `[Token通道] 完成：导入 ${res.total}，已锁定 ${res.grabbed.length}，已有归属 ${res.hasOwner.length}${res.skipped ? `，跳过 ${res.skipped}` : ""}`,
      res.grabbed.length ? "success" : "warn"
    );
    if (res.grabbed.length) showHitBanner(res.grabbed.length);
  } else {
    const err = r ? r.error : "无响应";
    if (err === "TOKEN_INVALID") {
      panelState.tokenStatus = "失效";
      refreshChannelLine();
    }
    forceLog(`[Token通道] 失败: ${err}`, "error");
  }
  updateInfo();
}

// ========== 抢单核心（双通道三段式） ==========
function simpleJitter(base) {
  return Math.max(30, base + Math.floor(Math.random() * 20) - 10);
}

function startGrabbing(burst = false, stage = "normal", windowTimeStr = "") {
  if (runTimer) cancelAnimationFrame(runTimer);
  panelState.lockSuccess = false;
  statusDot.classList.add("running");
  if (burst) statusDot.classList.add("burst");

  window.postMessage({ source: "tongdao-lock-panel", type: "reset-success" }, "*");
  window.postMessage({ source: "tongdao-lock-panel", type: "request-page-params" }, "*");
  window.postMessage({ source: "tongdao-lock-panel", type: "request-pool-ids" }, "*");

  let checkCount = 0;
  function checkAndStart() {
    const pageIds = panelState.pageParams?.customerIds?.length > 0 ? panelState.pageParams.customerIds : [];
    const poolIds = panelState.poolIds || [];
    const pagePoolIds = panelState.pagePoolIds || [];
    if (pageIds.length > 0 || poolIds.length > 0 || pagePoolIds.length > 0 || panelState.tokenStatus === "已配置") {
      if (!panelState.pageParams?.xsrfToken && pageIds.length > 0) forceLog("未检测到XSRF令牌，页面通道请求可能失败", "warn");

      panelState.isRunning = true;
      panelState.burstMode = burst;
      panelState.silentMode = burst;

      startBtn.disabled = true;
      superBurstBtn.disabled = true;
      stopBtn.disabled = false;
      intervalInput.disabled = true;
      concurrencyInput.disabled = true;
      retryInput.disabled = true;
      burstConcInput.disabled = true;
      preLaunchInput.disabled = true;

      const conc = burst ? panelState.burstConcurrency : panelState.concurrentNum;
      const retry = burst ? panelState.burstMaxRetry : panelState.retryTimes;
      const baseInterval = burst ? panelState.burstInterval : panelState.baseInterval;

      const stageName = burst ? (stage === "prelaunch" ? "预发射" : "巅峰爆发") : "普通模式";
      forceLog(`抢单启动 | 页面客户${pageIds.length} | 公海池${poolIds.length} | 并发${conc} | 重试${retry} | ${stageName}`, "success");

      const nowStr = getCurrentTargetStr();
      // 窗口key与后台值守alarm保持一致（目标时间戳），避免重复发射
      let windowKey = "manual";
      if (windowTimeStr) {
        windowKey = String(getTargetTimestamp(windowTimeStr));
      } else if (panelState.targetTimes.includes(nowStr)) {
        windowKey = String(getTargetTimestamp(nowStr));
      }

      // ===== 双通道目标准备（API公海池 + 页面捕获池 + 页面客户 全合并） =====
      const allIds = uniqueIds([...pageIds, ...poolIds, ...(panelState.pagePoolIds || [])]);
      const tokenTargets = panelState.tokenStatus === "已配置" ? allIds : [];
      const legacyTargets = panelState.tokenStatus === "已配置" ? pageIds : allIds;

      // 智能预筛（Token通道只打无归属）→ 发射 → 命中复核
      let beforeOwnerless = [];
      (async () => {
        if (tokenTargets.length) {
          beforeOwnerless = await smartPrefilter(tokenTargets);
        }
        await fireTokenChannel(beforeOwnerless, windowKey);
        if (beforeOwnerless.length) {
          await sleep(3000);
          const r = await sendMsg({ type: "withoutOwner", ids: allIds });
          if (r && r.ok && Array.isArray(r.ids)) {
            const confirmed = beforeOwnerless.length - r.ids.length;
            if (confirmed > 0) {
              panelState.stats.legacyConfirmed = Math.max(panelState.stats.legacyConfirmed, confirmed);
              forceLog(`🎯 命中复核：${beforeOwnerless.length} → ${r.ids.length}，确认拿下 ${confirmed} 个！`, "success");
              showHitBanner(confirmed);
              updateInfo();
            } else {
              forceLog("命中复核：未检测到归属变化（可能仍在处理或已被他人锁定）", "warn");
            }
          }
        }
      })();

      // ===== 页面通道爆发循环 =====
      panelState.requestCount = 0;
      let lastRun = 0;
      let startTime = Date.now();
      let burstEndLogged = false;

      // 页面通道目标分块（单请求≤60，避免大包拖慢）
      const legacyChunks = chunkArr(uniqueIds(legacyTargets), 60);
      if (legacyTargets.length && legacyChunks.length) {
        forceLog(`页面通道目标 ${legacyTargets.length} 个，分 ${legacyChunks.length} 块发射`, "info");
      }

      function loop() {
        if (!panelState.isRunning || panelState.lockSuccess) {
          flushSilentLogs();
          return;
        }

        const now = Date.now();
        const elapsed = now - startTime;

        if (burst && elapsed > panelState.burstDuration) {
          flushSilentLogs();
          if (!burstEndLogged) {
            burstEndLogged = true;
            forceLog("爆发窗口结束，自动停止", "info");
          }
          stopGrabbing();
          return;
        }

        const interval = burst ? simpleJitter(baseInterval) : baseInterval;
        if (now - lastRun >= interval && legacyChunks.length) {
          panelState.requestCount++;
          const reqId = panelState.requestCount;
          for (let i = 0; i < conc; i++) {
            setTimeout(() => {
              if (panelState.lockSuccess) return;
              const chunkIds = legacyChunks[(reqId + i) % legacyChunks.length];
              window.postMessage({
                source: "tongdao-lock-panel",
                type: "execute-lock-request",
                payload: {
                  customerIds: chunkIds,
                  xsrfToken: panelState.pageParams?.xsrfToken || "",
                  reqId: `${reqId}-${i}`,
                  maxRetry: retry,
                  burst: burst
                }
              }, "*");
            }, i * 8);
          }
          log(`第${reqId}批 | ${conc}块`, "info");
          lastRun = now;
        }
        runTimer = requestAnimationFrame(loop);
      }
      runTimer = requestAnimationFrame(loop);

    } else {
      checkCount++;
      if (checkCount < 15) setTimeout(checkAndStart, 100);
      else forceLog("未获取到客户ID与公海池，请确认页面已加载出客户列表或先配置Token拉取公海池", "error");
    }
  }
  setTimeout(checkAndStart, 50);
}

function stopGrabbing() {
  panelState.isRunning = false;
  panelState.burstMode = false;
  panelState.silentMode = false;
  statusDot.classList.remove("running");
  statusDot.classList.remove("burst");

  if (runTimer) {
    cancelAnimationFrame(runTimer);
    runTimer = null;
  }

  startBtn.disabled = false;
  superBurstBtn.disabled = false;
  stopBtn.disabled = true;
  intervalInput.disabled = false;
  concurrencyInput.disabled = false;
  retryInput.disabled = false;
  burstConcInput.disabled = false;
  preLaunchInput.disabled = false;

  flushSilentLogs();
  forceLog("已停止抢单", "warn");
  window.postMessage({ source: "tongdao-lock-panel", type: "abort-all-requests" }, "*");
}

function handleLockSuccess() {
  if (panelState.lockSuccess) return;
  panelState.lockSuccess = true;
  forceLog("🎉 页面通道检测到锁定成功！自动停止爆发", "success");
  stopGrabbing();
}

// ========== 初始化 ==========
createUI();
startTimeScheduler();
window.postMessage({ source: "tongdao-lock-panel", type: "request-page-params" }, "*");
window.postMessage({ source: "tongdao-lock-panel", type: "request-pool-ids" }, "*");
