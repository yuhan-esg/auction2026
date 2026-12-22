// 라이브 방송 화면과 매니저 화면이 함께 쓰는 도우미
import { esc, won } from "./common.js";

export const thumb = (it) => (it && it.imgVer > 0 ? `/api/img/${encodeURIComponent(it.id)}?v=${it.imgVer}` : "");
export const thumbTag = (it, cls = "tb") => (thumb(it) ? `<img class="${cls}" alt="" src="${thumb(it)}">` : `<span class="${cls} noimg">🎁</span>`);

// 진행 단계 → 참여자에게 보이는 말
export function phaseText(lv, now) {
  if (!lv || !lv.item) return lv && lv.on ? "다음 물품 준비 중" : "방송 전";
  const it = lv.item;
  if (lv.phase === "ready") return "곧 입찰 시작";
  if (lv.phase === "open") return "입찰 진행 중";
  if (lv.phase === "countdown") return `⏰ 마감 ${Math.max(0, Math.ceil((lv.cdEnd - now) / 1000))}초 전`;
  if (lv.phase === "paused") return "잠시 멈춤";
  if (lv.phase === "closed") return it.state === "sold" ? "♥ 낙찰" : "유찰";
  return "준비 중";
}

// 채팅 한 줄
export function chatNode(m, { mePid = null, admin = false } = {}) {
  const el = document.createElement("div");
  el.dataset.id = m.id;
  const mine = mePid && m.mine === mePid;
  el.className = `cm ${m.kind}${mine && m.kind === "chat" ? " me" : ""}${m.tone ? " tone-" + m.tone : ""}`;
  const who = admin && m.emp && m.kind !== "ann" && m.kind !== "sys" ? m.emp : mine ? "나" : m.who;
  if (m.kind === "bid") el.innerHTML = mine ? `✋ 내가 손들었어요 <b>${won(m.amount)}</b>` : `✋ ${esc(who)} 님 <b>${won(m.amount)}</b>`;
  else if (m.kind === "ann") el.innerHTML = `<span class="u">매니저</span>${esc(m.text)}`;
  else if (m.kind === "sys") el.textContent = m.text;
  else el.innerHTML = `<span class="u">${esc(who)}</span>${esc(m.text)}`;
  return el;
}

// 채팅 목록 그리기 (아래에 붙어 있을 때만 자동으로 내려감)
export function chatAppend(box, msgs, opts) {
  const near = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  if (msgs.length) box.querySelector(".empty")?.remove();
  for (const m of msgs) {
    if (box.querySelector(`[data-id="${m.id}"]`)) continue;
    box.appendChild(chatNode(m, opts));
  }
  while (box.children.length > 200) box.firstElementChild.remove();
  box.firstElementChild?.classList.add("first");
  if (near || opts?.force) box.scrollTop = box.scrollHeight;
}
export function chatReset(box, msgs, opts) {
  box.innerHTML = msgs.length ? "" : `<div class="cm empty">아직 채팅이 없어요.<br>방송이 시작되면 함께 이야기해요.</div>`;
  chatAppend(box, msgs, { ...opts, force: true });
}

export const REACT_EMOJI = { heart: "♥", clap: "👏", fire: "🔥" };
export function floatReacts(box, counts) {
  if (!box) return;
  let n = 0;
  for (const [k, c] of Object.entries(counts || {})) {
    for (let i = 0; i < Math.min(c, 6) && n < 12; i++, n++) {
      const s = document.createElement("span");
      s.textContent = REACT_EMOJI[k] || "♥";
      if (k === "heart") s.style.color = "#ff5a7a";
      s.style.left = Math.round(Math.random() * 30) + "px";
      s.style.animationDelay = (n * 0.12).toFixed(2) + "s";
      box.appendChild(s);
      setTimeout(() => s.remove(), 2600 + n * 120);
    }
  }
}

// 유튜브 영상을 항상 실시간으로 유지
// - 멈춤 상태로 3초 넘게 있으면 실시간 위치로 이동해 다시 재생
// - 실시간보다 25초 넘게 뒤처지면 실시간으로 이동
// - 로딩이 15초 넘게 멈춰 있으면 영상을 새로 불러옴
// - 다른 창을 보다가 돌아오면 실시간으로 이동
export function ytEmbedUrl(url) {
  if (!/youtube(-nocookie)?\.com\/embed\//.test(url)) return url;
  return url + (url.includes("?") ? "&" : "?") + "enablejsapi=1&origin=" + encodeURIComponent(location.origin);
}
export function keepLive(iframe) {
  if (!iframe || !/youtube(-nocookie)?\.com\/embed\//.test(iframe.src)) return () => {};
  const P = { state: -1, since: Date.now(), cur: 0, dur: 0, last: 0, cooldown: 0 };
  const send = (func, args = []) => { try { iframe.contentWindow.postMessage(JSON.stringify({ event: "command", func, args, id: 1, channel: "widget" }), "*"); } catch (e) {} };
  const listen = () => { try { iframe.contentWindow.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), "*"); } catch (e) {} };
  const toLive = () => { if (Date.now() < P.cooldown) return; P.cooldown = Date.now() + 8000; if (P.dur > 0) send("seekTo", [P.dur + 60, true]); send("playVideo"); };
  const onMsg = (e) => {
    if (e.source !== iframe.contentWindow || typeof e.data !== "string") return;
    let d; try { d = JSON.parse(e.data); } catch (x) { return; }
    P.last = Date.now();
    const info = d.event === "onStateChange" ? { playerState: d.info } : d.info;
    if (!info || typeof info !== "object") return;
    if (typeof info.playerState === "number" && info.playerState !== P.state) { P.state = info.playerState; P.since = Date.now(); }
    if (typeof info.currentTime === "number") P.cur = info.currentTime;
    if (typeof info.duration === "number") P.dur = info.duration;
  };
  const reload = () => { const u = new URL(iframe.src); u.searchParams.set("r", Date.now()); P.cooldown = Date.now() + 15000; P.state = -1; P.since = Date.now(); iframe.src = u.toString(); };
  const tick = () => {
    if (!iframe.isConnected) return stop();
    if (document.hidden) return;
    listen();
    const held = Date.now() - P.since;
    if (P.state === 2 && held > 3000) toLive(); // 멈춤
    else if (P.state === 1 && P.dur > 0 && P.dur - P.cur > 25) toLive(); // 뒤처짐
    else if ((P.state === -1 || P.state === 5) && P.last && held > 5000) toLive(); // 자동 재생이 안 됐을 때
    else if (P.state === 3 && held > 15000 && Date.now() > P.cooldown) reload(); // 로딩 멈춤
  };
  const onVis = () => { if (!document.hidden) { P.cooldown = 0; setTimeout(toLive, 600); } };
  window.addEventListener("message", onMsg);
  document.addEventListener("visibilitychange", onVis);
  iframe.addEventListener("load", () => setTimeout(listen, 300));
  const timer = setInterval(tick, 2000);
  function stop() { clearInterval(timer); window.removeEventListener("message", onMsg); document.removeEventListener("visibilitychange", onVis); }
  return stop;
}
