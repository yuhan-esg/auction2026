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
