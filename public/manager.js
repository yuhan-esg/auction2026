// 라이브 방송 매니저 화면
import { $, $$, esc, won, toast, modal, connectLive, digits, moneyInput } from "./common.js";
import { thumbTag, phaseText, chatAppend, chatReset } from "./live-ui.js";

const LS = "auction.session.v1";
const M = { me: null, live: null, offset: 0, busy: false };
try { M.me = JSON.parse(localStorage.getItem(LS) || "null"); } catch (e) {}
const now = () => Date.now() + M.offset;
const CHAT_ONLY = new URLSearchParams(location.search).has("chat"); // 채팅 팝업 창
const pref = (k, v) => { try { if (v === undefined) return localStorage.getItem("mg." + k); localStorage.setItem("mg." + k, v); } catch (e) {} };

async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, cache: "no-store", headers: { "content-type": "application/json", authorization: "Bearer " + (M.me?.token || ""), ...(opts.headers || {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || "요청에 실패했습니다."), { status: r.status });
  return d;
}
async function act(a, extra = {}, okMsg) {
  if (M.busy) return;
  M.busy = true; render();
  try {
    const r = await api("/api/admin/live", { method: "POST", body: JSON.stringify({ a, ...extra }) });
    if (r.live) { M.live = r.live; M.offset = r.live.now - Date.now(); }
    if (okMsg) toast(okMsg);
  } catch (e) { await modal({ title: "확인해 주세요", body: e.message, cancel: null }); }
  M.busy = false; render();
}

function deny(msg) {
  $("#app").innerHTML = `<div class="wrap"><div class="panel" style="margin-top:40px;text-align:center;line-height:1.8"><b>${esc(msg)}</b><br><a class="btn" href="/admin.html" style="display:inline-block;margin-top:12px">관리자 화면으로 가기</a></div></div>`;
}

async function boot() {
  if (!M.me) return deny("관리자 화면에서 먼저 로그인해 주세요.");
  let d;
  try { d = await api("/api/admin/live"); } catch (e) { return deny(e.status === 403 ? "관리자로 지정된 계정만 쓸 수 있어요." : "관리자 화면에서 먼저 로그인해 주세요."); }
  M.live = d.live; M.offset = d.live.now - Date.now();
  build();
  chatReset($("#mgMsgs"), d.msgs, { admin: true });
  const conn = connectLive({
    onOpen: () => conn.send({ t: "auth", token: M.me.token }),
    onState: () => {},
    onStatus: (ok) => { const el = $("#live"); el.classList.toggle("off", !ok); el.lastElementChild.textContent = ok ? "연결 원활" : "재연결 중"; },
    onMsg: (m) => {
      if (m.type === "live") { M.offset = m.now - Date.now(); M.live = m.live; render(); }
      else if (m.type === "chat" || m.type === "chats") chatAppend($("#mgMsgs"), m.msgs || [m.msg], { admin: true });
      else if (m.type === "chatdel") $(`#mgMsgs [data-id="${m.id}"]`)?.remove();
      else if (m.type === "chatreload") reloadChat();
    },
  });
  setInterval(() => { if (M.live && M.live.phase === "countdown") render(); }, 250);
  render();
}
async function reloadChat() { try { const d = await api("/api/admin/live"); chatReset($("#mgMsgs"), d.msgs, { admin: true }); } catch (e) {} }

function buildChatOnly() {
  document.body.classList.add("mg-pop");
  document.title = "방송 채팅";
  $("#airBtn").remove();
  const fs = Number(pref("fs")) || 16;
  $("#app").innerHTML = `<div class="mgp" style="--fs:${fs}px">
    <div class="mgp-bar" id="mgpBar"></div>
    <div class="mg-pn mg-chat"><h4>실시간 채팅 <span class="mgp-fs"><button data-fs="-2">가−</button><button data-fs="2">가+</button></span></h4>
      <div class="lvp-msgs" id="mgMsgs"></div>
      <div class="mg-inp" style="margin-top:8px"><input id="mgIn" maxlength="200" placeholder="매니저로 채팅 보내기…" autocomplete="off"><button id="mgSend">보내기</button></div></div></div>`;
  $$("[data-fs]").forEach((b) => (b.onclick = () => {
    const box = $(".mgp"), v = Math.min(26, Math.max(12, (parseInt(box.style.getPropertyValue("--fs")) || 16) + Number(b.dataset.fs)));
    box.style.setProperty("--fs", v + "px"); pref("fs", v);
  }));
  bindChat();
}
function bindChat() {
  const say = async (text) => { if (!text) return; try { await api("/api/admin/live", { method: "POST", body: JSON.stringify({ a: "say", text }) }); $("#mgIn").value = ""; } catch (e) { toast(e.message); } };
  $("#mgSend").onclick = () => say($("#mgIn").value.trim());
  $("#mgIn").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); say($("#mgIn").value.trim()); } });
  $$("[data-q]").forEach((b) => (b.onclick = () => say(b.dataset.q)));
  const box = $("#mgMsgs");
  new MutationObserver(() => {
    $$(".cm.chat:not([data-acts])", box).forEach((el) => {
      el.dataset.acts = "1";
      el.insertAdjacentHTML("beforeend", `<span class="acts"><button class="del">삭제</button><button class="mute">5분 채팅 금지</button></span>`);
      $(".del", el).onclick = () => act("chatdel", { id: Number(el.dataset.id) });
      $(".mute", el).onclick = async () => { if (await modal({ title: "채팅 금지", body: "이 분은 5분 동안 채팅을 쓸 수 없어요.\n손들기(입찰)는 그대로 할 수 있어요.", ok: "5분 금지" })) act("mute", { id: Number(el.dataset.id), minutes: 5 }, "5분 동안 채팅을 멈췄어요"); };
    });
  }).observe(box, { childList: true });
}
function renderBar() {
  const lv = M.live, el = $("#mgpBar"); if (!lv || !el) return;
  const air = $("#air"); air.textContent = lv.on ? "● 방송 중" : "방송 전"; air.classList.toggle("off", !lv.on);
  const t = now(), it = lv.item, ph = lv.phase;
  const cdLeft = ph === "countdown" ? Math.max(0, Math.ceil((lv.cdEnd - t) / 1000)) : 0;
  const sig = JSON.stringify([it, ph, lv.on, cdLeft, lv.viewers]);
  if (el.dataset.sig === sig) return; el.dataset.sig = sig;
  el.innerHTML = it ? `<div class="nm"><small>${it.index}/${it.total} · ${esc(phaseText(lv, t))}</small><b>${esc(it.name)}</b></div>
    <div class="pr ${ph === "countdown" ? "cd" : ""}">${ph === "countdown" ? `<span class="cdn">${cdLeft}</span>` : ""}<small>${ph === "closed" ? "최종" : "최고가"}</small><b>${it.top ? won(it.top.amount) : "아직 없음"}</b><small>${it.top ? esc(it.top.emp) + " · " + it.bidCount + "회" : "다음 " + won(it.ask)}</small></div>`
    : `<div class="nm"><b>${lv.on ? "품목 소개 전이에요" : "방송 전이에요"}</b><small>${lv.on ? `👀 ${lv.viewers}명 시청 중` : "매니저 화면에서 방송을 시작해 주세요"}</small></div>`;
}

function build() {
  if (CHAT_ONLY) return buildChatOnly();
  $("#app").innerHTML = `<div class="mg">
    <div class="mg-pn"><h4>라이브 품목 순서 <span>누르면 그 품목으로</span></h4><div class="mg-ol" id="mgList"></div>
      <div class="row" style="margin-top:10px"><button class="mg-sb" id="mgLater">⏭ 지금 품목 나중에</button></div>
      <h4 style="margin-top:16px">방송 미리보기 <button class="mg-sb" id="mgVidT" style="padding:3px 10px;font-size:11.5px"></button></h4><div class="lvp-vid" id="mgPrev" style="border-radius:12px"></div><p class="mg-hint hidden" id="mgVidOff" style="margin:0">영상을 숨겼어요. 소리도 꺼져요.<br>실시간 화면은 YouTube Studio에서 보세요.</p>
      <h4 style="margin-top:16px">방송 정리 <span>테스트 후·방송 후</span></h4>
      <div class="row" style="gap:6px"><button class="mg-sb" id="mgClear">채팅창 비우기</button><button class="mg-sb mg-danger" id="mgReset">방송 초기화</button></div>
      <p class="mg-hint" style="margin-top:6px">· 채팅창 비우기: 채팅만 지워요.<br>· 방송 초기화: 라이브 품목의 손들기·낙찰 기록과 채팅을 지우고 방송 전으로 돌려요.</p></div>
    <div class="mg-pn" id="mgCenter"></div>
    <div class="mg-pn mg-chat"><h4>실시간 채팅 <button class="mg-sb" id="mgPop" style="padding:3px 10px;font-size:11.5px">↗ 채팅만 따로 띄우기</button></h4>
      <div class="lvp-msgs" id="mgMsgs"></div>
      <div class="mg-qk">${["곧 마감합니다!", "더 계신가요? 🙌", "잠시만 기다려 주세요", "감사합니다 ♥"].map((t) => `<button data-q="${esc(t)}">${esc(t)}</button>`).join("")}</div>
      <div class="mg-inp"><input id="mgIn" maxlength="200" placeholder="매니저로 채팅 보내기…" autocomplete="off"><button id="mgSend">보내기</button></div></div></div>`;
  bindChat();
  $("#mgPop").onclick = () => { const w = window.open("/manager.html?chat=1", "mgchat", "width=440,height=860"); if (!w) toast("팝업이 막혔어요. 주소창 오른쪽에서 팝업을 허용해 주세요"); };
  const vidT = () => { const off = pref("vid") === "off"; $("#mgVidT").textContent = off ? "영상 보이기" : "영상 숨기기"; $("#mgPrev").classList.toggle("hidden", off); $("#mgVidOff").classList.toggle("hidden", !off); $("#mgPrev").dataset.src = "-"; render(); };
  $("#mgVidT").onclick = () => { pref("vid", pref("vid") === "off" ? "on" : "off"); vidT(); };
  setTimeout(vidT);
  $("#mgLater").onclick = () => act("later", {}, "맨 뒤로 미뤘어요");
  $("#mgClear").onclick = async () => {
    if (await modal({ title: "채팅창 비우기", body: "모든 참여자 화면에서 지금까지의 채팅이 지워져요.\n손들기(입찰)와 낙찰 기록은 그대로 남아요.", ok: "비우기", danger: true })) act("chatclear", {}, "채팅창을 비웠어요");
  };
  $("#mgReset").onclick = async () => {
    const v = await modal({ title: "방송 초기화", body: "라이브 품목의 손들기·낙찰 기록과 채팅이 모두 지워지고\n방송 전 상태로 돌아가요. 되돌릴 수 없어요.\n실제 방송이 끝난 뒤에는 누르지 마세요.\n\n계속하려면 아래에 ‘초기화’를 입력하세요.", ok: "초기화", danger: true, input: "초기화" });
    if (v == null) return;
    if (v !== "초기화") return toast("확인 문구가 일치하지 않습니다");
    act("reset", { confirm: v }, "방송 전 상태로 돌렸어요");
  };
  $("#airBtn").onclick = async () => {
    const on = !M.live.on;
    if (!(await modal({ title: on ? "방송 시작" : "방송 종료", body: on ? "참여자 화면이 ‘지금 라이브 중’으로 바뀌고\n채팅과 손들기를 할 수 있게 돼요." : "참여자 화면에서 라이브가 끝난 것으로 보여요.\n채팅과 손들기가 닫혀요.", ok: on ? "방송 시작" : "방송 종료", danger: !on }))) return;
    act("onair", { on });
  };
}

function render() {
  if (CHAT_ONLY) return renderBar();
  const lv = M.live; if (!lv || !$("#mgCenter")) return;
  const t = now(), it = lv.item, ph = lv.phase;
  const air = $("#air"); air.textContent = lv.on ? "● 방송 중 · 매니저 모드" : "방송 전"; air.classList.toggle("off", !lv.on);
  $("#airBtn").textContent = lv.on ? "방송 종료" : "방송 시작";
  $("#hstat").textContent = lv.on ? `👀 ${lv.viewers}명 시청` : "";
  // 순서 목록
  const L = { wait: ["대기", "s-wait"], later: ["나중에", "s-later"], sold: ["낙찰", "s-sold"], pass: ["유찰", "s-pass"] };
  const lsig = JSON.stringify([lv.queue, it && it.id, ph]);
  const list = $("#mgList");
  if (list.dataset.sig !== lsig) {
    list.dataset.sig = lsig;
    list.innerHTML = lv.queue.length ? lv.queue.map((q) => {
      const cur = it && it.id === q.id, [lab, cls] = cur && q.state !== "sold" && q.state !== "pass" ? ["진행 중", "s-now"] : L[q.state] || L.wait;
      return `<button class="mg-oi ${cur ? "now" : ""} ${q.state === "sold" || q.state === "pass" ? "done" : ""}" data-id="${esc(q.id)}">${thumbTag(q)}<div class="t"><b>${esc(q.name)}</b><small>${q.state === "sold" ? `낙찰 ${won(q.final)} · ${esc(q.winner || "")}` : `시작 ${q.start > 0 ? won(q.start) : "미정"} · 호가 ${won(q.step)}`}</small></div><span class="mg-st ${cls}">${lab}</span></button>`;
    }).join("") : `<div class="center" style="padding:16px 0">라이브 품목이 없어요.<br>관리자 화면에서 등록해 주세요.</div>`;
    $$(".mg-oi", list).forEach((b) => (b.onclick = async () => {
      const q = lv.queue.find((x) => x.id === b.dataset.id); if (!q || (it && it.id === q.id)) return;
      if (q.state === "pass") { if (await modal({ title: "다시 부르기", body: `‘${q.name}’을(를) 맨 뒤 순서로 다시 넣을까요?`, ok: "다시 부르기" })) act("recall", { itemId: q.id }); return; }
      if (q.state === "sold") return toast("이미 낙찰된 품목이에요");
      if (await modal({ title: "이 품목 진행하기", body: `‘${q.name}’을(를) 지금 소개할까요?\n채팅에 소개 안내가 올라가요.`, ok: "진행하기" })) act("select", { itemId: q.id });
    }));
  }
  $("#mgLater").disabled = !it || !(ph === "ready" && !it.top);
  // 미리보기 영상
  const pv = $("#mgPrev"), want = pref("vid") === "off" ? "" : lv.embed || "";
  if (pv.dataset.src !== want) { pv.dataset.src = want; pv.innerHTML = pref("vid") === "off" ? "" : want ? `<iframe src="${esc(want)}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; fullscreen; encrypted-media" title="방송 미리보기"></iframe>` : `<div class="off"><b>영상 주소가 없어요</b><span>관리자 화면 ‘라이브 방송’ 탭에서 넣어 주세요.</span></div>`; }
  // 가운데 진행판
  const c = $("#mgCenter");
  const cdLeft = ph === "countdown" ? Math.max(0, Math.ceil((lv.cdEnd - t) / 1000)) : 0;
  const csig = JSON.stringify([it, ph, lv.on, cdLeft, lv.next, M.busy]);
  if (c.dataset.sig === csig) return;
  c.dataset.sig = csig;
  const step = it ? it.step : 0;
  const can = { open: it && lv.on && (ph === "ready" || ph === "paused"), cd: it && (ph === "open" || ph === "countdown"), next: !it || ph === "ready" || ph === "closed" || ph === "idle" };
  c.innerHTML = it ? `
    <div class="mg-cur">${thumbTag(it)}<div class="nm"><small>${it.index} / ${it.total}번째${it.donor ? ` · 기부: ${esc(it.donor)}` : ""}</small><b>${esc(it.name)}</b><span class="lvp-state ${esc(ph)}" style="display:inline-block;margin-top:6px">${esc(phaseText(lv, t))}</span></div></div>
    <div class="mg-big">
      <div class="mg-kv red"><small>${ph === "closed" ? "최종 금액" : "현재 최고가"}</small><b>${it.top ? won(it.top.amount) : "아직 없음"}</b><em>${it.top ? `최고 입찰: ${esc(it.top.emp)} · 손들기 ${it.bidCount}회` : (it.start > 0 ? `시작가 ${won(it.start)}` : `시작가 미정 · 첫 손들기 ${won(it.ask)}`)}</em></div>
      <div class="mg-kv"><small>다음 손들기 금액</small><b>${ph === "closed" ? "마감" : won(it.ask)}</b><em>${ph === "closed" ? "‘다음 품목’을 눌러 이어서 진행하세요" : "참여자 버튼에 이 금액이 보여요"}</em></div>
    </div>
    <div class="mg-ctl">
      <button class="mg-cb mg-c1" id="cOpen" ${can.open && !M.busy ? "" : "disabled"}>▶ ${ph === "paused" ? "다시 시작" : "입찰 시작"}<small>${!lv.on ? "먼저 ‘방송 시작’을 눌러 주세요" : ph === "open" || ph === "countdown" ? "진행 중이에요" : ph === "closed" ? "마감됐어요" : "채팅에 시작 안내가 올라가요"}</small></button>
      <button class="mg-cb mg-c2" id="cCd" ${can.cd && !M.busy ? "" : "disabled"}>${ph === "countdown" ? `<span class="mg-cdn">${cdLeft}</span>` : "⏰ 마감 카운트다운"}<small>5초 뒤 자동 마감 · 그 사이 손들면 다시 5초</small></button>
      <button class="mg-cb mg-c3" id="cNext" ${can.next && lv.next && !M.busy ? "" : "disabled"}>다음 품목 ▶<small>${lv.next ? esc(lv.next.name) : "남은 품목 없음"}</small></button>
    </div>
    <h4 style="margin:18px 0 0">호가 단위 <span>지금 ${won(step)} · 바꾸면 채팅에 자동 안내</span></h4>
    <div class="mg-step">${[1000, 5000, 10000, 20000, 50000].map((v) => `<button class="chip ${v === step ? "on" : ""}" data-st="${v}">${v >= 10000 ? v / 10000 + "만" : v / 1000 + "천"}</button>`).join("")}<input id="stIn" inputmode="numeric" placeholder="직접 입력"><button class="mg-sb" id="stGo">적용</button></div>
    <div class="row" style="margin-top:16px;gap:6px"><button class="mg-sb" id="cPass" ${ph !== "closed" && !it.top ? "" : "disabled"}>✖ 유찰 처리</button><button class="mg-sb" id="cUndo" ${ph !== "closed" && it.top ? "" : "disabled"}>↶ 마지막 입찰 취소</button><button class="mg-sb" id="cPause" ${ph === "open" || ph === "countdown" ? "" : "disabled"}>⏸ 입찰 잠시 멈춤</button></div>
    <div class="mg-hint">· 마지막 입찰 취소는 잘못 누른 분이 있을 때만 써 주세요. 작업 기록에 남아요.<br>· 이 화면은 방송 영상보다 빨라요. 최고가와 채팅은 이 화면을 기준으로 진행하세요.</div>`
    : `<div class="center" style="padding:40px 0;line-height:1.9"><b style="font-size:18px">${lv.queue.length ? "진행할 품목을 골라 주세요" : "라이브 품목이 없어요"}</b><br>${lv.on ? "" : "방송을 시작한 뒤 첫 품목을 소개하면 돼요.<br>"}
      ${lv.next ? `<button class="mg-cb mg-c3" id="cNext" style="margin-top:14px;padding:14px 28px" ${M.busy ? "disabled" : ""}>첫 품목 소개하기 ▶<small>${esc(lv.next.name)}</small></button>` : ""}</div>`;
  const on = (id, fn) => { const b = $("#" + id); if (b) b.onclick = fn; };
  on("cOpen", () => act("open"));
  on("cCd", () => act("countdown"));
  on("cNext", () => act("next"));
  on("cPause", () => act("pause"));
  on("cPass", async () => { if (await modal({ title: "유찰 처리", body: `‘${it.name}’을(를) 유찰로 넘길까요?\n나중에 목록에서 다시 부를 수 있어요.`, ok: "유찰 처리" })) act("pass"); });
  on("cUndo", async () => { if (await modal({ title: "마지막 입찰 취소", body: `${it.top.emp} 님의 ${won(it.top.amount)} 손들기를 취소할까요?\n채팅에 취소 안내가 올라가요.`, ok: "취소하기", danger: true })) act("undo"); });
  $$("[data-st]", c).forEach((b) => (b.onclick = () => act("step", { step: Number(b.dataset.st) }, "호가를 바꿨어요")));
  const si = $("#stIn"); if (si) { moneyInput(si); $("#stGo").onclick = () => { const v = Number(digits(si.value)); if (v) act("step", { step: v }, "호가를 바꿨어요"); }; }
}

boot();
