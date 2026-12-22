// 라이브 방송 부하 테스트: 가짜 시청자를 여러 명 접속시키고 채팅·손들기를 보냅니다.
//
// 사용법 (프로젝트 폴더에서, Node 22 이상)
//   node test/load-test.mjs https://사이트주소 --viewers 300 --chat 5 --minutes 3 --bid
//
//   --viewers  가짜 시청자 수 (기본 200, 최대 800)
//   --chat     1초에 보낼 채팅 수 (기본 5)
//   --minutes  테스트 시간(분) (기본 3)
//   --bid      넣으면 입찰 중일 때 가짜 시청자가 가끔 손들기도 함
//
// 가짜 시청자는 사번 999000~999799, 휴대폰 010-0000-xxxx 로 로그인합니다.
// 끝나면 관리자 화면에서 정리해 주세요.
//   1) 라이브 방송 탭 → 라이브 초기화 (라이브 테스트를 했다면)
//   2) 기타 탭 → 테스트 접속자 지우기

const args = process.argv.slice(2);
const BASE = (args.find((a) => /^https?:\/\//.test(a)) || "").replace(/\/+$/, "");
const opt = (k, d) => { const i = args.indexOf("--" + k); return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? Number(args[i + 1]) : d; };
const VIEWERS = Math.min(800, Math.max(1, opt("viewers", 200)));
const CHAT_PER_SEC = Math.max(0, opt("chat", 5));
const MINUTES = Math.max(0.1, opt("minutes", 3));
const BID = args.includes("--bid");
if (!BASE) {
  console.log("사이트 주소를 넣어 주세요.\n예) node test/load-test.mjs https://year-end-auction.yuhan-esg.workers.dev --viewers 300 --chat 5 --minutes 3");
  process.exit(1);
}
if (typeof WebSocket === "undefined") { console.log("Node 22 이상이 필요해요. (node --version 으로 확인)"); process.exit(1); }

const WS_URL = BASE.replace(/^http/, "ws") + "/api/ws";
const LINES = ["와 귀엽다", "실물 궁금해요", "우와", "얼마까지 갈까요ㅋㅋ", "화이팅!", "저거 갖고 싶다", "소리 잘 들려요", "👏👏", "좋은 일에 쓰인다니 좋네요", "다음 물품 뭐예요?", "ㅋㅋㅋㅋ", "두근두근"];
const st = { login: 0, loginFail: 0, open: 0, closed: 0, msgs: 0, chatOk: 0, chat429: 0, chatErr: 0, bidOk: 0, bidLose: 0, bidErr: 0, lat: [] };
const users = [];
let live = null;
const pending = new Map(); // 채팅 내용 → 보낸 시각 (화면에 돌아오기까지 걸린 시간 재기)

const api = async (path, body, token) => {
  const r = await fetch(BASE + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let d = {}; try { d = await r.json(); } catch (e) {}
  return { status: r.status, d };
};

async function login(i) {
  const emp = String(999000 + i);
  const phone = "0100000" + String(i).padStart(4, "0");
  for (let t = 0; t < 3; t++) {
    const r = await api("/api/login", { emp, phone, agree: true });
    if (r.status === 200) { st.login++; return { i, emp, token: r.d.token, lastChat: 0 }; }
    await new Promise((res) => setTimeout(res, 800));
  }
  st.loginFail++; return null;
}

function connect(u) {
  const ws = new WebSocket(WS_URL);
  u.ws = ws;
  ws.onopen = () => { st.open++; ws.send(JSON.stringify({ t: "view", on: true })); };
  ws.onmessage = (e) => {
    st.msgs++;
    if (e.data === "pong") return;
    let d; try { d = JSON.parse(e.data); } catch (er) { return; }
    if (d.type === "live") live = d.live;
    if (u.i === 0 && (d.type === "chats" || d.type === "chat")) {
      for (const m of d.msgs || [d.msg]) { const t = pending.get(m.text); if (t) { st.lat.push(Date.now() - t); pending.delete(m.text); } }
    }
  };
  ws.onclose = () => { st.closed++; st.open--; };
  ws.onerror = (e) => { st.wsErr = (st.wsErr || 0) + 1; if (st.wsErr === 1) console.log("  실시간 연결 오류:", e && (e.message || e.error?.message || e.type)); };
  u.ping = setInterval(() => { try { ws.send("ping"); } catch (e) {} }, 25000);
}

async function chatOnce() {
  const now = Date.now();
  const cand = users.filter((u) => now - u.lastChat > 2200);
  if (!cand.length) return;
  const u = cand[Math.floor(Math.random() * cand.length)];
  u.lastChat = now;
  const text = `${LINES[Math.floor(Math.random() * LINES.length)]} #${Math.floor(Math.random() * 1e5)}`;
  pending.set(text, Date.now());
  const r = await api("/api/live/chat", { text }, u.token);
  if (r.status === 200) st.chatOk++; else if (r.status === 429) st.chat429++; else { st.chatErr++; if (st.chatErr === 1) console.log("  채팅 오류:", r.d.error || r.status, "(방송 시작 전이면 정상이에요)"); }
}

async function refreshLive() { // 실시간 연결이 안 돼도 방송 상태를 알 수 있게 5초마다 직접 확인
  try { const r = await api("/api/state"); if (r.status === 200 && r.d.live) live = r.d.live; } catch (e) {}
}
async function bidOnce() {
  if (!live || !live.on || !live.item || !["open", "countdown"].includes(live.phase)) return;
  const u = users[Math.floor(Math.random() * users.length)];
  const r = await api("/api/live/bid", { itemId: live.item.id, amount: live.item.ask }, u.token);
  if (r.status === 200) { st.bidOk++; live.item.ask = r.d.ask; } else if (r.status === 409 || r.status === 429) { st.bidLose++; if (r.d.ask) live.item.ask = r.d.ask; } else { st.bidErr++; if (st.bidErr === 1) console.log("  손들기 오류:", r.d.error || r.status); }
}

function report(final) {
  const l = st.lat.slice().sort((a, b) => a - b);
  const p = (q) => (l.length ? l[Math.min(l.length - 1, Math.floor(l.length * q))] : "-");
  const ph = !live ? "확인 중" : !live.on ? "방송 전 (매니저 화면에서 ‘방송 시작’)" : !live.item ? "품목 소개 전 (‘첫 품목 소개하기’)" : { ready: "소개 중 (‘입찰 시작’을 눌러야 손들기 가능)", open: "입찰 중", countdown: "마감 카운트다운 중", paused: "잠시 멈춤", closed: "마감됨 (‘다음 품목’ → ‘입찰 시작’)" }[live.phase] || live.phase;
  if (!final) console.log(`  방송 상태: ${ph}`);
  console.log(`${final ? "\n[결과]" : "-"} 접속 중 ${st.open}/${users.length}명 · 받은 메시지 ${st.msgs} · 채팅 성공 ${st.chatOk} / 너무 많음(정상 제한) ${st.chat429} / 오류 ${st.chatErr}`
    + (BID ? ` · 손들기 성공 ${st.bidOk} / 밀림 ${st.bidLose} / 오류 ${st.bidErr}` : "")
    + ` · 채팅이 화면에 뜨기까지 보통 ${p(0.5)}ms, 느릴 때 ${p(0.95)}ms`);
}

(async () => {
  console.log(`대상: ${BASE}\n가짜 시청자 ${VIEWERS}명 · 채팅 초당 ${CHAT_PER_SEC}개 · ${MINUTES}분${BID ? " · 손들기 포함" : ""}\n로그인 중…`);
  for (let i = 0; i < VIEWERS; i += 20) {
    const batch = await Promise.all(Array.from({ length: Math.min(20, VIEWERS - i) }, (_, k) => login(i + k)));
    batch.filter(Boolean).forEach((u) => { users.push(u); connect(u); });
  }
  console.log(`로그인 ${st.login}명 (실패 ${st.loginFail}) · 접속 시작\n`);
  await new Promise((r) => setTimeout(r, 3000));
  const timers = [];
  if (CHAT_PER_SEC > 0) timers.push(setInterval(() => chatOnce().catch(() => st.chatErr++), 1000 / CHAT_PER_SEC));
  await refreshLive();
  timers.push(setInterval(refreshLive, 5000));
  if (BID) timers.push(setInterval(() => bidOnce().catch(() => st.bidErr++), 1500));
  timers.push(setInterval(() => report(false), 5000));
  const stop = () => {
    timers.forEach(clearInterval);
    users.forEach((u) => { clearInterval(u.ping); try { u.ws.close(); } catch (e) {} });
    report(true);
    console.log("\n끝났어요. 관리자 화면에서 정리해 주세요.\n 1) 라이브 방송 탭 → 라이브 초기화 (라이브 테스트를 했다면)\n 2) 기타 탭 → 테스트 접속자 지우기");
    setTimeout(() => process.exit(0), 500);
  };
  process.on("SIGINT", stop);
  setTimeout(stop, MINUTES * 60e3);
})();
