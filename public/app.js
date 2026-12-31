import { $, $$, esc, won, fmtDT, fmtDTs, fmtDTfull, countdown, digits, toast, modal, GIFT_PH, imgUrl, connectLive, applyFavicon, splitTime, pad } from "./common.js";
import { thumbTag, phaseText, chatAppend, chatReset, ytEmbedUrl, keepLive } from "./live-ui.js";

const LS = "auction.session.v1";
const S = {
  items: [], loaded: false, offset: 0, event: "연말 나눔 경매",
  me: null, filter: "all", prevPrice: {}, detail: null, detailId: null, busy: false,
  schedule: { startAt: null, wishEndAt: null }, myWishes: {},
  live: null, promoOpen: false, lbusy: false, viewing: false,
};
let conn = null;
// 일정은 서버 시각 기준으로 매번 계산
const started = () => !S.schedule.startAt || now() >= S.schedule.startAt;
const liveDone = () => !!(S.live && !S.live.on && S.live.queue && S.live.queue.length && S.live.queue.every((q) => q.state === "sold" || q.state === "pass")); // 라이브 물품이 모두 낙찰·유찰로 끝남
const wishOpen = () => !started() && (!S.schedule.wishEndAt || now() < S.schedule.wishEndAt);
const now = () => Date.now() + S.offset;
const maskEmp = (e) => (e ? e.slice(0, 2) + "**" + e.slice(4) : "");

function loadMe() { try { return JSON.parse(localStorage.getItem(LS) || "null"); } catch (e) { return null; } }
function saveMe(v) { try { v ? localStorage.setItem(LS, JSON.stringify(v)) : localStorage.removeItem(LS); } catch (e) {} }

async function api(path, opts = {}) {
  const headers = { "content-type": "application/json", ...(opts.headers || {}) };
  if (S.me?.token) headers.authorization = "Bearer " + S.me.token;
  const r = await fetch(path, { ...opts, headers, cache: "no-store" });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && S.me) { S.me = null; saveMe(null); render(); }
  if (!r.ok) throw Object.assign(new Error(data.error || "요청에 실패했습니다."), { status: r.status, data });
  return data;
}

function st(it) {
  const left = it.endAt - now();
  const closed = left <= 0 || it.status !== "live";
  const mineTop = !!(S.me && it.top && it.top.pid === S.me.pid);
  const mineIn = !!(S.me && S.myItems && S.myItems.has(it.id));
  const pre = !started() && !closed;
  return { left, closed, sold: !!it.top, mineTop, mineIn, pre, myWish: S.myWishes[it.id] || null, liked: it.id in S.myWishes };
}

/* ---------------- boot ---------------- */
async function boot() {
  S.me = loadMe();
  S.myItems = new Set(JSON.parse(localStorage.getItem(LS + ".items") || "[]"));
  if (S.me) { try { const m = await api("/api/me"); S.me.isAdmin = !!m.isAdmin; saveMe(S.me); await loadMy(); } catch (e) { if (e.status === 401) { S.me = null; saveMe(null); } } }
  conn = connectLive({
    onOpen: () => { if (S.viewing) conn.send({ t: "view", on: true }); },
    onMsg: onLiveMsg,
    onState: (d) => {
      S.offset = d.now - Date.now();
      if (d.live) S.live = d.live;
      const before = S.loaded ? S.items : null;
      S.items = d.items; S.loaded = true;
      if (d.notice !== undefined) S.notice = d.notice;
      if (before) for (const it of d.items) checkOutbid(before.find((x) => x.id === it.id), it);
      if (d.schedule) S.schedule = d.schedule;
      applyFavicon(d.faviconVer);
      if (d.eventName && d.eventName !== S.event) { S.event = d.eventName; $("#eventName").textContent = d.eventName; document.title = d.eventName; }
      if (S.detailId) loadDetail(S.detailId);
      render();
    },
    onItem: (d) => {
      S.offset = d.now - Date.now();
      const i = S.items.findIndex((x) => x.id === d.item.id);
      checkOutbid(i >= 0 ? S.items[i] : null, d.item);
      if (i >= 0) S.items[i] = d.item; else S.items.push(d.item);
      if (d.bid && S.detail && S.detail.item?.id === d.item.id) {
        // 상세 화면을 보고 있으면 서버에 다시 묻지 않고 새 입찰만 끼워 넣음
        S.detail.item = d.item;
        S.detail.bids = [d.bid, ...S.detail.bids].sort((a, b) => b.amount - a.amount || a.at - b.at);
        if (S.me && d.bid.pid === S.me.pid) rememberMine(d.item.id);
      }
      render();
    },
    onStatus: (ok) => { const el = $("#live"); el.classList.toggle("off", !ok); el.lastElementChild.textContent = ok ? "연결 원활" : "재연결 중"; },
  });
  window.addEventListener("hashchange", () => { render(); window.scrollTo(0, 0); });
  setInterval(tick, 1000);
  setInterval(() => { if (S.live && S.live.phase === "countdown" && route().v === "live") updateLive(); }, 200);
  render();
}
async function loadMy() {
  try { const r = await api("/api/my"); S.myWishes = r.wishes || {}; r.bidItems.forEach((id) => S.myItems.add(id)); } catch (e) {}
}
/* ---------------- 추월 알림 ---------------- */
function checkOutbid(prev, it) {
  if (!S.me || !prev || !prev.top || !it.top || it.live) return;
  if (prev.top.pid !== S.me.pid || it.top.pid === S.me.pid) return; // 내가 최고가였다가 다른 사람에게 넘어간 경우만
  if (it.endAt - now() <= 0) return;
  outbidAlert(it);
}
let titleT = null, baseTitle = "";
function outbidAlert(it) {
  try { if (navigator.vibrate) navigator.vibrate([90, 60, 90]); } catch (e) {}
  // 다른 탭을 보고 있으면 탭 제목을 깜빡여서 알려 줌
  if (document.hidden && !titleT) {
    baseTitle = document.title; let on = false;
    titleT = setInterval(() => { on = !on; document.title = on ? "(!) 추월당했어요" : baseTitle; }, 900);
  }
  const viewing = route().v === "item" && route().id === it.id;
  const box = $("#alerts") || document.body.appendChild(Object.assign(document.createElement("div"), { id: "alerts" }));
  const old = box.querySelector(`[data-id="${CSS.escape(it.id)}"]`); if (old) old.remove();
  const a = document.createElement("div");
  a.className = "alert"; a.dataset.id = it.id;
  a.innerHTML = `<div class="al-body"><b>누군가 더 높게 불렀어요!</b><span class="al-item"></span><span class="al-meta"></span></div>
    <div class="al-btns">${viewing ? "" : `<button class="btn sm" data-go>바로 가기</button>`}<button class="al-x" aria-label="닫기">✕</button></div>`;
  $(".al-item", a).textContent = it.name;
  const meta = $(".al-meta", a);
  const upd = () => { const l = it.endAt - now(); meta.textContent = `현재 ${won(it.top.amount)} · ${l > 0 ? countdown(l) + " 남음" : "마감"}`; };
  upd(); const t = setInterval(upd, 1000);
  const close = () => { clearInterval(t); a.classList.add("out"); setTimeout(() => a.remove(), 250); };
  $(".al-x", a).onclick = close;
  const go = $("[data-go]", a); if (go) go.onclick = () => { location.hash = "item-" + it.id; close(); };
  box.prepend(a);
  while (box.children.length > 3) box.lastElementChild.remove();
  setTimeout(close, 12000);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && titleT) { clearInterval(titleT); titleT = null; document.title = baseTitle || document.title; } });

function rememberMine(itemId) {
  S.myItems.add(itemId);
  try { localStorage.setItem(LS + ".items", JSON.stringify([...S.myItems])); } catch (e) {}
}

/* ---------------- routing / render ---------------- */
const route = () => { const h = location.hash.slice(1); return h.startsWith("item-") ? { v: "item", id: h.slice(5) } : h === "live" ? { v: "live" } : { v: "list" }; };

function render() {
  renderWho();
  const app = $("#app");
  if (!S.me) { renderLogin(app); return; }
  const r = route();
  setViewing(r.v === "live");
  if (r.v === "live") { renderLive(app); return; }
  if (r.v === "item") { if (S.detailId !== r.id) { S.detailId = r.id; S.detail = null; loadDetail(r.id); } renderItem(app, r.id); return; }
  S.detailId = null;
  renderList(app);
}
function renderWho() {
  const w = $("#who");
  w.innerHTML = S.me && route().v === "live" ? `<a class="hbtn" href="#">← 경매 목록</a>` : S.me ? `<span>사번 ${esc(S.me.emp)}</span>${S.me.isAdmin ? `<a class="hbtn" href="/admin.html">관리자</a>` : ""}<button class="hbtn" id="logout">로그아웃</button>` : "";
  const b = $("#logout");
  if (b) b.onclick = async () => {
    if (!(await modal({ title: "로그아웃", body: "로그아웃할까요?\n입찰 내역은 그대로 남아 있습니다.", ok: "로그아웃" }))) return;
    S.me = null; saveMe(null); location.hash = ""; $("#app").dataset.view = ""; render();
  };
}

/* ---------------- login ---------------- */
function renderLogin(app) {
  if (app.dataset.view === "login") return;
  app.dataset.view = "login";
  app.innerHTML = `<div class="login"><form class="lcard" id="lf" novalidate>
    <img class="lg-logo" src="/logo.png" alt="유한 경매">
    <h2>경매 입장하기</h2>
    <label class="f" for="emp">사번 (6자리)</label>
    <input class="t" id="emp" inputmode="numeric" maxlength="6" placeholder="예) 123456" autocomplete="off">
    <label class="f" for="ph">휴대폰 번호</label>
    <input class="t" id="ph" inputmode="tel" maxlength="13" placeholder="010-0000-0000" autocomplete="tel">
    <label class="agree"><input type="checkbox" id="ag"><span>낙찰자 확인과 수령 안내 연락을 위해 사번과 휴대폰 번호를 수집하며, 경매 종료 후 안내가 끝나면 삭제하는 것에 동의합니다.</span></label>
    <button class="btn" style="width:100%" id="lgo">입장하기</button>
    <div class="msg err" id="lmsg"></div>
  </form></div>`;
  const ph = $("#ph"), emp = $("#emp");
  ph.addEventListener("input", () => { const d = digits(ph.value).slice(0, 11); ph.value = d.length > 7 ? d.replace(/(\d{3})(\d{4})(\d{0,4})/, "$1-$2-$3") : d.length > 3 ? d.replace(/(\d{3})(\d{0,4})/, "$1-$2") : d; });
  emp.addEventListener("input", () => (emp.value = digits(emp.value).slice(0, 6)));
  $("#lf").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#lmsg"), e6 = emp.value.trim(), p = digits(ph.value);
    if (!/^\d{6}$/.test(e6)) { msg.textContent = "사번 6자리를 정확히 입력해 주세요."; emp.focus(); return; }
    if (!/^01[016789]\d{7,8}$/.test(p)) { msg.textContent = "휴대폰 번호를 정확히 입력해 주세요."; ph.focus(); return; }
    if (!$("#ag").checked) { msg.textContent = "개인정보 수집에 동의해 주세요."; return; }
    const ok = await modal({ title: "입력하신 정보가 맞나요?", body: `사번  ${e6}\n휴대폰  ${p.replace(/(\d{3})(\d{3,4})(\d{4})/, "$1-$2-$3")}\n\n낙찰되면 담당자가 이 번호로 연락드려요.\n번호가 틀리면 낙찰 안내를 받을 수 없어요.`, ok: "맞아요, 입장할게요", cancel: "다시 입력" });
    if (!ok) { ph.focus(); return; }
    $("#lgo").disabled = true;
    try {
      const r = await api("/api/login", { method: "POST", body: JSON.stringify({ emp: e6, phone: p, agree: true }) });
      S.me = { token: r.token, emp: r.emp, pid: r.pid, isAdmin: !!r.isAdmin }; saveMe(S.me); await loadMy();
      app.dataset.view = ""; render(); toast("환영합니다! 경매에 참여해 보세요.");
    } catch (err) { msg.textContent = err.message; $("#lgo").disabled = false; }
  });
}

/* ---------------- list ---------------- */
function badge(it, s, card = false) {
  if (s.closed) return s.sold ? `<span class="badge b-done">낙찰완료</span>` : `<span class="badge b-none">유찰</span>`;
  if (it.live && !s.pre) return `<span class="badge b-soon">라이브</span>`;
  if (s.pre) { const st = wishOpen() ? "" : `<span class="badge b-none">경매 전</span>`; return it.live && !card ? `<span class="bstack"><span class="badge b-soon">라이브</span>${st}</span>` : st; }
  if (it.extended) return `<span class="badge b-soon">🔥 연장전</span>`;
  if (s.left < 3600e3) return `<span class="badge b-soon">마감임박</span>`;
  return `<span class="badge b-live">진행중</span>`;
}
function renderList(app) {
  if (app.dataset.view !== "list") {
    app.dataset.view = "list";
    app.innerHTML = `<div class="wrap"><section class="hero"><h1>마음을 나누는 <em>유한 경매</em></h1><p>임직원이 기부한 물품을 경매로 나눕니다. 수익금은 전액 기부됩니다.</p>
      <div id="sched"></div><div id="livePromo"></div><div id="notice"></div><div class="filters" id="filters"></div></section><div class="grid" id="grid"></div>
      <section class="live-sec hidden" id="liveSec"><div class="sec-div"><b>🔴 라이브 경매 물품</b><span id="liveSecWhen"></span></div><div class="grid" id="gridLive"></div></section></div>`;
  }
  // 온라인 경매 물품은 위 목록, 라이브 경매 물품은 구분선 아래 따로
  const all = S.items.map((it) => [it, st(it)]);
  const rows = all.filter(([it]) => !it.live);
  const liveRows = all.filter(([it]) => it.live);
  $("#sched").innerHTML = schedBanner();
  renderPromo();
  renderNotice();
  const live = rows.filter(([, s]) => !s.closed && !s.pre).length;
  const total = S.items.reduce((a, it) => a + (it.top ? it.top.amount : 0), 0);
  const bids = rows.reduce((a, [it]) => a + it.bidCount, 0);
  const myTop = rows.filter(([, s]) => s.mineTop).length;
  if ($("#stats")) $("#stats").innerHTML = `<div class="stat"><b>${rows.length}</b><span>전체 물품</span></div>${started() ? `<div class="stat"><b>${live}</b><span>진행중</span></div>` : `<div class="stat"><b>${rows.filter(([, s]) => s.liked).length}</b><span>내가 관심 있는 물품</span></div>`}${S.me?.isAdmin ? `<div class="stat"><b>${bids}</b><span>총 입찰</span></div>` : ""}<div class="stat"><b>${total.toLocaleString("ko-KR")}</b><span>현재 모금액(원)</span></div>${myTop ? `<div class="stat hl"><b>${myTop}</b><span>내가 최고가인 물품</span></div>` : ""}`;
  const F = started() ? [["all", "전체"], ["live", "진행중"], ["mine", "내 입찰"], ["done", "종료"]] : [["all", "전체"], ["mine", "♥ 내 관심"]];
  $("#filters").innerHTML = F.map(([k, l]) => `<button class="chip ${S.filter === k ? "on" : ""}" data-f="${k}">${l}</button>`).join("");
  $$("#filters button").forEach((b) => (b.onclick = () => { S.filter = b.dataset.f; renderList(app); }));
  const grid = $("#grid");
  if (!S.loaded) { grid.innerHTML = `<div class="center" style="grid-column:1/-1">불러오는 중…</div>`; grid.dataset.sig = ""; return; }
  const shown = rows.filter(([, s]) => S.filter === "all" || (S.filter === "live" && !s.closed && !s.pre) || (S.filter === "done" && s.closed) || (S.filter === "mine" && (s.mineIn || s.mineTop || (s.pre && s.liked))));
  if (!rows.length || !shown.length) {
    grid.dataset.sig = "";
    grid.innerHTML = `<div class="center" style="grid-column:1/-1">${rows.length ? "해당하는 물품이 없습니다." : "아직 등록된 물품이 없습니다."}</div>`;
  } else fillGrid(grid, shown);
  // 라이브 경매 물품: '전체'에서는 모두, '내 관심'에서는 관심 누른 것만
  const liveShown = S.filter === "all" ? liveRows : S.filter === "mine" ? liveRows.filter(([, s]) => s.pre && s.liked) : [];
  $("#liveSec").classList.toggle("hidden", !liveShown.length);
  if (liveShown.length) {
    $("#liveSec .sec-div b").textContent = liveDone() ? "🔴 라이브 경매 결과" : "🔴 라이브 경매 물품";
    $("#liveSecWhen").textContent = liveDone() ? "" : S.live?.at ? `${startWhen(S.live.at)} 방송` : "";
    fillGrid($("#gridLive"), liveShown);
  }
}
function fillGrid(grid, shown) {
  const sig = shown.map(([it]) => `${it.id}:${it.imgVer}`).join("|");
  if (grid.dataset.sig !== sig) {
    grid.dataset.sig = sig;
    grid.innerHTML = shown.map(([it]) => `<button class="card" data-id="${esc(it.id)}">
      <div class="thumb">${imgUrl(it) ? `<img alt="" loading="lazy" src="${imgUrl(it)}">` : GIFT_PH}<span class="bslot"></span><div class="stamp hidden"><span></span></div></div>
      <div class="cbody"><div class="cname"></div><div class="tagslot"></div>
      <div class="prow"><div><div class="plabel"></div><div class="price"></div></div></div>
      <div class="meta"><span class="cnt"></span><span class="cd"></span></div></div></button>`).join("");
    $$(".card", grid).forEach((c) => (c.onclick = () => (location.hash = "item-" + c.dataset.id)));
  }
  for (const [it, s] of shown) {
    const c = grid.querySelector(`.card[data-id="${CSS.escape(it.id)}"]`); if (!c) continue;
    c.classList.toggle("closed", s.closed);
    nameBreak($(".cname", c), it.name);
    const lvNow = it.live && S.live?.on && S.live.item?.id === it.id && !s.closed;
    $(".bslot", c).innerHTML = it.live ? (s.closed ? badge(it, s, true) : lvNow ? `<span class="badge b-soon">지금 경매 중</span>` : "") : badge(it, s, true);
    const stamp = $(".stamp", c); stamp.classList.toggle("hidden", !s.closed); stamp.classList.toggle("gray", !s.sold);
    stamp.firstElementChild.textContent = s.sold ? "낙찰완료" : "유찰";
    const lvPrice = it.live && !s.pre && !s.closed; // 라이브 물품: 방송 전에는 시작가만
    $(".plabel", c).textContent = s.pre ? "" : s.closed ? (s.sold ? "낙찰가" : "시작가") : lvNow && it.top ? "현재 최고가" : it.top && !it.live ? "현재 최고가" : "시작가";
    $(".plabel", c).classList.toggle("hidden", s.pre);
    const pe = $(".price", c), p = it.top && (!it.live || lvNow || s.closed) ? it.top.amount : it.start;
    pe.textContent = s.pre ? preStartText(it) : lvPrice && !lvNow && !it.start ? "미정" : won(p);
    pe.classList.toggle("pre", s.pre);
    if (!s.pre) flashIfChanged(pe, "l:" + it.id, p);
    $(".cnt", c).textContent = s.pre ? `관심 ${it.wishCount}명` : it.live ? (s.closed ? "" : "라이브 경매") : `입찰 ${it.bidCount}건`;
    const cd = $(".cd", c);
    if (it.live) { delete cd.dataset.end; cd.textContent = ""; } else { cd.dataset.end = it.endAt; updateCd(cd); }
    $(".tagslot", c).innerHTML = s.pre ? (s.liked ? `<span class="mine">관심 있어요</span>` : "") : s.mineTop ? `<span class="mine">${s.closed ? "내가 낙찰" : "내가 최고가"}</span>` : s.mineIn && !s.closed && !it.live ? `<span class="mine out">더 높은 입찰 발생</span>` : "";
  }
}
// 물품 이름이 두 줄이 될 때 낱말 덩어리 기준으로 자연스럽게 나눔
// 예) 조니워커 블루라벨 2026 / 말띠 에디션 · 히비키 재패니즈 하모니 / 마스터스 셀렉트
function splitName(name) { // 나눌 후보를 좋은 순서대로
  const w = name.trim().split(/\s+/);
  if (w.length < 2) return [];
  const len = (x) => [...x].reduce((a, ch) => a + (/[\u3131-\uD7A3]/.test(ch) ? 1 : 0.6), 0);
  const at = (i) => [w.slice(0, i).join(" "), w.slice(i).join(" ")];
  const out = [];
  // 1) 중간에 연도·숫자 낱말이 있고 뒤에 두 낱말 이상 남으면 그 뒤에서 나눔
  for (let i = 1; i < w.length - 2; i++) if (/^\d{2,4}(년)?$/.test(w[i])) out.push(at(i + 1));
  // 2) 두 줄 길이가 비슷한 순서 (같으면 첫 줄이 긴 쪽)
  const cand = [];
  for (let i = 1; i < w.length; i++) { const a = len(w.slice(0, i).join(" ")), b = len(w.slice(i).join(" ")); cand.push({ i, score: Math.abs(a - b) + (a < b ? 0.5 : 0) }); }
  cand.sort((x, y) => x.score - y.score).forEach((c) => out.push(at(c.i)));
  return out;
}
function nameBreak(el, name) {
  const key = name + "|" + el.clientWidth;
  if (el.dataset.nb === key) return;
  el.dataset.nb = key;
  el.textContent = name;
  const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
  const h = () => { el.style.minHeight = "0"; el.style.webkitLineClamp = "unset"; const v = el.offsetHeight; el.style.minHeight = ""; el.style.webkitLineClamp = ""; return v; };
  if (h() <= lh * 1.5) return; // 한 줄에 들어가면 그대로
  for (const [a, b] of splitName(name)) {
    el.innerHTML = `<span class="nl">${esc(a)}</span> <span class="nl">${esc(b)}</span>`;
    if (h() <= lh * 2.5) return; // 두 줄 안에 깔끔하게 들어가면 이걸로
  }
  el.textContent = name; // 어떤 방법도 안 맞으면 낱말 단위로 자연 줄바꿈
}
function flashIfChanged(el, key, v) {
  if (S.prevPrice[key] != null && S.prevPrice[key] !== v) { el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); }
  S.prevPrice[key] = v;
}
function renderNotice() {
  const el = $("#notice"); if (!el) return;
  const text = (S.notice || "").trim();
  let hidden = false; try { hidden = sessionStorage.getItem("notice.hide") === text; } catch (e) {}
  if (!text) { el.innerHTML = ""; return; }
  if (el.dataset.text === text + hidden) return;
  el.dataset.text = text + hidden;
  if (hidden) { el.innerHTML = `<button class="notice-open">입찰 안내 보기</button>`; $(".notice-open", el).onclick = () => { try { sessionStorage.removeItem("notice.hide"); } catch (e) {} el.dataset.text = ""; renderNotice(); }; return; }
  el.innerHTML = `<div class="notice"><div class="nt-h"><span class="nt-ic">!</span><b>입찰 안내</b><span class="nt-sub">입찰 전에 꼭 확인해 주세요</span><button class="nt-x" aria-label="접기">접기</button></div><ol class="nt-list"></ol></div>`;
  const ul = $("ol", el);
  text.split("\n").map((l) => l.trim()).filter(Boolean).forEach((l, i) => {
    const li = document.createElement("li");
    const num = document.createElement("span"); num.className = "nt-n"; num.textContent = i + 1;
    const body = document.createElement("div");
    li.append(num, body);
    // **굵게** 표시만 지원 (나머지는 그대로 글자로)
    l.replace(/^[-•·]\s*/, "").split(/(\*\*[^*]+\*\*)/).forEach((part) => {
      if (/^\*\*[^*]+\*\*$/.test(part)) { const b = document.createElement("b"); b.textContent = part.slice(2, -2); body.appendChild(b); }
      else if (part) body.appendChild(document.createTextNode(part));
    });
    ul.appendChild(li);
  });
  $(".nt-x", el).onclick = () => { try { sessionStorage.setItem("notice.hide", text); } catch (e) {} el.dataset.text = ""; renderNotice(); };
}
function schedBanner() {
  const sc = S.schedule;
  if (!sc.startAt) return "";
  if (started()) return "";
  if (S.live && S.live.queue && S.live.queue.length && !S.live.on) return ""; // 라이브 예고 카드와 한 박스로 합쳐서 보여 줌
  const dd = dday(sc.startAt);
  return `<div class="sched sched-c"><b class="sc-t">${wishOpen() ? "🎁 마음에 드는 물품에 ♥를 눌러 주세요" : "⏳ 곧 경매가 시작돼요"}</b>
    <div class="sc-dd">${dd === "D-DAY" ? "오늘 경매가 시작돼요!" : `<span>경매 시작까지</span><em>${dd}</em><span>!</span>`}</div>
    <div class="sc-date">${periodText(sc.startAt)}</div></div>`;
}
// 경매 기간: 2026.12.28(월) ~ 12.31(목)
// 끝나는 날 = 일반 물품 마감 시각과 라이브 방송일 중 가장 늦은 날
// 경매 시작 전 카드 가격 자리: 시작가가 있으면 "30,000원부터 시작", 0이면 "12월 28일 공개 예정"
function preStartText(it) {
  if (it.start > 0) return `시작가: ${won(it.start)}`;
  const at = S.schedule.startAt;
  if (!at) return "시작가 공개 예정";
  const d = new Date(at); return `${d.getMonth() + 1}월 ${d.getDate()}일 공개 예정`;
}
// 12월 28일 오전 8시 (분이 있으면 오전 8시 30분)
function startWhen(ms) {
  const d = new Date(ms), h = d.getHours(), m = d.getMinutes();
  return `${d.getMonth() + 1}월 ${d.getDate()}일(${"일월화수목금토"[d.getDay()]}) ${h < 12 ? "오전" : "오후"} ${h % 12 || 12}시${m ? ` ${m}분` : ""}`;
}
// 짧은 날짜·시각: 12.28(월) / 오전 8시, 낮 12시 30분
const shortDay = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}.${pad(d.getDate())}(${"일월화수목금토"[d.getDay()]})`; };
const koTime = (ms) => { const d = new Date(ms), h = d.getHours(), m = d.getMinutes(); return `${h < 12 ? "오전" : h === 12 ? "낮" : "오후"} ${h % 12 || 12}시${m ? ` ${m}분` : ""}`; };
function auctionEnd() {
  const ends = S.items.filter((i) => !i.live && i.endAt).map((i) => i.endAt);
  return ends.length ? Math.max(...ends) : 0;
}
function periodText(startAt) {
  const day = (ms, y) => { const d = new Date(ms); return `${y ? d.getFullYear() + "." : ""}${pad(d.getMonth() + 1)}.${pad(d.getDate())}(${"일월화수목금토"[d.getDay()]})`; };
  const ends = S.items.filter((i) => !i.live && i.endAt).map((i) => i.endAt);
  if (S.live && S.live.at) ends.push(S.live.at);
  const end = ends.length ? Math.max(...ends) : 0;
  const sameDay = end && new Date(end).toDateString() === new Date(startAt).toDateString();
  return end > startAt && !sameDay ? `${day(startAt, true)} ~ ${day(end)}` : day(startAt, true);
}
function updateCd(el) {
  if (el.dataset.start) { const l = Number(el.dataset.start) - now(); el.textContent = l > 0 ? countdown(l) + " 남음" : "시작!"; return; }
  if (!started() && el.dataset.end) { el.textContent = ""; el.classList.remove("urgent"); return; } // 시작 시각은 위 배너에 있음
  const left = Number(el.dataset.end) - now();
  if (left <= 0) { el.textContent = "경매 종료"; el.classList.remove("urgent"); return; }
  el.textContent = countdown(left) + " 남음"; el.classList.toggle("urgent", left < 3600e3);
}

/* ---------------- detail ---------------- */
let detailSeq = 0;
async function loadDetail(id) {
  const seq = ++detailSeq;
  try {
    const d = await api("/api/items/" + encodeURIComponent(id));
    if (seq !== detailSeq || S.detailId !== id) return;
    S.detail = d;
    if (S.me && d.bids.some((b) => b.pid === S.me.pid)) rememberMine(id);
    if (route().v === "item") renderItem($("#app"), id);
  } catch (e) {
    if (e.status === 404 && S.detailId === id) { S.detail = { missing: true }; renderItem($("#app"), id); }
  }
}
function renderItem(app, id) {
  const it = S.items.find((x) => x.id === id) || S.detail?.item;
  if (!it) {
    if (S.loaded && (S.detail?.missing || S.items.length)) {
      app.dataset.view = "missing";
      app.innerHTML = `<div class="wrap"><button class="back" id="back2">← 전체 목록</button><div class="center">물품을 찾을 수 없습니다.</div></div>`;
      $("#back2").onclick = () => (location.hash = "");
    }
    return;
  }
  const s = st(it);
  const view = `item:${id}:${it.imgVer}`;
  if (S.detail && S.detail.item?.id === id && S.detail.item.photoVer !== it.photoVer) loadDetail(id);
  if (app.dataset.view !== view) {
    app.dataset.view = view;
    app.innerHTML = `<div class="wrap"><button class="back" id="back">← 전체 목록</button>
    <div class="pdp">
      <div class="pdp-thumb"><div class="dimg">${imgUrl(it) ? `<img alt="" src="${imgUrl(it)}">` : GIFT_PH}<span class="bslot"></span></div></div>
      <aside class="pdp-aside" id="aside">
        <div class="dtitle" id="dname"></div>
        <div style="color:var(--muted);font-size:13px" id="ddonor"></div>
        <div class="panel" style="margin-top:12px" id="bidPanel">
          <div class="plabel" id="dplabel"></div>
          <div class="dprice price" id="dprice"></div>
          <dl class="kv"><dt id="dstartRow">경매 시작</dt><dd id="dstartRow2"><b id="dstartAt"></b></dd><dt>시작가</dt><dd id="dstart"></dd><dt>마감</dt><dd id="dend"></dd><dt id="cdLabel">남은 시간</dt><dd><span class="cd" id="dcd"></span></dd></dl>
          <div class="note red hidden" id="extNote" style="margin:0 0 10px">🔥 <b>연장전!</b><br>마감 직전 입찰이 들어와 시간이 늘어났어요.<br>${S.schedule.extendSeconds || 30}초 동안 새 입찰이 없으면 끝나요.</div>
          <div id="bidArea"></div>
        </div>
        <div class="hist"><h3>입찰 현황 <span id="hcount" style="color:var(--muted);font-weight:400"></span></h3><ol id="hist"></ol></div>
      </aside>
      <section class="pdp-detail">
        <h2 class="pdp-tab">상품 상세</h2>
        <div class="ddesc" id="ddesc"></div>
        <div class="dphotos" id="dphotos"></div>
      </section>
    </div></div>
    <div class="mbar" id="mbar"><div><div class="plabel" id="mlabel"></div><div class="mprice" id="mprice"></div></div><div class="spacer"></div><span class="cd" id="mcd"></span><button class="btn" id="mgo">입찰하기</button></div>`;
    $("#back").onclick = () => (location.hash = "");
    $("#mgo").onclick = () => { if ($("#likeBtn")) return $("#likeBtn").click(); $("#bidPanel").scrollIntoView({ behavior: "smooth", block: "center" }); setTimeout(() => ($("#amt") || $("#wamt"))?.focus({ preventScroll: true }), 400); };
    if (window.IntersectionObserver) {
      S.panelVisible = false;
      new IntersectionObserver((es) => { S.panelVisible = es[0].isIntersecting; updateMbar(); }).observe($("#bidPanel"));
    }
  }
  renderPhotos(it);
  updateMbar();
  $("#dname").textContent = it.name;
  $("#ddonor").textContent = it.donor ? `기부: ${it.donor}` : "";
  $("#ddesc").textContent = it.description || "";
  $(".dimg .bslot").innerHTML = badge(it, s);
  $("#dplabel").textContent = s.closed ? (s.sold ? "낙찰가" : "유찰") : it.top ? "현재 최고가" : "시작가";
  const p = it.top ? it.top.amount : it.start;
  $("#dprice").textContent = s.pre && !it.top && !it.start ? "추후 공개" : it.live && !it.top && !it.start ? "미정" : won(p); flashIfChanged($("#dprice"), "d:" + it.id, p);
  $("#dstart").textContent = s.pre && !it.start ? "추후 공개" : it.live && !it.start ? "미정" : won(it.start); 
  $("#dend").innerHTML = it.extended ? `<s style="color:var(--muted)">${esc(fmtDTfull(it.baseEndAt))}</s> → <b style="color:var(--red)">${esc(fmtDTs(it.endAt))} 🔥연장</b>` : esc(fmtDTfull(it.endAt));
  $("#dstartRow").classList.toggle("hidden", !s.pre); $("#dstartRow2").classList.toggle("hidden", !s.pre);
  if (s.pre) $("#dstartAt").textContent = fmtDTfull(S.schedule.startAt);
  const cd = $("#dcd"); cd.dataset.end = it.endAt; updateCd(cd);
  $("#cdLabel").textContent = s.pre ? "시작까지" : "남은 시간";
  if (s.pre) { cd.dataset.start = S.schedule.startAt; updateCd(cd); } else delete cd.dataset.start;
  $("#extNote").classList.toggle("hidden", !(it.extended && !s.closed));
  // 경매 시작 전: 시작가가 희망가에 영향을 주지 않도록 가격 정보는 숨기고 희망가 박스만 보여 줌
  ["#dplabel", "#dprice"].forEach((q) => $(q).classList.toggle("hidden", s.pre));
  $("#bidPanel dl.kv").classList.toggle("hidden", s.pre);

  const bids = S.detail && S.detail.item?.id === id ? S.detail.bids : null;
  $(".hist").classList.toggle("hidden", !!it.live && !s.pre);
  if (it.live && s.closed) { ["#dplabel", "#dprice"].forEach((q) => $(q).classList.add("hidden")); $("#bidPanel dl.kv").classList.add("hidden"); }
  $(".hist h3").firstChild.textContent = s.pre ? "관심 현황 " : "입찰 현황 ";
  $("#hcount").textContent = s.pre ? "" : bids ? `${bids.length}건` : "";
  if (s.pre) { // 경매 시작 전에는 입찰 기록이 있어도 금액을 보여 주지 않고 관심 인원만
    $("#hist").innerHTML = `<li class="empty">${it.wishCount ? `<b>${it.wishCount}명</b>이 이 물품에 관심 있어요 👀` : "아직 관심을 누른 사람이 없어요."}</li>`;
  } else
  $("#hist").innerHTML = !bids ? `<li class="empty">불러오는 중…</li>` : bids.length
    ? bids.map((b, i) => `<li class="${i === 0 ? "top" : ""}"><span>${i === 0 ? (s.closed ? "🏆 " : "👑 ") : ""}${S.me && b.pid === S.me.pid ? `<b>나</b> (${esc(b.emp)})` : esc(b.emp)}</span><span>${won(b.amount)}</span><span style="color:var(--muted)">${(() => { const d = new Date(b.at); return `${d.getMonth() + 1}/${d.getDate()}`; })()}</span></li>`).join("")
    : `<li class="empty">${it.live ? "방송에서 손든 기록이 여기에 보여요." : "첫 입찰자가 되어 보세요!"}</li>`;

  const area = $("#bidArea");
  $("#bidPanel dl.kv").classList.toggle("hidden", s.pre || !!it.live);
  if (s.pre) { renderWish(area, it, s); return; }
  if (it.live && !s.closed) {
    const lv = S.live || {}, mode = "live:" + !!lv.on + ":" + it.step + ":" + it.start;
    if (area.dataset.mode !== mode) {
      area.dataset.mode = mode;
      // 방송 중에는 안내 박스 없이 '라이브 들어가기' 버튼만
      area.innerHTML = lv.on ? `<a class="btn lv-go2" href="#live">▶ 라이브 들어가기</a>` : `<div class="lv-detail"><b>🔴 라이브 방송 경매 품목이에요</b><br>${lv.at ? `<i>${esc(startWhen(lv.at))}부터</i> <i>라이브 경매에서 판매할 예정이에요!</i>` : "라이브 경매에서 판매할 예정이에요!"}</div>
`;
    }
    return;
  }
  if (s.closed) {
    const mode = "closed:" + (it.top ? it.top.pid : "") + ":" + s.mineTop;
    if (area.dataset.mode !== mode) {
      area.dataset.mode = mode;
      area.innerHTML = !s.sold
        ? `<div class="closedbox none"><b>경매 종료 · 유찰</b><div style="font-size:13px;margin-top:4px;opacity:.85">입찰자가 없어 유찰되었습니다.</div></div>`
        : s.mineTop
          ? `<div class="closedbox win"><b>♥ 축하합니다! 낙찰되셨습니다.</b><div style="font-size:13px;margin-top:4px">낙찰가 ${won(it.top.amount)} · 수령 방법은 담당자가 따로 안내해 드립니다.</div></div>`
          : `<div class="closedbox"><b>경매 종료 · 낙찰완료</b><div style="font-size:13px;margin-top:4px;opacity:.85">낙찰자 ${esc(it.top.emp)} · ${won(it.top.amount)}<br>더 이상 입찰할 수 없습니다.</div></div>`;
    }
    return;
  }
  const RAISES = it.raises && it.raises.length ? it.raises : [1000, 3000, 5000, 10000];
  const rsig = "open:" + RAISES.join(",");
  if (area.dataset.mode !== rsig) {
    area.dataset.mode = rsig;
    area.innerHTML = `<div id="mystate"></div>
      <div class="tapnote">버튼을 누르면 <b>바로 입찰</b>돼요.<br>실수로 누르셨다면 마감 전에 담당자에게 알려 주세요.</div>
      <button class="btn tapfirst hidden" id="tapStart"></button>
      <div class="taps" id="taps">${RAISES.map((r) => `<button class="tap" data-r="${r}"><b>${raiseLabel(r)}</b></button>`).join("")}</div>
      <div class="msg" id="bmsg"></div>`;
    $$("#taps .tap").forEach((b) => (b.onclick = () => doBid(id, Number(b.dataset.amt))));
    $("#tapStart").onclick = () => doBid(id, Number($("#tapStart").dataset.amt));
  }
  const base = it.top ? it.top.amount : it.start;
  const fs = $("#tapStart");
  fs.classList.toggle("hidden", !!it.top);
  if (!it.top) { fs.dataset.amt = it.minNext; fs.textContent = `시작가 ${won(it.minNext)}에 첫 입찰`; }
  $$("#taps .tap").forEach((b) => {
    const r = Number(b.dataset.r), amt = base + r;
    const ok = amt >= it.minNext;
    b.dataset.amt = amt;
    b.disabled = S.busy || s.mineTop || !ok;
  });
  fs.disabled = S.busy || s.mineTop;
  if (!s.mineTop && $("#bmsg").classList.contains("ok")) { $("#bmsg").className = "msg"; $("#bmsg").textContent = ""; }
  $("#mystate").innerHTML = s.mineTop ? `<div class="note" style="margin-top:0">현재 회원님이 최고가 입찰자입니다.<br>다른 분이 올리면 다시 입찰할 수 있어요.</div>`
    : s.mineIn ? `<div class="note red" style="margin-top:0">다른 분이 더 높은 금액으로 입찰했습니다!</div>` : "";
}

function renderPhotos(it) {
  const box = $("#dphotos"); if (!box) return;
  const ids = S.detail && S.detail.item?.id === it.id ? S.detail.photos || [] : null;
  const sig = ids ? ids.join(",") : "loading";
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.innerHTML = ids === null ? "" : ids.length
    ? ids.map((pid) => `<img alt="상세 사진" loading="lazy" src="/api/photo/${pid}">`).join("")
    : (it.description ? "" : `<div class="center" style="padding:40px 0">등록된 상세 사진이 없습니다.</div>`);
}
function updateMbar() {
  const bar = $("#mbar"); if (!bar) return;
  const it = S.items.find((x) => x.id === S.detailId); if (!it) return;
  const s = st(it);
  bar.classList.toggle("show", !S.panelVisible);
  $("#mlabel").textContent = s.closed ? (s.sold ? "낙찰가" : "유찰") : it.top ? "현재 최고가" : "시작가";
  $("#mprice").textContent = won(it.top ? it.top.amount : it.start);
  const cd = $("#mcd"); cd.dataset.end = it.endAt; updateCd(cd);
  const b = $("#mgo");
  if (it.live && !s.closed && !s.pre) { b.textContent = "라이브 보기"; b.disabled = false; b.onclick = () => (location.hash = "live"); $("#mcd").textContent = ""; delete $("#mcd").dataset.end; return; }
  b.textContent = s.pre ? (wishOpen() ? (s.liked ? "♥ 관심 있어요" : "♡ 관심 있어요") : "경매 전") : s.closed ? (s.mineTop ? "♥ 낙찰" : "경매 종료") : s.mineTop ? "내가 최고가" : "입찰하기";
  b.disabled = s.closed || (s.pre && !wishOpen());
  if (s.pre) { $("#mlabel").textContent = "경매 시작"; $("#mprice").textContent = fmtDT(S.schedule.startAt); $("#mcd").dataset.start = S.schedule.startAt; } else delete $("#mcd").dataset.start;
}

function raiseLabel(v) {
  v = Number(v);
  if (v >= 10000 && v % 1000 === 0) return `+${(v / 10000).toLocaleString("ko-KR", { maximumFractionDigits: 1 })}만원`;
  if (v >= 1000 && v % 100 === 0) return `+${(v / 1000).toLocaleString("ko-KR", { maximumFractionDigits: 1 })}천원`;
  return `+${v.toLocaleString("ko-KR")}원`;
}
function renderWish(area, it, s) {
  const open = wishOpen();
  const mode = "like:" + open + ":" + s.liked + ":" + it.wishCount + ":" + (it.live ? S.live?.at : "");
  if (area.dataset.mode === mode) return;
  area.dataset.mode = mode;
  if (!open) {
    area.innerHTML = `<div class="closedbox none"><b>⏳ 곧 경매가 시작돼요</b><div style="font-size:13px;margin-top:4px;opacity:.9">${esc(fmtDTfull(S.schedule.startAt))}에 경매가 시작되면 입찰할 수 있어요.</div></div>`;
    return;
  }
  area.innerHTML = `<div class="likebox ${s.liked ? "on" : ""}">${it.live ? (S.live?.at ? `<div class="lk-when"><i>⏰ ${startWhen(S.live.at)}부터</i> <i>라이브 경매에서 판매할 예정이에요!</i></div>` : "") : S.schedule.startAt ? `<div class="lk-when"><i>⏰ ${startWhen(S.schedule.startAt)}부터</i> <i>입찰할 수 있어요!</i></div>` : ""}
    <button class="likebtn" id="likeBtn" aria-pressed="${s.liked}"><span class="hrt">${s.liked ? "♥" : "♡"}</span><span>${s.liked ? "관심 있어요!" : "이 물품에 관심 있어요!"}</span></button></div>`;
  $("#likeBtn").onclick = async () => {
    const on = !s.liked;
    try {
      await api("/api/wish", { method: "POST", body: JSON.stringify({ itemId: it.id, like: on }) });
      if (on) S.myWishes[it.id] = S.myWishes[it.id] || 0; else delete S.myWishes[it.id];
      toast(on ? "♥ 관심 물품에 담았어요" : "관심을 취소했어요"); area.dataset.mode = ""; render();
    } catch (e) { toast(e.message); }
  };
}

async function doBid(id, amount) {
  const it = S.items.find((x) => x.id === id); if (!it || S.busy || !amount) return;
  const msg = $("#bmsg"); msg.className = "msg";
  S.busy = true; render();
  try {
    await api("/api/bid", { method: "POST", body: JSON.stringify({ itemId: id, amount }) });
    rememberMine(id);
    msg.className = "msg ok"; msg.textContent = `${won(amount)} 입찰 완료!`; toast(`${won(amount)} 입찰!`);
    if (navigator.vibrate) try { navigator.vibrate(40); } catch (e) {}
  } catch (e) {
    msg.className = "msg err";
    // 그 사이 다른 사람이 먼저 올린 경우: 보던 가격보다 높게 자동으로 넣지 않고 다시 누르게 함
    msg.textContent = e.data?.code === "same_amount" ? e.message
      : e.data?.code === "low" ? `그 사이 다른 분이 더 높게 입찰했어요.\n바뀐 현재가를 확인하고 다시 눌러 주세요.` : e.message;
  } finally {
    S.busy = false; render();
  }
}

/* ---------------- tick ---------------- */
let flipSig = "";
function tick() {
  $$(".cd[data-end],.cd[data-start]").forEach(updateCd);
  tickLive();
  const sig = (started() ? "S" : "P") + (wishOpen() ? "W" : "") + S.items.map((it) => { const l = it.endAt - now(); return l <= 0 ? "c" : l < 3600e3 ? "h" : "o"; }).join("");
  if (sig !== flipSig) { flipSig = sig; render(); }
}

/* ---------------- 라이브 ---------------- */
function liveWhen(at) {
  if (!at) return "방송 시간 미정";
  const d = new Date(at), h = d.getHours();
  return `${d.getMonth() + 1}월 ${d.getDate()}일(${"일월화수목금토"[d.getDay()]}) ${h < 12 ? "오전" : "오후"} ${h % 12 || 12}시${d.getMinutes() ? ` ${d.getMinutes()}분` : ""}`;
}
function dday(at) {
  const a = new Date(now()), b = new Date(at);
  const days = Math.round((new Date(b.getFullYear(), b.getMonth(), b.getDate()) - new Date(a.getFullYear(), a.getMonth(), a.getDate())) / 864e5);
  return days > 0 ? `D-${days}` : days === 0 ? "D-DAY" : "";
}
function setViewing(on) {
  if (S.viewing === on) return;
  S.viewing = on;
  if (conn) conn.send({ t: "view", on });
}
function onLiveMsg(d) {
  if (d.type === "live") {
    S.offset = d.now - Date.now(); S.live = d.live;
    // 라이브 물품의 최고가를 목록 데이터에도 반영
    const li = d.live.item, x = li && S.items.find((i) => i.id === li.id);
    if (x) { x.top = li.top; x.bidCount = li.bidCount; }
    const r = route().v;
    if (r === "live") updateLive(); else if (r === "list") renderPromo(); else if (r === "item") render();
  } else if (d.type === "chat" || d.type === "chats") {
    const box = $("#lvMsgs"); if (box) chatAppend(box, d.msgs || [d.msg], { mePid: S.me?.pid });
  } else if (d.type === "chatdel") {
    $(`#lvMsgs [data-id="${d.id}"]`)?.remove();
  } else if (d.type === "chatreload") {
    if (route().v === "live") loadChat();
  } else if (d.type === "kicked") {
    if (S.me && (d.pids || []).includes(S.me.pid)) { S.me = null; saveMe(null); render(); }
  }
}
// 목록 맨 위 예고 카드
function renderPromo() {
  const el = $("#livePromo"); if (!el) return;
  const lv = S.live;
  if (!lv || !lv.queue || !lv.queue.length) { el.innerHTML = ""; el.dataset.sig = ""; return; }
  const sig = JSON.stringify([started(), S.schedule.startAt, S.schedule.startAt && dday(S.schedule.startAt), S.items.length, lv.on, lv.at, S.promoOpen, lv.queue, lv.item && [lv.item.id, lv.item.top && lv.item.top.amount, lv.item.ask], lv.viewers]);
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;
  if (liveDone()) { el.innerHTML = ""; return; } // 방송이 끝나면 예고 카드 숨김
  if (lv.on) {
    const it = lv.item;
    const closed = it && lv.phase === "closed";
    el.innerHTML = `<div class="lv-promo on"><div class="lv-on-l">
        <div><span class="lv-k"><i></i>지금 라이브 중</span></div>
        <h3>라이브 경매가 진행 중이에요!</h3>
        ${it ? `<div class="lv-now">${thumbTag(it)}<div class="lv-now-t"><small>${closed ? "방금 끝난 물품" : "지금 경매 중"} · ${it.index}/${it.total}번째</small><b>${esc(it.name)}</b></div>
          <div class="lv-now-p"><small>${closed ? (it.state === "sold" ? "낙찰가" : "유찰") : it.top ? "현재 최고가" : it.start > 0 ? "시작가" : "첫 손들기 금액"}</small><b>${closed && it.state !== "sold" ? "-" : won(it.top ? it.top.amount : it.ask)}</b></div></div>`
          : `<div class="lv-now"><div class="lv-now-t"><small>잠시만요</small><b>곧 다음 물품을 소개해요</b></div></div>`}
      </div>
      <a class="lv-go" href="#live"><b>▶ 라이브 들어가기</b><small>영상 보면서 손들기로 입찰해요</small></a></div>`;
    return;
  }
  // 방송 전: 가운데 정렬 큰 카운트다운 + 라이브 물품으로 내려가는 버튼
  // 온라인 경매 시작 전에는 '온라인 | 라이브' 두 칸을 한 박스에
  const sc = S.schedule, dual = sc.startAt && !started();
  const hm = (ms) => { const d = new Date(ms); return `${d.getHours()}:${pad(d.getMinutes())}`; };
  const liveCol = `<span class="lv-k"><i></i>${dual ? `라이브 경매${lv.at ? ` · ${shortDay(lv.at)} ${hm(lv.at)}~` : ""}` : "라이브 경매 예고"}</span>
    ${dual ? "" : `<h3>라이브 방송으로도 만나요!</h3>`}
    <div class="lvb-cd" id="lvCd"><span class="lbl">방송까지</span><b data-k="d">0</b><span>일</span><b data-k="h">00</b><span>:</span><b data-k="m">00</b><span>:</span><b data-k="s">00</b></div>
    ${dual ? "" : `<div class="lvb-when">${lv.at ? esc(fmtDTfull(lv.at)) : "방송 시간 미정"}</div>`}
    ${dual ? `<p class="dual-how"><i>방송을 보며 입찰하고,</i><br><i>5초 동안 더 입찰이 없으면 낙찰돼요.</i></p>` : ""}
    <button class="lvb-go" id="lvGo">라이브 방송 물품 보러가기 ↓</button>`;
  if (dual) {
    const dd = dday(sc.startAt);
    el.innerHTML = `<div class="lv-promo lv-big lv-dual">
      ${wishOpen() ? `<div class="dual-t">🎁 마음에 드는 물품에 ♥를 눌러 주세요</div>` : ""}
      <div class="dual-row">
        <div class="dual-c"><span class="lv-k k-web">온라인 경매 · ${shortDay(sc.startAt)}${auctionEnd() > sc.startAt ? `~${shortDay(auctionEnd())}` : ""}</span>
          <div class="dual-dd">${dd === "D-DAY" ? "오늘 시작해요!" : `<span>시작까지</span><em>${dd}</em>`}</div>
          <p class="dual-how"><i>물품 상세페이지에서</i> <i>원하는 호가를 눌러 입찰하고,</i><br><i>마감 시각에 최고가가 낙찰돼요.</i></p>
          <button class="lvb-go" id="webGo">온라인 경매 물품 보러가기 ↓</button></div>
        <div class="dual-c">${liveCol}</div>
      </div></div>`;
  } else el.innerHTML = `<div class="lv-promo lv-big">${liveCol}</div>`;
  if ($("#webGo")) $("#webGo").onclick = () => $("#filters").scrollIntoView({ behavior: "smooth", block: "start" });
  $("#lvGo").onclick = () => { const t = $("#liveSec"); if (t && !t.classList.contains("hidden")) t.scrollIntoView({ behavior: "smooth", block: "start" }); else { S.filter = "all"; render(); setTimeout(() => $("#liveSec")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50); } };
  tickLive();
}
function tickLive() {
  const cd = $("#lvCd");
  if (cd && S.live && S.live.at) {
    const l = S.live.at - now();
    if (l <= 0) cd.outerHTML = `<div class="lvb-cd"><b class="soon">곧 방송이 시작돼요!</b></div>`;
    else { const t = splitTime(l); $$("b", cd).forEach((b) => (b.textContent = b.dataset.k === "d" ? t.d : pad(t[b.dataset.k]))); }
  }
  if (route().v === "live" && S.live && S.live.phase === "countdown") updateLive();
}

// 방송 화면
async function loadChat() {
  try { const r = await api("/api/live/chat"); const box = $("#lvMsgs"); if (box) chatReset(box, r.msgs, { mePid: S.me?.pid }); } catch (e) {}
}
// 모바일 브라우저(카톡·팀즈 등 앱 안 브라우저 포함)에서 실제로 보이는 높이로 맞춤
const setAppH = () => document.documentElement.style.setProperty("--app-h", window.innerHeight + "px");
setAppH(); window.addEventListener("resize", setAppH); window.visualViewport?.addEventListener("resize", setAppH);
function renderLive(app) {
  if (app.dataset.view !== "live") {
    app.dataset.view = "live";
    app.innerHTML = `<div class="lvp"><div class="lvp-stage">
      <div class="lvp-left">
        <div class="lvp-vid"><div id="lvFrame"></div><div class="lvp-badges" id="lvBadges"></div><div class="lvp-cdbig hidden" id="lvCdBig"></div></div>
        <div class="lvp-cur" id="lvCur" role="button" tabindex="0"></div>
        <div class="lvp-sec lvp-mid"><h4>경매 순서</h4><div class="lvp-order" id="lvOrderMid"></div></div>
      </div>
      <div class="lvp-pc">
        <div class="lvp-sec" id="lvInfoPcBox"><h4>지금 물품 상세</h4><div id="lvInfoPc"></div></div>
        <div class="lvp-sec lvp-side-order"><h4>경매 순서</h4><div class="lvp-order" id="lvOrderPc"></div></div>
      </div>
      <div class="lvp-chat"><h4>실시간 채팅 <span>매니저 안내는 왼쪽에 색 줄이 있어요</span></h4>
        <div class="lvp-msgs" id="lvMsgs"></div>
        <div class="lvp-sheet hidden" id="lvSheet"><div class="sh-h"><button data-tab="info">상세 정보</button><button data-tab="order">경매 순서</button><button class="sh-x" id="lvSheetX">채팅 보기 ✕</button></div><div class="sh-b" id="lvSheetBody"></div></div>
        <div class="lvp-dock">
          <div class="lvp-reacts"><input id="lvIn" maxlength="50" placeholder="실시간 채팅하기" autocomplete="off"><button class="send" id="lvSend">보내기</button></div>
          <button class="lvp-hand" id="lvHand"></button><div class="lvp-msg" id="lvMsg"></div>
        </div></div></div></div>`;
    const send = async () => {
      const inp = $("#lvIn"), text = inp.value.trim(); if (!text) return;
      try { await api("/api/live/chat", { method: "POST", body: JSON.stringify({ text }) }); inp.value = ""; } catch (e) { toast(e.message); }
    };
    $("#lvSend").onclick = send;
    $("#lvIn").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); send(); } });
    $("#lvHand").onclick = liveBid;
    const mobile = () => matchMedia("(max-width:860px)").matches;
    const toggle = () => { if (mobile()) { S.sheet = S.sheet ? null : "info"; renderSheet(); } else if (!matchMedia("(min-width:1200px)").matches) $("#lvInfoPcBox").scrollIntoView({ behavior: "smooth", block: "start" }); };
    // 모바일: 상세를 아래로 내리면 영상을 작게 줄여 상세를 넓게 보여 줌
    $("#lvSheetBody").addEventListener("scroll", (e) => { const y = e.target.scrollTop, L = $(".lvp"); if (!S.sheet) return; if (y > 40) L.classList.add("mini"); else if (y < 6) L.classList.remove("mini"); }, { passive: true });
    $("#lvCur").onclick = toggle;
    $("#lvCur").onkeydown = (e) => { if (e.key === "Enter") toggle(); };
    $$("#lvSheet [data-tab]").forEach((b) => (b.onclick = () => { S.sheet = b.dataset.tab; renderSheet(); }));
    $("#lvSheetX").onclick = () => { S.sheet = null; renderSheet(); };
    S.sheet = null; S.lvInfo = null;
    loadChat();
  }
  updateLive();
}
function updateLive() {
  if (!$("#lvCur")) return;
  const lv = S.live || {}, it = lv.item, t = now();
  // 영상
  const fr = $("#lvFrame");
  const want = lv.on && lv.embed ? lv.embed : "";
  const fkey = want || `off:${!!lv.on}:${lv.at || ""}`;
  if (fr.dataset.src !== fkey) {
    fr.dataset.src = fkey;
    fr.innerHTML = want ? `<iframe src="${esc(ytEmbedUrl(want))}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; fullscreen; picture-in-picture; encrypted-media" allowfullscreen title="라이브 방송"></iframe>`
      : `<div class="off"><b>${lv.on ? "방송 화면을 준비하고 있어요" : "라이브 방송 전이에요"}</b><span>${lv.on ? "잠시만 기다려 주세요." : `${esc(liveWhen(lv.at))}에 시작해요.<br>시작하면 이 화면에서 바로 볼 수 있어요.`}</span></div>`;
    if (S.keepStop) S.keepStop();
    S.keepStop = want ? keepLive($("iframe", fr)) : null;
  }
  $("#lvBadges").innerHTML = lv.on ? `<span>LIVE</span>` : "";
  // 마감 카운트다운 5·4·3·2·1 크게
  const big = $("#lvCdBig"), left = lv.phase === "countdown" ? Math.ceil((lv.cdEnd - t) / 1000) : 0;
  if (lv.phase === "countdown" && left > 0) {
    const n = String(Math.min(5, left));
    if (big.dataset.n !== n) { big.dataset.n = n; big.innerHTML = `<small>마감까지</small><b>${n}</b>`; big.classList.remove("pop"); void big.offsetWidth; big.classList.add("pop"); }
    big.classList.remove("hidden");
  } else { big.classList.add("hidden"); big.dataset.n = ""; }
  // 지금 물품
  const mineTop = !!(it && it.top && S.me && it.top.pid === S.me.pid);
  const cur = $("#lvCur");
  const csig = JSON.stringify([it && [it.id, it.imgVer, it.top, it.ask, it.state], lv.phase, lv.on, lv.phase === "countdown" ? Math.ceil((lv.cdEnd - t) / 1000) : 0]);
  if (cur.dataset.sig !== csig) {
    cur.dataset.sig = csig;
    cur.innerHTML = it ? `${thumbTag(it)}<div class="nm"><small>${esc(phaseText(lv, t))} · ${it.index}/${it.total}번째</small><b>${esc(it.name)}</b></div>
      <div class="pr"><small>${it.top ? `${lv.phase === "closed" ? "낙찰가" : "현재 최고가"} · ${mineTop ? "나" : esc(it.top.emp)}` : it.start > 0 ? "시작가" : "첫 손들기 금액"}</small><b>${won(it.top ? it.top.amount : it.ask)}</b></div><span class="lvp-state ${esc(lv.phase)}">${esc(phaseText(lv, t))}</span>`
      : `<div class="nm"><small>${lv.on ? "잠시만요" : "방송 전"}</small><b>${lv.on ? "다음 물품을 준비하고 있어요" : "방송이 시작되면 물품을 하나씩 소개해요"}</b></div>`;
    cur.insertAdjacentHTML("beforeend", `<span class="lvp-more">${S.sheet ? "접기 ▴" : "상세 ▾"}</span>`);
  }
  renderLiveInfo(lv);
  // 손들기 버튼
  const h = $("#lvHand");
  let label, sub, ok = false, mine = false;
  if (!lv.on) { label = "방송 전이에요"; sub = "방송이 시작되면 손들 수 있어요"; }
  else if (!it) { label = "다음 물품을 기다려 주세요"; sub = "매니저가 곧 소개해요"; }
  else if (lv.phase === "ready") { label = `✋ ${won(it.ask)}에 손들기`; sub = "곧 입찰이 시작돼요"; }
  else if (lv.phase === "paused") { label = "잠시 멈췄어요"; sub = "매니저 안내를 기다려 주세요"; }
  else if (lv.phase === "closed") { mine = mineTop; label = it.state === "sold" ? (mineTop ? "♥ 축하해요! 낙찰됐어요" : "♥ 낙찰됐어요") : "유찰됐어요"; sub = mineTop ? "수령 방법은 담당자가 따로 안내해 드려요" : "다음 물품을 기다려 주세요"; }
  else if (mineTop) { mine = true; label = "♥ 지금 내가 최고가예요"; sub = "다른 분이 손들면 다시 손들 수 있어요"; }
  else { ok = true; label = `✋ ${won(it.ask)}에 손들기`; sub = lv.phase === "countdown" ? `마감까지 ${Math.max(0, Math.ceil((lv.cdEnd - t) / 1000))}초 · 누르면 바로 입찰에 참여해요` : "누르면 바로 입찰에 참여해요"; }
  h.innerHTML = `${esc(label)}<small>${esc(sub)}</small>`;
  h.disabled = !ok || S.lbusy;
  h.classList.toggle("lv-mine", mine);
  h.dataset.amt = it ? it.ask : "";
  h.dataset.id = it ? it.id : "";
}
// 지금 물품 상세 (설명·상세 사진) + 경매 순서
function orderHtml(lv, vertical) {
  const L = { sold: "낙찰", pass: "유찰", later: "대기", wait: "대기" };
  return (lv.queue || []).map((q, i) => {
    const now = lv.item && lv.item.id === q.id && q.state !== "sold" && q.state !== "pass";
    const st = now ? "진행 중" : L[q.state] || "대기";
    return `<div class="lvo ${now ? "now" : ""} ${q.state === "sold" || q.state === "pass" ? "done" : ""}">${thumbTag(q)}<div class="t"><small>${i + 1}번째 · ${st}</small><b>${esc(q.name)}</b>
      <span>${q.state === "sold" ? `낙찰 ${won(q.final)}` : q.state === "pass" ? "유찰" : `시작가 ${q.start > 0 ? won(q.start) : "미정"}`}</span></div></div>`;
  }).join("") || `<div class="lvo empty">라이브 품목이 없어요.</div>`;
}
function infoHtml() {
  const d = S.lvInfo;
  if (!d) return `<div class="center" style="padding:20px 0">불러오는 중…</div>`;
  const desc = d.item.description ? `<div class="ddesc">${esc(d.item.description)}</div>` : "";
  const ph = d.photos.length ? `<div class="dphotos">${d.photos.map((p) => `<img alt="상세 사진" loading="lazy" src="/api/photo/${p}">`).join("")}</div>` : "";
  return `<div class="lvi"><b class="lvi-n">${esc(d.item.name)}</b>${d.item.donor ? `<small>기부: ${esc(d.item.donor)}</small>` : ""}${desc}${ph}${!desc && !ph ? `<div class="center" style="padding:20px 0">등록된 상세 설명이 없어요.</div>` : ""}</div>`;
}
let infoSeq = 0;
function renderLiveInfo(lv) {
  const it = lv.item;
  const key = it ? `${it.id}:${(S.items.find((x) => x.id === it.id) || {}).photoVer || 0}` : "";
  if (S.lvInfoKey !== key) {
    S.lvInfoKey = key; S.lvInfo = null;
    if (it) { const seq = ++infoSeq; api("/api/items/" + encodeURIComponent(it.id)).then((d) => { if (seq === infoSeq) { S.lvInfo = d; paintInfo(); } }).catch(() => {}); }
    paintInfo();
  }
  const osig = JSON.stringify([lv.queue, it && it.id]);
  if (S.lvOrderSig !== osig) { S.lvOrderSig = osig; $("#lvOrderPc").innerHTML = orderHtml(lv); $("#lvOrderMid").innerHTML = orderHtml(lv); if (S.sheet === "order") renderSheet(); }
}
function paintInfo() {
  const lv = S.live || {};
  $("#lvInfoPc").innerHTML = lv.item ? infoHtml() : `<div class="center" style="padding:20px 0">물품이 소개되면 여기에 상세 설명과 사진이 보여요.</div>`;
  if (S.sheet === "info") renderSheet();
}
function renderSheet() {
  const sh = $("#lvSheet"); if (!sh) return;
  const open = !!S.sheet;
  sh.classList.toggle("hidden", !open); $("#lvMsgs").classList.toggle("hidden", open);
  if (!open) $(".lvp")?.classList.remove("mini");
  const more = $("#lvCur .lvp-more"); if (more) more.textContent = open ? "접기 ▴" : "상세 ▾";
  if (!open) { const box = $("#lvMsgs"); box.scrollTop = box.scrollHeight; return; }
  $$("#lvSheet [data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === S.sheet));
  const lv = S.live || {};
  $("#lvSheetBody").innerHTML = S.sheet === "order" ? `<div class="lvp-order v">${orderHtml(lv)}</div>`
    : lv.item ? infoHtml() : `<div class="center" style="padding:20px 0">물품이 소개되면 여기에 상세 설명과 사진이 보여요.</div>`;
}
async function liveBid() {
  const h = $("#lvHand"), amount = Number(h.dataset.amt), itemId = h.dataset.id;
  if (!amount || !itemId || S.lbusy) return;
  S.lbusy = true; updateLive();
  const m = $("#lvMsg"); m.textContent = "";
  try {
    await api("/api/live/bid", { method: "POST", body: JSON.stringify({ itemId, amount }) });
    toast(`${won(amount)} 손들었어요!`);
    try { if (navigator.vibrate) navigator.vibrate(40); } catch (e) {}
  } catch (e) {
    m.textContent = e.message;
    clearTimeout(liveBid._t); liveBid._t = setTimeout(() => (m.textContent = ""), 5000);
  } finally { S.lbusy = false; updateLive(); }
}

boot();
