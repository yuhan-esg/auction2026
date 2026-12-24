// 서버 로직 테스트: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeCtx } from "./mock-cf.mjs";
const { Auction } = await import("../src/auction.js");

const env = { ADMIN_USERS: "170962:01046233945, 240022:010-5458-3721,071721:01090504601,110771:01054583721", SMS_MODE: "dry-run", EVENT_NAME: "테스트 경매", ANTI_SNIPE_SECONDS: "0" };
function setup(e = env) {
  const ctx = makeCtx();
  const d = new Auction(ctx, e);
  const call = async (method, path, body, headers = {}) => {
    const r = await d.fetch(new Request("http://x" + path, { method, headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined }));
    const ct = r.headers.get("content-type") || "";
    return { status: r.status, body: ct.includes("json") ? await r.json() : await r.text() };
  };
  let adminTok;
  const admin = async (m, p, b) => {
    if (!adminTok) adminTok = (await call("POST", "/api/login", { emp: "170962", phone: "01046233945", agree: true })).body.token;
    return call(m, "/api/admin" + p, b, { authorization: "Bearer " + adminTok });
  };
  const login = async (emp, phone = "01012345678") => {
    const r = await call("POST", "/api/login", { emp, phone, agree: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (m, p, b) => call(m, p, b, { authorization: "Bearer " + r.body.token });
  };
  return { d, ctx, call, admin, login };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("로그인 형식 검사", async () => {
  const { call } = setup();
  assert.equal((await call("POST", "/api/login", { emp: "12345", phone: "01012345678", agree: true })).status, 400);
  assert.equal((await call("POST", "/api/login", { emp: "201234", phone: "0212345678", agree: true })).status, 400);
  assert.equal((await call("POST", "/api/login", { emp: "201234", phone: "01012345678" })).status, 400);
  const ok = await call("POST", "/api/login", { emp: "201234", phone: "010-1234-5678", agree: true });
  assert.equal(ok.status, 200);
  assert.match(ok.body.token, /^[0-9a-f]{48}$/);
});

test("관리자 인증: 지정된 4명(사번+번호 일치)만", async () => {
  const { call, d } = setup();
  assert.equal((await call("GET", "/api/admin/overview")).status, 401);
  const tryAs = async (emp, phone) => {
    const l = (await call("POST", "/api/login", { emp, phone, agree: true })).body;
    const r = await call("GET", "/api/admin/overview", null, { authorization: "Bearer " + l.token });
    return [l.isAdmin, r.status];
  };
  assert.deepEqual(await tryAs("170962", "01046233945"), [true, 200]);
  assert.deepEqual(await tryAs("240022", "01054583721"), [true, 200]);
  assert.deepEqual(await tryAs("071721", "010-9050-4601"), [true, 200]);
  assert.deepEqual(await tryAs("110771", "01054583721"), [true, 200]);
  assert.deepEqual(await tryAs("170962", "01011112222"), [false, 403], "사번 맞고 번호 틀리면 일반 참여자");
  assert.deepEqual(await tryAs("201234", "01046233945"), [false, 403]);
  const l = (await call("POST", "/api/login", { emp: "071721", phone: "01090504601", agree: true })).body;
  d.env = { ...d.env, ADMIN_USERS: "170962:01046233945" };
  assert.equal((await call("GET", "/api/admin/overview", null, { authorization: "Bearer " + l.token })).status, 403, "명단에서 빠지면 바로 권한 해제");
  assert.equal((await call("GET", "/api/me", null, { authorization: "Bearer " + l.token })).body.isAdmin, false);
});

test("상세 사진: 추가, 순서 변경, 삭제", async () => {
  const { admin, call } = setup();
  const id = (await admin("POST", "/items", { no: 1, name: "A", start: 1000, step: 100, endAt: Date.now() + 60000 })).body.id;
  const px = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await admin("POST", `/items/${id}/photos`, { dataUrl: px })).body.id);
  let det = (await call("GET", "/api/items/" + id)).body;
  assert.deepEqual(det.photos, ids);
  assert.equal(det.item.photoVer, 3);
  await admin("PUT", `/items/${id}/photos/order`, { ids: [ids[2], ids[0], ids[1]] });
  await admin("DELETE", "/photos/" + ids[0]);
  det = (await call("GET", "/api/items/" + id)).body;
  assert.deepEqual(det.photos, [ids[2], ids[1]]);
  const img = await (await import("../src/auction.js")).Auction;
  assert.equal((await call("GET", "/api/photo/" + ids[2])).status, 200);
  assert.equal((await call("GET", "/api/photo/" + ids[0])).status, 404);
  assert.equal((await call("POST", "/api/admin/items/" + id + "/photos", { dataUrl: px })).status, 401, "로그인 없이 업로드 불가");
});

test("입찰 규칙: 최소가, 최고가 중복, 종료 후 차단, 낙찰, 문자 발송 없음", async () => {
  const { admin, login, call, d, ctx } = setup();
  const end = Date.now() + 1500;
  const c = await admin("POST", "/items", { no: 1, name: "스피커", start: 10000, step: 1000, endAt: end });
  assert.equal(c.status, 200);
  const id = c.body.id;
  assert.equal(ctx.alarmAt, end, "종료 시각에 알람 예약");
  const a = await login("211111", "01011112222");
  const b = await login("220222", "01033334444");

  assert.equal((await a("POST", "/api/bid", { itemId: id, amount: 9000 })).status, 409, "시작가 미만 거절");
  assert.equal((await a("POST", "/api/bid", { itemId: id, amount: 10000 })).status, 200, "시작가 입찰");
  await sleep(1001);
  assert.equal((await a("POST", "/api/bid", { itemId: id, amount: 20000 })).body.code, "already_top", "본인이 최고가면 거절");
  const low = await b("POST", "/api/bid", { itemId: id, amount: 10500 });
  assert.equal(low.status, 409); assert.equal(low.body.minNext, 11000);
  assert.equal((await b("POST", "/api/bid", { itemId: id, amount: 15000 })).status, 200);
  assert.equal((await b("POST", "/api/bid", { itemId: id, amount: 99999 })).status, 429, "1초 내 연속 입찰 제한");

  const st = (await call("GET", "/api/state")).body;
  assert.equal(st.items[0].top.amount, 15000);
  assert.equal(st.items[0].top.emp, "**0222", "사번 뒤 4자리만");
  assert.equal(st.items[0].minNext, 16000);
  assert.ok(!JSON.stringify(st).includes("0103333"), "공개 상태에 전화번호 없음");

  await sleep(end - Date.now() + 20);
  assert.equal((await a("POST", "/api/bid", { itemId: id, amount: 50000 })).body.code, "closed", "종료 후 입찰 차단");
  await d.alarm();
  const ov = (await admin("GET", "/overview")).body;
  assert.equal(ov.items[0].status, "sold");
  assert.equal(ov.items[0].winner.emp, "220222");
  assert.equal(ov.items[0].winner.phone, "010-3333-4444");
  assert.equal(ov.sms.length, 0, "문자 발송 기능 사용 안 함");
  assert.equal(ctx.alarmAt, null, "남은 경매 없으면 알람 해제");
  await d.alarm();
  assert.equal((await admin("GET", "/overview")).body.sms.length, 0);
});

test("유찰, 재오픈, 동시 입찰 순서", async () => {
  const { admin, login, d } = setup();
  const id = (await admin("POST", "/items", { no: 1, name: "A", start: 1000, step: 100, endAt: Date.now() + 300 })).body.id;
  await sleep(350); await d.alarm();
  let ov = (await admin("GET", "/overview")).body;
  assert.equal(ov.items[0].status, "unsold"); assert.equal(ov.sms.length, 0);
  await admin("PUT", "/items/" + id, { endAt: Date.now() + 60000 });
  ov = (await admin("GET", "/overview")).body;
  assert.equal(ov.items[0].status, "live", "종료 시각을 미래로 바꾸면 다시 진행");
  const users = await Promise.all(["170101", "170102", "170103"].map((e) => login(e)));
  const res = await Promise.all(users.map((u) => u("POST", "/api/bid", { itemId: id, amount: 1000 })));
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 409, 409], "같은 금액 동시 입찰은 한 건만 성공");
});

test("마감 직전 연장(옵션)", async () => {
  const { admin, login, call } = setup({ ...env, ANTI_SNIPE_SECONDS: "60" });
  const end = Date.now() + 10000;
  const id = (await admin("POST", "/items", { no: 1, name: "A", start: 1000, step: 100, endAt: end })).body.id;
  const a = await login("190001");
  const r = await a("POST", "/api/bid", { itemId: id, amount: 1000 });
  assert.equal(r.body.extended, true);
  assert.ok((await call("GET", "/api/state")).body.items[0].endAt > end + 40000);
});

test("관리자: 입찰 취소, CSV, 개인정보 삭제, 문구 미리보기", async () => {
  const { admin, login } = setup();
  const id = (await admin("POST", "/items", { no: 7, name: "머플러", start: 1000, step: 100, endAt: Date.now() + 60000 })).body.id;
  assert.equal((await admin("POST", "/items", { no: 7, name: "중복", start: 1, step: 1, endAt: Date.now() + 1 })).status, 409);
  const a = await login("180001", "01055556666");
  await a("POST", "/api/bid", { itemId: id, amount: 1000000 });
  const bids = (await admin("GET", `/items/${id}/bids`)).body.bids;
  assert.equal(bids.length, 1);
  assert.equal((await admin("DELETE", "/bids/" + bids[0].id)).status, 200);
  assert.equal((await admin("GET", "/overview")).body.items[0].bidCount, 0);
  await sleep(1001);
  assert.equal((await a("POST", "/api/bid", { itemId: id, amount: 1000 })).status, 200);
  const part = (await admin("GET", "/export.csv?type=participants")).body;
  assert.match(part, /"180001","010-5555-6666",.*,"1","0",""/);
  assert.match(part, /"170962","010-4623-3945",.*"O"/);
  const csv = (await admin("GET", "/export.csv?type=bids")).body;
  assert.match(csv, /180001/);
  await admin("POST", "/purge-personal");
  assert.doesNotMatch((await admin("GET", "/export.csv?type=bids")).body, /010-5555/);
  assert.equal((await a("GET", "/api/me")).status, 401, "삭제 후 재로그인 필요");
  assert.equal((await admin("POST", "/sms-preview", { template: "{물품명} {낙찰가}" })).status, 410, "문자 기능 꺼짐");
});

test("문자 발송 기능 꺼짐: live 모드여도 아무것도 보내지 않음", async () => {
  const { admin, login, d } = setup({ ...env, SMS_MODE: "live" });
  const id = (await admin("POST", "/items", { no: 1, name: "A", start: 1000, step: 100, endAt: Date.now() + 400 })).body.id;
  const a = await login("600001");
  await a("POST", "/api/bid", { itemId: id, amount: 1000 });
  await sleep(450); await d.alarm();
  assert.equal((await admin("GET", "/overview")).body.sms.length, 0);
  assert.equal((await admin("POST", "/items/" + id + "/notify")).status, 410);
});

test("샘플 물품: 개수·상태 골라 넣기, 자동 낙찰, 문자는 실제 발송 안 함, 샘플만 삭제", async () => {
  let fetched = 0;
  const realFetch = globalThis.fetch; globalThis.fetch = async (...a) => { fetched++; return realFetch(...a); };
  try {
    const { admin, call, d } = setup({ ...env, SMS_MODE: "live", SOLAPI_API_KEY: "k", SOLAPI_API_SECRET: "s", SMS_FROM: "0212345678" });
    await admin("POST", "/items", { no: 1, name: "진짜 물품", start: 1000, step: 100, endAt: Date.now() + 60000 });
    const r = await admin("POST", "/samples", { count: 6, status: "mix" });
    assert.equal(r.body.items.length, 6);
    assert.equal(r.body.items[0].no, 2, "기존 번호 다음부터");
    assert.deepEqual(r.body.items.map((x) => x.status), ["ready", "live", "done", "ready", "live", "done"]);
    assert.equal((await admin("POST", "/samples", { count: 2, status: "done" })).body.items.length, 2, "여러 번 넣을 수 있음");
    await d.alarm();
    const ov = (await admin("GET", "/overview")).body;
    assert.equal(ov.items.filter((i) => i.status === "sold").length, 4, "완료 4개는 낙찰");
    assert.equal(ov.items.filter((i) => i.sample && i.status === "live" && i.bidCount === 0).length, 2, "준비중은 입찰 없음");
    assert.equal(ov.sms.length, 0);
    assert.equal(fetched, 0, "솔라피 호출 없음");
    const sold = ov.items.find((i) => i.status === "sold");
    assert.ok(sold);
    const roster = (await admin("GET", "/roster")).body.rows;
    assert.ok(roster.some((x) => x.state === "won") && roster.some((x) => x.state === "leading"));
    assert.match((await admin("GET", "/export.csv?type=roster")).body, /"낙찰완료"/);
    assert.equal((await admin("DELETE", "/samples")).body.deleted, 8);
    assert.deepEqual((await call("GET", "/api/state")).body.items.map((i) => i.name), ["진짜 물품"]);
  } finally { globalThis.fetch = realFetch; }
});

test("희망가: 시작 전에만, 1인 1개 수정/취소, 금액 비공개, 관리자 통계", async () => {
  const { admin, login, call } = setup();
  const id = (await admin("POST", "/items", { no: 1, name: "A", start: 0, step: 1000, endAt: Date.now() + 86400000 })).body.id;
  const a = await login("700001"), b = await login("700002"), c = await login("700003");
  assert.equal((await a("POST", "/api/wish", { itemId: id, amount: 30000 })).body.code, "wish_closed", "시작 시각 없으면 접수 안 함");
  await admin("PUT", "/schedule", { startAt: Date.now() + 3600000 });
  assert.equal((await a("POST", "/api/wish", { itemId: id, amount: 30000 })).status, 200);
  assert.equal((await a("POST", "/api/wish", { itemId: id, amount: 41000 })).status, 429, "1초 안에 연속 불가");
  await sleep(1001);
  assert.equal((await a("POST", "/api/wish", { itemId: id, amount: 40000 })).status, 200, "수정");
  await b("POST", "/api/wish", { itemId: id, amount: 20000 });
  await c("POST", "/api/wish", { itemId: id, amount: 9000000 });
  const pub = (await call("GET", "/api/state")).body;
  assert.equal(pub.items[0].wishCount, 3);
  assert.ok(!JSON.stringify(pub).includes("40000") && !JSON.stringify(pub).includes("9000000"), "금액은 공개 안 됨");
  assert.equal(pub.schedule.wishOpen, true); assert.equal(pub.schedule.started, false);
  assert.deepEqual((await a("GET", "/api/my")).body.wishes, { [id]: 40000 });
  const w = (await admin("GET", "/overview")).body.items[0].wish;
  assert.deepEqual(w, { count: 3, priced: 3, avg: 3020000, median: 40000, min: 20000, max: 9000000 });
  await sleep(1001);
  await c("POST", "/api/wish", { itemId: id, amount: null });
  assert.equal((await admin("GET", "/overview")).body.items[0].wish.count, 2, "취소");
  assert.equal((await a("POST", "/api/bid", { itemId: id, amount: 50000 })).body.code, "not_started", "시작 전 입찰 불가");
  assert.match((await admin("GET", "/export.csv?type=wishes")).body, /"700001","40000"/);
  await admin("PUT", "/schedule", { startAt: Date.now() + 3600000, wishEndAt: Date.now() - 1 });
  assert.equal((await b("POST", "/api/wish", { itemId: id, amount: 1 })).body.code, "wish_closed", "희망가 마감 후");
  await admin("PUT", "/schedule", { startAt: Date.now() - 1 });
  assert.equal((await call("GET", "/api/state")).body.schedule.started, true);
  const r = await a("POST", "/api/bid", { itemId: id, amount: 500 });
  assert.equal(r.body.minNext, 1000, "시작가 0이면 입찰 단위부터");
  assert.equal((await a("POST", "/api/bid", { itemId: id, amount: 1000 })).status, 200);
});

test("30초 리셋: 기본값 30, 무제한 연장, 관리자 설정으로 변경", async () => {
  const { admin, login, call } = setup({ ...env, ANTI_SNIPE_SECONDS: undefined });
  const end = Date.now() + 20000; // 20초 남음
  const id = (await admin("POST", "/items", { no: 1, name: "A", start: 1000, step: 100, endAt: end })).body.id;
  const a = await login("800001"), b = await login("800002");
  assert.equal((await call("GET", "/api/state")).body.schedule.extendSeconds, 30);
  await a("POST", "/api/bid", { itemId: id, amount: 1000 });
  let it = (await call("GET", "/api/state")).body.items[0];
  assert.ok(it.endAt > end + 9000 && it.endAt <= Date.now() + 30000, "남은 시간이 30초로 리셋");
  assert.equal(it.extended, true); assert.equal(it.baseEndAt, end);
  const e1 = it.endAt;
  await sleep(300);
  await b("POST", "/api/bid", { itemId: id, amount: 1100 });
  it = (await call("GET", "/api/state")).body.items[0];
  assert.ok(it.endAt > e1, "또 연장 (제한 없음)");
  // 30초 넘게 남은 입찰은 연장 안 함
  const id2 = (await admin("POST", "/items", { no: 2, name: "B", start: 1000, step: 100, endAt: Date.now() + 60000 })).body.id;
  await sleep(1001);
  await a("POST", "/api/bid", { itemId: id2, amount: 1000 });
  assert.equal((await call("GET", "/api/state")).body.items[1].extended, false);
  await admin("PUT", "/schedule", { extendSeconds: 0 });
  assert.equal((await call("GET", "/api/state")).body.schedule.extendSeconds, 0);
});

test("물품별 입찰 버튼 금액 4개", async () => {
  const { admin, login, call } = setup();
  const id = (await admin("POST", "/items", { no: 1, name: "A", start: 50000, raises: [50000, 5000, 30000, 10000], endAt: Date.now() + 60000 })).body.id;
  const it = (await call("GET", "/api/state")).body.items[0];
  assert.deepEqual(it.raises, [5000, 10000, 30000, 50000], "작은 순으로 정렬");
  assert.equal((await admin("POST", "/items", { no: 2, name: "B", start: 0, raises: [1000, 0, 2, 3], endAt: Date.now() + 1 })).status, 400);
  const dflt = (await admin("POST", "/items", { no: 3, name: "C", start: 0, endAt: Date.now() + 60000 })).body.id;
  assert.deepEqual((await call("GET", "/api/items/" + dflt)).body.item.raises, [1000, 3000, 5000, 10000], "기본값");
  const a = await login("900101");
  await a("POST", "/api/bid", { itemId: id, amount: 50000 });
  assert.equal((await call("GET", "/api/items/" + id)).body.item.minNext, 55000, "다음 최소 = 가장 작은 버튼");
  await admin("PUT", "/items/" + id, { raises: [10000, 20000, 30000, 40000] });
  assert.equal((await call("GET", "/api/items/" + id)).body.item.minNext, 60000);
});


test("보안: 관리자 PIN, 잠금, PIN 변경 시 권한 해제, 기기 5개 제한, 공개 응답에 개인정보 없음", async () => {
  const { call, d } = setup({ ...env, ADMIN_PIN: "482913" });
  const L = (b) => call("POST", "/api/login", { agree: true, ...b });
  // 일반 로그인으로는 관리자가 안 됨
  const plain = (await L({ emp: "170962", phone: "01046233945" })).body;
  assert.equal(plain.isAdmin, false);
  assert.equal((await call("GET", "/api/admin/overview", null, { authorization: "Bearer " + plain.token })).status, 403);
  // 틀린 PIN 5번 → 잠금
  for (let i = 0; i < 5; i++) assert.equal((await L({ emp: "170962", phone: "01046233945", admin: true, pin: "000000" })).status, 403);
  const locked = await L({ emp: "170962", phone: "01046233945", admin: true, pin: "482913" });
  assert.equal(locked.status, 429, "맞는 PIN이어도 잠금 중엔 불가");
  d.run(`DELETE FROM admin_fail`);
  const ok = (await L({ emp: "170962", phone: "01046233945", admin: true, pin: "482913" })).body;
  assert.equal(ok.isAdmin, true);
  assert.equal((await call("GET", "/api/admin/overview", null, { authorization: "Bearer " + ok.token })).status, 200);
  // PIN을 바꾸면 기존 관리자 로그인 무효
  d.env = { ...d.env, ADMIN_PIN: "211111" };
  assert.equal((await call("GET", "/api/admin/overview", null, { authorization: "Bearer " + ok.token })).status, 403);
  // 같은 사번 기기 5개까지만
  const toks = [];
  for (let i = 0; i < 7; i++) { toks.push((await L({ emp: "150555", phone: "01055555555" })).body.token); await sleep(2); }
  const alive = [];
  for (const t of toks) alive.push((await call("GET", "/api/me", null, { authorization: "Bearer " + t })).status);
  assert.deepEqual(alive, [401, 401, 200, 200, 200, 200, 200]);
  // 공개 응답엔 전화번호 없음
  const st = JSON.stringify((await call("GET", "/api/state")).body);
  assert.ok(!/010\d{8}|010-\d{4}/.test(st));
  // 이상한 토큰 / SQL 같은 입력
  assert.equal((await call("GET", "/api/me", null, { authorization: "Bearer ' OR 1=1 --" })).status, 401);
  assert.equal((await call("GET", "/api/items/x'%20OR%201=1")).status, 404);
});

test("같은 금액 동시 입찰 안내, 공지, 관리자 작업 기록", async () => {
  const { admin, login, call } = setup();
  const id = (await admin("POST", "/items", { no: 1, name: "머플러", start: 30000, raises: [1000, 3000, 5000, 10000], endAt: Date.now() + 60000 })).body.id;
  const a = await login("910001"), b = await login("910002");
  assert.equal((await a("POST", "/api/bid", { itemId: id, amount: 31000 })).status, 200);
  const r = await b("POST", "/api/bid", { itemId: id, amount: 31000 });
  assert.equal(r.body.code, "same_amount");
  assert.match(r.body.error, /같은 금액\(31,000원\)이 .* 먼저 들어왔어요/);
  // 공지: 기본 안내가 상태에 실려 감, 관리자가 바꾸면 바뀜, 비우면 숨김
  assert.match((await call("GET", "/api/state")).body.notice, /바로 입찰/);
  await admin("PUT", "/schedule", { notice: "담당자: 총무팀 (내선 1234)" });
  assert.equal((await call("GET", "/api/state")).body.notice, "담당자: 총무팀 (내선 1234)");
  await admin("PUT", "/schedule", { notice: "" });
  assert.equal((await call("GET", "/api/state")).body.notice, "");
  // 입찰 취소 → 기록에 누가, 어떤 입찰을
  const bid = (await admin("GET", `/items/${id}/bids`)).body.bids[0];
  await admin("DELETE", "/bids/" + bid.id);
  const log = (await admin("GET", "/log")).body.log;
  const cancel = log.find((x) => x.action === "입찰 취소");
  assert.equal(cancel.emp, "170962");
  assert.equal(cancel.item_name, "머플러");
  assert.match(cancel.detail, /사번 910001 · 31,000원/);
  assert.ok(log.some((x) => x.action === "물품 등록"));
  assert.ok(log.some((x) => x.action === "설정 변경" && /공지/.test(x.detail)));
  assert.equal((await a("GET", "/api/admin/log")).status, 403, "일반 참여자는 기록 못 봄");
});

test("라이브 경매: 등록, 순서, 손들기, 동시 손들기, 카운트다운 낙찰, 유찰, 채팅", async () => {
  const { call, admin, login } = setup();
  const mk = async (name, start, step) => (await admin("POST", "/items", { no: Math.floor(Math.random() * 1e6), name, start, step, live: true })).body.id;
  const a = await mk("야돈 피규어", 30000, 5000), b = await mk("무선 청소기", 200000, 20000);
  let st = (await call("GET", "/api/state")).body;
  assert.deepEqual(st.live.queue.map((q) => q.name), ["야돈 피규어", "무선 청소기"]);
  assert.ok(st.live.at > 0, "방송 시각 기본값");
  // 웹 입찰은 막힘
  const u1 = await login("211111"), u2 = await login("220222"), u3 = await login("230333");
  assert.equal((await u1("POST", "/api/bid", { itemId: a, amount: 30000 })).body.code, "live_only");
  // 방송 전에는 손들기 불가
  assert.equal((await u1("POST", "/api/live/bid", { itemId: a, amount: 30000 })).body.code, "off_air");
  assert.equal((await admin("POST", "/live", { a: "open" })).status, 409); // 품목 선택 전
  await admin("POST", "/live", { a: "onair", on: true });
  assert.equal((await admin("POST", "/live", { a: "next" })).body.live.item.name, "야돈 피규어");
  assert.equal((await u1("POST", "/api/live/bid", { itemId: a, amount: 30000 })).body.code, "not_open");
  await admin("POST", "/live", { a: "open" });
  assert.equal((await u1("POST", "/api/live/bid", { itemId: a, amount: 30000 })).status, 200);
  // 같은 금액을 늦게 누르면 먼저 도착한 사람만 인정
  const late = await u2("POST", "/api/live/bid", { itemId: a, amount: 30000 });
  assert.equal(late.body.code, "stale"); assert.match(late.body.error, /먼저 손들었어요[\s\S]*35,000원/);
  assert.equal((await u1("POST", "/api/live/bid", { itemId: a, amount: 35000 })).body.code, "already_top");
  assert.equal((await u2("POST", "/api/live/bid", { itemId: a, amount: 35000 })).status, 200);
  // 호가 변경
  await admin("POST", "/live", { a: "step", step: 10000 });
  assert.equal((await call("GET", "/api/state")).body.live.item.ask, 45000);
  // 진행 중엔 다음 품목으로 못 넘어감
  assert.equal((await admin("POST", "/live", { a: "next" })).status, 409);
  // 마지막 입찰 취소
  await admin("POST", "/live", { a: "undo" });
  assert.equal((await call("GET", "/api/state")).body.live.item.top.amount, 30000);
  await sleep(1100);
  assert.equal((await u3("POST", "/api/live/bid", { itemId: a, amount: 40000 })).status, 200);
  // 카운트다운 → 마감 시각이 지나면 낙찰
  const cd = (await admin("POST", "/live", { a: "countdown" })).body.live;
  assert.equal(cd.phase, "countdown"); assert.ok(cd.cdEnd > Date.now());
  await sleep(5200);
  st = (await call("GET", "/api/state")).body;
  const ya = st.items.find((x) => x.id === a);
  assert.equal(ya.status, "sold"); assert.equal(ya.top.amount, 40000);
  assert.equal(st.live.phase, "closed");
  // 다음 품목: 아무도 안 손들면 유찰 → 다시 부르기
  assert.equal((await admin("POST", "/live", { a: "next" })).body.live.item.name, "무선 청소기");
  await admin("POST", "/live", { a: "open" });
  await admin("POST", "/live", { a: "pass" });
  st = (await call("GET", "/api/state")).body;
  assert.equal(st.items.find((x) => x.id === b).status, "unsold");
  await admin("POST", "/live", { a: "recall", itemId: b });
  assert.equal((await call("GET", "/api/state")).body.items.find((x) => x.id === b).status, "live");
  // 채팅: 길이 제한, 도배 제한, 금지
  assert.equal((await u1("POST", "/api/live/chat", { text: "와 귀엽다" })).status, 200);
  assert.equal((await u1("POST", "/api/live/chat", { text: "또" })).status, 429);
  assert.equal((await u2("POST", "/api/live/chat", { text: "가".repeat(51) })).status, 400);
  const msgs = (await call("GET", "/api/live/chat")).body.msgs;
  const mine = msgs.find((m) => m.text === "와 귀엽다");
  assert.equal(mine.who, "**1111"); assert.equal(mine.emp, undefined);
  assert.ok(msgs.some((m) => m.kind === "sys" && /40,000원에 낙찰/.test(m.text)));
  await admin("POST", "/live", { a: "mute", id: mine.id });
  await sleep(2100);
  assert.equal((await u1("POST", "/api/live/chat", { text: "다시" })).status, 403);
  await admin("POST", "/live", { a: "chatdel", id: mine.id });
  assert.ok(!(await call("GET", "/api/live/chat")).body.msgs.some((m) => m.id === mine.id));
  // 영상 주소
  assert.equal((await admin("POST", "/live", { a: "settings", url: "https://naver.com" })).status, 400);
  const lv = (await admin("POST", "/live", { a: "settings", url: "https://youtu.be/abcDEF12345" })).body.live;
  assert.match(lv.embed, /youtube-nocookie\.com\/embed\/abcDEF12345/);
});

test("라이브: 채팅창 비우기 (입찰 기록은 그대로)", async () => {
  const { call, admin, login } = setup();
  const id = (await admin("POST", "/items", { no: 1, name: "테스트 물품", start: 10000, step: 1000, live: true })).body.id;
  await admin("POST", "/live", { a: "onair", on: true }); await admin("POST", "/live", { a: "next" }); await admin("POST", "/live", { a: "open" });
  const u = await login("211111");
  await u("POST", "/api/live/chat", { text: "테스트" });
  assert.equal((await u("POST", "/api/live/bid", { itemId: id, amount: 10000 })).status, 200);
  assert.ok((await call("GET", "/api/live/chat")).body.msgs.length > 0);
  assert.equal((await admin("POST", "/live", { a: "chatclear" })).status, 200);
  assert.equal((await call("GET", "/api/live/chat")).body.msgs.length, 0);
  assert.equal((await call("GET", "/api/state")).body.live.item.top.amount, 10000);
});

test("라이브 초기화: 테스트 기록 지우고 방송 전 상태로", async () => {
  const { call, admin, login } = setup();
  const id = (await admin("POST", "/items", { no: 1, name: "테스트 물품", start: 10000, step: 1000, live: true })).body.id;
  await admin("POST", "/live", { a: "settings", url: "https://youtu.be/abcDEF12345" });
  await admin("POST", "/live", { a: "onair", on: true }); await admin("POST", "/live", { a: "next" }); await admin("POST", "/live", { a: "open" });
  const u = await login("211111");
  await u("POST", "/api/live/bid", { itemId: id, amount: 10000 });
  await admin("POST", "/live", { a: "countdown" }); await sleep(5200);
  assert.equal((await call("GET", "/api/state")).body.items[0].status, "sold");
  assert.equal((await admin("POST", "/live", { a: "reset", confirm: "아니" })).status, 400);
  const lv = (await admin("POST", "/live", { a: "reset", confirm: "초기화" })).body.live;
  assert.equal(lv.on, false); assert.equal(lv.item, null); assert.equal(lv.queue[0].state, "wait"); assert.ok(lv.embed);
  const st = (await call("GET", "/api/state")).body;
  assert.equal(st.items[0].status, "live"); assert.equal(st.items[0].bidCount, 0);
  assert.equal((await call("GET", "/api/live/chat")).body.msgs.length, 0);
});

test("같은 회사 인터넷 주소에서 많은 사람이 한꺼번에 로그인해도 막히지 않음", async () => {
  const { call } = setup();
  let ok = 0;
  for (let i = 0; i < 500; i++) if ((await call("POST", "/api/login", { emp: String(200001 + i), phone: "01012345678", agree: true })).status === 200) ok++;
  assert.equal(ok, 500);
  // 한 사번이 계속 시도하는 건 막음
  let blocked = false;
  for (let i = 0; i < 25; i++) if ((await call("POST", "/api/login", { emp: "201234", phone: "01012345678", agree: true })).status === 429) blocked = true;
  assert.ok(blocked);
});

test("물품 순서 바꾸기: 목록 순서와 라이브 진행 순서가 함께 바뀜", async () => {
  const { call, admin } = setup();
  const mk = async (no, name, live) => (await admin("POST", "/items", { no, name, start: 0, step: 1000, live, endAt: Date.now() + 60000 })).body.id;
  const a = await mk(1, "웹A", false), b = await mk(2, "라이브B", true), c = await mk(3, "웹C", false), d = await mk(4, "라이브D", true);
  assert.equal((await admin("POST", "/order", { ids: [a, b] })).status, 409, "일부만 보내면 거절");
  assert.equal((await admin("POST", "/order", { ids: [d, c, b, a] })).status, 200);
  let st = (await call("GET", "/api/state")).body;
  assert.deepEqual(st.items.map((x) => x.name), ["라이브D", "라이브B", "웹C", "웹A"], "라이브끼리 먼저, 일반끼리 다음");
  assert.deepEqual(st.live.queue.map((x) => x.name), ["라이브D", "라이브B"]);
  // 라이브 탭에서 순서를 바꾸면 전체 목록에서도 그 자리끼리 바뀜
  await admin("POST", "/live", { a: "order", ids: [b, d] });
  st = (await call("GET", "/api/state")).body;
  assert.deepEqual(st.live.queue.map((x) => x.name), ["라이브B", "라이브D"]);
  assert.deepEqual(st.items.map((x) => x.name), ["라이브B", "라이브D", "웹C", "웹A"]);
});

test("부하 테스트 접속자 지우기: 010-0000 번호로 들어온 가짜 접속자만 지움", async () => {
  const { call, admin, login } = setup();
  const id = (await admin("POST", "/items", { no: 1, name: "라이브", start: 0, step: 1000, live: true })).body.id;
  for (const a of ["onair", "next", "open"]) await admin("POST", "/live", { a, on: true });
  const real = await login("201234");
  await real("POST", "/api/live/chat", { text: "진짜 사람" });
  const f = await login("999001", "01000000001");
  await f("POST", "/api/live/chat", { text: "가짜" });
  assert.equal((await f("POST", "/api/live/bid", { itemId: id, amount: 1000 })).status, 200);
  const r = (await admin("POST", "/purge-loadtest")).body;
  assert.equal(r.removed, 1);
  const msgs = (await call("GET", "/api/live/chat")).body.msgs.map((m) => m.text);
  assert.ok(msgs.includes("진짜 사람") && !msgs.includes("가짜"));
  assert.equal((await call("GET", "/api/state")).body.live.item.top, null);
  assert.equal((await f("POST", "/api/live/chat", { text: "x" })).status, 401, "가짜 로그인은 끊김");
});

test("새로 추가한 라이브 품목은 라이브 묶음 끝에, 기부자 이름은 관리자에게만", async () => {
  const { call, admin } = setup();
  await admin("POST", "/items", { no: 1, name: "라이브1", start: 0, step: 50000, live: true, donor: "홍길동" });
  await admin("POST", "/items", { no: 2, name: "일반1", start: 0, raises: [1000, 2000, 3000, 5000], endAt: Date.now() + 60000, donor: "김철수" });
  await admin("POST", "/items", { no: 3, name: "라이브2", start: 0, step: 50000, live: true });
  const st = (await call("GET", "/api/state")).body;
  assert.deepEqual(st.items.map((x) => x.name), ["라이브1", "라이브2", "일반1"]);
  assert.ok(st.items.every((x) => !x.donor), "참여자 화면에는 기부자 이름 없음");
  assert.equal((await call("GET", "/api/items/" + st.items[0].id)).body.item.donor, "");
  const ov = (await admin("GET", "/overview")).body;
  assert.equal(ov.items.find((x) => x.name === "라이브1").donor, "홍길동");
});

test("종료 시각 일괄 변경은 라이브 품목을 건드리지 않음", async () => {
  const { admin } = setup();
  const web = (await admin("POST", "/items", { no: 1, name: "일반", start: 1000, step: 100, endAt: Date.now() + 86400e3 })).body;
  const live = (await admin("POST", "/items", { no: 2, name: "라이브", start: 0, step: 10000, live: true })).body;
  const t = Date.UTC(2026, 11, 31, 9, 0);
  assert.equal((await admin("POST", "/bulk-end", { endAt: t })).status, 200);
  const ov = (await admin("GET", "/overview")).body;
  assert.equal(ov.items.find((i) => i.id === web.id).endAt, t);
  assert.ok(ov.items.find((i) => i.id === live.id).endAt > t);
});

test("매니저 화면도 사번 뒤 4자리만, 낙찰 명단에는 전체 사번", async () => {
  const { admin, login } = setup();
  const a = (await admin("POST", "/items", { no: 1, name: "라이브A", start: 0, step: 10000, live: true })).body.id;
  const u = await login("240022");
  await admin("POST", "/live", { a: "onair", on: true }); await admin("POST", "/live", { a: "next" }); await admin("POST", "/live", { a: "open" });
  assert.equal((await u("POST", "/api/live/bid", { itemId: a, amount: 10000 })).status, 200);
  const lv = (await admin("GET", "/live")).body;
  assert.equal(lv.live.item.top.emp, "**0022");
  assert.ok(lv.msgs.filter((m) => m.kind === "bid").every((m) => m.who === "**0022" && m.emp === undefined));
  await admin("POST", "/live", { a: "countdown" });
  await new Promise((r) => setTimeout(r, 5600));
  await admin("POST", "/live", { a: "tick" }).catch(() => {});
  const roster = (await admin("GET", "/roster")).body.rows;
  const won = roster.find((r) => r.state === "won");
  assert.ok(won, JSON.stringify(roster));
  assert.equal(won.emp, "240022");
  // 일괄 변경을 눌러도 이미 낙찰된 라이브 품목은 다시 열리지 않음
  await admin("POST", "/bulk-end", { endAt: Date.now() + 86400e3 });
  assert.equal((await admin("GET", "/roster")).body.rows.find((r) => r.item && r.item.id === a).state, "won");
});

test("♥ 관심 있어요: 누르고 취소, 관리자 집계", async () => {
  const { admin, login } = setup();
  await admin("PUT", "/schedule", { startAt: Date.now() + 86400e3 });
  const id = (await admin("POST", "/items", { no: 1, name: "A", start: 0, step: 1000, endAt: Date.now() + 2 * 86400e3 })).body.id;
  const u = await login("240022"), v = await login("231111");
  assert.equal((await u("POST", "/api/wish", { itemId: id, like: true })).status, 200);
  assert.equal((await v("POST", "/api/wish", { itemId: id, amount: 50000 })).status, 200);
  let w = (await admin("GET", "/overview")).body.items[0].wish;
  assert.equal(w.count, 2); assert.equal(w.priced, 1); assert.equal(w.avg, 50000);
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal((await u("POST", "/api/wish", { itemId: id, like: false })).status, 200);
  w = (await admin("GET", "/overview")).body.items[0].wish;
  assert.equal(w.count, 1);
});

test("사번 양식 검사: 장난 입력은 막고, 가입 순서대로 명단", async () => {
  const { call, admin } = setup();
  const L = (emp) => call("POST", "/api/login", { emp, phone: "01012345678", agree: true });
  for (const bad of ["123456", "000000", "111111", "222222", "654321", "121212", "450123", "260000"]) {
    const r = await L(bad);
    assert.equal(r.status, 400, bad);
    assert.equal(r.body.error, "올바른 사번 양식이 아닙니다. 경매 담당자에게 문의 바랍니다.");
  }
  for (const ok of ["240022", "871321", "080001", "950255", "260001"]) assert.equal((await L(ok)).status, 200, ok);
  const rows = (await admin("GET", "/roster")).body.rows.filter((r) => ["240022", "871321", "080001"].includes(r.emp));
  assert.deepEqual(rows.map((r) => r.emp), ["240022", "871321", "080001"]);
  assert.ok(rows[0].seq < rows[1].seq && rows[1].seq < rows[2].seq);
});

test("강퇴: 기록을 지우고 로그아웃, 관리자·낙찰자는 보호", async () => {
  const { call, admin, login } = setup();
  await admin("PUT", "/schedule", { startAt: Date.now() + 86400e3 });
  const id = (await admin("POST", "/items", { no: 1, name: "A", start: 0, step: 1000, endAt: Date.now() + 2 * 86400e3 })).body.id;
  const u = await login("231111");
  assert.equal((await u("POST", "/api/wish", { itemId: id, like: true })).status, 200);
  const r = (await admin("POST", "/kick", { emp: "231111" })).body;
  assert.deepEqual(r.removed, ["231111"]);
  assert.equal((await u("GET", "/api/me")).status, 401);
  assert.equal((await admin("GET", "/overview")).body.items[0].wish.count, 0);
  assert.ok(!(await admin("GET", "/roster")).body.rows.some((x) => x.emp === "231111"));
  assert.deepEqual((await admin("POST", "/kick", { emp: "170962" })).body.removed, []);
});

test("강퇴: 끝난 물품에 진 입찰만 있던 사람도 명단에서 사라지고, 낙찰자는 남음", async () => {
  const { admin, login, d } = setup();
  const id = (await admin("POST", "/items", { no: 1, name: "A", start: 1000, step: 1000, endAt: Date.now() + 600 })).body.id;
  const a = await login("231201"), b = await login("231202");
  assert.equal((await a("POST", "/api/bid", { itemId: id, amount: 1000 })).status, 200);
  assert.equal((await b("POST", "/api/bid", { itemId: id, amount: 2000 })).status, 200);
  await sleep(700); await d.alarm();
  assert.deepEqual((await admin("POST", "/kick", { emp: "231201" })).body.removed, ["231201"]);
  assert.deepEqual((await admin("POST", "/kick", { emp: "231202" })).body.skipped, ["231202"]);
  const rows = (await admin("GET", "/roster")).body.rows;
  assert.ok(!rows.some((x) => x.emp === "231201"));
  assert.ok(rows.some((x) => x.emp === "231202" && x.state === "won"));
});

test("기부자 소속: 저장·수정되고 낙찰 CSV 사업(본)부·부서명·직위 칸에 나옴", async () => {
  const { admin } = setup();
  const id = (await admin("POST", "/items", { no: 1, name: "A", start: 1000, step: 1000, endAt: Date.now() + 86400e3, donor: "홍길동", donorDiv: "약품사업본부", donorDept: "영업기획팀", donorPos: "과장" })).body.id;
  let it = (await admin("GET", "/overview")).body.items[0];
  assert.deepEqual([it.donorDiv, it.donorDept, it.donorPos], ["약품사업본부", "영업기획팀", "과장"]);
  await admin("PUT", "/items/" + id, { donorPos: "부장" });
  it = (await admin("GET", "/overview")).body.items[0];
  assert.equal(it.donorPos, "부장"); assert.equal(it.donorDept, "영업기획팀");
  assert.match((await admin("GET", "/export.csv?type=winners")).body, /"1","","약품사업본부","영업기획팀","부장","홍길동","A"/);
});
