/* 星辉推演台 — a zero-build client for the local roco-arena engine.
   All battle outcomes come from the Python engine / API. This file only
   renders stored state, frames, events, dictionary and calculator results. */

"use strict";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[ch]));
const qs = (obj) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(obj || {})) {
    if (value !== null && value !== undefined && value !== "") params.set(key, value);
  }
  const text = params.toString();
  return text ? `?${text}` : "";
};
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const pad2 = (n) => String(n).padStart(2, "0");
const firstChar = (name) => ([...String(name || "?")][0] || "?");
const plain = (value) => String(value ?? "").replace(/<[^>]+>/g, "").trim();
const signed = (n) => `${Number(n) > 0 ? "+" : ""}${n}`;

const TYPE_COLORS = {
  普通: "#737b80", 草: "#4f8d48", 火: "#d65a3f", 水: "#397bb7", 光: "#b28d22",
  地: "#a1714c", 冰: "#4797aa", 龙: "#6655b4", 电: "#c29316", 毒: "#8850a2",
  虫: "#758a2f", 武: "#b04c43", 翼: "#5d78af", 萌: "#c56795", 幽: "#575c95",
  恶: "#6b5344", 机械: "#5f7981", 幻: "#9b61b3",
};
const CAT_ZH = { physical: "物攻", magic: "魔攻", status: "变化", defense: "防御" };
const STAT_LABELS = {
  hp: "HP", attack: "物攻", defense: "物防", special_attack: "魔攻",
  special_defense: "魔防", speed: "速度",
};
const STAGE_LABELS = { atk: "物理攻击", defense: "物理防御", spatk: "魔法攻击", spdef: "魔法防御", speed: "速度" };
const STATUS_ZH = { poison: "中毒", burn: "灼烧", freeze: "冻结", leech: "寄生", charge: "引电", lock: "禁止更换", cute: "萌化", stun: "眩晕" };
const AGENT_ZH = { model: "队伍模型", rule: "策略 AI（规则）", random: "随机 AI" };

const typeColor = (name) => TYPE_COLORS[name] || "#697b84";
const petImageUrl = (id) => state.images?.avatars?.[String(id)] || "";
function petAvatarHtml(id, name, tc = "#5f7981", cls = "") {
  const url = petImageUrl(id);
  return `<span class="pet-avatar ${cls} ${url ? "has-photo" : ""}" style="--tc:${tc}"><span class="pa-fallback">${esc(firstChar(name))}</span>${url ? `<img class="pet-avatar-img" src="${esc(url)}" alt="" loading="lazy">` : ""}</span>`;
}
const typeBadge = (name) => `<span class="type-badge" style="--tc:${typeColor(name)}">${esc(name)}</span>`;
const typeBadges = (names) => (names && names.length ? names.map(typeBadge).join("") : '<span class="muted tiny">无系别</span>');
const fmtDate = (iso) => {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso).slice(0, 16).replace("T", " ");
  const now = new Date();
  const parts = [
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
    String(date.getHours()).padStart(2, "0"),
    String(date.getMinutes()).padStart(2, "0"),
  ];
  return `${date.getFullYear() === now.getFullYear() ? "" : `${date.getFullYear()}-`}${parts[0]}-${parts[1]} ${parts[2]}:${parts[3]}`;
};

const state = {
  view: "home",
  routeToken: 0,
  overview: null,
  images: { avatars: {}, coverage: null },
  history: [],
  teams: [],
  teamsLoaded: false,
  battle: null,
  frame: 0,
  playing: false,
  playTimer: null,
  playDelay: 1700,
  arena: { mode: "6001", seed: 2026, teamA: null, teamB: null, agentPlayer: "model", agentOpponent: "rule", busy: false },
  dex: { meta: null, items: [], total: 0, q: "", element: null, scope: "player", req: 0, timer: null, loading: false },
  builderCatalog: null,
  wsMode: "library",
  wsSize: 3,
  wsBusy: false,
  wsNotice: null,
  builder: { name: "", size: 3, slots: [null, null, null], saving: false, openPicker: null },
  damage: { meta: null, cfg: null, movePool: null, petDetail: { attacker: null, defender: null }, result: null, error: null, seq: 0, wantAttacker: null, timer: null },
};

const VIEW_CHROME = {
  home: ["FIELD NOTES", "总览"],
  arena: ["MATCH SETUP", "推演台"],
  theater: ["PLAY-BY-PLAY", "推演战报"],
  teams: ["ROSTER WORKSHOP", "队伍工坊"],
  damage: ["DAMAGE WORKSHOP", "伤害工坊"],
  dex: ["SPECIMEN ARCHIVE", "精灵图鉴"],
};

function toast(message, isError = false) {
  const el = $("#toast");
  if (!el) return;
  el.textContent = message;
  el.className = `toast show${isError ? " error" : ""}`;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { el.className = "toast"; }, 2800);
}

async function copyToClipboard(text, visibleTextarea = null) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) { /* fall through to execCommand */ }
  try {
    const area = visibleTextarea || document.createElement("textarea");
    if (!visibleTextarea) {
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
    }
    area.focus();
    area.select();
    const copied = document.execCommand("copy");
    if (!visibleTextarea) area.remove();
    return copied;
  } catch (_) {
    return false;
  }
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch(path, { ...options, headers });
  } catch (error) {
    throw new Error("无法连接本地引擎，请确认服务仍在运行。");
  }
  if (response.status === 204) return null;
  let data = null;
  try { data = await response.json(); } catch (_) { data = null; }
  if (!response.ok) {
    let detail = data && data.detail;
    if (Array.isArray(detail)) detail = detail.map((item) => item.msg || JSON.stringify(item)).join("；");
    if (detail && typeof detail === "object") detail = JSON.stringify(detail);
    throw new Error(detail || `${response.status} ${response.statusText}`);
  }
  return data;
}

function setChrome(view) {
  const [en, zh] = VIEW_CHROME[view] || VIEW_CHROME.home;
  const enEl = $("#crumb-en");
  const zhEl = $("#crumb-zh");
  if (enEl) enEl.textContent = en;
  if (zhEl) zhEl.textContent = zh;
  document.title = `${zh} · 星辉推演台`;
  const active = view === "theater" ? "arena" : view;
  $$(".rail-nav a").forEach((a) => {
    const on = a.dataset.nav === active;
    a.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
}

function setDataPill() {
  const el = $("#data-version");
  if (!el || !state.overview) return;
  el.textContent = `数据快照 · ${state.overview.dataset.version}`;
}

function getArenaMode(modeId = state.arena.mode) {
  const modes = state.overview?.modes || [];
  return modes.find((m) => String(m.pvp_mode_id) === String(modeId)) || modes[0] || null;
}

function modeDisplayName(mode) {
  if (!mode) return "未知模式";
  if (String(mode.pvp_mode_id) === "1001") return "闪耀大赛 · 标准";
  if (String(mode.pvp_mode_id) === "5001") return "闪耀大赛 · 排位";
  return mode.name_zh || mode.pvp_mode_id;
}

function modeLabel(mode) {
  if (!mode) return "未知模式";
  return `${modeDisplayName(mode)} ${mode.team_num}v${mode.team_num}`;
}

function winnerPerson(winner) {
  if (winner === "player") return "我方";
  if (winner === "opponent") return "对手";
  return "无人";
}

function navigateTo(path) {
  const target = `#/${path}`;
  if (location.hash === target) handleRoute();
  else location.hash = target;
}

function stopPlayback() {
  clearInterval(state.playTimer);
  state.playTimer = null;
  state.playing = false;
}

/* ---------------------------------------------------------------------------
   Boot, routing and overview
   --------------------------------------------------------------------------- */

async function init() {
  bindGlobal();
  try {
    await loadOverview();
  } catch (error) {
    renderFatal(error);
    return;
  }
  window.addEventListener("hashchange", handleRoute);
  await handleRoute();
}

async function loadOverview() {
  const [overview, history, images] = await Promise.all([
    api("/api/spark/overview"),
    api("/api/spark/battles?limit=6"),
    api("/api/spark/images"),
  ]);
  state.overview = overview;
  state.history = history.battles || [];
  state.images = images || { avatars: {}, coverage: null };
  if (!overview.modes.some((m) => String(m.pvp_mode_id) === String(state.arena.mode))) {
    state.arena.mode = overview.modes[0]?.pvp_mode_id || "6001";
  }
  setDataPill();
}

async function refreshHistory() {
  try {
    const history = await api("/api/spark/battles?limit=6");
    state.history = history.battles || [];
  } catch (_) { /* a stale home strip is harmless */ }
}

function renderFatal(error) {
  const view = $("#view");
  view.innerHTML = `<div class="view-enter"><div class="empty-state" style="padding:58px 24px">
    <b>推演台还没有醒过来</b>
    <p>${esc(error.message || error)}</p>
    <button class="btn primary" id="boot-retry">重新连接</button>
  </div></div>`;
  const retry = $("#boot-retry");
  if (retry) retry.onclick = async () => {
    try { await loadOverview(); await handleRoute(); } catch (err) { renderFatal(err); }
  };
}

async function handleRoute() {
  stopPlayback();
  closeDrawer();
  closeModal();
  let raw = location.hash.replace(/^#\/?/, "");
  if (!raw) raw = "home";
  const slash = raw.indexOf("/");
  const view = slash >= 0 ? raw.slice(0, slash) : raw;
  const param = slash >= 0 ? decodeURIComponent(raw.slice(slash + 1)) : "";
  if (!Object.prototype.hasOwnProperty.call(VIEW_CHROME, view)) {
    navigateTo("home");
    return;
  }
  state.view = view;
  setChrome(view);
  const token = ++state.routeToken;
  const target = $("#view");

  if (view === "home") {
    window.scrollTo(0, 0);
    renderHome();
    return;
  }
  if (view === "arena") {
    window.scrollTo(0, 0);
    await showArena(token);
    return;
  }
  if (view === "theater") {
    if (!param) { navigateTo("arena"); return; }
    window.scrollTo(0, 0);
    await showTheater(param, token);
    return;
  }
  if (view === "teams") {
    window.scrollTo(0, 0);
    await showTeams(token);
    return;
  }
  if (view === "damage") {
    window.scrollTo(0, 0);
    await showDamage(token);
    return;
  }
  if (view === "dex") {
    window.scrollTo(0, 0);
    await showDex(token);
  }
}

/* ---------------------------------------------------------------------------
   Overview / home
   --------------------------------------------------------------------------- */

function renderHome() {
  const o = state.overview;
  const c = o.counts;
  const modes = o.modes || [];
  const featuredModes = modes.slice(0, 10);
  const recent = state.history.slice(0, 5);
  const countStats = [
    [c.pets, "只玩家精灵", "玩家口径 · 官方合法池", "PETBASE / legal"],
    [c.skills, "个可学技能", "全部在战斗引擎中可解析", "SKILL_CONF"],
    [c.features, "个玩家特性", "特性语义逐条接入引擎", "SKILL_CONF / passive"],
    [c.modes, "个官方 PVP 模式", "6v6 标准与 3v3 极速", "PVP_CONF"],
  ];
  const modeCards = featuredModes.map((m) => {
    const tag = String(m.pvp_mode_id) === "5001" ? "排位" : (m.desc || "").includes("随机") ? "随机" : "标准";
    return `<button class="mode-mini" data-mode-jump="${esc(m.pvp_mode_id)}" type="button">
      <div class="mm-top"><span>#${esc(m.pvp_mode_id)}</span><span class="mm-tag ${tag === "排位" ? "lime" : ""}">${esc(tag)} · ${m.team_num}v${m.team_num}</span></div>
      <h3>${esc(m.name_zh)}</h3>
      <div class="mm-foot"><div class="mm-rule">${esc(m.desc || "官方 PVP 规则集")}</div></div>
    </button>`;
  }).join("");

  const recentHtml = recent.length
    ? `<div class="recent-list">${recent.map(recentRow).join("")}</div>`
    : `<div class="empty-state"><b>这里还没有战报</b>选一个模式，让引擎先替你打一局。<br><br><a class="btn primary small" href="#/arena">去推演台 →</a></div>`;

  $("#view").innerHTML = `<div class="view-enter">
    <section class="hero">
      <div class="hero-copy">
        <div class="eyebrow">ROCCO KINGDOM: WORLD · PVP FIELD LAB</div>
        <h1><span>胜负，</span><span>先<span class="hero-hl">推演</span>一遍。</span></h1>
        <p class="lede">把每一次换人、读招与克制都放到牌桌上。用同一套官方数据驱动的战斗引擎，推演你的闪耀大赛，再把每一个回合拆开来看。</p>
        <div class="hero-actions">
          <a class="btn accent" href="#/arena">开始一场推演 <span aria-hidden="true">→</span></a>
          <a class="btn" href="#/teams">组建我的队伍</a>
        </div>
        <div class="hero-note">
          <span><i></i>同源引擎</span>
          <span><i></i>同 seed 可复现</span>
          <span><i></i>逐帧状态快照</span>
          <span><i></i>${esc(o.dataset.version)} 数据快照</span>
        </div>
      </div>

      <div class="hero-visual" aria-label="推演台概念图">
        <div class="hero-visual-top">
          <div class="hero-issue"><b>VOL. 01 / 2026</b>STARLIGHT SIMULATION<br>LOCAL EDITION</div>
          <div class="hero-arena-label">PVP · SINGLE CLIENT</div>
        </div>
        <div class="orbit o3"></div><div class="orbit o2"></div><div class="orbit o1"></div>
        <div class="hero-sigil"><span>星</span></div>
        <div class="hero-tag ht-a">PLAYER POOL<b>${c.pets} 只</b>可上阵的玩家精灵</div>
        <div class="hero-tag ht-b">MOVE LIBRARY<b>${c.skills} 技</b>可学习技能</div>
        <div class="hero-tag ht-c">OFFICIAL MODES<b>${c.modes} 种</b>6v6 与 3v3 规则</div>
        <div class="hero-visual-bottom">
          <div class="hero-turn-meta">
            <div><small>DATASET</small><b>${esc(o.dataset.version)}</b></div>
            <div><small>RULESET</small><b>config0_official</b></div>
            <div><small>STATE</small><b>${c.battles ? `${c.battles} 场已推演` : "READY"}</b></div>
          </div>
          <a class="hero-arrow" href="#/arena" aria-label="前往推演台">→</a>
        </div>
      </div>
    </section>

    <section class="stat-band" aria-label="数据规模">
      ${countStats.map(([n, label, detail, small], i) => `<div class="band-cell">
        <div class="band-top"><strong>${Number(n).toLocaleString("en-US")}</strong><span>0${i + 1} / ${esc(small)}</span></div>
        <div class="band-label"><b>${esc(label)}</b> · ${esc(detail)}</div>
      </div>`).join("")}
    </section>

    <div class="section-head">
      <div><h2>选一个赛场，<br>把规则交给引擎。</h2><p>10 个官方模式全部可开。点击任意模式，直接带着它进入推演台。</p></div>
      <a class="linkish" href="#/arena">查看全部模式 →</a>
    </div>
    <div class="mode-grid">${modeCards}</div>

    <div class="section-head">
      <div><h2>今天，从哪张牌桌开始？</h2><p>从结果回看过程，也可以从过程重新设计结果。</p></div>
    </div>
    <div class="bento">
      <a class="bento-tile dark bento-wide" href="#/arena">
        <div class="rings"></div>
        <div class="bt-top"><span>01 / THE MATCH TABLE</span><span class="bt-arrow">↗</span></div>
        <div><h3>让 AI 打一局，<br>你只负责看懂。</h3><p>选模式、选队伍、定 seed。规则 AI 与随机 AI 都能上场，余下的每一步都写进逐帧战报。</p></div>
      </a>
      <a class="bento-tile lime" href="#/teams">
        <div class="bt-top"><span>02 / ROSTER</span><span class="bt-arrow">↗</span></div>
        <div><h3>队伍工坊</h3><p>随机合法队不够顺手？从 ${c.pets} 只玩家精灵里，亲手排出一套 3v3 或 6v6 阵容。</p></div>
      </a>
      <a class="bento-tile" href="#/damage">
        <div class="bt-top"><span>03 / DAMAGE MODEL</span><span class="bt-arrow">↗</span></div>
        <div><h3>伤害工坊</h3><p>一次命中能打掉多少？同一套 DamageModel，把克制、本系、天气和浮动一次算清。</p></div>
      </a>
      <a class="bento-tile hot" href="#/dex">
        <div class="bt-top"><span>04 / ARCHIVE</span><span class="bt-arrow">↗</span></div>
        <div><h3>精灵图鉴</h3><p>${c.pets} 只玩家口径精灵的系别、种族面板、特性与可学技能，搜索即达。</p></div>
      </a>
      <a class="bento-tile" href="#/dex">
        <div class="bt-top"><span>KNOW YOUR FIELD</span><span class="bt-arrow">↗</span></div>
        <div><h3>先读数据，<br>再读对手。</h3><p>玩家池 ${c.pets} / 全表 ${c.pets_all.toLocaleString("en-US")} 形态。每一个数字都能追溯到官方配置字段。</p></div>
      </a>
    </div>

    <div class="section-head">
      <div><h2>最近战报</h2><p>推演记录保存在本地，转身回来还能接着复盘。</p></div>
      <a class="linkish" href="#/arena">再来一局 →</a>
    </div>
    ${recentHtml}
  </div>`;

  $$("[data-mode-jump]").forEach((button) => {
    button.onclick = async () => {
      await changeArenaMode(button.dataset.modeJump);
      navigateTo("arena");
    };
  });
}

function recentRow(item) {
  const win = item.winner === "player" ? "我方胜" : item.winner === "opponent" ? "对手胜" : "平局";
  const teamA = esc(item.team_a?.name || "我方队伍");
  const teamB = esc(item.team_b?.name || "对手队伍");
  return `<a class="recent-row" href="#/theater/${encodeURIComponent(item.battle_id)}">
    <span class="rr-id">${esc(item.battle_id.replace(/^b-/, "#"))}</span>
    <span class="rr-team">${teamA}</span>
    <span class="rr-team rr-loser">${teamB}</span>
    <span class="rr-meta">${esc(item.mode_name)} ${item.team_num}v${item.team_num} · ${esc(item.turns ?? "—")} 回合</span>
    <span class="rr-winner"><i class="winner-dot"></i><b>${win}</b></span>
    <span class="rr-arrow" aria-hidden="true">→</span>
  </a>`;
}

/* ---------------------------------------------------------------------------
   Arena — choose a mode, get two teams, run the engine
   --------------------------------------------------------------------------- */

async function loadTeams() {
  const data = await api("/api/spark/teams?limit=200");
  state.teams = data.teams || [];
  state.teamsLoaded = true;
  return state.teams;
}

async function ensureArenaTeams() {
  const mode = getArenaMode();
  if (!state.teamsLoaded) await loadTeams();
  const size = Number(mode.team_num);
  for (const side of ["A", "B"]) {
    const current = state.arena[`team${side}`];
    if (current && current.size === size) continue;
    // A missing side is generated *for the selected mode*.  Reusing an
    // arbitrary same-size library team could violate mode-specific rules
    // (leader bloodline / starters / random-skill modes), so library reuse
    // only happens through an explicit choice in the team dropdown.
    state.arena[`team${side}`] = null;
    await generateArenaTeam(side);
  }
}

async function generateArenaTeam(side, seed) {
  const mode = getArenaMode();
  const chosenSeed = Number.isFinite(seed) ? seed : Math.floor(Math.random() * 100000);
  const raw = await api("/api/teams/generate", {
    method: "POST",
    body: JSON.stringify({
      seed: chosenSeed, size: Number(mode.team_num), mode: String(mode.pvp_mode_id),
      name: side === "A" ? `我方·${mode.name_zh}` : `对手·${mode.name_zh}`,
    }),
  });
  await loadTeams();
  const team = state.teams.find((item) => item.team_id === raw.team_id);
  if (team) state.arena[`team${side}`] = team;
  return team;
}

async function changeArenaMode(modeId) {
  if (state.arena.busy) return;
  state.arena.mode = String(modeId);
  state.arena.teamA = null;
  state.arena.teamB = null;
  state.arena.busy = true;
  if (state.view === "arena") renderArena();
  try {
    await ensureArenaTeams();
    state.arena.busy = false;
    if (state.view === "arena") renderArena();
  } catch (error) {
    state.arena.busy = false;
    if (state.view === "arena") renderArena();
    toast(error.message, true);
  }
}

async function rerollArenaSide(side) {
  if (state.arena.busy) return;
  state.arena.busy = true;
  renderArena();
  try {
    await generateArenaTeam(side);
    state.arena.busy = false;
    renderArena();
    toast(side === "A" ? "我方阵容已重新抽取" : "对手阵容已重新抽取");
  } catch (error) {
    state.arena.busy = false;
    renderArena();
    toast(error.message, true);
  }
}

async function showArena(token) {
  const view = $("#view");
  view.innerHTML = `<div class="view-enter"><div class="skeleton"></div></div>`;
  try {
    await loadTeams();
    await ensureArenaTeams();
    if (token !== state.routeToken) return;
    state.arena.busy = false;
    renderArena();
    window.scrollTo(0, 0);
  } catch (error) {
    if (token !== state.routeToken) return;
    view.innerHTML = `<div class="view-enter"><div class="empty-state" style="padding:48px 22px">
      <b>推演台没有准备好</b><p>${esc(error.message)}</p>
      <button class="btn primary" id="arena-retry">再试一次</button>
    </div></div>`;
    const retry = $("#arena-retry");
    if (retry) retry.onclick = () => showArena(state.routeToken);
  }
}

function teamMemberRows(team) {
  return team.members.map((member, index) => {
    const els = member.elements || [];
    const moveNames = (member.moves || []).map((move) => {
      return `<span class="move-tag" style="--tc:${typeColor(move.element)}" title="${esc(move.desc || "")}">${esc(move.name)}</span>`;
    }).join("");
    const feature = member.feature ? `${member.feature.name}` : "无特性";
    return `<div class="member-row">
      ${petAvatarHtml(member.pet_id, member.name, typeColor(els[0]), "member-avatar")}
      <div class="member-main">
        <div class="member-line"><span>${esc(member.name)}</span>${els.map(typeBadge).join("")}<span class="member-feature">${esc(feature)}</span></div>
        <div class="member-moves">${moveNames}</div>
      </div>
      <div class="member-stat"><b>${member.max_hp} HP</b>速度 ${member.stats?.speed ?? "—"}<br>${esc(member.nature || "不计性格")}</div>
    </div>`;
  }).join("");
}

function teamPanel(team, side) {
  const isA = side === "A";
  const label = isA ? "我方" : "对手";
  const mode = getArenaMode();
  const sameSize = state.teams.filter((t) => t.size === Number(mode.team_num));
  const empty = `<div class="empty-state"><b>正在准备${label}阵容</b>正在从官方合法池生成一支符合「${esc(modeLabel(mode))}」的队伍…</div>`;
  if (!team) {
    return `<section class="panel team-panel ${isA ? "mine" : "opponent"}">
      <div class="team-kicker"><span class="side-tag ${isA ? "" : "opp"}">${isA ? "PLAYER A" : "PLAYER B"}</span><b>${label}</b></div>
      <h2 class="team-name">${isA ? "我方队伍" : "对手队伍"}</h2>
      ${empty}
    </section>`;
  }
  const options = sameSize.map((t) => `<option value="${esc(t.team_id)}" ${t.team_id === team.team_id ? "selected" : ""}>${esc(t.name)} · ${t.size}v${t.size}</option>`).join("");
  return `<section class="panel team-panel ${isA ? "mine" : "opponent"}">
    <div class="team-kicker"><span class="side-tag ${isA ? "" : "opp"}">${isA ? "PLAYER A" : "PLAYER B"}</span><b>${label} · ${esc(modeLabel(mode))}</b></div>
    <div class="team-name-row">
      <h2 class="team-name">${esc(team.name)}</h2>
      <div class="team-tools">
        <span class="team-size-chip">${team.size}V${team.size}</span>
        <button class="btn small" type="button" data-arena-reroll="${side}" ${state.arena.busy ? "disabled" : ""}>随机换队 ↻</button>
      </div>
    </div>
    <div class="team-select-wrap">
      <select class="select" id="arena-team-${side}" aria-label="为${label}选择已保存的队伍" ${state.arena.busy ? "disabled" : ""}>
        ${sameSize.length ? `<option value="">从队伍库替换…</option>${options}` : '<option value="">队伍库为空（请生成）</option>'}
      </select>
    </div>
    <div class="team-members">${teamMemberRows(team)}</div>
  </section>`;
}

function renderArena() {
  if (state.view !== "arena") return;
  const mode = getArenaMode();
  const modes = state.overview.modes || [];
  const pills = modes.map((m) => `<button class="mode-pill ${String(m.pvp_mode_id) === String(state.arena.mode) ? "on" : ""}" type="button" data-arena-mode="${esc(m.pvp_mode_id)}" ${state.arena.busy ? "disabled" : ""} title="${esc(m.desc || "")}">${esc(modeDisplayName(m))} · ${m.team_num}v${m.team_num}<em>#${esc(m.pvp_mode_id)}</em></button>`).join("");
  const a = state.arena.teamA;
  const b = state.arena.teamB;

  $("#view").innerHTML = `<div class="view-enter">
    <div class="page-head">
      <div>
        <div class="eyebrow">THE MATCH TABLE · SAME ENGINE AS PRODUCTION</div>
        <h1>把两边放上牌桌。</h1>
        <p class="lede">先定模式，再选队伍。推演结果不是硬编码的剧本——每一步都由本地引擎按规则向前走，同 seed 会得到同一局。</p>
      </div>
      <div class="page-head-actions">
        <a class="btn small" href="#/teams">去队伍工坊 →</a>
      </div>
    </div>

    <div class="arena-topline">
      <div class="mode-pills" aria-label="官方 PVP 模式">${pills}</div>
      <div class="chrome-note mono">MODE #${esc(mode.pvp_mode_id)} / ${esc(mode.team_num)}v${esc(mode.team_num)} / ${esc(mode.available_hp)} 魔力</div>
    </div>
    <div class="rules-line">
      <b>${esc(modeDisplayName(mode))}</b>
      <span>${esc(mode.desc || "官方 PVP 规则集")}</span>
      <span class="divider"></span><span>队伍 ${mode.team_num} 只</span>
      <span class="divider"></span><span>可用魔力 ${mode.available_hp}</span>
      <span class="divider"></span><span>最多 ${mode.max_round} 回合</span>
    </div>

    <div class="arena-grid" style="margin-top:17px">
      ${teamPanel(a, "A")}
      <div class="arena-center">
        <div class="duel-card panel flat">
          <div class="duel-mark">VS</div>
          <div class="duel-caption">规则 AI 双方代打<br>逐回合生成可回放战报</div>
        </div>
        <div class="panel flat match-settings">
          <div class="field">
            <label for="arena-seed">对局种子 / SEED</label>
            <div class="seed-action">
              <input class="input" id="arena-seed" type="number" min="0" step="1" value="${esc(state.arena.seed)}" ${state.arena.busy ? "disabled" : ""}>
              <button class="btn small icon-only" type="button" id="arena-roll-seed" title="随机更换种子" aria-label="随机更换种子" ${state.arena.busy ? "disabled" : ""}>↻</button>
            </div>
          </div>
          <div class="field">
            <label for="arena-agent-a">我方策略</label>
            <select class="select" id="arena-agent-a" ${state.arena.busy ? "disabled" : ""}>
              <option value="model" ${state.arena.agentPlayer === "model" ? "selected" : ""}>队伍模型（自动选精灵/出招）</option>
              <option value="rule" ${state.arena.agentPlayer === "rule" ? "selected" : ""}>策略 AI（规则）</option>
              <option value="random" ${state.arena.agentPlayer === "random" ? "selected" : ""}>随机 AI</option>
            </select>
          </div>
          <div class="field">
            <label for="arena-agent-b">对手策略</label>
            <select class="select" id="arena-agent-b" ${state.arena.busy ? "disabled" : ""}>
              <option value="model" ${state.arena.agentOpponent === "model" ? "selected" : ""}>队伍模型（自动选精灵/出招）</option>
              <option value="rule" ${state.arena.agentOpponent === "rule" ? "selected" : ""}>策略 AI（规则）</option>
              <option value="random" ${state.arena.agentOpponent === "random" ? "selected" : ""}>随机 AI</option>
            </select>
          </div>
        </div>
        <div class="panel flat arena-run-card">
          <button class="btn accent block" type="button" id="arena-start" ${state.arena.busy || !a || !b ? "disabled" : ""}>${state.arena.busy ? "排兵布阵中…" : "开始推演 →"}</button>
          <p>双方阵容会先经合法性校验，再由引擎跑完整场对局。</p>
        </div>
      </div>
      ${teamPanel(b, "B")}
    </div>

    <div class="inline-note" style="margin-top:16px">
      数据口径：玩家合法形态 + 官方技能池 · 规则来自 <code>config0_official</code> · 默认 60 级 / 5 星 / 官方 PVP 努力值口径。手动配队可在队伍工坊中完成。
    </div>
  </div>`;

  $$("[data-arena-mode]").forEach((button) => {
    button.onclick = () => changeArenaMode(button.dataset.arenaMode);
  });
  $$("[data-arena-reroll]").forEach((button) => {
    button.onclick = () => rerollArenaSide(button.dataset.arenaReroll);
  });
  ["A", "B"].forEach((side) => {
    const select = $(`#arena-team-${side}`);
    if (!select) return;
    select.onchange = () => {
      if (!select.value) return;
      const team = state.teams.find((t) => t.team_id === select.value);
      if (!team) return;
      state.arena[`team${side}`] = team;
      renderArena();
    };
  });
  const seed = $("#arena-seed");
  if (seed) seed.oninput = () => {
    const n = Number(seed.value);
    if (Number.isInteger(n) && n >= 0) state.arena.seed = n;
  };
  const roll = $("#arena-roll-seed");
  if (roll) roll.onclick = () => {
    state.arena.seed = Math.floor(Math.random() * 100000);
    const input = $("#arena-seed");
    if (input) input.value = state.arena.seed;
  };
  const agentA = $("#arena-agent-a");
  if (agentA) agentA.onchange = () => { state.arena.agentPlayer = agentA.value; };
  const agentB = $("#arena-agent-b");
  if (agentB) agentB.onchange = () => { state.arena.agentOpponent = agentB.value; };
  const start = $("#arena-start");
  if (start) start.onclick = startArenaBattle;
}

async function startArenaBattle() {
  if (state.arena.busy) return;
  const a = state.arena.teamA;
  const b = state.arena.teamB;
  const mode = getArenaMode();
  if (!a || !b || a.size !== Number(mode.team_num) || b.size !== Number(mode.team_num)) {
    toast("请先准备两支符合当前人数要求的队伍", true);
    return;
  }
  let seedValue = Number(state.arena.seed);
  if (!Number.isFinite(seedValue) || seedValue < 0) seedValue = 0;
  seedValue = Math.floor(seedValue);
  state.arena.seed = seedValue;
  state.arena.busy = true;
  renderArena();
  const button = $("#arena-start");
  if (button) {
    button.textContent = "正在排兵布阵…";
    setTimeout(() => { if (button.isConnected) button.textContent = "规则引擎推演中…"; }, 550);
  }
  try {
    const result = await api("/api/battles", {
      method: "POST",
      body: JSON.stringify({
        team_a: a.team_id, team_b: b.team_id, seed: seedValue,
        mode: String(mode.pvp_mode_id), agent_player: state.arena.agentPlayer,
        agent_opponent: state.arena.agentOpponent, capture_frames: true,
      }),
    });
    const detail = await api(`/api/spark/battles/${encodeURIComponent(result.battle_id)}`);
    await refreshHistory();
    state.battle = detail;
    state.frame = 0;
    state.arena.busy = false;
    navigateTo(`theater/${encodeURIComponent(result.battle_id)}`);
  } catch (error) {
    state.arena.busy = false;
    if (state.view === "arena") renderArena();
    toast(error.message, true);
  }
}

/* ---------------------------------------------------------------------------
   Theater — frame-accurate snapshots + readable event narration
   --------------------------------------------------------------------------- */

async function showTheater(battleId, token) {
  const view = $("#view");
  if (!state.battle || state.battle.battle_id !== battleId) {
    view.innerHTML = `<div class="view-enter"><div class="skeleton"></div></div>`;
    try {
      state.battle = await api(`/api/spark/battles/${encodeURIComponent(battleId)}`);
      state.frame = 0;
    } catch (error) {
      if (token !== state.routeToken) return;
      view.innerHTML = `<div class="view-enter"><div class="empty-state" style="padding:48px 22px">
        <b>战报没有找到</b><p>${esc(error.message)}</p>
        <a class="btn primary small" href="#/arena">回到推演台</a>
      </div></div>`;
      return;
    }
  }
  if (token !== state.routeToken) return;
  state.frame = clamp(state.frame, 0, Math.max(0, (state.battle.frames || []).length - 1));
  renderTheater();
  window.scrollTo(0, 0);
}

function battleContext(bd) {
  const idToName = {};
  const idToSide = {};
  for (const [sideId, key] of [["player", "a"], ["opponent", "b"]]) {
    for (const member of bd.teams[key].members || []) {
      idToName[member.id] = member.name;
      idToSide[member.id] = sideId;
    }
  }
  const moveNames = {};
  for (const key of ["a", "b"]) {
    for (const member of bd.teams[key].members || []) {
      for (const move of member.moves || []) moveNames[move.id] = move.name;
    }
  }
  for (const frame of bd.frames || []) {
    for (const side of Object.values(frame.sides || {})) {
      for (const member of side.team || []) {
        for (const move of member.moves || []) if (!moveNames[move.id]) moveNames[move.id] = move.name;
      }
    }
  }
  const sideLabel = (sideId) => sideId === "player" ? "我方" : sideId === "opponent" ? "对手" : "";
  const sideOpp = (sideId) => sideId === "player" ? "opponent" : "player";
  const nameOf = (id) => idToName[id] || String(id || "未知");
  const sideOf = (id) => idToSide[id] || null;
  const who = (id) => `<b>${esc(nameOf(id))}</b>`;
  const weatherName = (id) => (state.overview?.weathers || []).find((w) => w.id === String(id))?.name || (id ? String(id) : "无");
  return { idToName, idToSide, moveNames, sideLabel, sideOpp, nameOf, sideOf, who, weatherName };
}

function eventSide(e, p, ctx) {
  if (p.side === "player" || p.side === "opponent") return p.side;
  const id = p.target || p.instance_id || p.from || p.source;
  return ctx.sideOf(id);
}

function statusZh(id) { return STATUS_ZH[id] || id || "状态"; }

function narrateEvent(e, ctx) {
  const p = e.payload || e;
  const kind = e.kind || p.kind;
  const side = eventSide(e, p, ctx);
  const seq = e.seq;
  const aside = `<span class="event-aside">#${pad2(seq ?? 0)}</span>`;
  const sideClass = side ? `side-${side}` : "";
  const base = (icon, html, sub = "", tone = "") => ({
    icon, html, sub, tone, sideClass, aside,
  });
  switch (kind) {
    case "battle_start":
      return base("▶", "<b>推演开始</b> · 双方登场", "引擎完成开场初始化，状态机开始运转。");
    case "switch_in": {
      const reason = { voluntary: "主动换人", forced: "强制换人", initial: "初始登场", fainted: "力竭补位" }[p.reason] || p.reason || "";
      return base("↗", `${ctx.who(p.instance_id)} 登场`, reason ? `换入原因：${esc(reason)}` : "");
    }
    case "switch_out":
      return base("↘", `${ctx.who(p.instance_id)} 退场`, "场下待命，等待下一次换入。");
    case "move_used": {
      const name = p.name_zh || ctx.moveNames[p.move_id] || p.move_id;
      const target = p.target ? ` → ${ctx.who(p.target)}` : "";
      return base("◆", `${esc(ctx.sideLabel(p.side))} · 使用 <b>${esc(name)}</b>${target}`,
        `${p.segments > 1 ? `${p.segments} 段连击 · ` : ""}技能 ID ${esc(p.move_id)}`);
    }
    case "damage_dealt": {
      const mult = Number(p.type_mult ?? 1);
      const subParts = [`威力 ${p.power ?? "—"}`];
      if (mult !== 1) subParts.push(`属性倍率 ×${mult}`);
      if (Number(p.weather_mult ?? 1) !== 1) subParts.push(`天气 ×${p.weather_mult}`);
      if (p.segments > 1) subParts.push(`${p.segments} 段`);
      return {
        ...base("−", `对 ${ctx.who(p.target)} 造成 <b>${esc(p.amount)}</b> 点伤害`, subParts.join(" · "), mult > 1 ? "hot" : (mult < 1 ? "good" : "")),
        aside: `<span class="dmg-number">−${esc(p.amount)}</span>`,
      };
    }
    case "fixed_damage":
      return {
        ...base("−", `对 ${ctx.who(p.target)} 造成 <b>${esc(p.amount ?? p.damage ?? "?")}</b> 点固定伤害`, "固定伤害不受常规倍率影响。"),
        aside: `<span class="dmg-number">−${esc(p.amount ?? p.damage ?? "?")}</span>`,
      };
    case "faint":
      return {
        ...base("×", `${ctx.who(p.instance_id)} <b>力竭</b>`, "该精灵退出本场战斗。", "hot"),
        sideClass: side ? `side-${side}` : "side-opponent",
      };
    case "mp_lost":
      return base("◇", `${esc(ctx.sideLabel(p.side))} 失去 <b>${esc(p.amount)}</b> 点魔力`, `剩余魔力 ${esc(p.remaining)} 点。`, "hot");
    case "feature_trigger":
      return base("✦", `特性「${esc(p.feature_name || p.feature_id || "未知")}」触发`, p.hook ? `触发时点：${esc(p.hook)}` : "精灵特性在此时机生效。");
    case "buff_applied":
      return base("+", `${ctx.who(p.target)} 获得「${esc(p.name || p.buff_id)}」`, `层数 ×${esc(p.stacks ?? 1)}${p.remaining_turns ? ` · 持续 ${p.remaining_turns} 回合` : ""}`);
    case "stat_changed": {
      const val = Number(p.delta ?? 0);
      const label = p.attr_zh || STAGE_LABELS[p.stat] || p.stat || "能力";
      return base("↑", `${ctx.who(p.target)} <b>${esc(label)}</b> ${signed(val)} 级`, p.levels ? `判定值 ${p.levels}` : "", val < 0 ? "hot" : "");
    }
    case "status_ticked":
      return {
        ...base("!", `${ctx.who(p.target || p.side)} 受到「${esc(statusZh(p.status))}」伤害 <b>${esc(p.amount ?? 0)}</b>`, "状态伤害在此时点结算。", "hot"),
        aside: `<span class="dmg-number">−${esc(p.amount ?? 0)}</span>`,
      };
    case "status_synced":
    case "status_applied":
      return base("!", `${ctx.who(p.target)} 陷入「${esc(statusZh(p.status))}」`, `层数 ×${esc(p.stacks ?? p.delta ?? 1)}`, "hot");
    case "action_skipped":
      return base("∅", `${esc(ctx.sideLabel(p.side))} 本次行动被跳过`, `引擎记录原因：${esc(p.reason || "—")}`);
    case "forced_switch_pending":
      return base("↻", `${esc(ctx.sideLabel(p.side))} 需要派出下一只精灵`, p.alive_slots ? `可用位置：${p.alive_slots.join(" / ")}` : "");
    case "heal":
      return base("+", `${ctx.who(p.target)} 回复 <b>${esc(p.amount ?? 0)}</b> 点生命`, p.source ? `来源：${esc(p.source)}` : "生命值回复。", "good");
    case "energy_gained":
      return base("E", `${ctx.who(p.target)} 获得 <b>${esc(p.amount ?? 0)}</b> 点能量`, "", "good");
    case "energy_lost":
      return base("E", `${ctx.who(p.target || p.side)} 失去 <b>${esc(p.amount ?? p.lost ?? 0)}</b> 点能量`, "", "hot");
    case "energy_stolen":
      return base("E", `从 ${ctx.who(p.from || p.target)} 偷取 <b>${esc(p.amount ?? p.gained ?? p.lost ?? 0)}</b> 点能量`, "", "good");
    case "weather_set":
      return base("☼", `天气变为 <b>${esc(ctx.weatherName(p.weather))}</b>`, p.remaining_turns ? `预计持续 ${p.remaining_turns} 回合` : "");
    case "magic_used":
      return base("✦", `${esc(ctx.sideLabel(p.side))} 使用玩家魔法 <b>${esc(p.name_zh || p.name || p.magic_id)}</b>`, "玩家魔法在此时点结算。");
    case "gather":
      return base("E", `${esc(ctx.sideLabel(p.side))} · <b>聚能（充能）</b>`,
        `本回合行动：聚能，能量 +${esc(p.amount ?? 0)}。聚能占用本回合行动，不是空过。`, "good");
    case "agent_error":
      return base("!", `<b>${esc(ctx.sideLabel(p.side))} AI 决策异常，已使用兜底动作</b>`, esc(p.error || ""), "hot");
    case "battle_end": {
      const w = p.winner;
      return base("★", `<b>推演结束</b> · ${w ? `${esc(winnerPerson(w))}获胜` : "双方平局"}`, "逐帧快照已封存，可继续回看任意一步。", "good");
    }
    default:
      return null;
  }
}

function eventListHtml(events, ctx) {
  const major = [];
  const raw = [];
  for (const event of events) {
    const narrated = narrateEvent(event, ctx);
    if (narrated) major.push({ event, narrated }); else raw.push(event);
  }
  const majorHtml = major.map(({ narrated }) => `<article class="event-item ${narrated.sideClass} ${narrated.tone ? `tone-${narrated.tone}` : ""}">
    <span class="event-icon" aria-hidden="true">${narrated.icon}</span>
    <div class="event-body">${narrated.html}${narrated.sub ? `<div class="event-sub">${narrated.sub}</div>` : ""}</div>
    ${narrated.aside || ""}
  </article>`).join("");
  const rawHtml = raw.length ? `<details class="raw-events"><summary>展开 ${raw.length} 条引擎机制记录</summary><ul>${raw.map((event) => {
    const payload = event.payload || event;
    return `<li>#${pad2(event.seq ?? 0)} ${esc(event.kind)} · ${esc(JSON.stringify(payload).slice(0, 260))}</li>`;
  }).join("")}</ul></details>` : "";
  if (!majorHtml && !rawHtml) return `<div class="empty-state"><b>这一步没有新事件</b>状态快照保持不变。</div>`;
  return `${majorHtml || '<p class="muted tiny">本步只有引擎内部机制记录，展开下方可查看。</p>'}${rawHtml}`;
}

function frameEvents(bd, frame) {
  if (!frame) return [];
  return bd.events.filter((e) => Number(e.seq) >= Number(frame.event_from ?? 0) && Number(e.seq) < Number(frame.event_to ?? 0));
}

function frameTurn(frame, bd) {
  // A snapshot is taken after state.turn has already advanced. For display,
  // label it with the turn of the events it actually contains (forced-switch
  // snapshots stay on the same turn, so do not just subtract 1).
  const turns = frameEvents(bd, frame)
    .map((e) => Number((e.payload || e).turn ?? e.turn))
    .filter((n) => Number.isFinite(n) && n > 0);
  return turns.length ? Math.max(...turns) : (Number(frame.turn) || 1);
}

function frameSummary(frame, bd, ctx) {
  if (frame.index === 0) return "开场读盘";
  if (frame.finished) return "终局结算";
  const evs = frameEvents(bd, frame);
  const used = evs.find((e) => e.kind === "move_used");
  if (used) {
    const p = used.payload || used;
    const dmg = evs.find((e) => e.kind === "damage_dealt" && (e.payload || e).side === p.side);
    return `${p.name_zh || ctx.moveNames[p.move_id] || "技能"}${dmg ? ` · −${(dmg.payload || dmg).amount}` : ""}`;
  }
  const switched = evs.find((e) => e.kind === "switch_in");
  if (switched) return `${ctx.nameOf((switched.payload || switched).instance_id)} 登场`;
  const ended = evs.find((e) => e.kind === "battle_end");
  if (ended) return "推演结束";
  return `第 ${frameTurn(frame, bd)} 回合 · 状态变化`;
}

function lifePips(current, max, side) {
  const total = Math.max(0, Number(max) || 0);
  const cur = Number(current) || 0;
  let html = "";
  for (let i = 0; i < total; i += 1) html += `<i class="${i < cur ? "" : "off"}"></i>`;
  return `<span class="life-pips ${side === "opponent" ? "opp" : ""}" aria-label="剩余 ${cur}/${total} 魔力">${html}</span>`;
}

function activeFighter(sideId, frame, bd, ctx, usedMoves) {
  const teamKey = sideId === "player" ? "a" : "b";
  const team = bd.teams[teamKey];
  const side = frame.sides?.[sideId];
  if (!side) return `<div class="fighter-card ${sideId === "opponent" ? "opp" : ""}"><div class="empty-state">无状态</div></div>`;
  const sm = side.team.find((m) => m.active) || side.team.find((m) => !m.fainted) || side.team[0];
  const dm = team.members.find((m) => m.id === sm.id) || team.members[0] || {};
  const elements = dm.elements || [];
  const tc = typeColor(elements[0] || "普通");
  const hpPct = sm.max_hp ? clamp((sm.hp / sm.max_hp) * 100, 0, 100) : 0;
  const low = hpPct <= 30;
  const stages = Object.entries(sm.stages || {}).filter(([, value]) => Number(value) !== 0).map(([key, value]) => {
    return `<span class="stage-tag">${STAGE_LABELS[key] || key} ${signed(Math.round(Number(value) * 100))}%</span>`;
  }).join("");
  const statuses = Object.entries(sm.statuses || {}).filter(([, value]) => Number(value) > 0).map(([key, value]) => {
    return `<span class="status-tag">${esc(statusZh(key))}${Number(value) > 1 ? ` ×${value}` : ""}</span>`;
  }).join("");
  const maxPips = Math.max(Number(sm.max_energy) || 10, Math.min(Number(sm.energy) || 0, 14));
  let pips = "";
  for (let i = 0; i < maxPips; i += 1) pips += `<i class="${i < (sm.energy || 0) ? "on" : ""}"></i>`;
  const moves = (dm.moves || []).map((move) => {
    const used = usedMoves.has(`${sideId}:${move.id}`);
    return `<div class="active-move ${used ? "used" : ""}" title="${esc(move.desc || "")}">
      <span class="type-dot" style="--tc:${typeColor(move.element)}"></span>
      <span class="am-name">${esc(move.name)}</span>
      <span class="am-cost">${CAT_ZH[move.category] || ""} · ${move.power || "—"} · ${move.cost}能</span>
    </div>`;
  }).join("");
  const featureText = dm.feature ? `<b>${esc(dm.feature.name)}</b> · ${esc(dm.feature.desc || "")}` : "无特性资料";
  return `<section class="fighter-card ${sideId === "opponent" ? "opp" : ""} ${sm.fainted ? "is-fainted" : ""}" aria-label="${esc(dm.name)} 当前状态">
    <div class="fighter-topline ${sideId === "opponent" ? "opp" : ""}"><span>${sideId === "player" ? "PLAYER ACTIVE" : "RIVAL ACTIVE"}</span><b>${sm.fainted ? "FAINTED" : "ON FIELD"}</b></div>
    <div class="fighter-id">
      ${petAvatarHtml(dm.pet_id || sm.pet_id, dm.name || sm.name, tc, "fighter-avatar")}
      <div class="fighter-name">
        <h3>${esc(dm.name)}</h3>
        <div class="type-row">${typeBadges(elements)}</div>
      </div>
    </div>
    <div class="fighter-feature">${featureText}</div>
    <div class="hp-row"><span>生命 / HP</span><b>${sm.hp} / ${sm.max_hp}</b></div>
    <div class="hp-track ${low ? "low" : ""} ${sideId === "opponent" ? "opp" : ""}"><i style="width:${hpPct.toFixed(1)}%"></i></div>
    <div class="energy-row"><span>能量</span><div class="energy-pips">${pips}</div><b>${sm.energy} / ${sm.max_energy}</b></div>
    ${(statuses || stages) ? `<div class="status-row">${statuses}${stages}</div>` : ""}
    <div class="active-moves">${moves}</div>
  </section>`;
}

function benchSide(sideId, frame, bd, ctx) {
  const team = bd.teams[sideId === "player" ? "a" : "b"];
  const side = frame.sides?.[sideId];
  const members = (side?.team || []).map((sm, index) => {
    const dm = team.members.find((m) => m.id === sm.id) || {};
    const pct = sm.max_hp ? clamp((sm.hp / sm.max_hp) * 100, 0, 100) : 0;
    return `<div class="bench-card ${sideId === "opponent" ? "opp" : ""} ${sm.active ? "active" : ""} ${sm.fainted ? "fainted" : ""}" title="${esc(dm.name || sm.name)} · ${sm.hp}/${sm.max_hp} HP">
      <div class="bench-name">${petAvatarHtml(dm.pet_id || sm.pet_id, dm.name || sm.name || "—", typeColor((dm.elements || [])[0]), "bench-avatar")}${esc(dm.name || sm.name || "—")}</div>
      <div class="bench-hp"><i style="width:${pct.toFixed(1)}%"></i></div>
      <div class="bench-meta"><span>${sm.hp}/${sm.max_hp}</span><span>${sm.fainted ? "力竭" : `E${sm.energy}`}</span></div>
    </div>`;
  }).join("");
  return `<div class="bench-grid">${members}</div>`;
}

function scoreboard(bd, frame) {
  const a = frame.sides?.player || { available_hp: 0 };
  const b = frame.sides?.opponent || { available_hp: 0 };
  const max = Number(getArenaMode(bd.mode_id)?.available_hp) || 4;
  return `<div class="panel scoreboard">
    <div class="score-side">
      ${lifePips(a.available_hp, max, "player")}
      <div><b>${esc(bd.teams.a.name)}</b><small>我方 · 可用魔力 ${a.available_hp}</small></div>
    </div>
    <div class="score-nums" aria-label="当前魔力比分"><span class="${a.available_hp > b.available_hp ? "lead" : ""}">${a.available_hp}</span><em>:</em><span class="${b.available_hp > a.available_hp ? "lead" : ""}">${b.available_hp}</span></div>
    <div class="score-side right">
      ${lifePips(b.available_hp, max, "opponent")}
      <div><b>${esc(bd.teams.b.name)}</b><small>对手 · 可用魔力 ${b.available_hp}</small></div>
    </div>
  </div>`;
}

function renderTheater() {
  const bd = state.battle;
  if (!bd) return;
  const view = $("#view");
  if (!bd.frames || !bd.frames.length) {
    renderTheaterFallback(bd);
    return;
  }
  const frames = bd.frames;
  state.frame = clamp(state.frame, 0, frames.length - 1);
  const frame = frames[state.frame];
  const ctx = battleContext(bd);
  const events = frameEvents(bd, frame);
  const usedMoves = new Set(events.filter((e) => e.kind === "move_used").map((e) => {
    const p = e.payload || e;
    return `${p.side}:${p.move_id}`;
  }));
  const final = Boolean(frame.finished || state.frame === frames.length - 1);
  const mode = getArenaMode(bd.mode_id) || bd.mode || {};
  const shownTurn = frameTurn(frame, bd);
  const headline = frame.index === 0 ? "开场，先读阵。" : (final ? "终局，胜负已分。" : `第 ${pad2(shownTurn)} 回合，读招。`);
  const field = frame.field || {};
  const weather = ctx.weatherName(field.weather);
  const envs = (field.environments || []).map((x) => String(x).replace(/^battle_rule:/, "")).filter(Boolean);
  const phase = frame.index === 0 ? "OPENING · 开场读盘" : (final ? "FINAL · 推演结束" : `TURN ${pad2(shownTurn)} · 行动结算`);
  const centerHtml = activeFighter("player", frame, bd, ctx, usedMoves);
  const oppHtml = activeFighter("opponent", frame, bd, ctx, usedMoves);
  const fieldChips = `<span class="board-field-chip">天气 <b>${esc(weather)}</b>${field.weather_turns ? ` · ${field.weather_turns} 回合` : ""}</span>${envs.length ? envs.map((e) => `<span class="board-field-chip">场地 <b>${esc(e)}</b></span>`).join("") : ""}`;
  const winner = frame.winner ?? bd.winner;
  const finalBanner = final ? `<div class="final-banner">
    <div><h3>${winner === "player" ? "我方拿下这一局。" : winner === "opponent" ? "对手赢下这一局。" : "这一局，平分秋色。"}</h3>
      <small>${esc(modeLabel(mode))} · seed ${esc(bd.seed)} · 第 ${esc(shownTurn)} 回合结束</small></div>
    <div class="fb-side">${esc(winner === "player" ? bd.teams.a.name : winner === "opponent" ? bd.teams.b.name : "DRAW")}</div>
  </div>` : "";
  const timeline = frames.map((item, index) => `<button type="button" class="timeline-item ${index === state.frame ? "on" : ""}" data-frame="${index}" aria-current="${index === state.frame ? "true" : "false"}">
    <span class="t-no">${item.index === 0 ? "00" : pad2(item.index)}</span>
    <b>${esc(frameSummary(item, bd, ctx))}</b>
    <small>${item.finished ? "终局" : `第 ${frameTurn(item, bd)} 回合`} · ${item.event_from === item.event_to ? "无新事件" : `${item.event_to - item.event_from} 条记录`}</small>
  </button>`).join("");
  const stateHash = bd.result?.state_hash ? String(bd.result.state_hash).slice(0, 12) : "—";
  const agents = bd.result?.agents;

  view.innerHTML = `<div class="view-enter">
    <div class="theater-head">
      <div>
        <div class="eyebrow">REPLAY THEATRE · ${esc(modeLabel(mode))}</div>
        <h1>${headline}</h1>
        <div class="theater-head-meta">
          <span>${esc(modeLabel(mode))} · #${esc(mode.pvp_mode_id || bd.mode_id)}</span><span>·</span>
          <span>seed ${esc(bd.seed)}</span><span>·</span>
          <span>${agents ? `${esc(AGENT_ZH[agents.player] || agents.player)} vs ${esc(AGENT_ZH[agents.opponent] || agents.opponent)}` : "规则引擎推演"}</span>
          <code title="引擎 state_hash：${esc(bd.result?.state_hash || "")}">${esc(stateHash)}</code>
        </div>
      </div>
      <div class="page-head-actions">
        <a class="btn small" href="#/arena">← 调整阵容</a>
        <button class="btn small" type="button" id="th-export">导出战报 JSON</button>
      </div>
    </div>

    <div class="theater-layout">
      <div class="theater-main">
        ${scoreboard(bd, frame)}
        ${finalBanner}
        <section class="panel turn-board">
          <div class="board-head">
            <div class="board-phase"><i></i>${phase}</div>
            <div class="board-head-meta">${fieldChips}</div>
          </div>
          <div class="board-grid">
            ${centerHtml}
            <div class="board-vs">
              <div class="round-badge"><small>ROUND</small><b>${pad2(shownTurn)}</b></div>
              <div class="vs-line"></div>
              <div class="vs-weather">天气<b>${esc(weather)}</b>${field.weather_turns ? `剩余 ${esc(field.weather_turns)} 回合` : "无持续效果"}</div>
              <div class="vs-line"></div>
              <div class="vs-dot"></div>
            </div>
            ${oppHtml}
          </div>
        </section>

        <section class="panel bench-wrap">
          <div class="bench-title"><b>场下待命的每一位，也是这一局。</b><span>替补席 · 每帧真实 HP / 能量</span></div>
          <div class="bench-side">
            ${benchSide("player", frame, bd, ctx)}
            <div class="bench-middle"><span>VS</span></div>
            ${benchSide("opponent", frame, bd, ctx)}
          </div>
        </section>

        <div class="step-controls" role="group" aria-label="战报播放控制">
          <div class="step-buttons">
            <button class="btn icon-btn" type="button" id="th-first" title="跳到开场" aria-label="跳到开场">⇤</button>
            <button class="btn" type="button" id="th-prev">← 上一步</button>
            <button class="btn" type="button" id="th-play">${state.playing ? "Ⅱ 暂停" : "▶ 自动播放"}</button>
            <button class="btn" type="button" id="th-next">下一步 →</button>
            <button class="btn icon-btn" type="button" id="th-last" title="跳到终局" aria-label="跳到终局">⇥</button>
          </div>
          <div class="step-status">
            <span>第 <b>${state.frame + 1}</b> / ${frames.length} 步</span>
            <div class="step-progress"><i style="width:${((state.frame + 1) / frames.length * 100).toFixed(1)}%"></i></div>
            <button class="speed-btn" type="button" id="th-speed" title="切换自动播放速度">${state.playDelay === 1700 ? "1×" : "2×"}</button>
          </div>
        </div>

        <section class="panel feed-panel">
          <div class="feed-head">
            <div><h3>这一步，发生了什么</h3><small>第 ${state.frame + 1} 帧 · 第 ${shownTurn} 回合 · ${events.length} 条原始事件</small></div>
            <span class="team-size-chip">引擎事件转述</span>
          </div>
          <div class="event-feed">${eventListHtml(events, ctx)}</div>
        </section>
      </div>

      <aside class="theater-side">
        <section class="panel timeline-panel">
          <h3>战报时间线 <span class="muted tiny">(${frames.length} 步)</span></h3>
          <div class="timeline-list" aria-label="战报步骤">${timeline}</div>
        </section>
        <div class="side-tools">
          <button class="btn small" type="button" id="th-arena">回推演台</button>
          <button class="btn small" type="button" id="th-last2">看终局</button>
        </div>
        <div class="panel flat theater-note"><b>逐帧快照，不是事后猜的。</b>每个帧在引擎推进时即时捕获，包含双方 HP、能量、能力等级、状态与可用魔力。左侧事件来自同一次运行。</div>
      </aside>
    </div>
  </div>`;

  bindTheater();
}

function renderTheaterFallback(bd) {
  const ctx = battleContext(bd);
  const mode = getArenaMode(bd.mode_id) || bd.mode || {};
  $("#view").innerHTML = `<div class="view-enter">
    <div class="theater-head"><div><div class="eyebrow">REPLAY THEATRE · ${esc(modeLabel(mode))}</div><h1>这一局，只剩事件。</h1>
      <div class="theater-head-meta"><span>seed ${esc(bd.seed)}</span><span>·</span><span>${esc(bd.events.length)} 条记录</span></div></div>
      <div class="page-head-actions"><a class="btn small" href="#/arena">← 调整阵容</a></div></div>
    <div class="theater-layout"><div class="theater-main">
      <div class="inline-note">这场战报创建于逐帧快照功能上线之前，所以没有保存每一帧的数值面板。下面仍是引擎同次运行产生的完整事件记录；新推演都会生成逐帧战报。</div>
      <section class="panel feed-panel"><div class="feed-head"><div><h3>完整事件记录</h3><small>${esc(bd.events.length)} 条原始事件</small></div></div>
        <div class="event-feed">${eventListHtml(bd.events, ctx)}</div></section>
    </div><aside class="theater-side"><div class="panel flat theater-note"><b>旧战报</b>可以阅读每个机制事件，但无法回放精确 HP 与能量。回到推演台再开一局，就能得到新的逐帧战报。</div></aside></div>
  </div>`;
  bindTheaterCommon(bd);
}

function bindTheaterCommon(bd) {
  const exp = $("#th-export");
  if (exp) exp.onclick = exportBattleJson;
  const again = $("#th-arena");
  if (again) again.onclick = () => {
    state.arena.mode = bd.mode_id;
    state.arena.seed = Number(bd.seed) || 0;
    state.arena.teamA = bd.teams.a;
    state.arena.teamB = bd.teams.b;
    if (bd.result?.agents) {
      state.arena.agentPlayer = bd.result.agents.player;
      state.arena.agentOpponent = bd.result.agents.opponent;
    }
    state.arena.busy = false;
    navigateTo("arena");
  };
}

function bindTheater() {
  const bd = state.battle;
  bindTheaterCommon(bd);
  const frames = bd.frames || [];
  const last = frames.length - 1;
  const go = (index) => { stopPlayback(); state.frame = clamp(index, 0, last); renderTheater(); };
  const first = $("#th-first"); if (first) first.onclick = () => go(0);
  const prev = $("#th-prev"); if (prev) prev.onclick = () => go(state.frame - 1);
  const next = $("#th-next"); if (next) next.onclick = () => go(state.frame + 1);
  const lastBtn = $("#th-last"); if (lastBtn) lastBtn.onclick = () => go(last);
  const last2 = $("#th-last2"); if (last2) last2.onclick = () => go(last);
  const play = $("#th-play"); if (play) play.onclick = togglePlayback;
  const speed = $("#th-speed"); if (speed) speed.onclick = () => {
    state.playDelay = state.playDelay === 1700 ? 800 : 1700;
    if (state.playing) {
      clearInterval(state.playTimer);
      state.playTimer = setInterval(playbackTick, state.playDelay);
    }
    renderTheater();
  };
  $$("[data-frame]").forEach((button) => { button.onclick = () => go(Number(button.dataset.frame)); });
  const panel = $(".timeline-panel");
  const active = $(".timeline-item.on");
  if (panel && active) {
    const target = active.offsetTop - panel.clientHeight / 2 + active.offsetHeight / 2;
    panel.scrollTop = Math.max(0, target);
  }
}

function playbackTick() {
  if (state.view !== "theater" || !state.battle?.frames?.length) { stopPlayback(); return; }
  const last = state.battle.frames.length - 1;
  if (state.frame >= last) { stopPlayback(); renderTheater(); return; }
  state.frame += 1;
  if (state.frame >= last) stopPlayback();
  renderTheater();
}

function togglePlayback() {
  if (!state.battle?.frames?.length) return;
  if (state.playing) { stopPlayback(); renderTheater(); return; }
  const last = state.battle.frames.length - 1;
  if (state.frame >= last) state.frame = 0;
  state.playing = true;
  clearInterval(state.playTimer);
  state.playTimer = setInterval(playbackTick, state.playDelay);
  renderTheater();
}

function stepFrame(delta) {
  if (state.view !== "theater" || !state.battle?.frames?.length) return;
  stopPlayback();
  const last = state.battle.frames.length - 1;
  state.frame = clamp(state.frame + delta, 0, last);
  renderTheater();
}

function exportBattleJson() {
  if (!state.battle) return;
  const blob = new Blob([JSON.stringify(state.battle, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `spark-${state.battle.battle_id}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("战报 JSON 已导出");
}

/* ---------------------------------------------------------------------------
   Roster workshop
   --------------------------------------------------------------------------- */

function builderSlotEmpty() {
  return state.builder.slots.map(() => null);
}

function startBuilder(size = state.wsSize) {
  state.wsMode = "builder";
  state.wsNotice = null;
  state.builder = { name: "", size, slots: Array.from({ length: size }, () => null), saving: false, openPicker: null };
  renderTeams();
}

function resetBuilderState(size) {
  state.builder.size = size;
  const old = state.builder.slots;
  const next = Array.from({ length: size }, (_, i) => old[i] || null);
  state.builder.slots = next;
  state.builder.openPicker = null;
}

async function showTeams(token) {
  const view = $("#view");
  view.innerHTML = `<div class="view-enter"><div class="skeleton"></div></div>`;
  try {
    const [, catalog] = await Promise.all([
      loadTeams(),
      state.builderCatalog ? Promise.resolve(state.builderCatalog) : api("/api/spark/builder/catalog"),
    ]);
    state.builderCatalog = catalog;
    if (token !== state.routeToken) return;
    renderTeams();
  } catch (error) {
    if (token !== state.routeToken) return;
    view.innerHTML = `<div class="view-enter"><div class="empty-state" style="padding:48px 22px"><b>队伍工坊没有打开</b><p>${esc(error.message)}</p></div></div>`;
  }
}

function rosterHead() {
  return `<div class="page-head">
    <div>
      <div class="eyebrow">ROSTER WORKSHOP · BUILD WITH THE LEGAL POOL</div>
      <h1>把想法，排成一支队。</h1>
      <p class="lede">队伍库里的每一支队伍都能直接载入推演台。也可以从 ${state.builderCatalog?.total || 340} 只可手动配队形态里挑精灵、配四个技能，让引擎替你检查合法性。</p>
    </div>
    <div class="page-head-actions"><a class="btn small" href="#/arena">去推演台 →</a></div>
  </div>`;
}

function teamCard(team) {
  const members = (team.members || []).map((m, i) => {
    const els = (m.elements || []).map(typeBadge).join("");
    return `<div class="member-chip">${petAvatarHtml(m.pet_id, m.name, typeColor((m.elements || [])[0]), "mc-avatar")}${els}<span class="mc-name">${esc(m.name)}</span><span class="mc-feature">${esc(m.feature?.name || "—")}</span></div>`;
  }).join("");
  const hint = team.rules?.seed !== undefined ? `seed ${team.rules.seed}` : "手工配队";
  return `<article class="panel flat team-card">
    <div class="team-card-top">
      <div><h3>${esc(team.name)}</h3><div class="team-card-sub">${team.size} 只精灵 · ${esc(hint)} · ${fmtDate(team.created_at)}</div></div>
      <span class="team-size-chip">${team.size}V${team.size}</span>
    </div>
    <div class="member-chips">${members || '<span class="muted tiny">暂无成员</span>'}</div>
    <div class="team-card-actions">
      <button class="btn primary small" type="button" data-team-load="${esc(team.team_id)}">载入推演</button>
      <button class="btn small" type="button" data-team-share="${esc(team.team_id)}">分享码</button>
      <button class="btn small" type="button" data-team-edit="${esc(team.team_id)}">复制编辑</button>
      <button class="btn small danger-link" type="button" data-team-delete="${esc(team.team_id)}">删除</button>
    </div>
  </article>`;
}

function renderRosterLibrary() {
  const teams = state.teams || [];
  const empty = `<div class="empty-state" style="grid-column:1/-1;padding:52px 22px">
    <b>队伍库还是空的</b>先随机生成一支，或者亲手配一支自己的队伍。
  </div>`;
  return `${rosterHead()}
    ${state.wsNotice ? `<div class="inline-note" style="margin-bottom:14px">✦ ${esc(state.wsNotice)}</div>` : ""}
    <div class="roster-toolbar">
      <div class="roster-toolbar-left">
        <span class="tiny muted">随机生成人数</span>
        <div class="seg" role="group" aria-label="随机生成人数">
          <button type="button" class="${state.wsSize === 3 ? "on" : ""}" data-roster-size="3">3v3</button>
          <button type="button" class="${state.wsSize === 6 ? "on" : ""}" data-roster-size="6">6v6</button>
        </div>
      </div>
      <div class="roster-toolbar-right">
        <button class="btn small" type="button" id="roster-import">↓ 导入分享码</button>
        <button class="btn small" type="button" id="roster-generate" ${state.wsBusy ? "disabled" : ""}>${state.wsBusy ? "生成中…" : "随机生成一队 ↻"}</button>
        <button class="btn primary small" type="button" id="roster-new">＋ 新建自定义队伍</button>
      </div>
    </div>
    <div class="team-grid">${teams.length ? teams.map(teamCard).join("") : empty}</div>
    <div class="inline-note" style="margin-top:16px">可手动配队形态 ${state.builderCatalog?.total || 0} 只。其余玩家形态仍可在精灵图鉴查看，并通过随机队伍生成器进入对局。手动配队会固定 60 级、5 星、无血脉能力与默认官方 PVP 努力值口径，以保证规则一致。</div>`;
}

function builderSlotHtml(slot, index) {
  if (!slot) {
    return `<button class="slot-empty" type="button" data-builder-pick="${index}">
      <span>＋</span><b>第 ${index + 1} 只精灵</b><small>点击从可配队图鉴中选择</small>
    </button>`;
  }
  const pet = slot.pet;
  const elements = (pet.elements || []).map((e) => typeof e === "string" ? e : e.name);
  const tc = typeColor(elements[0] || "普通");
  const selected = slot.selected || [];
  const chosen = selected.map((id) => {
    const mv = slot.allMoves.find((m) => String(m.id) === String(id));
    return `<span class="chosen-move">${mv ? esc(mv.name) : esc(id)}<button type="button" data-builder-unpick="${index}:${esc(id)}" aria-label="移出 ${esc(mv?.name || id)}">×</button></span>`;
  }).join("") || '<span class="muted tiny">尚未选择招式，打开下方列表选 4 个。</span>';
  const moves = (slot.allMoves || []).map((m) => `<button type="button" class="move-opt ${selected.includes(m.id) ? "on" : ""}" data-slot-move="${index}:${esc(m.id)}" title="${esc(m.desc || "")}">
    <span class="type-dot" style="--tc:${typeColor(m.element)}"></span>
    <span class="mo-name">${esc(m.name)}</span>
    <span class="mo-meta">${esc(m.category_zh || CAT_ZH[m.category] || "")} · ${m.power || "—"} · ${m.energy_cost}能</span>
  </button>`).join("");
  return `<div class="build-card">
    <div class="build-card-head">
      <div class="build-pet">
        ${petAvatarHtml(pet.pet_id, pet.name, tc, "build-avatar")}
        <div><h3>${esc(pet.name)}</h3><div class="type-row">${typeBadges(elements)}<small class="muted">${pet.book_id ? `#${String(pet.book_id).padStart(3, "0")}` : ""}</small></div></div>
      </div>
      <div class="build-card-actions">
        <button class="btn small" type="button" data-builder-pick="${index}">更换</button>
        <button class="btn small" type="button" data-builder-remove="${index}">移除</button>
      </div>
    </div>
    <p class="build-feature"><b>${esc(pet.feature?.name || "无特性资料")}</b> · ${esc(pet.feature?.desc || "")}</p>
    <div class="chosen-moves">${chosen}</div>
    <details class="move-picker" data-picker-slot="${index}" ${state.builder.openPicker === index ? "open" : ""}>
      <summary>可选招式 <b>${slot.allMoves.length}</b> · 已选 <b>${selected.length}/4</b>（点击切换）</summary>
      <div class="move-options">${moves}</div>
    </details>
  </div>`;
}

function renderBuilder() {
  const b = state.builder;
  const size = b.size;
  const filled = b.slots.filter(Boolean).length;
  const ready = filled === size && b.slots.every((s) => s && s.selected.length === 4);
  const missingMoves = b.slots.filter((s) => s && s.selected.length !== 4).length;
  const note = !filled ? "还没有放上精灵。" : (missingMoves ? `还有 ${missingMoves} 只精灵没有选满 4 个技能。` : (filled < size ? `还差 ${size - filled} 只精灵。` : "已经满足提交条件。"));
  return `${rosterHead()}
    <section class="panel flat">
      <div class="builder-head">
        <div><h2>手工配队</h2><p>每个位置选一只合法形态，再点击列表里的 4 个技能。进化链重复、技能池不合规都会被引擎拦截。</p></div>
        <button class="btn small" type="button" data-builder-back>← 返回队伍库</button>
      </div>
      <div class="builder-fields">
        <div class="field"><label for="builder-name">队伍名称</label><input class="input" id="builder-name" maxlength="40" placeholder="例如：雨天先手研究组" value="${esc(b.name)}"></div>
        <div class="field"><label>队伍人数</label>
          <div class="seg" role="group" aria-label="队伍人数">
            <button type="button" class="${size === 3 ? "on" : ""}" data-builder-size="3">3v3 · 极速</button>
            <button type="button" class="${size === 6 ? "on" : ""}" data-builder-size="6">6v6 · 闪耀</button>
          </div>
        </div>
      </div>
      <div class="slot-grid">${b.slots.map(builderSlotHtml).join("")}</div>
      <div class="builder-footer">
        <div class="count-note">${note} <span class="muted">（${filled} / ${size} 只精灵）</span></div>
        <div class="actions">
          <button class="btn small" type="button" id="builder-autofill" ${filled ? "" : "disabled"}>自动补全技能</button>
          <button class="btn primary" type="button" id="builder-save" ${ready && !b.saving ? "" : "disabled"}>${b.saving ? "保存中…" : "保存到队伍库 →"}</button>
        </div>
      </div>
    </section>`;
}

function renderTeams() {
  if (state.view !== "teams") return;
  if (state.wsMode === "builder") {
    $("#view").innerHTML = `<div class="view-enter">${renderBuilder()}</div>`;
    bindBuilder();
    return;
  }
  $("#view").innerHTML = `<div class="view-enter">${renderRosterLibrary()}</div>`;
  bindRoster();
  window.scrollTo(0, 0);
}

function bindRoster() {
  $$("[data-roster-size]").forEach((button) => {
    button.onclick = () => { state.wsSize = Number(button.dataset.rosterSize); renderTeams(); };
  });
  const gen = $("#roster-generate");
  if (gen) gen.onclick = generateFromWorkspace;
  const importBtn = $("#roster-import");
  if (importBtn) importBtn.onclick = openTeamImport;
  const newBtn = $("#roster-new");
  if (newBtn) newBtn.onclick = () => startBuilder(state.wsSize);
  $$("[data-team-load]").forEach((button) => {
    button.onclick = () => loadTeamToArena(button.dataset.teamLoad);
  });
  $$("[data-team-edit]").forEach((button) => {
    button.onclick = () => copyTeamToBuilder(button.dataset.teamEdit);
  });
  $$("[data-team-share]").forEach((button) => {
    button.onclick = () => openTeamShare(button.dataset.teamShare);
  });
  $$("[data-team-delete]").forEach((button) => {
    button.onclick = () => deleteSavedTeam(button.dataset.teamDelete);
  });
}

async function generateFromWorkspace() {
  if (state.wsBusy) return;
  state.wsBusy = true;
  const button = $("#roster-generate");
  if (button) { button.disabled = true; button.textContent = "生成中…"; }
  try {
    const size = state.wsSize;
    const raw = await api("/api/teams/generate", {
      method: "POST",
      body: JSON.stringify({
        seed: Math.floor(Math.random() * 100000), size,
        mode: size === 3 ? "6001" : "1001",
        name: size === 3 ? "极速研究队" : "闪耀研究队",
      }),
    });
    await loadTeams();
    state.wsBusy = false;
    state.wsNotice = null;
    renderTeams();
    toast(`随机队伍「${raw.name || "新队伍"}」已加入队伍库`);
  } catch (error) {
    state.wsBusy = false;
    renderTeams();
    toast(error.message, true);
  }
}

function loadTeamToArena(teamId) {
  const team = state.teams.find((t) => t.team_id === teamId);
  if (!team) return;
  if (team.size !== 3 && team.size !== 6) {
    toast("推演台只支持 3v3 或 6v6 队伍。", true);
    return;
  }
  state.arena.mode = team.size === 6 ? "1001" : "6001";
  state.arena.teamA = team;
  if (state.arena.teamB && (state.arena.teamB.size !== team.size || state.arena.teamB.team_id === team.team_id)) state.arena.teamB = null;
  state.arena.busy = false;
  navigateTo("arena");
}

async function copyTeamToBuilder(teamId) {
  const team = state.teams.find((t) => t.team_id === teamId);
  if (!team) return;
  try {
    const slots = await Promise.all((team.members || []).map(async (member) => {
      let detail = null;
      try { detail = await api(`/api/dex/${encodeURIComponent(member.pet_id)}`); } catch (_) { detail = null; }
      const catalogItem = state.builderCatalog?.items.find((item) => item.pet_id === member.pet_id);
      const pet = catalogItem || {
        pet_id: member.pet_id, name: member.name,
        elements: (member.elements || []).map((name) => ({ name })),
        feature: member.feature || null, panel: member.stats || {}, book_id: null,
      };
      const allMoves = (detail?.moves || member.moves || []).map((move) => ({
        ...move,
        energy_cost: move.energy_cost ?? move.cost ?? 0,
        category_zh: move.category_zh || CAT_ZH[move.category] || "",
      }));
      return { pet, allMoves, selected: (member.moves || []).map((move) => String(move.id)) };
    }));
    state.wsMode = "builder";
    state.builder = { name: `${team.name} · 改`, size: team.size, slots, saving: false, openPicker: null };
    renderTeams();
    window.scrollTo(0, 0);
  } catch (error) {
    toast(error.message, true);
  }
}

async function deleteSavedTeam(teamId) {
  const team = state.teams.find((t) => t.team_id === teamId);
  if (!team) return;
  if (!window.confirm(`确定删除队伍「${team.name}」？已保存的战报不会被删除。`)) return;
  try {
    await api(`/api/teams/${encodeURIComponent(teamId)}`, { method: "DELETE" });
    state.teams = state.teams.filter((t) => t.team_id !== teamId);
    if (state.arena.teamA?.team_id === teamId) state.arena.teamA = null;
    if (state.arena.teamB?.team_id === teamId) state.arena.teamB = null;
    renderTeams();
    toast("队伍已删除");
  } catch (error) {
    toast(error.message, true);
  }
}

async function openTeamShare(teamId) {
  const team = state.teams.find((t) => t.team_id === teamId);
  if (!team) return;
  openModal(`<button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
    <div class="eyebrow">TEAM SHARE CODE</div>
    <h2 class="modal-title">打包这一队。</h2>
    <p class="modal-sub">正在把成员、技能、性格、血脉与个体配置压成一段分享码…</p>
    <div class="share-loading">生成中…</div>`);
  try {
    const shared = await api(`/api/spark/teams/${encodeURIComponent(teamId)}/share-code`);
    if (!$("#modal")?.classList.contains("open")) return;
    const names = (team.members || []).map((member) => member.name).join(" / ");
    openModal(`<button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
      <div class="eyebrow">TEAM SHARE CODE · SPARK1</div>
      <h2 class="modal-title">把这一队，发出去。</h2>
      <p class="modal-sub">对方在队伍工坊点「导入分享码」，粘贴这一段码，就能还原成一支新的合法队伍并直接载入推演。</p>
      <div class="share-preview">
        <div><b>${esc(team.name)}</b><small>${esc(names || "暂无成员")}</small></div>
        <span class="team-size-chip">${team.size}V${team.size}</span>
      </div>
      <div class="field">
        <label for="share-code">队伍分享码</label>
        <textarea class="input share-code" id="share-code" rows="5" readonly spellcheck="false">${esc(shared.code)}</textarea>
      </div>
      <div class="share-code-meta"><span>可复制整段发送，允许换行</span><span>压缩文本 · 非加密，不含账号信息</span></div>
      <div class="share-actions">
        <button class="btn accent" type="button" id="share-copy">复制分享码</button>
        <button class="btn small" type="button" data-modal-close>关闭</button>
      </div>
      <div class="inline-note" style="margin-top:14px">同一份分享码可以反复导入，每次都会生成一支新的队伍副本，不会覆盖队伍库里的原队伍。编码只保留配队与个体配置，不包含战绩或训练数据。</div>`);
    const codeEl = $("#share-code");
    const copyBtn = $("#share-copy");
    if (codeEl) codeEl.onfocus = () => codeEl.select();
    if (copyBtn) copyBtn.onclick = async () => {
      const ok = await copyToClipboard(shared.code, codeEl);
      if (ok) {
        copyBtn.textContent = "已复制 ✓";
        toast("分享码已复制，发给朋友就能导入");
        clearTimeout(copyBtn._reset);
        copyBtn._reset = setTimeout(() => {
          if (copyBtn.isConnected) copyBtn.textContent = "复制分享码";
        }, 1800);
      } else {
        if (codeEl) { codeEl.focus(); codeEl.select(); }
        toast("浏览器没有允许自动复制，请全选这段码手动复制", true);
      }
    };
  } catch (error) {
    openModal(`<button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
      <div class="eyebrow">TEAM SHARE CODE</div>
      <h2 class="modal-title">这支队暂时打不了包。</h2>
      <p class="modal-sub">${esc(error.message)}</p>
      <button class="btn primary small" type="button" data-modal-close>关闭</button>`);
  }
}

function openTeamImport() {
  openModal(`<button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
    <div class="eyebrow">IMPORT A SHARED TEAM</div>
    <h2 class="modal-title">贴进一段分享码。</h2>
    <p class="modal-sub">粘贴任意一种队伍分享码：本工具的 <code>SPARK1:</code> 分享码，或游戏内原生 <code>B~</code> 官方阵容码——连同前面的 <code>### 队伍</code> 与 <code>#</code> 注释整段粘贴也可以。引擎会重新检查精灵形态、技能池、血脉与进化链，再作为一支新队伍放进队伍库。</p>
    <div class="field">
      <label for="import-code">队伍分享码</label>
      <textarea class="input share-code import-code" id="import-code" rows="5" placeholder="SPARK1:… 或游戏内官方阵容码 B~…" spellcheck="false" autocomplete="off"></textarea>
    </div>
    <div class="share-code-meta"><span>自动忽略注释 / 换行，也可直接粘贴官方分享原文</span><span>不会覆盖已有队伍</span></div>
    <div class="import-error" id="import-error" role="alert"></div>
    <div class="share-actions">
      <button class="btn accent" type="button" id="import-submit">导入到队伍库</button>
      <button class="btn small" type="button" id="import-paste">从剪贴板粘贴</button>
      <button class="btn small" type="button" data-modal-close>取消</button>
    </div>
    <div class="inline-note" style="margin-top:14px">导入后可使用「载入推演」把这支队伍设为你的我方，再用「随机换队」生成对手，立刻开始一场同规则配对。</div>`);
  const codeEl = $("#import-code");
  const errorEl = $("#import-error");
  const submitBtn = $("#import-submit");
  const pasteBtn = $("#import-paste");
  if (pasteBtn) pasteBtn.onclick = async () => {
    try {
      if (!navigator.clipboard?.readText) throw new Error("no clipboard");
      const text = await navigator.clipboard.readText();
      if (!text.trim()) throw new Error("empty");
      codeEl.value = text.trim();
      errorEl.textContent = "";
      codeEl.focus();
    } catch (_) {
      toast("浏览器未允许读取剪贴板，请直接在这里粘贴。", true);
      codeEl.focus();
    }
  };
  if (codeEl) {
    codeEl.oninput = () => { errorEl.textContent = ""; };
    codeEl.onkeydown = (event) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); submitBtn?.click(); }
    };
  }
  if (submitBtn) submitBtn.onclick = async () => {
    const code = codeEl?.value.trim() || "";
    if (!code) {
      errorEl.textContent = "先粘贴一段 SPARK1 分享码。";
      codeEl?.focus();
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = "校验并导入中…";
    if (errorEl) errorEl.textContent = "";
    try {
      const team = await api("/api/spark/teams/import-code", {
        method: "POST", body: JSON.stringify({ code }),
      });
      await loadTeams();
      closeModal();
      state.wsMode = "library";
      const warnings = team.official_import?.warnings || [];
      state.wsNotice = warnings.length
        ? `已导入「${team.name}」及全部 6 位成员；${warnings.join("；")}。`
        : null;
      renderTeams();
      toast(warnings.length ? `已导入「${team.name}」，另有 ${warnings.length} 条兼容提示` : `已导入「${team.name}」到队伍库`);
    } catch (error) {
      submitBtn.disabled = false;
      submitBtn.textContent = "导入到队伍库";
      if (errorEl) errorEl.textContent = error.message;
    }
  };
  setTimeout(() => codeEl?.focus(), 0);
}

function bindBuilder() {
  const back = $("[data-builder-back]");
  if (back) back.onclick = () => { state.wsMode = "library"; state.builder.openPicker = null; renderTeams(); };
  const nameInput = $("#builder-name");
  if (nameInput) nameInput.oninput = () => { state.builder.name = nameInput.value; };
  $$("[data-builder-size]").forEach((button) => {
    button.onclick = () => {
      const n = Number(button.dataset.builderSize);
      if (n === state.builder.size) return;
      const extras = state.builder.slots.slice(n).filter(Boolean).length;
      if (extras && !window.confirm(`改成 ${n}v${n} 会移除末尾的 ${extras} 只精灵，确定继续？`)) return;
      resetBuilderState(n);
      renderTeams();
    };
  });
  $$("[data-builder-pick]").forEach((button) => {
    button.onclick = () => openBuilderPicker(Number(button.dataset.builderPick));
  });
  $$("[data-builder-remove]").forEach((button) => {
    button.onclick = () => {
      state.builder.slots[Number(button.dataset.builderRemove)] = null;
      state.builder.openPicker = null;
      renderTeams();
    };
  });
  $$("[data-slot-move]").forEach((button) => {
    button.onclick = () => {
      const [slotIndex, moveId] = button.dataset.slotMove.split(":");
      toggleBuilderMove(Number(slotIndex), moveId);
    };
  });
  $$("[data-builder-unpick]").forEach((button) => {
    button.onclick = () => {
      const [slotIndex, moveId] = button.dataset.builderUnpick.split(":");
      toggleBuilderMove(Number(slotIndex), moveId);
    };
  });
  $$(".move-picker").forEach((details) => {
    details.addEventListener("toggle", () => {
      const index = Number(details.dataset.pickerSlot);
      if (details.open) state.builder.openPicker = index;
      else if (state.builder.openPicker === index) state.builder.openPicker = null;
    });
  });
  const auto = $("#builder-autofill");
  if (auto) auto.onclick = () => {
    for (const slot of state.builder.slots) {
      if (slot && slot.selected.length !== 4) slot.selected = defaultMoveSelection(slot.allMoves);
    }
    state.builder.openPicker = null;
    renderTeams();
    toast("已按威力优先补满技能，可以继续微调");
  };
  const save = $("#builder-save");
  if (save) save.onclick = saveBuilderTeam;
}

function toggleBuilderMove(slotIndex, moveId) {
  const slot = state.builder.slots[slotIndex];
  if (!slot) return;
  const at = slot.selected.indexOf(moveId);
  if (at >= 0) slot.selected.splice(at, 1);
  else if (slot.selected.length >= 4) { toast("每只精灵只能携带 4 个技能，请先移出一个。", true); return; }
  else slot.selected.push(moveId);
  state.builder.openPicker = slotIndex;
  renderTeams();
}

function defaultMoveSelection(moves) {
  const ids = [];
  const list = moves || [];
  const damaging = list.filter((m) => Number(m.power) > 0).sort((a, b) => Number(b.power) - Number(a.power) || Number(a.energy_cost) - Number(b.energy_cost));
  for (const move of damaging.slice(0, 2)) ids.push(String(move.id));
  for (const move of list) {
    if (ids.length >= 4) break;
    if (!ids.includes(String(move.id))) ids.push(String(move.id));
  }
  for (const move of damaging) {
    if (ids.length >= 4) break;
    if (!ids.includes(String(move.id))) ids.push(String(move.id));
  }
  return ids.slice(0, 4);
}

function openBuilderPicker(slotIndex) {
  const used = new Set(state.builder.slots
    .map((slot, i) => (slot && i !== slotIndex ? slot.pet.pet_id : null))
    .filter(Boolean));
  const usedChains = new Set(state.builder.slots
    .map((slot, i) => (slot && i !== slotIndex ? (slot.pet.chain_id || `pet:${slot.pet.pet_id}`) : null))
    .filter(Boolean));
  const catalog = state.builderCatalog?.items || [];
  openModal(`<button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
    <h2 class="modal-title">选一只精灵。</h2>
    <p class="modal-sub">这里只列出可手动配队的玩家合法形态（${catalog.length} 只），不包含首领、未实装或没有合法形态映射的形态。</p>
    <div class="picker-search"><input class="input" id="picker-q" type="search" placeholder="搜索名字、系别或特性…" autocomplete="off"></div>
    <p class="picker-meta" id="picker-count"></p>
    <div class="picker-grid" id="picker-grid"></div>`);
  const input = $("#picker-q");
  const grid = $("#picker-grid");
  let query = "";
  const paint = () => {
    const needle = query.trim().toLowerCase();
    const filtered = catalog.filter((item) => {
      const hay = `${item.name} ${item.pet_id} ${(item.elements || []).map((e) => e.name).join(" ")} ${item.feature?.name || ""} ${item.feature?.desc || ""}`.toLowerCase();
      return !needle || hay.includes(needle);
    }).slice(0, 120);
    $("#picker-count").textContent = `显示 ${filtered.length} / ${catalog.length} 只 · 已在队伍中的形态不可重复选择`;
    grid.innerHTML = filtered.map((item) => {
      const names = (item.elements || []).map((e) => e.name);
      const samePet = used.has(item.pet_id);
      const sameChain = !samePet && usedChains.has(item.chain_id || `pet:${item.pet_id}`);
      const taken = samePet || sameChain;
      return `<button type="button" class="picker-item" data-pick="${esc(item.pet_id)}" ${taken ? "disabled" : ""}>
        ${petAvatarHtml(item.pet_id, item.name, typeColor(names[0]), "picker-avatar")}
        <span class="picker-info"><b>${esc(item.name)} ${samePet ? "· 已在队伍" : sameChain ? "· 同进化链" : ""}</b><small>${esc(names.join(" / "))} · ${esc(item.feature?.name || "无特性")}</small></span>
        <span class="picker-no">#${item.book_id ? String(item.book_id).padStart(3, "0") : "—"}</span>
      </button>`;
    }).join("") || '<div class="empty-state" style="grid-column:1/-1">没有匹配的精灵。</div>';
  };
  paint();
  input.oninput = () => { query = input.value; paint(); };
  grid.onclick = async (event) => {
    const button = event.target.closest("[data-pick]");
    if (!button || button.disabled) return;
    const petId = button.dataset.pick;
    button.disabled = true;
    const count = $("#picker-count");
    if (count) count.textContent = "正在载入技能池…";
    try { await pickBuilderPet(slotIndex, petId); }
    catch (error) { toast(error.message, true); button.disabled = false; }
  };
  setTimeout(() => input?.focus(), 0);
}

async function pickBuilderPet(slotIndex, petId) {
  const item = (state.builderCatalog?.items || []).find((x) => x.pet_id === petId);
  if (!item) throw new Error("没有找到这只精灵的配队资料");
  const detail = await api(`/api/dex/${encodeURIComponent(petId)}`);
  const allMoves = (detail.moves || []).map((move) => ({
    ...move, energy_cost: move.energy_cost, category_zh: move.category_zh || CAT_ZH[move.category] || "",
  }));
  state.builder.slots[slotIndex] = { pet: item, allMoves, selected: defaultMoveSelection(allMoves) };
  state.builder.openPicker = slotIndex;
  closeModal();
  renderTeams();
}

async function saveBuilderTeam() {
  const b = state.builder;
  if (b.saving) return;
  const name = (b.name || "").trim();
  if (!name) { toast("先给队伍起个名字。", true); const input = $("#builder-name"); if (input) input.focus(); return; }
  if (b.slots.some((slot) => !slot)) { toast("队伍还没有排满。", true); return; }
  if (b.slots.some((slot) => !slot.selected || slot.selected.length !== 4)) { toast("每只精灵都需要恰好 4 个技能。", true); return; }
  if (new Set(b.slots.map((slot) => slot.pet.pet_id)).size !== b.slots.length) { toast("同一只精灵不能重复上阵。", true); return; }
  const chains = b.slots.map((slot) => slot.pet.chain_id || `pet:${slot.pet.pet_id}`);
  if (new Set(chains).size !== chains.length) { toast("同一进化链只能上阵一只精灵，请更换重复的成员。", true); return; }
  b.saving = true;
  renderTeams();
  try {
    const payload = {
      name, mode: b.size === 3 ? "6001" : "1001",
      members: b.slots.map((slot) => ({ pet_id: slot.pet.pet_id, moves: slot.selected.slice(0, 4) })),
    };
    const created = await api("/api/spark/builder/teams", { method: "POST", body: JSON.stringify(payload) });
    await loadTeams();
    state.wsMode = "library";
    state.builder.saving = false;
    renderTeams();
    toast(`「${created.name || name}」已保存到队伍库`);
  } catch (error) {
    b.saving = false;
    renderTeams();
    toast(error.message, true);
  }
}

/* ---------------------------------------------------------------------------
   Damage workshop
   --------------------------------------------------------------------------- */

function defaultDamageCfg() {
  return {
    attacker: { pet_id: "3001", level: 60, nature: "", feature_id: "", stages: {}, statuses: [], talent: {} },
    defender: { pet_id: "3002", level: 60, nature: "", feature_id: "", stages: {}, statuses: [], talent: {} },
    move_id: "",
    environment: { weather: "", order_rule: "normal", environments: [] },
    options: { random: false, hits: 1, seed: 7 },
  };
}

async function ensureDamageMeta() {
  if (!state.damage.meta) state.damage.meta = await api("/api/damage/meta");
  return state.damage.meta;
}

function damagePetById(id) {
  return (state.damage.meta?.pets || []).find((pet) => String(pet.id) === String(id)) || null;
}

function damageMoveById(id) {
  return (state.damage.meta?.moves || []).find((move) => String(move.id) === String(id)) || null;
}

function pickDefaultDamageMove(pool) {
  const damaging = (pool || []).filter((move) => Number(move.power) > 0 && (move.category === "physical" || move.category === "magic"));
  if (!damaging.length) return (pool || [])[0]?.id || "";
  damaging.sort((a, b) => Number(b.power) - Number(a.power) || Number(a.energy_cost) - Number(b.energy_cost));
  return String(damaging[0].id);
}

async function loadDamageAttackerPool() {
  const id = state.damage.cfg.attacker.pet_id;
  const detail = await api(`/api/dex/${encodeURIComponent(id)}`);
  state.damage.petDetail.attacker = detail;
  state.damage.movePool = detail.moves || [];
  if (!state.damage.movePool.some((move) => String(move.id) === String(state.damage.cfg.move_id))) {
    state.damage.cfg.move_id = pickDefaultDamageMove(state.damage.movePool);
  }
  return state.damage.movePool;
}

async function ensureDamagePetDetail(side) {
  const detail = await api(`/api/dex/${encodeURIComponent(state.damage.cfg[side].pet_id)}`);
  state.damage.petDetail[side] = detail;
  return detail;
}

async function showDamage(token) {
  const view = $("#view");
  view.innerHTML = `<div class="view-enter"><div class="skeleton"></div></div>`;
  try {
    await ensureDamageMeta();
    if (!state.damage.cfg) state.damage.cfg = defaultDamageCfg();
    if (state.damage.wantAttacker) {
      state.damage.cfg.attacker.pet_id = String(state.damage.wantAttacker);
      state.damage.wantAttacker = null;
      state.damage.movePool = null;
      state.damage.petDetail.attacker = null;
    }
    if (!state.damage.movePool) await loadDamageAttackerPool();
    if (!state.damage.petDetail.defender || String(state.damage.petDetail.defender.id) !== String(state.damage.cfg.defender.pet_id)) {
      await ensureDamagePetDetail("defender");
    }
    if (token !== state.routeToken) return;
    renderDamage();
    await runDamageCalc();
  } catch (error) {
    if (token !== state.routeToken) return;
    view.innerHTML = `<div class="view-enter"><div class="empty-state" style="padding:48px 22px"><b>伤害工坊没有打开</b><p>${esc(error.message)}</p></div></div>`;
  }
}

function damageOptions(items, selected, labelKey = "name") {
  return (items || []).map((item) => `<option value="${esc(item.id)}" ${String(item.id) === String(selected) ? "selected" : ""}>${esc(item[labelKey] || item.id)}</option>`).join("");
}

function damageNatureOptions(selected) {
  const natures = state.damage.meta?.natures || [];
  return `<option value="">— 不计性格 —</option>` + natures.map((nature) => `<option value="${esc(nature.name || nature.id)}" ${String(selected || "") === String(nature.name || nature.id) ? "selected" : ""}>${esc(nature.name || nature.id)}</option>`).join("");
}

function damageWeatherOptions(selected) {
  return `<option value="">— 无天气 —</option>` + (state.damage.meta?.weathers || []).map((weather) => `<option value="${esc(weather.id)}" ${String(selected || "") === String(weather.id) ? "selected" : ""}>${esc(weather.name)}</option>`).join("");
}

function damageCardHtml(side) {
  const isAttacker = side === "attacker";
  const cfg = state.damage.cfg[side];
  const metaPet = damagePetById(cfg.pet_id);
  const petName = metaPet?.name || cfg.pet_id;
  const petEls = metaPet?.elements || [];
  const panel = state.damage.petDetail?.[side]?.panel || {};
  const stats = isAttacker
    ? [["hp", "HP"], ["attack", "物攻"], ["special_attack", "魔攻"]]
    : [["hp", "HP"], ["defense", "物防"], ["special_defense", "魔防"]];
  const stages = Object.entries(STAGE_LABELS).map(([key, label]) => `<label>${label} %<input type="number" step="10" min="-100" max="300" data-dmg-stage="${side}:${key}" value="${Number(cfg.stages?.[key] || 0)}"></label>`).join("");
  const petOpts = (state.damage.meta?.pets || []).map((pet) => `<option value="${esc(pet.id)}" ${String(pet.id) === String(cfg.pet_id) ? "selected" : ""}>${esc(pet.name)} · #${esc(pet.id)}</option>`).join("");
  const hasStages = Object.values(cfg.stages || {}).some((v) => Number(v) !== 0);
  return `<section class="panel flat calc-card">
    <div class="calc-kicker"><span>${isAttacker ? "ATTACKER / 攻击方" : "DEFENDER / 防御方"}</span><b>${isAttacker ? "出招面板" : "承伤面板"}</b></div>
    <div class="calc-pet-banner">
      ${petAvatarHtml(cfg.pet_id, petName, typeColor(petEls[0]), "calc-avatar")}
      <div><h3>${esc(petName)}</h3><div class="type-row">${typeBadges(petEls)}<small class="muted">#${esc(cfg.pet_id)}</small></div></div>
    </div>
    <div class="calc-fields">
      <div class="field"><label for="dmg-${side}-pet">精灵 · 60 级 PVP 面板</label><select class="select" id="dmg-${side}-pet" data-dmg-pet="${side}">${petOpts}</select></div>
      <div class="field-row">
        <div class="field"><label for="dmg-${side}-level">等级</label><input class="input" id="dmg-${side}-level" type="number" min="1" max="100" value="${esc(cfg.level)}" data-dmg-field="${side}:level"></div>
        <div class="field"><label for="dmg-${side}-nature">性格</label><select class="select" id="dmg-${side}-nature" data-dmg-field="${side}:nature">${damageNatureOptions(cfg.nature)}</select></div>
      </div>
    </div>
    <div class="calc-mini-stats">
      ${stats.map(([key, label]) => `<div><b>${esc(panel[key] ?? "—")}</b><span>${label}</span></div>`).join("")}
    </div>
    <details ${hasStages ? "open" : ""}><summary>更多参数 · 能力等级（±%）</summary><div class="stage-editor">${stages}</div></details>
  </section>`;
}

function damageResultHtml() {
  const d = state.damage;
  if (d.error) return `<div class="dmg-result-loading">计算失败：${esc(d.error)}</div>`;
  const r = d.result;
  if (!r) return `<div class="dmg-result-loading">正在推演这一次命中…</div>`;
  if (r.is_attack === false) {
    return `<div class="dmg-nonattack"><b>这不是直接伤害技能。</b>${esc(r.message || "该技能为变化 / 防御类，不会在 DamageModel 中产生直接伤害。")}</div>`;
  }
  const tags = [];
  if (Number(r.type_mult) !== 1) tags.push(`<span class="dmg-mult ${r.type_mult > 1 ? "up" : "down"}">属性 ${r.type_mult > 1 ? "克制" : "抵抗"} ×${r.type_mult}</span>`);
  if (Number(r.stab_mult) !== 1) tags.push(`<span class="dmg-mult ${r.stab_mult > 1 ? "up" : "down"}">本系加成 ×${r.stab_mult}</span>`);
  if (Number(r.weather_mult) !== 1) tags.push(`<span class="dmg-mult ${r.weather_mult > 1 ? "up" : "down"}">天气倍率 ×${r.weather_mult}</span>`);
  if (Number(r.reduction_pct) > 0) tags.push(`<span class="dmg-mult down">减伤 ${r.reduction_pct}%</span>`);
  if (r.unsupported_rule) tags.push(`<span class="dmg-mult down">未覆盖规则：${esc(r.unsupported_rule)}</span>`);
  if (!tags.length) tags.push('<span class="dmg-mult">无额外倍率修正</span>');
  const hp = Number(r.defender?.hp) || 1;
  const range = r.total_min !== r.total_max
    ? `浮动范围 ${r.total_min} – ${r.total_max}${r.random ? " · 随机已开启" : ""}`
    : "固定伤害 · 随机已关闭";
  const ko = r.total_max >= hp ? (r.total_min >= hp ? "稳定击倒" : "概率击倒") : `约 ${Math.ceil(hp / Math.max(1, r.total))} 次命中`;
  const extra = [];
  if (r.hits > 1) extra.push(`${r.hits} 段连击`);
  if (r.unsupported_rule) extra.push("部分机制未覆盖");
  return `<div class="dmg-result-main">
    <div class="dmg-result-eyebrow">ESTIMATED DAMAGE / ${esc(r.move?.name || "")}</div>
    <div class="dmg-result-number"><strong>${esc(r.total)}</strong><span>点总伤</span></div>
    <div class="dmg-result-range">${esc(range)}${r.hits > 1 ? ` · 单段约 ${r.damage}` : ""}</div>
    <div class="dmg-mult-row">${tags.join("")}</div>
    <div class="dmg-hp-line"><span>目标剩余生命</span><b>${esc(r.remaining)} / ${esc(hp)}</b></div>
    <div class="dmg-hp-track"><i style="width:${clamp(Number(r.hp_percent) || 0, 0, 100)}%"></i></div>
    <div class="dmg-hp-legend"><span>剩余 ${esc(r.hp_percent)}%</span><span>${extra.join(" · ") || "单次命中"}</span></div>
    <div class="dmg-facts">
      <div class="dmg-fact"><small>最终威力</small><b>${esc(r.power ?? r.move?.power ?? "—")}</b></div>
      <div class="dmg-fact"><small>技能能耗</small><b>${esc(r.move?.cost ?? "—")}</b></div>
      <div class="dmg-fact"><small>击倒所需</small><b>${esc(ko)}</b></div>
      <div class="dmg-fact"><small>连击次数</small><b>${esc(r.hits ?? 1)} ×</b></div>
    </div>
    <p class="dmg-center-note">该结果来自引擎 <code>DamageModel.compute</code>，只计算该次技能直伤。真实对局中的特性触发、应对、额外效果与随机状态仍可能改变结果。</p>
  </div>`;
}

function renderDamage() {
  if (state.view !== "damage") return;
  const d = state.damage;
  const pool = (d.movePool || []).map((move) => `<option value="${esc(move.id)}" ${String(move.id) === String(d.cfg.move_id) ? "selected" : ""}>${esc(move.name)} · ${esc(move.element || "无系别")} ${esc(move.category_zh || CAT_ZH[move.category] || "")} · 威力 ${move.power || "—"} · 能耗 ${move.energy_cost}</option>`).join("");
  const currentMove = (d.movePool || []).find((move) => String(move.id) === String(d.cfg.move_id));
  const moveDesc = currentMove?.desc || "";
  $("#view").innerHTML = `<div class="view-enter">
    <div class="dmg-intro">
      <div>
        <div class="eyebrow">DAMAGE WORKSHOP · SAME MODEL, NO SHORTCUTS</div>
        <h1>这一下，<br>能打多少？</h1>
        <p>把精灵、技能、天气和基础参数摆上台面。伤害不是简单乘法表，而是引擎 <code>DamageModel.compute</code> 的同源码计算结果。</p>
      </div>
      <div class="dmg-ribbon"><i></i>与推演台共享同一套伤害实现</div>
    </div>
    <div class="dmg-grid">
      ${damageCardHtml("attacker")}
      <section class="panel calc-card center">
        <div class="center-top"><div class="calc-kicker"><b>单次命中预测</b> DAMAGE MODEL</div><button class="btn btn-icon" type="button" id="dmg-swap" title="互换攻防" aria-label="互换攻防">⇄</button></div>
        <div class="calc-fields">
          <div class="field"><label for="dmg-move">攻击技能</label><select class="select" id="dmg-move">${pool || '<option value="">正在载入技能池…</option>'}</select></div>
          <div class="field-row">
            <div class="field"><label for="dmg-weather">天气</label><select class="select" id="dmg-weather">${damageWeatherOptions(d.cfg.environment.weather)}</select></div>
            <div class="field"><label for="dmg-hits">连击数</label><input class="input" id="dmg-hits" type="number" min="1" max="10" value="${esc(d.cfg.options.hits)}"></div>
          </div>
          <div class="field-row">
            <div class="field"><label for="dmg-random">随机浮动（0.9–1.0）</label>
              <label class="btn small" for="dmg-random" style="min-height:37px;border-radius:10px;justify-content:flex-start;padding:0 10px;background:${d.cfg.options.random ? "var(--lime)" : "transparent"};color:${d.cfg.options.random ? "var(--ink)" : "var(--paper)"};border-color:${d.cfg.options.random ? "var(--lime)" : "rgba(241,238,230,.25)"};cursor:pointer">${d.cfg.options.random ? "✓ 已开启" : "关闭"}</label>
              <input id="dmg-random" type="checkbox" ${d.cfg.options.random ? "checked" : ""} hidden>
            </div>
            <div class="field"><label for="dmg-seed">随机种子</label><input class="input" id="dmg-seed" type="number" min="0" value="${esc(d.cfg.options.seed)}"></div>
          </div>
        </div>
        ${moveDesc ? `<p class="dmg-center-note" style="margin-top:9px">技能说明 · ${esc(moveDesc)}</p>` : ""}
        <div id="dmg-result" aria-live="polite">${damageResultHtml()}</div>
      </section>
      ${damageCardHtml("defender")}
    </div>
    <div class="dmg-bottom">
      <section class="panel flat dmg-notes"><h3>读这份数字时，记住三件事。</h3><ul>
        <li>默认面板为 60 级 PVP 口径；双方努力值采用 HP 100 / 其余 50，天赋按 0，性格默认不计。</li>
        <li>「最终威力」已按技能修正处理；倍率标签中的属性、天气、本系、减伤仍会共同参与伤害。</li>
        <li>随机开启时，区间来自同一随机源取样；真实对局仍以逐帧战报为准。</li>
      </ul></section>
      <section class="panel flat dmg-presets"><b>快速预设</b>
        <button type="button" class="preset-btn" data-dmg-preset="fire-grass">火系 → 草系</button>
        <button type="button" class="preset-btn" data-dmg-preset="water-fire">水系 → 火系</button>
        <button type="button" class="preset-btn" data-dmg-preset="light-grass">光系 → 草系</button>
        <button type="button" class="preset-btn" data-dmg-preset="mirror">同族对攻</button>
      </section>
    </div>
  </div>`;
  bindDamage();
}

function bindDamage() {
  const d = state.damage;
  const attPet = $("#dmg-attacker-pet");
  if (attPet) attPet.onchange = () => changeDamagePet("attacker", attPet.value);
  const defPet = $("#dmg-defender-pet");
  if (defPet) defPet.onchange = () => changeDamagePet("defender", defPet.value);
  $$("[data-dmg-field]").forEach((el) => {
    el.onchange = () => {
      const [side, key] = el.dataset.dmgField.split(":");
      if (key === "level") d.cfg[side].level = clamp(Number(el.value) || 60, 1, 100);
      else d.cfg[side][key] = el.value;
      scheduleDamageCalc();
    };
  });
  $$("[data-dmg-stage]").forEach((el) => {
    el.onchange = () => {
      const [side, key] = el.dataset.dmgStage.split(":");
      const value = clamp(Number(el.value) || 0, -100, 300);
      d.cfg[side].stages = d.cfg[side].stages || {};
      if (value) d.cfg[side].stages[key] = value; else delete d.cfg[side].stages[key];
      el.value = value;
      scheduleDamageCalc();
    };
  });
  const move = $("#dmg-move");
  if (move) move.onchange = () => { d.cfg.move_id = move.value; scheduleDamageCalc(); };
  const weather = $("#dmg-weather");
  if (weather) weather.onchange = () => { d.cfg.environment.weather = weather.value; scheduleDamageCalc(); };
  const hits = $("#dmg-hits");
  if (hits) hits.onchange = () => { d.cfg.options.hits = clamp(Number(hits.value) || 1, 1, 10); hits.value = d.cfg.options.hits; scheduleDamageCalc(); };
  const seed = $("#dmg-seed");
  if (seed) seed.onchange = () => { d.cfg.options.seed = clamp(Math.floor(Number(seed.value) || 0), 0, 2 ** 31); seed.value = d.cfg.options.seed; scheduleDamageCalc(); };
  const random = $("#dmg-random");
  if (random) random.onchange = () => { d.cfg.options.random = random.checked; renderDamage(); scheduleDamageCalc(); };
  const swap = $("#dmg-swap");
  if (swap) swap.onclick = swapDamageSides;
  $$("[data-dmg-preset]").forEach((button) => { button.onclick = () => applyDamagePreset(button.dataset.dmgPreset); });
}

async function changeDamagePet(side, petId) {
  const d = state.damage;
  d.cfg[side].pet_id = String(petId);
  d.petDetail[side] = null;
  d.result = null;
  d.error = null;
  if (side === "attacker") {
    d.movePool = null;
    try { await loadDamageAttackerPool(); }
    catch (error) { d.error = error.message; toast(error.message, true); }
  } else {
    try { await ensureDamagePetDetail("defender"); }
    catch (error) { d.error = error.message; toast(error.message, true); }
  }
  renderDamage();
  await runDamageCalc();
}

function scheduleDamageCalc() {
  clearTimeout(state.damage.timer);
  const box = $("#dmg-result");
  if (box) box.innerHTML = '<div class="dmg-result-loading">正在推演这一次命中…</div>';
  state.damage.timer = setTimeout(runDamageCalc, 170);
}

async function runDamageCalc() {
  const d = state.damage;
  if (!d.cfg) return;
  const seq = ++d.seq;
  try {
    const result = await api("/api/damage/simulate", { method: "POST", body: JSON.stringify(d.cfg) });
    if (seq !== d.seq) return;
    d.result = result;
    d.error = null;
  } catch (error) {
    if (seq !== d.seq) return;
    d.result = null;
    d.error = error.message;
  }
  const box = $("#dmg-result");
  if (box && state.view === "damage") box.innerHTML = damageResultHtml();
}

async function swapDamageSides() {
  const d = state.damage;
  [d.cfg.attacker, d.cfg.defender] = [d.cfg.defender, d.cfg.attacker];
  [d.petDetail.attacker, d.petDetail.defender] = [d.petDetail.defender, d.petDetail.attacker];
  d.cfg.attacker.feature_id = "";
  d.cfg.defender.feature_id = "";
  d.movePool = null;
  d.result = null;
  d.error = null;
  try { await loadDamageAttackerPool(); } catch (error) { d.error = error.message; }
  if (!d.petDetail.defender || String(d.petDetail.defender.id) !== String(d.cfg.defender.pet_id)) {
    try { await ensureDamagePetDetail("defender"); } catch (error) { d.error = error.message; }
  }
  renderDamage();
  await runDamageCalc();
}

async function applyDamagePreset(key) {
  const presets = {
    "fire-grass": ["3003", "3001", true],
    "water-fire": ["3002", "3003", true],
    "light-grass": ["3004", "3001", true],
    "mirror": ["3004", "3004", false],
  };
  const preset = presets[key];
  if (!preset) return;
  const d = state.damage;
  d.cfg.attacker.pet_id = preset[0];
  d.cfg.defender.pet_id = preset[1];
  d.cfg.options.random = preset[2];
  d.cfg.environment.weather = "";
  d.cfg.attacker.stages = {};
  d.cfg.defender.stages = {};
  d.petDetail.attacker = null;
  d.petDetail.defender = null;
  d.movePool = null;
  d.result = null;
  d.error = null;
  try { await loadDamageAttackerPool(); } catch (error) { d.error = error.message; }
  try { await ensureDamagePetDetail("defender"); } catch (error) { d.error = error.message; }
  renderDamage();
  await runDamageCalc();
}

/* ---------------------------------------------------------------------------
   Dex — official player / full PETBASE archive
   --------------------------------------------------------------------------- */

async function showDex(token) {
  const view = $("#view");
  if (!state.dex.meta) {
    view.innerHTML = `<div class="view-enter"><div class="skeleton"></div></div>`;
    try { state.dex.meta = await api("/api/dex/meta"); }
    catch (error) { view.innerHTML = `<div class="view-enter"><div class="empty-state">${esc(error.message)}</div></div>`; return; }
  }
  if (token !== state.routeToken) return;
  renderDex();
  await loadDexAndPaint(true);
}

function renderDex() {
  if (state.view !== "dex") return;
  const dex = state.dex;
  const meta = dex.meta;
  const elements = meta?.elements || [];
  const chips = `<button class="chip ${dex.element === null ? "on" : ""}" type="button" data-dex-el="all">全部</button>` +
    elements.map((e) => `<button class="chip ${dex.element === e.code ? "on" : ""}" type="button" data-dex-el="${e.code}">${esc(e.name)}<i>${e.count}</i></button>`).join("");
  $("#view").innerHTML = `<div class="view-enter">
    <div class="dex-top">
      <div><div class="eyebrow">SPECIMEN ARCHIVE · OFFICIAL PETBASE</div><h1>每一位选手，<br>都有底细。</h1>
        <p>以官方 PETBASE 为主数据源。玩家口径 ${meta?.pets_player ?? 629} 只，全表 ${meta?.pets_all ?? 1321} 个形态；点开任意卡片，查看 60 级 PVP 参考面板、特性与可学技能。</p></div>
      <div class="stat"><b>${meta?.skills_player ?? 609}</b><span>玩家可学技能</span></div>
    </div>
    <div class="dex-query">
      <label class="searchbox"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-4-4"></path></svg>
        <input id="dex-q" type="search" placeholder="搜索精灵名字、编号…" value="${esc(dex.q)}" autocomplete="off" aria-label="搜索精灵"></label>
      <div class="seg" role="group" aria-label="图鉴口径">
        <button type="button" class="${dex.scope === "player" ? "on" : ""}" data-dex-scope="player">玩家 ${meta?.pets_player ?? 629}</button>
        <button type="button" class="${dex.scope === "all" ? "on" : ""}" data-dex-scope="all">全表 ${meta?.pets_all ?? 1321}</button>
      </div>
      <div class="chips" aria-label="系别筛选">${chips}</div>
    </div>
    <div class="dex-result" id="dex-result"></div>
    <div class="dex-grid" id="dex-grid" aria-live="polite"></div>
    <div class="dex-more-wrap" id="dex-more-wrap"></div>
  </div>`;

  const input = $("#dex-q");
  if (input) input.oninput = () => {
    dex.q = input.value;
    clearTimeout(dex.timer);
    dex.timer = setTimeout(() => loadDexAndPaint(true), 260);
  };
  $$("[data-dex-scope]").forEach((button) => {
    button.onclick = () => { dex.scope = button.dataset.dexScope; dex.element = null; renderDex(); loadDexAndPaint(true); };
  });
  $$("[data-dex-el]").forEach((button) => {
    button.onclick = () => {
      dex.element = button.dataset.dexEl === "all" ? null : Number(button.dataset.dexEl);
      renderDex();
      loadDexAndPaint(true);
    };
  });
}

function dexMetaCounts() {
  const dex = state.dex;
  const meta = dex.meta || {};
  const elements = meta.elements || [];
  const elName = dex.element === null ? "" : (elements.find((e) => e.code === dex.element)?.name || "");
  return { scopeLabel: dex.scope === "all" ? `全表 ${meta.pets_all ?? ""}` : `玩家口径 ${meta.pets_player ?? ""}`, elName };
}

async function loadDexAndPaint(reset = true) {
  const dex = state.dex;
  const req = ++dex.req;
  if (reset) {
    dex.items = [];
    dex.total = 0;
    const result = $("#dex-result");
    if (result) result.innerHTML = '<span class="muted">正在翻图鉴…</span>';
  }
  const offset = reset ? 0 : dex.items.length;
  try {
    const data = await api("/api/dex" + qs({
      q: dex.q.trim(), element: dex.element, scope: dex.scope, limit: 48, offset,
    }));
    if (req !== dex.req) return;
    dex.items = reset ? (data.items || []) : dex.items.concat(data.items || []);
    dex.total = data.total || 0;
    if (state.view === "dex") paintDex();
  } catch (error) {
    if (req !== dex.req) return;
    const result = $("#dex-result");
    if (result) result.innerHTML = `<span class="muted">图鉴读取失败：${esc(error.message)}</span>`;
  }
}

function petCardHtml(pet) {
  const names = (pet.elements || []).map((e) => e.name);
  const tc = typeColor(names[0]);
  const image = petImageUrl(pet.id);
  const panel = pet.panel || {};
  const statItems = [["hp", "HP"], ["attack", "攻"], ["defense", "防"], ["special_attack", "魔攻"], ["special_defense", "魔防"], ["speed", "速"]];
  return `<article class="pet-card" tabindex="0" role="button" data-pet="${esc(pet.id)}" aria-label="查看 ${esc(pet.name)} 的详细资料">
    <div class="pet-card-top"><span>#${pet.book_id ? String(pet.book_id).padStart(3, "0") : "—"}</span><span>ID ${esc(pet.id)}</span></div>
    ${image
      ? `<div class="pet-art has-photo" style="--tc:${tc}"><img class="pet-art-img" src="${esc(image)}" alt="${esc(pet.name)} 头像" loading="lazy"></div>`
      : `<div class="pet-art" style="--tc:${tc}"><span><i>${esc(firstChar(pet.name))}</i></span></div>`}
    <h3>${esc(pet.name)}</h3>
    <div class="pet-types type-row">${typeBadges(names)}</div>
    <div class="pet-stats">${statItems.map(([key, label]) => `<span class="pet-stat"><span>${label}</span><b>${esc(panel[key] ?? "—")}</b></span>`).join("")}</div>
    <div class="pet-feature" title="${esc(pet.feature?.desc || "")}">${esc(pet.feature?.name || "无特性资料")}</div>
  </article>`;
}

function paintDex() {
  const dex = state.dex;
  const result = $("#dex-result");
  const grid = $("#dex-grid");
  const more = $("#dex-more-wrap");
  if (!result || !grid || !more) return;
  const { scopeLabel, elName } = dexMetaCounts();
  result.innerHTML = `<span>共找到 <b>${dex.total}</b> 只${elName ? ` · ${esc(elName)}系` : ""}${dex.q ? ` · “${esc(dex.q)}”` : ""}</span><span>${esc(scopeLabel)} · 按图鉴编号排序</span>`;
  grid.innerHTML = dex.items.map(petCardHtml).join("") || '<div class="empty-state" style="grid-column:1/-1"><b>没有匹配的精灵</b>换一个关键词或系别试试。</div>';
  more.innerHTML = dex.items.length < dex.total
    ? `<button type="button" class="btn primary" id="dex-more">加载更多（${dex.items.length} / ${dex.total}）</button>`
    : (dex.total ? `<span class="tiny muted">已经看到这一筛选下的全部 ${dex.total} 只。</span>` : "");
  grid.onclick = (event) => {
    const card = event.target.closest("[data-pet]");
    if (card) openPetDrawer(card.dataset.pet);
  };
  grid.onkeydown = (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const card = event.target.closest("[data-pet]");
    if (card) { event.preventDefault(); openPetDrawer(card.dataset.pet); }
  };
  const moreBtn = $("#dex-more");
  if (moreBtn) moreBtn.onclick = () => loadDexAndPaint(false);
}

function openDrawer(html) {
  const drawer = $("#drawer");
  const scrim = $("#scrim");
  if (!drawer || !scrim) return;
  drawer.innerHTML = html;
  drawer.classList.add("open");
  drawer.setAttribute("aria-hidden", "false");
  scrim.hidden = false;
  document.body.style.overflow = "hidden";
}

function closeDrawer() {
  const drawer = $("#drawer");
  const scrim = $("#scrim");
  if (!drawer) return;
  drawer.classList.remove("open");
  drawer.setAttribute("aria-hidden", "true");
  if (scrim) scrim.hidden = true;
  document.body.style.overflow = "";
}

async function openPetDrawer(petId) {
  let pet;
  try { pet = await api(`/api/dex/${encodeURIComponent(petId)}`); }
  catch (error) { toast(error.message, true); return; }
  const names = (pet.elements || []).map((e) => e.name);
  const panel = pet.panel || {};
  const statCells = [["hp", "HP"], ["attack", "物攻"], ["defense", "物防"], ["special_attack", "魔攻"], ["special_defense", "魔防"], ["speed", "速度"]]
    .map(([key, label]) => `<div class="drawer-stat"><b>${esc(panel[key] ?? "—")}</b><span>${label}</span></div>`).join("");
  const feature = pet.feature ? `<div class="drawer-block"><h3>特性</h3><div class="note-box"><b>${esc(pet.feature.name)}</b>${esc(plain(pet.feature.desc || ""))}</div></div>` : "";
  const evo = pet.evolution?.members?.length > 1 ? `<div class="drawer-block"><h3>进化链</h3><div class="evo-chain">${pet.evolution.members.map((m, i) => `${i ? '<span class="evo-arrow">→</span>' : ""}<span class="evo-step ${String(m.id) === String(pet.id) ? "on" : ""}">${esc(m.name)}${m.level ? ` <span class="tiny">Lv${m.level}</span>` : ""}</span>`).join("")}</div></div>` : "";
  const moves = (pet.moves || []).map((move) => {
    const tc = typeColor(move.element);
    return `<button type="button" class="drawer-move" data-drawer-skill="${esc(move.id)}">
      <span class="dm-icon" style="--tc:${tc}">${esc(firstChar(move.element || "?"))}</span>
      <span class="dm-name">${esc(move.name)} <span class="muted tiny">${esc(move.category_zh || "")}</span></span>
      <span class="dm-meta">威力 ${move.power || "—"} · 能耗 ${move.energy_cost}${move.priority ? ` · 先制 ${move.priority}` : ""}</span>
    </button>`;
  }).join("");
  openDrawer(`<button type="button" class="drawer-close" data-drawer-close aria-label="关闭详情">×</button>
    <div class="drawer-titlewrap">
      ${petAvatarHtml(pet.id, pet.name, typeColor(names[0]), "drawer-avatar")}
      <div><div class="drawer-no">ARCHIVE ENTRY · ${pet.book_id ? `#${String(pet.book_id).padStart(3, "0")}` : "—"} / PETBASE ${esc(pet.id)}</div>
      <h2>${esc(pet.name)}</h2></div>
    </div>
    <div class="drawer-types">${typeBadges(names)}${pet.player ? '<span class="team-size-chip">玩家可达</span>' : '<span class="team-size-chip">全表形态</span>'}${pet.stage ? `<span class="team-size-chip">${esc(pet.stage)} 阶</span>` : ""}</div>
    <p class="drawer-desc">${esc(pet.description || "这只精灵还没有图鉴描述。")}</p>
    <div class="drawer-block"><h3>60 级 PVP 参考面板 <span class="muted tiny">种族和 ${esc(pet.sum_race ?? "—")}</span></h3><div class="drawer-panel-grid">${statCells}</div></div>
    ${feature}${evo}
    <div class="drawer-block"><h3>可用技能 <span class="muted tiny">${(pet.moves || []).length} 个 · 点击查看说明</span></h3>
      <div class="drawer-moves">${moves || '<p class="muted tiny">没有技能池数据。</p>'}</div>
      <div class="drawer-skill-detail" id="drawer-skill-detail" hidden></div>
    </div>
    <div class="drawer-cta">
      <button type="button" class="btn primary small" id="drawer-to-damage">用它进伤害工坊 →</button>
      <a class="btn small" href="#/damage">打开伤害工坊</a>
    </div>`);
  const drawer = $("#drawer");
  const close = $("[data-drawer-close]", drawer);
  if (close) close.onclick = closeDrawer;
  const toDamage = $("#drawer-to-damage", drawer);
  if (toDamage) toDamage.onclick = () => {
    state.damage.wantAttacker = pet.id;
    state.damage.result = null;
    state.damage.movePool = null;
    closeDrawer();
    navigateTo("damage");
  };
  $$(".drawer-move", drawer).forEach((button) => {
    button.onclick = async () => {
      try {
        const skill = await api(`/api/skills/${encodeURIComponent(button.dataset.drawerSkill)}`);
        const box = $("#drawer-skill-detail");
        if (!box) return;
        box.hidden = false;
        box.innerHTML = `<b>${esc(skill.name)}</b> · ${esc(skill.element || "无系别")} · ${esc(skill.category_zh || "")} · 威力 ${skill.power || "—"} · 能耗 ${skill.energy_cost}<br>${esc(skill.desc || "暂无技能说明。")}`;
      } catch (error) { toast(error.message, true); }
    };
  });
}

/* ---------------------------------------------------------------------------
   Modal + global events
   --------------------------------------------------------------------------- */

function openModal(html) {
  const layer = $("#modal");
  const card = $("#modal-card");
  if (!layer || !card) return;
  card.innerHTML = html;
  layer.classList.add("open");
  layer.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
}

function closeModal() {
  const layer = $("#modal");
  if (!layer) return;
  layer.classList.remove("open");
  layer.setAttribute("aria-hidden", "true");
  if (!document.querySelector(".drawer.open")) document.body.style.overflow = "";
}

function bindGlobal() {
  const drawer = $("#drawer");
  const scrim = $("#scrim");
  const modal = $("#modal");
  if (scrim) scrim.onclick = closeDrawer;
  if (drawer) drawer.addEventListener("click", (event) => {
    if (event.target.closest("[data-drawer-close]")) closeDrawer();
  });
  if (modal) modal.addEventListener("click", (event) => {
    if (event.target === modal || event.target.closest("[data-modal-close]")) closeModal();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (modal?.classList.contains("open")) closeModal();
      else if (document.querySelector(".drawer.open")) closeDrawer();
      return;
    }
    if (state.view !== "theater" || !state.battle) return;
    const tag = event.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target?.isContentEditable) return;
    if (event.key === "ArrowLeft") { event.preventDefault(); stepFrame(-1); }
    else if (event.key === "ArrowRight") { event.preventDefault(); stepFrame(1); }
    else if (event.key === " " && !event.target.closest("button, a")) { event.preventDefault(); togglePlayback(); }
  });
  window.addEventListener("beforeunload", stopPlayback);
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
