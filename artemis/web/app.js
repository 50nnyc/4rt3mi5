/* 4rt3mi5 — script de index.html (fica fora do HTML para o CSP bloquear qualquer script embutido). */
// Imagem que não carregou: some (data-err="hide") ou sai da página (data-err="remove"). Substitui o atributo
// de evento de erro embutido na tag, que o CSP sem 'unsafe-inline' não deixa rodar.
document.addEventListener("error", (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.dataset.err) return;
  if (img.dataset.err === "hide") img.style.visibility = "hidden";
  else if (img.dataset.err === "gone") img.style.display = "none";  // 0.34.0: pode ganhar outro endereço depois
  else img.remove();
}, true);
const MSG_INVALID_KEY = "Chave de acesso inválida, envie mensagem ao criador.";
const MSG_NO_INTERNET = "Sem conexão com a internet, conecte-se novamente.";
const MSG_NO_SERVER = "Servidor do 4rt3mi5 indisponível. Tentando de novo a cada 10 segundos…";
const RETRY_MS = 10000;

const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmt = (n) => Number(n || 0).toLocaleString("pt-BR");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const kk = (n) => Math.abs(n) >= 1e6 ? (n / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + "kk"
                : Math.abs(n) >= 1e3 ? (n / 1e3).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "k" : String(n || 0);
const dur = (s) => `${Math.floor((s || 0) / 3600)}h${String(Math.floor(((s || 0) % 3600) / 60)).padStart(2, "0")}`;
const when = (iso) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const dayLabel = (d) => d ? d.split("-").reverse().join("/") : "—";

const S = { api: "", desktop: false, acct: null, storeClaimed: false, key: null, token: null, keyExpires: null, me: null, nick: null, char: null, page: "home", offline: false };

/* ---------- armazenamento (navegador ou app desktop) ---------- */
const kv = {
  async get(k) {
    if (S.desktop) return await window.pywebview.api.kv_get(k);
    try { return localStorage.getItem(k); } catch { return null; }
  },
  async set(k, v) {
    if (S.desktop) return await window.pywebview.api.kv_set(k, v);
    try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {}
  },
};

function detectDesktop(ms) {
  return new Promise((resolve) => {
    if (window.pywebview && window.pywebview.api) return resolve(true);
    let done = false;
    window.addEventListener("pywebviewready", () => { if (!done) { done = true; resolve(true); } });
    setTimeout(() => { if (!done) { done = true; resolve(!!(window.pywebview && window.pywebview.api)); } }, ms);
  });
}

/* ---------- abertura ---------- */
$("#logo").innerHTML = [..."4rt3mi5"].map((c, i) => `<span style="animation-delay:${i * 70}ms">${c}</span>`).join("");
function splashShow(msg = "") {
  const sp = $("#splash");
  setSplashMsg(msg);
  sp.classList.remove("hidden", "fade", "play");
  void sp.offsetWidth; // reinicia a animação
  sp.classList.add("play");
  if (typeof Embers !== "undefined") Embers.start();
}
function setSplashMsg(msg) { $("#splashMsg").innerHTML = msg ? `<span class="dot"></span>${esc(msg)}` : ""; }
async function splashHide() {
  const sp = $("#splash");
  sp.classList.add("fade");
  await sleep(450);
  sp.classList.add("hidden");
  Embers.stop();
}
async function presentation(ms = 1800) { splashShow(); await sleep(ms); }

/* ---------- conexão ---------- */
async function timedFetch(url, opts = {}, ms = 7000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal, cache: "no-store" }); }
  finally { clearTimeout(t); }
}
async function serverOk() {
  try { return (await timedFetch(S.api + "/api/health", { headers: { "ngrok-skip-browser-warning": "1" } })).ok; } catch { return false; }
}
async function internetOk() {
  if (navigator.onLine === false) return false;
  try { await timedFetch("https://api.tibiadata.com/", { mode: "no-cors" }, 6000); return true; } catch { return false; }
}
/** Fica na tela de abertura, em loop a cada 10 s, até a conexão voltar. */
async function waitOnline(splashAlreadyVisible) {
  if (await serverOk()) return;
  if (S.offline) { while (S.offline) await sleep(500); return; }
  S.offline = true;
  if (!splashAlreadyVisible) splashShow();
  while (true) {
    setSplashMsg((await internetOk()) ? MSG_NO_SERVER : MSG_NO_INTERNET);
    await sleep(RETRY_MS);
    if (await serverOk()) break;
  }
  S.offline = false;
  versionCheckedAt = 0; checkNewVersion();  // 0.35.1: o servidor voltou (pode ter sido uma atualização)
  if (!splashAlreadyVisible) await splashHide();
  else setSplashMsg("");
  setTimeout(flushDrafts, 1000);  // 📤 manda os rascunhos guardados enquanto estava sem conexão
}
function startMonitor() {
  setInterval(() => { if (!S.offline) waitOnline(false); }, RETRY_MS);
  window.addEventListener("offline", () => { if (!S.offline) waitOnline(false); });
}

/* ---------- 0.35.1: aviso de versão nova ---------- */
// Uma aba aberta no celular continua rodando a versão com que foi carregada. O site compara essa versão com a do
// servidor e oferece o botão Atualizar; nunca recarrega sozinho. APP_VERSION acompanha artemis.__version__ (há teste).
const APP_VERSION = "0.38.1";
let versionCheckedAt = 0;
async function checkNewVersion() {
  if (S.desktop || Date.now() - versionCheckedAt < 60000) return;
  versionCheckedAt = Date.now();
  try {
    const d = await (await timedFetch(S.api + "/api/health", { headers: { "ngrok-skip-browser-warning": "1" } })).json();
    if (d.version) $("#newVersion").classList.toggle("hidden", d.version === APP_VERSION);
  } catch {}  // sem conexão: tenta de novo na próxima
}
function watchVersion() {
  checkNewVersion();
  setInterval(checkNewVersion, 10 * 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkNewVersion(); });
  window.addEventListener("pageshow", (e) => { if (e.persisted) checkNewVersion(); });
}
$("#newVersionBtn").addEventListener("click", () => location.reload());
/* 0.35.3: o atalho 🧾 Alterações (canto de baixo) some enquanto a tela rola e volta quando ela para */
let scrollIdle = 0;
window.addEventListener("scroll", () => {
  document.body.classList.add("scrolling");
  clearTimeout(scrollIdle);
  scrollIdle = setTimeout(() => document.body.classList.remove("scrolling"), 900);
}, { passive: true });

/* ---------- API ---------- */
class ApiError extends Error { constructor(msg, status, hint, reason) { super(msg); this.status = status; this.hint = hint; this.reason = reason; } }
async function api(method, path, body) {
  let res;
  try {
    res = await timedFetch(S.api + path, {
      method, headers: authHeaders(body ? { "Content-Type": "application/json" } : {}),
      body: body ? JSON.stringify(body) : undefined,
    }, 30000);
  } catch {
    waitOnline(false);
    throw new ApiError("Sem conexão. Tente de novo quando voltar.", 0);
  }
  const data = await res.json().catch(() => ({}));
  const d = data.detail;
  if (res.status === 401) {
    if (d && d.reason === "device") { await needVerification(d.message); throw new ApiError(d.message, 401); }
    if (d && d.reason === "account") { await accountOut(MSG_SESSION_ENDED); throw new ApiError(MSG_SESSION_ENDED, 401); }
    await lockOut(MSG_INVALID_KEY); throw new ApiError(MSG_INVALID_KEY, 401);
  }
  if (!res.ok) throw new ApiError(typeof d === "object" && d ? d.message : (d || `Erro ${res.status}`), res.status, d && d.hint, d && d.reason);
  return data;
}
// O ngrok (plano grátis) mostra uma página de aviso para navegadores; este cabeçalho pula o aviso.
const NGROK = { "ngrok-skip-browser-warning": "1" };
function authHeaders(extra = {}) {
  return { ...NGROK, "X-Access-Key": S.key || "", "X-Device-Token": S.token || "", "X-Account-Token": S.acct || "", ...extra };
}
const MSG_SESSION_ENDED = "Sua sessão terminou. Entre na sua conta de novo.";

/* ---------- 0.16.0: conta (login com senha, antes da chave) ---------- */
const USER_RE = /^[A-Za-z0-9]{3,20}$/, PASS_RE = /^[A-Za-z0-9_!@-]{6,64}$/;
/** POST das rotas de conta. Não usa api(): aqui 401 é "senha incorreta", não chave inválida. */
async function acctPost(path, body, headers = {}) {
  const res = await timedFetch(S.api + path, {
    method: "POST", headers: { ...NGROK, "X-Account-Token": S.acct || "", ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  }, 30000).catch(() => null);
  if (!res) return { ok: false, status: 0, message: "Sem conexão com o servidor." };
  const data = await res.json().catch(() => ({}));
  const d = data.detail;
  return { ok: res.ok, status: res.status, data, reason: d && d.reason,
           message: typeof d === "object" && d ? d.message : (d || `Erro ${res.status}`) };
}
function showLogin(mode = "") {
  showOnly("loginScreen");
  $("#loginBox").classList.toggle("hidden", mode !== "login");
  $("#registerBox").classList.toggle("hidden", mode !== "register");
  $("#showLogin").classList.toggle("on", mode === "login");
  $("#showRegister").classList.toggle("on", mode === "register");
  $("#loginErr").textContent = ""; $("#registerErr").textContent = "";
  $("#resetBox").classList.add("hidden"); $("#forgotBox").innerHTML = "";
  $("#forgotBtn").classList.remove("hidden"); $("#haveResetBtn").classList.add("hidden");
  if (mode) setTimeout(() => $(mode === "login" ? "#loginUser" : "#regUser").focus(), 50);
  loadGuestNews();  // 0.22.3: as 2 notícias de quem ainda não tem conta
}
$("#showLogin").addEventListener("click", () => showLogin("login"));
$("#showRegister").addEventListener("click", () => showLogin("register"));

/* ---------- 0.22.3: sem conta — Lootsplit (só calcula; nada fica salvo) e as 2 notícias mais novas ---------- */
async function publicFetch(method, path, body) {
  const res = await timedFetch(S.api + path, {
    method, headers: { ...NGROK, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }, 30000).catch(() => null);
  if (!res) throw new ApiError("Sem conexão com o servidor.", 0);
  const data = await res.json().catch(() => ({}));
  const d = data.detail;
  if (!res.ok) throw new ApiError(typeof d === "object" && d ? d.message : (d || `Erro ${res.status}`), res.status);
  return data;
}
$("#guestLootBtn").addEventListener("click", async () => {
  const raw = $("#guestLootText").value.trim(), err = $("#guestLootErr"), out = $("#guestLootResult");
  if (!raw) { err.textContent = "Cole o Party Hunt Analyser primeiro."; return; }
  const btn = $("#guestLootBtn"); btn.disabled = true; err.textContent = ""; out.innerHTML = "";
  try {
    const h = await publicFetch("POST", "/api/public/lootsplit", { raw_text: raw });
    out.innerHTML = `${quickTransfers(h)}${partyMessages(h)}<h2>Detalhes</h2>${huntCard(h, "", "Resultado")}`;
    countUp(out);
    out.scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "start" });
  } catch (e) {
    err.textContent = e.message;
  } finally { btn.disabled = false; }
});
document.addEventListener("click", (e) => {
  if (!e.target.closest("[data-go-register]")) return;
  e.preventDefault();
  showLogin("register");
  window.scrollTo({ top: 0, behavior: reduceMotion() ? "auto" : "smooth" });
});
let guestNewsLang = null;
async function loadGuestNews() {
  if (guestNewsLang === I18N.lang) return;
  const el = $("#guestNews");
  guestNewsLang = I18N.lang;
  el.innerHTML = skeleton("list");
  try {
    const d = await publicFetch("GET", "/api/public/news?lang=" + encodeURIComponent(I18N.lang));
    el.innerHTML = d.news.length
      ? d.news.map((n, i) => tnCard(n, false, i === 0)).join("") + `<p class="hint">${TN_CREDIT}</p>`
      : `<div class="card muted">As notícias ainda estão sendo buscadas pela primeira vez. Volte em alguns minutos.</div>`;
  } catch {
    guestNewsLang = null;
    el.innerHTML = `<div class="card muted">Não consegui carregar as notícias agora. Tente de novo mais tarde.</div>`;
  }
}
I18N.onChange(() => { if (!$("#loginScreen").classList.contains("hidden")) loadGuestNews(); });

/* 0.23.0: o app para Windows foi descontinuado (sem download; o 4rt3mi5 é só o site). */

/* 0.17.0: "Esqueceu conta/senha?" → pedido ao adm pelo WhatsApp; o adm manda um código para criar nova senha */
$("#forgotBtn").addEventListener("click", () => {
  $("#forgotBtn").classList.add("hidden");
  $("#haveResetBtn").classList.remove("hidden");
  recoveryForm($("#forgotBox"), { reason: "lost_login", lostLogin: true });
});
$("#haveResetBtn").addEventListener("click", () => {
  $("#loginBox").classList.add("hidden");
  $("#resetBox").classList.remove("hidden");
  $("#resetErr").textContent = "";
  $("#resetUser").value = $("#loginUser").value.trim();
  setTimeout(() => $($("#resetUser").value ? "#resetCode" : "#resetUser").focus(), 50);
});
$("#resetBack").addEventListener("click", () => showLogin("login"));
$("#resetForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const user = $("#resetUser").value.trim(), code = $("#resetCode").value.replace(/\s+/g, "").toUpperCase();
  const pass = $("#resetPass").value, pass2 = $("#resetPass2").value, err = $("#resetErr");
  if (!user || !code) { err.textContent = "Preencha a conta e o código."; return; }
  if (!PASS_RE.test(pass)) { err.textContent = "A senha aceita apenas números, letras e os caracteres especiais _ ! @ - (mínimo de 6)."; return; }
  if (pass !== pass2) { err.textContent = "As senhas não são iguais."; return; }
  const btn = e.currentTarget.querySelector("button[type=submit]"); btn.disabled = true; err.textContent = "";
  const r = await acctPost("/api/account/reset", { username: user, code, password: pass, confirm: pass2 });
  btn.disabled = false;
  if (!r.ok) { err.textContent = r.message; if (r.status === 0) waitOnline(false); return; }
  $("#resetPass").value = ""; $("#resetPass2").value = ""; $("#resetCode").value = "";
  await presentation(1200);
  await enterAccount(r.data);
  await splashHide();
});

/* 0.17.0: chave vencida — renova grátis e volta de onde parou */
function showExpired() {
  showOnly("expiredScreen");
  $("#expiredErr").textContent = "";
}
$("#expiredRenew").addEventListener("click", async (e) => {
  const btn = e.currentTarget; btn.disabled = true; $("#expiredErr").textContent = "";
  const r = await acctPost("/api/account/renew", {});
  btn.disabled = false;
  if (!r.ok) {
    if (r.reason === "account") return accountOut(MSG_SESSION_ENDED);
    $("#expiredErr").textContent = r.message;
    return;
  }
  await presentation(1200);
  await enterAccount(r.data);
  await splashHide();
});
$("#expiredOut").addEventListener("click", () => accountOut(""));
async function accountOut(msg = "") {
  if (S.acct) acctPost("/api/account/logout");
  S.acct = null; S.key = null; S.token = null; S.me = null; S.char = null;
  await kv.set("acct", null); await kv.set("key", null); await kv.set("token", null);
  closeDrawer();
  showLogin("login");
  $("#loginErr").textContent = msg;
}
$("#acctOut").addEventListener("click", () => accountOut(""));

/** Depois da senha (ou ao reabrir): conta com chave e personagem entra direto; sem chave, vai para o 1º acesso. */
async function enterAccount(r) {
  S.acct = r.token; await kv.set("acct", r.token);
  S.storeClaimed = r.store_claimed;
  if (r.key && r.key_expired) {
    S.key = null; S.token = null; S.keyExpires = r.expires_at;
    showExpired();
    return;
  }
  if (r.key) {
    S.key = r.key; S.keyExpires = r.expires_at; S.token = r.device_token || null;
    await kv.set("key", r.key); await kv.set("token", S.token);
    if (S.token) { S.me = await api("GET", "/api/me").catch(() => null); await showNick(); }
    else showVerify();
    return;
  }
  // quem já usava o app só com o código (antes da 0.16.0): a chave deste aparelho passa para a conta sozinha
  const oldKey = await kv.get("key"), oldToken = await kv.get("token");
  if (oldKey && oldToken) {
    const auth = await checkKey(oldKey, oldToken);
    if (auth && auth.device_verified && !auth.other_account) {
      S.key = oldKey; S.token = oldToken; S.keyExpires = auth.expires_at;
      if ((await acctPost("/api/account/link", {}, authHeaders())).ok) {
        S.me = await api("GET", "/api/me").catch(() => null);
        await showNick();
        return;
      }
    }
    S.key = null; S.token = null;
    await kv.set("key", null); await kv.set("token", null);
  }
  await showFirstAccess();
}

$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const user = $("#loginUser").value.trim(), pass = $("#loginPass").value;
  if (!user || !pass) { $("#loginErr").textContent = "Preencha a conta e a senha."; return; }
  const btn = e.currentTarget.querySelector("button"); btn.disabled = true; $("#loginErr").textContent = "";
  const r = await acctPost("/api/account/login", { username: user, password: pass, device_token: (await kv.get("token")) || "" });
  btn.disabled = false;
  if (!r.ok) {
    $("#loginErr").textContent = r.message;
    $("#loginPass").value = ""; $("#loginPass").focus();
    if (r.status === 0) waitOnline(false);
    return;
  }
  $("#loginPass").value = "";
  await presentation(1200);
  await enterAccount(r.data);
  await splashHide();
});
/* 0.38.0: 📣 convite — quem chega por artemishunt.com.br/?ref=CÓDIGO leva o código até criar a conta */
const REF_KEY = "artemis.ref";
(() => { try { const ref = new URLSearchParams(location.search).get("ref"); if (ref && /^[A-Za-z0-9]{4,20}$/.test(ref)) localStorage.setItem(REF_KEY, ref); } catch {} })();
$("#registerForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const user = $("#regUser").value.trim(), pass = $("#regPass").value, pass2 = $("#regPass2").value;
  const err = $("#registerErr");
  if (!USER_RE.test(user)) { err.textContent = "A conta deve ter de 3 a 20 letras ou números, sem espaços nem caracteres especiais."; return; }
  if (!PASS_RE.test(pass)) { err.textContent = "A senha aceita apenas números, letras e os caracteres especiais _ ! @ - (mínimo de 6)."; return; }
  if (pass !== pass2) { err.textContent = "As senhas não são iguais."; return; }
  const btn = e.currentTarget.querySelector("button"); btn.disabled = true; err.textContent = "";
  let ref = ""; try { ref = localStorage.getItem(REF_KEY) || ""; } catch {}
  const r = await acctPost("/api/account/register", { username: user, password: pass, confirm: pass2, ref });
  btn.disabled = false;
  if (!r.ok) { err.textContent = r.message; if (r.status === 0) waitOnline(false); return; }
  try { localStorage.removeItem(REF_KEY); } catch {}
  $("#regPass").value = ""; $("#regPass2").value = "";
  await presentation(1200);
  await enterAccount(r.data);
  await splashHide();
});

/* ---------- chave de acesso ---------- */
/** null = sem conexão; false = chave inválida; objeto = {expires_at, claimed, device_verified, other_account} */
async function checkKey(key, token) {
  const res = await timedFetch(S.api + "/api/auth", { method: "POST", headers: { ...NGROK, "X-Access-Key": key, "X-Device-Token": token || "", "X-Account-Token": S.acct || "" } }).catch(() => null);
  if (!res) return null;
  if (!res.ok) return false;
  return res.json();
}
async function lockOut(msg, toFirstAccess = false) {
  S.key = null; S.token = null; S.me = null;
  await kv.set("key", null);
  await kv.set("token", null);
  closeDrawer();
  if (!S.acct) { showLogin("login"); $("#loginErr").textContent = msg || ""; return; }
  // 0.17.0: com conta, a chave pode só ter vencido (ela continua na conta): pergunta ao servidor o que mostrar
  const r = toFirstAccess ? { ok: false } : await acctPost("/api/account/resume", {});
  if (r.ok && r.data.key) return enterAccount(r.data);
  if (r.reason === "account") return accountOut(MSG_SESSION_ENDED);
  await showFirstAccess(msg);
}

/* 1º acesso da conta: chave grátis ou "já tenho um código" */
async function showFirstAccess(msg = "") {
  showOnly("keyScreen");
  $("#keyErr").textContent = msg || "";
  $("#keyWrong").classList.add("hidden"); $("#keyRecovery").innerHTML = "";
  $("#storeErr").textContent = ""; $("#storeGot").innerHTML = "";
  $("#storeFree").classList.remove("hidden");
  try {
    const s = await (await timedFetch(S.api + "/api/store", { headers: NGROK })).json();
   $("#storeFree").classList.toggle("hidden", !s.free || !!S.storeClaimed);
    if (S.storeClaimed) $("#storeErr").textContent = "Sua conta já gerou a chave gratuita. Se perdeu o acesso, use \"Já tenho um código\".";
    else if (!s.free) $("#storeErr").textContent = "A chave gratuita está pausada no momento. Peça um código para quem te indicou o 4rt3mi5.";
  } catch { $("#storeErr").textContent = "Sem conexão com o servidor."; }
}
$("#keyForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const key = $("#keyInput").value.replace(/\s+/g, "").toUpperCase();
  if (!key) return;
  const btn = e.currentTarget.querySelector("button"); btn.disabled = true;
  $("#keyErr").textContent = ""; $("#keyWrong").classList.add("hidden"); $("#keyRecovery").innerHTML = "";
  const auth = await checkKey(key, null);
  btn.disabled = false;
  if (auth === null) { $("#keyErr").textContent = "Sem conexão com o servidor."; return waitOnline(false); }
  if (!auth) { $("#keyWrong").classList.remove("hidden"); return; }
  if (auth.other_account) {
    recoveryForm($("#keyRecovery"), { reason: "key_taken", intro: "Esse código de acesso já está ligado a outra conta." });
    return;
  }
  S.key = key; S.keyExpires = auth.expires_at; S.token = null;
  await kv.set("key", key);
  await kv.set("token", null);
  $("#keyInput").value = "";
  await presentation(1400);
  askPlayerType(async (t) => { await kv.set("ptype_pending", t); showVerify(); });  // 0.20.0
  await splashHide();
});
$("#wrongYes").addEventListener("click", () => {
  $("#keyWrong").classList.add("hidden");
  recoveryForm($("#keyRecovery"), { reason: "lost_code" });
});
$("#wrongNo").addEventListener("click", () => {
  $("#keyWrong").classList.add("hidden");
  const card = $("#storeFreeCard");
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  card.classList.remove("flash"); void card.offsetWidth; card.classList.add("flash");
});

/* ---------- 0.17.0: WhatsApp com país (bandeira + DDI) e busca por qualquer parte do nome ---------- */
const COUNTRIES = ("AF|Afeganistão|93;ZA|África do Sul|27;AL|Albânia|355;DE|Alemanha|49;AD|Andorra|376;AO|Angola|244;"
  + "AI|Anguila|1264;AG|Antígua e Barbuda|1268;SA|Arábia Saudita|966;DZ|Argélia|213;AR|Argentina|54;AM|Armênia|374;"
  + "AW|Aruba|297;AU|Austrália|61;AT|Áustria|43;AZ|Azerbaijão|994;BS|Bahamas|1242;BH|Bahrein|973;BD|Bangladesh|880;"
  + "BB|Barbados|1246;BE|Bélgica|32;BZ|Belize|501;BJ|Benin|229;BM|Bermudas|1441;BY|Bielorrússia|375;BO|Bolívia|591;"
  + "BA|Bósnia e Herzegovina|387;BW|Botsuana|267;BR|Brasil|55;BN|Brunei|673;BG|Bulgária|359;BF|Burkina Faso|226;"
  + "BI|Burundi|257;BT|Butão|975;CV|Cabo Verde|238;CM|Camarões|237;KH|Camboja|855;CA|Canadá|1;BQ|Caribe Neerlandês|599;"
  + "QA|Catar|974;KZ|Cazaquistão|7;TD|Chade|235;CL|Chile|56;CN|China|86;CY|Chipre|357;CO|Colômbia|57;KM|Comores|269;"
  + "CG|Congo|242;CD|Congo (Rep. Democrática)|243;KP|Coreia do Norte|850;KR|Coreia do Sul|82;CI|Costa do Marfim|225;"
  + "CR|Costa Rica|506;HR|Croácia|385;CU|Cuba|53;CW|Curaçao|599;DK|Dinamarca|45;DJ|Djibuti|253;DM|Dominica|1767;"
  + "EG|Egito|20;SV|El Salvador|503;AE|Emirados Árabes Unidos|971;EC|Equador|593;ER|Eritreia|291;SK|Eslováquia|421;"
  + "SI|Eslovênia|386;ES|Espanha|34;SZ|Essuatíni|268;US|Estados Unidos|1;EE|Estônia|372;ET|Etiópia|251;FJ|Fiji|679;"
  + "PH|Filipinas|63;FI|Finlândia|358;FR|França|33;GA|Gabão|241;GM|Gâmbia|220;GH|Gana|233;GE|Geórgia|995;"
  + "GI|Gibraltar|350;GD|Granada|1473;GR|Grécia|30;GL|Groenlândia|299;GP|Guadalupe|590;GU|Guam|1671;GT|Guatemala|502;"
  + "GG|Guernsey|44;GY|Guiana|592;GF|Guiana Francesa|594;GN|Guiné|224;GQ|Guiné Equatorial|240;GW|Guiné-Bissau|245;"
  + "HT|Haiti|509;HN|Honduras|504;HK|Hong Kong|852;HU|Hungria|36;YE|Iêmen|967;IM|Ilha de Man|44;KY|Ilhas Cayman|1345;"
  + "CK|Ilhas Cook|682;FO|Ilhas Faroé|298;FK|Ilhas Malvinas|500;MP|Ilhas Marianas do Norte|1670;MH|Ilhas Marshall|692;"
  + "SB|Ilhas Salomão|677;TC|Ilhas Turks e Caicos|1649;VI|Ilhas Virgens Americanas|1340;VG|Ilhas Virgens Britânicas|1284;"
  + "IN|Índia|91;ID|Indonésia|62;IR|Irã|98;IQ|Iraque|964;IE|Irlanda|353;IS|Islândia|354;IL|Israel|972;IT|Itália|39;"
  + "JM|Jamaica|1876;JP|Japão|81;JE|Jersey|44;JO|Jordânia|962;KI|Kiribati|686;XK|Kosovo|383;KW|Kuwait|965;LA|Laos|856;"
  + "LS|Lesoto|266;LV|Letônia|371;LB|Líbano|961;LR|Libéria|231;LY|Líbia|218;LI|Liechtenstein|423;LT|Lituânia|370;"
  + "LU|Luxemburgo|352;MO|Macau|853;MK|Macedônia do Norte|389;MG|Madagascar|261;MY|Malásia|60;MW|Malawi|265;"
  + "MV|Maldivas|960;ML|Mali|223;MT|Malta|356;MA|Marrocos|212;MQ|Martinica|596;MU|Maurício|230;MR|Mauritânia|222;"
  + "YT|Mayotte|262;MX|México|52;MM|Mianmar|95;FM|Micronésia|691;MZ|Moçambique|258;MD|Moldávia|373;MC|Mônaco|377;"
  + "MN|Mongólia|976;ME|Montenegro|382;MS|Montserrat|1664;NA|Namíbia|264;NR|Nauru|674;NP|Nepal|977;NI|Nicarágua|505;"
  + "NE|Níger|227;NG|Nigéria|234;NU|Niue|683;NO|Noruega|47;NC|Nova Caledônia|687;NZ|Nova Zelândia|64;OM|Omã|968;"
  + "NL|Países Baixos (Holanda)|31;PW|Palau|680;PS|Palestina|970;PA|Panamá|507;PG|Papua-Nova Guiné|675;PK|Paquistão|92;"
  + "PY|Paraguai|595;PE|Peru|51;PF|Polinésia Francesa|689;PL|Polônia|48;PR|Porto Rico|1787;PT|Portugal|351;"
  + "KE|Quênia|254;KG|Quirguistão|996;GB|Reino Unido|44;CF|República Centro-Africana|236;DO|República Dominicana|1809;"
  + "CZ|República Tcheca|420;RE|Reunião|262;RO|Romênia|40;RW|Ruanda|250;RU|Rússia|7;WS|Samoa|685;AS|Samoa Americana|1684;"
  + "SM|San Marino|378;SH|Santa Helena|290;LC|Santa Lúcia|1758;BL|São Bartolomeu|590;KN|São Cristóvão e Névis|1869;"
  + "MF|São Martinho|590;PM|São Pedro e Miquelão|508;ST|São Tomé e Príncipe|239;VC|São Vicente e Granadinas|1784;"
  + "SC|Seicheles|248;SN|Senegal|221;SL|Serra Leoa|232;RS|Sérvia|381;SG|Singapura|65;SX|Sint Maarten|1721;SY|Síria|963;"
  + "SO|Somália|252;LK|Sri Lanka|94;SD|Sudão|249;SS|Sudão do Sul|211;SE|Suécia|46;CH|Suíça|41;SR|Suriname|597;"
  + "TJ|Tajiquistão|992;TH|Tailândia|66;TW|Taiwan|886;TZ|Tanzânia|255;TL|Timor-Leste|670;TG|Togo|228;TO|Tonga|676;"
  + "TT|Trinidad e Tobago|1868;TN|Tunísia|216;TM|Turcomenistão|993;TR|Turquia|90;TV|Tuvalu|688;UA|Ucrânia|380;"
  + "UG|Uganda|256;UY|Uruguai|598;UZ|Uzbequistão|998;VU|Vanuatu|678;VA|Vaticano|379;VE|Venezuela|58;VN|Vietnã|84;"
  + "WF|Wallis e Futuna|681;ZM|Zâmbia|260;ZW|Zimbábue|263")
  .split(";").map((s) => { const [iso, name, dial] = s.split("|"); return { iso, name, dial }; })
  .sort((a, b) => a.name.localeCompare(b.name, "pt"));
const flagOf = (iso) => String.fromCodePoint(...[...iso].map((c) => 0x1F1E6 + c.charCodeAt(0) - 65));
const plain = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** 0.23.0: nome do país no idioma escolhido (o navegador já sabe todos); em português, a lista acima. */
const _regionNames = {};
function countryName(c) {
  if (I18N.lang === "pt-BR") return c.name;
  try {
    _regionNames[I18N.lang] = _regionNames[I18N.lang] || new Intl.DisplayNames([I18N.locale], { type: "region" });
    return _regionNames[I18N.lang].of(c.iso) || c.name;
  } catch { return c.name; }
}
/** Campo de WhatsApp: botão com a bandeira (abre a busca de país) + o resto do número. */
function phoneField(el) {
  let cur = COUNTRIES.find((c) => c.iso === "BR");
  el.innerHTML = `<div class="phone">
      <button type="button" class="cc" aria-haspopup="listbox" aria-label="Escolher país"></button>
      <input class="rphone" type="tel" inputmode="tel" placeholder="DDD + número" autocomplete="tel-national" maxlength="20">
      <div class="ccPop hidden">
        <input class="ccSearch" placeholder="Pesquisar país (ex.: chile)" autocomplete="off" spellcheck="false">
        <div class="ccList" role="listbox"></div>
      </div>
    </div>`;
  const btn = el.querySelector(".cc"), pop = el.querySelector(".ccPop"), search = el.querySelector(".ccSearch"),
        list = el.querySelector(".ccList"), input = el.querySelector(".rphone");
  const label = () => { btn.innerHTML = `<span class="flag">${flagOf(cur.iso)}</span> +${esc(cur.dial)} <span class="muted">▾</span>`; btn.title = countryName(cur); };
  let shown = [];
  const draw = () => {
    const q = plain(search.value.trim()), digits = q.replace(/\D/g, "");
    // procura em QUALQUER parte do nome ("ile" acha Chile, Brasil não), na sigla e no código do país;
    // 0.23.0: vale o nome em português e o do idioma escolhido, e a lista segue a ordem do idioma
    const named = COUNTRIES.map((c) => ({ c, n: countryName(c) })).sort((a, b) => a.n.localeCompare(b.n, I18N.locale));
    shown = named.filter(({ c, n }) => !q || plain(n).includes(q) || plain(c.name).includes(q) || c.iso.toLowerCase() === q
      || (digits && c.dial.startsWith(digits)));
    list.innerHTML = shown.length ? shown.map(({ c, n }, i) => `<button type="button" role="option" data-cc="${i}" class="${c === cur ? "on" : ""}">
        <span class="flag">${flagOf(c.iso)}</span> <span class="ccName" data-i18n-skip>${esc(n)}</span> <span class="muted">+${esc(c.dial)}</span></button>`).join("")
      : `<div class="muted" style="padding:8px">Nenhum país encontrado.</div>`;
  };
  const close = () => pop.classList.add("hidden");
  const pick = (c) => { cur = c; label(); close(); input.focus(); };
  btn.addEventListener("click", () => {
    if (!pop.classList.contains("hidden")) return close();
    search.value = ""; draw(); pop.classList.remove("hidden"); search.focus();
  });
  search.addEventListener("input", draw);
  search.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); if (shown[0]) pick(shown[0].c); }
    if (e.key === "Escape") { close(); btn.focus(); }
  });
  list.addEventListener("click", (e) => { const b = e.target.closest("[data-cc]"); if (b) pick(shown[+b.dataset.cc].c); });
  document.addEventListener("click", (e) => { if (!el.contains(e.target)) close(); });
  label();
  return {
    focus: () => input.focus(),
    // número completo com o código do país (sem o 0 de longa distância do começo)
    value: () => cur.dial + input.value.replace(/\D/g, "").replace(/^0+/, ""),
    nationalOk: () => input.value.replace(/\D/g, "").replace(/^0+/, "").length >= 6,
  };
}

/** Pedido de recuperação: a pessoa deixa o WhatsApp e o adm entra em contato (painel do criador).
 *  lostLogin = "Esqueceu conta/senha?" (sem estar logado; pergunta o que a pessoa lembra). */
function recoveryForm(el, { reason, character = null, intro = "", lostLogin = false }) {
  el.innerHTML = `<div class="banner bad" style="margin-top:10px">${intro ? `<b>${esc(intro)}</b><br>` : ""}
      Vamos avisar o administrador para que ele entre em contato com você e ajude a recuperar ${lostLogin ? "a sua conta" : "o seu código"}.
      Por favor, informe o seu número de WhatsApp.
      <form class="rf" style="margin-top:8px">
        ${lostLogin ? `<input class="ruser" placeholder="Conta (se lembrar)" autocomplete="username" autocapitalize="off" spellcheck="false" maxlength="20">
          <input class="rchar" placeholder="Nick de um personagem seu (se lembrar)" autocomplete="off" autocapitalize="words" spellcheck="false" maxlength="40" style="margin-top:8px">` : ""}
        <label class="muted" style="display:block; margin-top:8px">País e WhatsApp:</label>
        <div class="rphoneBox"></div>
        <button class="btn" type="submit">Enviar</button>
      </form>
      <div class="err rerr"></div>
    </div>`;
  const f = el.querySelector(".rf"), err = el.querySelector(".rerr");
  const phone = phoneField(f.querySelector(".rphoneBox"));
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!phone.nationalOk()) { err.textContent = "Escolha o país pela bandeira e digite o WhatsApp com DDD, só números."; return; }
    const btn = f.querySelector("button[type=submit]"); btn.disabled = true; err.textContent = "";
    const r = lostLogin
      ? await acctPost("/api/recovery/login", { whatsapp: "+" + phone.value(), username: f.querySelector(".ruser").value.trim(),
                                                character: f.querySelector(".rchar").value.trim().replace(/\s+/g, " ") || null })
      : await acctPost("/api/recovery", { whatsapp: "+" + phone.value(), reason, character });
    btn.disabled = false;
    if (r.ok) {
      el.innerHTML = `<div class="banner ok" style="margin-top:10px"><b>✔ Pedido enviado!</b>
        <div>O administrador vai te chamar no WhatsApp para recuperar ${lostLogin ? "a sua conta" : "o seu código"}.</div></div>`;
    } else if (r.reason === "account") accountOut(MSG_SESSION_ENDED);
    else err.textContent = r.message;
  });
  setTimeout(() => (lostLogin ? f.querySelector(".ruser") : phone).focus(), 50);
}

/* ---------- loja: chave grátis (uma vez por conta) ---------- */
$("#storeFree").addEventListener("click", async (e) => {
  const btn = e.currentTarget; btn.disabled = true; $("#storeErr").textContent = "";
  const r = await acctPost("/api/store/free", {});
  btn.disabled = false;
  if (!r.ok) {
    if (r.reason === "account") return accountOut(MSG_SESSION_ENDED);
    $("#storeErr").textContent = r.message;
    return;
  }
  const d = r.data;
  btn.classList.add("hidden");
  S.storeClaimed = true;
  $("#storeGot").innerHTML = `<div class="banner ok" style="margin-top:12px"><b>Pronto! Sua chave:</b>
    <div class="codebox" style="margin:8px 0">${esc(d.key)}</div>
    <div class="hint">Ela não vence e já está guardada na sua conta. Agora diga que tipo de player você é e confirme o seu personagem.</div>
    <button class="btn" id="storeUse" type="button">Continuar</button></div>`;
  $("#storeUse").onclick = async () => {
    S.key = d.key; S.keyExpires = d.expires_at; S.token = null;
    await kv.set("key", d.key); await kv.set("token", null);
    askPlayerType(async (t) => { await kv.set("ptype_pending", t); showVerify(); });  // 0.20.0
  };
});

/* ---------- 0.14.0: renovação grátis de 7 dias (menu ☰) ---------- */
const fmtDay = (iso) => new Date(iso).toLocaleDateString("pt-BR");
function renewSheet(html) { const sh = $("#sheet"); sh.innerHTML = html; sh.classList.remove("hidden"); }
const RENEW_WINDOW_MS = 3 * 86400000;  // 0.15.0: o item só aparece quando faltam menos de 3 dias
function canRenew() {
  const exp = (S.me && S.me.expires_at) || S.keyExpires;
  return !!exp && !!(S.me && S.me.main_char) && new Date(exp) - Date.now() < RENEW_WINDOW_MS;
}
$("#renewItem").addEventListener("click", () => {
  closeDrawer();
  const exp = (S.me && S.me.expires_at) || S.keyExpires;
  const open = canRenew();
  renewSheet(`<b>🔑 Renove 7 dias grátis da sua chave</b>
    <div class="muted" style="font-size:14px; margin-top:2px">Sua chave ${exp ? `vale até <b>${esc(fmtDay(exp))}</b>` : "está ativa"}.
      ${open ? "Renove agora e ela passa a valer por 7 dias a partir de hoje, com os mesmos personagens."
             : "A renovação grátis fica disponível quando faltarem menos de 3 dias."}</div>
    <div class="actions">${open ? `<button class="btn" id="renewGo">Renovar 7 dias grátis</button>` : ""}
      <button class="btn2" data-paste-cancel>${open ? "Agora não" : "Ok"}</button></div>`);
  const b = $("#renewGo");
  if (b) b.onclick = async () => {
    b.disabled = true;
    try {
      const r = await api("POST", "/api/key/renew-free");
      S.me = r.me; if (r.me.expires_at) S.keyExpires = r.me.expires_at;
      updateDrawerFoot();
      renewSheet(`<b>${r.renewed ? "✔ Chave renovada!" : "Sua chave já está em dia"}</b>
        <div class="muted" style="font-size:14px; margin-top:2px">${r.me.expires_at ? `Agora ela vale até <b>${esc(fmtDay(r.me.expires_at))}</b>.` : ""}</div>
        <div class="actions"><button class="btn2" data-paste-cancel>Ok</button></div>`);
      if (S.page === "home") loadHome();
    } catch (e) {
      b.disabled = false;
      if (!$("#renewErr")) b.parentElement.insertAdjacentHTML("afterend", `<div class="err" id="renewErr"></div>`);
      $("#renewErr").textContent = e.message;
    }
  };
});

/* ---------- 0.13.0: uso das telas (só contadores por tela, sem dizer quem) ---------- */
const Track = {
  acted: true,
  send(page, action) {
    if (!S.key || !S.token) return;
    timedFetch(S.api + "/api/track", { method: "POST", headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ page, action }) }).catch(() => {});
  },
  view(page) { this.acted = false; this.send(page, false); },
  act() { if (this.acted || !S.page) return; this.acted = true; this.send(S.page, true); },
};
// "fez algo" = tocou em botão/campo/link dentro da tela (navegar para outra tela não conta) ou colou texto
$("main").addEventListener("click", (e) => {
  const el = e.target.closest("button, a, input, select, textarea, summary, [data-price-item], [data-view]");
  if (el && !el.closest("[data-page], [data-page-link]")) Track.act();
});
$("main").addEventListener("paste", () => Track.act());
document.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v" && !$("#app").classList.contains("hidden")) Track.act(); });

/* ---------- verificação do main character (código no comentário do tibia.com) ---------- */
async function needVerification(msg) {
  S.token = null; S.me = null;
  await kv.set("token", null);
  closeDrawer();
  showVerify(msg);
}
function showVerify(msg = "") {
  showOnly("verifyScreen");
  verifyWidget($("#verifyBox"), {
    title: "Informe o nick do main character:",
    intro: msg,
    onDone: async (r) => {
      S.token = r.token; S.me = r.me;
      await kv.set("token", r.token);
      await kv.set("nick", r.me.main_char || r.character);
      if (S.acct) {  // 0.16.0: a chave verificada fica guardada na conta (outro aparelho entra só com a senha)
        const l = await acctPost("/api/account/link", {}, authHeaders());
        if (!l.ok && l.reason === "key_taken") {
          await lockOut("");
          recoveryForm($("#keyRecovery"), { reason: "key_taken", intro: l.message });
          return;
        }
      }
      $("#nickInput").value = "";
      await presentation(1400);
      await showNick();
      await splashHide();
    },
  });
}
$("#verifyBack").addEventListener("click", () => lockOut("", true));

/**
 * Componente reaproveitado: pede o personagem, mostra o código de verificação e confere
 * (no botão e sozinho a cada 30 s) se o código já aparece no comentário pelo TibiaData.
 */
/* 0.23.0: exemplo de nick nos campos de personagem — um conhecido da comunidade, sorteado a cada vez */
const NICK_IDEAS = ["Bubble", "Veyllor", "Dukoth", "Vda Pedro Assombrado", "Vda Assombrado Pedro", "Hilay", "Moonryel", "Bobeek",
                    "Goraca", "Ferangel", "Eternal Oblivion", "Kharsek", "Mateusz Dragon Wielki"];
const nickIdea = () => NICK_IDEAS[Math.floor(Math.random() * NICK_IDEAS.length)];
/** Campos com data-nick-ph ganham "Ex.: <nick>" no idioma escolhido. */
function paintNickPh(root = document) {
  root.querySelectorAll("[data-nick-ph]").forEach((el) => { el.placeholder = `${I18N.t("Ex.:")} ${nickIdea()}`; });
}
I18N.onChange(() => paintNickPh());
paintNickPh();
function verifyWidget(el, { title, intro = "", onDone }) {
  let timer = null;
  const stop = () => { if (timer) clearInterval(timer); timer = null; };
  stop();
  el.innerHTML = `
    <form class="vf">
      <label class="muted">${esc(title)}</label>
      ${intro ? `<div class="hint" style="margin:4px 0 0">${esc(intro)}</div>` : ""}
      <input class="vchar" data-nick-ph autocomplete="off" autocapitalize="words" spellcheck="false" style="margin-top:6px">
      <button class="btn" type="submit">Gerar código de verificação</button>
      <div class="err verr"></div>
      <div class="vrec"></div>
    </form>`;
  paintNickPh(el);
  const form = el.querySelector(".vf");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = form.querySelector(".vchar").value.trim().replace(/\s+/g, " ");
    if (!name) return;
    const btn = form.querySelector("button"); btn.disabled = true; form.querySelector(".verr").textContent = "";
    try {
      const v = await api("POST", "/api/verify/start", { character: name });
      if (v.token) await onDone(v);  // contato de confiança: o criador já definiu o main, sem código
      else showCode(v);
    }
    catch (err) {
      if (err.reason === "char_taken") {  // 0.16.0: o personagem já está em outra chave → pedido ao adm
        const rec = document.createElement("div");
        form.replaceWith(rec);
        recoveryForm(rec, { reason: "char_taken", character: name, intro: "Este personagem já possui código de acesso." });
      } else if (err.status !== 401) form.querySelector(".verr").textContent = err.message;
    }
    finally { btn.disabled = false; }
  });

  function showCode(v) {
    el.innerHTML = `
      <div class="muted">Para confirmar que <b style="color:var(--text)">${esc(v.character)}</b> é seu, coloque este código no comentário do personagem:</div>
      <div class="codebox">${esc(v.code)}</div>
      <button class="btn2" data-copy="${esc(v.code)}">Copiar</button>
      <ol class="steps">
        <li>Entre na sua conta no tibia.com</li>
        <li>Account Management → <b>Edit</b> no personagem → campo <b>Comment</b></li>
        <li>Cole o código, salve e volte aqui</li>
      </ol>
      <div class="hint">Depois de verificado você pode apagar o código do comentário. O código vale por 1 hora.</div>
      <button class="btn vcheck">Já coloquei, verificar</button>
      <div class="hint vstatus" style="margin-top:8px">Vamos conferir sozinhos a cada 30 segundos.</div>
      <div class="err verr"></div>
      <button class="link vother">← usar outro personagem</button>`;
    const status = el.querySelector(".vstatus"), err = el.querySelector(".verr"), btn = el.querySelector(".vcheck");
    let busy = false;
    async function check(manual) {
      if (busy || !el.isConnected || el.closest(".hidden")) { if (!el.isConnected) stop(); return; }
      busy = true; btn.disabled = true; err.textContent = "";
      status.textContent = "Conferindo no TibiaData…";
      try {
        const r = await api("POST", "/api/verify/check", { code: v.code });
        stop();
        status.textContent = "Verificado ✔";
        await onDone(r);
      } catch (e) {
        if (e.status === 410) { stop(); err.textContent = e.message; }
        else if (e.reason === "char_taken") {
          stop();
          recoveryForm(err, { reason: "char_taken", character: v.character, intro: "Este personagem já possui código de acesso." });
        }
        else if (e.status === 409) { status.textContent = `Última conferência: ${new Date().toLocaleTimeString("pt-BR")}`; if (manual) err.innerHTML = `${esc(e.message)}<div class="hint">${esc(e.hint || "")}</div>`; }
        else if (e.status !== 401) { status.textContent = ""; if (manual) err.textContent = e.message; }
      } finally { busy = false; btn.disabled = false; }
    }
    btn.addEventListener("click", () => check(true));
    el.querySelector(".vother").addEventListener("click", () => { stop(); verifyWidget(el, { title, intro, onDone }); });
    timer = setInterval(() => check(false), 30000);
  }
}

/* ---------- nickname ---------- */
async function showNick(prefill = true) {
  if (S.token) {  // 0.20.0: tipo de player escolhido antes da verificação, ou ainda não escolhido
    await savePendingPlayerType();
    if (!S.me) S.me = await api("GET", "/api/me").catch(() => null);
    if (S.me && S.me.player_type_chosen === false) {
      return askPlayerType(async (t) => {
        await kv.set("ptype_pending", t);
        await savePendingPlayerType();
        await showNick(prefill);
      });
    }
  }
  showOnly("nickScreen");
  $("#nickErr").textContent = "";
  $("#nickBack").classList.toggle("hidden", !S.char);
  const last = prefill ? ((await kv.get("nick")) || (S.me && S.me.main_char)) : null;
  if (last && !$("#nickInput").value) $("#nickInput").value = last;
  // 0.29.0: quem já tem personagem entra direto no Início (o Solo/Party é trocado nos menus)
  if (last && prefill && !S.char) {
    try { await enterWithNick(last); return; } catch (err) { if (err.status === 401) return; }
  }
  setTimeout(() => $("#nickInput").focus(), 50);
}
async function enterWithNick(name) {
  S.char = await api("GET", `/api/character/${encodeURIComponent(name)}`);
  S.nick = S.char.name;
  await kv.set("nick", S.nick);
  const saved = await kv.get("mode");
  await setMode(S.mode || (saved === "party" ? "party" : "solo"), { nav: false });
  openApp("home");
}
$("#nickForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("#nickInput").value.trim().replace(/\s+/g, " ");
  if (!name) return;
  const btn = e.currentTarget.querySelector("button[type=submit]"); btn.disabled = true; $("#nickErr").textContent = "";
  try {
    await enterWithNick(name);
  } catch (err) {
    if (err.status !== 401) $("#nickErr").textContent = err.message;
  } finally { btn.disabled = false; }
});

/* ---------- 0.22.0: Solo / Party ---------- */
// Escolhido na tela do personagem e trocado a qualquer momento na barra do rodapé.
// Solo → Hunt Session Stacker; Party → Lootsplit. Bosses e Hunts seguem a mesma escolha.
S.mode = null;
const modePage = () => (S.mode === "party" ? "loot" : "stack");
function paintMode() {
  const party = S.mode === "party";
  $("#modeSwitch").dataset.mode = party ? "party" : "solo";
  $("#modeSwitch").querySelectorAll("button[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === S.mode)));
  document.querySelectorAll("#drawer .branch").forEach((b) => b.classList.toggle("on", b.dataset.branch === S.mode));
  markActive();
}
/** Item do menu aceso: a tela atual (e, nos galhos Solo/Party, o galho do modo atual). */
function markActive() {
  document.querySelectorAll("#drawer [data-page]").forEach((b) => b.classList.toggle("active",
    b.dataset.page === S.page && (!b.dataset.mode || b.dataset.mode === S.mode)));
}
async function setMode(m, { nav = true } = {}) {
  m = m === "party" ? "party" : "solo";
  const changed = m !== S.mode;
  S.mode = m; S.btab = m;
  await kv.set("mode", m);
  paintMode();
  if (!nav) return;
  closeDrawer();
  // telas com Solo/Party: trocam ali mesmo; nas outras, a chave leva ao Stacker ou ao Lootsplit
  if (S.page === "boss") { if (changed) { showBossTab(m); renderBoss(); } return; }
  if (S.page === "hunts") { if (changed) loadHunts(); return; }
  if (S.page === "home") { if (changed) loadHome(); return; }
  if (S.page !== modePage()) go(modePage());
}
/** 0.31.1: a bolinha de acertos pendentes (menu e rodapé) leva direto às hunts a acertar, com a primeira aberta. */
async function goPending() {
  if (!BADGES.lootBadge && BADGES.bossBadge) return goBossPending();  // 0.36.9: só há acerto de boss
  HL.filter = "pend"; HL.q = ""; HL.shown = HL_STEP; HL.openFirst = true;
  if (S.mode !== "party") await setMode("party", { nav: false });
  if (S.page === "loot") loadLootList(); else go("loot");
}
/** 0.36.9: a tela de bosses (Party) só com as lutas que ainda têm acerto seu. */
async function goBossPending() {
  S.bossPend = true;
  if (S.mode !== "party") await setMode("party", { nav: false });
  if (S.page === "boss") renderBoss(); else go("boss");
}
document.addEventListener("click", (e) => { if (e.target.closest("[data-boss-pend-go]")) { e.preventDefault(); goBossPending(); } });
$("#modeBar").addEventListener("click", (e) => {
  if (e.target.closest("#partyBadge") && !$("#partyBadge").classList.contains("hidden")) return goPending();
  const b = e.target.closest("button[data-mode]"); if (b) setMode(b.dataset.mode);
});
// 0.22.0: a chave Solo/Party só aparece nas telas que dependem dela
const MODE_PAGES = new Set(["home", "stack", "loot", "boss", "hunts"]);

/* ---------- app / menu ---------- */
function showOnly(id) {
  for (const s of ["loginScreen", "expiredScreen", "keyScreen", "ptypeScreen", "verifyScreen", "nickScreen", "app"]) $("#" + s).classList.toggle("hidden", s !== id);
  document.body.classList.toggle("has-modebar", id === "app");
  // botão de som: no cabeçalho dentro do app; flutuando no canto nas outras telas
  const snd = $("#sound"), inApp = id === "app";
  snd.classList.toggle("floating", !inApp);
  (inApp ? $("#soundSlot") : document.body).appendChild(snd);
  if (!inApp) Music.forPage(null);
}
function openApp(landing = "home") {
  if (!S.mode) { S.mode = "solo"; S.btab = "solo"; }
  paintMode();
  $("#topWho").textContent = S.nick;
  $("#brandHome").dataset.nick = S.nick;
  $("#drawerName").textContent = S.nick;
  paintAvatar($("#drawerAvatar"), S.nick, S.char && S.char.vocation);
  $("#drawerInfo").textContent = charLine(S.char);
  updateDrawerFoot();
  $("#lootResult").innerHTML = ""; $("#stackResult").innerHTML = ""; $("#bossResult").innerHTML = ""; $("#bossAsk").innerHTML = "";
  $("#readonlyBar").classList.toggle("hidden", !(S.me && S.me.readonly));  // 0.22.3: conta de visitante
  showOnly("app");
  S.navStack = [];
  S.page = null;
  go(landing, { noPush: true });
  refreshChangesFab().catch(() => {});
  setTimeout(offerInstall, 2500);
  setTimeout(flushDrafts, 1500);
}
/** 0.23.0: o envio foi salvo em outro personagem seu (o que estava na PT): ele vira o personagem ativo. */
async function switchActiveChar(name) {
  if (!name || name.toLowerCase() === (S.nick || "").toLowerCase()) return;
  try { S.char = await api("GET", `/api/character/${encodeURIComponent(name)}`); }
  catch { S.char = { ...(S.char || {}), name }; }
  S.nick = S.char.name || name;
  await kv.set("nick", S.nick);
  $("#topWho").textContent = S.nick;
  $("#brandHome").dataset.nick = S.nick;
  $("#drawerName").textContent = S.nick;
  paintAvatar($("#drawerAvatar"), S.nick, S.char.vocation);
  if (S.char.level) $("#drawerInfo").textContent = charLine(S.char);
}
/** "Level 300 · Knight · Mundo". 0.35.1: com o TibiaData fora do ar, avisa de quando são os dados guardados. */
function charLine(c) {
  const parts = [`Level ${c.level}`, c.vocation, c.world].filter(Boolean);
  if (c.saved_at) parts.push(tf("dados guardados em {0}", new Date(c.saved_at).toLocaleDateString("pt-BR")));
  return parts.join(" · ");
}
/** "Sir Kalor" → "SK"; "Druida" → "DR". Só para o círculo dourado do menu. */
function initials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0].slice(0, 2)).toUpperCase();
}
// entrada em cascata dos itens do menu (o atraso de cada um vem de --i)
[...$("#drawer").children].forEach((c, i) => c.style.setProperty("--i", i));
let srvCheckedAt = 0;
async function paintServerStatus() {
  if (Date.now() - srvCheckedAt < 30000) return;  // no máximo uma conferência a cada 30 s
  srvCheckedAt = Date.now();
  const box = $("#srvStatus"), ok = await serverOk();
  box.classList.toggle("on", ok); box.classList.toggle("off", !ok);
  box.querySelector("span").textContent = ok ? "Servidor online" : "Servidor fora do ar";
}
/** Contador dourado ao lado do item do menu (0 ou vazio esconde). */
const BADGES = { lootBadge: 0, bossBadge: 0 };
function setBadge(id, n) {
  const b = $("#" + id);
  b.textContent = n > 99 ? "99+" : String(n || "");
  b.classList.toggle("hidden", !n);
  // 0.22.0: aparece também no botão Party do rodapé (0.36.9: somando os acertos de boss)
  if (id in BADGES) { BADGES[id] = n || 0; setBadge("partyBadge", BADGES.lootBadge + BADGES.bossBadge); }
}
function openDrawer() { $("#drawer").classList.add("open"); $("#scrim").classList.add("open"); paintServerStatus(); }
function closeDrawer() { $("#drawer").classList.remove("open"); $("#scrim").classList.remove("open"); }
$("#burger").addEventListener("click", openDrawer);
$("#scrim").addEventListener("click", closeDrawer);
document.querySelectorAll("#drawer [data-page]").forEach((b) => b.addEventListener("click", async () => {
  closeDrawer();
  if (b.dataset.page === "loot" && !$("#lootBadge").classList.contains("hidden")) return goPending();  // tem acerto pendente: já abre nele
  if (b.dataset.page === "boss" && b.dataset.mode === "party" && !$("#bossBadge").classList.contains("hidden")) S.bossPend = true;  // 0.36.9
  // 0.22.2: item de um galho (Solo/Party) também escolhe o modo
  if (b.dataset.mode && b.dataset.mode !== S.mode) {
    await setMode(b.dataset.mode, { nav: false });
    if (S.page === b.dataset.page) {  // mesma tela, outro modo: redesenha ali
      if (S.page === "boss") { showBossTab(S.mode); renderBoss(); }
      if (S.page === "hunts") loadHunts();
      return;
    }
  }
  if (S.page !== b.dataset.page) go(b.dataset.page);
  if (b.dataset.open === "stack") openStackFlow();  // 0.20.0: Solo → Stacker já abre a janela para colar
}));
document.querySelectorAll("#drawer [data-mode-set]").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.modeSet)));
$("#changeNick").addEventListener("click", () => { closeDrawer(); $("#nickInput").value = ""; showNick(false); });
$("#nickBack").addEventListener("click", () => showOnly("app"));
$("#brandHome").addEventListener("click", () => { closeDrawer(); if (S.page !== "home") go("home"); else window.scrollTo(0, 0); });
$("#backBtn").addEventListener("click", goBack);
$("#gearBtn").addEventListener("click", () => { closeDrawer(); if (S.page !== "settings") go("settings"); });

/* ---------- ⚙️ configurações: idioma (0.19.0) ---------- */
// Padrão: português (Brasil). Só a escolha feita nos botões fica salva neste aparelho
// (no app de Windows, junto com as outras preferências dele).
const saveLang = (code) => kv.set(I18N.STORE, code);
I18N.picker($("#settingsLang"), saveLang);
I18N.picker($("#loginLang"), saveLang);
async function loadSavedLang() {
  const saved = await kv.get(I18N.STORE).catch(() => null);
  if (saved && saved !== I18N.lang) await I18N.use(saved);
}
/* ---------- ⚙️ configurações: tipo de player (0.20.0) ---------- */
// Vale para a conta (fica no servidor). Decide o que o app pergunta depois de salvar e o que a pessoa compartilha.
// O que cada tipo é (aparece ao passar o mouse e na escolha da criação da conta).
const PTYPES = {
  hardcore: { ic: "🔥", label: "Player Hardcore",
    desc: "Acesso free. Você quer compartilhar todas as informações possíveis para melhorar o seu estilo de jogo, as hunts, os locais de caça, o lucro e a XP: do Hunt Analyser ao lootsplit, o local de hunt, o Input Analyser, a Wheel of Destiny, quando fez o último imbuement e quanto gastou em imbuements." },
  comum: { ic: "⚔️", label: "Player Comum",
    desc: "Acesso free. Você não se considera mais um novato e quer compartilhar, às vezes, algumas informações mais precisas, como o local de hunt e o Input Analyser." },
  novato: { ic: "🌱", label: "Player Novato",
    desc: "Acesso free. Você quer apenas usar a ferramenta: ainda não sabe muito bem o que tudo faz, mas está aprendendo." },
};
// O que o app faz para cada tipo (dica embaixo da escolha em ⚙️ Configurações).
const PTYPE_INFO = {
  hardcore: "🔥 Depois de salvar uma sessão, o app pergunta a hunt e o Input Analyser. No lootsplit, você junta o seu Hunt Analyser e o Input Analyser para a PT ver.",
  comum: "⚔️ Depois de salvar uma sessão, o app pergunta em qual hunt foi. Quando quiser, você junta o Input Analyser e, no lootsplit, a sua sessão.",
  novato: "🌱 O app só salva, sem perguntas. Quando quiser, toque em \"hunt sem local\" para dizer onde foi.",
};
const ptype = () => (S.me && S.me.player_type) || "comum";
const isHardcore = (t = ptype()) => ((S.me && S.me.hardcore_types) || ["hardcore"]).includes(t);
const canShare = (t = ptype()) => t !== "novato";
const ptypeList = () => (S.me && S.me.player_types) || ["hardcore", "comum", "novato"];
function ptypeInfo(t) {
  if (PTYPES[t]) return PTYPES[t];
  const x = ((S.me && S.me.player_type_info) || {})[t] || {};  // tipo novo ligado no servidor
  return { ic: x.icon || "⭐", label: x.label || t, desc: x.description || "" };
}
function ptypeButtons(current) {
  return ptypeList().map((t) => {
    const p = ptypeInfo(t), on = t === current;
    return `<button type="button" data-ptype="${t}" role="radio" aria-checked="${on}" class="${on ? "on" : ""}" title="${esc(p.desc)}">
      <span class="pt-ic" aria-hidden="true">${p.ic}</span><span><b>${esc(p.label)}</b>${on && current ? `<span class="pt-cur">(Atual)</span>` : ""}</span></button>`;
  }).join("");
}
/** 0.32.5: "Onde configurar": atalhos por assunto (personagem, hunts, imbuements) que levam direto ao lugar certo. */
function configHub() {
  const hc = isHardcore();
  const b = (attr, ic, label, hint) => `<button class="hubbtn" type="button" ${attr}><span aria-hidden="true">${ic}</span><span><b>${T(label)}</b><small>${T(hint)}</small></span></button>`;
  return `<div class="hub"><h3>👤 ${T("Personagem")}</h3><div class="hub-row">
      ${b('data-hub-scroll="playerTypes"', "🎮", "Tipo de player", "Solo, Hardcore e outros")}
      ${b('data-page-link="chars"', "🧙", "Meus personagens", "Vincular, main e Tibia Coin")}
      ${b('data-hub-scroll="settingsLang"', "🌐", "Idioma", "O app inteiro muda na hora")}</div>
    <h3>🗺️ ${T("Hunts")}</h3><div class="hub-row">
      ${b('data-page-link="hunts"', "📍", "Locais de hunt", "Escolha onde você caça")}
      ${b('data-page-link="stack"', "📈", "Sessões salvas", "Histórico e set de cada sessão")}
      ${hc ? b('data-gear-open="sets"', "🧩", "Sets por hunt", "Quais peças usar em cada hunt") : ""}</div>
    <h3>⚔️ ${T("Imbuements")}</h3>${hc ? `<div class="hub-row">
      ${b('data-gear-open="itens"', "🎒", "Itens e imbuements", "Pôr, trocar e tirar")}
      ${b('data-gear-open="precos"', "💰", "Preços e calculadora", "Quanto custa cada imbuement")}
      ${b('data-page-link="reports"', "📊", "Relatório de gastos", "Horas e custo por semana")}</div>`
      : `<div class="hub-row">${b('data-hub-scroll="playerTypes"', "🔥", "Só para o Player Hardcore", "Troque o tipo de player para liberar")}</div>`}</div>`;
}
document.addEventListener("click", (e) => {
  const o = e.target.closest("[data-gear-open]");
  if (o) { e.preventDefault(); closeDrawer(); openGear(o.dataset.gearOpen); return; }
  const s = e.target.closest("[data-hub-scroll]");
  if (s) { const t = document.getElementById(s.dataset.hubScroll); if (t) t.scrollIntoView({ behavior: "smooth", block: "center" }); }
});
function paintPlayerType() {
  const hub = $("#configHub");
  if (hub) hub.innerHTML = configHub();
  $("#gearItem").classList.toggle("hidden", !isHardcore());  // 0.32.0: Equipamentos só para o Hardcore
  $("#reportsItem").classList.toggle("hidden", !isHardcore());  // 0.33.0: Relatórios também
  $("#playerTypes").innerHTML = ptypeButtons(ptype());
  $("#playerTypeHint").textContent = PTYPE_INFO[isHardcore() ? "hardcore" : ptype()] || "";
}
$("#playerTypes").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-ptype]");
  if (!b || b.dataset.ptype === ptype()) return;  // clicar no tipo atual não faz nada
  const label = ptypeInfo(b.dataset.ptype).label;
  if (!confirm(`Tem certeza que deseja alterar o seu tipo de player para ${label}?`)) return;
  $("#playerTypeErr").textContent = "";
  try { S.me = await api("POST", "/api/prefs/player-type", { player_type: b.dataset.ptype }); paintPlayerType(); }
  catch (err) { if (err.status !== 401) $("#playerTypeErr").textContent = err.message; }
});

/** 0.20.0: "Você se considera um:" — na criação da conta, antes de informar o main (e uma vez para quem já tinha conta). */
function askPlayerType(onPicked) {
  showOnly("ptypeScreen");
  let picked = null;
  const box = $("#ptypeAsk"), desc = $("#ptypeAskDesc"), go = $("#ptypeAskGo");
  box.innerHTML = ptypeButtons(null);
  desc.classList.add("hidden"); go.classList.add("hidden");
  box.onclick = (e) => {
    const b = e.target.closest("[data-ptype]");
    if (!b) return;
    picked = b.dataset.ptype;
    box.querySelectorAll("[data-ptype]").forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-checked", String(x === b)); });
    const p = ptypeInfo(picked);
    desc.innerHTML = `<b>${p.ic} ${esc(p.label)}</b><div style="margin-top:4px">${esc(p.desc)}</div>`;
    desc.classList.remove("hidden"); go.classList.remove("hidden");
  };
  go.onclick = async () => { if (picked) { go.disabled = true; await onPicked(picked); go.disabled = false; } };
}
/** Escolha feita antes do personagem estar verificado: guarda e envia assim que houver sessão. */
async function savePendingPlayerType() {
  const t = await kv.get("ptype_pending");
  if (!t || !S.token) return;
  try { S.me = await api("POST", "/api/prefs/player-type", { player_type: t }); } catch {}
  await kv.set("ptype_pending", null);
}

// trocou o idioma: as Novidades na tela são redesenhadas no idioma novo
I18N.onChange(async () => {
  if (S.page === "news" && $("#newsList").innerHTML) loadNews();
  // 0.22.2: notícias, CMs e calendário vêm traduzidos do servidor no idioma escolhido
  if (S.page === "tnews") { loadTnews(); loadArchive(); }
  if (S.page === "cms") loadCms();
  if (S.page === "cal") loadCal();
  if (S.page === "home") loadHome();
  // 0.32.2: o que o app monta com frases dinâmicas (Equipamentos, sessão ao vivo, Stacker, bosses…) sai de novo no idioma novo
  if (S.page === "gear" && G.data) paintGear();
  if (S.page === "stack") { paintLive(); loadStack({ quiet: true }); }
  if (S.page === "boss") loadBoss({ quiet: true });
  if (S.page === "loot") loadLootList();
  if (S.page === "hunts") loadHunts();
  if (S.page === "chars") renderChars();
  // 0.36.4: estas telas também montam frases no idioma da hora (antes ficavam em português até sair e voltar)
  if (S.page === "mysubs") loadMySubs({ quiet: true });
  if (S.page === "reports") loadReports();
  if (HIST[S.page]) loadHistory({ quiet: true });
  const n = $("#newsNotice");
  if (n) { const html = await newsNotice(); if (html) n.outerHTML = html; }
});

/* ---------- 0.33.4: a tela não fecha nem sobe depois de uma ação ----------
   Quase toda ação ("Já paguei", regras, set, apagar, filtros...) redesenha um pedaço da tela. Aqui, num lugar só: a cada
   toque guardamos o que estava aberto e onde estava o cartão tocado; se a tela for redesenhada, o que estava aberto volta
   aberto e o cartão fica no mesmo ponto. Vale para as telas atuais e para as próximas, sem código em cada botão.
   Para de agir quando a pessoa rola a tela, troca de tela ou o app precisa levar a tela a outro ponto (Keep.drop). */
const Keep = (() => {
  const ATTRS = ["data-k", "data-hi", "data-hid", "data-vault", "data-vcard", "data-inv"];
  const HOLD_MS = 20000;
  let hold = null, restoring = false;
  const root = () => document.querySelector("main");
  const ownKey = (el) => { const a = ATTRS.find((x) => el.hasAttribute(x)); return a ? `${a}=${el.getAttribute(a)}` : ""; };
  // o texto do resumo muda depois da ação ("3 a pagar" vira "2 a pagar"): números e parênteses não contam
  const summaryText = (d) => ((d.querySelector(":scope > summary") || {}).textContent || "").replace(/\([^)]*\)|[\d.,:/]+/g, "").replace(/\s+/g, " ").trim().slice(0, 40);
  function keyOf(el) {
    const parts = [];
    for (let n = el; n && n.tagName !== "MAIN" && n !== document.body; n = n.parentElement) {
      const own = ownKey(n);
      if (own) { parts.unshift(own); continue; }
      if (n.tagName === "DETAILS") {
        const text = summaryText(n);
        const scope = n.parentElement.closest("details, [data-k], [data-hi], [data-hid], [data-vault], [id]") || document.body;
        const twins = [...scope.querySelectorAll("details")].filter((x) => !ownKey(x) && summaryText(x) === text);
        parts.unshift(`d:${text}#${twins.indexOf(n)}`);
      } else if (n.id && !/^c\d+$/.test(n.id)) { parts.unshift(`#${n.id}`); break; }
    }
    return parts.join(">");
  }
  const chartBox = (btn) => document.getElementById(btn.dataset.chartToggle);
  const chartKey = (btn) => keyOf(btn.closest("details, [data-k]") || btn.parentElement);
  function start(target) {
    const main = root();
    if (!main || restoring) return;
    const inPage = target && main.contains(target);
    const anchors = [];
    if (inPage) {
      for (let n = target; n && n !== main; n = n.parentElement) {
        if (n.tagName === "DETAILS" || ownKey(n)) anchors.push({ el: n, key: keyOf(n), top: n.getBoundingClientRect().top });
      }
    }
    // toque numa janela (fora da página): continua valendo o cartão que abriu a janela
    const keepOld = !inPage && hold && hold.page === S.page;
    const next = { page: S.page, y: window.scrollY, until: Date.now() + HOLD_MS, open: new Map(), charts: new Set(),
                   anchors: keepOld ? hold.anchors : anchors, replaced: keepOld ? hold.replaced : false, seen: new WeakSet() };
    main.querySelectorAll("details").forEach((d) => { next.open.set(keyOf(d), d.open); next.seen.add(d); });
    main.querySelectorAll("[data-chart-toggle]").forEach((b) => {
      next.seen.add(b);
      const box = chartBox(b);
      if (box && !box.classList.contains("hidden")) next.charts.add(chartKey(b));
    });
    hold = next;
  }
  const active = () => !!hold && hold.page === S.page && Date.now() < hold.until;
  function place() {
    for (const a of hold.anchors) {
      const el = a.el.isConnected ? a.el : [...root().querySelectorAll("details, [data-k], [data-hi], [data-hid], [data-vault], [data-vcard], [data-inv]")].find((x) => keyOf(x) === a.key);
      if (el && el.offsetParent) {
        const delta = el.getBoundingClientRect().top - a.top;
        if (Math.abs(delta) > 1) window.scrollBy({ top: delta, behavior: "instant" });
        return;
      }
    }
    window.scrollTo({ top: hold.y, behavior: "instant" });  // o cartão saiu da lista: fica onde a pessoa estava
  }
  function apply() {
    if (!active()) return;
    const main = root();
    restoring = true;
    main.querySelectorAll("details").forEach((d) => {
      if (hold.seen.has(d)) return;  // já visto: o que a pessoa abrir ou fechar agora fica como ela quer
      hold.seen.add(d);
      const key = keyOf(d);
      if (hold.open.has(key)) d.open = hold.open.get(key);
    });
    main.querySelectorAll("[data-chart-toggle]").forEach((b) => {
      if (hold.seen.has(b)) return;
      hold.seen.add(b);
      const box = chartBox(b);
      if (box && box.classList.contains("hidden") && hold.charts.has(chartKey(b))) b.click();
    });
    restoring = false;
    if (hold.anchors.length && !hold.anchors[0].el.isConnected) hold.replaced = true;
    if (hold.replaced) place();
  }
  const drop = () => { hold = null; };
  ["click", "change", "submit"].forEach((type) => document.addEventListener(type, (e) => { if (!restoring) start(e.target); }, true));
  ["wheel", "touchmove"].forEach((type) => window.addEventListener(type, drop, { passive: true }));
  window.addEventListener("keydown", (e) => { if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(e.key)) drop(); });
  const watch = () => { const main = root(); if (main) new MutationObserver((list) => {
    // só quando entram ou saem blocos (contadores animando mudam só o texto)
    if (list.some((m) => [...m.addedNodes, ...m.removedNodes].some((n) => n.nodeType === 1))) apply();
  }).observe(main, { childList: true, subtree: true }); };
  return { active, drop, watch };
})();
Keep.watch();

/* ---------- voltar: botão ← e o "voltar" do celular/navegador ---------- */
S.navStack = [];
function pushNav() {
  if (!S.page || $("#app").classList.contains("hidden")) return;
  S.navStack.push({ page: S.page, htab: S.htab });
  try { history.pushState({ nav: S.navStack.length }, ""); } catch {}
}
function goBack() {
  closeDrawer();
  if (S.navStack.length) { try { history.back(); } catch { restoreNav(); } }
  else if (S.page !== "home") go("home", { noPush: true });
}
function restoreNav() {
  const st = S.navStack.pop();
  if (!st) { if (S.page !== "home") go("home", { noPush: true }); return; }
  if (st.page === "hunts" && S.page === "hunts") { showHuntTab(st.htab); return; }
  if (st.page === "parties" && S.page === "parties" && PT.vault) { PT.vault = null; loadParties(); return; }  // 0.24.0: cofre → lista
  if (st.htab) S.htab = st.htab;
  go(st.page, { noPush: true });
}
window.addEventListener("popstate", () => {
  // 0.36.5: "voltar" com o card aberto fecha o card (e não troca a página por trás)
  if (CS.skipPop) {  // era a marca do card saindo; se outro card abriu nesse meio-tempo, marca de novo para ele
    CS.skipPop = false;
    if (CS.wantHist && CS.kind) { CS.wantHist = false; CS.hist = true; try { history.pushState({ card: 1 }, ""); } catch { CS.hist = false; } }
    return;
  }
  if (CS.hist) { CS.hist = false; closeModal(); return; }
  if (Overlay.closeTop()) return;  // 0.21.0: "voltar" fecha primeiro a tela de contato/créditos
  if ($("#app").classList.contains("hidden")) return;
  if ($("#drawer").classList.contains("open")) { closeDrawer(); }
  restoreNav();
});
function updateBack() {
  $("#backBtn").classList.toggle("hidden", !(S.navStack.length || S.page !== "home"));
}
$("#logout").addEventListener("click", () => accountOut(""));

function go(page, opts = {}) {
  Keep.drop();
  if (!opts.noPush && page !== S.page) pushNav();
  Track.view(page);
  S.page = page;
  document.body.classList.toggle("no-mode", !MODE_PAGES.has(page));
  updateBack();
  markActive();
  $("#pageHome").classList.toggle("hidden", page !== "home");
  $("#pageBoss").classList.toggle("hidden", page !== "boss");
  $("#pageLoot").classList.toggle("hidden", page !== "loot");
  $("#pageStack").classList.toggle("hidden", page !== "stack");
  $("#pageStamina").classList.toggle("hidden", page !== "stamina");
  $("#pageProgress").classList.toggle("hidden", page !== "progress");
  if (page === "progress") loadProgress();
  $("#pageMySubs").classList.toggle("hidden", page !== "mysubs");
  if (page === "mysubs") loadMySubs();
  if (page === "stamina") paintStamina();  // 0.35.0: redesenha ao voltar (o idioma pode ter mudado)
  $("#pageGear").classList.toggle("hidden", page !== "gear");
  $("#gearItem").classList.toggle("hidden", !isHardcore());
  $("#reportsItem").classList.toggle("hidden", !isHardcore());
  $("#pageReports").classList.toggle("hidden", page !== "reports");
  if (page === "reports") loadReports();
  $("#pageHistory").classList.toggle("hidden", !HIST[page]);
  if (HIST[page]) loadHistory();
  $("#pageChars").classList.toggle("hidden", page !== "chars");
  $("#pageHunts").classList.toggle("hidden", page !== "hunts");
  $("#pageNews").classList.toggle("hidden", page !== "news");
  $("#pageTnews").classList.toggle("hidden", page !== "tnews");
  $("#pageCms").classList.toggle("hidden", page !== "cms");
  $("#pageCal").classList.toggle("hidden", page !== "cal");
  $("#pageAch").classList.toggle("hidden", page !== "ach");
  $("#pageRank").classList.toggle("hidden", page !== "rank");
  $("#pageVip").classList.toggle("hidden", page !== "vip");
  $("#pageSettings").classList.toggle("hidden", page !== "settings");
  $("#pageSubs").classList.toggle("hidden", page !== "subs");
  $("#pageParties").classList.toggle("hidden", page !== "parties");
  $("#gearBtn").classList.toggle("on", page === "settings");
  if (page === "subs") loadSubs();
  if (page === "parties") { if (!opts.noPush) PT.vault = null; loadParties(); }
  Music.forPage(page);
  if (page === "rank") loadRankings();
  if (page === "vip") loadVip();
  if (page === "news") loadNews();
  if (page === "tnews") loadTnews();
  if (page === "cal") loadCal();
  if (page === "cms") loadCms();
  if (page === "tnews") { if (!$("#archFrom").value) archDefaults(); loadArchive(); }  // 0.36.6: a busca no arquivo fica em Novidades
  if (page === "ach") loadAch();
  window.scrollTo(0, 0);
  if (page === "home") loadHome();
  if (page === "stack") loadStack();
  if (page === "gear") loadGear();
  if (page === "boss") { showBossTab(S.mode); loadBoss(); }
  if (page === "hunts") loadHunts();
  if (page === "loot") loadLootList();
  if (page === "chars") loadChars();
  if (page === "settings") { paintPlayerType(); api("GET", "/api/me").then((m) => { S.me = m; paintPlayerType(); }).catch(() => {}); }
}
function updateDrawerFoot() {
  const exp = (S.me && S.me.expires_at) || S.keyExpires;
  $("#renewItem").classList.toggle("hidden", !canRenew());  // vitalício ou com 3 dias ou mais: nada para renovar
  $("#drawerFoot").innerHTML = `${S.me && S.me.main_char ? "Main: <b>" + esc(S.me.main_char) + "</b><br>" : ""}`
    + `${exp ? "Código válido até " + esc(new Date(exp).toLocaleDateString("pt-BR")) + "<br>" : ""}versão ${esc(S.version || "")}`;
}

/* ---------- 0.35.0: Stamina Recover (tudo em minutos) ---------- */
const STAM = { max: 42 * 60, green: 39 * 60, goalMin: 30 * 60, logout: 10, orangeRate: 3, greenRate: 6 };
/** Minutos de descanso para ir de `now` até `goal`. Abaixo de 39h cada minuto custa 3; de 39h a 42h, 6.
 *  Offline soma os 10 minutos até a contagem começar (só quando há o que recuperar). */
function staminaRest(now, goal) {
  const orange = Math.max(0, Math.min(goal, STAM.green) - now);
  const green = Math.max(0, goal - Math.max(now, STAM.green));
  const safe = orange * STAM.orangeRate + green * STAM.greenRate;
  return { orange, green, safe, offline: safe ? safe + STAM.logout : 0 };
}
/** 1090 -> "18h 10min"; a partir de 24h mostra também em dias. */
function staminaTime(min) {
  const h = Math.floor(min / 60), m = min % 60;
  return [h ? `${h}h` : "", m || !h ? `${m}min` : ""].filter(Boolean).join(" ");
}
/** 0.35.3: "⏰ Pronta hoje às 23:40 se começar agora" (relógio deste aparelho). */
function staminaReady(min, now = new Date()) {
  const at = new Date(now.getTime() + min * 60000);
  const hm = at.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(at) - day(now)) / 86400000);
  return diff === 0 ? tf("⏰ Pronta hoje às {0} se começar agora", hm)
    : diff === 1 ? tf("⏰ Pronta amanhã às {0} se começar agora", hm)
    : tf("⏰ Pronta em {0} às {1} se começar agora", at.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }), hm);
}
setInterval(() => { if (S.page === "stamina") paintStamina(); }, 60000);  // o horário acompanha o relógio
const staminaDays = (min) => (min >= 1440 ? `${Math.floor(min / 1440)}d ${staminaTime(min % 1440)}` : "");
/** Faixa da barra no jogo: verde a partir de 39h, laranja abaixo disso, vermelha abaixo de 14h. */
const staminaZone = (v) => (v >= STAM.green ? "🟢 verde" : v >= 14 * 60 ? "🟠 laranja" : "🔴 vermelha");
const stamValue = (id) => Number($(`#${id}H`).value) * 60 + Number($(`#${id}M`).value);
function stamOptions(select, from, to, value, floor) {
  let html = "";
  for (let i = from; i <= to; i++) html += `<option value="${i}"${i < floor ? " disabled" : ""}>${String(i).padStart(2, "0")}</option>`;
  select.innerHTML = html;
  select.value = String(value);
}
/** Ajusta os campos aos limites: no máximo 42h00, alvo de 30h a 42h e nunca menor que a stamina atual. */
function stamSet(now, goal) {
  now = Math.min(Math.max(now, 0), STAM.max);
  goal = Math.min(Math.max(goal, now, STAM.goalMin), STAM.max);
  const lowest = Math.max(now, STAM.goalMin);
  const nowH = Math.floor(now / 60), goalH = Math.floor(goal / 60);
  stamOptions($("#stamNowH"), 0, 42, nowH, 0);
  stamOptions($("#stamNowM"), 0, nowH === 42 ? 0 : 59, now % 60, 0);
  stamOptions($("#stamGoalH"), 30, 42, goalH, Math.floor(lowest / 60));
  stamOptions($("#stamGoalM"), 0, goalH === 42 ? 0 : 59, goal % 60, goalH * 60 >= lowest ? 0 : lowest - goalH * 60);
}
function paintStamina() {
  const now = stamValue("stamNow"), goal = stamValue("stamGoal"), r = staminaRest(now, goal);
  const show = (id, min) => {
    const days = staminaDays(min);
    $(id).innerHTML = esc(staminaTime(min)) + (days ? `<div class="muted">= ${esc(days)}</div>` : "")
      + (min ? `<div class="stam-ready">${esc(staminaReady(min))}</div>` : "");
  };
  show("#stamOffline", r.offline);
  show("#stamSafe", r.safe);
  $("#stamNowZone").textContent = I18N.t(staminaZone(now));
  $("#stamGoalZone").textContent = I18N.t(staminaZone(goal));
  const parts = [];
  if (r.orange) parts.push(tf("Até 39h: {0} de stamina × 3 = {1}", staminaTime(r.orange), staminaTime(r.orange * STAM.orangeRate)));
  if (r.green) parts.push(tf("Stamina verde: {0} × 6 = {1}", staminaTime(r.green), staminaTime(r.green * STAM.greenRate)));
  if (!r.safe) parts.push(I18N.t("A stamina atual já chegou no alvo: não há o que recuperar."));
  $("#stamParts").innerHTML = parts.map((p) => `<div>${esc(p)}</div>`).join("");
}
stamSet(39 * 60, STAM.max);  // sugestão ao abrir: 39h agora, alvo 42h
$("#pageStamina").addEventListener("change", (e) => {
  if (!e.target.matches("select")) return;
  stamSet(stamValue("stamNow"), stamValue("stamGoal"));
  paintStamina();
});
I18N.onChange(() => { if (S.page === "stamina") paintStamina(); });

/* ---------- meus personagens ---------- */
function renderChars() {
  const chars = (S.me && S.me.chars) || [];
  // 0.36.2: o valor da Tibia Coin fica dentro do card do personagem (antes era um card solto, repetido sem dizer de quem)
  $("#charsList").innerHTML = chars.map((c, i) => `<div class="card"><div class="row">
      <div><b>${esc(c.name)}</b>${c.is_main ? '<span class="pill">main</span>' : ""}
        <div class="muted">verificado em ${esc(new Date(c.verified_at).toLocaleDateString("pt-BR"))}</div></div>
      <div style="display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end">
        <button class="btn2" data-view="${esc(c.name)}">Ver</button>
        ${c.is_main ? "" : `<button class="btn2" data-main="${esc(c.name)}">Tornar main</button>
                            <button class="btn2" data-unlink="${esc(c.name)}">Remover</button>`}
      </div></div>${tcBar(c.name, true, i > 0)}</div>`).join("") || `<p class="muted">Nenhum personagem vinculado.</p>`;
}
async function loadChars() {
  try { S.me = await api("GET", "/api/me"); } catch { return; }
  renderChars();
  updateDrawerFoot();
  verifyWidget($("#linkBox"), {
    title: "Nome do personagem para vincular",
    onDone: async (r) => { S.me = r.me; renderChars(); updateDrawerFoot(); loadChars(); },
  });
}
$("#charsList").addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  try {
    if (b.dataset.view) { S.char = await api("GET", `/api/character/${encodeURIComponent(b.dataset.view)}`); S.nick = S.char.name; await kv.set("nick", S.nick); openApp(); }
    if (b.dataset.main) { S.me = await api("POST", "/api/chars/main", { character: b.dataset.main }); renderChars(); updateDrawerFoot(); }
    if (b.dataset.unlink && confirm(`Remover ${b.dataset.unlink} dos seus personagens?`)) {
      S.me = await api("DELETE", `/api/chars/${encodeURIComponent(b.dataset.unlink)}`); renderChars();
    }
  } catch (err) { if (err.status !== 401) alert(err.message); }
});

/* ---------- lootsplit: blocos visuais ---------- */
function view(h, name) {
  const key = name.toLowerCase();
  const pays = h.transfers.filter((t) => t.payer.toLowerCase() === key);
  const gets = h.transfers.filter((t) => t.receiver.toLowerCase() === key);
  const me = h.players.find((p) => p.name.toLowerCase() === key);
  return { inParty: !!me, pays, gets, profit: me && me.profit != null ? me.profit : h.profit_each,
           totalPay: pays.reduce((a, t) => a + t.amount, 0), totalGet: gets.reduce((a, t) => a + t.amount, 0),
           pendingPay: pays.filter((t) => !t.paid_at).reduce((a, t) => a + t.amount, 0),
           pendingGet: gets.filter((t) => !t.paid_at).reduce((a, t) => a + t.amount, 0) };
}
/** Personagem vinculado ao código de quem está usando o app (pode marcar "já paguei"/"recebi"). */
const isMine = (name) => ((S.me && S.me.chars) || []).some((c) => c.name.toLowerCase() === String(name).toLowerCase());
const huntBase = (h) => h.kind === "boss" ? `/api/bosses/hunt/${h.id}` : `/api/hunt/${h.id}`;
const HUNTS_BY_ID = new Map();  // "kind:id" -> hunt mostrada (para os botões de pagamento e regras)
const huntRef = (h) => { const k = `${h.kind || "hunt"}:${h.id}`; if (h.id) HUNTS_BY_ID.set(k, h); return k; };
function paidButton(h, t) {
  if (!h.id) return "";
  const ref = huntRef(h), party = isMine(t.payer) || isMine(t.receiver), leader = isLeader(h), canMark = party || leader;
  if (t.paid_at) return `<span class="pos" style="font-size:13px">✔ pago ${esc(new Date(t.paid_at).toLocaleDateString("pt-BR"))}</span>
    ${canMark ? `<button class="link" style="font-size:13px" data-paid="${ref}" data-payer="${esc(t.payer)}" data-receiver="${esc(t.receiver)}" data-set="0">desfazer</button>` : ""}`;
  if (!canMark) return `<span class="muted" style="font-size:13px">⏳ falta pagar</span>`;
  // 0.29.0: o líder da PT confirma por quem esqueceu de marcar
  const label = !party ? "✔ Confirmar pagamento (líder)" : t.receiver.toLowerCase() !== (S.nick || "").toLowerCase() && isMine(t.payer) ? "✔ Já paguei" : "✔ Recebi";
  return `<button class="btn2" style="padding:4px 10px; font-size:13px" data-paid="${ref}" data-payer="${esc(t.payer)}" data-receiver="${esc(t.receiver)}" data-set="1">${label}</button>`;
}
/** Líder da PT: quem enviou o lootsplit ou o personagem marcado como líder no relatório. */
const isLeader = (h) => !!h.can_delete || (h.players || []).some((p) => p.is_leader && isMine(p.name));
function actionBox(v, h) {
  if (!v.inParty) return "";
  if (v.totalPay > 0) return `<div class="action pay"><div class="title">${v.pendingPay ? `Você deve transferir ${fmt(v.pendingPay)} gp` : `Você já pagou tudo ✔ (${fmt(v.totalPay)} gp)`}</div>
    ${v.pays.map((t) => `<div class="tx"><div class="row"><span>para <b>${esc(t.receiver)}</b></span><b>${fmt(t.amount)}</b></div>
      <div class="row"><code>${esc(t.command)}</code><button class="copy" data-copy="${esc(t.command)}">Copiar</button></div>
      ${h ? `<div class="row" style="justify-content:flex-end">${paidButton(h, t)}</div>` : ""}</div>`).join("")}</div>`;
  if (v.totalGet > 0) return `<div class="action get"><div class="title">${v.pendingGet ? `Você vai receber ${fmt(v.pendingGet)} gp` : `Você já recebeu tudo ✔ (${fmt(v.totalGet)} gp)`}</div>
    ${v.gets.map((t) => `<div class="tx row"><span>de <b>${esc(t.payer)}</b> · <b>${fmt(t.amount)}</b></span>${h ? paidButton(h, t) : ""}</div>`).join("")}</div>`;
  return `<div class="action none"><div class="title">Nada a transferir nesta hunt</div></div>`;
}
function transfersBox(h, skip = "") {
  if (!h.transfers.length) return `<p class="muted">Ninguém precisa transferir.</p>`;
  const pending = h.transfers.filter((t) => !t.paid_at).length;
  // 0.36.0: as transferências de quem está vendo já aparecem no quadro dele (actionBox): aqui ficam só as dos outros
  const key = skip.toLowerCase();
  const list = key ? h.transfers.filter((t) => t.payer.toLowerCase() !== key && t.receiver.toLowerCase() !== key) : h.transfers;
  return (h.id ? `<div class="muted" style="font-size:13px; margin-bottom:4px">${pending ? `⏳ ${pending} de ${h.transfers.length} transferências ainda não foram marcadas como pagas.` : "✔ Todas as transferências foram pagas."}</div>` : "")
    + (!list.length ? `<p class="muted" style="margin:0">${esc(T("As transferências desta hunt são só as suas, logo acima."))}</p>` : "")
    + list.map((t) => `<div class="tx"><div class="row"><span><b>${esc(t.payer)}</b>${whoTags(h, t.payer)} → <b>${esc(t.receiver)}</b>${whoTags(h, t.receiver)}</span><b class="gold">${fmt(t.amount)}</b></div>
    <div class="row"><code>${esc(t.command)}</code><button class="copy" data-copy="${esc(t.command)}">Copiar</button></div>
    ${h.id ? `<div class="row" style="justify-content:flex-end">${paidButton(h, t)}</div>` : ""}</div>`).join("");
}
/** 0.38.1: o acerto vem primeiro e num lugar só: cada personagem que transfere, para quem, quanto e o comando do banco.
 *  As suas linhas vêm na frente e em destaque; quem só recebe aparece numa linha embaixo. Substitui o quadro "Você deve
 *  transferir" + "Os outros acertos da PT" (não repete nada). */
function settleBoard(h, name) {
  const key = (name || "").toLowerCase(), meKey = (p) => p.toLowerCase() === key || isMine(p);
  const msgs = partyMessages(h);
  const msgBox = msgs ? `<details class="settle-msg" data-k="lootmsg:${h.kind || "hunt"}:${h.id || 0}"><summary class="link">${esc(T("💬 Mensagem para quem não tem o app"))} ▾</summary>${msgs}</details>` : "";
  if (!h.transfers.length) {
    return `<div class="settle"><div class="settle-head"><b>💸 ${esc(T("Acerto da PT"))}</b></div>
      <p class="muted" style="margin:6px 0 0">✅ ${esc(T("Ninguém precisa transferir."))}</p>${msgBox}</div>`;
  }
  const pend = h.transfers.filter((t) => !t.paid_at);
  const payers = [...new Set(h.transfers.map((t) => t.payer))];
  const owed = (p) => pend.filter((t) => t.payer === p).reduce((a, t) => a + t.amount, 0);
  payers.sort((a, b) => (meKey(b) - meKey(a)) || (owed(b) - owed(a)) || a.localeCompare(b));
  const all = pend.map((t) => `${t.payer}: ${t.command}`).join("\n");
  const group = (p) => {
    const list = h.transfers.filter((t) => t.payer === p), left = owed(p), total = list.reduce((a, t) => a + t.amount, 0);
    const mine = meKey(p);
    return `<div class="settle-payer${mine ? " me" : ""}${left ? "" : " done"}">
      <div class="row"><b>${vdot(p)}${esc(p)}${mine ? ` <span class="you">${esc(T("você"))}</span>` : ""}${whoTags(h, p)}</b>
        ${left ? `<span class="neg" data-i18n-skip>${esc(tf("transfere {0} gp", fmt(left)))}</span>` : `<span class="pos" data-i18n-skip>${esc(tf("✔ pagou {0} gp", fmt(total)))}</span>`}</div>
      ${list.map((t) => `<div class="settle-tx${t.paid_at ? " paid" : ""}">
        <div class="row"><span>→ <b class="${meKey(t.receiver) ? "gold" : ""}">${esc(t.receiver)}</b>${whoTags(h, t.receiver)}</span><b class="gold" data-i18n-skip>${fmt(t.amount)} gp</b></div>
        ${t.paid_at ? "" : `<div class="row"><code>${esc(t.command)}</code><button class="copy" data-copy="${esc(t.command)}">Copiar</button></div>`}
        ${h.id ? `<div class="row" style="justify-content:flex-end">${paidButton(h, t)}</div>` : ""}</div>`).join("")}</div>`;
  };
  const recv = [...new Set(h.transfers.map((t) => t.receiver))].map((r) => {
    const got = h.transfers.filter((t) => t.receiver === r), left = got.filter((t) => !t.paid_at).reduce((a, t) => a + t.amount, 0);
    const txt = left ? tf("{0} recebe {1}", r, kk(left)) : tf("{0} já recebeu", r);
    return `<span class="settle-chip${meKey(r) ? " me" : ""}${left ? "" : " done"}" data-i18n-skip>${left ? "📥" : "✔"} ${esc(txt)}</span>`;
  }).join("");
  const status = pend.length ? tf("⏳ {0} de {1} transferências a pagar", pend.length, h.transfers.length) : T("✔ Todas as transferências foram pagas");
  return `<div class="settle"><div class="settle-head"><b>💸 ${esc(T("Quem transfere para quem"))}</b></div>
    <div class="row settle-status"><span class="muted" data-i18n-skip>${esc(status)}</span>
      ${pend.length > 1 ? `<button class="copy" data-copy="${esc(all)}">${esc(T("Copiar todos os comandos"))}</button>` : ""}</div>
    ${payers.map(group).join("")}
    <div class="settle-recv">${recv}</div>
    <div class="hint">${esc(T("Quem transfere digita o comando no NPC do banco do Tibia. Depois, toque em ✔ para marcar como pago."))}</div>
    ${msgBox}</div>`;
}
function rulesLine(h) {
  if (!h.rules) return "";
  const parts = [...h.rules.excluded.map((n) => `${esc(n)} fora da divisão`),
                 ...Object.entries(h.rules.fixed).map(([n, v]) => `${esc(n)} fica com ${kk(v)} fixo`),
                 ...Object.entries(h.rules.merged || {}).map(([a, b]) => esc(tf("{0} no lugar de {1} (uma parte só)", a, b)))];
  return `<div class="banner ok" style="margin-top:8px">⚖️ Regras de divisão: ${parts.join("; ")}. Quem divide igual fica com ${fmt(h.profit_each)} gp.</div>`;
}
/** ⚖️ Regras de divisão (só quem enviou o lootsplit edita). */
function rulesBox(h) {
  if (!h.can_delete || !h.id) return "";
  const ref = huntRef(h), r = h.rules || { excluded: [], fixed: {} };
  const rows = h.players.map((p) => {
    const mode = r.excluded.includes(p.name) ? "out" : p.name in r.fixed ? "fixed" : "equal";
    return `<div class="row" style="padding:6px 0; border-bottom:1px solid var(--line); flex-wrap:wrap" data-rule-player="${esc(p.name)}">
      <b style="flex:1 1 120px">${vdot(p.name)}${esc(p.name)}</b>
      <select data-rule-mode style="padding:6px 8px; border-radius:8px; background:var(--card2); color:var(--text); border:1px solid var(--line)">
        <option value="equal"${mode === "equal" ? " selected" : ""}>Divide igual</option>
        <option value="out"${mode === "out" ? " selected" : ""}>Fora da divisão</option>
        <option value="fixed"${mode === "fixed" ? " selected" : ""}>Valor fixo</option></select>
      <input data-rule-value type="number" min="0" step="1" inputmode="numeric" placeholder="gp" value="${mode === "fixed" ? r.fixed[p.name] : ""}"
        class="${mode === "fixed" ? "" : "hidden"}" style="width:130px; padding:6px 8px" aria-label="Valor fixo de ${esc(p.name)}"></div>`;
  }).join("");
  return `<details style="margin-top:10px"><summary class="link">⚖️ Regras de divisão ${h.rules ? "(ativas)" : ""} ▾</summary>
    <p class="hint">Fora da divisão: a pessoa recebe de volta os supplies e entrega o loot (termina com 0 de lucro).
      Valor fixo: termina com aquele lucro (ex.: quem só ajudou no boss). O resto divide igual. Mudar as regras apaga as marcações de "já paguei".</p>
    <div data-rules="${ref}">${rows}</div>
    <div class="row" style="gap:8px; margin-top:8px; justify-content:flex-start">
      <button class="btn2" data-rules-save="${ref}">Salvar regras</button>
      ${h.rules ? `<button class="link" data-rules-clear="${ref}">Voltar a dividir igual para todos</button>` : ""}</div>
    <div class="err" data-rules-err="${ref}"></div></details>`;
}
async function afterHuntChange(h) {
  h.kind = h.kind || (S.page === "boss" ? "boss" : undefined);
  if (inHistory()) return loadHistory({ quiet: true });
  if (S.page === "home") return loadHome();
  if (S.page === "boss") { paintBossSplit(h); return loadBoss({ quiet: true }); }
  if (S.page === "loot") {
    HL.pin = h.id;  // quem estava no filtro "A acertar" continua na tela depois de marcado
    const top = $("#lootResult");
    if (top.firstElementChild && S.lastHunts && S.lastHunts[0] && S.lastHunts[0].id === h.id) { S.lastHunts = [h]; renderLoot(h); }
    loadLootList();
  }
}
/** 0.34.0: o resultado do lootsplit de boss recém-enviado fica fora da lista (#bossAsk): é redesenhado aqui, com
    quem paga quem e as mensagens, que mudam com as regras de divisão. */
function paintBossSplit(h) {
  const box = $("#bossAsk"), card = box.querySelector(`[data-k="card:boss:${h.id}"]`);
  const msgs = box.querySelector(`[data-boss-messages="${h.id}"]`);  // 0.36.9: a mensagem de cima muda com as regras
  if (msgs) msgs.innerHTML = partyMessages(h);
  if (!card) return;
  const quick = box.querySelector(".card.quick"), messages = box.querySelector("[data-boss-messages]");
  card.outerHTML = huntCard(h, S.nick, "Lootsplit do boss");
  if (quick) quick.outerHTML = quickTransfers(h);
  if (messages) messages.innerHTML = partyMessages(h);
  countUp(box); paintVocations(box);
}
document.addEventListener("change", (e) => {
  const sel = e.target.closest("[data-rule-mode]");
  if (sel) sel.parentElement.querySelector("[data-rule-value]").classList.toggle("hidden", sel.value !== "fixed");
});
document.addEventListener("click", async (e) => {
  const paid = e.target.closest("[data-paid]");
  const save = e.target.closest("[data-rules-save],[data-rules-clear]");
  if (!paid && !save) return;
  e.preventDefault();
  const ref = paid ? paid.dataset.paid : (save.dataset.rulesSave || save.dataset.rulesClear);
  const h = HUNTS_BY_ID.get(ref);
  if (!h) return;
  const btn = paid || save; btn.disabled = true;
  try {
    let r;
    if (paid) {
      r = await api("POST", huntBase(h) + "/paid", { payer: paid.dataset.payer, receiver: paid.dataset.receiver, paid: paid.dataset.set === "1" });
    } else {
      const body = { excluded: [], fixed: {} };
      if (save.dataset.rulesSave) {
        for (const row of document.querySelectorAll(`[data-rules="${ref}"] [data-rule-player]`)) {
          const mode = row.querySelector("[data-rule-mode]").value, name = row.dataset.rulePlayer;
          if (mode === "out") body.excluded.push(name);
          if (mode === "fixed") {
            const v = parseInt(row.querySelector("[data-rule-value]").value, 10);
            if (!(v >= 0)) { document.querySelector(`[data-rules-err="${ref}"]`).textContent = `Informe o valor fixo de ${name}.`; btn.disabled = false; return; }
            body.fixed[name] = v;
          }
        }
      }
      r = await api("POST", huntBase(h) + "/rules", body);
    }
    r.hunt.kind = h.kind;
    await afterHuntChange(r.hunt);
    if (S.homeHunts) {  // contador de acertos do menu sem esperar voltar ao Início
      S.homeHunts = S.homeHunts.map((x) => (huntRef(x) === huntRef(r.hunt) ? r.hunt : x));
      setBadge("lootBadge", S.homeHunts.filter((x) => { const v = view(x, S.nick); return v.pendingPay || v.pendingGet; }).length);
    }
  } catch (err) {
    btn.disabled = false;
    if (err.status === 401) return;
    const box = document.querySelector(`[data-rules-err="${ref}"]`);
    if (save && box) box.textContent = err.message; else alert(err.message);
  }
});
/** 0.23.0: 🤝 jogado por outra pessoa / 🔁 substituto, ao lado do nome do jogador. */
function whoTags(h, name) {
  const t = (h.tags || {})[name];
  if (!t) return "";
  let out = "";
  const p = (h.players || []).find((x) => x.name === name) || {};
  if (t.other) out += `<span class="who other" title="${t.played_by ? esc(`Jogado por ${t.played_by}`) : "Jogado por outra pessoa"}">${t.played_by ? "🤝 " + esc(t.played_by) : "🤝 outra pessoa"}</span>`;
  // 0.36.0: entrou no lugar de alguém do lootsplit: os dois dividem a mesma parte
  if (p.merged_into) out += `<span class="who sub" title="${esc(T("Divide a mesma parte"))}" data-i18n-skip>${esc(tf("🔁 no lugar de {0}", p.merged_into))}</span>`;
  else if (t.sub) out += `<span class="who sub" title="${t.sub.auto ? "Descoberto pelo app: não é da formação de sempre" : "Marcado pela PT"}">${t.sub.for ? esc(`🔁 no lugar de ${t.sub.for}`) : "🔁 substituto"}</span>`;
  return out;
}
/** 0.36.0: 🔁 substituições do lootsplit — um lugar só (Ajustes). Quem enviou edita; o resto da PT só vê. */
function replBox(h) {
  if (!h.id || h.kind === "boss" || !h.in_party) return "";
  const merged = Object.entries(h.replacements || {});
  const absent = h.players.filter((p) => !p.merged_into && ((h.tags || {})[p.name] || {}).sub_manual === "sub").map((p) => p.name);
  const forOf = (a) => (((h.tags || {})[a] || {}).sub || {}).for;  // 0.36.3: o main ligado, quando não estava na PT
  const lines = [...merged.map(([a, b]) => tf("🔁 {0} entrou no lugar de {1} (uma parte só)", a, b)),
    ...absent.map((a) => (forOf(a) ? tf("🔁 {0} jogou no lugar do main {1}, que não estava na PT", a, forOf(a))
      : tf("🔁 {0} entrou no lugar de alguém que não veio", a)))];
  const sug = (Object.keys(h.repl_suggest || {}).length || Object.keys(h.sub_mains || {}).length) && h.replacements == null;
  const status = lines.length ? lines.map((l) => `<div data-i18n-skip>${esc(l)}</div>`).join("")
    : `<span class="muted">${esc(T(h.replacements == null ? "Ainda não informado." : "Ninguém substituiu ninguém."))}</span>`;
  return `<div class="card sub"><div class="row"><b>🔁 ${esc(T("Substituições"))}</b>
      ${h.can_delete ? `<button class="btn2" type="button" data-add="hunt:${h.id}:subs">${esc(T(h.replacements == null ? "Informar" : "Editar"))}</button>` : ""}</div>
    ${status}${sug ? `<div class="hint">${esc(T("🔗 Há um substituto cadastrado de alguém da PT: toque em Informar para conferir."))}</div>` : ""}</div>`;
}
/** 0.23.0: lootsplit enviado por quem não estava na PT: um membro assume. */
function claimBanner(h) {
  if (!h.can_claim || !h.id) return "";
  return `<div class="banner bad"><b>Este lootsplit foi enviado por alguém que não estava na PT.</b>
    <div class="hint">Assuma para poder mudar as regras de divisão, a hunt e apagar se precisar.</div>
    <button class="btn2" style="margin-top:8px" data-claim="${huntRef(h)}">Assumir este lootsplit</button></div>`;
}
/** 0.23.0: marcações da PT (🔁 substituto para qualquer um da PT; 🤝 "não fui eu que joguei" só no seu personagem). */
function tagsBox(h) {
  if (!h.id || !h.in_party && h.kind !== "boss") return "";
  if (h.kind === "boss" && !h.players.some((p) => isMine(p.name))) return "";
  const ref = huntRef(h);
  // 0.36.0: em hunt, o 🔁 substituto fica só em 🔁 Substituições (replBox); aqui sobra o 🤝 "não fui eu que joguei"
  const withSub = h.kind === "boss";
  const players = withSub ? h.players : h.players.filter((p) => isMine(p.name));
  if (!players.length) return "";
  const inPt = new Set(h.players.map((x) => x.name.toLowerCase()));
  const rows = players.map((p) => {
    const t = (h.tags || {})[p.name] || {}, mine = isMine(p.name);
    const sub = t.sub_manual === "sub" ? "yes" : t.sub_manual === "nosub" ? "no" : "auto";
    // 0.38.1: personagem meu (fora o main) numa PT sem o main: eu mesmo digo que joguei no lugar dele
    const main = h.kind !== "boss" && mine && !p.merged_into ? (h.alt_mains || {})[p.name] : null;
    const forMain = main && !inPt.has(main.toLowerCase())
      ? `<label class="check-row"><input type="checkbox" data-tag-formain="${esc(main)}"${t.sub && t.sub.for && t.sub.for.toLowerCase() === main.toLowerCase() ? " checked" : ""}>
          <span data-i18n-skip>${esc(tf("🔁 Joguei no lugar do meu main ({0}), que não veio", main))}</span></label>` : "";
    const autoLabel = t.sub && t.sub.auto ? "🔁 Automático (substituto)" : "Automático";
    return `<div class="tags-row" data-tag-player="${esc(p.name)}"><b>${vdot(p.name)}${esc(p.name)}</b>
      ${withSub ? `<select data-tag-sub aria-label="${esc(`Substituto: ${p.name}`)}">
        <option value="auto"${sub === "auto" ? " selected" : ""}>${autoLabel}</option>
        <option value="yes"${sub === "yes" ? " selected" : ""}>🔁 É substituto</option>
        <option value="no"${sub === "no" ? " selected" : ""}>Não é substituto</option></select>` : ""}
      ${mine ? `<label class="check-row"><input type="checkbox" data-tag-other${t.other ? " checked" : ""}> 🤝 Não fui eu que joguei</label>
        <input type="text" data-tag-by maxlength="40" placeholder="Quem jogou (opcional)" value="${esc(t.played_by || "")}"
          class="${t.other ? "" : "hidden"}" autocomplete="off" aria-label="Quem jogou (opcional)">` : ""}${forMain}</div>`;
  }).join("");
  const anyFor = rows.includes("data-tag-formain");
  return `<details style="margin-top:10px"><summary class="link">${withSub ? "🤝 Substitutos e quem jogou ▾" : anyFor ? `${esc(T("🤝 Quem jogou e 🔁 no lugar do main"))} ▾` : "🤝 Quem jogou ▾"}</summary>
    <p class="hint">${withSub ? "🔁 Substituto: quem entrou no lugar de alguém da PT de sempre (o app tenta descobrir sozinho). " : ""}
      🤝 Não fui eu que joguei: outra pessoa jogou no seu personagem; esta hunt sai das suas comparações de desempenho.</p>
    <div class="tags-grid" data-tags="${ref}">${rows}</div>
    <div class="row" style="justify-content:flex-start; margin-top:8px"><button class="btn2" data-tags-save="${ref}">Salvar marcações</button></div>
    <div class="err" data-tags-err="${ref}"></div></details>`;
}
document.addEventListener("change", (e) => {
  const cb = e.target.closest("[data-tag-other]");
  if (cb) cb.closest(".tags-row").querySelector("[data-tag-by]").classList.toggle("hidden", !cb.checked);
});
document.addEventListener("click", async (e) => {
  const save = e.target.closest("[data-tags-save]"), claim = e.target.closest("[data-claim]");
  if (!save && !claim) return;
  e.preventDefault();
  const ref = (save || claim).dataset.tagsSave || (save || claim).dataset.claim;
  const h = HUNTS_BY_ID.get(ref);
  if (!h) return;
  const btn = save || claim; btn.disabled = true;
  const errBox = document.querySelector(`[data-tags-err="${ref}"]`);
  if (errBox) errBox.textContent = "";
  try {
    let r = null;
    if (claim) r = await api("POST", huntBase(h) + "/claim");
    else {
      for (const row of document.querySelectorAll(`[data-tags="${ref}"] [data-tag-player]`)) {
        const name = row.dataset.tagPlayer, t = (h.tags || {})[name] || {};
        const before = t.sub_manual === "sub" ? "yes" : t.sub_manual === "nosub" ? "no" : "auto";
        const body = { name };
        const subSel = row.querySelector("[data-tag-sub]");
        if (subSel && subSel.value !== before) body.sub = subSel.value;
        const other = row.querySelector("[data-tag-other]");
        if (other) {
          const by = row.querySelector("[data-tag-by]").value.trim();
          if (other.checked !== !!t.other || (other.checked && by !== (t.played_by || ""))) { body.other = other.checked; if (by) body.played_by = by; }
        }
        const fm = row.querySelector("[data-tag-formain]");  // 0.38.1: joguei no lugar do meu main
        if (fm) {
          const was = !!(t.sub && t.sub.for && t.sub.for.toLowerCase() === fm.dataset.tagFormain.toLowerCase());
          if (fm.checked !== was) body.for_main = fm.checked;
        }
        if (Object.keys(body).length > 1) r = await api("POST", huntBase(h) + "/tags", body);
      }
    }
    if (r) { r.hunt.kind = h.kind; await afterHuntChange(r.hunt); }
    else btn.disabled = false;
  } catch (err) {
    btn.disabled = false;
    if (err.status === 401) return;
    if (errBox) errBox.textContent = err.message; else alert(err.message);
  }
});
function partyTable(h, name) {
  const key = (name || "").toLowerCase();
  return `<div class="table-wrap"><table><tr><th>Jogador</th><th>Loot</th><th>Supplies</th><th>Balance</th><th>Damage</th><th>Healing</th><th>Acerto</th></tr>
    ${h.players.map((p) => `<tr class="${p.name.toLowerCase() === key ? "me" : ""}">
      <td>${vdot(p.name)}${esc(p.name)}${p.is_leader ? " 👑" : ""}${whoTags(h, p.name)}</td><td>${kk(p.loot)}</td><td>${kk(p.supplies)}</td><td>${kk(p.balance)}</td>
      <td>${kk(p.damage)}</td><td>${kk(p.healing)}</td>
      <td class="${p.diff > 0 ? "neg" : p.diff < 0 ? "pos" : ""}">${p.merged_into ? `<span class="muted" data-i18n-skip>${esc(tf("na parte de {0}", p.merged_into))}</span>` : p.diff > 0 ? "paga " + kk(p.diff) : p.diff < 0 ? "recebe " + kk(-p.diff) : "—"}</td></tr>`).join("")}
  </table></div>`;
}
/** 0.33.3: o gasto invisível não muda o lucro da hunt; embaixo dele vai o lucro já deduzido (só informação). */
function deductedLine(profit, cost) {
  const v = profit - cost;
  return `<div class="deducted"><span>${esc(T("Lucro deduzido do gasto invisível"))}</span><b class="${v >= 0 ? "pos" : "neg"}" data-i18n-skip>${v < 0 ? "−" : ""}${fmt(Math.abs(v))} gp</b></div>`;
}
/** 0.32.2: o custo dos imbuements dos meus personagens nessa hunt (só eu vejo). */
function myGearLine(h) {
  const g = (h.my_gear || []).filter((x) => x.cost);
  if (!g.length) return "";
  return `<div class="banner" style="margin-top:8px">${g.map((x) => `<div data-i18n-skip>${esc(tf("⚔️ Imbuements de {0}: −{1} ({2}, {3})", x.name, fmt(x.cost) + " gp", x.set_name || "set", hrs(x.hours)))}</div>${deductedLine(view(h, x.name).profit, x.cost)}`).join("")}</div>`;
}
function huntCard(h, name, title, board = false) {
  const cls = h.profit_each >= 0 ? "gold" : "neg";
  // 0.38.1 (board): no Início e na prévia o acerto vem antes de tudo; onde já há o quadro rápido em cima, segue o antigo
  return `<div class="card" data-k="card:${h.kind || "hunt"}:${h.id || 0}">
    <div class="muted">${esc(title)} · ${when(h.started_at)} · ${dur(h.duration_seconds)} · ${h.players_count} jogadores</div>
    ${dupBox(h)}${claimBanner(h)}
    ${board ? settleBoard(h, name) : ""}
    ${huntPlaceRow(h)}
    <div style="margin-top:10px" class="muted">Rendeu para cada um</div>
    <div class="big ${cls}" data-count="${h.profit_each}" data-suffix=" gp">${fmt(h.profit_each)} gp</div>
    <div class="muted"><b class="${cls}">${fmt(h.profit_each_per_hour)} gp/h</b> por pessoa · total da PT ${fmt(h.balance)} gp</div>
    ${rulesLine(h)}
    ${myGearLine(h)}
    ${board ? "" : actionBox(view(h, name), h)}
    ${board && h.kind !== "boss" ? completeBox(h) : ""}
    ${chartToggle(h, name)} ${shareMenuButton(h)}
    ${h.kind === "boss" ? bossInputs(h) : partyShared(h)}
    <details style="margin-top:4px"><summary class="link">${board ? "Detalhes da PT ▾" : "Transferências e detalhes da PT ▾"}</summary>
      ${board ? "" : `<h2>Transferências</h2>${transfersBox(h)}`}
      <h2>Jogadores</h2>${partyTable(h, name)}
      <div class="muted" style="margin-top:8px"><abbr title="Valor de todo o loot pego pela PT">Loot</abbr> ${fmt(h.loot)} · <abbr title="Gasto com comida, runas e potions">Supplies</abbr> ${fmt(h.supplies)} · <abbr title="Como o Party Hunt Analyser valorizou o loot (campo Loot Type do relatório)">Loot type</abbr> ${esc(h.loot_type || "—")}</div>
      ${rulesBox(h)}
      ${tagsBox(h)}
      ${deleteButton(h)}
    </details>
  </div>`;
}

/* ---------- gráfico de contribuição: escondido até clicar em "Gráfico" ---------- */
const METRICS = [["damage", "Damage"], ["healing", "Healing"], ["supplies", "Supplies"], ["loot", "Loot"], ["balance", "Balance"]];
const CHART_HUNTS = new Map();
let chartSeq = 0;
function chartToggle(h, name) {
  const id = "c" + (++chartSeq);
  CHART_HUNTS.set(id, { h, name });
  return `<button class="link" data-chart-toggle="${id}" style="margin-top:10px">📊 Gráfico</button>
    <div class="chart hidden" id="${id}"></div>`;
}
function renderChart(id, metric = "damage") {
  const { h, name } = CHART_HUNTS.get(id);
  const key = name.toLowerCase();
  const label = METRICS.find(([k]) => k === metric)[1];
  const rows = h.players.map((p) => ({ n: p.name, v: p[metric] || 0, me: p.name.toLowerCase() === key }))
    .sort((a, b) => b.v - a.v);
  const seg = `<div class="seg" role="tablist">${METRICS.map(([k, t]) =>
    `<button data-metric="${k}" data-chart="${id}" class="${k === metric ? "on" : ""}" role="tab" aria-selected="${k === metric}">${t}</button>`).join("")}</div>`;
  const nm = (r) => `<span class="nm ${r.me ? "me gold" : ""}" title="${esc(r.n)}">${vdot(r.n)}${esc(r.n)}${r.me ? " (você)" : ""}</span>`;
  let body, note;
  if (metric === "balance") {
    const maxAbs = Math.max(...rows.map((r) => Math.abs(r.v)), 1);
    body = rows.map((r) => `${nm(r)}
      <div class="track div" title="${esc(r.n)}: ${fmt(r.v)} gp"><div class="fill ${r.v < 0 ? "neg" : "pos"}" style="width:${(Math.abs(r.v) / maxAbs) * 50}%"></div></div>
      <span class="val"><b>${r.v < 0 ? "−" : ""}${kk(Math.abs(r.v))}</b></span>`).join("");
    note = `Balance de cada um antes da divisão (azul = positivo, vermelho = negativo). Total da PT: ${fmt(h.balance)} gp.`;
  } else {
    const total = rows.reduce((a, r) => a + Math.max(r.v, 0), 0);
    if (!total) return (document.getElementById(id).innerHTML = seg + `<p class="muted">Sem ${label.toLowerCase()} registrado nesta hunt.</p>`);
    body = rows.map((r) => {
      const pct = (Math.max(r.v, 0) / total) * 100;
      return `${nm(r)}
        <div class="track" title="${esc(r.n)}: ${fmt(r.v)} (${pct.toFixed(1)}%)"><div class="fill voc ${r.me ? "me" : ""}" style="width:${pct}%; ${vstyle(r.n)}"></div></div>
        <span class="val"><b>${pct.toFixed(0)}%</b> · ${kk(r.v)}</span>`;
    }).join("");
    note = `Parte de cada jogador no ${label.toLowerCase()} total da hunt (${fmt(total)}). Cor da barra = vocação; contorno dourado = você.`;
  }
  document.getElementById(id).innerHTML = `${seg}<div class="bars">${body}</div><div class="chart-note">${note}</div>${vocLegend()}`;
  ensureVocations(h.players.map((p) => p.name)).then((changed) => { if (changed) renderChart(id, metric); });
}
function deleteButton(h) {
  if (!h.can_delete || !h.id) return "";
  return h.kind === "boss"
    ? `<div style="margin-top:12px"><button class="danger-link" data-del-boss-hunt="${h.id}">🗑 Apagar este lootsplit de boss</button></div>`
    : `<div style="margin-top:12px"><button class="danger-link" data-del-hunt="${h.id}">🗑 Apagar esta hunt</button></div>`;
}
/** Etiqueta do resumo: quanto paga/recebe e se já foi acertado. */
function settleTag(v) {
  if (v.totalPay > 0) return v.pendingPay ? `<span class="neg">paga ${kk(v.pendingPay)}</span>` : `<span class="pos">✔ pago</span>`;
  if (v.totalGet > 0) return v.pendingGet ? `<span class="pos">recebe ${kk(v.pendingGet)}</span>` : `<span class="pos">✔ recebido</span>`;
  return `<span class="muted">sem acerto</span>`;
}
/** 0.31.0: aviso e botão quando este lootsplit parece ser a mesma sessão de outro (enviado por outro membro). */
function dupBox(h) {
  const s = (h.similar || [])[0];
  if (!s || !h.id) return "";
  const msg = s.by ? tf("👯 Parece ser a mesma sessão de {0}, enviada por {1}.", when(s.started_at), s.by)
                   : tf("👯 Parece ser a mesma sessão de {0}.", when(s.started_at));
  return `<div class="banner bad"><b data-i18n-skip>${esc(msg)}</b>
    <div class="hint">Unir deixa só a mais completa e leva para ela o local, os Input Analysers, as marcações e os pagamentos.</div>
    <button class="btn2" style="margin-top:8px" data-merge="${h.id}:${s.id}">Unir as duas</button></div>`;
}
function historyItem(h, name, own = null) {
  const v = view(h, name);
  const dup = (h.similar || []).length ? ` <span class="dupbadge">possível duplicata</span>` : "";
  return `<details class="card" data-k="hunt:${h.id}" data-hid="${h.id}"><summary>
      <div class="row"><b>${when(h.started_at)}</b>${settleTag(v)}</div>
      <div class="row muted"><span>${dur(h.duration_seconds)} · ${h.players_count} jogadores${h.pending ? ` · ⏳ ${h.pending} a pagar` : ""}</span>
        <span class="${h.profit_each >= 0 ? "gold" : "neg"}">${kk(h.profit_each)} cada (${kk(h.profit_each_per_hour)}/h)</span></div>
      <div class="muted hl-place">${h.place ? `📍 <span data-i18n-skip>${placeLink(h.place.name)}</span>` : `<span class="muted">📍 sem local</span>`}${dup}</div>
    </summary>${dupBox(h)}${claimBanner(h)}
    ${settleBoard(h, name)}${rulesLine(h)}${replHint(h)}
    ${completeBox(h)}
    ${partyShared(h)}${own ? ownAnalyser(own) : ""}
    <h2>👥 Jogadores</h2>${partyTable(h, name)}
    <div class="boss-tools">${chartToggle(h, name)} ${shareMenuButton(h)}</div>
    ${huntPlaceRow(h)}
    ${lootAdjust(h)}</details>`;
}
/** 0.36.7: o seu Hunt Analyser desta hunt, dentro do card dela. */
function ownAnalyser(s) {
  return `<details class="hi-own" data-hk="s${s.id}"><summary class="link">🧍 ${esc(T("Meu Hunt Analyser desta hunt"))} ▾</summary>${soloItem(s)}</details>`;
}
/** 0.35.3: regras, substitutos e apagar ficam juntos no fim do cartão (antes vinham misturados com o acerto). */
function lootAdjust(h) {
  const body = `${replBox(h)}${rulesBox(h)}${tagsBox(h)}${deleteButton(h)}`;
  return body.trim() ? `<h2>⚙️ Ajustes deste lootsplit</h2>${body}` : "";
}
/** 0.20.0: local do lootsplit (quem enviou define; os outros só veem). */
function huntPlaceRow(h) {
  if (!h.id || h.kind === "boss" || !("place" in h)) return "";
  if (!h.place && cxMine(h)) return "";  // 0.38.1: sem local, quem está na PT informa no quadro "📎 Complete a sua parte"
  return `<div class="tagline-row" style="font-size:14px">${placeTag("hunt", h)}</div>`;
}
/** Mini-gráfico de linha (SVG) para mostrar a tendência de uma lista de valores. Sem dados suficientes, não mostra nada. */
function sparkline(vals, label) {
  if (!Array.isArray(vals) || vals.length < 2) return "";
  const w = 240, hgt = 48, lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  const pts = vals.map((v, i) => `${((i / (vals.length - 1)) * w).toFixed(1)},${(hgt - 3 - ((v - lo) / span) * (hgt - 6)).toFixed(1)}`).join(" ");
  const last = vals[vals.length - 1];
  return `<div class="spark" role="img" aria-label="${esc(T(label))}: ${esc(tf("último valor {0}", fmt(last)))}">
    <svg viewBox="0 0 ${w} ${hgt}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
    <div class="hint" style="margin:2px 0 0"><span>${esc(label)}</span> · <span>último:</span> <b>${fmt(last)}</b></div></div>`;
}
function statGrid(items) {
  return `<div class="stats">${items.map(([k, v, cls]) => `<div class="stat"><span class="muted">${k}</span><b class="${cls || ""}">${v}</b></div>`).join("")}</div>`;
}

/* ---------- novidades (changelog) ---------- */
async function fetchNews() {
  if (!S.news) S.news = await api("GET", "/api/changelog").catch(() => null);
  return S.news;
}
/** Texto da versão no idioma escolhido (changelog.json traz "tr" com en/es/ja); sem tradução, o português. */
function newsText(r) {
  const tr = r.tr && I18N.lang !== "pt-BR" && r.tr[I18N.lang];
  return tr && Array.isArray(tr.changes) && tr.changes.length === r.changes.length ? tr : r;
}
const newsItems = (n) => `<ul class="news-list" data-i18n-skip>${n.changes.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>`;
function releaseCard(r, highlight, folded = false) {
  const d = r.date ? new Date(r.date + "T12:00:00").toLocaleDateString("pt-BR") : "";
  const n = newsText(r);
  const head = `<div class="row"><b><span>Versão ${esc(r.version)}</span>${n.title ? `<span data-i18n-skip> · ${esc(n.title)}</span>` : ""}</b><span class="muted" style="font-size:13px">${esc(d)}${folded ? " ▾" : ""}</span></div>`;
  const body = `${(n.summary || r.summary) ? `<p class="news-summary" style="margin:6px 0 2px"><b>O que muda para você:</b> <span data-i18n-skip>${esc(n.summary || r.summary)}</span></p>` : ""}
    ${newsItems(n)}`;
  // 0.35.5: versões antigas recolhidas (só o título); tocar abre a lista do que mudou
  return folded ? `<details class="card" data-k="rel:${esc(r.version)}"><summary>${head}</summary>${body}</details>`
    : `<div class="card${highlight ? " news-new" : ""}">${head}${body}</div>`;
}
const NEWS_OPEN = 3;
async function loadNews() {
  const d = await fetchNews();
  if (!d) { $("#newsList").innerHTML = `<div class="err">Não foi possível carregar as novidades.</div>`; return; }
  $("#newsList").innerHTML = d.releases.slice(0, NEWS_OPEN).map((r, i) => releaseCard(r, i === 0)).join("")
    + (d.releases.length > NEWS_OPEN ? `<h2>${esc(tf("Versões anteriores ({0})", d.releases.length - NEWS_OPEN))}</h2>`
      + d.releases.slice(NEWS_OPEN).map((r) => releaseCard(r, false, true)).join("") : "");
  await markNewsSeen();
}
/** 0.22.0: atalho fixo 🧾 no canto inferior direito; dourado enquanto houver versão não vista. */
function paintChangesFab(version, unseen) {
  if (version) $("#fabVer").textContent = `v${version}`;
  $("#fabDot").classList.toggle("hidden", !unseen);
  $("#changesFab").classList.toggle("new", !!unseen);
}
async function refreshChangesFab() {
  const d = await fetchNews();
  if (!d || !d.releases.length) return;
  const seen = await kv.get("seen_version");
  paintChangesFab(d.releases[0].version, seen !== d.releases[0].version);
  $("#newsDot").classList.toggle("hidden", seen === d.releases[0].version);  // "novo" no item 🧾 Alterações do menu
}
async function markNewsSeen() {
  const d = await fetchNews();
  if (d && d.releases.length) await kv.set("seen_version", d.releases[0].version);
  $("#newsDot").classList.add("hidden");
  paintChangesFab(d && d.releases.length ? d.releases[0].version : "", false);
}
/** Aviso no Início quando há versão nova que o usuário ainda não viu. */
async function newsNotice() {
  const d = await fetchNews();
  if (!d || !d.releases.length) return "";
  const latest = d.releases[0];
  const seen = await kv.get("seen_version");
  paintChangesFab(latest.version, seen !== latest.version);
  if (seen === latest.version) return "";
  $("#newsDot").classList.remove("hidden");
  return `<div class="card news-new" id="newsNotice">
    <div class="row"><b>🎉 Alterações da versão ${esc(latest.version)}</b><button class="link" id="newsClose" aria-label="Fechar aviso">✕</button></div>
    ${newsItems(newsText(latest))}
    <button class="link" data-page-link="news">Ver todas as versões →</button></div>`;
}
document.addEventListener("click", async (e) => {
  if (e.target.closest("#newsClose")) { $("#newsNotice").remove(); await markNewsSeen(); }
  const link = e.target.closest("[data-page-link]");
  if (link) { closeDrawer(); if (S.page !== link.dataset.pageLink) go(link.dataset.pageLink); else window.scrollTo(0, 0); }
});

/* ---------- 0.22.0: 📰 Novidades do Tibia e 💬 O que os CMs estão falando? ---------- */
// O texto das notícias vem do servidor já limpo (lista fechada de tags; imagens viram link) e fica no idioma original.
const TN_TYPE = { news: "News", ticker: "News Ticker", article: "Featured Article" };
const TN_CAT = { cipsoft: "CipSoft", community: "Community", development: "Development", support: "Support", technical: "Technical" };
const tnDate = (d) => d ? new Date(d + "T12:00:00").toLocaleDateString("pt-BR") : "";
const tnTags = (n) => `<span class="tn-tag t-${n.type}">${TN_TYPE[n.type] || esc(n.type)}</span> <span class="tn-tag">${TN_CAT[n.category] || esc(n.category)}</span>`;
const tnSource = (n) => `<a href="${esc(n.url)}" target="_blank" rel="noopener noreferrer" style="font-size:13px; color:var(--accent)">${n.translated ? "Ler o original no tibia.com ↗" : "Ler no tibia.com ↗"}</a>`
  + (n.translated ? ` <span class="hint" style="margin:0 0 0 6px">🌐 tradução automática</span>` : "");
function tnStatus(d) {
  const when = d.updated_at ? new Date(d.updated_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
  // 0.22.3: o crédito (CipSoft e TibiaData) aparece sempre, com ou sem a fonte no ar
  const credit = `<div class="hint" style="margin:0 0 10px">${when && !d.offline ? `Atualizado em ${esc(when)} · ` : ""}${TN_CREDIT}</div>`;
  return d.offline
    ? `<div class="banner bad" style="margin-bottom:10px">📴 A fonte das notícias está fora do ar ou em manutenção. Você está vendo o que já estava guardado${when ? ` (atualizado em ${esc(when)})` : ""}. As novas aparecem sozinhas quando ela voltar.</div>${credit}`
    : credit;
}
const TN_CREDIT = `conteúdo do tibia.com © CipSoft GmbH, trazido pelo <a href="https://tibiadata.com/" target="_blank" rel="noopener">TibiaData</a>`;
function tnBody(n) {
  return n.content_html != null ? `<div class="tn-body" data-i18n-skip>${n.content_html}</div>`
    : `<p class="muted">O texto desta notícia ainda não foi guardado e a fonte não respondeu agora. ${tnSource(n)}</p>`;
}
/** 0.35.5: cada notícia mostra título, data e categoria; o texto abre ao tocar (a mais nova já vem aberta). */
function tnCard(n, big = false, open = false) {
  return `<details class="card tn-card${big ? " news-new" : ""}" data-k="tn:${esc(String(n.id || n.title))}"${open ? " open" : ""}><summary>
    <div class="row" style="align-items:flex-start"><b data-i18n-skip style="font-size:${big ? 18 : 16}px">${esc(n.title)}</b><span class="muted" style="font-size:13px; white-space:nowrap">${esc(tnDate(n.date))} ▾</span></div>
    <div style="margin:4px 0 2px">${tnTags(n)}${cmLink(n)}</div></summary>${tnBody(n)}<div>${tnSource(n)}</div></details>`;
}
async function loadTnews() {
  const el = $("#tnewsBody");
  el.innerHTML = skeleton("list");
  let d;
  try { d = await api("GET", "/api/tibia/latest?lang=" + encodeURIComponent(I18N.lang)); } catch (err) { el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  if (!d.total) { el.innerHTML = `<div class="card muted">As notícias ainda estão sendo buscadas pela primeira vez. Volte em alguns minutos.</div>`; return; }
  el.innerHTML = `${tnStatus(d)}
    ${d.tickers.length ? `<h2>📢 News Ticker</h2><div class="card" style="padding:4px 14px">${d.tickers.map((t) => `<details class="tn-row" style="display:block">
      <summary class="row" style="justify-content:flex-start; gap:10px"><span class="tn-date">${esc(tnDate(t.date))}</span><span class="tn-title" data-i18n-skip>${esc(t.title)}</span></summary>
      <div class="tn-open">${tnBody(t)}</div></details>`).join("")}</div>` : ""}
    ${d.featured ? `<h2>⭐ Featured Article</h2>${tnCard(d.featured, true)}` : ""}
    <h2>📰 News</h2>${d.news.map((n, i) => tnCard(n, false, i === 0)).join("") || `<p class="muted">Nenhuma notícia nos últimos 90 dias.</p>`}
    <p class="hint">Quer ver notícias mais antigas ou pesquisar? Use a busca no arquivo logo abaixo.</p>`;
}
/* 0.36.6: 🔎 busca no arquivo de notícias (filtro igual ao News Archive do tibia.com), agora dentro de 📰 Novidades do Tibia.
   Abre com a última semana e tudo marcado. */
const isoDay = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
function archDefaults() {
  const to = new Date(), from = new Date(Date.now() - 7 * 864e5);
  $("#archFrom").value = isoDay(from); $("#archTo").value = isoDay(to); $("#archQ").value = "";
  document.querySelectorAll("#archForm input[type=checkbox]").forEach((c) => { c.checked = true; });
}
/** 0.36.6: a notícia que os CMs comentaram no fórum leva direto às falas deles. */
const cmLink = (n) => (n.cm ? ` <button class="link cm-link" type="button" data-cm-q="${esc(n.title)}">${esc(n.cm === 1 ? T("💬 Os CMs comentaram isto (1)") : tf("💬 Os CMs comentaram isto ({0})", n.cm))}</button>` : "");
async function loadArchive() {
  const el = $("#archBody");
  if (!el) return;
  const vals = (name) => [...document.querySelectorAll(`#archForm input[name=${name}]:checked`)].map((c) => c.value).join(",");
  const qs = new URLSearchParams({ from: $("#archFrom").value, to: $("#archTo").value, categories: vals("cat"), types: vals("type"),
                                   q: $("#archQ").value.trim(), lang: I18N.lang });
  el.innerHTML = skeleton("list");
  let d;
  try { d = await api("GET", "/api/tibia/archive?" + qs); } catch (err) { el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  const none = !vals("cat") || !vals("type") ? "Marque pelo menos uma categoria e um tipo." : "Nenhuma notícia com esse filtro.";
  el.innerHTML = `<div class="muted" style="margin:4px 0 6px">${d.count} ${d.count === 1 ? "resultado" : "resultados"} de ${esc(tnDate(d.from))} a ${esc(tnDate(d.to))}${d.count > d.rows.length ? ` (mostrando os ${d.rows.length} mais novos)` : ""}</div>
    ${d.rows.length ? `<div class="card" style="padding:4px 14px">${d.rows.map((n) => `<details class="tn-row" style="display:block" data-tn="${n.id}">
      <summary class="row" style="justify-content:flex-start; gap:10px; flex-wrap:wrap"><span class="tn-date">${esc(tnDate(n.date))}</span>
        <span class="tn-title" data-i18n-skip>${esc(n.title)}</span><span>${tnTags(n)}</span></summary>
      <div class="tn-open" data-tn-body="${n.id}"><span class="muted">Carregando…</span></div>${cmLink(n)}</details>`).join("")}</div>`
      : `<div class="card muted">${none}</div>`}`;
}
$("#archForm").addEventListener("submit", (e) => { e.preventDefault(); loadArchive(); });
$("#archReset").addEventListener("click", () => { archDefaults(); loadArchive(); });

/* ---------- 0.36.6: 💬 O que os CMs estão falando? (📡 Radar dos CMs) ----------
   Os posts dos Community Managers no fórum do tibia.com (o administrador cola as páginas no painel). Cada tópico junta as
   falas em ordem de conversa; cada fala tem selos de assunto; o tópico de uma notícia leva a ela; e há o resumo da semana. */
const CMR = { days: 30, q: "", topic: "", data: null, seq: 0 };
const CM_DAYS = [[7, "7d"], [30, "30d"], [90, "90d"], [365, "1 ano"]];
const CM_TOPIC = { bug: "🐞 Correção de bug", update: "⚔️ Atualização", event: "🎉 Evento", rules: "⚖️ Regras", maintenance: "🛠️ Manutenção", ticker: "📢 News Ticker" };
const CM_SEEN = "4rt3mi5.cm.seen";
const cmWhen = (iso) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const cmTitle = (t) => String(t || "").replace(/^thread:\s*/i, "") || T("Tópico sem título");
const cmPlain = (h) => { const d = document.createElement("div"); d.innerHTML = h || ""; d.querySelectorAll("blockquote").forEach((b) => b.remove()); return d.textContent.replace(/\s+/g, " ").trim(); };
/** Os posts agrupados por tópico; o tópico com a fala mais nova vem primeiro; dentro dele, em ordem de conversa. */
function cmThreads(posts) {
  const by = new Map();
  for (const p of posts) {
    const k = cmTitle(p.thread).toLowerCase();
    if (!by.has(k)) by.set(k, { title: cmTitle(p.thread), board: p.board, news: p.news, topics: p.thread_topics || [], posts: [] });
    by.get(k).posts.push(p);
  }
  return [...by.values()].map((t) => ({ ...t, posts: t.posts.sort((a, b) => a.posted_at.localeCompare(b.posted_at)),
    last: t.posts.reduce((m, p) => (p.posted_at > m ? p.posted_at : m), "") })).sort((a, b) => b.last.localeCompare(a.last));
}
function cmPostHtml(p, skip = []) {
  const tags = p.topics.filter((t) => !skip.includes(t)).map((t) => `<span class="tn-tag cm-topic">${esc(T(CM_TOPIC[t] || t))}</span>`).join(" ");
  return `<div class="cm-post">
    <div class="row cm-meta"><b data-i18n-skip>🛡️ ${esc(p.author || "CM")}</b><span class="muted">${esc(cmWhen(p.posted_at))}${p.edited_at ? ` · ${esc(T("editado"))}` : ""}</span></div>
    ${tags ? `<div style="margin:2px 0 4px">${tags}</div>` : ""}
    ${p.html != null ? `<div class="tn-body" data-i18n-skip>${p.html}</div>`
      : `<p class="muted">${esc(T("O texto deste post ainda não foi trazido para cá."))}</p>`}
    <a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" style="font-size:13px; color:var(--accent)">${esc(T("Ver no fórum do tibia.com ↗"))}</a></div>`;
}
function cmThreadCard(t, open) {
  const today = new Date().toDateString(), nToday = t.posts.filter((p) => new Date(p.posted_at).toDateString() === today).length;
  const n = t.posts.length;
  return `<details class="card cm-thread" data-k="cm:${esc(t.title)}"${open ? " open" : ""}><summary>
      <div class="row" style="align-items:flex-start"><b data-i18n-skip style="font-size:16px">${esc(t.title)}</b><span class="muted" style="font-size:13px; white-space:nowrap">${esc(cmWhen(t.last))} ▾</span></div>
      <div class="muted" style="font-size:13px; margin-top:2px"><span data-i18n-skip>${esc(t.board || "")}</span> · ${esc(n === 1 ? T("1 fala") : tf("{0} falas", n))}${nToday > 1 ? ` · <b class="gold">${esc(tf("respondeu {0} vezes hoje", nToday))}</b>` : ""}</div>
      ${t.news ? `<div style="margin-top:4px"><a href="${esc(t.news.url)}" target="_blank" rel="noopener noreferrer" class="cm-news">📰 ${esc(T("Notícia:"))} <span data-i18n-skip>${esc(t.news.title)}</span> ↗</a></div>` : ""}
    ${t.topics.length ? `<div style="margin-top:4px">${t.topics.map((x) => `<span class="tn-tag cm-topic">${esc(T(CM_TOPIC[x] || x))}</span>`).join(" ")}</div>` : ""}
    </summary>${t.posts.map((p) => cmPostHtml(p, t.topics)).join("")}</details>`;
}
/** 📋 Resumo da semana: o que os CMs disseram nos últimos 7 dias, por tópico, pronto para colar no Discord da guild. */
function cmWeekText(posts) {
  const since = Date.now() - 7 * 864e5, week = posts.filter((p) => Date.parse(p.posted_at) >= since);
  if (!week.length) return "";
  const lines = [`💬 ${T("O que os CMs falaram no fórum (últimos 7 dias)")}`, ""];
  for (const t of cmThreads(week)) {
    const topics = [...new Set([...t.topics, ...t.posts.flatMap((p) => p.topics)])].map((k) => T(CM_TOPIC[k] || k));
    const lastText = cmPlain([...t.posts].reverse().find((p) => p.html) ? [...t.posts].reverse().find((p) => p.html).html : "");
    const short = lastText.length > 160 ? lastText.slice(0, 157).trimEnd() + "…" : lastText;
    lines.push(`• ${t.title} — ${t.posts.length === 1 ? T("1 fala") : tf("{0} falas", t.posts.length)}${topics.length ? ` (${topics.join(", ")})` : ""}`);
    if (short) lines.push(`  "${short}"`);
  }
  lines.push("", "— 4rt3mi5 · artemishunt.com.br");
  return lines.join("\n");
}
function paintCms() {
  const el = $("#cmsBody"), d = CMR.data;
  if (!el || !d) return;
  const tps = (p) => [...p.topics, ...(p.thread_topics || [])];  // selo da fala ou do tópico
  const present = [...new Set(d.posts.flatMap(tps))];
  const shown = CMR.topic ? d.posts.filter((p) => tps(p).includes(CMR.topic)) : d.posts;
  const threads = cmThreads(shown);
  const week = cmWeekText(d.posts);
  const seg = `<div class="seg" role="tablist">${CM_DAYS.map(([v, l]) => `<button type="button" data-cm-days="${v}" class="${v === CMR.days ? "on" : ""}" aria-selected="${v === CMR.days}">${esc(T(l))}</button>`).join("")}</div>`;
  const chips = present.length ? `<div class="hl-chips cm-chips">${[["", T("Todos")], ...present.map((t) => [t, T(CM_TOPIC[t] || t)])].map(([v, l]) =>
    `<button type="button" data-cm-topic="${esc(v)}" class="${v === CMR.topic ? "on" : ""}">${esc(l)}</button>`).join("")}</div>` : "";
  const when = d.updated_at ? `<div class="hint" style="margin:0 0 8px">${esc(tf("Atualizado em {0}", cmWhen(d.updated_at)))} · ${esc(T("posts do fórum do tibia.com © CipSoft GmbH"))}${d.translated ? ` · 🌐 ${esc(T("tradução automática"))}` : ""}</div>` : "";
  el.innerHTML = `<form class="card cm-tools" id="cmForm">${seg}
      <input id="cmQ" type="search" maxlength="80" value="${esc(CMR.q)}" placeholder="${esc(T("Pesquisar nas falas (ex.: bug, winter update)"))}" aria-label="${esc(T("Pesquisar nas falas dos CMs"))}">
      ${chips}
      ${week ? `<button class="btn2" type="button" data-copy="${esc(week)}">📋 ${esc(T("Copiar o resumo da semana"))}</button>` : ""}</form>
    ${when}
    ${threads.length ? threads.map((t, i) => cmThreadCard(t, i === Math.max(0, threads.findIndex((x) => x.posts.some((p) => p.html))))).join("")
      : `<div class="card muted">${esc(d.total ? T("Nenhuma fala dos CMs com esse filtro.") : T("As falas dos CMs ainda não foram trazidas para cá. Volte em breve."))}</div>`}`;
}
async function loadCms(opts = {}) {
  const el = $("#cmsBody");
  if (!el) return;
  const seq = ++CMR.seq;
  if (!opts.quiet && !Keep.active()) el.innerHTML = skeleton("list");
  let d;
  try { d = await api("GET", `/api/tibia/cms?${new URLSearchParams({ days: CMR.days, q: CMR.q, lang: I18N.lang })}`); }
  catch (err) { if (seq === CMR.seq && err.status !== 401) el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  if (seq !== CMR.seq || S.page !== "cms") return;
  CMR.data = d;
  if (CMR.topic && !d.posts.some((p) => [...p.topics, ...(p.thread_topics || [])].includes(CMR.topic))) CMR.topic = "";
  paintCms();
  try { if (d.latest_id) localStorage.setItem(CM_SEEN, String(d.latest_id)); } catch {}  // viu: o aviso do Início some
}
document.addEventListener("click", (e) => {
  const days = e.target.closest("[data-cm-days]");
  if (days) { CMR.days = +days.dataset.cmDays; return loadCms({ quiet: true }); }
  const tp = e.target.closest("[data-cm-topic]");
  if (tp) { CMR.topic = tp.dataset.cmTopic; return paintCms(); }
  const q = e.target.closest("[data-cm-q]");
  if (q) { CMR.q = cmTitle(q.dataset.cmQ); CMR.topic = ""; CMR.days = 365; closeDrawer(); return S.page === "cms" ? loadCms() : go("cms"); }
});
document.addEventListener("submit", (e) => {
  if (e.target.id !== "cmForm") return;
  e.preventDefault(); CMR.q = $("#cmQ").value.trim(); loadCms({ quiet: true });
});
/** Aviso do Início: falas novas desde a última visita à tela (na 1ª vez, as dos últimos 3 dias). */
async function cmNewCount() {
  let seen = null;
  try { seen = localStorage.getItem(CM_SEEN); } catch {}
  try { return { ...(await api("GET", `/api/tibia/cms/new?after=${seen ? +seen : -1}`)), first: !seen }; } catch { return null; }
}
function cmHomeCard(c) {
  if (!c || !c.count) return "";
  return `<div class="card cm-home"><div class="row"><b>💬 ${esc(c.count === 1 ? T("1 fala nova dos CMs no fórum") : tf("{0} falas novas dos CMs no fórum", c.count))}</b>
      <span class="muted" style="font-size:13px">${esc(T(c.first ? "nos últimos 3 dias" : "desde a sua última visita"))}</span></div>
    <button class="btn2" type="button" data-page-link="cms" style="margin-top:8px">${esc(T("Ver o que os CMs disseram →"))}</button></div>`;
}
/* ---------- 0.22.1: 📅 calendário de eventos (o administrador cola do tibia.com; aqui vêm só os dados) ---------- */
const CAL_COLOR = /^(#[0-9a-f]{3,8}|white)$/i;
const calColor = (c, d) => (CAL_COLOR.test(c || "") ? c : d);
const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);  // "novembro de 2026" → "Novembro de 2026"
const calLabel = (d) => new Date(d + "T12:00:00").toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
function calRanges(days, name) {
  // dias seguidos do mesmo evento viram "11/11 – 15/11"
  const list = Object.keys(days).sort().filter((k) => days[k].some((e) => e.name === name));
  const out = [];
  for (const d of list) {
    const last = out[out.length - 1];
    const prev = last && new Date(new Date(last.to + "T12:00:00").getTime() + 864e5).toISOString().slice(0, 10);
    if (last && prev === d) last.to = d; else out.push({ from: d, to: d });
  }
  return out.map((r) => r.from === r.to ? calLabel(r.from) : `${calLabel(r.from)} – ${calLabel(r.to)}`).join(", ");
}
// 0.35.6: eventos que o tibia.com mostra só como ícone (Christmas, New Year, Anniversary Calendar); imagem oficial
const CAL_ICON = { reward: "icon-rewardevent", seasonal: "icon-seasonal" };
const calIcon = (k, cls = "cal-ic") => CAL_ICON[k]
  ? `<img class="${cls}" src="https://static.tibia.com/images/global/content/${CAL_ICON[k]}.png" alt="" loading="lazy">` : "";
function calEventRow(name, ev, extra = "") {
  return `<div class="cal-item">${ev.icon && CAL_ICON[ev.icon] ? calIcon(ev.icon, "cal-sw cal-swi") : `<span class="cal-sw" style="background:${calColor(ev.bg, "#555")}"></span>`}
    <div><b data-i18n-skip>${esc(name)}</b>${extra}<div class="muted" style="font-size:14px" data-i18n-skip>${esc(ev.description || "")}</div></div></div>`;
}
function calDayInfo(c, day) {
  const items = c.days[day] || [];
  const title = new Date(day + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" });
  return `<div class="card cal-info"><b>${esc(cap1(title))}</b>
    ${items.length ? items.map((e) => calEventRow(e.name, c.events[e.name] || e, e.star ? ` <span class="tn-tag" title="Começa ou termina no server save deste dia">⏱ server save</span>` : "")).join("")
      : `<p class="muted" style="margin:6px 0 0">Nenhum evento neste dia.</p>`}</div>`;
}
async function loadCal(month = "") {
  const el = $("#calBody");
  el.innerHTML = skeleton("list");
  let d;
  try { d = await api("GET", `/api/tibia/calendar?lang=${encodeURIComponent(I18N.lang)}` + (month ? "&month=" + encodeURIComponent(month) : "")); }
  catch (err) { el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  if (!d.calendar) { el.innerHTML = `<div class="card muted">O calendário deste mês ainda não foi publicado. Volte em breve.</div>`; return; }
  const c = d.calendar, [y, m] = d.month.split("-").map(Number);
  const first = new Date(y, m - 1, 1), start = new Date(first.getTime() - ((first.getDay() + 6) % 7) * 864e5);  // segunda-feira
  const today = isoDay(new Date());
  const lead = (first.getDay() + 6) % 7, total = Math.ceil((lead + new Date(y, m, 0).getDate()) / 7) * 7;  // semanas inteiras
  const cells = [...Array(total)].map((_, i) => isoDay(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)));
  const wd = [...Array(7)].map((_, i) => new Date(2024, 0, 1 + i).toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", ""));
  const idx = d.months.indexOf(d.month);
  const nav = (dir) => { const t = d.months[idx + dir]; return t ? `<button class="btn2" data-cal-month="${esc(t)}" aria-label="${dir < 0 ? "Mês anterior" : "Próximo mês"}">${dir < 0 ? "‹" : "›"}</button>` : `<span style="width:42px"></span>`; };
  S.cal = c;
  const sel = c.days[today] !== undefined && today.startsWith(d.month) ? today : null;
  el.innerHTML = `<div class="card">
      <div class="cal-head">${nav(-1)}<b>${esc(cap1(first.toLocaleDateString("pt-BR", { month: "long", year: "numeric" })))}</b>${nav(1)}</div>
      <div class="cal-grid">${wd.map((w) => `<div class="cal-wd">${esc(w)}</div>`).join("")}
        ${cells.map((k) => {
          const evs = c.days[k] || [], out = !k.startsWith(d.month);
          return `<button type="button" class="cal-day${out ? " out" : ""}${k === today ? " today" : ""}${k === sel ? " sel" : ""}" data-cal-day="${k}" aria-label="${esc(calLabel(k))}: ${evs.length} eventos">
            <span class="n">${Number(k.slice(8))}${[...new Set(evs.filter((e) => e.icon).map((e) => e.icon))].map((i) => calIcon(i)).join("")}</span>${evs.filter((e) => !e.icon).map((e) => `<span class="cal-ev${e.star ? " star" : ""}" style="background:${calColor(e.bg, "#555")}; color:${calColor(e.fg, "#fff")}" data-i18n-skip>${e.star ? "⏱ " : ""}${esc(e.name)}</span>`).join("")}</button>`;
        }).join("")}</div>
      <div class="hint">⏱ = o evento começa ou termina no server save daquele dia. Calendário do tibia.com © CipSoft GmbH.${d.translated ? " 🌐 Descrições com tradução automática." : ""}</div>
    </div>
    <div id="calDay">${sel ? calDayInfo(c, sel) : ""}</div>
    <h2>Eventos do mês</h2><div class="card">${Object.entries(c.events).map(([n, ev]) => calEventRow(n, ev, ` <span class="muted" style="font-size:13px">· ${esc(calRanges(c.days, n))}</span>`)).join("") || `<p class="muted">Nenhum evento.</p>`}</div>`;
}
document.addEventListener("click", (e) => {
  const nav = e.target.closest("[data-cal-month]");
  if (nav) return loadCal(nav.dataset.calMonth);
  const day = e.target.closest("[data-cal-day]");
  if (!day || !S.cal) return;
  document.querySelectorAll(".cal-day.sel").forEach((x) => x.classList.remove("sel"));
  day.classList.add("sel");
  $("#calDay").innerHTML = calDayInfo(S.cal, day.dataset.calDay);
  $("#calDay").scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "nearest" });
});
// abre o texto da notícia só quando a pessoa expande (vem do banco; se faltar, o servidor tenta buscar na hora)
document.addEventListener("toggle", async (e) => {
  const det = e.target;
  if (!det.matches || !det.matches("details[data-tn]") || !det.open || det.dataset.loaded) return;
  det.dataset.loaded = "1";
  const box = det.querySelector("[data-tn-body]");
  try { const n = await api("GET", `/api/tibia/news/${det.dataset.tn}?lang=${encodeURIComponent(I18N.lang)}`); box.innerHTML = tnBody(n) + `<div>${tnSource(n)}</div>`; }
  catch (err) { delete det.dataset.loaded; box.innerHTML = `<span class="err">${esc(err.message)}</span>`; }
}, true);

/* ---------- página inicial ---------- */
const EXPIRY_WARN_DAYS = 3;
/** Aviso de código de acesso vencendo (3 dias antes). */
function expiryNotice(streak) {
  return "";  // 0.20.0: a chave de acesso não vence mais
  const exp = (streak && streak.expires_at) || (S.me && S.me.expires_at) || S.keyExpires;  // eslint-disable-line no-unreachable
  if (!exp) return "";
  const ms = new Date(exp) - Date.now();
  if (ms > EXPIRY_WARN_DAYS * 86400000) return "";
  const days = Math.floor(ms / 86400000);
  const whenTxt = days <= 0 ? "em menos de 24 horas" : days === 1 ? "em 1 dia" : `em ${days} dias`;
  return `<div class="banner bad"><b>⏰ Seu código de acesso vence ${whenTxt}</b> (${esc(new Date(exp).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }))}).
    <div class="hint">Renove grátis por mais 7 dias no menu ☰ → <b>🔑 Renove 7 dias grátis da sua chave</b>. Depois que vence, o código e os aparelhos liberados são apagados
      (suas hunts e sessões continuam salvas). Enviar uma hunt por dia também ajuda: a cada 30 dias seguidos o código ganha +7 dias.</div></div>`;
}
/** 0.22.2: destaque do Início — a notícia mais nova do Tibia, no idioma escolhido. */
function headlineCard(h) {
  const n = h && h.news, cm = cmHomeCard(h && h.cm);  // 0.36.6: o aviso das falas novas dos CMs vem junto
  if (!n) return cm;
  return `${cm}<article class="card news-new home-news">
    <div class="row" style="align-items:flex-start"><span class="muted" style="font-size:13px">📰 Novidades do Tibia · ${esc(tnDate(n.date))}</span>${tnTags(n)}</div>
    <b data-i18n-skip style="display:block; font-size:18px; margin-top:4px">${esc(n.title)}</b>
    <div class="home-news-body">${tnBody(n)}</div>
    <div class="row" style="margin-top:6px"><button class="link" data-page-link="tnews">Ver todas as novidades →</button>${n.translated ? `<span class="hint" style="margin:0">🌐 tradução automática</span>` : ""}</div>
    <div class="hint" style="margin:4px 0 0">${TN_CREDIT}</div></article>`;
}
/* ---------- 0.29.0: 🎯 "Essa hunt serve?" (meta por hora) e 📝 recap da semana ---------- */
const GOAL = { mode: "solo", hist: [] };
function goalCard(mode, hist) {
  GOAL.mode = mode; GOAL.hist = hist;
  return `<h2>🎯 Essa hunt serve?</h2><div class="card">
    <label class="muted" for="goalIn">${mode === "party" ? "Quanto você quer ganhar por hora? (gp/h)" : "Quanto você quer ganhar por hora? (XP/h)"}</label>
    <input id="goalIn" data-goal-in inputmode="numeric" autocomplete="off" placeholder="${mode === "party" ? "1500000" : "800000"}" style="margin-top:6px">
    <div id="goalOut" class="hint" style="margin-top:8px">Digite a meta para ver quantas das suas hunts chegaram lá e quais lugares costumam render isso no seu level.</div></div>`;
}
let goalSeq = 0;
document.addEventListener("input", async (e) => {
  const inp = e.target.closest("[data-goal-in]");
  if (!inp) return;
  const out = $("#goalOut"), target = parseInt(inp.value.replace(/\D/g, ""), 10), seq = ++goalSeq;
  if (!(target > 0)) { out.textContent = I18N.t("Digite a meta para ver quantas das suas hunts chegaram lá e quais lugares costumam render isso no seu level."); return; }
  const party = GOAL.mode === "party", hist = GOAL.hist.filter((v) => v > 0);
  const hit = hist.filter((v) => v >= target).length;
  const lines = [hist.length ? tf("Você passou disso em {0} de {1} hunts.", hit, hist.length) : I18N.t("Ainda não há hunts suas para comparar.")];
  try {
    const lvl = (S.char && S.char.level) || 0;
    const qs = new URLSearchParams({ sort: party ? "gold" : "xp", mode: party ? "party" : "solo" });
    if (lvl) { qs.set("min_level", Math.max(1, lvl - 60)); qs.set("max_level", lvl + 60); }
    const r = await api("GET", "/api/places/ranking?" + qs);
    if (seq !== goalSeq) return;
    const key = party ? "gold_per_hour" : "xp_per_hour", unit = party ? "gp/h" : "XP/h";
    const ok = r.rows.filter((p) => p[key] >= target).sort((a, b) => a[key] - b[key]).slice(0, 3);
    if (ok.length) lines.push(I18N.t("Lugares do seu level que costumam render isso:"), ...ok.map((p) => `• ${p.name} · ${fmt(p[key])} ${unit}`));
    else if (r.rows.length) { const best = r.rows[0]; lines.push(tf("Nenhum lugar do seu level chega nisso ainda. O melhor é {0}, com {1}.", best.name, `${fmt(best[key])} ${unit}`)); }
  } catch (err) { if (err.status === 401) return; }
  if (seq === goalSeq) out.innerHTML = lines.map((l) => `<div data-i18n-skip>${esc(l)}</div>`).join("");
});
/** Texto da semana (últimos 7 dias) para colar no Discord/WhatsApp. */
function recapCard(mode, items) {
  const since = Date.now() - 7 * 86400000;
  const week = items.filter((x) => new Date(x.at).getTime() >= since);
  if (!week.length) return "";
  const secs = week.reduce((a, x) => a + x.secs, 0), sum = week.reduce((a, x) => a + x.value, 0);
  const best = week.reduce((a, x) => (x.perHour > a.perHour ? x : a), week[0]);
  const party = mode === "party", unit = party ? "gp" : "XP";
  const text = [tf("📅 Minha semana no Tibia · 4rt3mi5"),
    tf("🏹 {0} · {1} de hunt", party ? tf("{0} hunts em party", week.length) : tf("{0} sessões solo", week.length), dur(secs)),
    tf("💰 {0}: {1} ({2}/h)", party ? tf("Lucro") : tf("XP"), `${fmt(sum)} ${unit}`, `${fmt(secs ? Math.round(sum * 3600 / secs) : 0)} ${unit}`),
    tf("🥇 Melhor: {0} · {1}/h", best.label, `${fmt(best.perHour)} ${unit}`)].join("\n");
  return `<div class="card"><b>📝 Recap da semana</b>
    <div class="msgbox" data-i18n-skip style="white-space:pre-line">${esc(text)}</div>
    <div class="row" style="justify-content:flex-end"><button class="copy" data-copy="${esc(text)}">📋 Copiar para Discord/WhatsApp</button></div></div>`;
}
async function loadHome() {
  const el = $("#pageHome");
  if (!Keep.active()) el.innerHTML = skeleton("home");
  await ensurePlaces();  // 0.33.1: placeLink precisa saber quais hunts são da wiki
  const mode = S.mode;
  const headline = Promise.all([api("GET", `/api/tibia/headline?lang=${encodeURIComponent(I18N.lang)}`).catch(() => null), cmNewCount()])
    .then(([news, cm]) => ({ news, cm }));
  if (mode !== "party") return loadHomeSolo(el, headline);
  let data, bossData;
  try {
    [data, bossData] = await Promise.all([api("GET", `/api/hunts/${encodeURIComponent(S.nick)}`),
      api("GET", `/api/bosses/${encodeURIComponent(S.nick)}/pending`).catch(() => null)]);  // 0.36.9: acertos de boss
  } catch (err) { el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  if (S.mode !== mode || S.page !== "home") return;
  const hunts = data.hunts;
  const bp = bossPending(bossData ? bossData.hunts : []);
  setBadge("bossBadge", bp.n);
  S.homeHunts = hunts;
  const total = hunts.reduce((a, h) => a + view(h, S.nick).profit, 0);  // considera as regras de divisão
  const secs = hunts.reduce((a, h) => a + h.duration_seconds, 0);
  let toPay = 0, toGet = 0, owe = 0, oweN = 0, due = 0, dueN = 0;
  hunts.forEach((h) => {
    const v = view(h, S.nick); toPay += v.totalPay; toGet += v.totalGet;
    if (v.pendingPay) { owe += v.pendingPay; oweN++; }
    if (v.pendingGet) { due += v.pendingGet; dueN++; }
  });
  setBadge("lootBadge", oweN + dueN);
  const bossTxt = bp.pay && bp.get ? tf("Nos bosses você ainda paga {0} gp e recebe {1} gp.", fmt(bp.pay), fmt(bp.get))
    : bp.pay ? tf("Nos bosses você ainda paga {0} gp.", fmt(bp.pay)) : tf("Nos bosses você ainda recebe {0} gp.", fmt(bp.get));
  const bossLine = bp.pay || bp.get ? `<div class="${bp.pay ? "neg" : "pos"}" style="margin-top:4px">👑 ${esc(bossTxt)}</div>
    <button class="btn2" style="margin-top:8px" data-boss-pend-go type="button">👑 ${esc(T("Acertar os bosses"))}</button>` : "";
  const pendingCard = owe || due || bossLine ? `<div class="card"><b>💸 Acertos pendentes</b>
    ${owe ? `<div class="neg" style="margin-top:4px">Você ainda deve ${fmt(owe)} gp em ${oweN} ${oweN === 1 ? "lootsplit" : "lootsplits"}.</div>` : ""}
    ${due ? `<div class="pos" style="margin-top:4px">Falta receber ${fmt(due)} gp de ${dueN} ${dueN === 1 ? "lootsplit" : "lootsplits"}.</div>` : ""}
    ${bossLine}
    <div class="hint">Depois de transferir no banco, toque em "✔ Já paguei" na hunt. Quem recebe também pode marcar "✔ Recebi".</div>
    ${owe || due ? `<button class="btn2" style="margin-top:8px" data-page-link="loot" data-hl-go="pend">💸 Ir acertar agora</button>` : ""}</div>` : "";
  const [news, streak, notices, , ach, boosted] = await Promise.all([headline, api("GET", "/api/streak").catch(() => null), subsNotices(),
    refreshChangesFab().catch(() => {}), achievementsFor(S.nick), api("GET", "/api/tibia/boosted").catch(() => null)]);
  if (S.mode !== mode || S.page !== "home") return;
  const n = (v, suffix = "") => `<span data-count="${v}" data-suffix="${suffix}">${fmt(v)}${suffix}</span>`;
  // 0.35.3: primeiro o que pede ação (acertos, duplicatas), depois o boost e a última hunt; a notícia vem em seguida
  el.innerHTML = `${expiryNotice(streak)}${notices}
    ${pendingCard}
    ${dupNotice(hunts)}
    ${boostedCard(boosted)}
    <h2>👥 Última hunt em party</h2>
    ${hunts.length ? huntCard(hunts[0], S.nick, "Última hunt", true) : emptyState("home")}
    ${headlineCard(news)}
    ${achHomeCard(ach)}
    ${streak ? streakTeaser(streak) : ""}
    ${hunts.length ? `<h2>Totais</h2>
    ${sparkline(hunts.map((h) => h.profit_each_per_hour).reverse(), "Gp/h por pessoa, da mais antiga para a mais recente")}
    ${statGrid([["Hunts", n(hunts.length)], ["Lucro total", n(total, " gp"), total >= 0 ? "gold" : "neg"],
                ["Tempo de hunt", dur(secs)], ["Média por hora", n(secs ? Math.round(total * 3600 / secs) : 0, " gp")],
                ["Total transferido", n(toPay, " gp"), toPay ? "neg" : ""], ["Total recebido", n(toGet, " gp"), toGet ? "pos" : ""]])}
    ${recapCard("party", hunts.map((h) => ({ at: h.started_at, secs: h.duration_seconds, value: view(h, S.nick).profit, perHour: h.profit_each_per_hour,
      label: h.place ? h.place.name : new Date(h.started_at).toLocaleDateString("pt-BR") })))}
    ${goalCard("party", hunts.map((h) => h.profit_each_per_hour))}
    <h2>🏅 Ranking da PT</h2><div class="card" id="ptRank"></div>
    <h2>Hunts anteriores (${hunts.length - 1})</h2>
    ${hunts.length > 1 ? hunts.slice(1, 6).map((h) => historyItem(h, S.nick)).join("") : `<p class="muted">Nenhuma hunt anterior.</p>`}
    ${hunts.length > 6 ? `<button class="btn2" data-page-link="loot" style="width:100%; margin-top:4px">🔎 Ver e buscar todas as hunts</button>` : ""}
    ${gearAlertSlot()}${reportsTeaser()}` : ""}`;
  countUp(el);
  if (hunts.length) {
    renderPtRank();
    const names = [...new Set(hunts.flatMap((h) => h.players.map((p) => p.name)))];
    ensureVocations(names).then((changed) => { if (changed && S.page === "home") { renderPtRank(); paintVocations(el); } });
  }
  if (streak) celebrateRewards(streak.granted);
}
/** Início no modo Solo: notícia do Tibia e a última sessão do Hunt Session Stacker. */
async function loadHomeSolo(el, headline) {
  const [news, d, streak, notices, , ach, boosted] = await Promise.all([headline, api("GET", `/api/stacker/${encodeURIComponent(S.nick)}?period=7`).catch(() => null),
    api("GET", "/api/streak").catch(() => null), subsNotices(), refreshChangesFab().catch(() => {}), achievementsFor(S.nick),
    api("GET", "/api/tibia/boosted").catch(() => null)]);
  if (S.mode !== "solo" || S.page !== "home") return;
  if (d) S.prices = { ...S.prices, ...(d.prices || {}) };
  const last = d && d.sessions.length ? d.sessions[0] : null;
  el.innerHTML = `${expiryNotice(streak)}${notices}
    ${boostedCard(boosted)}
    <h2>🧍 Última hunt solo</h2>
    ${last ? soloItem(last) : emptyState("stack")}
    <button class="btn2" data-page-link="stack" style="width:100%; margin-top:4px">📈 Abrir o Hunt Session Stacker</button>
    ${headlineCard(news)}
    ${achHomeCard(ach)}
    ${d && d.sessions.length ? `<h2>Totais do dia ${d.day ? dayLabel(d.day) : ""}</h2>${sparkline(d.sessions.map((s) => s.xp || 0).reverse(), "XP de cada sessão, da mais antiga para a mais recente")}${soloStats(d.day_totals)}` : ""}
    ${d && d.sessions.length ? recapCard("solo", d.sessions.filter((s) => s.xp && s.duration_seconds).map((s) => ({ at: s.started_at, secs: s.duration_seconds, value: s.xp,
      perHour: Math.round(s.xp * 3600 / s.duration_seconds), label: new Date(s.started_at).toLocaleDateString("pt-BR") }))) : ""}
    ${goalCard("solo", d ? d.sessions.filter((s) => s.xp && s.duration_seconds).map((s) => Math.round(s.xp * 3600 / s.duration_seconds)) : [])}
    ${streak ? streakTeaser(streak) : ""}
    ${gearAlertSlot()}${reportsTeaser()}`;
  countUp(el);
  if (streak) celebrateRewards(streak.granted);
}

/* ---------- 📤 rascunhos sem internet: guarda o envio e manda sozinho quando a conexão voltar ---------- */
const DRAFT_LABEL = { "/api/lootsplit": "Lootsplit", "/api/stacker": "Sessão do Stacker",
                      "/api/bosses/session": "Sessão de boss", "/api/bosses/lootsplit": "Lootsplit de boss" };
async function loadDrafts() { try { return JSON.parse((await kv.get("drafts")) || "[]"); } catch { return []; } }
async function saveDrafts(list) { await kv.set("drafts", list.length ? JSON.stringify(list) : null); }
/** Envio que falhou por falta de conexão: guarda (sem repetir) e avisa. */
async function queueDraft(path, body, errEl) {
  const list = await loadDrafts();
  if (!list.some((d) => d.path === path && d.body.raw_text === body.raw_text)) list.push({ path, body, saved_at: new Date().toISOString() });
  await saveDrafts(list.slice(-20));
  if (errEl) errEl.innerHTML = `<span style="color:var(--gold)">📤 Sem conexão: guardei o texto como rascunho e envio sozinho quando a internet voltar.</span>`;
}
let flushingDrafts = false;
async function flushDrafts() {
  if (flushingDrafts || !S.key || !S.token || S.offline) return;
  flushingDrafts = true;
  const done = [];
  try {
    let list = await loadDrafts();
    while (list.length) {
      const d = list[0];
      try { const r = await api("POST", d.path, d.body); done.push({ d, ok: true, created: r.created }); }
      catch (err) {
        if (err.status === 0 || err.status === 401 || err.status === 429) break;  // tenta de novo depois
        done.push({ d, ok: false, msg: err.message });                            // erro do texto: não adianta repetir
      }
      list.shift();
      await saveDrafts(list);
    }
  } finally { flushingDrafts = false; }
  if (!done.length) return;
  const sheet = $("#sheet");
  sheet.innerHTML = `<b>📤 Rascunhos enviados</b>
    ${done.map((x) => `<div class="muted" style="font-size:14px; margin-top:4px">${x.ok ? "✔" : "✖"} ${esc(DRAFT_LABEL[x.d.path] || "Envio")}
      de ${esc(new Date(x.d.saved_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }))}
      (${esc(x.d.body.nickname || "")})${x.ok ? (x.created ? "" : " · já estava salvo") : ": " + esc(x.msg)}</div>`).join("")}
    <div class="actions"><button class="btn2" data-paste-cancel>Ok</button></div>`;
  sheet.classList.remove("hidden");
  if (S.page === "home") loadHome(); else if (S.page === "stack") loadStack(); else if (S.page === "boss") loadBoss({ quiet: true });
}
window.addEventListener("online", () => setTimeout(flushDrafts, 2000));

/* ---------- lootsplit ---------- */
// 0.22.0: primeiro o que importa (quem paga quem, pronto para copiar), depois o texto para quem não tem o app,
// e só então o próximo passo de acordo com o tipo de player.
function quickTransfers(h) {
  if (!h.transfers.length) return `<div class="card quick"><b>💸 Transferências</b><p class="muted" style="margin:4px 0 0">Ninguém precisa transferir: todos ficaram com ${fmt(h.profit_each)} gp.</p>
    <div class="row" style="margin-top:8px">${shareMenuButton(h)}</div></div>`;
  const all = h.transfers.map((t) => `${t.payer}: ${t.command}`).join("\n");
  return `<div class="card quick"><div class="row"><b>💸 Quem transfere para quem</b><button class="copy" data-copy="${esc(all)}">Copiar todas</button></div>
    ${h.transfers.map((t) => `<div class="tx"><div class="row"><span><b class="${isMine(t.payer) ? "gold" : ""}">${vdot(t.payer)}${esc(t.payer)}</b> → <b class="${isMine(t.receiver) ? "gold" : ""}">${esc(t.receiver)}</b></span><b class="gold">${fmt(t.amount)} gp</b></div>
      <div class="row"><code>${esc(t.command)}</code><button class="copy" data-copy="${esc(t.command)}">Copiar</button></div></div>`).join("")}
    <div class="hint">Cada um que paga digita o comando no banco do Tibia (NPC banker). Cada um fica com ${fmt(h.profit_each)} gp.</div>
    <div class="row" style="margin-top:8px">${shareMenuButton(h)}</div></div>`;
}
/** Resumo do lootsplit para colar no Discord ou no WhatsApp (texto simples, sem depender do app). */
function splitSummary(h) {
  // 0.34.2: o texto vai copiado para fora da tela: cada frase já sai no idioma escolhido
  const lines = [`${h.kind === "boss" ? T("👑 Lootsplit de bosses") : "🏹 Lootsplit"}${h.place ? " · " + h.place.name : ""}`,
    tf("⏱️ {0} · {1} jogadores", dur(h.duration_seconds), h.players_count),
    tf("💰 Cada um: {0} gp ({1} gp/h)", fmt(h.profit_each), fmt(h.profit_each_per_hour)), ""];
  if (h.transfers.length) lines.push(T("💸 Quem transfere para quem:"), ...h.transfers.map((t) => `• ${t.payer} → ${t.receiver}: ${fmt(t.amount)} gp`));
  else lines.push(T("✅ Ninguém precisa transferir."));
  return lines.join("\n");
}
/** Texto pronto para mandar no chat do jogo para quem paga e não tem o app. */
function payerMessage(h, name) {
  // 0.23.0: a mensagem vai copiada para o chat do Tibia: já sai no idioma escolhido (frase inteira, valores no lugar)
  // 0.29.0: o nome da pessoa também aparece na frase ("Hilay precisa transferir…"), e quem só recebe tem a sua versão
  const sep = I18N.lang === "pt-BR" ? " e " : "; ";
  const pays = h.transfers.filter((t) => t.payer === name), gets = h.transfers.filter((t) => t.receiver === name);
  const payTxt = pays.map((t) => tf("{0} gp para {1} ({2})", fmt(t.amount), t.receiver, t.command)).join(sep);
  const getTxt = gets.map((t) => tf("{0} gp de {1}", fmt(t.amount), t.payer)).join(sep);
  if (pays.length) {
    const base = tf("{0}, lootsplit da hunt: cada um ficou com {1} gp. {0} precisa transferir {2}.", name, fmt(h.profit_each), payTxt);
    return gets.length ? base + " " + tf("{0} também vai receber {1}.", name, getTxt) : base;
  }
  return tf("{0}, lootsplit da hunt: cada um ficou com {1} gp. {0} vai receber {2}.", name, fmt(h.profit_each), getTxt);
}
/** Frase com valores no idioma escolhido: traduz o modelo ("… {0} …") e depois põe os valores. */
function tf(template, ...vals) {
  return I18N.t(template).replace(/\{(\d+)\}/g, (m, i) => (vals[+i] === undefined ? m : String(vals[+i])));
}
function partyMessages(h) {
  // 0.29.0: quem paga e também quem só recebe (cada um com a sua mensagem)
  const payers = [...new Set(h.transfers.flatMap((t) => [t.payer, t.receiver]))].filter((p) => !isMine(p));
  if (!payers.length) return "";
  const all = payers.map((p) => payerMessage(h, p)).join("\n");
  return `<div class="card"><div class="row"><b>💬 Mensagem para quem não tem o app</b>${payers.length > 1 ? `<button class="copy" data-copy="${esc(all)}">Copiar todas</button>` : ""}</div>
    <p class="muted" style="margin:2px 0 0; font-size:14px">Copie e mande no chat do Tibia para a pessoa saber quanto pagar ou receber.</p>
    ${payers.map((p) => { const m = payerMessage(h, p); return `<div class="msgbox">${esc(m)}</div>
      <div class="row" style="justify-content:flex-end"><button class="copy" data-copy="${esc(m)}">Copiar mensagem para ${esc(p)}</button></div>`; }).join("")}</div>`;
}
/** 0.36.0: depois de colar, o lootsplit aparece uma vez só: só o aviso fica aqui em cima, e a hunt é o cartão dela na
 *  lista logo abaixo, já aberto e no topo. 0.38.1: no cartão vem primeiro o acerto (quem transfere para quem) e logo
 *  depois o quadro "📎 Complete a sua parte" — sem a sequência de perguntas em janelas que escondia o acerto. */
function renderLoot(h) {
  S.lastLoot = h.id;
  S.lastHunts = [h];
  const el = $("#lootResult");
  el.innerHTML = S.lootBanner ? `<div class="banner ok"><div>${esc(S.lootBanner)}</div>${S.lootNote ? `<div class="hint">🔁 ${esc(S.lootNote)}</div>` : ""}</div>` : "";
  Object.assign(HL, { filter: "all", q: "", shown: Math.max(HL.shown || 0, HL_STEP), pin: h.id, openId: h.id });
  const s = $("#huntSearch"); if (s) s.value = "";
}
$("#lootBtn").addEventListener("click", async () => {
  const raw = $("#lootText").value.trim();
  if (!raw) return;
  const btn = $("#lootBtn"); btn.disabled = true; $("#lootErr").textContent = ""; $("#lootResult").innerHTML = "";
  try {
    const r = await api("POST", "/api/lootsplit", { raw_text: raw, nickname: S.nick });
    S.lootBanner = r.for_owner ? `Salvo para ${r.saved_as} (o dono do personagem), marcado como jogado por você ✔`
      : r.created ? "Lootsplit salvo ✔ Todos da PT já podem ver no app." : "Esse lootsplit já estava salvo ✔";
    S.lootNote = "";
    // 0.31.0: a sessão já tinha sido enviada por outro membro: não duplica, e quem enviou depois só completa o que é seu
    if (r.same && !r.created && !isMine(r.same.by)) {
      S.lootBanner = r.same.kind === "updated"
        ? tf("Essa sessão já tinha sido enviada por {0}. Atualizei com a sua versão, que estava mais completa ✔", r.same.by)
        : tf("Essa sessão já tinha sido enviada por {0}. Você já está nela ✔ Falta só o seu Hunt Analyser e o seu Input Analyser, logo abaixo.", r.same.by);
    }
    if (r.switched_from) {  // 0.23.0: salvo no personagem seu que estava na PT
      await switchActiveChar(r.saved_as);
      S.lootNote = `Salvo em ${r.saved_as}, que estava na PT (você estava em ${r.switched_from}).`;
    }
    renderLoot(r.hunt);
    S.lastHunts = [r.hunt];
    Keep.drop();
    $("#lootResult").scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "start" });  // direto para quem paga quem
    ensureVocations(r.hunt.players.map((p) => p.name)).then((c) => c && paintVocations($("#lootResult")));
    $("#lootText").value = "";
    celebrateRewards(r.rewards);
    if (r.created) checkAchievements();
    S.lootFormOpen = false;
    loadLootList();
    // 0.20.0: no lootsplit o que importa primeiro é quem paga quem. Nada de perguntas aqui: o local da hunt,
    // a sessão e o Input Analyser ficam como opções no próprio card, para preencher depois.
    S.lastLoot = r.hunt.id;
  } catch (err) {
    if (err.status === 0) {
      await queueDraft("/api/lootsplit", { raw_text: raw, nickname: S.nick }, $("#lootErr"));
      $("#lootText").value = "";
    } else if (err.status === 403) {
      // mostra o cálculo mesmo assim, mas sem salvar
      const preview = await api("POST", "/api/lootsplit/preview", { raw_text: raw, nickname: S.nick }).catch(() => null);
      $("#lootResult").innerHTML = `<div class="banner bad"><b>${esc(err.message)}</b><div class="hint">${esc(err.hint || "")}</div>
        <div class="hint">Cálculo abaixo apenas para conferência (não foi salvo).</div></div>` + (preview ? huntCard(preview, S.nick, "Prévia", true) : "");
    } else if (err.status !== 401) {
      $("#lootErr").textContent = err.message;
    }
  } finally { btn.disabled = false; }
});

/* ---------- 📚 Minhas hunts em party: busca, filtros, meses e "mostrar mais" (0.31.0) ---------- */
const HL = { all: [], filter: "all", q: "", shown: 12, pin: 0 };
const HL_STEP = 12;
const HL_FILTERS = [["all", "Todas"], ["pend", "⏳ A acertar"], ["noplace", "📍 Sem local"], ["dups", "👯 Duplicadas"]];
function dupPairs(hunts) { return hunts.filter((h) => (h.similar || []).some((s) => s.id > h.id)).length; }
/** Aviso no Início e na lista quando existem lootsplits que parecem ser a mesma sessão. */
function dupNotice(hunts) {
  const byId = new Map(hunts.map((h) => [h.id, h]));
  const pairs = [];
  hunts.forEach((h) => (h.similar || []).forEach((s) => { if (s.id > h.id && byId.has(s.id)) pairs.push([h, byId.get(s.id)]); }));
  if (!pairs.length) return "";
  const n = pairs.length;
  const line = (h) => `<div class="row" style="font-size:14px"><span data-i18n-skip>${esc(when(h.started_at))} · ${dur(h.duration_seconds)} · ${kk(h.balance)} gp</span>
    <span class="muted" data-i18n-skip>${esc(h.submitted_by || "")}</span></div>`;
  // 0.31.1: o "Unir as duas" fica no próprio aviso, sem precisar abrir nenhuma hunt
  return `<div class="banner bad"><b>${tf(n === 1 ? "👯 {0} possível duplicata entre as suas hunts." : "👯 {0} possíveis duplicatas entre as suas hunts.", n)}</b>
    <div class="hint">A mesma sessão da PT foi enviada por mais de uma pessoa. Una as duas para ficar só a mais completa.</div>
    ${pairs.map(([a, b]) => `<div class="card" style="margin:8px 0 0">${line(a)}${line(b)}
      <div class="row" style="justify-content:flex-start; margin-top:8px"><button class="btn2" data-merge="${a.id}:${b.id}">Unir as duas</button></div></div>`).join("")}</div>`;
}
function hlHaystack(h) {
  const d = new Date(h.started_at);
  return plain([when(h.started_at), d.toLocaleDateString("pt-BR"), d.toLocaleDateString("pt-BR", { weekday: "long", month: "long" }),
    h.place ? h.place.name : "sem local", (h.players || []).map((p) => p.name).join(" "), h.submitted_by || ""].join(" "));
}
function hlMatch(h) {
  if (h.id === HL.pin) return true;
  const v = view(h, S.nick);
  if (HL.filter === "pend" && !(v.pendingPay || v.pendingGet)) return false;
  if (HL.filter === "noplace" && h.place) return false;
  if (HL.filter === "dups" && !(h.similar || []).length) return false;
  const words = plain(HL.q).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = h._hay || (h._hay = hlHaystack(h));
  return words.every((w) => hay.includes(w));
}
function paintHuntList() {
  const rows = $("#hlRows"), chips = $("#hlChips");
  if (!rows) return;
  const count = (f) => { const keep = HL.filter; HL.filter = f; const n = HL.all.filter((h) => hlMatch(h)).length; HL.filter = keep; return n; };
  chips.innerHTML = HL_FILTERS.map(([k, t]) => {
    const n = count(k);
    return k !== "all" && !n && HL.filter !== k ? "" : `<button type="button" data-hl-filter="${k}" class="${HL.filter === k ? "on" : ""}">${t} <span class="muted">${n}</span></button>`;
  }).join("");
  const list = HL.all.filter(hlMatch);
  const focus = HL.openId ? list.findIndex((h) => h.id === HL.openId) : -1;
  if (focus > 0) list.unshift(...list.splice(focus, 1));  // 0.36.0: a hunt que acabou de ser enviada fica no topo
  if (!list.length) {
    rows.innerHTML = `<p class="muted">${HL.q || HL.filter !== "all" ? "Nenhuma hunt com esse filtro. Limpe a busca ou escolha “Todas”." : "Nenhuma hunt ainda."}</p>`;
    return;
  }
  const shown = list.slice(0, HL.shown);
  let month = "", html = "";
  for (const h of shown) {
    let m = new Date(h.started_at).toLocaleDateString(I18N.locale, { month: "long", year: "numeric" });
    m = m.charAt(0).toUpperCase() + m.slice(1);
    if (m !== month) { month = m; html += `<div class="hl-month" data-i18n-skip>${esc(m)}</div>`; }
    html += historyItem(h, S.nick);
  }
  if (list.length > shown.length) html += `<button class="btn2" data-hl-more style="width:100%; margin-top:6px">${tf("Mostrar mais ({0})", list.length - shown.length)}</button>`;
  rows.innerHTML = html;
  paintVocations(rows);
  if (HL.openId) {  // aberta logo depois de colar (sem rolar a tela: quem rola é o envio)
    const d = rows.querySelector(`details[data-hid="${HL.openId}"]`);
    if (d) d.open = true;
  }
  if (HL.openFirst) {  // vindo de um aviso: já abre a hunt para tratar e leva a tela até ela
    HL.openFirst = false;
    const first = rows.querySelector("details");
    Keep.drop();
    if (first) { first.open = true; setTimeout(() => first.scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "start" }), 150); }
  }
}
/** 0.35.3: topo do Lootsplit — o campo de colar só aparece direto sem hunts salvas (ou quando a pessoa pede),
 *  e o que você ainda paga ou recebe fica acima da lista, com atalho para o filtro "A acertar". */
function paintLootTop(hunts) {
  const open = S.lootFormOpen || !hunts.length || !!$("#lootText").value.trim();
  $("#lootForm").classList.toggle("hidden", !open);
  $("#lootNew").classList.toggle("hidden", open);
  const vs = hunts.map((h) => view(h, S.nick));
  const pay = vs.reduce((a, v) => a + v.pendingPay, 0), get = vs.reduce((a, v) => a + v.pendingGet, 0);
  $("#lootPending").innerHTML = pay || get ? `<div class="card"><b>💸 Acertos pendentes</b>
      <div class="boss-pending">${pay ? `<span class="neg">${esc(tf("⏳ Você ainda paga {0} gp", fmt(pay)))}</span>` : ""}${get ? `<span class="pos">${esc(tf("⏳ Você ainda recebe {0} gp", fmt(get)))}</span>` : ""}</div>
      <button class="btn2" style="margin-top:8px" data-loot-pend>Ver as hunts a acertar</button></div>` : "";
}
$("#lootNew").addEventListener("click", () => {
  S.lootFormOpen = true;
  $("#lootForm").classList.remove("hidden");
  $("#lootNew").classList.add("hidden");
  $("#lootText").focus();
});
document.addEventListener("click", (e) => {
  if (!e.target.closest("[data-loot-pend]")) return;
  Object.assign(HL, { filter: "pend", q: "", shown: HL_STEP, pin: 0, openFirst: true });
  const s = $("#huntSearch"); if (s) s.value = "";
  paintHuntList();
});
async function loadLootList() {
  if (inHistory()) return loadHistory({ quiet: true });
  const el = $("#huntList");
  if (!el || !S.nick) return;
  await ensurePlaces();  // 0.33.1: placeLink precisa saber quais hunts são da wiki
  let d;
  try { d = await api("GET", `/api/hunts/${encodeURIComponent(S.nick)}`); }
  catch (err) { if (err.status !== 401) el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  HL.all = d.hunts;
  S.homeHunts = d.hunts;
  paintLootTop(d.hunts);
  if (HL.filter === "dups" && !dupPairs(HL.all)) HL.filter = "all";  // acabaram as duplicadas: volta para a lista inteira
  if (!HL.all.length) { el.innerHTML = ""; return; }
  const typing = document.activeElement && document.activeElement.id === "huntSearch";
  if (!$("#huntSearch")) {
    el.innerHTML = `<h2>📚 Minhas hunts em party</h2>
      <div class="hl-tools"><input id="huntSearch" type="search" autocomplete="off" spellcheck="false" aria-label="Buscar hunts"
        placeholder="Buscar por data, local ou jogador" value="${esc(HL.q)}"><div class="hl-chips" id="hlChips"></div></div>
      <div id="hlRows"></div>`;
  }
  const top = el.querySelector("[data-hl-top]");
  if (top) top.remove();
  if (dupPairs(HL.all)) el.querySelector("h2").insertAdjacentHTML("afterend", `<div data-hl-top>${dupNotice(HL.all)}</div>`);
  paintHuntList();
  if (typing) $("#huntSearch").focus();
}
document.addEventListener("input", (e) => {
  if (e.target.id !== "huntSearch") return;
  HL.q = e.target.value; HL.shown = HL_STEP; HL.pin = 0; paintHuntList();
});
document.addEventListener("click", async (e) => {
  const f = e.target.closest("[data-hl-filter]");
  if (f) { HL.filter = f.dataset.hlFilter; HL.shown = HL_STEP; HL.pin = 0; HL.openId = 0; return paintHuntList(); }
  if (e.target.closest("[data-hl-more]")) { HL.shown += HL_STEP; return paintHuntList(); }
  const go = e.target.closest("[data-hl-go]");
  if (go) { HL.filter = go.dataset.hlGo; HL.shown = HL_STEP; HL.q = ""; HL.openFirst = true; return; }  // a navegação (data-page-link) abre a lista já filtrada, com a primeira hunt aberta
  const m = e.target.closest("[data-merge]");
  if (!m) return;
  e.preventDefault();
  if (!confirm(tf("Unir as duas? Fica só a mais completa e nada do que já foi salvo se perde."))) return;
  const [a, b] = m.dataset.merge.split(":");
  m.disabled = true;
  try {
    await api("POST", `/api/hunt/${a}/merge`, { other_id: +b });
    if (S.page === "loot") { $("#lootResult").innerHTML = `<div class="banner ok">Hunts unidas ✔ Ficou só a mais completa.</div>`; loadLootList(); }
    else loadHome();
  } catch (err) { if (err.status !== 401) alert(err.message); m.disabled = false; }
});

/* ---------- 0.33.3: 📜 Minhas hunts e 💀 Meus bosses (só os personagens da conta) ---------- */
const HIST = {
  myhunts: { title: "📜 Minhas hunts", types: [["all", "Todas"], ["solo", "Solo"], ["party", "Party"]], search: "Buscar por data, hunt ou jogador" },
  mybosses: { title: "💀 Meus bosses", types: [["all", "Todos"], ["solo", "Solo"], ["party", "Party"]], search: "Buscar por data, boss ou jogador" },
};
const HI_STEP = 30;
const HI = { page: "", nick: "", type: "all", q: "", shown: HI_STEP, items: [], seq: 0 };
const inHistory = () => !!HIST[S.page];
const myChars = () => ((S.me && S.me.chars) || []).map((c) => c.name);
const hiText = (...parts) => parts.flat().filter(Boolean).join(" ").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const hiDate = (at) => brData(String(at).slice(0, 10));

async function huntHistory(nick) {
  const [st, lo] = await Promise.all([api("GET", `/api/stacker/${encodeURIComponent(nick)}?period=7&source=all`),
    api("GET", `/api/hunts/${encodeURIComponent(nick)}?everything=true`)]);
  S.prices = { ...S.prices, ...(st.prices || {}) };
  const mine = new Map(st.sessions.filter((s) => s.source === "party" && s.hunt_id).map((s) => [s.hunt_id, s]));
  const splits = lo.hunts.map((h) => {
    const own = mine.get(h.id);
    mine.delete(h.id);
    return { key: `h${h.id}`, at: h.started_at, type: "party",
      text: hiText(hiDate(h.started_at), h.place && h.place.name, h.players.map((p) => p.name)),
      html: () => historyItem(h, nick, own) };  // 0.36.7: o seu Hunt Analyser vai dentro do card da hunt (antes vinha num card solto embaixo)
  });
  const sessions = [...st.sessions.filter((s) => s.source !== "party"), ...mine.values()].map((s) => ({
    key: `s${s.id}`, at: s.started_at, type: s.source === "party" ? "party" : "solo",
    text: hiText(hiDate(s.started_at), s.place && s.place.name),
    html: () => soloItem(s) }));
  return [...splits, ...sessions];
}
async function bossHistory(nick) {
  const d = await api("GET", `/api/bosses/${encodeURIComponent(nick)}`);
  S.prices = { ...S.prices, ...(d.prices || {}) };
  S.boss = d;  // o cofre e a taxa do Market usam estes dados
  const byHunt = new Map(d.hunts.map((h) => [h.id, []]));
  const alone = [];
  d.sessions.forEach((s) => (byHunt.has(s.boss_hunt_id) ? byHunt.get(s.boss_hunt_id) : alone).push(s));
  const names = (list) => list.flatMap((s) => (s.bosses || []).map((b) => b.name));
  const splits = d.hunts.map((h) => {
    const own = byHunt.get(h.id);
    return { key: `bh${h.id}`, at: h.started_at, type: "party",
      text: hiText(hiDate(h.started_at), names(own), h.rotation && h.rotation.name, h.players.map((p) => p.name)),
      html: () => bossHuntItem(h, own) };  // 0.35.2: a sua sessão e os bosses já vão dentro do cartão
  });
  const sessions = alone.map((s) => ({ key: `bs${s.id}`, at: s.started_at, type: s.mode === "party" ? "party" : "solo",
    text: hiText(hiDate(s.started_at), names([s]), s.rotation && s.rotation.name), html: () => bossSessionItem(s) }));
  return [...splits, ...sessions];
}
async function loadHistory(opts = {}) {
  const page = S.page, cfg = HIST[page], root = $("#historyResult");
  if (!cfg || !root) return;
  $("#historyTitle").textContent = T(cfg.title);
  const chars = myChars();
  if (!chars.length) { root.innerHTML = `<p class="muted">${esc(T("Nenhum personagem verificado nesta conta."))}</p>`; return; }
  const mine = chars.find((c) => c.toLowerCase() === String(S.nick).toLowerCase());
  if (!mine) await switchActiveChar((S.me && S.me.main_char) || chars[0]);  // aqui só os personagens da conta
  const nick = S.nick, seq = ++HI.seq;
  if (HI.page !== page || HI.nick !== nick) Object.assign(HI, { page, nick, type: "all", q: "", shown: HI_STEP });
  if (!opts.quiet && !Keep.active()) root.innerHTML = skeleton("stack");
  let items;
  try {
    await ensurePlaces();
    items = page === "myhunts" ? await huntHistory(nick) : await bossHistory(nick);
    if (isHardcore()) { try { G.data = await api("GET", gearUrl()); } catch {} }
  } catch (err) { if (err.status !== 401 && seq === HI.seq) root.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  if (seq !== HI.seq || S.page !== page) return;
  HI.items = items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const open = openKeys();
  root.innerHTML = `<label class="rep-place">👤 <span class="muted">${esc(T("Personagem"))}</span>
      <select id="hiChar">${chars.map((c) => `<option value="${esc(c)}"${c.toLowerCase() === nick.toLowerCase() ? " selected" : ""} data-i18n-skip>${esc(c)}</option>`).join("")}</select></label>
    <input id="hiSearch" class="hi-search" type="search" autocomplete="off" spellcheck="false" aria-label="${esc(T(cfg.search))}" placeholder="${esc(T(cfg.search))}" value="${esc(HI.q)}">
    <div class="seg" role="tablist" id="hiTypes"></div><div id="hiRows"></div>`;
  paintHistory(open);
}
/* o que estava aberto continua aberto depois de uma mudança */
const hiDetailKey = (d) => `${d.closest("[data-hi]").dataset.hi}:${[...d.closest("[data-hi]").querySelectorAll("details")].indexOf(d)}`;
const openKeys = () => new Set([...document.querySelectorAll("#hiRows details[open]")].map(hiDetailKey));
function paintHistory(open = openKeys()) {
  const rows = $("#hiRows"), cfg = HIST[HI.page];
  if (!rows || !cfg) return;
  $("#hiTypes").innerHTML = cfg.types.map(([k, label]) => `<button type="button" role="tab" data-hi-type="${k}" aria-selected="${k === HI.type}" class="${k === HI.type ? "on" : ""}">${esc(tf("{0} ({1})", T(label), HI.items.filter((i) => k === "all" || i.type === k).length))}</button>`).join("");
  const q = hiText(HI.q);
  const found = HI.items.filter((i) => (HI.type === "all" || i.type === HI.type) && (!q || i.text.includes(q)));
  let month = "";
  rows.innerHTML = found.slice(0, HI.shown).map((i) => {
    const m = String(i.at).slice(0, 7);
    const head = m === month ? "" : `<h2 class="hi-month">${esc(new Date(`${m}-15T12:00:00`).toLocaleDateString(I18N.lang, { month: "long", year: "numeric" }))} · ${found.filter((x) => String(x.at).startsWith(m)).length}</h2>`;
    month = m;
    return `${head}<div data-hi="${i.key}">${i.html()}</div>`;
  }).join("") || `<p class="muted">${esc(T(HI.items.length ? "Nada encontrado com esse filtro." : "Nada enviado ainda com este personagem."))}</p>`;
  if (found.length > HI.shown) rows.insertAdjacentHTML("beforeend", `<button class="btn2" type="button" data-hi-more style="width:100%">${esc(tf("Mostrar mais ({0} restantes)", found.length - HI.shown))}</button>`);
  rows.querySelectorAll("details").forEach((d) => { if (open.has(hiDetailKey(d))) d.open = true; });
  const players = [...rows.querySelectorAll("[data-hi]")].length;
  if (players) { paintVocations(rows); countUp(rows); }
}
document.addEventListener("input", (e) => { if (e.target.id === "hiSearch") { HI.q = e.target.value; HI.shown = HI_STEP; paintHistory(); } });
document.addEventListener("change", async (e) => {
  if (e.target.id !== "hiChar") return;
  await switchActiveChar(e.target.value);
  loadHistory();
});
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-hi-type]");
  if (t) { HI.type = t.dataset.hiType; HI.shown = HI_STEP; paintHistory(); return; }
  if (e.target.closest("[data-hi-more]")) { HI.shown += HI_STEP; paintHistory(); }
});

/* ---------- 0.36.0: 🔁 Meus substitutos (cadastro + dashboard) ---------- */
// 0.38.1: view = "all" | "main" | "subs" | nome de um substituto (cada personagem com os seus números, sem misturar)
const MS = { days: 0, view: "all", data: null };
const MS_DAYS = [[0, "Tudo"], [1, "Hoje"], [7, "7d"], [15, "15d"], [30, "30d"], [90, "90d"], [360, "360d"]];
const msH = (s) => hrs((s || 0) / 3600);
async function loadMySubs(opts = {}) {
  const el = $("#mySubsResult");
  if (!el) return;
  if (!opts.quiet && !Keep.active()) el.innerHTML = skeleton("stack");
  let d;
  try { d = await api("GET", `/api/mysubs?days=${MS.days}`); }
  catch (err) { if (err.status !== 401) el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  if (S.page !== "mysubs") return;
  MS.data = d;
  if (!["all", "main", "subs"].includes(MS.view) && !d.subs.some((s) => s.name === MS.view)) MS.view = "all";
  el.innerHTML = msManage(d) + (d.subs.length ? msDashboard(d) : "");
  countUp(el);
}
function msManage(d) {
  const alts = d.chars.filter((c) => !c.main);
  const rows = alts.map((c) => `<label class="check-row ms-char"><input type="checkbox" data-ms-toggle="${esc(c.name)}"${c.sub ? " checked" : ""}>
      <b data-i18n-skip>${esc(c.name)}</b> <span class="muted">${c.sub ? esc(T("🔁 substituto")) : ""}</span></label>`).join("");
  return `<details class="card" data-k="ms:manage"${d.subs.length ? "" : " open"}><summary class="row"><b data-i18n-skip>${esc(tf("⚙️ Personagens substitutos ({0})", d.subs.length))}</b><span class="muted">▾</span></summary>
    <p class="hint" data-i18n-skip>${esc(tf("Main: {0} (não pode ser substituto). Para incluir outro personagem, vincule em 👤 Meus personagens.", d.main || "—"))}</p>
    ${alts.length ? `<div class="ms-chars">${rows}</div>` : `<p class="muted">${esc(T("Esta conta só tem o main. Vincule outro personagem em 👤 Meus personagens."))}</p>
      <button class="btn2" data-page-link="chars" type="button">👤 Meus personagens</button>`}
    <div class="err" id="msErr"></div></details>`;
}
function msNet(s, hard) {
  if (!hard) return "";
  if (!s.hunts) return "";
  if (!s.missing_set) return "";
  const part = s.with_set ? ` <span class="muted">(${esc(tf("líquido est. {0} em {1} de {2} hunts", kk(s.net), s.with_set, s.hunts))})</span>` : "";
  const opts = s.sets.map((x) => `<option value="${x.id}" data-i18n-skip>${esc(x.name)}</option>`).join("");
  return `${part}<div class="ms-set">${s.sets.length
    ? `<select data-ms-set-sel="${esc(s.name)}" aria-label="${esc(T("Set usado"))}">${opts}</select>
       <button class="btn2" type="button" data-ms-set="${esc(s.name)}">${esc(tf("⚔️ Usar nas {0} hunts sem set", s.missing_set))}</button>`
    : `<button class="btn2" type="button" data-ms-newset="${esc(s.name)}">⚔️ ${esc(T("Cadastrar o set deste personagem"))}</button>`}</div>`;
}
function msNumbers(s, hard) {
  const raw = s.raw_xp ? ` <span class="muted">(raw ${kk(s.raw_xp)})</span>` : "";
  const effRaw = s.raw_effective != null ? ` <span class="muted">(raw ${kk(s.raw_effective)})</span>` : "";
  return statGrid([
    [T("Horas caçadas"), `${msH(s.seconds)}${s.estimated_seconds ? ` <span class="muted" title="${esc(T("Sem o Hunt Analyser do personagem, conta a duração do lootsplit inteiro"))}">*</span>` : ""}`],
    [T("Hunts"), fmt(s.hunts)],
    [T("XP estimada"), s.with_session || s.xp ? `${kk(s.xp)}${raw}` : `<span class="muted">${esc(T("sem Hunt Analyser"))}</span>`],
    [`${T("XP efetiva")} (24h)`, s.xp_effective != null ? `${kk(s.xp_effective)}${effRaw}` : `<span class="muted">${esc(T("fora do highscore"))}</span>`],
    [T("Lucro bruto"), `<span class="${s.gross >= 0 ? "gold" : "neg"}">${kk(s.gross)}</span>${hard && !s.missing_set && s.hunts ? ` <span class="muted">(${esc(tf("líquido est. {0}", kk(s.net)))})</span>` : ""}`],
  ]) + `<div class="ms-rate">${esc(T("Por hora"))}: ${msRate(s)}</div>`;
}
/** "1 hunt" / "3 hunts". */
const huntsN = (n) => (n === 1 ? T("1 hunt") : tf("{0} hunts", n));
/** 0.36.3: ritmo — gp/h nas horas de lootsplit; XP/h e Raw XP/h só nas hunts com Hunt Analyser. */
function msRate(s) {
  const bits = [s.gp_h != null ? `<span class="gold">${kk(s.gp_h)} gp/h</span>` : null, s.xp_h != null ? `${kk(s.xp_h)} XP/h` : null,
                s.raw_h != null ? `<span class="muted">raw ${kk(s.raw_h)}/h</span>` : null].filter(Boolean);
  return bits.length ? bits.join(" · ") : `<span class="muted">—</span>`;
}
/** 0.36.3: 📊 a conta inteira — cada personagem numa linha (separados) e o total da conta, sem contar nada duas vezes.
 *  0.36.4: o antigo ⚖️ Main × substitutos virou a barra de gp/h de cada linha (os mesmos números não aparecem duas vezes). */
function msAccount(d, seg) {
  const a = d.account, m = d.main_stats;
  if (!a || !m) return "";
  // 0.38.1: o filtro escolhe quem aparece; cada linha continua sendo só daquele personagem
  const v = MS.view, all = [{ ...m, main: true }, ...d.subs.map((s) => ({ ...s, main: false }))];
  const rows = v === "all" ? all : v === "main" ? all.slice(0, 1) : v === "subs" ? all.slice(1) : all.filter((r) => r.name === v);
  const rates = rows.map((r) => r.gp_h).filter((v) => v != null);
  const most = Math.max(...rates.map(Math.abs), 1), top = Math.max(...rates);
  const best = rates.length > 1 && rates.filter((v) => v === top).length === 1 ? top : null;  // empate: sem 🏆
  const xpCell = (r) => (r.xp ? `<b>${kk(r.xp)}</b>${r.raw_xp ? `<div class="ms-sl">raw ${kk(r.raw_xp)}</div>` : ""}${r.xp_h != null ? `<div class="ms-sl">${kk(r.xp_h)}/h</div>` : ""}`
    : `<span class="muted">—</span>`);
  const gpCell = (r, bar) => `<b class="${r.gross >= 0 ? "gold" : "neg"}">${kk(r.gross)}</b>${r.gp_h != null ? `<div class="ms-sl">${kk(r.gp_h)}/h${bar && r.gp_h === best ? " 🏆" : ""}</div>` : ""}
    ${bar && r.gp_h != null ? `<div class="ms-bar"><i class="${r.gp_h < 0 ? "neg" : ""}" style="width:${(Math.abs(r.gp_h) / most) * 100}%"></i></div>` : ""}`;
  const named = (r) => (r.replaced || []).filter((x) => x.name).map((x) => x.name);
  const line = (r) => `<tr class="${r.main ? "ms-main" : ""}"><td><b data-i18n-skip>${r.main ? "⭐" : "🔁"} ${esc(r.name)}</b>
      <div class="ms-sl">${esc(huntsN(r.hunts))}${!r.main && named(r).length ? ` · <span data-i18n-skip>${esc(tf("↪ no lugar de {0}", named(r).join(", ")))}</span>` : ""}</div></td>
    <td>${msH(r.seconds)}${r.estimated_seconds ? "*" : ""}</td><td>${xpCell(r)}</td><td>${gpCell(r, true)}</td></tr>`;
  // rodapé: a conta (Todos), a vaga do main somando quem jogou no lugar dele (Main) ou os substitutos somados
  const t = d.total, slot = m.slot;
  const foot = v === "all" ? [`📊 ${T("Conta")}`, a]
    : v === "main" && slot && (m.by_subs || []).some((b) => b.alone_hunts) ? [`⭐ ${T("Vaga do main")}`, { ...slot, xp: 0 }]
    : v === "subs" && d.subs.length > 1 ? [`🔁 ${T("Substitutos")}`, { ...t, gp_h: t.seconds ? Math.round(t.gross * 3600 / t.seconds) : null }] : null;
  const subRows = v === "main" ? (m.by_subs || []).map((b) => `<tr class="ms-by"><td><span data-i18n-skip>↪ 🔁 ${esc(b.name)}</span>
      <div class="ms-sl" data-i18n-skip>${esc(tf("no lugar de {0}", m.name))} · ${esc(huntsN(b.hunts))}${b.shared ? ` · ${esc(tf("{0} dividindo a vaga", b.shared))}` : ""}</div></td>
      <td>${msH(b.seconds)}</td><td><span class="muted">—</span></td>
      <td>${b.alone_hunts ? `<b class="${b.alone_gross >= 0 ? "gold" : "neg"}">${kk(b.alone_gross)}</b>` : `<span class="muted">${esc(T("já na linha do main"))}</span>`}</td></tr>`).join("") : "";
  return `<div class="card"><b>📊 ${esc(T("Main + substitutos"))}</b>${seg}
    <div class="table-wrap"><table class="ms-acc"><thead><tr><th>${esc(T("Personagem"))}</th><th>${esc(T("Horas"))}</th><th>XP</th><th>${esc(T("Lucro"))}</th></tr></thead>
      <tbody>${rows.map(line).join("")}${subRows}</tbody>
      ${foot ? `<tfoot><tr><td><b>${esc(foot[0])}</b><div class="ms-sl">${esc(huntsN(foot[1].hunts))}</div></td><td>${msH(foot[1].seconds)}${foot[1].estimated_seconds ? "*" : ""}</td><td>${xpCell(foot[1])}</td>
        <td>${gpCell(foot[1], false)}</td></tr></tfoot>` : ""}</table></div>
    ${v === "main" && subRows ? `<div class="hint">${esc(T("↪ São as hunts que os seus substitutos jogaram no lugar do main. Ficam separadas: o XP é de quem jogou. Na vaga do main entram as horas e o lucro dessas hunts; quando os dois estavam na PT dividindo a vaga, o lucro já está na linha do main."))}</div>` : ""}
    <div class="hint">${esc(T("Cada personagem aparece separado. No total da conta, cada hunt e cada vaga entram uma vez: o substituto que dividiu a vaga com outro personagem seu não soma o lucro de novo. O XP é de cada personagem e soma."))}</div>
    <div class="hint">${esc(T("Lucro por hora: a parte de cada um dividida pelas horas. XP por hora: só nas hunts com Hunt Analyser."))}</div>
    ${rows.some((r) => r.estimated_seconds) || a.estimated_seconds ? `<div class="hint">* ${esc(T("Horas estimadas: sem o Hunt Analyser do personagem, conta a duração do lootsplit inteiro."))}</div>` : ""}
    <div class="ms-share"><button class="btn2" type="button" data-ms-card>🖼️ ${esc(T("Card dos substitutos"))}</button>
      <button class="btn2" type="button" data-copy="${esc(msSummary(d))}">📋 ${esc(T("Copiar resumo"))}</button></div></div>`;
}
/** 0.36.3: no lugar de quem o substituto jogou (e quanto em cada um). 0.36.4: só quando ele substituiu alguém —
 *  com tudo na vaga própria, a lista repetiria os números do quadro. */
function msReplaced(s) {
  const list = s.replaced || [];
  if (!list.some((r) => r.name)) return "";
  return `<h2>↪️ ${esc(T("No lugar de quem"))}</h2><div class="ms-repl">${list.map((r) => `<div class="ms-repl-row">
      <b data-i18n-skip>${r.name ? esc(r.name) : esc(T("Vaga própria (a parte foi só dele)"))}</b>
      <span class="muted" data-i18n-skip>${esc([huntsN(r.hunts), msH(r.seconds), r.xp ? tf("{0} XP", kk(r.xp)) : null, `${kk(r.gross)} gp`].filter(Boolean).join(" · "))}</span></div>`).join("")}</div>`;
}
/** 0.36.4: no cartão do substituto só o que o quadro da conta não mostra (XP efetiva e o líquido com o set). */
function msExtra(s, hard) {
  const effRaw = s.raw_effective != null ? ` <span class="muted">(raw ${kk(s.raw_effective)})</span>` : "";
  const cells = [[`${T("XP efetiva")} (24h)`, s.xp_effective != null ? `${kk(s.xp_effective)}${effRaw}` : `<span class="muted">${esc(T("fora do highscore"))}</span>`]];
  if (hard && s.hunts && !s.missing_set) cells.push([T("Lucro líquido est."), `<span class="${s.net >= 0 ? "gold" : "neg"}">${kk(s.net)}</span>`]);
  return statGrid(cells);
}
function msDashboard(d) {
  const t = d.total, hard = d.hardcore;
  const seg = `<div class="seg" role="tablist">${MS_DAYS.map(([v, l]) => `<button type="button" data-ms-days="${v}" class="${v === MS.days ? "on" : ""}" aria-selected="${v === MS.days}">${esc(T(l))}</button>`).join("")}</div>`;
  // 0.38.1: filtro Todos / ⭐ main / 🔁 substitutos (e cada substituto, quando há mais de um). Vale para o quadro e os cartões.
  const m = d.main_stats, v = MS.view;
  const opts = [["all", T("Todos")], ...(m ? [["main", `⭐ ${m.name}`]] : []), ["subs", d.subs.length > 1 ? `🔁 ${T("Substitutos")}` : `🔁 ${d.subs[0].name}`],
    ...(d.subs.length > 1 ? d.subs.map((s) => [s.name, s.name]) : [])];
  const chips = `<div class="hl-chips ms-pick" role="group" aria-label="${esc(T("Mostrar"))}">${opts.map(([k, l]) =>
    `<button type="button" data-ms-view="${esc(k)}" class="${k === v ? "on" : ""}" aria-pressed="${k === v}" data-i18n-skip>${esc(l)}</button>`).join("")}</div>`;
  // 0.36.3: o quadro da conta (main + substitutos, separados e somados) substitui o "Total como substituto"
  const account = msAccount(d, seg);
  const totals = account || `<div class="card"><b>📊 ${esc(T("Total como substituto"))}</b>${seg}${msNumbers({ ...t, with_session: t.xp, with_set: t.hunts - t.missing_set }, hard)}</div>`;
  const place = (s, p, many) => `<button type="button" class="ms-place" data-ms-go="${esc(s.name)}" data-ms-q="${esc(p.name || "")}">
          <b data-i18n-skip>📍 ${esc(p.name || T("sem local"))}</b>
          ${many ? `<span class="muted" data-i18n-skip>${esc(tf("{0} hunts · {1} · {2}", p.hunts, msH(p.seconds), kk(p.gross)))}</span>` : ""}</button>`;
  const placesOf = (s) => (s.places || []).length ? `<div class="ms-places">${s.places.map((p) => place(s, p, s.places.length > 1)).join("")}</div>`
    : `<p class="muted">${esc(T("Nenhum lootsplit com este personagem no período."))}</p>`;
  // o cartão do main: os números dele e, à parte, quem jogou no lugar dele
  const mainCard = m && (v === "all" || v === "main") ? `<div class="card ms-main-card" data-k="ms:main">
      <div class="row"><b data-i18n-skip>⭐ ${esc(m.name)}</b><span class="muted">${esc(T("main"))}</span></div>
      ${msExtra(m, false)}
      ${(m.by_subs || []).length ? `<h2>↪️ ${esc(T("Jogaram no lugar dele"))}</h2><div class="ms-repl">${m.by_subs.map((b) => `<div class="ms-repl-row">
          <b data-i18n-skip>🔁 ${esc(b.name)}</b>
          <span class="muted" data-i18n-skip>${esc([huntsN(b.hunts), msH(b.seconds), b.xp ? tf("{0} XP (do {1})", kk(b.xp), b.name) : null, `${kk(b.gross)} gp`,
            b.shared ? tf("{0} dividindo a vaga", b.shared) : null].filter(Boolean).join(" · "))}</span></div>`).join("")}</div>`
        : `<p class="muted">${esc(T("Nenhum substituto jogou no lugar do main no período."))}</p>`}
      <h2>🗺️ ${esc(T("Hunts"))}</h2>${placesOf(m)}</div>` : "";
  const subsShown = v === "main" ? [] : d.subs.filter((s) => v === "all" || v === "subs" || s.name === v);
  const cards = subsShown.map((s) => `<div class="card" data-k="ms:${esc(s.name)}">
      <div class="row"><b data-i18n-skip>🔁 ${esc(s.name)}</b>${s.shared ? `<span class="muted">${esc(s.shared === 1 ? T("🔗 1 hunt dividindo a vaga") : tf("🔗 {0} hunts dividindo a vaga", s.shared))}</span>` : ""}</div>
      ${account ? msExtra(s, hard) : msNumbers(s, hard)}${msNet(s, hard)}
      ${msReplaced(s)}
      <h2>🗺️ ${esc(T("Hunts"))}</h2>${placesOf(s)}</div>`).join("");
  return `${chips}${totals}<h2>👤 ${esc(T("Por personagem"))}</h2>${mainCard}${cards}
    <div class="hint">${esc(T("XP efetiva (24h): diferença de XP de um dia para o outro no highscore (só para quem aparece nele). Raw efetiva: estimada pela proporção raw/XP dos Hunt Analysers."))}</div>`;
}
document.addEventListener("change", async (e) => {
  const cb = e.target.closest("[data-ms-toggle]");
  if (!cb) return;
  cb.disabled = true;
  try { await api("POST", "/api/mysubs", { name: cb.dataset.msToggle, on: cb.checked }); loadMySubs({ quiet: true }); }
  catch (err) { cb.checked = !cb.checked; cb.disabled = false; if (err.status !== 401) $("#msErr").textContent = err.message; }
});
document.addEventListener("click", async (e) => {
  const days = e.target.closest("[data-ms-days]");
  if (days) { MS.days = +days.dataset.msDays; return loadMySubs({ quiet: true }); }
  if (e.target.closest("[data-ms-card]") && MS.data && MS.data.account) {  // 0.36.3: card dos substitutos
    const id = "s" + (++shareSeq);
    SHARE.set(id, { kind: "subs", obj: MS.data });
    return openShare(id);
  }
  const pick = e.target.closest("[data-ms-view]");
  if (pick) { MS.view = pick.dataset.msView; $("#mySubsResult").innerHTML = msManage(MS.data) + msDashboard(MS.data); return; }
  const goH = e.target.closest("[data-ms-go]");
  if (goH) {  // leva para 📜 Minhas hunts, já no personagem e filtrado pela hunt (lá dá para editar como sempre)
    await switchActiveChar(goH.dataset.msGo);
    Object.assign(HI, { page: "myhunts", nick: S.nick, type: "party", q: goH.dataset.msQ, shown: HI_STEP });
    return go("myhunts");
  }
  const ns = e.target.closest("[data-ms-newset]");
  if (ns) { await switchActiveChar(ns.dataset.msNewset); G.back = { page: "mysubs" }; return openGear("sets"); }
  const b = e.target.closest("[data-ms-set]");
  if (!b) return;
  const name = b.dataset.msSet, sel = document.querySelector(`[data-ms-set-sel="${CSS.escape(name)}"]`);
  b.disabled = true;
  try { await api("POST", `/api/mysubs/${encodeURIComponent(name)}/set`, { set_id: +sel.value }); loadMySubs({ quiet: true }); }
  catch (err) { b.disabled = false; if (err.status !== 401) alert(err.message); }
});

/* ---------- hunt session stacker ---------- */
function soloStats(t) {
  return statGrid([
    ["XP", fmt(t.xp), "gold"], ["XP/h", fmt(t.xp_per_hour), "gold"],
    ["Raw XP", fmt(t.raw_xp)], ["Raw XP/h", fmt(t.raw_xp_per_hour)],
    ["Balance", fmt(t.balance) + " gp", t.balance >= 0 ? "pos" : "neg"], ["Balance/h", fmt(t.balance_per_hour) + " gp"],
    ["Supplies", fmt(t.supplies) + " gp"], ["Tempo", dur(t.duration_seconds)],
    ["Damage", fmt(t.damage)], ["Damage/h", fmt(t.damage_per_hour)],
    ["Healing", fmt(t.healing)], ["Healing/h", fmt(t.healing_per_hour)],
    ["Sessões", fmt(t.sessions)],
  ]);
}
function soloItem(s) {
  const party = s.source === "party";  // 0.32.0: sessões da party aparecem junto com as solo
  const owner = s.net_profit !== undefined;  // 0.20.0: quem não é o dono recebe só o geral
  return `<details class="card" data-k="solo:${s.id}"><summary>
      <div class="row"><b>${when(s.started_at)}${party ? ` <span class="chip" style="font-weight:400">🤝 Party${s.players_count ? " · " + s.players_count : ""}</span>` : ""}</b><span class="gold">${kk(s.xp)} XP</span></div>
      <div class="row muted"><span>${dur(s.duration_seconds)}${s.loot_value ? " · loot ≈ " + kk(s.loot_value) : ""}</span>
        <span class="${s.balance >= 0 ? "pos" : "neg"}">balance ${kk(s.balance)}</span></div>
      ${s.place ? `<div class="muted hl-place">📍 <span data-i18n-skip>${esc(s.place.name)}</span></div>` : ""}
      ${owner ? `<div class="muted" style="font-size:13px">lucro líquido real <b class="${s.net_profit >= 0 ? "pos" : "neg"}">${kk(s.net_profit)}</b></div>` : ""}
      ${s.other_player ? `<div><span class="who other" style="margin-left:0">${s.played_by ? esc(`🤝 Jogada por ${s.played_by}`) : "🤝 Jogada por outra pessoa"}</span></div>` : ""}
    </summary>
    ${party ? `<div class="tagline-row" style="font-size:14px">${s.place ? "📍 " + placeLink(s.place.name) : ""} <span class="muted">Mudanças desta sessão são feitas no Lootsplit.</span></div>`
      : `<div class="tagline-row" style="font-size:14px">${placeTag("solo", s)} ${s.can_delete ? inputTag("solo", s) : ""}</div>`}
    ${inputBlock(s.input)}
    <div style="margin-top:10px">${statGrid([
      ["XP", fmt(s.xp)], ["Raw XP", fmt(s.raw_xp)], ["Balance", fmt(s.balance) + " gp"], ["Supplies", fmt(s.supplies) + " gp"],
      ["Damage", fmt(s.damage)], ["Damage/h", fmt(s.damage_h)], ["Healing", fmt(s.healing)], ["Healing/h", fmt(s.healing_h)],
    ])}</div>
    ${s.loot && s.loot.length ? `<h2>Itens coletados</h2>${itemList(s.loot, 999)}` : ""}
    ${s.kills && s.kills.length ? `<h2>Criaturas mortas</h2>${killChips(s.kills)}` : ""}
    ${owner ? gearBox(s, party ? "hunt" : "solo", party ? s.hunt_id : s.id) : ""}
    ${owner && !party ? `<div style="margin-top:10px">${shareButton("solo", s)}</div>` : ""}
    ${owner && !party ? playerMarkBox("stacker", s) : ""}
    ${s.can_delete ? `<div style="margin-top:10px"><button class="danger-link" data-del-solo="${s.id}">🗑 Apagar esta sessão</button></div>` : ""}</details>`;
}
/** 0.23.0: o dono marca que outra pessoa jogou a sessão (sai dos rankings, recordes e comparações). */
function playerMarkBox(kind, s) {
  const base = kind === "boss" ? "bosses" : "stacker";
  return `<div class="tagline-row" style="margin-top:10px" data-mark="${base}:${s.id}">
    <label class="check-row"><input type="checkbox" data-mark-other${s.other_player ? " checked" : ""}> 🤝 Não fui eu que joguei</label>
    <input type="text" data-mark-by maxlength="40" placeholder="Quem jogou (opcional)" value="${esc(s.played_by || "")}"
      class="${s.other_player ? "" : "hidden"}" style="width:auto; padding:6px 8px" autocomplete="off" aria-label="Quem jogou (opcional)">
    <button class="btn2 ${s.other_player ? "" : "hidden"}" data-mark-save type="button">Salvar</button></div>`;
}
document.addEventListener("change", async (e) => {
  const cb = e.target.closest("[data-mark-other]");
  if (!cb) return;
  const box = cb.closest("[data-mark]");
  box.querySelector("[data-mark-by]").classList.toggle("hidden", !cb.checked);
  box.querySelector("[data-mark-save]").classList.toggle("hidden", !cb.checked);
  if (!cb.checked) markSession(box);  // desmarcar salva na hora
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-mark-save]");
  if (b) markSession(b.closest("[data-mark]"));
});
async function markSession(box) {
  const [base, id] = box.dataset.mark.split(":");
  const other = box.querySelector("[data-mark-other]").checked, by = box.querySelector("[data-mark-by]").value.trim();
  try {
    await api("POST", `/api/${base}/session/${id}/player`, other ? { other, ...(by ? { played_by: by } : {}) } : { other });
    if (base === "bosses") loadBoss({ quiet: true }); else if (S.page === "home") loadHome(); else loadStack({ quiet: true });
  } catch (err) { if (err.status !== 401) alert(err.message); }
}

/* ---------- loot: itens, preços, NPCs e minimapa ---------- */
const PERIODS = [[7, "Semana"], [15, "15 dias"], [30, "Mês"], [90, "3 meses"], [180, "6 meses"], [365, "1 ano"]];
// Imagens da TibiaWiki: no site saem do banco do servidor (/img/wiki, a wiki só é consultada na 1ª vez).
// No app desktop a página roda em 127.0.0.1 e o CSP não libera o servidor para imagens: busca direto na wiki.
const WIKI_FILE = (name) => {
  const file = encodeURIComponent(String(name).replace(/ /g, "_")) + ".gif";
  return S.api ? "https://www.tibiawiki.com.br/wiki/Especial:Redirecionar/file/" + file : "/img/wiki/" + file;
};
const MAP_TILE = (x, y, z) => `https://tibiamaps.github.io/tibia-map-data/mapper/Minimap_Color_${x}_${y}_${z}.png`;
S.prices = {}; S.period = 7;

/** "dragon lord" -> "Dragon Lord", como a TibiaWiki BR nomeia páginas e imagens. 0.29.0: "Unaz The Mean" -> "Unaz the Mean" */
function wikiTitle(name) {
  const small = new Set(["of", "the", "de", "da", "do"]);
  return String(name).split(" ").map((w, i) => (i && small.has(w.toLowerCase()) ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(" ");
}
// 0.33.1: link direto para a página da criatura, boss, item, NPC ou hunt na TibiaWiki BR (nova aba; o site continua aberto).
// Só vira link o nome cuja página está em WIKI_TITLES (wiki-pages.js). Aqui, os nomes que a wiki escreve de outro jeito.
const WIKI_ALIAS = {
  "amenef the burning": "Amenef The Burning",
  "bloated man-maggot": "Bloated Man-Maggot",
  "bolfrim": "Bolfrim (Criatura)",
  "cloak of terror": "Cloak Of Terror",
  "delany": "Delany (Criatura)",
  "denson larika": "Denson Larika (Criatura)",
  "energuardian of tales": "Energuardian Of Tales",
  "enusat the onyx wing": "Enusat The Onyx Wing",
  "essence of malice": "Essence Of Malice",
  "ghost of a planegazer": "Ghost Of A Planegazer",
  "guardian of tales": "Guardian Of Tales",
  "hacker": "Hacker (Criatura)",
  "hairman the huge": "Hairman The Huge",
  "kesar": "Kesar (Criatura)",
  "lyxoph": "Lyxoph (Criatura)",
  "man in the cave": "Man In The Cave",
  "memory of a banshee": "Memory Of A Banshee",
  "memory of a book": "Memory Of A Book",
  "memory of a carnisylvan": "Memory Of A Carnisylvan",
  "memory of a dwarf": "Memory Of A Dwarf",
  "memory of a faun": "Memory Of A Faun",
  "memory of a frazzlemaw": "Memory Of A Frazzlemaw",
  "memory of a fungus": "Memory Of A Fungus",
  "memory of a golem": "Memory Of A Golem",
  "memory of a hero": "Memory Of A Hero",
  "memory of a hydra": "Memory Of A Hydra",
  "memory of a lizard": "Memory Of A Lizard",
  "memory of a mammoth": "Memory Of A Mammoth",
  "memory of a manticore": "Memory Of A Manticore",
  "memory of a pirate": "Memory Of A Pirate",
  "memory of a scarab": "Memory Of A Scarab",
  "memory of a shaper": "Memory Of A Shaper",
  "memory of a vampire": "Memory Of A Vampire",
  "memory of a werelion": "Memory Of A Werelion",
  "memory of a wolf": "Memory Of A Wolf",
  "memory of a yalahari": "Memory Of A Yalahari",
  "memory of an amazon": "Memory Of An Amazon",
  "memory of an elf": "Memory Of An Elf",
  "memory of an insectoid": "Memory Of An Insectoid",
  "memory of an ogre": "Memory Of An Ogre",
  "mirade": "Mirade (Criatura)",
  "neferi the spy": "Neferi The Spy",
  "onyx turmaline": "Onyx Tourmaline",
  "priestess of the wild sun": "Priestess Of The Wild Sun",
  "pythius the rotten": "Pythius The Rotten",
  "reflection of a mage": "Reflection Of A Mage",
  "reflection of mawhawk": "Reflection Of Mawhawk",
  "reflection of obujos": "Reflection Of Obujos",
  "rejana": "Rejana (Criatura)",
  "ron the ripper": "Ron The Ripper",
  "rotten man-maggot": "Rotten Man-Maggot",
  "shrieking cry-stal": "Shrieking Cry-Stal",
  "siramal": "Siramal (Criatura)",
  "soul-broken harbinger": "Soul-Broken Harbinger",
  "svoren the mad": "Svoren The Mad",
  "the baron from below": "The Baron from Below",
  "the corruptor of souls": "The Corruptor Of Souls",
  "the count of the core": "The Count Of The Core",
  "the duke of the depths": "The Duke Of The Depths",
  "the hungry baron from below": "The Hungry Baron from Below",
  "the lily of night": "The Lily Of Night",
  "the source of corruption": "The Source Of Corruption",
  "tjured": "Tjured (Criatura)",
  "troll-trained salamander": "Troll-Trained Salamander",
  "two-headed turtle": "Two-Headed Turtle",
  "zarcorix of yalahar": "Zarcorix Of Yalahar"
};
/** minúsculas -> título exato confirmado: as maiúsculas do endereço são sempre as da wiki. */
const WIKI_BY_KEY = new Map(WIKI_TITLES.map((t) => [t.toLowerCase(), t]));
/** Endereço da página, ou "" quando o nome não está na lista conferida. */
function WIKI_PAGE(name) {
  const key = String(name || "").trim().toLowerCase();
  const title = WIKI_BY_KEY.get((Object.prototype.hasOwnProperty.call(WIKI_ALIAS, key) ? WIKI_ALIAS[key] : key).toLowerCase());
  return title ? "https://www.tibiawiki.com.br/wiki/" + encodeURIComponent(title.replace(/ /g, "_")) : "";
}
/* 0.34.0: o link principal segue o idioma do site; o card mostra as outras opções.
   Português: TibiaWiki BR. Inglês: tibia.fandom.com. Outros: tibia.com (só criaturas têm página própria) e, sem ela,
   o fandom. Só entra opção que existe. */
const SITES = { wikibr: "TibiaWiki BR", fandom: "TibiaWiki (tibia.fandom.com)", tibiacom: "tibia.com © CipSoft" };
const FANDOM_BY_KEY = new Map(FANDOM_TITLES.map((t) => [t.toLowerCase(), t]));
function FANDOM_PAGE(name) {
  const title = FANDOM_BY_KEY.get(String(name || "").trim().toLowerCase());
  return title ? "https://tibia.fandom.com/wiki/" + encodeURIComponent(title.replace(/ /g, "_")) : "";
}
const nameKey = (name) => String(name || "").trim().replace(/\s+/g, " ").toLowerCase();
S.official = { images: {}, pages: {} };  // imagem e página do tibia.com por nome de criatura/boss
const officialOf = (map, name) => {
  const key = nameKey(name);
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : map[key.replace(/^the /, "")] || "";
};
const TIBIACOM_PAGE = (race) => race ? "https://www.tibia.com/library/?subtopic=creatures&race=" + encodeURIComponent(race) : "";
/** [{site, url}] na ordem do idioma; a primeira é o link principal. */
function linkOptions(name, tibiacom = "") {
  const race = officialOf(S.official.pages, name);
  const urls = { wikibr: WIKI_PAGE(name), fandom: FANDOM_PAGE(name), tibiacom: tibiacom || TIBIACOM_PAGE(race) };
  const order = I18N.lang === "pt-BR" ? ["wikibr", "fandom", "tibiacom"]
    : I18N.lang === "en" ? ["fandom", "tibiacom", "wikibr"] : ["tibiacom", "fandom", "wikibr"];
  return order.filter((site) => urls[site]).map((site) => ({ site, url: urls[site] }));
}
/** `html` já escapado. `kind`: item, creature, npc ou hunt (define o card). Sem página, o nome continua com card. */
function wikiLink(name, html = esc(name), attrs = 'class="wiki-link"', kind = "item") {
  const data = `data-card="${kind}" data-card-name="${esc(name)}"`;
  const main = linkOptions(name)[0];
  if (!main) return `<span ${attrs} ${data} tabindex="0">${html}</span>`;
  return `<a ${attrs} ${data} href="${esc(main.url)}" target="_blank" rel="noopener">${html}</a>`;
}
/** Idioma trocado ou páginas do tibia.com carregadas: refaz o destino dos links já desenhados. */
function refreshLinks() {
  document.querySelectorAll("a[data-card]").forEach((a) => {
    if (a.closest("#pop")) return;
    const main = linkOptions(a.dataset.cardName)[0];
    if (main) a.href = main.url;
  });
}
I18N.onChange(() => refreshLinks());
/** Criaturas e bosses chegam em minúsculas ou com "The" maiúsculo: acerta o nome antes do link. */
const creatureLink = (name, html = esc(name)) => wikiLink(wikiTitle(name || ""), html, 'class="wiki-link"', "creature");
/** Hunt da wiki vira link com card; as criadas pelos jogadores não têm página. */
function placeLink(name) {
  const wiki = (S.places || []).some((p) => p.source === "wiki" && p.name === name);  // lista ainda não carregada: sem link
  return wiki ? wikiLink(name, esc(name), 'class="wiki-link"', "hunt") : esc(name);
}
let officialLoad = null;
/** Imagens oficiais de criaturas e bosses (uma vez por abertura). Troca as que já estavam na tela. */
function ensureOfficial() {
  if (officialLoad || !S.token) return officialLoad || Promise.resolve();
  officialLoad = api("GET", "/api/tibia/images").then((d) => {
    S.official = { images: d.images || {}, pages: d.pages || {} };
    if (!Object.keys(S.official.images).length) officialLoad = null;
    document.querySelectorAll("img[data-creature]").forEach((img) => {
      const url = officialOf(S.official.images, img.dataset.creature);
      if (url && img.src !== url) { img.referrerPolicy = "no-referrer"; img.style.display = ""; img.src = url; }
    });
    refreshLinks();
  }).catch(() => { officialLoad = null; });
  return officialLoad;
}

function itemImg(name, size = 28) {
  return `<img src="${WIKI_FILE(name)}" alt="" width="${size}" height="${size}" loading="lazy" style="image-rendering:pixelated; flex:none" data-err="hide">`;
}
function itemRow(it) {
  const p = S.prices[it.key] || { name: it.key, unit_price: 0 };
  const priceTxt = p.unit_price
    ? `<span class="muted">${fmt(p.unit_price)} gp${p.source === "media" ? " (média)" : ""}</span>`
    : `<span class="muted">sem preço</span>`;
  return `<div class="item-row" data-item="${esc(it.key)}" tabindex="0">
      ${itemImg(p.name)}
      <span class="item-name"><b>${fmt(it.count)}x</b> ${esc(p.name)}<br>${priceTxt}</span>
      <span class="item-val">${it.value ? kk(it.value) + " gp" : "—"}</span>
    </div>`;
}
function itemList(items, limit = 8) {
  const head = items.slice(0, limit).map(itemRow).join("");
  const rest = items.slice(limit);
  return `<div class="items">${head}${rest.length ? `<details><summary class="link">Ver todos os itens (${items.length})</summary>${rest.map(itemRow).join("")}</details>` : ""}</div>`;
}
function killChips(kills) {
  return `<div class="chips">${kills.map((k) => wikiLink(k.key, `${creatureImg(k.key)}${fmt(k.count)}x ${esc(k.key)}`, 'class="chip wiki-link" style="display:inline-flex; align-items:center; gap:6px"', "creature")).join("")}</div>`;
}
/** Imagem da criatura: a oficial do tibia.com; sem ela, a da TibiaWiki BR ("dragon lord" -> Dragon_Lord.gif).
    0.34.0: a que não carregar fica escondida, para poder ser trocada quando a oficial chegar. */
function creatureImg(name, size = 24, url = officialOf(S.official.images, name)) {
  return `<img src="${url ? esc(url) : WIKI_FILE(wikiTitle(name))}" alt="" width="${size}" height="${size}" loading="lazy"${url ? ' referrerpolicy="no-referrer"' : ""} style="image-rendering:pixelated; flex:none; object-fit:contain" data-creature="${esc(name)}" data-err="gone">`;
}
function itemsChart(items) {
  const top = items.filter((i) => i.value > 0).slice(0, 10);
  if (!top.length) return `<p class="muted">Sem itens com preço neste período.</p>`;
  const max = Math.max(...top.map((i) => i.value));
  return `<div class="bars">${top.map((i) => {
    const name = (S.prices[i.key] || {}).name || i.key;
    return `<span class="nm" title="${esc(name)}">${esc(name)}</span>
      <div class="track" title="${esc(name)}: ${fmt(i.value)} gp"><div class="fill" style="width:${(i.value / max) * 100}%"></div></div>
      <span class="val"><b>${kk(i.value)}</b></span>`;
  }).join("")}</div><div class="chart-note">Valor de cada item no período (quantidade × preço). Top 10.</div>`;
}
function periodBlock(p) {
  const label = PERIODS.find(([d]) => d === p.days)[1].toLowerCase();
  return `<div class="seg" role="tablist">${PERIODS.map(([d, t]) =>
      `<button data-period="${d}" class="${d === p.days ? "on" : ""}" role="tab" aria-selected="${d === p.days}">${t}</button>`).join("")}</div>
    <div class="card">
      <div class="muted">Loot estimado (${label}) · ${fmt(p.totals.sessions)} sessões · ${dur(p.totals.duration_seconds)}</div>
      <div class="big gold" data-count="${p.loot_value}" data-suffix=" gp">${fmt(p.loot_value)} gp</div>
      <div class="muted">${p.totals.duration_seconds ? fmt(Math.round(p.loot_value * 3600 / p.totals.duration_seconds)) + " gp/h de loot · " : ""}XP ${fmt(p.totals.xp)} · balance ${fmt(p.totals.balance)} gp</div>
      <div style="margin-top:8px">Lucro líquido real: <b class="${p.net_profit >= 0 ? "pos" : "neg"}">${fmt(p.net_profit)} gp</b>
        <span class="muted">(${fmt(p.net_profit_per_hour)} gp/h)</span>
        <div class="hint">Loot avaliado pelos preços de NPC (ou média dos usuários) menos os supplies gastos.</div></div>
      ${p.gear_cost ? `<div style="margin-top:8px">⚔️ ${esc(T("Gasto invisível"))}: <b class="neg" data-i18n-skip>−${fmt(p.gear_cost)} gp</b></div>${deductedLine(p.net_profit, p.gear_cost)}` : ""}
      ${p.unpriced ? `<div class="hint" style="margin-top:6px">${p.unpriced} ${p.unpriced === 1 ? "item não tem" : "itens não têm"} NPC comprador. Toque no item para informar um preço.</div>` : ""}
      ${p.items.length ? `<h2>Itens</h2>${itemSortSeg()}<div id="itemsBox">${itemList(sortItems(p.items))}</div>
        <button class="link" data-loot-chart style="margin-top:8px">📊 Gráfico</button><div class="chart hidden" id="lootChart">${itemsChart(p.items)}</div>`
        : `<p class="muted">Nenhum item coletado neste período.</p>`}
      ${p.kills.length ? `<h2>Criaturas mortas</h2>${killChips(p.kills)}` : ""}
    </div>`;
}

/** 0.32.0: painel único do personagem: tudo, só solo ou só party. */
S.source = "all";
function sourceSeg(d) {
  const c = d.counts || { solo: 0, party: 0 };
  const opts = [["all", "Tudo", c.solo + c.party], ["solo", "Solo", c.solo], ["party", "🤝 Party", c.party]];
  return `<div class="seg" role="tablist" aria-label="Origem">${opts.map(([k, t, n]) =>
    `<button data-source="${k}" class="${(d.source || "all") === k ? "on" : ""}" role="tab" aria-selected="${(d.source || "all") === k}">${esc(tf("{0} ({1})", T(t), n))}</button>`).join("")}</div>
    ${d.input_total ? `<div class="hint">${esc(tf("Dano recebido somado (Input Analyser): {0}", fmt(d.input_total)))}</div>` : ""}`;
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-source]");
  if (!b || S.page === "bosses") return;
  S.source = b.dataset.source;
  loadStack({ quiet: true });
});

async function loadStack(opts = {}) {
  if (inHistory()) return loadHistory({ quiet: true });  // mudança feita pelo histórico: redesenha o histórico
  if (S.page === "progress") return loadProgress({ quiet: true, ...opts });  // 0.35.5: meta/venda salva na tela de progresso
  const el = $("#stackResult");
  if (!opts.quiet && !Keep.active()) el.innerHTML = skeleton("stack");
  paintLive();
  await ensurePlaces();  // 0.33.1: placeLink precisa saber quais hunts são da wiki
  let d;
  try { d = await api("GET", `/api/stacker/${encodeURIComponent(S.nick)}?period=${S.period}&source=${S.source || "all"}`); }
  catch (err) { el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  S.prices = d.prices || {};
  S.stack = d;
  if (isHardcore() && d.is_owner) { try { G.data = await api("GET", gearUrl()); } catch {} }  // sets para ligar às hunts
  paintLive();
  if (!d.sessions.length && (S.source || "all") === "all") {
    el.innerHTML = emptyState("stack");
    return d;
  }
  el.innerHTML = `
    ${sourceSeg(d)}
    ${d.sessions.length ? "" : `<p class="muted">Nenhuma sessão nesta origem ainda.</p>`}
    ${alertsBlock(d)}
    <button class="card hubcard" type="button" data-page-link="progress"><span aria-hidden="true">🎯</span>
      <span><b>Metas e progresso</b><small>Metas, evolução semanal, comparar hunts, previsão de level, recordes e lista de venda</small></span><span aria-hidden="true">›</span></button>
    <h2>Totais do dia ${d.day ? dayLabel(d.day) : ""}</h2>${soloStats(d.day_totals)}
    <details style="margin-top:12px"><summary class="link">Totais de toda a vida ▾</summary>${soloStats(d.lifetime)}</details>
    ${d.is_owner ? `<h2>Loot e criaturas</h2>${periodBlock(d.period)}`
      : `<div class="card muted">🔒 Loot e criaturas mortas de ${esc(S.nick)} ficam só com o dono do personagem.</div>`}
    <h2>Sessões enviadas (${d.sessions.length})</h2>
    ${d.sessions.length ? d.sessions.map(soloItem).join("") : `<p class="muted">Nenhuma sessão enviada para ${esc(S.nick)} ainda.</p>`}`;
  countUp(el);
  return d;
}
/** 0.35.5: 🎯 Metas e progresso — o que antes ficava no meio do Stacker, com os mesmos dados (/api/stacker). */
async function loadProgress(opts = {}) {
  const el = $("#progressResult");
  if (!opts.quiet && !Keep.active()) el.innerHTML = skeleton("stack");
  await ensurePlaces();
  let d;
  try { d = await api("GET", `/api/stacker/${encodeURIComponent(S.nick)}?period=${S.period}&source=all`); }
  catch (err) { if (err.status !== 401) el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  if (S.page !== "progress") return d;
  S.prices = d.prices || {};
  S.stack = d;
  if (!d.sessions.length) {
    el.innerHTML = `${goalsBlock(d)}<div class="card"><b>🎯 Ainda não há sessões</b>
      <p class="muted">Envie sessões no Hunt Session Stacker para ver a evolução, a comparação das hunts, a previsão de level e os recordes.</p>
      <button class="btn2" data-page-link="stack">📈 Abrir o Hunt Session Stacker</button></div>`;
    return d;
  }
  el.innerHTML = `${alertsBlock(d)}
    ${goalsBlock(d)}
    ${weeklyBlock(d.sessions)}
    ${byPlaceBlock(d.by_place)}
    ${forecastBlock(d.forecast)}
    <details class="card" data-k="prog-rec" open><summary class="row"><b>🏆 Recordes pessoais</b><span class="muted">▾</span></summary>${recordsBlock(d.records)}</details>
    ${d.is_owner ? `<details class="card" data-k="prog-sell"><summary class="row"><b>🧺 Lista de venda</b><span class="muted">${d.sell.filter((i) => i.count).length} itens ▾</span></summary>${sellBlock(d)}</details>` : ""}`;
  countUp(el);
  return d;
}

/** 📊 Comparar as suas hunts (para todos os tipos de player): no mesmo tempo, onde rendeu mais XP e mais lucro. */
function byPlaceBlock(b) {
  if (!b || !b.rows.length) return "";
  const top = b.rows.length > 1
    ? `<p style="margin:6px 0; color:var(--gold2)">No mesmo tempo de hunt, você fez mais XP em ${esc(b.best_xp)} e mais lucro em ${esc(b.best_gold)}.</p>`
    : `<p class="muted" style="margin:6px 0">Diga o local de sessões em outras hunts para comparar uma com a outra.</p>`;
  return `<details class="card" open><summary class="row"><b>📊 Comparar minhas hunts</b><span class="muted">${b.rows.length} ${b.rows.length === 1 ? "hunt" : "hunts"} ▾</span></summary>
    ${top}
    <div class="table-wrap"><table><tr><th>Hunt</th><th>XP/h</th><th>Balance/h</th><th>Melhor XP/h</th><th>Sessões</th></tr>
      ${b.rows.map((r) => `<tr><td>${esc(r.place)}<div class="muted" style="font-size:12px">${hrs(r.hours)}</div></td>
        <td class="${r.place === b.best_xp ? "gold" : ""}">${kk(r.xp_h)}</td>
        <td class="${r.place === b.best_gold ? "pos" : r.gold_h < 0 ? "neg" : ""}">${kk(r.gold_h)}</td>
        <td>${kk(r.best_xp_h)}</td><td>${r.sessions}</td></tr>`).join("")}</table></div>
    <div class="hint">Média por hora das suas sessões de 10 min ou mais em cada hunt. Melhor XP/h = a sua melhor sessão ali. Só para você se informar.</div></details>`;
}

/* ---------- 0.26.1: 🥇 Rankings — Usuários do 4rt3mi5 (XP 30/90), Geral (top 1000 por métrica) e ficha do jogador ---------- */
S.rtab = "artemis";
S.xp = { days: 30 };
S.geral = { metric: "level", page: 1 };
const GERAL_LABELS = { level: "Level", magiclevel: "Magic Level", shielding: "Shielding",
  distancefighting: "Distance Fighting", clubfighting: "Club Fighting", swordfighting: "Sword Fighting",
  axefighting: "Axe Fighting", fistfighting: "Fist Fighting", fishing: "Fishing", achievements: "Achievements",
  charmpoints: "Charm Points", goshnarstaint: "Goshnar's Taint", loyaltypoints: "Loyalty Points", dromescore: "Drome Score",
  bosspoints: "Boss Points", bountypoints: "Bounty Points", weeklytasks: "Weekly Tasks", phosphorusrecord: "Phosphorus Record" };
const brData = (iso) => (iso ? iso.split("-").reverse().join("/") : "");

function loadRankings() { showRankTab(S.rtab); }
function showRankTab(t) {
  S.rtab = t;
  document.querySelectorAll("[data-rtab]").forEach((b) => b.classList.toggle("on", b.dataset.rtab === t));
  $("#tabArtemis").classList.toggle("hidden", t !== "artemis");
  $("#tabGeral").classList.toggle("hidden", t !== "geral");
  $("#tabAmigos").classList.toggle("hidden", t !== "amigos");
  if (t === "artemis") loadXp(); else if (t === "geral") loadGeral(); else loadAmigos();
}

async function loadXp() {
  const body = $("#xpBody");
  document.querySelectorAll("[data-xdays]").forEach((b) => b.classList.toggle("on", +b.dataset.xdays === S.xp.days));
  body.innerHTML = skeleton("stack");
  let d;
  try { d = await api("GET", `/api/xp-ranking?days=${S.xp.days}&scope=board&world=${encodeURIComponent(S.rworld)}`); }
  catch (err) { if (err.status !== 401) body.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  $("#xpNoteDated").classList.toggle("hidden", !d.note_visible);
  paintWorldSelect($("#xpWorld"), d.worlds || []);
  if (!d.rows.length) { body.innerHTML = `<p class="muted">${d.world ? esc(tf("Nenhum personagem acompanhado em {0} ainda.", d.world)) : "Nenhum personagem acompanhado ainda."}</p>`; return; }
  const medal = ["🥇", "🥈", "🥉"], W = "white-space:normal";
  body.innerHTML = `<div class="table-wrap"><table style="table-layout:fixed;width:100%"><tr><th style="width:44px;${W}">#</th><th style="${W};text-align:left">Personagem</th><th style="text-align:right;width:112px;${W}">Ganho ${d.days} dias</th></tr>
    ${d.rows.map((r, i) => `<tr><td style="${W}">${r.gain == null ? "–" : (medal[i] || i + 1)}</td>
      <td style="${W};text-align:left"><a href="#" data-player="${esc(r.name)}" style="font-weight:600;color:inherit;text-decoration:underline dotted">${esc(r.name)}</a>${r.xp != null
        ? `<div class="muted" style="font-size:12px"><abbr title="XP medida pelo highscore do Tibia (top 1000), conferida todo dia">highscore</abbr>${r.partial ? ` · desde ${brData(r.since)}` : ""}</div>`
        : r.gain != null
          ? `<div class="muted" style="font-size:12px"><abbr title="Este personagem está fora do top 1000, então o ganho é a soma das sessões solo que ele enviou ao site">pelas sessões solo enviadas</abbr>${r.partial ? ` · desde ${brData(r.since)}` : ""}</div>`
          : `<div class="muted" style="font-size:12px">sem dados ainda (fora do top 1000 ou ainda não medido)</div>`}</td>
      <td style="text-align:right;${W}">${r.gain == null ? "–" : `<b>${fmt(r.gain)}</b> XP`}</td></tr>`).join("")}</table></div>
    <div class="hint">Ganho = XP de hoje menos o XP do início da contagem: 21/11/2026 ou o cadastro do personagem, o que for depois. Quando não há highscore do personagem (fora do top 1000), o ganho vem das sessões solo enviadas.</div>`;
}

/** 0.30.0: lista de mundos do filtro (o do seu personagem vem primeiro). */
// 0.30.1: o mesmo filtro de mundo nas três abas (Usuários do 4rt3mi5, Geral e Amigos); o padrão é "Todos os mundos"
S.rworld = "";
function paintWorldSelect(sel, worlds) {
  const mine = S.char && S.char.world;
  const key = worlds.join("|") + "|" + (mine || "");
  if (sel.dataset.key !== key) {
    const ordered = mine && worlds.includes(mine) ? [mine, ...worlds.filter((w) => w !== mine)] : worlds;
    sel.innerHTML = `<option value="">${esc(I18N.t("Todos os mundos"))}</option>` + ordered.map((w) =>
      `<option value="${esc(w)}" data-i18n-skip>${w === mine ? "📍 " : ""}${esc(w)}</option>`).join("");
    sel.dataset.key = key;
  }
  sel.value = worlds.includes(S.rworld) ? S.rworld : "";
}
const paintGeralWorlds = (worlds) => paintWorldSelect($("#geralWorld"), worlds);
for (const [id, reload] of [["#geralWorld", () => { S.geral.page = 1; loadGeral(); }], ["#xpWorld", () => loadXp()], ["#amigosWorld", () => loadAmigos()]]) {
  $(id).addEventListener("change", (e) => { S.rworld = e.target.value; reload(); });
}
async function loadGeral() {
  const sel = $("#geralMetric");
  if (!sel.options.length) sel.innerHTML = Object.entries(GERAL_LABELS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("");
  sel.value = S.geral.metric;
  const body = $("#geralBody");
  body.innerHTML = skeleton("stack");
  let d;
  try { d = await api("GET", `/api/rank/geral?metric=${S.geral.metric}&page=${S.geral.page}&world=${encodeURIComponent(S.rworld)}`); }
  catch (err) { if (err.status !== 401) body.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  paintGeralWorlds(d.worlds || []);
  $("#geralDay").textContent = d.day ? `Varredura de ${brData(d.day)} · 100 por página` : "Ainda não há varredura.";
  $("#geralNote").textContent = !d.world ? "" : d.source === "mundo"
    ? tf("Top {0} de {1}.", d.total, d.world)
    : tf("Mostrando só os de {0} que estão no top 1000 geral ({1}). O top completo do mundo chega na próxima varredura.", d.world, d.total);
  $("#geralPage").textContent = `Página ${d.page} de ${d.pages}`;
  $("#geralPrev").disabled = d.page <= 1;
  $("#geralNext").disabled = d.page >= d.pages;
  if (!d.rows.length) { body.innerHTML = `<p class="muted">Sem dados ainda. O ranking aparece depois da primeira varredura (09h).</p>`; return; }
  const W = "white-space:normal";
  body.innerHTML = `<div class="table-wrap"><table style="table-layout:fixed;width:100%"><tr><th style="width:52px;${W}">#</th><th style="${W};text-align:left">Personagem</th><th style="text-align:right;width:120px;${W}">${esc(GERAL_LABELS[S.geral.metric])}</th></tr>
    ${d.rows.map((r) => `<tr><td style="${W}">${r.pos}</td>
      <td style="${W};text-align:left"><a href="#" data-player="${esc(r.name)}" style="font-weight:600;color:inherit;text-decoration:underline dotted">${esc(r.name)}</a>
        <div class="muted" style="font-size:12px">${esc(r.world || "")}${r.vocation ? " · " + esc(r.vocation) : ""}${r.level ? " · level " + r.level : ""}</div></td>
      <td style="text-align:right;${W}">${fmt(r.value)}</td></tr>`).join("")}</table></div>`;
}

async function openPlayer(name) {
  $("#playerModal").classList.remove("hidden");
  $("#pmTitle").textContent = name;
  $("#pmBody").innerHTML = skeleton("stack");
  let d;
  try { d = await api("GET", `/api/rank/player/${encodeURIComponent(name)}`); }
  catch (err) { $("#pmBody").innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  const c = d.calc;
  $("#pmBody").innerHTML = `
    <div class="row" style="flex-wrap:wrap;gap:14px">
      <div><div class="muted">Vocação</div><b>${esc(d.vocation || "–")}</b></div>
      <div><div class="muted">Level</div><b>${d.level ?? "–"}</b></div>
      <div><div class="muted">Mundo</div><b>${esc(d.world || "–")}</b></div>
      ${c ? `<div><div class="muted">HP</div><b>${fmt(c.hp)}</b></div><div><div class="muted">Mana</div><b>${fmt(c.mana)}</b></div><div><div class="muted">Cap</div><b>${fmt(c.cap)} oz</b></div>` : ""}
    </div>
    ${c ? `<div class="hint">HP, mana e cap calculados pela regra do jogo a partir do level e da vocação.</div>` : ""}
    <div class="row" style="gap:14px;margin-top:12px;flex-wrap:wrap">
      <div><div class="muted">XP ganha 30 dias</div><b>${d.xp.d30.gain == null ? "–" : fmt(d.xp.d30.gain)}</b></div>
      <div><div class="muted">XP ganha 90 dias</div><b>${d.xp.d90.gain == null ? "–" : fmt(d.xp.d90.gain)}</b></div>
    </div>
    <div class="seg" style="margin-top:14px">
      <button data-pmc="daily" class="on">Diária</button><button data-pmc="monthly">Mensal</button><button data-pmc="quarterly">Trimestral</button>
    </div>
    <div id="pmSvg" style="margin-top:8px"></div>
    <h3 style="margin-top:16px">Alterações recentes</h3>
    <div id="pmChanges"></div>`;
  S.pm = d;
  paintPmChart("daily");
  paintPmChanges(d.changes);
}

function paintPmChart(kind) {
  document.querySelectorAll("[data-pmc]").forEach((b) => b.classList.toggle("on", b.dataset.pmc === kind));
  const ch = S.pm.charts;
  const rows = kind === "daily" ? ch.daily.map((r) => ({ k: r.day, v: r.gain }))
    : kind === "monthly" ? ch.monthly.map((r) => ({ k: r.month, v: r.gain }))
    : ch.quarterly.map((r) => ({ k: r.quarter, v: r.gain }));
  const el = $("#pmSvg");
  if (!rows.length) { el.innerHTML = `<p class="muted">Ainda não há pontos suficientes. A contagem começa em 21/11/2026 e cresce a cada dia.</p>`; return; }
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.v)));
  const W = 520, H = 160, P = 24, bw = (W - 2 * P) / rows.length;
  const bars = rows.map((r, i) => {
    const h = Math.abs(r.v) / max * (H / 2 - P), x = P + i * bw + bw * 0.15, w = bw * 0.7;
    const y = r.v >= 0 ? H / 2 - h : H / 2;
    const col = r.v >= 0 ? "#3ddc84" : "#ff5c5c";
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(h, 1).toFixed(1)}" fill="${col}"><title>${esc(r.k)}: ${fmt(r.v)} XP</title></rect>`;
  }).join("");
  const total = rows.reduce((a, r) => a + r.v, 0);
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Gráfico de XP">
      <line x1="${P}" x2="${W - P}" y1="${H / 2}" y2="${H / 2}" stroke="currentColor" opacity=".3"/>${bars}</svg>
    <div class="hint">Barras verdes: XP ganha. Vermelhas: XP perdida. Total no período: ${fmt(total)} XP.</div>`;
}

function paintPmChanges(list) {
  const el = $("#pmChanges");
  if (!list.length) { el.innerHTML = `<p class="muted">Nenhuma alteração registrada.</p>`; return; }
  el.innerHTML = list.map((m) => {
    const nome = GERAL_LABELS[m.category] || m.category;
    const cor = m.kind === "up" ? "#3ddc84" : "#ff5c5c";
    return `<div class="row" style="justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(128,128,128,.25)">
      <span>${brData(m.day)} · ${esc(nome)}</span><b style="color:${cor}">${m.delta > 0 ? "+" : ""}${fmt(m.delta)}</b></div>`;
  }).join("");
}

document.addEventListener("click", (e) => {
  const tab = e.target.closest("[data-rtab]"), dy = e.target.closest("[data-xdays]"), pl = e.target.closest("[data-player]"), pmc = e.target.closest("[data-pmc]");
  if (tab) return showRankTab(tab.dataset.rtab);
  if (dy) { S.xp.days = +dy.dataset.xdays; return loadXp(); }
  if (pl) { e.preventDefault(); return openPlayer(pl.dataset.player); }
  if (pmc) return paintPmChart(pmc.dataset.pmc);
  if (e.target.closest("#pmClose") || e.target.id === "playerModal") return $("#playerModal").classList.add("hidden");
  if (e.target.closest("#geralPrev")) { S.geral.page--; return loadGeral(); }
  if (e.target.closest("#geralNext")) { S.geral.page++; return loadGeral(); }
});
$("#geralMetric").addEventListener("change", (e) => { S.geral.metric = e.target.value; S.geral.page = 1; loadGeral(); });

/* ---------- 0.23.0: 🤝 substituições (link de envio e jogador autorizado) ---------- */
const SUB_SCOPES = [["solo", "Hunt solo (Stacker)"], ["party", "Lootsplit e sessão da PT"], ["boss", "Bosses"]];
const SUB_HOURS = { 6: "6 horas", 24: "24 horas", 72: "3 dias", 168: "7 dias" };
const LINK_STATE = { active: "✔ valendo", used: "envios esgotados", expired: "venceu", revoked: "cancelado" };
const PLAYED_KIND = { solo: "Hunt solo", boss: "Bosses", hunt: "Lootsplit" };
const scopeName = (s) => (SUB_SCOPES.find(([k]) => k === s) || [s, s])[1];
/** Endereço público da página do link (no app de Windows, o do servidor). O código vai depois do #. */
const linkUrl = (token) => `${S.api || location.origin}/envio#${token}`;
const usesLeft = (n) => (n === 1 ? "1 envio restante" : `${n} envios restantes`);

async function loadSubs() {
  let d;
  try { d = await api("GET", "/api/subs"); }
  catch (err) { if (err.status !== 401) $("#subsLinks").innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  S.subs = d;
  const chars = (S.me && S.me.chars) || [];
  $("#subsCreate").innerHTML = !chars.length ? `<p class="muted">Vincule um personagem em 👤 Meus personagens primeiro.</p>`
    : `<p class="muted" style="margin:0 0 10px">Crie um link e mande para quem vai jogar. A pessoa cola o Hunt Analyser
        ou o Party Hunt Analyser e tudo fica salvo no seu personagem, sem ela precisar de conta.</p>
      <form class="subs-form" id="subsForm">
        <label><span>Personagem</span><select name="character">${chars.map((c) => `<option${c.name === S.nick ? " selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>
        <div><span class="muted" style="font-size:13px">O que a pessoa pode enviar</span>
          <div class="subs-scopes">${SUB_SCOPES.map(([k, t]) => `<label class="check-row"><input type="checkbox" name="scope" value="${k}" checked> ${t}</label>`).join("")}</div></div>
        <label><span>Validade</span><select name="hours">${d.hours.map((h) => `<option value="${h}"${h === 24 ? " selected" : ""}>${SUB_HOURS[h] || h + " h"}</option>`).join("")}</select></label>
        <label><span>Limite de envios</span><input name="max_uses" type="number" min="1" max="50" value="10" inputmode="numeric"></label>
        <label><span>Personagem de quem vai jogar (opcional)</span><input name="operator" maxlength="40" data-nick-ph autocomplete="off"></label>
        <div class="hint" style="margin:0">Com o nome, o 4rt3mi5 registra quem jogou e, se a pessoa tiver conta aqui, ela também
          envia logada na conta dela: tudo vai para o seu personagem, nunca para o dela.</div>
        <button class="btn" type="submit" style="margin-top:0">Criar link de envio</button>
        <div class="err" id="subsErr"></div></form>`;
  $("#subsLinks").innerHTML = d.links.length ? d.links.map((l) => `<div class="card">
      <div class="row"><b>${esc(l.character)}</b><span class="${l.state === "active" ? "pos" : "muted"}" style="font-size:13px">${LINK_STATE[l.state]}</span></div>
      <div class="muted" style="font-size:13px"><span>${esc(`${l.uses} de ${l.max_uses} envios`)}</span> · <span>${esc(`vale até ${when(l.expires_at)}`)}</span></div>
      ${l.operator ? `<div class="muted" style="font-size:13px">${esc(`Quem joga: ${l.operator}`)}</div>` : ""}
      <div class="chips" style="margin-top:6px">${l.scopes.map((s) => `<span class="chip">${esc(scopeName(s))}</span>`).join("")}</div>
      ${l.state === "active" ? `<div class="row" style="justify-content:flex-end; margin-top:6px"><button class="danger-link" data-link-revoke="${l.id}">Cancelar link</button></div>` : ""}</div>`).join("")
    : `<p class="muted">Nenhum link criado ainda.</p>`;
  $("#subsGrants").innerHTML = d.grants.length ? d.grants.map((g) => `<div class="card">
      <div class="row"><b>${esc(g.character)}</b><span class="muted" style="font-size:13px">${esc(`como ${g.as}`)}</span></div>
      <div class="muted" style="font-size:13px"><span>${esc(usesLeft(g.uses_left))}</span> · <span>${esc(`vale até ${when(g.expires_at)}`)}</span></div>
      ${g.scopes.includes("party") ? `<div class="hint">Lootsplit: envie normalmente em 💰 Lootsplit. O app reconhece o personagem na PT e salva para o dono.</div>` : ""}
      <div class="tagline-row">${g.scopes.includes("solo") ? `<button class="tagbtn" data-grant-send="solo" data-char="${esc(g.character)}">＋ Sessão do Stacker</button>` : ""}
        ${g.scopes.includes("boss") ? `<button class="tagbtn" data-grant-send="boss" data-char="${esc(g.character)}">＋ Sessão de boss</button>` : ""}</div></div>`).join("")
    : `<p class="muted">Ninguém autorizou um personagem seu. Quando alguém colocar o nome do seu personagem num link de envio, ele aparece aqui.</p>`;
  $("#subsPlayed").innerHTML = d.played.length ? `<div class="table-wrap"><table><tr><th>Personagem</th><th>Quando</th><th>Tempo</th><th>XP</th><th>Balance</th></tr>
      ${d.played.map((p) => `<tr><td>${esc(p.name)}<div class="muted" style="font-size:12px">${PLAYED_KIND[p.kind] || ""}</div></td>
        <td>${when(p.started_at)}</td><td>${dur(p.duration_seconds)}</td><td>${p.xp == null ? "—" : kk(p.xp)}</td>
        <td class="${(p.balance || 0) >= 0 ? "pos" : "neg"}">${p.balance == null ? "—" : kk(p.balance)}</td></tr>`).join("")}</table></div>
      <div class="hint">Só você vê. Aparece o que os donos marcaram como jogado por um personagem seu. No lootsplit, Balance é a parte de cada um.</div>`
    : `<p class="muted">Nada por aqui.</p>`;
  setBadge("subsBadge", 0);
  paintNickPh($("#subsCreate"));
}
document.addEventListener("submit", async (e) => {
  const f = e.target.closest("#subsForm");
  if (!f) return;
  e.preventDefault();
  const btn = f.querySelector("button[type=submit]"), err = $("#subsErr");
  err.textContent = "";
  const scopes = [...f.querySelectorAll("[name=scope]:checked")].map((x) => x.value);
  if (!scopes.length) { err.textContent = "Escolha o que a pessoa pode enviar."; return; }
  const body = { character: f.character.value, scopes, hours: +f.hours.value, max_uses: +f.max_uses.value || 10 };
  const op = f.operator.value.trim();
  if (op) body.operator = op;
  btn.disabled = true;
  try {
    const r = await api("POST", "/api/links", body);
    const url = linkUrl(r.token), until = when(r.link.expires_at);
    // a mensagem vai copiada (fora da tela): já sai no idioma escolhido
    const msg = I18N.t(`Link para enviar as hunts de ${r.link.character} no 4rt3mi5 (vale até ${until}): ${url} — abra, cole o Hunt Analyser ou o Party Hunt Analyser e toque em Enviar.`);
    $("#subsNew").innerHTML = `<div class="card" style="border-color:var(--gold)"><b>🔗 Link criado</b>
      <div class="subs-link" data-i18n-skip>${esc(url)}</div>
      <div class="row" style="gap:8px; justify-content:flex-start">
        <button class="copy" data-copy="${esc(url)}">Copiar link</button><button class="copy" data-copy="${esc(msg)}">Copiar mensagem pronta</button></div>
      <div class="hint">⚠️ O link só aparece agora. Mande só para quem vai jogar: quem tiver o link pode enviar hunts para o seu personagem até ele vencer.</div></div>`;
    f.operator.value = "";
    loadSubs();
    $("#subsNew").scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "center" });
  } catch (ex) { if (ex.status !== 401) err.textContent = ex.message; }
  finally { btn.disabled = false; }
});
document.addEventListener("click", async (e) => {
  const rv = e.target.closest("[data-link-revoke]"), gs = e.target.closest("[data-grant-send]");
  if (rv) {
    if (!confirm("Cancelar este link de envio? Quem tiver o link não vai mais conseguir enviar.")) return;
    rv.disabled = true;
    try { await api("DELETE", `/api/links/${rv.dataset.linkRevoke}`); loadSubs(); }
    catch (err) { rv.disabled = false; if (err.status !== 401) alert(err.message); }
  }
  if (gs) openGrantSend(gs.dataset.grantSend, gs.dataset.char);
});
/** Jogador autorizado: cola a sessão e ela vai para o personagem do dono. */
function openGrantSend(kind, char) {
  openModal(`<h3>${kind === "boss" ? "👑 Sessão de boss" : "📈 Sessão do Stacker"}</h3>
    <p class="muted" style="margin-top:0">${esc(`Vai para ${char}, marcada como jogada por você.`)}</p>
    ${kind === "boss" ? `<div class="seg" role="tablist" id="grantMode"><button data-gmode="solo" class="on" type="button">Solo</button><button data-gmode="party" type="button">Party</button></div>` : ""}
    <textarea id="grantText" spellcheck="false" style="margin-top:8px" placeholder="Session data: From ... to ...&#10;Session: 01:30h&#10;..."></textarea>
    <button class="btn2 paste-btn" data-paste-into="grantText" data-paste-err="grantErr" type="button">📋 Colar da área de transferência</button>
    <div class="actions"><button class="btn" id="grantSave" type="button" data-kind="${kind}" data-char="${esc(char)}">Enviar</button><button class="btn2" data-close-modal type="button">Cancelar</button></div>
    <div class="err" id="grantErr"></div>`);
}
document.addEventListener("click", async (e) => {
  const m = e.target.closest("[data-gmode]");
  if (m) { document.querySelectorAll("[data-gmode]").forEach((x) => x.classList.toggle("on", x === m)); return; }
  const b = e.target.closest("#grantSave");
  if (!b) return;
  const raw = $("#grantText").value.trim();
  if (!raw) { $("#grantErr").textContent = "Cole o Hunt Analyser primeiro."; return; }
  b.disabled = true; $("#grantErr").textContent = "";
  try {
    const boss = b.dataset.kind === "boss";
    const mode = (document.querySelector("[data-gmode].on") || {}).dataset?.gmode || "solo";
    const r = await api("POST", boss ? "/api/bosses/session" : "/api/stacker",
      boss ? { raw_text: raw, nickname: S.nick, mode, for_char: b.dataset.char } : { raw_text: raw, nickname: S.nick, for_char: b.dataset.char });
    openModal(`<div class="banner ok">${r.created ? esc(`Enviado para ${r.saved_as} ✔`) : "Essa sessão já estava salva ✔"}</div>
      <div class="actions"><button class="btn2" data-close-modal type="button">Ok</button></div>`);
    loadSubs();
  } catch (err) {
    b.disabled = false;
    if (err.status !== 401) $("#grantErr").innerHTML = `${esc(err.message)}${err.hint ? `<div class="hint">${esc(err.hint)}</div>` : ""}`;
  }
});

/** 0.23.0: avisos do Início — o que chegou pelo link de envio e tentativa de vincular um personagem seu. */
async function subsNotices() {
  const me = await api("GET", "/api/me").catch(() => null);
  if (!me) return "";
  S.me = me;
  setBadge("subsBadge", me.link_sends || 0);
  let out = "";
  if (me.link_sends) out += `<div class="banner ok">🤝 ${esc(me.link_sends === 1 ? "1 envio chegou pelo seu link nas últimas 24 horas." : `${me.link_sends} envios chegaram pelo seu link nas últimas 24 horas.`)}
    <button class="link" data-page-link="subs" style="display:block">Ver em 🤝 Substituições</button></div>`;
  const seen = (await kv.get("claims_seen")) || "";
  const fresh = (me.char_claims || []).filter((c) => c.at > seen);
  if (fresh.length) {
    const names = fresh.map((c) => (me.chars.find((x) => x.name.toLowerCase() === c.name_key) || { name: c.name_key }).name);
    out += `<div class="banner bad"><b>⚠️ ${esc(names.length === 1 ? `Alguém tentou vincular ${names[0]} em outra conta do 4rt3mi5.` : `Alguém tentou vincular ${names.join(", ")} em outra conta do 4rt3mi5.`)}</b>
      <div class="hint">O personagem continua só seu: ninguém mais consegue usá-lo aqui. Se você passou a conta do Tibia para alguém,
        apague do comentário do personagem qualquer código 4RT3MI5 e troque a senha do Tibia.</div>
      <button class="link" data-page-link="chars" style="display:block; margin-top:6px">Ver em 👤 Meus personagens</button>
      <button class="btn2" style="margin-top:8px" data-claims-ok="${esc(fresh.map((c) => c.at).sort().pop())}">Entendi</button></div>`;
  }
  return out;
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-claims-ok]");
  if (!b) return;
  kv.set("claims_seen", b.dataset.claimsOk);
  b.closest(".banner").remove();
});

/** Sessão recém-enviada x sua média na mesma hunt. */
function compareBanner(c) {
  if (!c) return "";
  if (!c.sessions) return `<div class="card">📊 Sua primeira sessão em <b>${esc(c.place)}</b> (com 10 min ou mais):
    ${fmt(c.xp_h)} XP/h e ${fmt(c.gold_h)} gp/h de balance. As próximas vão ser comparadas com ela.</div>`;
  const line = (label, v, avg, pct) => {
    const cls = pct == null ? "muted" : pct >= 0 ? "pos" : "neg";
    const txt = pct == null ? "" : pct === 0 ? "igual à média" : `${Math.abs(pct)}% ${pct > 0 ? "acima" : "abaixo"} da média`;
    return `<div class="row"><span>${label}: <b>${fmt(v)}</b> <span class="muted">(média ${fmt(avg)})</span></span><b class="${cls}">${txt}</b></div>`;
  };
  return `<div class="card"><b>📊 Comparada com a sua média em ${esc(c.place)}</b>
    <div class="muted" style="font-size:13px; margin-bottom:6px">Média das suas outras ${c.sessions} ${c.sessions === 1 ? "sessão" : "sessões"} lá (10 min ou mais).</div>
    ${line("XP/h", c.xp_h, c.avg_xp_h, c.xp_pct)}${line("Balance/h", c.gold_h, c.avg_gold_h, c.gold_pct)}</div>`;
}
/* ---------- avisos de venda, metas, previsão, recordes, lista de venda ---------- */
/* ---------- 👑 rotação de bosses (solo / party) ---------- */
S.btab = "solo";
function showBossTab(tab) {
  S.btab = tab === "party" ? "party" : "solo";
  document.querySelectorAll("#bossTabs [data-btab]").forEach((b) => {
    const on = b.dataset.btab === S.btab;
    b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on));
  });
  // 0.22.2: Solo = Boss Session Stacker (a sua sessão, só sua) · Party = Lootsplit de bosses (quem paga quem, para toda a PT)
  const party = S.btab === "party";
  $("#bossTitle").textContent = party ? "Lootsplit de bosses" : "Boss Session Stacker";
  $("#bossIntro").textContent = party
    ? "👥 O lootsplit de cada luta aparece para todos da PT. 🔒 A sua sessão (Hunt Analyser) só você vê."
    : "🧍 As suas lutas solo. 🔒 Só você vê.";
  // 0.36.9: o campo aceita os dois textos e manda cada um para o lugar certo
  $("#bossLabel").textContent = party ? "Cole o Party Hunt Analyser da luta (ou o seu Hunt Analyser)" : "Cole o Hunt Analyser da luta";
  $("#bossText").placeholder = party ? "Session data: From ... to ...\nSession: 00:25h\nLoot Type: Leader\n..."
    : "Session data: From ... to ...\nSession: 00:25h\nRaw XP Gain: ...\nKilled Monsters:\n  1x Grand Master Oberon";
  $("#bossBtn").textContent = party ? "Calcular e enviar" : "Salvar sessão de boss";
  $("#bossNew").textContent = party ? "＋ Nova luta" : "＋ Nova sessão de boss";
  $("#bossAsk").innerHTML = "";
  S.bossFormOpen = false;
}
/** 0.35.2: o campo de colar aparece direto só quando ainda não há nada salvo (ou quando a pessoa pediu / já digitou). */
function paintBossForm(hasItems) {
  const open = S.bossFormOpen || !hasItems || !!$("#bossText").value.trim();
  $("#bossForm").classList.toggle("hidden", !open);
  $("#bossNew").classList.toggle("hidden", open);
}
$("#bossNew").addEventListener("click", () => {
  S.bossFormOpen = true;
  paintBossForm(true);
  $("#bossText").focus();
});
$("#bossTabs").addEventListener("click", (e) => { const b = e.target.closest("[data-btab]"); if (b) showBossTab(b.dataset.btab); });

const BOSS_CLASS = { Nemesis: "nemesis", Archfoe: "archfoe", Bane: "bane" };
function bossTag(b) {
  return `<span style="display:inline-flex; align-items:center; gap:6px">${creatureLink(b.name, `${creatureImg(b.key || b.name)}<b>${esc(b.name)}</b>`)}`
    + `${b.class ? `<span class="boss-class ${BOSS_CLASS[b.class] || ""}">${esc(b.class)}</span>` : ""}</span>`;
}
function bossChips(list) {
  return list.length ? `<div class="chips">${list.map((b) => wikiLink(wikiTitle(b.name), `${creatureImg(b.key || b.name)}${fmt(b.count)}x ${esc(b.name)}`, 'class="chip wiki-link" style="display:inline-flex; align-items:center; gap:6px"', "creature")).join("")}</div>`
    : `<span class="muted">nenhum boss reconhecido</span>`;
}
function bossTable(list) {
  if (!list.length) return `<p class="muted">Nenhum boss reconhecido ainda.</p>`;
  return `<div class="table-wrap"><table><tr><th>Boss</th><th>Kills</th><th>Loot</th><th>Último</th></tr>
    ${list.map((b) => `<tr><td>${bossTag(b)}${b.from_hunts ? `<div class="muted" style="font-size:12px">${b.from_hunts} em hunts do Stacker</div>` : ""}</td>
      <td>${fmt(b.kills)}</td><td>${b.value ? kk(b.value) : "—"}</td><td>${b.last ? esc(dayLabel(b.last.slice(0, 10))) : "—"}</td></tr>`).join("")}
  </table></div>`;
}
function bossSessionItem(s) {
  const party = s.party ? `<div class="muted" style="font-size:13px">👥 Lootsplit da party: <b class="${s.party.profit_each >= 0 ? "gold" : "neg"}">${kk(s.party.profit_each)} para cada</b> (${s.party.players_count} jogadores)</div>`
    : s.mode === "party" ? `<div class="muted" style="font-size:13px">👥 Party sem lootsplit (guardada só para você)</div>` : "";
  // 0.36.9: o boss vem primeiro; a data e os números na linha de baixo
  const head = s.bosses.length ? `👑 ${s.bosses.map((b) => b.name).join(", ")}` : s.rotation ? tf("👑 Rotação {0}", s.rotation.name.replace(/^Rotação /, "")) : T("👑 Nenhum boss reconhecido");
  return `<details class="card" data-k="bsess:${s.id}"><summary>
      <div class="row"><b data-i18n-skip>${esc(head)}</b><span class="${s.balance >= 0 ? "pos" : "neg"}">${kk(s.balance)}</span></div>
      ${s.other_player ? `<div><span class="who other" style="margin-left:0">${s.played_by ? esc(`🤝 Jogada por ${s.played_by}`) : "🤝 Jogada por outra pessoa"}</span></div>` : ""}
      <div class="muted" style="font-size:13px">${when(s.started_at)} · ${dur(s.duration_seconds)}${s.loot_value ? " · loot ≈ " + kk(s.loot_value) : ""}</div>
      ${s.bosses.length && s.rotation ? rotationLine(s.rotation) : ""}
      ${party}
    </summary>${bossSessionBody(s)}</details>`;
}
/** Números, itens e ações de uma sessão de boss (no cartão dela ou dentro do lootsplit da luta). */
function bossSessionBody(s) {
  return `<div style="margin-top:10px">${bossChips(s.bosses)}</div>
    <div style="margin-top:10px">${statGrid([
      ["XP", fmt(s.xp)], ["Balance", fmt(s.balance) + " gp"], ["Supplies", fmt(s.supplies) + " gp"],
      ["Lucro pelos preços do app", fmt(s.net_profit) + " gp", s.net_profit >= 0 ? "pos" : "neg"],
      ["Damage", fmt(s.damage)], ["Healing", fmt(s.healing)],
    ])}</div>
    <div class="hint">${esc(T("Balance é o valor do Tibia. O lucro pelos preços do app usa o preço de NPC ou a média que os jogadores informam."))}</div>
    ${s.loot.length ? `<h2>Itens coletados</h2>${itemList(s.loot, 999)}` : ""}
    ${s.kills.length ? `<h2>Criaturas mortas</h2>${killChips(s.kills)}` : ""}
    ${s.vault ? vaultBlock(s.vault) : ""}
    ${gearBox(s, "boss", s.id)}
    ${playerMarkBox("boss", s)}
    ${s.can_delete ? `<div style="margin-top:10px"><button class="danger-link" data-del-boss-session="${s.id}">🗑 Apagar esta sessão de boss</button></div>` : ""}`;
}
/** 0.36.9: um cartão por luta, na ordem do que a pessoa faz: o seu acerto, os outros acertos, os jogadores,
 *  gráfico/compartilhar, o que cada um juntou (a sua sessão e o Input Analyser), o cofre e, por último, os ajustes. */
function bossHuntItem(h, own = []) {
  h.kind = "boss";
  const v = view(h, S.nick);
  const bosses = [...new Set([...(h.boss_names || []), ...own.flatMap((s) => (s.bosses || []).map((b) => b.name))])];
  const rot = h.rotation ? tf("👑 Rotação {0}", h.rotation.name.replace(/^Rotação /, "")) : "";
  const head = rot || (bosses.length ? `👑 ${bosses.join(", ")}` : T("👑 Luta de boss"));
  const dup = h.dup_of ? ((S.boss && S.boss.hunts) || []).find((x) => x.id === h.dup_of) : null;
  return `<details class="card boss-split" data-k="bhunt:${h.id}"><summary>
      <div class="row"><b data-i18n-skip>${esc(head)}</b>${settleTag(v)}</div>
      ${rot && bosses.length ? `<div class="muted" style="font-size:13px" data-i18n-skip>${esc(bosses.join(", "))}</div>` : ""}
      ${!bosses.length ? `<div class="muted" style="font-size:12px">${esc(T("Os bosses aparecem quando alguém da PT junta o Hunt Analyser."))}</div>` : ""}
      <div class="row muted" style="font-size:13px"><span>${when(h.started_at)} · ${dur(h.duration_seconds)} · <span title="${esc(tf("{0} jogadores", h.players_count))}">👥 ${h.players_count}</span></span>
        <span class="${h.profit_each >= 0 ? "gold" : "neg"}" style="white-space:nowrap">${kk(h.profit_each)} cada</span></div>
      ${dup ? `<div class="dup-tag">👯 ${esc(T("Parece repetida"))}</div>` : ""}
    </summary>
    ${dup ? `<div class="banner warn">👯 ${esc(tf("Parece a mesma luta do lootsplit de {0} (mesma PT, mesmo horário).", new Date(dup.started_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })))}
      <div class="hint">${esc(T("Os lucros contam duas vezes. Quem enviou a repetida pode apagá-la em ⚙️ Ajustes, no fim do cartão."))}</div></div>` : ""}
    ${claimBanner(h)}${settleBoard(h, S.nick)}${rulesLine(h)}
    <h2>👥 Jogadores</h2>${partyTable(h, S.nick)}
    <div class="boss-tools">${chartToggle(h, S.nick)} ${shareMenuButton(h)}</div>
    ${bossShared(h, own)}
    ${h.vault ? vaultBlock(h.vault) : ""}
    ${lootAdjust(h)}</details>`;
}
/** 0.36.9: 📎 o que a PT juntou à luta: a sua sessão (só você vê), o Input Analyser de cada um e os botões do que falta. */
function bossShared(h, own) {
  const me = h.players.find((p) => nk(p.name) === nk(S.nick) && isMine(p.name)) || h.players.find((p) => isMine(p.name));
  const others = (h.members || []).filter((m) => !isMine(m));
  const inputs = (h.inputs || []).map((i) => inputBlock(i, i.name)).join("");
  const hasInput = me && (h.inputs || []).some((i) => nk(i.name) === nk(me.name));
  const btns = [
    me && !own.length && ptype() !== "novato" ? `<button class="tagbtn" data-add="boss:${h.id}:session">＋ ${esc(T("Meu Hunt Analyser desta luta"))}</button>` : "",
    me && canShare() && !hasInput ? `<button class="tagbtn" data-add="boss:${h.id}:input" title="${INPUT_LOCK_TIP}">＋ ${esc(T("Meu Input Analyser desta luta"))}</button>` : "",
  ].join("");
  if (!own.length && !others.length && !inputs && !btns) return "";
  return `<h2>📎 ${esc(T("Juntado pela PT"))}</h2>
    ${others.length ? `<div class="hint">${esc(tf("Também juntaram a sessão desta luta: {0}", others.join(", ")))}</div>` : ""}
    ${own.length ? `<details class="card sub" data-k="bhown:${h.id}"><summary class="row"><b>🧍 Sua sessão desta luta</b><span class="muted">🔒 ▾</span></summary>
        ${own.map(bossSessionBody).join("")}</details>` : ""}
    ${inputs ? `<details class="card sub" data-k="bhin:${h.id}"><summary class="row"><b>🛡️ ${esc(T("Input Analyser da luta"))}</b><span class="muted">${(h.inputs || []).length} ▾</span></summary>${inputs}</details>` : ""}
    ${btns ? `<div class="tagline-row">${btns}</div>` : ""}`;
}
/** 0.36.7: 🛡️ Input Analyser de cada um da PT na luta de boss, e o botão para juntar o seu (Player Hardcore). */
function bossInputs(h) {
  if (!h.id) return "";
  const list = (h.inputs || []).map((i) => inputBlock(i, i.name)).join("");
  const me = h.players.find((p) => nk(p.name) === nk(S.nick) && isMine(p.name)) || h.players.find((p) => isMine(p.name));
  const has = me && (h.inputs || []).some((i) => nk(i.name) === nk(me.name));
  const btn = me && canShare() && !has ? `<button class="tagbtn" data-add="boss:${h.id}:input" title="${INPUT_LOCK_TIP}">＋ ${esc(T("Meu Input Analyser desta luta"))}</button>` : "";
  if (!list && !btn) return "";
  return `<h2>🛡️ ${esc(T("Input Analyser da luta"))}</h2>${list}${btn ? `<div class="tagline-row">${btn}</div>` : ""}`;
}
/** 0.36.9: o que falta depois de colar o Party Hunt Analyser (o cartão da luta, logo abaixo, já vem aberto). */
function bossNextStep(h) {
  if (!h.id || !h.players.some((p) => isMine(p.name)) || ptype() === "novato") return "";
  const btns = [`<button class="btn2" data-add="boss:${h.id}:session" type="button">📈 ${esc(T("Meu Hunt Analyser"))}</button>`,
    canShare() ? `<button class="btn2" data-add="boss:${h.id}:input" type="button">🛡️ Input Analyser</button>` : ""].join("");
  return `<div class="card" id="bossNext"><b>⚔️ ${esc(T("Quer completar?"))}</b>
    <p class="muted" style="margin:4px 0 0">${esc(T("Junte o seu Hunt Analyser desta luta: os bosses, os itens e as criaturas entram no seu histórico. Só você vê."))}</p>
    <div class="row2" style="margin-top:8px">${btns}</div></div>`;
}
/** 0.36.9: 📊 números de todas as lutas (solo, party e bosses das hunts do Stacker), recolhidos no fim da tela. */
function bossStats(d) {
  if (!d.bosses.length && !d.rare_drops.length && !d.items.length) return "";
  const rare = new Set(d.rare_drops.map((r) => r.key));
  const items = d.items.filter((it) => !rare.has(it.key));  // o drop raro já aparece na lista dele
  return `<details class="card" data-k="bstats"><summary class="row"><b>📊 ${esc(T("Estatísticas de bosses"))}</b><span class="muted">▾</span></summary>
    <div class="hint" style="margin-top:4px">${esc(T("Todas as suas lutas: solo, party e os bosses mortos nas hunts do Stacker."))}</div>
    <h2>Bosses</h2>${bossTable(d.bosses)}
    ${rareBlock(d.rare_drops, true)}
    ${items.length ? `<h2>Itens dos bosses</h2>${itemList(items)}` : ""}</details>`;
}
/* ---------- 0.23.0: 👑 rotações e 🗃️ cofre da rotação ---------- */
/** "Rotação Bastions: Cobra Bastion" -> linha com a coroa (o nome dos bosses fica como no jogo). */
function rotationLine(r) {
  if (!r) return "";
  return `<div class="rot-name" data-i18n-skip>${esc(tf("👑 Rotação {0}", r.name.replace(/^Rotação /, "")))}</div>`;
}
function rotationsBlock(list, mode) {
  const rows = (list || []).filter((r) => r.mode === mode).slice(0, 15);
  if (!rows.length) return "";
  return `<details class="card" data-k="rot:${mode}"><summary class="row"><b>📅 Bosses por dia</b><span class="muted">${rows.length} ▾</span></summary>
    ${rows.map((r) => `<div class="row" style="padding:6px 0; border-bottom:1px solid var(--line)">
      <span><b>${esc(dayLabel(r.day))}</b> · <span data-i18n-skip>${esc(tf("👑 Rotação {0}", r.name.replace(/^Rotação /, "")))}</span>
        <div class="muted" style="font-size:12px">${r.groups.map((g) => esc(g.quest)).join(" · ")}</div></span>
      ${mode === "party" ? `<span class="muted">${esc(tf("{0} sessões", r.sessions))}</span>` : `<span class="${r.balance >= 0 ? "pos" : "neg"}">${kk(r.balance)}</span>`}</div>`).join("")}
    <div class="hint">${esc(T("Os bosses de cada dia, agrupados como a comunidade chama (ex.: Bastions, GT)."))}</div></details>`;
}
/** Taxa do Market pela regra atual (a mesma conta do servidor). */
function marketFee(total) {
  const r = (S.boss && S.boss.fee) || { pct: 2.5, cap: 2500000, min: 20 };
  return total > 0 ? Math.min(r.cap, Math.max(r.min, Math.floor(total * r.pct / 100))) : 0;
}
const VAULT_STATUS = { stock: "📦 no estoque", sold: "✔ vendido", used: "🔨 usado" };
const vref = (v) => `${v.ref.kind}:${v.ref.id}`;
const VAULTS = new Map();  // "kind:id" -> cofre mostrado
function vaultTransfers(kind, id, list) {
  if (!list.length) return "";
  return `<div style="margin-top:6px">${list.map((t) => {
    const mine = isMine(t.payer) || isMine(t.receiver);
    const mark = t.paid_at ? `<span class="pos" style="font-size:13px">${esc(`✔ pago ${new Date(t.paid_at).toLocaleDateString("pt-BR")}`)}</span>`
      : mine ? `<button class="btn2 vbtn" data-vpaid="${kind}:${id}" data-payer="${esc(t.payer)}" data-receiver="${esc(t.receiver)}">${isMine(t.payer) ? "✔ Já paguei" : "✔ Recebi"}</button>`
      : `<span class="muted" style="font-size:13px">⏳ falta pagar</span>`;
    return `<div class="tx"><div class="row"><span><b>${esc(t.payer)}</b> → <b>${esc(t.receiver)}</b>${subTag(t.receiver)}</span><b class="gold">${fmt(t.amount)} gp</b></div>
      <div class="row"><code>${esc(t.command)}</code>${t.paid_at ? "" : `<button class="copy" data-copy="${esc(t.command)}">Copiar</button>`}</div>
      <div class="row" style="justify-content:flex-end">${mark}</div></div>`;
  }).join("")}</div>`;
}
let VAULT_SUBS = [];
const subTag = (name) => (VAULT_SUBS.some((s) => s.toLowerCase() === String(name).toLowerCase()) ? `<span class="who sub">🔁 substituto</span>` : "");
/** Prévia da venda: taxa, líquido e quanto fica para cada um (atualiza enquanto digita). */
function sellPreview(total, withFee, members, cost = 0) {
  if (!(total > 0)) return "";
  const fee = withFee ? marketFee(total) : 0, net = total - fee - cost, each = Math.floor(net / Math.max(1, members));
  return `<span>${esc(`Taxa do Market: ${fmt(fee)} gp`)}</span> · <span>${esc(`Líquido: ${fmt(net)} gp`)}</span>`
    + (members > 1 ? ` · <b class="gold">${esc(`${fmt(each)} gp para cada um`)}</b>` : "");
}
/** 0.32.2: quadro com o valor do item em Tibia Coin (convertido do valor em gold coins). */
function tcBox(gp, what) {
  if (!(gp > 0)) return "";
  const r = tcRateOf();
  if (!r) return "";
  return `<div class="tcbox" data-i18n-skip>${esc(tf("🪙 {0}: {1} Tibia Coin ({2})", T(what), tcNum(gp / r), fmt(gp) + " gp"))}</div>`;
}
/** 0.36.9: transferências do cofre que ainda faltam e são suas (para o topo da tela e a bolinha do menu). */
function vaultPending(v) {
  const out = { pay: 0, get: 0, n: 0 };
  if (!v) return out;
  [...v.drops, ...v.crafts].forEach((x) => (x.transfers || []).forEach((t) => {
    if (t.paid_at || (isMine(t.payer) && isMine(t.receiver))) return;  // entre os seus personagens não é acerto
    if (isMine(t.payer)) { out.pay += t.amount; out.n++; } else if (isMine(t.receiver)) { out.get += t.amount; out.n++; }
  }));
  return out;
}
function vaultBlock(v, open = false) {
  VAULTS.set(vref(v), v);
  VAULT_SUBS = v.subs || [];
  const n = v.members.length, mineIn = v.members.some(isMine), each = n > 1;
  // padrão dos seletores: o personagem ativo (se estava na rotação), senão o primeiro personagem seu
  const me = v.members.find((m) => m.toLowerCase() === (S.nick || "").toLowerCase()) || v.members.find(isMine);
  const memberOpts = v.members.map((m) => `<option${m === me ? " selected" : ""}>${esc(m)}</option>`).join("");
  const drops = v.drops.map((d) => {
    const sold = d.status === "sold";
    return `<div class="vault-row" data-vdrop="${d.id}">
      <div class="row"><b>${fmt(d.qty)}x ${wikiLink(d.item)}</b><span class="muted" style="font-size:13px">${VAULT_STATUS[d.status]}</span></div>
      <div class="muted" style="font-size:13px"><span>${esc(`dropou: ${d.dropped_by}`)}</span> · <span>${esc(dayLabel(d.dropped_on))}</span>${d.estimate && !sold ? ` · <span>${esc(`≈ ${fmt(d.estimate)} gp`)}</span>` : ""}</div>
      ${sold ? `<div style="font-size:14px; margin-top:4px"><span>${esc(`Vendido por ${fmt(d.sold_total)} gp`)}</span>${d.market_fee ? ` · <span>${esc(`taxa ${fmt(d.fee)} gp`)}</span>` : ""}
        · <span>${esc(`líquido ${fmt(d.net)} gp`)}</span>${each ? ` · <b class="gold">${esc(`${fmt(d.each)} gp para cada um`)}</b>` : ""}</div>
        ${tcBox(d.sold_total, "vendido")}${vaultTransfers("drop", d.id, d.transfers)}` : ""}
      ${d.can_edit && d.status === "stock" ? `<div class="vault-actions">
          <label class="vault-price"><span>${esc(T("Preço de cada (gp)"))}</span>
            <input type="number" min="0" step="1" inputmode="numeric" placeholder="—" value="${d.price_each ?? ""}" data-vprice-in="${d.id}" aria-label="Preço de cada (gp)"></label>
          <button class="btn2 vbtn" data-vsell-open="${d.id}">💰 Vendi</button></div>
        <div class="vault-sell hidden" data-vsell-box="${d.id}">
          <input type="number" min="1" step="1" inputmode="numeric" placeholder="Vendido por quanto (total, gp)" data-vtotal data-tc-gp aria-label="Vendido por quanto (total, gp)">${tcAfter()}
          <label class="check-row"><input type="checkbox" data-vfee checked> Taxa do Market</label>
          <div class="hint" data-vpreview data-members="${n}"></div>
          <button class="btn2 vbtn" data-vsell="${d.id}">Confirmar venda</button></div>
        ${d.can_delete ? `<div class="vault-foot"><button class="danger-link" data-vdel="${d.id}">Apagar</button></div>` : ""}` : ""}
      ${d.can_delete && sold ? `<button class="link" style="font-size:13px" data-vstock="${d.id}">desfazer venda</button>` : ""}</div>`;
  }).join("");
  const crafts = v.crafts.map((c) => `<div class="vault-row">
      <div class="row"><b>${esc(`🔨 ${c.label} → ${c.result || "?"}`)}</b><span class="muted" style="font-size:13px">${esc(`fica com ${c.seller}`)}</span></div>
      <div class="muted" style="font-size:13px"><span>Do estoque:</span> ${esc(c.used.map((u) => `${u.item} ${u.code} (${dayLabel(u.dropped_on)}, ${u.dropped_by})`).join(", ") || "—")}${c.bought.length
        ? ` · <span>Compradas:</span> ${esc(c.bought.map((b) => `${b.item} (${fmt(b.cost)} gp)`).join(", "))}` : ""}</div>
      ${c.sold_total ? `<div style="font-size:14px; margin-top:4px"><span>${esc(`Vendido por ${fmt(c.sold_total)} gp`)}</span>${c.market_fee ? ` · <span>${esc(`taxa ${fmt(c.fee)} gp`)}</span>` : ""}
        ${c.cost ? ` · <span>${esc(`runas compradas ${fmt(c.cost)} gp`)}</span>` : ""} · <span>${esc(`líquido ${fmt(c.net)} gp`)}</span>
        ${each ? ` · <b class="gold">${esc(`${fmt(c.each)} gp para cada um`)}</b>` : ""}</div>${tcBox(c.sold_total, "vendido")}${vaultTransfers("craft", c.id, c.transfers)}`
        : `<div class="hint">Ainda não vendido.</div>`}
      ${c.can_edit ? `<div class="vault-actions" data-vcraft-box="${c.id}">
          <input type="number" min="1" step="1" inputmode="numeric" placeholder="Vendido por quanto (total, gp)" value="${c.sold_total ?? ""}" data-vtotal data-tc-gp aria-label="Vendido por quanto (total, gp)">${tcAfter(c.sold_total)}
          <label class="check-row"><input type="checkbox" data-vfee${c.sold_total ? (c.market_fee ? " checked" : "") : " checked"}> Taxa do Market</label>
          <button class="btn2 vbtn" data-vcraft-sell="${c.id}">Salvar venda</button>
          <div class="hint" data-vpreview data-members="${n}" data-cost="${c.cost}"></div></div>
        ${c.can_delete ? `<div class="vault-foot"><button class="danger-link" data-vcraft-del="${c.id}">Desfazer o craft</button></div>` : ""}` : ""}</div>`).join("");
  const sets = Object.entries(v.sets).map(([key, s]) => {
    const have = Object.values(s.have).filter((x) => x > 0).length, total = Object.keys(s.have).length;
    return `<div class="vault-set"><b>${esc(`🧩 ${s.label}: ${have} de ${total} no estoque`)}</b>
      ${s.missing.length ? `<div class="muted" style="font-size:13px">${esc(`Faltam: ${s.missing.join(", ")}`)}</div>` : `<div class="pos" style="font-size:13px">${esc(T("Conjunto completo ✔"))}</div>`}
      ${mineIn ? `<button class="btn2 vbtn" style="margin-top:8px" data-vcraft-open="${vref(v)}" data-set="${key}">🔨 Craftar</button>` : ""}</div>`;
  }).join("");
  // 0.36.9: o resumo fica no título; vazio, o cofre é só o botão de guardar
  const stock = v.drops.filter((d) => d.status === "stock"), worth = stock.reduce((a, d) => a + (d.estimate || 0), 0);
  const pend = vaultPending(v);
  const bits = [v.drops.length ? `${v.drops.length} ${v.drops.length === 1 ? "item" : "itens"}` : "", worth ? `≈ ${kk(worth)}` : "",
    pend.n ? tf("{0} a acertar", pend.n) : ""].filter(Boolean);
  const title = v.ref.kind === "session" ? "🗃️ Cofre da sessão" : "🗃️ Cofre da luta";
  return `<details class="card vault"${open ? " open" : ""} data-vault="${vref(v)}"><summary class="row"><b>${title}</b>
      <span class="muted" data-i18n-skip>${esc(bits.join(" · "))} ▾</span></summary>
    ${each ? `<div class="hint" style="margin-bottom:6px">👥 ${esc(T("Divide entre:"))} ${v.members.map((m) => `${esc(m)}${subTag(m)}`).join(", ")}</div>` : ""}
    ${drops || `<p class="muted">${esc(T("Nenhum item guardado. Guarde aqui o que dropou para vender ou craftar depois."))}</p>`}
    ${sets}${crafts}
    ${mineIn ? `<button class="btn2 vbtn" type="button" data-vadd-open="${vref(v)}">＋ Guardar item</button>
      <form class="vault-add hidden" data-vadd="${vref(v)}">
        <label class="vault-label">${esc(T("Item"))}<input name="item" maxlength="60" placeholder="Ex.: Icy Crypt Rune" list="vaultItems" required></label>
        <div class="vault-pair">
          <label class="vault-label">${esc(T("Quantidade"))}<input name="qty" type="number" min="1" max="1000" value="1" inputmode="numeric"></label>
          <label class="vault-label">${esc(T("Dia do drop"))}<input name="dropped_on" type="date" value="${esc(String(v.day).slice(0, 10))}"></label></div>
        <label class="vault-label">${esc(T("Quem dropou / está com o item"))}<select name="dropped_by">${memberOpts}</select></label>
        <label class="vault-label">${esc(T("Preço de cada (gp, opcional)"))}<input name="price_each" type="number" min="0" step="1" inputmode="numeric"></label>
        <button class="btn2 vbtn" type="submit">＋ Guardar item</button></form>` : ""}
    <details class="vault-how"><summary class="link">ⓘ ${esc(T("Como funciona o cofre"))}</summary>
      <p class="hint">${esc(T("Guarde os drops para vender ou craftar depois, inclusive os que caíram para outro membro. A divisão é entre quem estava nesta luta, mesmo que a venda seja meses depois. Quem registrou o item ou quem está com ele muda o preço e marca a venda."))}</p>
      ${tcRateOf() ? "" : `<div class="hint">🪙 <span>Para ver os valores também em Tibia Coin, informe quanto ela vale em</span> <button class="link" data-page-link="chars">👤 <span>Meus personagens</span></button>.</div>`}</details>
    <div class="err" data-vault-err="${vref(v)}"></div></details>`;
}
/** Sugestões do campo de item: as Crypt Runes. */
document.body.insertAdjacentHTML("beforeend", `<datalist id="vaultItems">${["Ancient Crypt Rune", "Deathly Crypt Rune", "Fiery Crypt Rune",
  "Icy Crypt Rune", "Necromantic Crypt Rune"].map((i) => `<option value="${i}">`).join("")}</datalist>`);
function paintPreview(box) {
  const pv = box.querySelector("[data-vpreview]");
  if (!pv) return;
  const total = +(box.querySelector("[data-vtotal]") || {}).value || 0, fee = (box.querySelector("[data-vfee]") || {}).checked;
  let cost = +pv.dataset.cost || 0;
  box.querySelectorAll("[data-vbought]").forEach((i) => { if (!i.classList.contains("hidden")) cost += +i.value || 0; });
  pv.innerHTML = sellPreview(total, fee, +pv.dataset.members || 1, cost);
}
document.addEventListener("input", (e) => {
  const box = e.target.closest("[data-vsell-box],[data-vcraft-box],[data-vset]");
  if (box) paintPreview(box);
});
document.addEventListener("change", (e) => {
  const price = e.target.closest("[data-vprice-in]");  // 0.36.9: o preço salva sozinho, como no cofre da party
  if (price) {
    const ref = price.closest("[data-vault]").dataset.vault, v = price.value;
    vaultCall(ref, "POST", `/api/vault/drops/${price.dataset.vpriceIn}`, { action: "price", price_each: v === "" ? null : +v });
    return;
  }
  const box = e.target.closest("[data-vsell-box],[data-vcraft-box],[data-vset]");
  if (box && e.target.matches("[data-vfee]")) paintPreview(box);
});
async function vaultCall(ref, method, path, body) {
  const err = document.querySelector(`[data-vault-err="${ref}"]`);
  if (err) err.textContent = "";
  try {
    const v = await api(method, path, body);
    const el = document.querySelector(`[data-vault="${ref}"]`);
    if (el) {
      const open = [...el.querySelectorAll("[data-vsell-box]:not(.hidden)")].map((b) => [b.dataset.vsellBox,
        (b.querySelector("[data-vtotal]") || {}).value, (b.querySelector("[data-vfee]") || {}).checked]);
      el.outerHTML = vaultBlock(v, true);
      open.forEach(([id, total, fee]) => {  // 0.36.9: o preço salvo ao sair do campo não fecha a venda que estava sendo digitada
        const b = document.querySelector(`[data-vault="${ref}"] [data-vsell-box="${id}"]`);
        if (!b) return;
        b.classList.remove("hidden");
        if (total) b.querySelector("[data-vtotal]").value = total;
        b.querySelector("[data-vfee]").checked = fee !== false;
        paintPreview(b);
      });
    }
    return v;
  } catch (ex) {
    if (ex.status === 401) return null;
    if (err) err.innerHTML = `${esc(ex.message)}${ex.hint ? `<div class="hint">${esc(ex.hint)}</div>` : ""}`;
    return null;
  }
}
document.addEventListener("submit", (e) => {
  const f = e.target.closest("[data-vadd]");
  if (!f) return;
  e.preventDefault();
  const [kind, id] = f.dataset.vadd.split(":");
  const body = { item: f.item.value.trim(), qty: +f.qty.value || 1, dropped_by: f.dropped_by.value };
  if (f.dropped_on.value) body.dropped_on = f.dropped_on.value;
  if (f.price_each.value !== "") body.price_each = +f.price_each.value;
  vaultCall(f.dataset.vadd, "POST", `/api/vault/${kind}/${id}/drops`, body);
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-vprice],[data-vsell-open],[data-vsell],[data-vstock],[data-vdel],[data-vcraft],[data-vcraft-sell],[data-vcraft-del],[data-vpaid]");
  if (!b) return;
  e.preventDefault();
  const ref = b.closest("[data-vault]").dataset.vault, ds = b.dataset;
  if (ds.vsellOpen) { const box = document.querySelector(`[data-vsell-box="${ds.vsellOpen}"]`); box.classList.toggle("hidden"); box.querySelector("[data-vtotal]").focus(); return; }
  if (ds.vsell) {
    const box = b.closest("[data-vsell-box]"), total = +box.querySelector("[data-vtotal]").value;
    if (!(total > 0)) { box.querySelector("[data-vtotal]").focus(); return; }
    return vaultCall(ref, "POST", `/api/vault/drops/${ds.vsell}`, { action: "sell", sold_total: total, market_fee: box.querySelector("[data-vfee]").checked });
  }
  if (ds.vstock) return vaultCall(ref, "POST", `/api/vault/drops/${ds.vstock}`, { action: "stock" });
  if (ds.vdel) { if (!confirm("Apagar este drop do cofre?")) return; return vaultCall(ref, "DELETE", `/api/vault/drops/${ds.vdel}`); }
  if (ds.vcraft) {
    const box = b.closest("[data-vset]"), [kind, id] = ds.vcraft.split(":");
    const bought = [...box.querySelectorAll("[data-vbought]")].map((i) => ({ item: i.dataset.vbought, cost: +i.value || 0 }));
    const total = +box.querySelector("[data-vtotal]").value;
    return vaultCall(ref, "POST", `/api/vault/${kind}/${id}/crafts`, {
      set: box.dataset.vset, drop_ids: [...box.querySelectorAll("[data-vuse]")].map((x) => +x.dataset.vuse), bought,
      result: box.querySelector("[data-vresult]").value || null, seller: box.querySelector("[data-vseller]").value,
      ...(total > 0 ? { sold_total: total, market_fee: box.querySelector("[data-vfee]").checked } : {}) });
  }
  if (ds.vcraftSell) {
    const box = b.closest("[data-vcraft-box]"), total = +box.querySelector("[data-vtotal]").value;
    return vaultCall(ref, "POST", `/api/vault/crafts/${ds.vcraftSell}`, total > 0 ? { sold_total: total, market_fee: box.querySelector("[data-vfee]").checked } : { sold_total: null });
  }
  if (ds.vcraftDel) { if (!confirm("Desfazer o craft? As runas voltam para o cofre.")) return; return vaultCall(ref, "DELETE", `/api/vault/crafts/${ds.vcraftDel}`); }
  if (ds.vpaid) {
    const [kind, id] = ds.vpaid.split(":");
    return vaultCall(ref, "POST", "/api/vault/paid", { kind, id: +id, payer: ds.payer, receiver: ds.receiver, paid: true });
  }
});
/* 0.23.0: 🔨 usar um conjunto (ex.: Crypt Runes) numa tela própria: 1) escolher qual unidade de cada tipo
   (pelo código e dia do drop) ou dizer que foi comprada; 2) revisar tudo; 3) confirmar. */
const CM = { ref: null, set: null };
function craftModalStep1() {
  const v = VAULTS.get(CM.ref), s = v.sets[CM.set], n = v.members.length;
  const me = v.members.find((m) => m.toLowerCase() === (S.nick || "").toLowerCase()) || v.members.find(isMine);
  const rows = Object.keys(s.have).map((item) => {
    const units = v.drops.filter((d) => d.status === "stock" && d.item === item);
    const opts = units.map((d, i) => `<option value="${d.id}"${i === 0 ? " selected" : ""}>${esc(`${d.code} · ${dayLabel(d.dropped_on)} · dropou ${d.dropped_by}${d.qty > 1 ? ` (${d.qty}x)` : ""}`)}</option>`).join("");
    return `<div class="cm-row" data-cm-item="${esc(item)}"><b>${wikiLink(item)}</b>
      <select data-cm-pick aria-label="${esc(item)}">${opts}<option value="buy"${units.length ? "" : " selected"}>🛒 Comprei esta</option></select>
      <input type="number" min="0" step="1" inputmode="numeric" placeholder="Comprada por (gp)" data-vbought="${esc(item)}"
        class="${units.length ? "hidden" : ""}" aria-label="Comprada por (gp)"></div>`;
  }).join("");
  return `<div id="cmStep1" data-vset="${CM.set}">
    <p class="hint" style="margin-top:0">${esc(`Uma de cada vira 1 item no ${s.npc}. Escolha qual unidade do estoque vai ser usada (pelo código e dia do drop) ou marque as que foram compradas.`)}</p>
    ${rows}
    <label class="vault-label">Qual item saiu?<select data-vresult><option value="">—</option>${s.results.map((r) => `<option>${esc(r)}</option>`).join("")}</select></label>
    <label class="vault-label">Quem ficou com o item?<select data-vseller>${v.members.map((m) => `<option${m === me ? " selected" : ""}>${esc(m)}</option>`).join("")}</select></label>
    <input type="number" min="1" step="1" inputmode="numeric" placeholder="Vendido por quanto (total, gp) — opcional" data-vtotal aria-label="Vendido por quanto (total, gp)" style="margin-top:8px">
    <label class="check-row" style="margin-top:6px"><input type="checkbox" data-vfee checked> Taxa do Market</label>
    <div class="hint" data-vpreview data-members="${n}"></div>
    <div class="actions"><button class="btn" type="button" data-cm-review>Revisar</button><button class="btn2" data-close-modal type="button">Cancelar</button></div>
    <div class="err" id="cmErr"></div></div>
    <div id="cmStep2" class="hidden"></div>`;
}
function openCraftModal(ref, set) {
  Object.assign(CM, { ref, set });
  const s = VAULTS.get(ref).sets[set];
  openModal(`<h3>${esc(`🔨 Craftar: ${s.label}`)}</h3>${craftModalStep1()}`);
}
/** Lê a tela 1: o que vai ser usado do estoque, o que foi comprado, o item, quem ficou e a venda. */
function craftModalRead() {
  const box = $("#cmStep1"), v = VAULTS.get(CM.ref);
  const plan = [...box.querySelectorAll("[data-cm-item]")].map((row) => {
    const pick = row.querySelector("[data-cm-pick]").value;
    return pick === "buy" ? { item: row.dataset.cmItem, cost: +row.querySelector("[data-vbought]").value || 0 }
      : { item: row.dataset.cmItem, drop: v.drops.find((d) => d.id === +pick) };
  });
  const total = +box.querySelector("[data-vtotal]").value || 0;
  return { plan, result: box.querySelector("[data-vresult]").value, seller: box.querySelector("[data-vseller]").value,
           total, fee: box.querySelector("[data-vfee]").checked };
}
document.addEventListener("change", (e) => {
  const pick = e.target.closest("[data-cm-pick]");
  if (!pick) return;
  pick.parentElement.querySelector("[data-vbought]").classList.toggle("hidden", pick.value !== "buy");
  paintPreview($("#cmStep1"));
});
document.addEventListener("click", async (e) => {
  const open = e.target.closest("[data-vcraft-open]");
  if (open) { e.preventDefault(); return openCraftModal(open.dataset.vcraftOpen, open.dataset.set); }
  if (e.target.closest("[data-cm-review]")) {
    const r = craftModalRead(), v = VAULTS.get(CM.ref);
    const cost = r.plan.reduce((a, p) => a + (p.cost || 0), 0);
    $("#cmStep1").classList.add("hidden");
    $("#cmStep2").classList.remove("hidden");
    $("#cmStep2").innerHTML = `<b>Confira antes de usar</b>
      <div class="table-wrap" style="margin-top:8px"><table><tr><th>Runa</th><th>Origem</th></tr>
      ${r.plan.map((p) => `<tr><td>${wikiLink(p.item)}</td><td>${p.drop
        ? esc(`${p.drop.code} · ${dayLabel(p.drop.dropped_on)} · dropou ${p.drop.dropped_by}`)
        : esc(`🛒 comprada por ${fmt(p.cost)} gp`)}</td></tr>`).join("")}</table></div>
      <div style="margin-top:8px"><span>${esc(`Item: ${r.result || "—"}`)}</span> · <span>${esc(`fica com ${r.seller}`)}</span></div>
      <div class="hint">${r.total ? sellPreview(r.total, r.fee, v.members.length, cost) : "Ainda não vendido."}</div>
      <div class="hint">👥 ${v.members.map(esc).join(", ")}</div>
      <div class="actions"><button class="btn" type="button" data-cm-confirm>Confirmar o craft</button><button class="btn2" type="button" data-cm-back>Voltar</button></div>
      <div class="err" id="cmErr2"></div>`;
    return;
  }
  if (e.target.closest("[data-cm-back]")) { $("#cmStep2").classList.add("hidden"); $("#cmStep1").classList.remove("hidden"); return; }
  const ok = e.target.closest("[data-cm-confirm]");
  if (!ok) return;
  ok.disabled = true;
  const r = craftModalRead(), [kind, id] = CM.ref.split(":");
  try {
    const v = await api("POST", `/api/vault/${kind}/${id}/crafts`, {
      set: CM.set, drop_ids: r.plan.filter((p) => p.drop).map((p) => p.drop.id),
      bought: r.plan.filter((p) => !p.drop).map((p) => ({ item: p.item, cost: p.cost })),
      result: r.result || null, seller: r.seller, ...(r.total > 0 ? { sold_total: r.total, market_fee: r.fee } : {}) });
    closeModal();
    const el = document.querySelector(`[data-vault="${CM.ref}"]`);
    if (el) el.outerHTML = vaultBlock(v, true);
  } catch (ex) {
    ok.disabled = false;
    if (ex.status !== 401) $("#cmErr2").innerHTML = `${esc(ex.message)}${ex.hint ? `<div class="hint">${esc(ex.hint)}</div>` : ""}`;
  }
});

/* ---------- 0.24.0: 🛡️ Minhas parties (titulares + substitutos) e 🗃️ cofre da party ---------- */
const PT = { list: [], rotations: [], vault: null, editing: null };
const PT_KIND = { hunt: "Hunt", boss: "Bosses", both: "Hunt e bosses" };
const ORIGIN_TXT = { drop: "Drop", service: "Service", buy: "Compra" };
/** Sacolinha da origem: 🟡 drop (limpa), 🟢 service ($), 🔴 compra ($). */
function bag(origin) {
  const c = { drop: "#f2c94c", service: "#4cd18a", buy: "#ff7a6b" }[origin] || "#98a1b3";
  const sign = origin === "drop" ? "" : `<text x="12" y="19" text-anchor="middle" font-size="10" font-weight="800" fill="#0b0d12" font-family="system-ui">$</text>`;
  return `<svg class="bag" viewBox="0 0 24 26" role="img" aria-label="${esc(ORIGIN_TXT[origin] || "")}"><title>${esc(ORIGIN_TXT[origin] || "")}</title>
    <path d="M8 3h8l-2 4h-4z" fill="${c}" opacity=".85"/><path d="M9 7h6c5 3 7 8 7 12 0 4-3 6-10 6S2 23 2 19c0-4 2-9 7-12z" fill="${c}"/>
    <path d="M9 7h6" stroke="#0b0d12" stroke-width="1.2" opacity=".5"/>${sign}</svg>`;
}
const bagLegend = () => `<div class="bag-legend"><span>${bag("drop")} Drop (vale entre 0 e o preço médio)</span>
  <span>${bag("service")} Service (runa garantida: metade do valor para o cliente, dividida entre os titulares)</span><span>${bag("buy")} Compra (volta para quem pagou na venda)</span></div>`;
const ptErr = (ex) => `${esc(ex.message)}${ex.hint ? `<div class="hint">${esc(ex.hint)}</div>` : ""}`;
const gp = (n) => `${fmt(n)} gp`;
const range = (lo, hi) => lo === hi ? gp(lo) : `entre ${kk(lo)} e ${kk(hi)}`;

async function loadParties() {
  $("#ptList").classList.toggle("hidden", !!PT.vault);
  $("#ptVault").classList.toggle("hidden", !PT.vault);
  if (PT.vault) return openPartyVault(PT.vault.party.id);
  $("#ptCards").innerHTML = `<p class="muted">Carregando…</p>`;
  try {
    const r = await api("GET", "/api/parties");
    PT.list = r.parties; PT.rotations = r.rotations;
  } catch (ex) { if (ex.status !== 401) $("#ptCards").innerHTML = `<div class="err">${ptErr(ex)}</div>`; return; }
  renderParties();
}
function renderParties() {
  $("#ptCards").innerHTML = PT.list.map((p) => {
    const rot = PT.rotations.find((r) => r.key === p.rotation);
    const chips = p.members.map((m) => `<span class="pt-chip${isMine(m.name) ? " me" : ""}${m.role === "sub" ? " sub" : ""}">${esc(m.name)}${m.role === "sub" ? " 🔁" : ""}</span>`).join("");
    return `<div class="card"><div class="row"><b>${esc(p.name)}</b><span><span class="pill">${esc(PT_KIND[p.kind])}</span>${rot ? `<span class="pill">${esc(`👑 ${rot.label}`)}</span>` : ""}</span></div>
      <div class="pt-chips">${chips}</div>
      <div class="hint">${esc(`${p.members.filter((m) => m.role === "main").length} titulares · ${p.members.filter((m) => m.role === "sub").length} substitutos (🔁)`)}</div>
      <div class="pv-buttons"><button class="btn2" data-pt-vault="${p.id}">🗃️ Abrir cofre</button>
        ${p.can_edit ? `<button class="btn2" data-pt-edit="${p.id}">✏️ Editar formação</button>` : ""}</div>
      ${p.can_edit ? `<button class="danger-link" data-pt-del="${p.id}">Apagar party</button>` : ""}</div>`;
  }).join("") || `<p class="muted">Você ainda não está em nenhuma party registrada.</p>`;
}
function memberRow(m = { name: "", role: "main" }) {
  return `<div class="pt-mem"><input maxlength="30" placeholder="Nome do personagem" value="${esc(m.name)}" list="ptMyChars" data-pt-name aria-label="Nome do personagem">
    <select data-pt-role aria-label="Função"><option value="main"${m.role === "main" ? " selected" : ""}>Titular</option><option value="sub"${m.role === "sub" ? " selected" : ""}>🔁 Substituto</option></select>
    <button class="danger-link" type="button" data-pt-mem-del aria-label="Tirar da party">✕</button></div>`;
}
function partyForm(p) {
  PT.editing = p ? p.id : null;
  const my = ((S.me && S.me.chars) || []).map((c) => `<option value="${esc(c.name)}">`).join("");
  const members = p ? p.members : [{ name: S.nick || "", role: "main" }];
  const box = $("#ptFormBox");
  box.classList.remove("hidden");
  box.innerHTML = `<h3 style="margin-top:0">${p ? "✏️ Editar party" : "＋ Registrar party"}</h3>
    <datalist id="ptMyChars">${my}</datalist>
    <form class="pt-form" id="ptForm">
      <label><span>Nome da party</span><input name="name" maxlength="40" required value="${esc(p ? p.name : "")}" placeholder="Ex.: PT de quinta, Graveborn da guild"></label>
      <label><span>Para que é</span><select name="kind">${Object.entries(PT_KIND).map(([k, t]) => `<option value="${k}"${(p ? p.kind : "both") === k ? " selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
      <label><span>Rotação de bosses (liga o craft)</span><select name="rotation"><option value="">Nenhuma</option>
        ${PT.rotations.map((r) => `<option value="${esc(r.key)}"${p && p.rotation === r.key ? " selected" : ""}>${esc(`👑 ${r.label} (craft das ${r.set_label})`)}</option>`).join("")}</select></label>
      <div><span class="muted" style="font-size:13px">Formação (titulares dividem as vendas do cofre; substitutos entram quando falta alguém)</span>
        <div id="ptMembers" style="margin-top:6px">${members.map(memberRow).join("")}</div>
        <button class="btn2" type="button" id="ptAddMem">＋ Adicionar personagem</button></div>
      <div class="actions"><button class="btn" type="submit">${p ? "Salvar formação" : "Registrar party"}</button><button class="btn2" type="button" id="ptCancel">Cancelar</button></div>
      <div class="err" id="ptFormErr"></div></form>`;
  box.scrollIntoView({ behavior: "smooth", block: "start" });
}
$("#ptNew").addEventListener("click", () => partyForm(null));
$("#ptFormBox").addEventListener("click", (e) => {
  if (e.target.id === "ptAddMem") { if ($("#ptMembers").children.length < 15) $("#ptMembers").insertAdjacentHTML("beforeend", memberRow()); return; }
  if (e.target.closest("[data-pt-mem-del]")) { e.target.closest(".pt-mem").remove(); return; }
  if (e.target.id === "ptCancel") { $("#ptFormBox").classList.add("hidden"); PT.editing = null; }
});
$("#ptFormBox").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const members = [...f.querySelectorAll(".pt-mem")].map((r) => ({ name: r.querySelector("[data-pt-name]").value.trim(), role: r.querySelector("[data-pt-role]").value }))
    .filter((m) => m.name);
  const body = { name: f.name.value.trim(), kind: f.kind.value, rotation: f.rotation.value || null, members };
  try {
    await api("POST", PT.editing ? `/api/parties/${PT.editing}` : "/api/parties", body);
    $("#ptFormBox").classList.add("hidden"); PT.editing = null;
    loadParties();
  } catch (ex) { if (ex.status !== 401) $("#ptFormErr").innerHTML = ptErr(ex); }
});
$("#ptCards").addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.ptVault) return openPartyVault(+b.dataset.ptVault, true);
  if (b.dataset.ptEdit) return partyForm(PT.list.find((p) => p.id === +b.dataset.ptEdit));
  if (b.dataset.ptDel) {
    const p = PT.list.find((x) => x.id === +b.dataset.ptDel);
    if (!confirm(`Apagar a party ${p.name}? O cofre dela (itens, preços e crafts) também é apagado.`)) return;
    try { await api("DELETE", `/api/parties/${p.id}`); loadParties(); } catch (ex) { if (ex.status !== 401) alert(ex.message); }
  }
});

/* --- cofre --- */
async function openPartyVault(id, push = false) {
  try {
    const v = await api("GET", `/api/parties/${id}/vault`);
    if (push) pushNav();
    PT.vault = v;
    $("#ptList").classList.add("hidden");
    $("#ptVault").classList.remove("hidden");
    renderPartyVault();
    if (push) { Keep.drop(); window.scrollTo(0, 0); }  // só ao abrir o cofre; ao atualizar, a tela fica onde está
  } catch (ex) { if (ex.status !== 401) alert(ex.message); PT.vault = null; }
}
function closePartyVault() { PT.vault = null; $("#ptVault").classList.add("hidden"); $("#ptList").classList.remove("hidden"); loadParties(); }
const holderOpts = (v, sel) => v.party.members.map((m) => `<option value="${esc(m.name)}"${m.name === sel ? " selected" : ""}>${esc(m.name)}${m.role === "sub" ? " (🔁)" : ""}</option>`).join("");
function myDefault(v) {
  const names = v.party.members.map((m) => m.name);
  return names.find((n) => n.toLowerCase() === (S.nick || "").toLowerCase()) || names.find(isMine) || names[0];
}
function ptTransfers(kind, id, list) {
  if (!list || !list.length) return "";
  return `<div style="margin-top:6px">${list.map((t) => {
    const mine = isMine(t.payer) || isMine(t.receiver);
    const mark = t.paid_at ? `<span class="pos" style="font-size:13px">${esc(`✔ pago ${new Date(t.paid_at).toLocaleDateString("pt-BR")}`)}</span>`
      : mine ? `<button class="btn2" style="padding:3px 9px; font-size:13px" data-pv-paid="${kind}:${id}" data-payer="${esc(t.payer)}" data-receiver="${esc(t.receiver)}">${isMine(t.payer) ? "✔ Já paguei" : "✔ Recebi"}</button>`
      : `<span class="muted" style="font-size:13px">⏳ falta pagar</span>`;
    return `<div class="tx"><div class="row"><span><b>${esc(t.payer)}</b> → <b>${esc(t.receiver)}</b></span><b class="gold">${gp(t.amount)}</b></div>
      <div class="row"><code>${esc(t.command)}</code><span>${mark}</span></div></div>`;
  }).join("")}</div>`;
}
function ptFee(total) {
  const r = (PT.vault && PT.vault.fee) || { pct: 2.5, cap: 2500000, min: 20 };
  return total > 0 ? Math.min(r.cap, Math.max(r.min, Math.floor(total * r.pct / 100))) : 0;
}
/** Prévia da venda: taxa, reembolso das compras, líquido e quanto fica para cada titular. */
function ptSalePreview(box) {
  const pv = box.querySelector("[data-pv-preview]");
  if (!pv) return;
  const total = +box.querySelector("[data-pv-total]").value || 0, fee = box.querySelector("[data-pv-fee]").checked ? ptFee(total) : 0;
  const refund = +pv.dataset.refund || 0, n = Math.max(1, PT.vault.mains.length), net = total - fee - refund;
  pv.innerHTML = total > 0 ? `<span>${esc(`Taxa: ${gp(fee)}`)}</span>${refund ? ` · <span>${esc(`reembolso das compras: ${gp(refund)}`)}</span>` : ""}`
    + ` · <span>${esc(`lucro: ${gp(net)}`)}</span> · <b class="gold">${esc(`${gp(Math.max(0, Math.floor(net / n)))} para cada titular`)}</b>` : "";
}
function sellBox(attr, id, refund, sellerSel) {
  const v = PT.vault;
  return `<div class="vault-sell hidden" ${attr}="${id}">
    <input type="number" min="1" step="1" inputmode="numeric" placeholder="Vendido por quanto (total, gp)" data-pv-total aria-label="Vendido por quanto (total, gp)">
    <select data-pv-seller aria-label="Quem vendeu">${holderOpts(v, sellerSel)}</select>
    <label class="check-row"><input type="checkbox" data-pv-fee checked> Taxa do Market</label>
    <div class="hint" data-pv-preview data-refund="${refund}"></div>
    <button class="btn2" data-pv-sell-ok="${id}">Confirmar venda</button></div>`;
}
function renderPartyVault() {
  const v = PT.vault, p = v.party, t = v.totals;
  const stockRows = v.stock.map((s) => `<tr><td>${wikiLink(s.item)}<div class="muted" style="font-size:12px">${["drop", "service", "buy"].filter((o) => s.origins[o])
      .map((o) => `${bag(o)} ${s.origins[o]}`).join(" ")}</div></td>
    <td class="num">${fmt(s.qty)}</td>
    <td class="num"><input type="number" min="0" step="1" inputmode="numeric" value="${s.price ?? ""}" placeholder="sem preço" data-pv-price="${esc(s.item)}" aria-label="${esc(`Preço de ${s.item}`)}"></td>
    <td class="num">${s.qty ? `${kk(s.value)}${s.min !== s.value || s.max !== s.value ? `<div class="pv-range" style="font-size:12px">${esc(range(s.min, s.max))}</div>` : ""}` : "—"}</td></tr>`).join("");
  const items = v.items.filter((i) => i.status !== "used").map((i) => {
    const refund = i.origin === "buy" ? (i.cost_each || 0) * i.qty : 0;
    return `<div class="vault-row">
      <div class="row"><span>${bag(i.origin)} <b>${esc(`${fmt(i.qty)}x ${i.item}`)}</b></span><span class="muted" style="font-size:13px">${VAULT_STATUS[i.status]}</span></div>
      <div class="vault-key">${esc(`${i.code} · ${dayLabel(i.obtained_on)}`)}</div>
      <div class="muted" style="font-size:13px"><span>${esc(`${ORIGIN_TXT[i.origin]} · guarda: ${i.holder}`)}</span>${i.origin === "buy" && i.cost_each != null ? ` · <span>${esc(`pago ${gp(i.cost_each)} cada`)}</span>` : ""}
        ${i.status === "stock" ? ` · <span class="pv-range">${esc(range(i.min, i.max))}</span>` : ""}${i.note ? ` · <span>${esc(i.note)}</span>` : ""}</div>
      ${i.service ? `<div class="pv-craft-sum" style="margin-top:6px">${esc(`🟢 Service de ${i.service.client}: runa de ${kk(i.service.rune_value)} → metade ${kk(i.service.half)} ÷ ${PT.vault.mains.length} titulares = `)}<b class="gold">${esc(`${gp(i.service.each)} de cada um`)}</b>
        ${ptTransfers("service", i.id, i.service.transfers)}</div>` : ""}
      ${i.status === "sold" ? `<div style="font-size:14px; margin-top:4px"><span>${esc(`Vendido por ${gp(i.sold_total)} (${i.seller})`)}</span>${i.fee ? ` · <span>${esc(`taxa ${gp(i.fee)}`)}</span>` : ""}
        ${i.refund ? ` · <span>${esc(`reembolso ${gp(i.refund)}`)}</span>` : ""} · <span>${esc(`lucro ${gp(i.net)}`)}</span> · <b class="gold">${esc(`${gp(i.each)} para cada titular`)}</b></div>
        ${ptTransfers("item", i.id, i.transfers)}<button class="link" style="font-size:13px" data-pv-stock="${i.id}">desfazer venda</button>` : ""}
      ${i.status === "stock" ? `<div class="vault-actions"><button class="btn2" data-pv-sell="${i.id}">💰 Vendi</button>
          <select data-pv-origin="${i.id}" aria-label="Origem">${["drop", "service", "buy"].map((o) => `<option value="${o}"${o === i.origin ? " selected" : ""}>${esc(`Origem: ${ORIGIN_TXT[o]}`)}</option>`).join("")}</select>
          ${i.can_delete ? `<button class="danger-link" data-pv-del="${i.id}">Apagar</button>` : ""}</div>
        ${sellBox("data-pv-sellbox", i.id, refund, i.holder)}` : ""}</div>`;
  }).join("");
  const crafts = v.crafts.map((c) => `<div class="vault-row">
      <div class="row"><b>${esc(`🔨 ${c.label} → ${c.result || "?"}`)}</b><span class="muted" style="font-size:13px">${esc(`fica com ${c.holder}`)}</span></div>
      <div class="pv-craft-sum">Preço aproximado: <b class="pv-range">${esc(range(c.min, c.max))}</b>
        <div class="muted" style="font-size:13px">${c.used.map((u) => `${bag(u.origin)} ${esc(`${u.item.replace(" Crypt Rune", "")}: ${u.origin === "drop" || u.cost_each == null ? `0 a ${kk(u.ref_price || 0)}` : kk(u.cost_each)}`)}`).join(" · ")}</div>
        ${c.cost ? `<div class="muted" style="font-size:13px">${esc(`Compras a reembolsar na venda: ${gp(c.cost)}`)}</div>` : ""}</div>
      ${c.sold_total ? `<div style="font-size:14px; margin-top:6px"><span>${esc(`Vendido por ${gp(c.sold_total)}`)}</span>${c.fee ? ` · <span>${esc(`taxa ${gp(c.fee)}`)}</span>` : ""}
        ${c.refund ? ` · <span>${esc(`reembolso ${gp(c.refund)}`)}</span>` : ""} · <span>${esc(`lucro ${gp(c.net)}`)}</span> · <b class="gold">${esc(`${gp(c.each)} para cada titular`)}</b>
        <div class="hint">${esc(c.sold_total - c.fee >= c.max ? "Vendeu acima do máximo estimado 🎉" : c.sold_total - c.fee <= c.min ? "Vendeu abaixo do mínimo: as compras não se pagaram." : "Venda dentro da faixa estimada.")}</div></div>
        ${ptTransfers("craft", c.id, c.transfers)}` : `<div class="hint">Ainda não vendido — o valor é pedido quando vender.</div>`}
      <div class="vault-actions">${c.sold_total ? `<button class="link" style="font-size:13px" data-pv-craft-unsell="${c.id}">desfazer venda</button>`
        : `<button class="btn2" data-pv-craft-sell="${c.id}">💰 Vendi o item craftado</button>`}
        ${c.can_delete ? `<button class="danger-link" data-pv-craft-del="${c.id}">Desfazer o craft</button>` : ""}</div>
      ${c.sold_total ? "" : sellBox("data-pv-craftbox", c.id, c.cost, c.holder)}</div>`).join("");
  const cs = v.craft_set;
  const setBox = cs ? `<div class="vault-set"><b>${esc(`🧩 ${cs.label}: ${cs.items.filter((x) => cs.have[x]).length} de ${cs.items.length} no estoque`)}</b>
      <div style="margin-top:4px">${cs.items.map((x) => `<div class="row" style="font-size:13px; padding:2px 0"><span>${cs.have[x] ? "✔" : "—"} ${esc(x)}</span>
        <span>${v.items.filter((i) => i.status === "stock" && i.item === x).map((i) => `${bag(i.origin)}${i.qty > 1 ? esc(`×${i.qty}`) : ""}`).join(" ")}</span></div>`).join("")}</div>
      <div class="pv-buttons"><button class="btn2" data-pv-buy>🛒 Alguém comprou um item para o craft</button>
        <button class="btn2" data-pv-craft${cs.missing.length ? " disabled" : ""}>🔨 Craftar</button></div>
      ${cs.missing.length ? `<div class="muted" style="font-size:13px">${esc(`Para craftar faltam: ${cs.missing.join(", ")}`)}</div>` : ""}</div>` : "";
  $("#ptVault").innerHTML = `<button class="link" id="ptBack" type="button">← Minhas parties</button>
    <h1 style="margin-top:6px">${esc(`🗃️ Cofre · ${p.name}`)}</h1>
    <div class="pt-chips">${p.members.map((m) => `<span class="pt-chip${isMine(m.name) ? " me" : ""}${m.role === "sub" ? " sub" : ""}">${esc(m.name)}${m.role === "sub" ? " 🔁" : ""}</span>`).join("")}</div>
    <div class="stats" style="margin-top:12px">
      <div class="stat"><span class="muted">Itens no estoque</span><b>${fmt(t.units)}</b></div>
      <div class="stat"><span class="muted">Valor (preço do cofre)</span><b>${kk(t.value)}</b></div>
      <div class="stat"><span class="muted">Faixa (drops 0 → preço)</span><b class="pv-range">${esc(range(t.min, t.max))}</b></div>
      <div class="stat"><span class="muted">Investido em compras</span><b>${kk(t.invested)}</b></div></div>
    ${t.unpriced.length ? `<div class="banner bad" style="margin-top:8px">${esc(`Sem preço: ${t.unpriced.join(", ")}. Coloque quanto está valendo na tabela abaixo.`)}</div>` : ""}
    <h2>📦 Estoque total</h2>
    <div class="table-wrap pv-stock"><table><tr><th>Item</th><th class="num">Qtd</th><th class="num">Valendo (cada)</th><th class="num">Total</th></tr>
      ${stockRows || `<tr><td colspan="4" class="muted">Nada no cofre ainda.</td></tr>`}</table></div>
    <div class="hint">O preço de cada item pode ser mudado a qualquer momento por qualquer membro (vale para o cofre todo). Ele é a "média praticada".</div>
    ${bagLegend()}
    ${setBox}
    <h2>＋ Guardar item</h2>
    <form class="card vault-add" id="pvAdd">
      <input name="item" maxlength="60" placeholder="Item (ex.: Icy Crypt Rune)" list="vaultItems" required aria-label="Item">
      <input name="qty" type="number" min="1" max="1000" value="1" inputmode="numeric" aria-label="Quantidade" style="max-width:80px">
      <select name="origin" aria-label="Origem"><option value="drop">🟡 Drop</option><option value="service">🟢 Service</option><option value="buy">🔴 Compra</option></select>
      <input name="cost_each" type="number" min="0" step="1" inputmode="numeric" placeholder="Quanto pagou (cada, gp)" class="hidden" aria-label="Quanto pagou (cada, gp)">
      <input name="client" maxlength="30" placeholder="Cliente (personagem)" class="hidden" aria-label="Cliente (personagem)">
      <input name="rune_value" type="number" min="0" step="1" inputmode="numeric" placeholder="Valor da runa (gp; vazio = preço do cofre)" class="hidden" aria-label="Valor da runa (gp)">
      <div class="hint hidden" id="pvSvcHint" style="flex-basis:100%"></div>
      <select name="holder" aria-label="Quem guarda">${holderOpts(v, myDefault(v))}</select>
      <input name="obtained_on" type="date" value="${new Date().toISOString().slice(0, 10)}" aria-label="Dia" title="Dia">
      <input name="note" maxlength="80" placeholder="Observação (opcional)" aria-label="Observação">
      <button class="btn2" type="submit">＋ Guardar</button></form>
    <div class="err" id="pvErr"></div>
    <h2>Itens</h2>
    <div class="card">${items || `<p class="muted">Nenhum item guardado.</p>`}</div>
    ${crafts ? `<h2>🔨 Crafts</h2><div class="card">${crafts}</div>` : ""}
    <p class="hint">Vendas são divididas igualmente entre os titulares (${esc(v.mains.join(", "))}). Compras voltam para quem pagou antes da divisão.</p>`;
}
async function pvCall(method, path, body) {
  $("#pvErr") && ($("#pvErr").innerHTML = "");
  try { PT.vault = await api(method, `/api/parties/${PT.vault.party.id}/vault${path}`, body); renderPartyVault(); return true; }
  catch (ex) { if (ex.status !== 401) { if ($("#pvErr")) { $("#pvErr").innerHTML = ptErr(ex); $("#pvErr").scrollIntoView({ block: "center" }); } else alert(ex.message); } return false; }
}
$("#ptVault").addEventListener("change", (e) => {
  const t = e.target;
  if (t.matches("#pvAdd [name=origin]")) {
    const f = t.form, svc = t.value === "service";
    f.cost_each.classList.toggle("hidden", t.value !== "buy");
    f.cost_each.required = t.value === "buy";
    f.client.classList.toggle("hidden", !svc); f.client.required = svc;
    f.rune_value.classList.toggle("hidden", !svc);
    $("#pvSvcHint").classList.toggle("hidden", !svc);
    if (svc) pvSvcHint(f);
  }
  if (t.dataset.pvPrice !== undefined) {
    pvCall("POST", "/prices", { item: t.dataset.pvPrice, price: t.value === "" ? null : +t.value });
  }
  if (t.dataset.pvOrigin) {
    const i = PT.vault.items.find((x) => x.id === +t.dataset.pvOrigin);
    const body = { action: "origin", origin: t.value };
    if (t.value === "buy") {
      const ans = prompt(`Quanto foi pago por cada ${i.item}? (gp)`, i.cost_each ?? "");
      if (ans === null || !ans.trim()) { t.value = i.origin; return; }
      body.cost_each = Math.max(0, Math.floor(+ans.replace(/\D/g, "")));
    }
    if (t.value === "service") {
      const who = prompt(`Quem é o cliente (recebe a metade da ${i.item})?`, i.client || "");
      if (!who || !who.trim()) { t.value = i.origin; return; }
      const val = prompt(`Quanto vale a ${i.item}? (gp; vazio = preço do cofre)`, i.price ?? "");
      if (val === null) { t.value = i.origin; return; }
      body.client = who.trim();
      if (val.trim()) body.rune_value = Math.max(0, Math.floor(+val.replace(/\D/g, "")));
    }
    pvCall("POST", `/items/${i.id}`, body);
  }
  const box = t.closest(".vault-sell");
  if (box) ptSalePreview(box);
});
$("#ptVault").addEventListener("input", (e) => { const sf = e.target.closest("#pvAdd"); if (sf && sf.origin.value === "service") pvSvcHint(sf); const box = e.target.closest(".vault-sell"); if (box) ptSalePreview(box); });
$("#ptVault").addEventListener("submit", (e) => {
  if (e.target.id !== "pvAdd") return;
  e.preventDefault();
  const f = e.target, body = { item: f.item.value.trim(), qty: +f.qty.value || 1, origin: f.origin.value, holder: f.holder.value };
  if (f.origin.value === "buy" && f.cost_each.value !== "") body.cost_each = +f.cost_each.value;
  if (f.origin.value === "service") { body.client = f.client.value.trim(); if (f.rune_value.value !== "") body.rune_value = +f.rune_value.value; }
  if (f.obtained_on.value) body.obtained_on = f.obtained_on.value;
  if (f.note.value.trim()) body.note = f.note.value.trim();
  pvCall("POST", "/items", body);
});
$("#ptVault").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const ds = b.dataset;
  if (b.id === "ptBack") { e.preventDefault(); return goBack(); }
  if (!PT.vault) return;  // 0.36.2: toque que chega depois de o cofre fechar (toque duplo em "← Minhas parties")
  if (ds.pvSell || ds.pvCraftSell) {
    const box = $(`[${ds.pvSell ? "data-pv-sellbox" : "data-pv-craftbox"}="${ds.pvSell || ds.pvCraftSell}"]`);
    box.classList.toggle("hidden"); box.querySelector("[data-pv-total]").focus(); return;
  }
  if (ds.pvSellOk) {
    const box = b.closest(".vault-sell"), total = +box.querySelector("[data-pv-total]").value;
    if (!(total > 0)) { box.querySelector("[data-pv-total]").focus(); return; }
    const fee = box.querySelector("[data-pv-fee]").checked, seller = box.querySelector("[data-pv-seller]").value;
    if (box.hasAttribute("data-pv-sellbox")) return pvCall("POST", `/items/${ds.pvSellOk}`, { action: "sell", sold_total: total, market_fee: fee, seller });
    return pvCall("POST", `/crafts/${ds.pvSellOk}`, { sold_total: total, market_fee: fee, seller });
  }
  if (ds.pvStock) return pvCall("POST", `/items/${ds.pvStock}`, { action: "stock" });
  if (ds.pvDel) { if (confirm("Apagar este item do cofre?")) pvCall("DELETE", `/items/${ds.pvDel}`); return; }
  if (ds.pvCraftUnsell) { const c = PT.vault.crafts.find((x) => x.id === +ds.pvCraftUnsell); return pvCall("POST", `/crafts/${c.id}`, { result: c.result }); }
  if (ds.pvCraftDel) { if (confirm("Desfazer o craft? Os itens usados voltam para o estoque.")) pvCall("DELETE", `/crafts/${ds.pvCraftDel}`); return; }
  if (ds.pvPaid) {
    const [kind, id] = ds.pvPaid.split(":");
    return pvCall("POST", "/paid", { kind, id: +id, payer: ds.payer, receiver: ds.receiver, paid: true });
  }
  if (ds.pvBuy !== undefined) {
    const f = $("#pvAdd");
    f.origin.value = "buy"; f.origin.dispatchEvent(new Event("change", { bubbles: true }));
    f.item.value = (PT.vault.craft_set.missing[0]) || ""; f.item.focus();
    f.scrollIntoView({ behavior: "smooth", block: "center" });
    $("#pvErr").innerHTML = `<span class="muted">${esc("Escolha a runa, quanto foi pago e quem comprou. Ela entra no estoque com a sacolinha vermelha.")}</span>`;
    return;
  }
  if (ds.pvCraft !== undefined) return openPartyCraft();
});
/** Dica do service enquanto digita: metade do valor da runa ÷ titulares. */
function pvSvcHint(f) {
  const v = PT.vault, item = f.item.value.trim().toLowerCase();
  const price = +f.rune_value.value || (v.stock.find((s) => s.item.toLowerCase() === item) || {}).price || 0, n = Math.max(1, v.mains.length);
  $("#pvSvcHint").innerHTML = price ? esc(`Runa de ${kk(price)} → metade ${kk(Math.floor(price / 2))} ÷ ${n} titulares = ${gp(Math.floor(Math.floor(price / 2) / n))} de cada um para o cliente.`)
    : esc("Informe o valor da runa (ou coloque o preço dela no cofre). A party paga a metade ao cliente, dividida entre os titulares.");
}
/** 🔨 Craftar: escolher uma unidade de cada item (com a sacolinha), o item que saiu e quem ficou com ele.
    Mostra a faixa de preço na hora; o valor de venda só é pedido quando vender. */
function partyCraftRange() {
  const v = PT.vault, cs = v.craft_set;
  let lo = 0, hi = 0;
  const parts = cs.items.map((x) => {
    const id = +($(`[data-pc-pick="${CSS.escape(x)}"]`) || {}).value;
    const i = v.items.find((u) => u.id === id);
    if (!i) return null;
    const price = (v.stock.find((s) => s.item === x) || {}).price || 0;
    const fixed = i.origin === "buy" || (i.origin === "service" && i.cost_each != null);
    const a = fixed ? i.cost_each || 0 : 0, b = fixed ? i.cost_each || 0 : price;
    lo += a; hi += b;
    return `${bag(i.origin)} ${esc(`${x.replace(" Crypt Rune", "")}: ${fixed ? kk(a) : `0 a ${kk(b)}`}`)}`;
  });
  $("#pcSum").innerHTML = `Preço aproximado do item craftado: <b class="pv-range">${esc(range(lo, hi))}</b>
    <div class="muted" style="font-size:13px">${parts.filter(Boolean).join(" · ")}</div>
    <div class="hint">Drop vale entre 0 e o preço médio do cofre; compra vale o que foi pago e service vale a metade paga ao cliente.</div>`;
}
function openPartyCraft() {
  const v = PT.vault, cs = v.craft_set;
  const rows = cs.items.map((x) => {
    const units = v.items.filter((i) => i.status === "stock" && i.item === x);
    return `<div class="cm-row"><b>${esc(x)}</b><select data-pc-pick="${esc(x)}" aria-label="${esc(x)}">${units.map((i, n) => `<option value="${i.id}"${n === 0 ? " selected" : ""}>${esc(`${i.origin === "drop" ? "🟡" : i.origin === "service" ? "🟢" : "🔴"} ${ORIGIN_TXT[i.origin]}${i.cost_each != null ? ` ${kk(i.cost_each)}` : ""}${i.client ? ` (${i.client})` : ""} · ${i.code} · ${dayLabel(i.obtained_on)} · ${i.holder}${i.qty > 1 ? ` (${i.qty}x)` : ""}`)}</option>`).join("")}</select></div>`;
  }).join("");
  openModal(`<h3>${esc(`🔨 Craftar: ${cs.label}`)}</h3>
    <p class="hint" style="margin-top:0">${esc(`Uma de cada vira 1 arma no ${cs.npc}. Escolha quais itens do cofre vão ser usados.`)}</p>
    <div id="pcRows">${rows}</div>
    <label class="vault-label">Qual item saiu?<select id="pcResult"><option value="">— ainda não sei —</option>${cs.results.map((r) => `<option>${esc(r)}</option>`).join("")}</select></label>
    <label class="vault-label">Quem ficou com o item?<select id="pcHolder">${holderOpts(v, myDefault(v))}</select></label>
    <div class="pv-craft-sum" id="pcSum"></div>
    <div class="actions"><button class="btn" type="button" id="pcOk">Confirmar craft</button><button class="btn2" data-close-modal type="button">Cancelar</button></div>
    <div class="err" id="pcErr"></div>`);
  partyCraftRange();
}
$("#modal").addEventListener("change", (e) => { if (e.target.closest("[data-pc-pick]")) partyCraftRange(); });
$("#modal").addEventListener("click", async (e) => {
  const ok = e.target.closest("#pcOk");
  if (!ok) return;
  ok.disabled = true;
  const ids = [...document.querySelectorAll("[data-pc-pick]")].map((s) => +s.value);
  try {
    PT.vault = await api("POST", `/api/parties/${PT.vault.party.id}/vault/crafts`, {
      set: PT.vault.craft_set.key, item_ids: ids, result: $("#pcResult").value || null, holder: $("#pcHolder").value });
    closeModal(); renderPartyVault();
  } catch (ex) { ok.disabled = false; if (ex.status !== 401) $("#pcErr").innerHTML = ptErr(ex); }
});

function fromHuntsBlock(list) {
  if (!list.length) return "";
  return `<h2>Bosses nas suas hunts (${list.length})</h2>
    <p class="hint" style="margin-top:-4px">Sessões do 📈 Hunt Session Stacker em que apareceu um boss. O loot do boss é estimado: itens da
      tabela dele que as outras criaturas mortas na sessão não dropam (moedas ficam de fora).</p>
    ${list.map((x) => `<details class="card"><summary>
      <div class="row"><b>${when(x.started_at)}</b><span class="gold">${x.value ? "≈ " + kk(x.value) + " gp" : "sem item exclusivo"}</span></div>
      <div style="margin-top:4px">${bossChips(x.bosses)}</div></summary>
      ${x.items.length ? itemList(x.items, 999) : `<p class="muted">Nenhum item exclusivo do boss nessa sessão.</p>`}</details>`).join("")}`;
}
function rareBlock(list, inner = false) {
  if (!list.length) return "";
  return `<h2>💎 Drops raros (${list.length})</h2><div class="${inner ? "" : "card"}">
    ${list.map((d) => `<div class="row" data-item="${esc(d.key)}" style="padding:6px 0; border-bottom:1px solid var(--line); cursor:pointer">
      <span style="display:inline-flex; align-items:center; gap:8px">${itemImg((S.prices[d.key] || {}).name || d.key, 32)}
        <span><b>${d.count > 1 ? d.count + "x " : ""}${esc((S.prices[d.key] || {}).name || d.key)}</b>
        <span class="muted" style="font-size:13px"><br>${creatureLink(d.boss)} · <span>${esc(dayLabel(d.started_at.slice(0, 10)))}</span>${d.rarity ? ` · <span>${esc(RARITY_PT[d.rarity] || d.rarity)}</span>` : ""}${d.source === "hunt" ? " <span>· numa hunt do Stacker</span>" : ""}</span></span></span>
      <span class="gold">${d.value ? kk(d.value) : "sem preço"}</span></div>`).join("")}
    <div class="hint">Conta como raro o item "very rare" ou "extremely rare" na TibiaWiki, ou item do boss que vale 500 mil gp ou mais.</div></div>`;
}
function noNpcBlock(d) {
  if (!d.no_npc.length) return "";
  const rows = d.no_npc.map((k) => {
    const p = S.prices[k] || { name: k };
    return `<div style="padding:8px 0; border-bottom:1px solid var(--line)">
      <div class="row"><span style="display:inline-flex; align-items:center; gap:8px">${wikiLink(p.name, `${itemImg(p.name, 32)}<b>${esc(p.name)}</b>`)}</span>
        <span class="${p.unit_price ? "muted" : "neg"}" style="font-size:13px">${p.avg_price ? "média " + kk(p.avg_price) + (p.avg_count ? ` (${p.avg_count})` : "") : "sem preço"}</span></div>
      <form class="price-form row" data-price-item="${esc(k)}" style="margin-top:6px">
        <input type="number" min="0" step="1" inputmode="numeric" placeholder="Seu preço (gp)" value="${p.my_price ?? ""}" style="padding:8px 10px" aria-label="Seu preço para ${esc(p.name)}">
        <button class="btn2" type="submit">Salvar</button></form></div>`;
  }).join("");
  // 0.36.9: recolhido no fim da tela; o aviso "⚠️ N itens sem preço" no topo abre este quadro
  return `<details class="card" data-k="nonpc"><summary class="row"><b>💰 Itens sem NPC comprador</b>
      <span class="${d.unpriced ? "neg" : "muted"}">${d.unpriced ? d.unpriced + " sem preço" : d.no_npc.length + (d.no_npc.length === 1 ? " item" : " itens")} ▾</span></summary>
    <p class="hint">Nenhum NPC compra estes itens, então o lucro de bosses usa a média do preço que os jogadores informam.
      ${d.unpriced ? "Itens sem preço contam como 0 gp: informe quanto você vende para o lucro ficar certo." : "Ajuste o seu preço quando quiser."}</p>${rows}</details>`;
}
async function loadBoss(opts = {}) {
  if (inHistory()) return loadHistory({ quiet: true });
  const el = $("#bossResult");
  if (!opts.quiet && !Keep.active()) el.innerHTML = skeleton("stack");
  await ensurePlaces();  // 0.33.1: placeLink precisa saber quais hunts são da wiki
  let d;
  try { d = await api("GET", `/api/bosses/${encodeURIComponent(S.nick)}`); }
  catch (err) {
    if (err.status === 401) return;
    el.innerHTML = `<div class="banner bad"><b>${esc(err.message)}</b>${err.hint ? `<div class="hint">${esc(err.hint)}</div>` : ""}</div>`;
    $("#bossForm").classList.toggle("hidden", err.status === 403);
    $("#bossNew").classList.add("hidden");
    return;
  }
  S.prices = { ...S.prices, ...(d.prices || {}) };
  S.boss = d;
  if (isHardcore()) { try { G.data = await api("GET", gearUrl()); } catch {} }  // sets para ligar às sessões
  renderBoss();
  return d;
}
/** 0.36.9: acertos de boss pendentes (lootsplits + cofres) de uma lista de lutas. */
function bossPending(hunts) {
  let pay = 0, get = 0, n = 0;
  (hunts || []).forEach((h) => {
    h.kind = "boss";
    const v = view(h, S.nick), vp = vaultPending(h.vault);
    pay += v.pendingPay + vp.pay; get += v.pendingGet + vp.get;
    if (v.pendingPay || v.pendingGet || vp.n) n++;
  });
  return { pay, get, n };
}
/** 0.22.2: a mesma tela, de dois jeitos. Solo: as suas sessões de boss. Party: os lootsplits de boss da PT. */
function renderBoss() {
  const d = S.boss, el = $("#bossResult");
  if (!d || S.page !== "boss") return;
  const t = d.totals, n = (v, suffix = "") => `<span data-count="${v}" data-suffix="${suffix}">${fmt(v)}${suffix}</span>`;
  // 0.36.9: itens sem preço viram um aviso curto (o quadro completo fica recolhido no fim)
  const unpriced = d.unpriced ? `<button class="tagbtn warn" data-open-k="nonpc" type="button">${esc(d.unpriced === 1 ? T("⚠️ 1 item de boss sem preço · Informar") : tf("⚠️ {0} itens de boss sem preço · Informar", d.unpriced))}</button>` : "";
  if (S.mode === "party") {
    const sessions = d.sessions.filter((s) => s.mode === "party" || s.boss_hunt_id);
    paintBossForm(d.hunts.length || sessions.length);
    if (!d.hunts.length && !sessions.length) {
      el.innerHTML = `<div class="card"><b>👑 Nenhum lootsplit de boss ainda</b>
        <p class="muted">Depois da luta, alguém da PT abre o Party Hunt Analyser no Tibia, copia e cola aqui. O lootsplit aparece para todos da PT.</p></div>`;
      return;
    }
    // a sua sessão de uma luta fica dentro do cartão dela (0.36.9: pelo vínculo real com a luta)
    const own = new Map(d.hunts.map((h) => [h.id, []]));
    const loose = [];
    sessions.forEach((s) => (own.has(s.boss_hunt_id) ? own.get(s.boss_hunt_id) : loose).push(s));
    const p = bossPending(d.hunts);
    setBadge("bossBadge", p.n);
    if (S.bossOpen) S.bossPend = false;  // 0.36.9: a luta recém-colada nunca fica escondida pelo filtro
    const pendOnly = S.bossPend && p.n;
    const list = pendOnly ? d.hunts.filter((h) => { const v = view(h, S.nick), vp = vaultPending(h.vault); return v.pendingPay || v.pendingGet || vp.n; }) : d.hunts;
    el.innerHTML = `<div class="card">
        <div class="muted">${esc(T("Sua parte nos lootsplits de boss"))}</div>
        <div class="big ${t.party_profit >= 0 ? "gold" : "neg"}">${n(t.party_profit, " gp")}</div>
        ${p.pay || p.get ? `<div class="boss-pending">${p.pay ? `<span class="neg">${esc(tf("⏳ Você ainda paga {0} gp", fmt(p.pay)))}</span>` : ""}${p.get ? `<span class="pos">${esc(tf("⏳ Você ainda recebe {0} gp", fmt(p.get)))}</span>` : ""}</div>
          <button class="btn2" style="margin-top:8px" data-boss-pend type="button">${pendOnly ? esc(T("Ver todas as lutas")) : esc(tf("💸 Ver só as lutas a acertar ({0})", p.n))}</button>`
          : `<div class="muted" style="margin-top:4px">✔ Nenhum acerto seu pendente.</div>`}
        ${unpriced ? `<div style="margin-top:8px">${unpriced}</div>` : ""}</div>
      ${list.length ? `<h2>${esc(tf(pendOnly ? "Lutas a acertar ({0})" : "Lutas de boss ({0})", list.length))}</h2>${list.map((h) => bossHuntItem(h, own.get(h.id))).join("")}` : ""}
      ${loose.length && !pendOnly ? `<h2>${esc(tf("Sessões em party sem lootsplit ({0})", loose.length))}</h2>
        <p class="muted" style="margin-top:-4px">Ninguém da PT enviou o Party Hunt Analyser destas lutas. Elas ficam guardadas só para você.</p>
        ${loose.map(bossSessionItem).join("")}` : ""}
      ${rotationsBlock(d.rotations, "party")}
      ${bossStats(d)}${noNpcBlock(d)}`;
    countUp(el);
    if (S.bossOpen) {  // 0.36.9: a luta que acabou de ser colada vem aberta, sem a tela pular
      Keep.drop();  // senão o estado guardado no toque de enviar fecharia o cartão de novo
      const c = el.querySelector(`[data-k="bhunt:${S.bossOpen}"]`);
      if (c) c.open = true;
      S.bossOpen = null;
    }
    const names = [...new Set(d.hunts.flatMap((h) => h.players.map((p) => p.name)))];
    if (names.length) ensureVocations(names).then((c) => { if (c && S.page === "boss") paintVocations(el); });
    return;
  }
  const solo = d.sessions.filter((s) => s.mode !== "party" && !s.boss_hunt_id);
  paintBossForm(solo.length);
  if (!solo.length && !d.from_hunts.length) {
    el.innerHTML = `<div class="card"><b>👑 Nenhuma sessão de boss solo ainda</b>
      <p class="muted">Depois de matar um boss sozinho, abra o Hunt Analyser no Tibia, copie e cole aqui. A sessão fica só sua.</p></div>
      ${bossStats(d)}`;
    return;
  }
  const bal = solo.reduce((a, s) => a + s.balance, 0), secs = solo.reduce((a, s) => a + s.duration_seconds, 0);
  const kills = solo.reduce((a, s) => a + s.bosses.reduce((b, x) => b + x.count, 0), 0);
  // 0.36.9: o resumo, a lista e, recolhidos no fim, as estatísticas e os preços
  el.innerHTML = `
    <div class="card">
      <div class="muted">${esc(tf("Balance das suas lutas solo · {0} bosses mortos · {1}", fmt(kills), dur(secs)))}</div>
      <div class="big ${bal >= 0 ? "gold" : "neg"}">${n(bal, " gp")}</div>
      <div class="muted">${secs ? fmt(Math.round(bal * 3600 / secs)) + " gp/h · " : ""}${fmt(solo.length)} ${solo.length === 1 ? "sessão" : "sessões"}${t.hunts_value ? ` · bosses nas suas hunts ≈ ${kk(t.hunts_value)} gp` : ""}</div>
      ${unpriced ? `<div style="margin-top:8px">${unpriced}</div>` : ""}
    </div>
    ${solo.length ? `<h2>Sessões de boss (${solo.length})</h2>${solo.map(bossSessionItem).join("")}` : ""}
    ${fromHuntsBlock(d.from_hunts)}
    ${rotationsBlock(d.rotations, "solo")}
    ${bossStats(d)}${noNpcBlock(d)}`;
  countUp(el);
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-boss-pend],[data-open-k],[data-vadd-open]");
  if (!b) return;
  e.preventDefault();
  if (b.dataset.bossPend !== undefined) { S.bossPend = !S.bossPend; renderBoss(); return; }
  if (b.dataset.vaddOpen) {
    const f = document.querySelector(`[data-vadd="${b.dataset.vaddOpen}"]`);
    if (f) { f.classList.toggle("hidden"); b.classList.toggle("hidden", !f.classList.contains("hidden")); if (!f.classList.contains("hidden")) f.item.focus(); }
    return;
  }
  const box = document.querySelector(`[data-k="${b.dataset.openK}"]`);  // o próprio toque leva até o quadro
  if (box) { box.open = true; box.scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "start" }); }
});
function bossBanner(r) {
  const found = r.bosses.length ? `Bosses: ${r.bosses.map((b) => `<b>${creatureLink(b.name)}</b>${b.count > 1 ? " ×" + b.count : ""}`).join(", ")}.`
    : `<span class="neg">Nenhum boss reconhecido nessa sessão.</span> Ela foi guardada mesmo assim; confira se colou a sessão certa.`;
  return `<div class="banner ok">${r.created ? "Sessão de boss salva ✔" : "Essa sessão já estava salva ✔"} ${found}</div>`;
}
/** 0.36.9: qual texto foi colado. O Party Hunt Analyser tem "Loot Type"; o Hunt Analyser tem "Killed Monsters" / "XP Gain". */
function bossPasteKind(raw) {
  if (/^\s*Loot Type\s*:/im.test(raw)) return "party";
  if (/^\s*(Killed Monsters|Raw XP Gain|XP Gain)\s*:/im.test(raw)) return "solo";
  return null;
}
$("#bossBtn").addEventListener("click", async () => {
  const raw = $("#bossText").value.trim();
  if (!raw) return;
  const btn = $("#bossBtn"); btn.disabled = true; $("#bossErr").textContent = ""; $("#bossAsk").innerHTML = "";
  // 0.36.9: tanto faz a aba: o Party Hunt Analyser vira lootsplit e o Hunt Analyser vira a sua sessão
  const kind = bossPasteKind(raw) || S.btab;
  if (kind === "party") return bossPartySplit(raw, S.btab !== "party").finally(() => { btn.disabled = false; });
  const mode = S.btab;
  try {
    const r = await api("POST", "/api/bosses/session", { raw_text: raw, nickname: S.nick, mode });
    $("#bossText").value = ""; S.bossFormOpen = false;
    let ask = bossBanner(r);
    if (r.switched_from) {  // 0.23.0: era do personagem que estava na party de bosses do mesmo horário
      await switchActiveChar(r.saved_as);
      ask += `<div class="banner ok">🔁 ${esc(`Salva em ${r.saved_as}: ele tem um lootsplit de bosses no mesmo horário.`)}</div>`;
    }
    if (r.party) {
      ask += `<div class="banner ok">👥 ${esc(tf("Juntei ao lootsplit da luta ({0} jogadores, {1} para cada) que alguém da PT já tinha enviado. Ela está aberta na aba Party.", r.party.players_count, kk(r.party.profit_each)))}</div>`;
      S.bossOpen = r.party.id;
    } else if (mode === "party") {
      ask += `<div class="banner ok">${esc(T("Guardada só para você. Quando alguém da PT colar o Party Hunt Analyser desta luta, ela entra no lootsplit sozinha."))}</div>`;
    }
    $("#bossAsk").innerHTML = ask;
    celebrateRare(r.rare);
    celebrateRewards(r.rewards);
    await loadBoss({ quiet: true });
  } catch (err) {
    if (err.status === 0) { await queueDraft("/api/bosses/session", { raw_text: raw, nickname: S.nick, mode }, $("#bossErr")); $("#bossText").value = ""; }
    else if (err.status === 403) $("#bossErr").innerHTML = `${esc(err.message)}<div class="hint">${esc(err.hint || "")}</div>`;
    else if (err.status !== 401) $("#bossErr").textContent = err.message;
  } finally { btn.disabled = false; }
});
/** 0.22.2: o Party Hunt Analyser do boss vira lootsplit na hora. 0.36.9: em cima fica só o aviso e o que falta;
 *  a luta aparece uma vez só, aberta, na lista logo abaixo (antes vinha repetida e a tela pulava). */
async function bossPartySplit(raw, fromSolo = false) {
  try {
    const r = await api("POST", "/api/bosses/lootsplit", { raw_text: raw, nickname: S.nick, session_id: null });
    r.hunt.kind = "boss";
    $("#bossText").value = ""; S.bossFormOpen = false;
    if (r.switched_from) await switchActiveChar(r.saved_as);  // 0.23.0
    if (fromSolo) await setMode("party", { nav: false });  // era um Party Hunt Analyser: a luta fica na aba Party
    showBossTab("party");
    const msgs = partyMessages(r.hunt);
    $("#bossAsk").innerHTML = `<div class="banner ok"><div>${r.for_owner ? esc(`Salvo para ${r.saved_as} (o dono do personagem), marcado como jogado por você ✔`)
        : r.created ? esc(T("Lootsplit de boss salvo ✔ Já aparece para todos da PT.")) : esc(T("Esse lootsplit já estava salvo ✔"))}</div>
        ${fromSolo ? `<div class="hint">${esc(T("Era um Party Hunt Analyser, então virou o lootsplit da luta (aba Party)."))}</div>` : ""}
        ${r.linked > 1 ? `<div class="hint">${esc(tf("{0} sessões da PT foram juntadas.", r.linked))}</div>` : ""}
        ${r.switched_from ? `<div class="hint">🔁 ${esc(`Salvo em ${r.saved_as}, que estava na PT (você estava em ${r.switched_from}).`)}</div>` : ""}</div>
      ${bossNextStep(r.hunt)}
      ${msgs ? `<details class="card" data-k="bossmsg:${r.hunt.id}"><summary class="row"><b>${esc(T("💬 Mensagem para quem não tem o app"))}</b><span class="muted">▾</span></summary><div data-boss-messages="${r.hunt.id}">${msgs}</div></details>` : ""}`;
    S.bossOpen = r.hunt.id;
    celebrateRewards(r.rewards);
    await loadBoss({ quiet: true });
  } catch (err) {
    if (err.status === 0) { await queueDraft("/api/bosses/lootsplit", { raw_text: raw, nickname: S.nick }, $("#bossErr")); $("#bossText").value = ""; }
    else if (err.status === 403) $("#bossErr").innerHTML = `${esc(err.message)}<div class="hint">${esc(err.hint || "")}</div>`;
    else if (err.status !== 401) $("#bossErr").textContent = err.message;
  }
}
document.addEventListener("click", async (e) => {
  const del = e.target.closest("[data-del-boss-session],[data-del-boss-hunt]");
  if (!del) return;
  e.preventDefault();
  const isHunt = !!del.dataset.delBossHunt;
  if (!confirm(isHunt ? "Apagar este lootsplit de boss para todos da PT? As sessões continuam salvas." : "Apagar esta sessão de boss? Isso não pode ser desfeito.")) return;
  del.disabled = true;
  try {
    await api("DELETE", isHunt ? `/api/bosses/hunt/${del.dataset.delBossHunt}` : `/api/bosses/session/${del.dataset.delBossSession}`);
    $("#bossAsk").innerHTML = "";
    loadBoss({ quiet: true });
  } catch (err) { if (err.status !== 401) alert(err.message + (err.hint ? "\n\n" + err.hint : "")); del.disabled = false; }
});

function npcWhere(b) { return b ? `${wikiLink(b.npc, esc(b.npc), 'class="wiki-link"', "npc")}${b.city ? " <span data-i18n-skip>(" + esc(b.city) + ")</span>" : ""} <span>por ${fmt(b.price)} gp cada</span>` : "nenhum NPC compra (veja o preço médio)"; }
function alertsBlock(d) {
  return d.alerts.map((a) => {
    const p = S.prices[a.key] || { name: a.key };
    return `<div class="alert"><b>🔔 Você já tem ${fmt(a.count)}/${fmt(a.target)} ${esc(p.name)}</b>
      <div class="muted">Hora de vender: ${npcWhere(a.best)}</div>
      ${d.is_owner ? `<button class="btn2" data-sold="${esc(a.key)}" style="margin-top:8px">Vendi — zerar contagem</button>` : ""}</div>`;
  }).join("");
}
const GOAL_LABEL = { day: "Hoje", week: "Esta semana" }, METRIC_LABEL = { xp: "XP", loot: "Loot" };
function goalsBlock(d) {
  if (!d.is_owner && !d.goals.length) return "";
  const bars = d.goals.map((g) => `<div class="goal">
      <div class="row"><span>${GOAL_LABEL[g.period]} · ${METRIC_LABEL[g.metric]}</span>
        <span><b>${kk(g.done)}</b> / ${kk(g.target)}${g.metric === "loot" ? " gp" : ""} <span class="muted">(${g.pct}%)</span></span></div>
      <div class="gbar ${g.pct >= 100 ? "done" : ""}" role="progressbar" aria-valuenow="${g.pct}" aria-valuemin="0" aria-valuemax="100"><div style="width:${g.pct}%"></div></div>
    </div>`).join("");
  const val = (p, m) => (d.goals.find((g) => g.period === p && g.metric === m) || {}).target || "";
  const form = d.is_owner ? `<details style="margin-top:10px"><summary class="link">${d.goals.length ? "Alterar metas" : "Definir metas"} ▾</summary>
      <form id="goalForm" style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:8px">
        ${[["day", "xp"], ["day", "loot"], ["week", "xp"], ["week", "loot"]].map(([p, m]) => `<label class="muted" style="font-size:13px">${GOAL_LABEL[p]} · ${METRIC_LABEL[m]}${m === "loot" ? " (gp)" : ""}
          <input type="number" min="0" inputmode="numeric" data-goal="${p}:${m}" value="${val(p, m)}" placeholder="sem meta" style="padding:8px; margin-top:4px"></label>`).join("")}
        <button class="btn" style="grid-column:1/-1; margin-top:4px">Salvar metas</button>
      </form><div class="hint">Semana conta de segunda a domingo. Loot = valor dos itens pelos preços de NPC.</div></details>` : "";
  return `<h2>🎯 Metas</h2><div class="card">${bars || `<p class="muted" style="margin:0">Nenhuma meta definida.</p>`}${form}</div>`;
}
function forecastBlock(f) {
  if (!f) return "";
  const days = (n) => n == null ? "—" : n < 1 ? "menos de 1 dia" : `~${fmt(Math.round(n))} dia${Math.round(n) === 1 ? "" : "s"}`;
  const exact = f.xp_source === "highscore";
  const pct = Math.max(0, Math.min(100, f.level_pct || 0));
  const rows = (f.table || []).map((r) => `<tr${r.level % 50 === 0 ? ' class="gold"' : ""}>
      <td>${r.level}</td><td class="num">${fmt(r.xp_left)}</td><td class="num">${r.hours ? "~" + hrs(r.hours) : "—"}</td><td class="num">${days(r.days)}</td></tr>`).join("");
  return `<h2>📈 Previsão de level</h2><div class="card">
    <div class="row"><span>Level <b>${f.level}</b> · ${exact ? `<b>${pct.toFixed(1)}%</b> do level` : `<span class="muted">% do level desconhecido</span>`}</span>
      <span class="muted" style="font-size:13px">${fmt(f.xp_per_day)} XP/dia</span></div>
    ${exact ? `<div class="gbar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><div style="width:${pct}%"></div></div>` : ""}
    <div class="muted" style="font-size:13px; margin-top:6px">XP atual: <b style="color:var(--text)">${fmt(f.xp_now)}</b>${exact ? " (highscore do mundo + sessões enviadas depois)" : " (início do level)"}</div>
    <div class="row" style="margin-top:10px"><span>Próximo level (${f.next_level})</span><b>${days(f.days_next_level)}</b></div>
    <div class="row"><span>Level ${f.mark}</span><b>${days(f.days_mark)}</b></div>
    <details style="margin-top:8px"><summary class="link">Tabela de levels ▾</summary>
      <table class="lvl-table"><thead><tr><th>Level</th><th class="num">XP que falta</th><th class="num">Horas de hunt</th><th class="num">Dias</th></tr></thead><tbody>${rows}</tbody></table>
    </details>
    <div class="hint">XP de cada level pela tabela oficial do tibia.com. Dias = ritmo dos últimos 7 dias; horas = seu XP/h médio.
      ${exact ? "" : "Seu personagem não está no top 1000 de experiência do mundo, então a conta parte do início do level (é o tempo máximo)."}${f.xp_per_day ? "" : " Envie sessões desta semana para calcular os dias."}</div>
  </div>`;
}
function recordsBlock(recs) {
  if (!recs.length) return `<p class="muted">Envie sessões para ver seus recordes.</p>`;
  return recs.map((r) => `<div class="row" style="padding:8px 0; border-top:1px solid var(--line)">
      <span>${esc(r.label)}<br><span class="muted" style="font-size:12px">${when(r.started_at)}${r.place ? " · " + esc(r.place) : ""}</span></span>
      <b class="gold">${r.unit === "tempo" ? dur(r.value) : fmt(r.value) + (r.unit === "XP" ? " XP" : r.unit === "XP/h" ? " XP/h" : " " + r.unit)}</b></div>`).join("")
    + `<div class="hint">Recordes por hora consideram só sessões de 10 minutos ou mais.</div>`;
}
function sellBlock(d) {
  if (!d.sell.length) return `<p class="muted">Nenhum item acumulado ainda.</p>`;
  return `<div class="hint" style="margin:6px 0 4px">Soma dos itens das suas sessões. Você pode ter isso para vender (não sabemos o que você já vendeu: use "Vendi" para zerar).</div>`
    + d.sell.map((it) => {
      const p = S.prices[it.key] || { name: it.key };
      return `<div class="item-row" style="cursor:default; flex-wrap:wrap">
        ${itemImg(p.name)}
        <span class="item-name" data-item="${esc(it.key)}" style="cursor:pointer"><b>${fmt(it.count)}x</b> ${esc(p.name)}${it.reached ? " 🔔" : ""}<br>
          <span class="muted">${it.best ? "Vender: " + npcWhere(it.best) : "sem NPC comprador"}</span></span>
        <span class="item-val">${it.value ? kk(it.value) + " gp" : "—"}</span>
        ${d.is_owner ? `<form class="row" data-sell-form="${esc(it.key)}" style="width:100%; justify-content:flex-end; gap:6px; margin-top:4px">
            <span class="muted" style="font-size:13px">Avisar com</span>
            <input type="number" min="0" inputmode="numeric" value="${it.target || ""}" placeholder="qtd" style="width:80px; padding:6px">
            <button class="btn2" type="submit">Salvar</button>
            ${it.count ? `<button class="btn2" type="button" data-sold="${esc(it.key)}">Vendi</button>` : ""}
          </form>` : ""}
      </div>`;
    }).join("");
}
document.addEventListener("submit", async (e) => {
  if (e.target.id === "goalForm") {
    e.preventDefault();
    try {
      for (const inp of e.target.querySelectorAll("[data-goal]")) {
        const [period, metric] = inp.dataset.goal.split(":");
        await api("POST", `/api/goals/${encodeURIComponent(S.nick)}`, { period, metric, target: inp.value ? parseInt(inp.value, 10) : null });
      }
      loadStack();
    } catch (err) { if (err.status !== 401) alert(err.message); }
  }
  const sf = e.target.closest("[data-sell-form]");
  if (sf) {
    e.preventDefault();
    const v = sf.querySelector("input").value;
    try { await api("POST", `/api/sell/${encodeURIComponent(S.nick)}`, { item: sf.dataset.sellForm, target: v ? parseInt(v, 10) : null }); loadStack(); }
    catch (err) { if (err.status !== 401) alert(err.message); }
  }
});
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-sold]");
  if (!b) return;
  if (!confirm("Marcar como vendido? A contagem deste item volta a zero (o histórico continua guardado).")) return;
  try { await api("POST", `/api/sell/${encodeURIComponent(S.nick)}/sold`, { item: b.dataset.sold }); loadStack(); }
  catch (err) { if (err.status !== 401) alert(err.message); }
});

/* ---------- seletor de hunt: digita e filtra; pode criar uma nova ---------- */
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
async function ensurePlaces(force) {
  ensureOfficial();  // 0.34.0: imagens e páginas do tibia.com, sem atrasar a tela
  if (!S.places || force) S.places = await api("GET", "/api/places").catch(() => S.places || []);
  return S.places;
}
function pickerHTML(placeholder = "Digite para procurar a hunt (ex.: dragon)") {
  return `<div class="picker"><input class="pk-in" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false"><div class="pk-list hidden"></div></div>`;
}
function initPicker(root, { onPick, value, allowCreate = true, onlyWithData = false } = {}) {
  const input = root.querySelector(".pk-in"), list = root.querySelector(".pk-list");
  let opts = [], hi = 0;
  if (value) { root.dataset.placeId = value.id; input.value = value.name; }
  const render = () => {
    const raw = input.value.trim(), q = norm(raw);
    const base = (S.places || []).filter((p) => !onlyWithData || p.sessions);
    opts = base.filter((p) => !q || norm(p.name).includes(q) || norm(p.city).includes(q))
      .sort((a, b) => ((b.sessions > 0) - (a.sessions > 0)) || (norm(b.name).startsWith(q) - norm(a.name).startsWith(q))
        || (b.sessions - a.sessions) || a.name.localeCompare(b.name))
      .slice(0, 8);
    hi = 0;
    const exact = base.some((p) => norm(p.name) === q);
    let html = opts.map((p, i) => `<div class="pk-opt ${i === hi ? "on" : ""}" data-i="${i}"><b>${esc(p.name)}</b>
      <span class="muted">${esc(p.city || "")}${p.level ? " · lvl " + p.level + "+" : ""}${p.sessions ? " · " + p.sessions + " sessões" : ""}</span></div>`).join("");
    if (allowCreate && raw.length >= 3 && !exact) html += `<div class="pk-opt pk-new" data-new="1">+ Criar hunt "${esc(raw)}"</div>`;
    list.innerHTML = html || `<div class="muted" style="padding:9px 12px">Nenhuma hunt encontrada.</div>`;
    list.classList.remove("hidden");
  };
  const pick = (p) => { root.dataset.placeId = p.id; input.value = p.name; list.classList.add("hidden"); onPick && onPick(p); };
  const choose = async (el) => {
    if (!el) return;
    if (el.dataset.new) {
      try { const p = await api("POST", "/api/places", { name: input.value.trim() }); await ensurePlaces(true); pick(p); }
      catch (err) { if (err.status !== 401) alert(err.message); }
    } else if (el.dataset.i) pick(opts[+el.dataset.i]);
  };
  input.addEventListener("input", () => { delete root.dataset.placeId; render(); });
  input.addEventListener("focus", () => { input.select(); render(); });
  input.addEventListener("blur", () => setTimeout(() => list.classList.add("hidden"), 200));
  input.addEventListener("keydown", (e) => {
    const items = list.querySelectorAll(".pk-opt");
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); hi = Math.max(0, Math.min(items.length - 1, hi + (e.key === "ArrowDown" ? 1 : -1)));
      items.forEach((o, i) => o.classList.toggle("on", i === hi));
    } else if (e.key === "Enter") { e.preventDefault(); choose(items[hi]); }
  });
  list.addEventListener("mousedown", (e) => { e.preventDefault(); choose(e.target.closest(".pk-opt")); });
  return root;
}

/* ---------- página Hunts: ranking por XP/h e gold/h, level médio, comparação ---------- */
S.htab = "xp"; S.cmp = [];
/* 0.22.0: Hunts segue a barra Solo/Party: solo compara com solo, party com party. */
const huntMode = () => (S.mode === "party" ? "party" : "solo");
const xpCell = (v) => (huntMode() === "party" && !v ? "—" : kk(v));  // party: XP/h só existe se alguém juntou a sessão
function paintHuntsHead() {
  const party = huntMode() === "party";
  $("#huntsTitle").textContent = party ? "Hunts em party" : "Hunts solo";
  $("#huntsIntro").textContent = party
    ? "Lootsplits com a hunt escolhida (10 min ou mais). Gold/h = lucro de cada um por hora; XP/h vem dos Hunt Analysers juntados ao lootsplit. Party só é comparada com party."
    : "Sessões do Hunt Session Stacker com a hunt escolhida (10 min ou mais). Gold/h = balance por hora. Solo só é comparada com solo.";
  $("#huntsAllTitle").textContent = party ? "Todas as hunts em party" : "Todas as hunts solo";
}
async function loadMyHunts() {
  const el = $("#huntMine"), party = huntMode() === "party";
  el.innerHTML = skeleton("list");
  let d;
  try { d = await api("GET", `/api/places/mine?mode=${huntMode()}&nick=${encodeURIComponent(S.nick)}`); }
  catch (err) { el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  if (d.mode !== huntMode()) return;  // trocou de aba enquanto carregava
  const title = `<h2>${party ? "👥 Minhas hunts em party" : "🧍 Minhas hunts solo"}</h2>`;
  if (!d.rows.length) {
    el.innerHTML = `${title}<div class="card muted">${party
      ? `Nenhum lootsplit seu com a hunt escolhida ainda. Depois de colar o Party Hunt Analyser em 💰 Lootsplit, toque em "📍 Inserir a hunt".
        <button class="btn2" style="display:block; margin-top:8px" data-page-link="loot" data-hl-go="noplace">📍 Ver as hunts sem local</button>`
      : `Nenhuma sessão sua com a hunt escolhida ainda. Salve pelo 📈 Hunt Session Stacker e diga em qual hunt foi.`}</div>`;
    return;
  }
  el.innerHTML = `${title}<div class="card" style="padding:6px 10px">${d.rows.map((r) => `<div class="rank" data-cmp-add="${r.id}" title="Toque para comparar">
      <span class="pos">📍</span>
      <span><b class="gold">${esc(r.name)}</b><br><span class="muted" style="font-size:13px">${esc(r.city || "")} · ${r.sessions} ${party ? (r.sessions === 1 ? "lootsplit" : "lootsplits") : (r.sessions === 1 ? "sessão" : "sessões")} · ${dur(r.seconds)}${party && r.avg_team ? ` · PT de ${String(r.avg_team).replace(".", ",")} em média` : ""}</span></span>
      <span style="text-align:right"><b>${xpCell(r.xp_per_hour)} XP/h</b><br><span class="${r.gold_per_hour >= 0 ? "pos" : "neg"}" style="font-size:13px">${kk(r.gold_per_hour)} gp/h</span></span>
    </div>`).join("")}</div><div class="hint">Toque numa hunt para comparar com outras ${party ? "hunts em party" : "hunts solo"}.</div>`;
}
async function loadHunts() {
  paintHuntsHead();
  loadMyHunts();
  await ensurePlaces(true);
  const cp = $("#cmpPicker");
  if (!cp.firstElementChild) {
    cp.innerHTML = pickerHTML("Digite o nome de uma hunt para adicionar");
    initPicker(cp.firstElementChild, {
      allowCreate: false,
      onPick: (p) => { if (!S.cmp.some((x) => x.id === p.id) && S.cmp.length < 3) S.cmp.push(p); cp.querySelector(".pk-in").value = ""; renderCompare(); },
    });
  }
  showHuntTab(S.htab);
}
function showHuntTab(tab, opts = {}) {
  if (opts.push && tab !== S.htab) pushNav();
  S.htab = tab;
  updateBack();
  document.querySelectorAll("[data-htab]").forEach((b) => b.classList.toggle("on", b.dataset.htab === tab));
  $("#huntRankingBox").classList.toggle("hidden", tab === "cmp");
  $("#huntCompareBox").classList.toggle("hidden", tab !== "cmp");
  if (tab === "cmp") renderCompare(); else loadRanking();
}
async function loadRanking() {
  const el = $("#huntRanking");
  const qs = new URLSearchParams({ sort: S.htab, mode: huntMode() });
  if ($("#lvlMin").value) qs.set("min_level", $("#lvlMin").value);
  if ($("#lvlMax").value) qs.set("max_level", $("#lvlMax").value);
  if ($("#vocFilter").value) qs.set("vocation", $("#vocFilter").value);
  el.innerHTML = skeleton("list");
  let d;
  try { d = await api("GET", "/api/places/ranking?" + qs); } catch (err) { el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  if (d.mode && d.mode !== huntMode()) return;  // trocou de aba enquanto carregava
  const party = huntMode() === "party";
  if (!d.rows.length) { el.innerHTML = `<p class="muted">Nenhuma hunt ${party ? "em party" : "solo"} com dados ${$("#lvlMin").value || $("#lvlMax").value || $("#vocFilter").value ? "nesse filtro (level ou vocação; só entram jogadores com vocação conhecida)" : "ainda"}. ${party ? "Cole o lootsplit e escolha a hunt." : "Envie sessões pelo Hunt Session Stacker escolhendo a hunt."}</p>`; return; }
  const gold = S.htab === "gold";
  el.innerHTML = `<div class="card" style="padding:6px 10px">${d.rows.map((r, i) => `<div class="rank" data-cmp-add="${r.id}" title="Toque para comparar">
      <span class="pos">#${i + 1}</span>
      <span><b>${esc(r.name)}</b><br><span class="muted" style="font-size:13px">${esc(r.city || "")} · level médio ${r.avg_level ?? "—"}${r.min_level != null && r.min_level !== r.max_level ? ` (${r.min_level}–${r.max_level})` : ""} · ${r.players} jogador${r.players === 1 ? "" : "es"} · ${r.sessions} ${party ? (r.sessions === 1 ? "lootsplit" : "lootsplits") : `sess${r.sessions === 1 ? "ão" : "ões"}`}</span></span>
      <span style="text-align:right"><b class="gold">${gold ? kk(r.gold_per_hour) : xpCell(r.xp_per_hour)}${gold ? " gp/h" : " XP/h"}</b><br>
        <span class="muted" style="font-size:13px">${gold ? xpCell(r.xp_per_hour) + " XP/h" : kk(r.gold_per_hour) + " gp/h"}</span></span>
    </div>`).join("")}</div><div class="hint">Toque numa hunt para colocá-la na comparação.</div>`;
}
function renderCompare() {
  $("#cmpChips").innerHTML = S.cmp.map((p) => `<span class="chip">${esc(p.name)}<button class="x" data-cmp-del="${p.id}" aria-label="Remover">✕</button></span>`).join("")
    || `<span class="muted">Nenhuma hunt escolhida.</span>`;
  const el = $("#cmpResult");
  if (!S.cmp.length) { el.innerHTML = ""; return; }
  el.innerHTML = `<p class="muted">Carregando…</p>`;
  const mode = huntMode(), party = mode === "party";
  api("GET", `/api/places/compare?ids=${S.cmp.map((p) => p.id).join(",")}&nick=${encodeURIComponent(S.nick)}&mode=${mode}`).then((rows) => {
    if (mode !== huntMode()) return;
    const cell = (r, f) => r.stats ? f(r.stats) : "—";
    const mine = (r, f) => r.mine ? f(r.mine) : "—";
    const best = (vals) => Math.max(...vals.filter((v) => typeof v === "number"));
    const xs = rows.map((r) => r.stats ? r.stats.xp_per_hour : null), gs = rows.map((r) => r.stats ? r.stats.gold_per_hour : null);
    const dmgTypes = (d) => d && d.types.length ? d.types.slice(0, 3).map((t) => `${esc(t.name)} <span class="muted">${pctTxt(t.pct)}</span>`).join("<br>") : "—";
    const dmgMobs = (d) => d && d.mobs.length ? d.mobs.slice(0, 3).map((t) => `${creatureLink(t.name)} <span class="muted">${pctTxt(t.pct)}</span>`).join("<br>")
      + (d.other_pct ? `<br><span class="muted">(other) ${pctTxt(d.other_pct)}</span>` : "") : "—";
    const anyMine = rows.some((r) => r.mine), hard = isHardcore();
    // básico: para qualquer hunt
    const basic = [
      ["XP/h (todos)", rows.map((r, i) => cell(r, (s) => `<b class="${xs[i] === best(xs) && rows.length > 1 && s.xp_per_hour ? "gold" : ""}">${xpCell(s.xp_per_hour)}</b>`))],
      [party ? "Gold/h por pessoa (todos)" : "Gold/h (todos)", rows.map((r, i) => cell(r, (s) => `<b class="${gs[i] === best(gs) && rows.length > 1 ? "gold" : ""}">${kk(s.gold_per_hour)}</b>`))],
      ["Level médio", rows.map((r) => cell(r, (s) => `${s.avg_level ?? "—"}${s.min_level != null && s.min_level !== s.max_level ? `<br><span class="muted">${s.min_level}–${s.max_level}</span>` : ""}`))],
      [party ? "Jogadores / lootsplits" : "Jogadores / sessões", rows.map((r) => cell(r, (s) => `${s.players} / ${s.sessions}`))],
      ...(party ? [["Tamanho médio da PT", rows.map((r) => cell(r, (s) => String(s.avg_team).replace(".", ",")))]] : []),
      ["Level recomendado (wiki)", rows.map((r) => r.place.level ? r.place.level + "+" : "—")],
    ];
    // detalhes: só das hunts em que o próprio player caçou
    const rich = anyMine ? [
      [party ? "Seus lootsplits" : "Suas sessões", rows.map((r) => mine(r, (s) => `${s.sessions} · ${dur(s.seconds)}`))],
      ["Seu XP/h", rows.map((r) => mine(r, (s) => `<b>${xpCell(s.xp_per_hour)}</b>`))],
      [party ? "Seu gold/h (sua parte)" : "Seu gold/h", rows.map((r) => mine(r, (s) => `<b>${kk(s.gold_per_hour)}</b>`))],
      ["Criaturas que você mais matou", rows.map((r) => r.top_kills.map((k) => `${creatureLink(k.key)} <span class="muted">${fmt(k.count)}</span>`).join("<br>") || "—")],
      ["Itens que mais renderam para você", rows.map((r) => r.top_items.map((t) => `${wikiLink(t.name)} <span class="muted">${kk(t.value)}</span>`).join("<br>") || "—")],
      ["Seu dano recebido: elemento", rows.map((r) => dmgTypes(r.my_damage))],
      ["Seu dano recebido: criaturas", rows.map((r) => dmgMobs(r.my_damage))],
    ] : [];
    // 🔥 Player Hardcore: Input Analysers públicos daquela hunt
    const pub = hard ? [
      ["Elemento que mais bate (todos)", rows.map((r) => dmgTypes(r.damage))],
      ["Criaturas que mais batem (todos)", rows.map((r) => dmgMobs(r.damage))],
    ] : [];
    const tr = ([label, cells]) => `<tr><td class="muted">${label}</td>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
    const sep = (t) => `<tr><td colspan="${rows.length + 1}" style="text-align:left; padding-top:12px"><b>${t}</b></td></tr>`;
    el.innerHTML = `<div class="card table-wrap"><table class="cmp"><tr><th></th>${rows.map((r) => `<th>${placeLink(r.place.name)}<br><span class="muted">${esc(r.place.city || "")}</span></th>`).join("")}</tr>
      ${basic.map(tr).join("")}
      ${rich.length ? sep(`⭐ Suas hunts (${esc(S.nick)})`) + rich.map(tr).join("") : ""}
      ${pub.length ? sep("🔥 Input Analyser público") + pub.map(tr).join("") : ""}</table></div>
      <div class="hint">${party ? "Comparando só hunts em party." : "Comparando só hunts solo."} Em dourado, a melhor de cada linha.</div>
      <div class="hint">${anyMine ? `Os detalhes (criaturas, itens e dano) aparecem só nas hunts em que ${esc(S.nick)} caçou${party ? " e juntou o Hunt Analyser" : ""}.`
        : `Os detalhes (criaturas, itens e dano) aparecem nas hunts em que ${esc(S.nick)} já caçou. Aqui você vê o básico.`}</div>
      ${hard ? `<div class="hint">🔥 Input Analyser público = % do dano recebido nos Input Analysers que os jogadores compartilharam ali.</div>` : ""}`;
  }).catch((err) => { el.innerHTML = `<div class="err">${esc(err.message)}</div>`; });
}
document.addEventListener("click", (e) => {
  const tab = e.target.closest("[data-htab]");
  if (tab) return showHuntTab(tab.dataset.htab, { push: true });
  const add = e.target.closest("[data-cmp-add]");
  if (add) {
    const p = (S.places || []).find((x) => x.id === +add.dataset.cmpAdd);
    if (p && !S.cmp.some((x) => x.id === p.id)) { if (S.cmp.length >= 3) S.cmp.shift(); S.cmp.push(p); }
    return showHuntTab("cmp", { push: true });
  }
  const del = e.target.closest("[data-cmp-del]");
  if (del) { S.cmp = S.cmp.filter((p) => p.id !== +del.dataset.cmpDel); renderCompare(); }
});
$("#lvlApply").addEventListener("click", loadRanking);
$("#lvlMine").addEventListener("click", () => {
  const lv = (S.char && S.char.level) || 0;
  if (!lv) return;
  $("#lvlMin").value = Math.floor(lv * 0.8); $("#lvlMax").value = Math.ceil(lv * 1.2); loadRanking();
});

/* Janelinha do item: NPC(s) que pagam mais; passando no NPC mostra onde fica e o minimapa. */
function minimap(c) {
  const [x, y, z] = c, T = 256, SC = 2, V = 176;
  const tx = Math.floor(x / T) * T, ty = Math.floor(y / T) * T;
  const ox = V / 2 - (x - (tx - T)) * SC, oy = V / 2 - (y - (ty - T)) * SC;
  let tiles = "";
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++)
    tiles += `<img src="${MAP_TILE(tx + i * T, ty + j * T, z)}" alt="" style="left:${(i + 1) * T * SC}px; top:${(j + 1) * T * SC}px; width:${T * SC}px; height:${T * SC}px" data-err="remove">`;
  return `<div class="minimap" style="width:${V}px; height:${V}px"><div style="left:${ox}px; top:${oy}px">${tiles}</div><span class="pin"></span></div>
    <div class="muted" style="margin-top:4px">${x}, ${y}, andar ${z}</div>
    <div class="credit">🗺️ Mapa fornecido por <a href="https://tibiamaps.io/" target="_blank" rel="noopener">TibiaMaps.io</a></div>`;
}
function itemPopover(key) {
  const p = S.prices[key];
  if (!p) return "";
  let body;
  if (p.buyers && p.buyers.length) {
    body = `<div class="muted">Melhor preço de NPC: <b style="color:var(--text)">${fmt(p.npc_price)} gp</b></div>
      ${p.buyers.slice(0, 4).map((b, i) => `<div class="npc" data-npc="${i}">
          <img src="${WIKI_FILE(b.npc)}" alt="" width="40" height="40" style="image-rendering:pixelated" data-err="hide">
          <span><b>${wikiLink(b.npc, esc(b.npc), 'class="wiki-link"', "npc")}</b><br><span class="muted">${esc(b.city || "")}</span></span></div>
        <div class="npc-where hidden" data-npc-where="${i}">${esc(b.location || "")}${b.coords ? minimap(b.coords) : ""}</div>`).join("")}
      ${p.buyers.length > 4 ? `<div class="muted">+${p.buyers.length - 4} NPCs pagam o mesmo preço.</div>` : ""}
      <div class="hint">Passe o mouse (ou toque) na imagem do NPC para ver onde ele fica.</div>`;
  } else if (p.source === "moeda") {
    body = `<div class="muted">Moeda: vale ${fmt(p.npc_price)} gp.</div>`;
  } else {
    body = `<div class="muted">Nenhum NPC compra este item.</div>
      <div class="muted" style="margin:6px 0">Preço médio dos usuários: <b style="color:var(--text)">${p.avg_price ? fmt(p.avg_price) + " gp" : "—"}</b>${p.avg_count ? ` (${p.avg_count} ${p.avg_count === 1 ? "pessoa" : "pessoas"})` : ""}</div>
      <form class="price-form row" data-price-item="${esc(key)}" style="flex-wrap:wrap; gap:6px">
        <input type="number" min="0" step="1" inputmode="numeric" placeholder="Seu preço (gp)" value="${p.my_price ?? ""}" data-tc-gp style="padding:8px 10px; flex:1 1 120px; min-width:0">${tcAfter(p.my_price)}
        <button class="btn2" type="submit">Salvar</button>
      </form>
      <div class="hint">Seu preço: ${p.my_price ? fmt(p.my_price) + " gp" : "não informado"}. Ele entra na média de todos.</div>`;
  }
  const unit = p.my_price || p.npc_price || p.avg_price || p.unit_price || 0;  // 0.32.2: o mesmo valor em Tibia Coin
  const options = linkOptions(p.name);
  return `${cardHead(options)}${cardTitle(itemImg(p.name, 32), p.name)}${tcBox(unit, "preço")}
    <div class="card-source">${cardSource("wikibr")}</div>${body}${cardMore(options)}
    <div class="credit">Imagem: TibiaWiki BR</div>`;
}
/* ---------- 0.34.0: card de detalhes (item, criatura, boss, NPC e hunt) ---------- */
const CARD_ROWS = { class: "Classe", hp: "Vida (HP)", exp: "Experiência", summon_mana: "Mana para invocar",
  convince_mana: "Mana para convencer", paralysable: "Pode ser paralisada", sees_invisible: "Vê invisíveis",
  city: "Cidade", location: "Localização", level: "Level recomendado", premium: "Premium", buys_total: "Itens que compra" };
const CARD_LISTS = { weakness: "Fraca contra", strong: "Resistente a", immune: "Imune a", healed: "Curada por",
  loot: "Loot", rare: "Loot raro", buys: "O que compra (maiores preços)" };
const CARD_SOURCES = { wikibr: "Dados: TibiaWiki BR", fandom: "Dados: TibiaWiki (tibia.fandom.com), CC BY-SA",
  tibiacom: "Dados: tibia.com © CipSoft, trazidos pelo TibiaData" };
const outLink = (url, html, cls) => `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener">${html}</a>`;
/** Cabeçalho: em destaque, o site do link principal (a quem damos o crédito no idioma escolhido). */
function cardHead(options) {
  if (!options.length) return `<div class="card-head"><span class="card-kicker">Sem página nos sites de consulta</span></div>`;
  return `<div class="card-head"><span class="card-kicker">Página principal e crédito</span>
    ${outLink(options[0].url, `<span data-i18n-skip>📚 ${esc(SITES[options[0].site])} ↗</span>`, "card-site")}</div>`;
}
/** Segunda e terceira opção, só quando a página existe. */
function cardMore(options) {
  const rest = options.slice(1);
  if (!rest.length) return "";
  return `<div class="card-more"><span class="muted">Abrir também em:</span>${rest.map((o) =>
    outLink(o.url, `<span data-i18n-skip>${esc(SITES[o.site])}</span>${o.list ? " <span>(lista de bosses)</span>" : ""} ↗`, "card-alt")).join("")}</div>`;
}
const cardSource = (source) => `<span>${CARD_SOURCES[source]}</span>`;
const cardTitle = (img, name) => `<div class="pop-head">${img}<b data-i18n-skip>${esc(name)}</b></div>`;
function cardValue(key, v) {
  if (v === true || v === false) return `<span>${v ? "Sim" : "Não"}</span>`;
  if (typeof v === "number") return `<span data-i18n-skip>${key === "level" ? fmt(v) + "+" : fmt(v)}</span>`;
  return key === "city" && String(v).startsWith("Viaja") ? `<span>${esc(v)}</span>` : `<span data-i18n-skip>${esc(v)}</span>`;
}
function cardList(key, list) {
  const items = key === "buys" ? list.map(([name, price]) => `${name} (${fmt(price)} gp)`) : list;
  const text = `<span data-i18n-skip>${esc(items.join(", "))}</span>`;
  if (items.length <= 12) return `<div class="card-list"><b>${CARD_LISTS[key]}</b>: ${text}</div>`;
  return `<details class="card-list"><summary><b>${CARD_LISTS[key]}</b> <span data-i18n-skip>(${items.length})</span></summary>${text}</details>`;
}
/** Texto longo vem em inglês do tibia.com: aberto no site em inglês, recolhido e avisado nos outros idiomas. */
function cardTexts(t) {
  if (!t) return "";
  const body = [t.behaviour, t.description].filter(Boolean).map((x) => `<p data-i18n-skip lang="en" style="white-space:pre-line">${esc(x)}</p>`).join("");
  return `<details class="card-list"${I18N.lang === "en" ? " open" : ""}><summary><b>Descrição</b>${I18N.lang === "en" ? "" : ' <span class="muted">(texto em inglês)</span>'}</summary>
    <div class="card-source">${cardSource(t.source)}</div>${body}</details>`;
}
function detailCard(d) {
  const options = linkOptions(d.name, d.tibiacom && !d.tibiacom.list ? d.tibiacom.url : "");
  if (d.tibiacom && d.tibiacom.list) options.push({ site: "tibiacom", url: d.tibiacom.url, list: true });  // boss: só a lista geral
  const official = d.image || "";
  const img = d.kind === "creature" || d.kind === "boss" ? creatureImg(d.name, official ? 64 : 40, official || undefined)
    : d.kind === "npc" ? `<img src="${WIKI_FILE(d.name)}" alt="" width="40" height="40" style="image-rendering:pixelated" data-err="hide">` : "";
  const blocks = d.blocks.map((b) => `<div class="card-source">${cardSource(b.source)}</div>
    ${b.rows.map(([k, v]) => `<div class="card-row"><span class="muted">${CARD_ROWS[k]}</span>${cardValue(k, v)}</div>`).join("")}
    ${b.lists.map(([k, v]) => cardList(k, v)).join("")}`).join("");
  return `${cardHead(options)}${cardTitle(img, wikiTitle(d.name))}${blocks}${cardTexts(d.texts)}
    ${d.coords ? minimap(d.coords) : ""}${cardMore(options)}
    ${img ? `<div class="credit">${official ? "Imagem: tibia.com © CipSoft, trazida pelo TibiaData" : "Imagem: TibiaWiki BR"}</div>` : ""}`;
}
/** Sem detalhes no site: ainda assim o card mostra o nome e os links que existem. */
function bareCard(name, note) {
  const options = linkOptions(name);
  return `${cardHead(options)}${cardTitle("", name)}<div class="muted">${note}</div>${cardMore(options)}`;
}
const pop = Object.assign(document.createElement("div"), { id: "pop", className: "pop hidden" });
document.body.appendChild(pop);
let popKey = null, popHideT = null;
function placePop(anchor) {
  pop.style.left = pop.style.top = "0px";  // na posição antiga ele podia alargar a tela do celular antes da medida
  pop.classList.remove("hidden");
  const screen = document.documentElement.clientWidth;
  const r = anchor.getBoundingClientRect(), w = Math.min(320, screen - 24);
  pop.style.width = w + "px";
  pop.style.left = Math.max(12, Math.min(r.left, screen - w - 12)) + window.scrollX + "px";
  // abre para o lado com mais espaço; o que não couber rola dentro do card
  const below = window.innerHeight - r.bottom - 12, above = r.top - 12;
  const up = below < 320 && above > below;
  pop.style.maxHeight = Math.max(180, up ? above : below) + "px";
  pop.style.top = (up ? Math.max(8, r.top - 4 - pop.offsetHeight) : r.bottom + 4) + window.scrollY + "px";
}
function closePop() { clearTimeout(popHideT); clearTimeout(popOpenT); pop.classList.add("hidden"); popKey = null; }
function showPop(row) {
  clearTimeout(popHideT);
  const key = "item:" + row.dataset.item;
  if (popKey !== key) { pop.innerHTML = itemPopover(row.dataset.item); popKey = key; pop.scrollTop = 0; }
  placePop(row);
}
let popOpenT = null, lastPointer = "mouse";
const cardCache = new Map();
async function showCard(el) {
  clearTimeout(popHideT);
  if (!S.token) return;  // sem conta (Lootsplit aberto): fica só o link
  const kind = el.dataset.card, name = el.dataset.cardName, key = `${kind}:${nameKey(name)}`;
  if (popKey === key) return placePop(el);
  popKey = key; pop.scrollTop = 0;
  let d = cardCache.get(key);
  if (d === undefined) {
    pop.innerHTML = bareCard(name, "Carregando detalhes…");
    placePop(el);
    try {
      await ensureOfficial();
      d = await api("GET", `/api/card?kind=${kind}&name=${encodeURIComponent(name)}`);
      if (kind !== "creature" && kind !== "item") cardCache.set(key, d);  // preço muda; criatura é refeita pelo servidor
    } catch (err) {
      d = null;
      if (err.status !== 404) { if (popKey === key) { pop.innerHTML = bareCard(name, "Não foi possível carregar os detalhes agora."); placePop(el); } return; }
    }
    if (popKey !== key) return;  // a pessoa já foi para outro nome
  }
  if (d && d.kind === "item") { S.prices[d.price.key] = d.price; pop.innerHTML = itemPopover(d.price.key); }
  else pop.innerHTML = d ? detailCard(d) : bareCard(name, "Ainda não há detalhes para este nome.");
  placePop(el);
}
/** Nome com card, fora do próprio card (dentro dele os links só abrem a página). */
const cardTarget = (el) => { const t = el.closest && el.closest("[data-card]"); return t && !t.closest("#pop") ? t : null; };
function hidePopSoon() { clearTimeout(popHideT); popHideT = setTimeout(closePop, 350); }
document.addEventListener("pointerdown", (e) => { lastPointer = e.pointerType || "mouse"; }, true);
document.addEventListener("mouseover", (e) => {
  if (lastPointer !== "mouse") return;  // no toque quem abre é o clique
  clearTimeout(popOpenT);
  const card = cardTarget(e.target);
  if (card) { clearTimeout(popHideT); popOpenT = setTimeout(() => showCard(card), 250); return; }
  const row = e.target.closest("[data-item]");
  if (row) return showPop(row);
  if (e.target.closest("#pop")) { clearTimeout(popHideT); const n = e.target.closest("[data-npc]"); if (n) toggleWhere(n.dataset.npc, true); return; }
  if (!pop.classList.contains("hidden") && !pop.contains(document.activeElement)) hidePopSoon();
});
document.addEventListener("focusin", (e) => { const card = cardTarget(e.target); if (card && card.matches(":focus-visible")) showCard(card); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePop(); });
I18N.onChange(() => closePop());
function toggleWhere(i, show) {
  pop.querySelectorAll("[data-npc-where]").forEach((w) => w.classList.toggle("hidden", !(w.dataset.npcWhere === String(i) && show)));
}
document.addEventListener("click", async (e) => {
  const card = cardTarget(e.target);
  if (card) {
    clearTimeout(popOpenT);
    // toque: o 1º abre o card (os links ficam nele). Mouse e teclado: o clique no link vai para a página principal.
    const touch = e.detail !== 0 && lastPointer !== "mouse";
    if (!card.matches("a") || (touch && S.token)) { e.preventDefault(); showCard(card); }
    else closePop();
    return;
  }
  const row = e.target.closest("[data-item]");
  if (row) { if (!e.target.closest("a")) showPop(row); return; }
  const npc = e.target.closest("#pop [data-npc]");
  if (npc && !e.target.closest("a")) { toggleWhere(npc.dataset.npc, true); return; }  // toque no celular: mostra o local deste NPC
  if (!e.target.closest("#pop")) closePop();
  const per = e.target.closest("[data-period]");
  if (per) { S.period = +per.dataset.period; loadStack(); }
  const lc = e.target.closest("[data-loot-chart]");
  if (lc) { const box = $("#lootChart"); box.classList.toggle("hidden"); lc.textContent = box.classList.contains("hidden") ? "📊 Gráfico" : "📊 Ocultar gráfico"; }
});
document.addEventListener("submit", async (e) => {
  const f = e.target.closest("[data-price-item]");
  if (!f) return;
  e.preventDefault();
  const v = f.querySelector("input").value.trim();
  try {
    S.prices[f.dataset.priceItem] = await api("POST", "/api/items/price", { item: f.dataset.priceItem, price: v === "" ? null : parseInt(v, 10) });
    closePop();
    await (S.page === "boss" ? loadBoss() : loadStack());
  } catch (err) { if (err.status !== 401) alert(err.message); }
});
/* ---------- 0.20.0: salvar primeiro, perguntar depois (Stacker e Lootsplit) ---------- */
// Hardcore: hunt + (party: sessão) + Input Analyser · Comum: hunt (+ party: sessão) · Novato: só salva.
const pctTxt = (p) => Number(p || 0).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "%";
const INPUT_LOCK_TIP = "Assim que adicionar, não há como editar.";
const PLACE_LOCKED_MSG = "Para alterar novamente, entre em contato com o administrador.";
const Flow = { kind: null, id: null, steps: [], banner: "", after: null, compare: null };
const flowBase = () => (Flow.kind === "hunt" ? `/api/hunt/${Flow.id}` : Flow.kind === "boss" ? `/api/bosses/hunt/${Flow.id}` : `/api/stacker/session/${Flow.id}`);  // 0.36.7: boss

function openStackFlow(text = "", autoSave = false) {
  openModal(`<h3>📈 Hunt Analyser</h3>
    <label class="muted" for="flowText">Cole aqui o Hunt Analyser (sessão individual)</label>
    <textarea id="flowText" spellcheck="false" style="margin-top:6px" placeholder="Session data: From ... to ...&#10;Session: 01:30h&#10;Raw XP Gain: ...&#10;XP Gain: ...">${esc(text)}</textarea>
    <button class="btn2 paste-btn" data-paste-into="flowText" data-paste-err="flowErr" type="button">📋 Colar da área de transferência</button>
    <div class="actions"><button class="btn" id="flowSave" type="button">Salvar</button><button class="btn2" data-close-modal type="button">Cancelar</button></div>
    <div class="err" id="flowErr"></div>`);
  if (autoSave && text) $("#flowSave").click(); else setTimeout(() => $("#flowText") && $("#flowText").focus(), 50);
}
$("#stackOpen").addEventListener("click", () => openStackFlow());

/* ---------- 0.32.2: 🪙 Valor da Tibia Coin ----------
   Cada personagem guarda quantas gold coins vale 1 Tibia Coin. Preencher uma vez basta: onde há valor em gold coins
   (cofre dos bosses, por exemplo) o app mostra também em Tibia Coin, e digitar em Tibia Coin converte para gold coins. */
const tcRow = (name) => ((S.me && S.me.chars) || []).find((c) => c.name.toLowerCase() === String(name || "").toLowerCase());
const tcRateOf = (name = S.nick) => (tcRow(name) || {}).tc_gold || 0;
const tcNum = (n) => Number(Math.round(n * 100) / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
const tcLineOf = (r) => tf("1 Tibia Coin = {0} · 25 Tibia Coin = {1} · 250 Tibia Coin = {2}", fmt(r) + " gp", fmt(r * 25) + " gp", fmt(r * 250) + " gp");
/** "≈ 12,5 Tibia Coin" para um valor em gp (vazio enquanto a pessoa não informou o valor da Tibia Coin). */
function tcOf(gp, name = S.nick) {
  const r = tcRateOf(name);
  return r && gp > 0 ? ` · ${tf("≈ {0} Tibia Coin", tcNum(gp / r))}` : "";
}
/** Campo em Tibia Coin ao lado de um campo em gp (marque o campo em gp com data-tc-gp). */
function tcAfter(gp = null, name = S.nick) {
  const r = tcRateOf(name);
  if (!r) return "";
  return `<input type="number" min="0" step="any" inputmode="decimal" data-tc-link placeholder="Tibia Coin" aria-label="Tibia Coin" title="Tibia Coin"
    value="${gp > 0 ? Math.round((gp / r) * 100) / 100 : ""}" style="flex:1 1 110px; min-width:0; max-width:160px">`;
}
function tcBar(name = S.nick, inner = false, noHint = false) {
  const r = tcRateOf(name);
  return `<div class="${inner ? "tc-inner" : "card"} tcbar" data-tcbar="${esc(name)}" data-tc-inner="${inner ? 1 : ""}"><div class="row"><b>🪙 Valor da Tibia Coin</b><span class="muted" style="font-size:13px" data-i18n-skip data-tc-line>${r ? esc(tcLineOf(r)) : ""}</span></div>
    <div class="row" style="justify-content:flex-start; gap:8px; flex-wrap:wrap; margin-top:6px">
      <input data-tc-rate inputmode="numeric" autocomplete="off" placeholder="Gold coins por 1 Tibia Coin" value="${r || ""}" style="flex:1 1 220px; min-width:0" aria-label="Gold coins por 1 Tibia Coin">
      <button class="btn2" data-tc-save type="button">Salvar</button></div>
    ${noHint ? "" : `<div class="hint">Informe quantas gold coins vale 1 Tibia Coin. Os valores em gold coins passam a aparecer também em Tibia Coin.</div>`}
    <div class="err" data-tc-err></div></div>`;
}
document.addEventListener("input", (e) => {
  const rate = e.target.closest("[data-tc-rate]");
  if (rate) {
    const bar = rate.closest("[data-tcbar]"), v = parseInt(rate.value.replace(/\D/g, ""), 10) || 0;
    bar.querySelector("[data-tc-line]").textContent = v ? tcLineOf(v) : "";
    return;
  }
  const r = tcRateOf();
  if (!r) return;
  if (e.target.matches("[data-tc-link]")) {  // digitou em Tibia Coin: converte para gold coins
    const gp = e.target.previousElementSibling;
    if (gp && gp.matches("[data-tc-gp]")) { gp.value = e.target.value === "" ? "" : Math.round(parseFloat(e.target.value) * r); gp.dispatchEvent(new Event("input", { bubbles: true })); }
  } else if (e.target.matches("[data-tc-gp]")) {  // digitou em gold coins: mostra em Tibia Coin
    const tc = e.target.nextElementSibling;
    if (tc && tc.matches("[data-tc-link]")) tc.value = e.target.value === "" ? "" : Math.round((parseFloat(e.target.value) / r) * 100) / 100;
  }
});
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-tc-save]");
  if (!b) return;
  e.preventDefault();
  const bar = b.closest("[data-tcbar]"), name = bar.dataset.tcbar, err = bar.querySelector("[data-tc-err]");
  const v = parseInt(bar.querySelector("[data-tc-rate]").value.replace(/\D/g, ""), 10) || 0;
  err.textContent = "";
  try {
    const r = await api("POST", `/api/coin/${encodeURIComponent(name)}`, { gold: v });
    const row = tcRow(name);
    if (row) row.tc_gold = r.gold;
    document.querySelectorAll(`[data-tcbar="${CSS.escape(name)}"]`).forEach((x) => { x.outerHTML = tcBar(name, !!x.dataset.tcInner, !x.querySelector(".hint")); });
    if (S.page === "boss") loadBoss({ quiet: true });
    else if (S.page === "home") loadHome();
    else if (S.page === "chars") renderChars();
  } catch (ex) { if (ex.status !== 401) err.textContent = ex.message; }
});

/* ---------- 0.32.2: 📥 Exportar para Excel ---------- */
function exportCard() {
  return `<details class="card" id="exportCard"><summary class="row"><b>📥 Exportar para Excel</b><span class="muted">▾</span></summary>
    <div id="exportBody"><p class="muted">Abra para escolher o que exportar.</p></div></details>`;
}
document.addEventListener("toggle", async (e) => {
  if (e.target.id !== "exportCard" || !e.target.open) return;
  const body = $("#exportBody");
  try {
    const r = await api("GET", "/api/export/sections");
    body.innerHTML = `<p class="hint" style="margin-top:0">Escolha o que levar para a planilha. Cada item vira uma aba, com os números por trás dos gráficos, para você guardar e acompanhar o seu personagem.</p>
      <div class="chips">${r.sections.map((s) => `<label class="check-row"><input type="checkbox" data-exp-sec value="${s.key}" checked> ${esc(T(s.label))}</label>`).join("")}</div>
      <button class="btn2" data-export-go type="button" style="margin-top:8px">📥 Baixar planilha (.xlsx)</button><div class="err" id="exportErr"></div>`;
  } catch (err) { body.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
}, true);
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-export-go]");
  if (!b) return;
  e.preventDefault();
  const secs = [...document.querySelectorAll("[data-exp-sec]:checked")].map((x) => x.value);
  const err = $("#exportErr");
  err.textContent = "";
  if (!secs.length) { err.textContent = T("Marque pelo menos uma opção."); return; }
  b.disabled = true;
  try {
    const res = await timedFetch(S.api + `/api/export/${encodeURIComponent(S.nick)}?sections=${secs.join(",")}&lang=${encodeURIComponent(I18N.lang)}`, { headers: authHeaders() }, 60000);
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error((d.detail && d.detail.message) || d.detail || `Erro ${res.status}`); }
    const url = URL.createObjectURL(await res.blob()), a = document.createElement("a");
    a.href = url; a.download = `${S.nick.replace(/[^A-Za-z0-9_-]+/g, "_")}-${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (ex) { err.textContent = ex.message || T("Sem conexão. Tente de novo quando voltar."); }
  finally { b.disabled = false; }
});

/* ---------- 0.32.2: 📅 Relatório semanal da party ---------- */
function partyReportCard() {
  return `<details class="card" id="partyReport"><summary class="row"><b>📅 Relatório semanal da party</b><span class="muted">▾</span></summary>
    <div id="partyReportBody"><p class="muted">Abra para carregar.</p></div></details>`;
}
document.addEventListener("toggle", async (e) => {
  if (e.target.id !== "partyReport" || !e.target.open) return;
  const body = $("#partyReportBody");
  try {
    const r = await api("GET", `/api/party-report/${encodeURIComponent(S.nick)}?weeks=8`);
    body.innerHTML = r.weeks.map((w) => `<div class="card" style="margin:8px 0; padding:10px">
        <div class="row"><b>${esc(tf("Semana de {0}", brData(w.week)))}</b><span class="muted" data-i18n-skip>${esc(tf("{0} · {1} em party", w.hunts === 1 ? tf("{0} hunt", w.hunts) : tf("{0} hunts", w.hunts), hrs(w.seconds / 3600)))}</span></div>
        <div class="row"><span class="muted">Seu rateio</span><b class="${w.profit >= 0 ? "pos" : "neg"}" data-i18n-skip>${gpx(w.profit)}</b></div>
        <div class="row"><span class="muted">Líquido</span><b class="${w.net >= 0 ? "gold" : "neg"}" data-i18n-skip>${esc(tf("{0} ({1}/h)", gpx(w.net), gpx(w.per_hour)))}</b></div>
        ${r.gear && w.gear_cost ? `<div class="row"><span class="muted">Imbuements</span><b class="neg" data-i18n-skip>−${gpx(w.gear_cost)}</b></div>${deductedLine(w.net, w.gear_cost)}` : ""}
        ${w.mates.length ? `<div class="muted" style="font-size:13px" data-i18n-skip>${esc(tf("Jogou mais com: {0}", w.mates.map((m) => `${m.name} (${m.hunts})`).join(", ")))}</div>` : ""}
        <details style="margin-top:6px"><summary class="link">Hunts da semana ▾</summary>
          ${w.list.map((h) => `<div class="row muted" style="font-size:13px; padding:3px 0"><span data-i18n-skip>${esc(when(h.started_at))} · ${esc(h.place || "—")} · ${dur(h.seconds)}</span>
            <span data-i18n-skip>${gpx(h.profit)}${h.gear_cost ? ` · −${gpx(h.gear_cost)}` : ""}</span></div>`).join("")}</details></div>`).join("")
      || `<p class="muted">Nenhuma hunt em party nas últimas semanas.</p>`;
  } catch (err) { body.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
}, true);

/* ---------- 0.32.0: ⚔️ Equipamentos e gastos invisíveis (Player Hardcore) ----------
   Itens com imbuements, anéis e amuletos recarregáveis, sets por hunt e o custo por hora de uso,
   que entra sozinho no lucro líquido. Preços informados pelo jogador (ou a média do mundo). */
const G = { data: null, cat: null, places: null };
const gearUrl = (p = "") => `/api/gear/${encodeURIComponent(S.nick)}${p}`;
const gpx = (n) => fmt(Math.round(n || 0)) + " gp";
/** 0.36.4: horas em horas e minutos, igual ao dur() do resto do site (16h45, 20h00). Hora não tem fração: 16,75 h eram 16h45. */
const hrs = (h) => {
  const m = Math.round((h || 0) * 60);
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`;
};
const imbName = (k) => ((G.cat.imbuements.find((i) => i.key === k) || {}).name || k);
const T = (x) => I18N.t(x);
const TIER = ["Basic", "Intricate", "Powerful"];
const SRC_LABEL = { mine: "seu preço", world: "média do mundo", all: "média geral", default: "preço padrão" };
/** Frase do melhor jeito de montar o imbuement (montada aqui para sair no idioma escolhido). */
function adviceText(key, tier, best) {
  const nm = imbName(key).split(" (")[0], k = best.token_levels;
  if (!k) return tf("{0}: compre todos os itens no market.", nm);
  if (k === tier) return tf("{0}: troque por {1} gold tokens no NPC.", nm, best.tokens);
  return tf("{0}: troque {1} gold tokens (níveis 1 a {2}) e compre no market só os itens dos níveis {3} a {4}.", nm, best.tokens, k, k + 1, tier);
}
/** Nome de um registro do relatório/uso: o que vem do servidor com "(recarga)" sai traduzido. */
const usageLabel = (l) => String(l).replace(/ \(recarga\)$/, ` (${T("recarga")})`);

async function loadGear(opts = {}) {
  const el = $("#gearResult");
  G.msg = ""; G.act = null;
  if (!G.tab) { try { G.tab = (await kv.get("geartab")) || "itens"; } catch { G.tab = "itens"; } }  // 0.32.5: abre na última aba usada
  if (!opts.quiet && !Keep.active()) el.innerHTML = skeleton("stack");
  try {
    if (!G.cat) G.cat = await api("GET", "/api/gear/catalog");
    if (!G.places) G.places = await api("GET", "/api/places").catch(() => []);
    G.data = await api("GET", gearUrl());
  } catch (err) { el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  paintGear();
}

/** 0.32.4: painel de ação embaixo do imbuement (horas, reiniciar, trocar), no lugar das janelas do navegador. */
function chargePanel(c, it) {
  if (!G.act || G.act.id !== c.id) return "";
  const kind = G.act.kind;
  const hoursField = (label) => `<label class="muted" style="display:block; margin-top:6px">${esc(T(label))}
      <input data-pn-hours type="text" maxlength="6" value="${kind === "hours" ? 1 : 0}" inputmode="decimal" autocomplete="off" style="width:90px; padding:4px 6px"></label>`;
  const buttons = (go, label) => `<div class="row" style="justify-content:flex-start; gap:10px; margin-top:8px">
      <button class="btn2" data-gear="${go}:${c.id}" type="button">${esc(T(label))}</button>
      <button class="link" data-gear="pn-close:${c.id}" type="button">Cancelar</button></div>`;
  let inner = "";
  if (kind === "hours") {
    inner = `<div class="muted" style="font-size:13px">Quantas horas você usou esse imbuement sem registrar numa hunt?</div>${hoursField("Horas")}${buttons("do-hours", "Somar horas")}`;
  } else if (kind === "restart") {
    inner = `<div class="muted" style="font-size:13px">Refez o imbuement? O contador volta a zero e o custo novo usa os preços de hoje.</div>
      ${hoursField("Horas usadas que não foram para nenhuma hunt (opcional)")}${buttons("do-restart", "Reiniciar")}`;
  } else if (kind === "swap") {
    const allowed = G.cat.allowed[it.kind] || {};
    const others = new Set(it.charges.filter((x) => x.id !== c.id).map((x) => x.imbuement));
    const blocked = new Set([...(it.native || []), ...(it.elements || []).flatMap((e) => G.cat.blocks[e] || [])]);
    const opts = Object.keys(allowed).filter((k) => !others.has(k) && !blocked.has(k));
    inner = `<div class="muted" style="font-size:13px">Trocar por outro imbuement (ou outro nível): o atual sai e o novo entra com o contador zerado.</div>
      <div class="row" style="justify-content:flex-start; gap:8px; flex-wrap:wrap; margin-top:6px" data-swap-form="${c.id}">
        <select data-imb-key aria-label="Imbuement">${opts.map((k) => `<option value="${k}"${k === c.imbuement ? " selected" : ""}>${esc(imbName(k))}</option>`).join("")}</select>
        <select data-imb-tier aria-label="Nível">${[1, 2, 3].map((t) => `<option value="${t}"${t === c.tier ? " selected" : ""}>${TIER[t - 1]}</option>`).join("")}</select>
        <div class="hint" data-imb-plan style="flex-basis:100%; margin:0"></div></div>
      ${hoursField("Horas usadas que não foram para nenhuma hunt (opcional)")}${buttons("do-swap", "Trocar")}`;
  }
  return `<div class="panel-act" data-pn="${c.id}" style="margin-top:8px; padding:8px 10px; border-radius:10px; background:rgba(127,127,127,.1)">${inner}</div>`;
}

function chargeRow(c, it) {
  const acc = c.imbuement.startsWith("charge:");
  const nm = acc ? `<span>${T("Recarga com silver token")}</span>` : `<span>${esc(imbName(c.imbuement))}</span> · <span>${TIER[c.tier - 1]}</span>`;
  const how = !acc && c.plan && c.plan.best ? `<div class="hint">💡 ${esc(adviceText(c.imbuement, c.tier, c.plan.best))}</div>` : "";
  return `<div class="card" style="margin:8px 0; padding:10px">
    <div class="row"><b>${nm}</b><span class="muted">${esc(tf("{0} por {1} · {2}/h", gpx(c.total_cost), hrs(c.hours_total), gpx(c.hourly)))}</span></div>
    <div class="gbar" style="margin:6px 0"><div style="width:${c.fraction}%"></div></div>
    <div class="muted" style="font-size:13px">${esc(tf("Usado {0} · ciclo atual: {1} de {2}", hrs(c.hours_used), hrs(c.hours_used % c.hours_total), hrs(c.hours_total)))}</div>
    ${!c.cycles && !acc && c.fraction >= GEAR_WARN_FRACTION ? `<div class="banner" style="margin-top:6px">${esc(tf("⏳ Faltam {0} para completar o ciclo de {1}.", hrs(c.hours_left), hrs(c.hours_total)))}</div>` : ""}
    ${c.cycles ? `<div class="banner" style="margin-top:6px">${esc(tf(c.cycles === 1 ? "⏰ {0} ciclo de {1} completo: hora de refazer o imbuement." : "⏰ {0} ciclos de {1} completos: hora de refazer o imbuement.", c.cycles, hrs(c.hours_total)))}</div>` : ""}
    ${how}
    <div class="row" style="justify-content:flex-start; gap:10px; margin-top:6px; flex-wrap:wrap">
      <button class="link" data-gear="hours:${c.id}" type="button">Usei e não informei</button>
      <button class="link" data-gear="restart:${c.id}" type="button">🔄 Reiniciar contador</button>
      ${acc ? "" : `<button class="link" data-gear="swap:${c.id}" type="button">🔁 Trocar</button>`}
      <button class="danger-link" data-gear="rmcharge:${c.id}" type="button">Tirar</button></div>
    ${chargePanel(c, it)}</div>`;
}

function imbueForm(it) {
  if (it.catalog) {
    return it.charges.length ? "" : `<button class="btn2" data-gear="recharge:${it.id}" type="button">⚡ Registrar recarga (silver tokens)</button>`;
  }
  const allowed = G.cat.allowed[it.kind] || {};
  const have = new Set(it.charges.map((c) => c.imbuement));
  const blocked = new Set([...it.native, ...(it.elements || []).flatMap((e) => G.cat.blocks[e] || [])]);  // efeito de fábrica
  const opts = Object.keys(allowed).filter((k) => !have.has(k) && !blocked.has(k));
  if (it.charges.length >= it.slots || !opts.length) return it.charges.length >= it.slots ? `<div class="hint">${esc(tf("Todos os {0} slots em uso.", it.slots))}</div>` : "";
  return `<div data-imbue-form="${it.id}"><div class="row" style="justify-content:flex-start; gap:8px; flex-wrap:wrap">
    <select data-imb-key aria-label="Imbuement">${opts.map((k) => `<option value="${k}">${esc(imbName(k))}</option>`).join("")}</select>
    <select data-imb-tier aria-label="Nível">${[1, 2, 3].map((t) => `<option value="${t}"${t === 3 ? " selected" : ""}>${TIER[t - 1]}</option>`).join("")}</select>
    <button class="btn2" data-gear="imbue:${it.id}" type="button">＋ Imbuement</button></div>
    <div class="hint" data-imb-plan></div></div>`;
}

function itemCard(it) {
  const used = it.charges.length;
  return `<details class="card" data-k="i${it.id}" ${used ? "" : "open"}><summary><div class="row"><b>${esc(it.name)}</b>
      <span class="muted">${esc(it.catalog ? tf("{0} · {1}/h", T(it.kind_name), gpx(it.hourly)) : tf("{0} · {1}/{2} slots · {3}/h", T(it.kind_name), used, it.slots, gpx(it.hourly)))}</span></div></summary>
    ${it.charges.map((c) => chargeRow(c, it)).join("")}
    ${imbueForm(it)}
    ${it.native && it.native.length ? `<div class="hint">${esc(tf("Já traz de fábrica: {0}.", it.native.map((k) => imbName(k)).map(T).join(", ")))}</div>` : ""}
    ${it.lifetime && it.lifetime.length ? `<div class="hint" data-i18n-skip>${esc(tf("Total já usado neste equipamento: {0}", it.lifetime.map((l) => `${T(l.label)} ${hrs(l.hours)}`).join(" · ")))}</div>` : ""}
    ${it.catalog ? "" : elementsEditor(it)}
    <div style="margin-top:8px"><button class="danger-link" data-gear="rmitem:${it.id}" type="button">🗑 Apagar este item</button></div></details>`;
}
const ELEM_PT = { physical: "Físico", holy: "Sagrado", earth: "Terra", energy: "Energia", death: "Morte", ice: "Gelo", fire: "Fogo" };
const elemList = (els) => (els || []).map((e) => T(ELEM_PT[e])).join(", ");
/** 0.32.2: efeito de fábrica do item (elementos). Quem já traz o elemento não aceita o imbuement do mesmo elemento. */
function elementsEditor(it) {
  const has = new Set(it.elements || []);
  return `<details style="margin-top:8px" data-k="e${it.id}" data-elem-box="${it.id}"><summary class="link">${it.elements && it.elements.length
    ? esc(tf("Efeito de fábrica: {0}", elemList(it.elements))) : T("Efeito de fábrica: nenhum")} ▾</summary>
    <label class="muted" style="display:block; margin-top:6px">Slots de imbuement
      <select data-slots-val style="width:auto">${[1, 2, 3].map((n) => `<option value="${n}"${n === it.slots ? " selected" : ""}>${n}</option>`).join("")}</select></label>
    <div class="hint">Marque os elementos que o item já traz (proteção ou dano). O imbuement do mesmo elemento não é aceito.</div>
    <div class="chips">${G.cat.elements.map((e) => `<label class="check-row"><input type="checkbox" data-elem-val value="${e}"${has.has(e) ? " checked" : ""}> ${esc(T(ELEM_PT[e]))}</label>`).join("")}</div>
    <button class="btn2" data-gear="elems:${it.id}" type="button" style="margin-top:6px">Salvar efeito de fábrica</button></details>`;
}

function newItemForm() {
  const kinds = Object.entries(G.cat.kinds);
  return `<details class="card"><summary class="row"><b>＋ Novo item</b><span class="muted">▾</span></summary>
    <div id="gearNew" style="margin-top:8px">
      <label class="muted" for="gnKind">Tipo</label>
      <select id="gnKind" data-gn-kind>${kinds.map(([k, n]) => `<option value="${k}">${esc(T(n))}</option>`).join("")}</select>
      <div id="gnBody"></div>
      <button class="btn2" data-gear="newitem" type="button" style="margin-top:8px">Salvar item</button>
      <div class="err" id="gnErr"></div></div></details>`;
}
function paintNewBody() {
  const kind = $("#gnKind").value, box = $("#gnBody");
  if (kind === "ring" || kind === "amulet") {
    box.innerHTML = `<label class="muted" for="gnCat">Qual?</label><select id="gnCat">${G.cat.accessories.filter((a) => a.kind === kind)
      .map((a) => `<option value="${a.key}">${esc(tf("{0} · {1} min · {2} silver tokens", a.name, a.minutes, a.silver_tokens))}</option>`).join("")}</select>`;
    return;
  }
  const known = (G.cat.known || []).filter((k) => k[1] === kind);
  box.innerHTML = `<label class="muted" for="gnName">Nome do item</label><input id="gnName" maxlength="60" autocomplete="off" list="gnKnown" placeholder="Ex.: Soulmantle">
    <datalist id="gnKnown">${known.map((k) => `<option value="${esc(k[0])}">`).join("")}</datalist>
    <div class="hint" id="gnFound"></div>
    <label class="muted" for="gnSlots">Slots de imbuement</label>
    <select id="gnSlots">${[1, 2, 3].map((n) => `<option value="${n}"${n === 2 ? " selected" : ""}>${n}</option>`).join("")}</select>
    <div class="muted" style="margin-top:8px">O item já traz de fábrica (não aceita o imbuement do mesmo elemento):</div>
    <div class="chips">${G.cat.elements.map((e) => `<label class="check-row"><input type="checkbox" data-gn-elem value="${e}"> ${esc(T(ELEM_PT[e]))}</label>`).join("")}</div>`;
}
/** Escolheu um item conhecido: já preenche os slots e o efeito de fábrica (dá para ajustar). */
function fillKnownItem() {
  const nm = ($("#gnName").value || "").trim().toLowerCase(), k = (G.cat.known || []).find((x) => x[0].toLowerCase() === nm && x[1] === $("#gnKind").value);
  if (!k) { $("#gnFound").textContent = ""; return; }
  $("#gnSlots").value = String(k[2]);
  document.querySelectorAll("[data-gn-elem]").forEach((x) => { x.checked = k[3].includes(x.value); });
  $("#gnFound").textContent = k[3].length ? tf("Preenchi os slots e o efeito de fábrica: {0}.", elemList(k[3])) : T("Preenchi os slots. Esse item não traz elemento de fábrica.");
}
document.addEventListener("input", (e) => { if (e.target.id === "gnName") fillKnownItem(); });
document.addEventListener("change", (e) => { if (e.target.id === "gnName") fillKnownItem(); });

function setsBlock() {
  const items = G.data.items;
  const places = (G.places || []).map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
  const list = G.data.sets.map((s) => `<div class="card" style="margin:8px 0; padding:10px">
      <div class="row"><b>${esc(s.name)}</b><span class="muted">${esc(tf(s.slots === 1 ? "{0} imbuement · {1}/h" : "{0} imbuements · {1}/h", s.slots, gpx(s.hourly)))}</span></div>
      <div class="muted" style="font-size:13px">${s.place_id ? "📍 " + esc(((G.places || []).find((p) => p.id === s.place_id) || {}).name || "") + " · " : ""}${s.items.map(esc).join(", ") || esc(T("sem itens"))}</div>
      <div class="row" style="justify-content:flex-start; gap:10px; margin-top:6px">
        <button class="link" data-gear="editset:${s.id}" type="button">Editar</button>
        <button class="danger-link" data-gear="rmset:${s.id}" type="button">Apagar</button></div></div>`).join("");
  return `${list || `<p class="muted">Nenhum set ainda. Monte um por hunt (ex.: "Crypts") e escolha-o nas suas sessões.</p>`}
    <details class="card" id="setForm"><summary class="row"><b>＋ Novo set</b><span class="muted">▾</span></summary>
      <input id="gsName" maxlength="40" autocomplete="off" placeholder="Nome do set (ex.: Crypts)" style="margin-top:8px">
      <label class="muted" for="gsPlace">Hunt (opcional)</label>
      <select id="gsPlace"><option value="">Qualquer hunt</option>${places}</select>
      <div class="chips" style="margin-top:8px">${items.map((i) => `<label class="check-row"><input type="checkbox" data-gs-item value="${i.id}"> ${esc(i.name)}</label>`).join("") || `<span class="muted">Cadastre os itens primeiro.</span>`}</div>
      <input type="hidden" id="gsId">
      <button class="btn2" data-gear="saveset" type="button" style="margin-top:8px">Salvar set</button><div class="err" id="gsErr"></div></details>`;
}

function pricesBlock() {
  const P = G.data.prices;
  const row = (item) => {
    const p = P[item];
    return `<tr><td>${wikiLink(item)}</td><td><input data-gprice="${esc(item)}" inputmode="numeric" value="${p.mine || ""}" placeholder="${p.effective || ""}" style="width:110px; padding:4px 6px" aria-label="${esc(item)}"></td>
      <td class="muted" style="font-size:12px">${p.effective ? esc(tf("{0} · {1}", gpx(p.effective), T(SRC_LABEL[p.source]))) : esc(T("sem preço"))}</td></tr>`;
  };
  const tokens = ["gold token", "silver token"];
  const groups = G.cat.imbuements.map((i) => `<details><summary class="link">${esc(i.name)}</summary><div class="table-wrap"><table>
      ${i.materials.map((m, n) => `<tr><td colspan="3" class="muted" style="font-size:12px">${TIER[n]}: ${m.qty}x</td></tr>${row(m.item)}`).join("")}</table></div></details>`).join("");
  return `<div class="hint">O seu preço vale só para você. Sem preço seu, vale a média dos jogadores do seu mundo (descartando valores muito acima da média) e, se não houver, o preço padrão.</div>
    <div class="table-wrap"><table>${tokens.map(row).join("")}</table></div>${groups}`;
}

function calcBlock() {
  const strike = G.cat.imbuements.map((i) => `<option value="${i.key}">${esc(i.name)}</option>`).join("");
  return `<div class="row" style="justify-content:flex-start; gap:8px; flex-wrap:wrap">
      <select id="gcKey">${strike}</select>
      <select id="gcTier"><option value="1">Basic</option><option value="2">Intricate</option><option value="3" selected>Powerful</option></select>
      <button class="btn2" data-gear="calc" type="button">Calcular</button></div><div id="gcOut"></div>`;
}
function planHtml(p) {
  if (p.total === null) return `<div class="err">${esc(tf("Faltam preços: {0}.", p.missing.join(", ")))}</div>`;
  const rows = p.options.map((o) => `<tr class="${p.best && o.token_levels === p.best.token_levels ? "gold" : ""}"><td>${esc(o.token_levels
    ? tf(o.token_levels < p.tier ? "{0} gold tokens (níveis 1 a {1}) + itens do market dos níveis seguintes" : "{0} gold tokens (níveis 1 a {1})", o.tokens, o.token_levels)
    : T("Tudo no market"))}</td><td>${gpx(o.cost)}</td></tr>`).join("");
  return `<p style="margin:8px 0"><b>${esc(adviceText(p.imbuement, p.tier, p.best))}</b></p>
    <div class="table-wrap"><table><tr><th>Opção</th><th>Custo</th></tr>${rows}</table></div>
    <div class="muted">${esc(tf("Taxa do shrine: {0} · total {1} por {2}", gpx(p.fee), gpx(p.total), hrs(G.cat.hours)))}${p.saved ? " · " + esc(tf("economia de {0} em relação à pior opção", gpx(p.saved))) : ""}</div>`;
}

/** 0.32.5: guia de primeiros passos (some quando há peça, imbuement e set). */
function firstSteps(d) {
  const hasItem = d.items.length > 0, hasImb = d.items.some((i) => i.charges.length), hasSet = d.sets.length > 0;
  if (hasItem && hasImb && hasSet) return "";
  const step = (done, n, label, btn) => `<div class="row" style="justify-content:flex-start; gap:10px; margin:6px 0"><span aria-hidden="true">${done ? "✅" : n}</span>
    <span style="flex:1; ${done ? "opacity:.65; text-decoration:line-through" : ""}">${esc(T(label))}</span>${done ? "" : btn}</div>`;
  return `<div class="card" id="firstSteps"><b>🚀 ${T("Primeiros passos")}</b>
    ${step(hasItem, "1️⃣", "Cadastre uma peça (sua armadura, por exemplo)", `<button class="btn2" data-gear="firstitem" type="button">${T("Cadastrar")}</button>`)}
    ${step(hasImb, "2️⃣", "Abra a peça e ponha um imbuement", hasItem ? `<button class="btn2" data-gear="tab:itens" type="button">${T("Ver itens")}</button>` : "")}
    ${step(hasSet, "3️⃣", "Monte um set com as peças da hunt", hasItem ? `<button class="btn2" data-gear="tab:sets" type="button">${T("Montar set")}</button>` : "")}
    <div class="hint">${T("Depois, escolha o set nas suas sessões: o gasto invisível aparece sozinho.")}</div></div>`;
}
const GEAR_TABS = [{ key: "itens", icon: "🎒", label: "Itens" }, { key: "sets", icon: "🧩", label: "Sets" },
  { key: "precos", icon: "💰", label: "Preços" }];  // 0.33.0: o relatório de gastos foi para o menu 📑 Relatórios
/** Abre Equipamentos já na aba certa (usado pelos atalhos de configuração). */
function openGear(tab) { G.tab = tab; G.act = null; if (S.page === "gear") { if (G.data) paintGear(); window.scrollTo(0, 0); } else go("gear"); }
function paintGear() {
  const d = G.data, el = $("#gearResult");
  const total = d.items.reduce((a, i) => a + i.hourly, 0);
  // 0.32.4: guarda quais cartões estavam abertos (cada ação repinta a tela e fechava tudo) e a posição da rolagem
  const keyOf = (x) => x.dataset.k || ((x.querySelector("summary") || {}).textContent || "").trim().slice(0, 24);
  const wasOpen = new Set([...el.querySelectorAll("details[open]")].map(keyOf)), seen = G.seen || new Set(), scroll = window.scrollY;
  const back = G.back ? `<div class="banner ok"><div>${esc(T("Crie o set e volte para escolhê-lo na sua hunt."))}</div>
    <button class="btn2" data-gear="back" type="button" style="margin-top:6px">↩ ${esc(T("Voltar para a hunt"))}</button></div>` : "";
  const msg = back + (G.msg ? `<div class="err gear-msg" role="alert">${esc(G.msg)}${/Preços dos itens|prices/i.test(G.msg) ? ` <button class="link" data-gear="tab:precos" type="button">💰 ${esc(T("Informar preços"))}</button>` : ""}</div>` : "");
  // 0.32.5: a tela virou abas (itens, sets, preços e relatório), cada uma com o que se usa junto
  const tab = GEAR_TABS.some((t) => t.key === G.tab) ? G.tab : "itens";
  const badge = { itens: d.items.length, sets: d.sets.length };
  const tabs = `<div class="seg" role="tablist" id="gearTabs" aria-label="Equipamentos">${GEAR_TABS.map((t) => `<button type="button" role="tab" aria-selected="${t.key === tab}" class="${t.key === tab ? "on" : ""}" data-gear="tab:${t.key}">${t.icon} ${esc(T(t.label))}${badge[t.key] ? ` <span class="pill" data-i18n-skip>${badge[t.key]}</span>` : ""}</button>`).join("")}</div>`;
  const body = {
    itens: () => `${d.items.map(itemCard).join("") || `<p class="muted">Nenhum item ainda. Cadastre as peças que você usa nas hunts.</p>`}${newItemForm()}`,
    sets: () => `<p class="hint" style="margin-top:0">Um set é o conjunto de peças que você usa numa hunt. Escolha o set nas suas sessões para ver o gasto invisível.</p>${setsBlock()}`,
    precos: () => `<details class="card" open data-k="pp"><summary class="row"><b>💰 Preços dos itens</b><span class="muted">▾</span></summary>${pricesBlock()}</details>
      <details class="card" data-k="pc"><summary class="row"><b>🧮 Calculadora de imbuement</b><span class="muted">▾</span></summary>${calcBlock()}</details>`,
  }[tab]();
  el.innerHTML = msg + `<div class="card"><b>⚔️ Gasto invisível por hora de hunt</b>
      <div class="big gold">${gpx(total)}/h</div><div class="hint">Soma de todos os imbuements, anéis e amuletos em uso. Cada hunt usa só os itens do set escolhido.</div></div>${tabs}${tab === "itens" || tab === "sets" ? firstSteps(d) : ""}${body}`;
  if (tab === "itens") paintNewBody();
  el.insertAdjacentHTML("beforeend", `<div class="card"><div class="row"><b>📑 ${T("Relatório de gastos")}</b><button class="btn2" data-page-link="reports" type="button" style="margin:0">${T("Abrir")} →</button></div>
    <div class="muted" style="font-size:13px">${T("O gasto invisível por fonte (imbuements, anel e amuleto) fica nos Relatórios.")}</div></div>`);
  el.querySelectorAll("details").forEach((x) => { const k = keyOf(x); if (seen.has(k)) x.open = wasOpen.has(k); seen.add(k); });
  G.seen = seen;
  window.scrollTo(0, scroll);
  // mostra o custo do primeiro imbuement já na tela (sem precisar mexer nas listas)
  el.querySelectorAll("[data-imbue-form], [data-swap-form]").forEach((f) => showPlan(f));
}

/** 0.33.0: os relatórios saíram do Início: aqui só o atalho para o menu 📑 Relatórios (Hardcore). */
function reportsTeaser() {
  if (!isHardcore()) return "";
  return `<div class="card" style="margin-top:12px"><div class="row"><b>📑 ${T("Relatórios")}</b><button class="btn2" data-page-link="reports" type="button" style="margin:0">${T("Abrir")} →</button></div>
    <div class="muted" style="font-size:13px">${T("Party, solo, boss, drops e tudo, com gráficos, cards para compartilhar e Excel.")}</div></div>`;
}
/** 0.32.4: no Início (Hardcore), avisa dos imbuements que estão perto de acabar ou que já completaram o ciclo de 20 h. */
const GEAR_WARN_FRACTION = 85;
function gearAlertSlot() {
  if (!isHardcore()) return "";
  setTimeout(fillGearAlert, 0);  // roda depois que o Início foi desenhado
  return `<div id="gearAlert"></div>`;
}
async function fillGearAlert() {
  const box = $("#gearAlert");
  if (!box) return;
  try {
    const d = await api("GET", gearUrl());
    G.data = d;
    if (!G.cat) G.cat = await api("GET", "/api/gear/catalog");
    const rows = [];
    for (const it of d.items) for (const c of it.charges) {
      if (c.imbuement.startsWith("charge:")) continue;
      if (c.cycles >= 1) rows.push({ it, c, late: true });
      else if (c.fraction >= GEAR_WARN_FRACTION) rows.push({ it, c, late: false });
    }
    if (!rows.length) { box.innerHTML = ""; return; }
    const line = (r) => r.late
      ? tf("{0} · {1}: ciclo de {2} completo, hora de refazer.", r.it.name, imbName(r.c.imbuement).split(" (")[0], hrs(r.c.hours_total))
      : tf("{0} · {1}: faltam {2} para refazer.", r.it.name, imbName(r.c.imbuement).split(" (")[0], hrs(r.c.hours_left));
    box.innerHTML = `<div class="banner" style="margin-top:12px"><b>${T("⏳ Imbuements para refazer")}</b>
      ${rows.map((r) => `<div data-i18n-skip style="font-size:14px; margin-top:4px">${esc(line(r))}</div>`).join("")}
      <button class="link" data-page-link="gear" type="button" style="margin-top:6px">${T("Abrir Equipamentos")} →</button></div>`;
  } catch { box.innerHTML = ""; }
}

/** Custo e o jeito mais barato de montar o imbuement escolhido (mostrado ao abrir e a cada troca da lista). */
async function showPlan(f) {
  const key = f.querySelector("[data-imb-key]"), tier = f.querySelector("[data-imb-tier]"), out = f.querySelector("[data-imb-plan]");
  if (!key || !tier || !out) return;
  try {
    const p = await api("GET", gearUrl(`/plan?imbuement=${key.value}&tier=${tier.value}`));
    if (p.total === null) {  // 0.32.5: falta preço: leva direto para a aba onde se informa
      out.innerHTML = `${esc(tf("Faltam preços: {0}.", p.missing.join(", ")))} <button class="link" data-gear="tab:precos" type="button">💰 ${esc(T("Informar preços"))}</button>`;
    } else out.textContent = `💡 ${adviceText(p.imbuement, p.tier, p.best)} ${tf("Total {0}.", gpx(p.total))}`;
  } catch (err) { out.textContent = err.message; }
}

async function gearCall(method, path, body) {
  try { G.data = await api(method, gearUrl(path), body); G.msg = ""; G.act = null; paintGear(); return true; }
  catch (e) { if (e.status !== 401) { G.msg = e.message; paintGear(); } return false; }
}
/** Lê as horas digitadas no painel de ação (vírgula ou ponto). */
const panelHours = (id) => {
  const el = document.querySelector(`[data-pn="${id}"] [data-pn-hours]`);
  const h = parseFloat(String((el && el.value) || "0").replace(",", "."));
  return h > 0 ? Math.min(h, 100) : 0;
};

document.addEventListener("change", async (e) => {
  if (e.target.matches("[data-gn-kind]")) return paintNewBody();
  const pr = e.target.closest("[data-gprice]");
  if (pr) {
    const v = parseInt(pr.value.replace(/\D/g, ""), 10);
    try { const r = await api("POST", gearUrl("/price"), { item: pr.dataset.gprice, price: v > 0 ? v : null }); G.data.prices = r.prices; paintGear(); }
    catch (err) { alert(err.message); }
    return;
  }
  const f = e.target.closest("[data-imbue-form], [data-swap-form]");
  if (f && (e.target.matches("[data-imb-key]") || e.target.matches("[data-imb-tier]"))) showPlan(f);
});

document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-gear]");
  if (!b) return;
  e.preventDefault();
  const [act, id] = b.dataset.gear.split(":");
  if (act === "tab") {
    G.tab = id; G.act = null; G.msg = ""; paintGear(); window.scrollTo(0, 0);
    try { kv.set("geartab", id); } catch {}  // 0.32.5: lembra a última aba
    return;
  }
  if (act === "back") { const b0 = G.back; G.back = null; go(b0 ? b0.page : "stack"); return; }
  if (act === "firstitem") {  // 0.32.5: guia de primeiros passos: abre o formulário do primeiro item
    G.tab = "itens"; paintGear();
    const f = $("#gearResult details:not([data-k])"); if (f) { f.open = true; f.scrollIntoView({ behavior: "smooth", block: "center" }); const n = $("#gnName"); if (n) n.focus(); }
    return;
  }
  if (act === "newitem") {
    const kind = $("#gnKind").value, acc = kind === "ring" || kind === "amulet";
    const body = acc ? { name: "-", kind, catalog: $("#gnCat").value }
      : { name: ($("#gnName").value || "").trim(), kind, slots: +$("#gnSlots").value, elements: [...document.querySelectorAll("[data-gn-elem]:checked")].map((x) => x.value) };
    if (!body.name) { $("#gnErr").textContent = "Dê um nome ao item."; return; }
    await gearCall("POST", "/item", body);
  } else if (act === "elems") {
    const it = G.data.items.find((x) => x.id === +id);
    const sl = b.closest("[data-elem-box]").querySelector("[data-slots-val]");
    await gearCall("PUT", `/item/${id}`, { name: it.name, kind: it.kind, slots: sl ? +sl.value : it.slots, native: it.native || [],
      elements: [...b.closest("[data-elem-box]").querySelectorAll("[data-elem-val]:checked")].map((x) => x.value) });
  } else if (act === "rmitem") { if (confirm(T("Apagar este item e os imbuements dele?"))) await gearCall("DELETE", `/item/${id}`); }
  else if (act === "imbue") {
    const f = b.closest("[data-imbue-form]");
    await gearCall("POST", `/item/${id}/imbue`, { imbuement: f.querySelector("[data-imb-key]").value, tier: +f.querySelector("[data-imb-tier]").value });
  } else if (act === "recharge") await gearCall("POST", `/item/${id}/recharge`);
  else if (act === "rmcharge") { if (confirm(T("Tirar este imbuement do item?"))) await gearCall("DELETE", `/charge/${id}`); }
  else if (act === "hours" || act === "restart" || act === "swap") {  // abre (ou fecha) o painel embaixo do imbuement
    G.act = G.act && G.act.id === +id && G.act.kind === act ? null : { id: +id, kind: act };
    paintGear();
    const pn = document.querySelector(`[data-pn="${id}"]`);
    if (pn) { const first = pn.querySelector("input, select"); if (first) first.focus(); }
  } else if (act === "pn-close") { G.act = null; paintGear(); }
  else if (act === "do-hours") {
    const h = panelHours(id);
    if (h) await gearCall("POST", `/charge/${id}/hours`, { hours: h });
  } else if (act === "do-restart") await gearCall("POST", `/charge/${id}/restart`, { hours: panelHours(id) });
  else if (act === "do-swap") {
    const f = b.closest("[data-pn]").querySelector("[data-swap-form]");
    await gearCall("POST", `/charge/${id}/swap`, { imbuement: f.querySelector("[data-imb-key]").value, tier: +f.querySelector("[data-imb-tier]").value, hours: panelHours(id) });
  } else if (act === "calc") {
    try { $("#gcOut").innerHTML = planHtml(await api("GET", gearUrl(`/plan?imbuement=${$("#gcKey").value}&tier=${$("#gcTier").value}`))); }
    catch (err) { $("#gcOut").innerHTML = `<div class="err">${esc(err.message)}</div>`; }
  } else if (act === "saveset") {
    const name = ($("#gsName").value || "").trim();
    if (!name) { $("#gsErr").textContent = "Dê um nome ao set."; return; }
    await gearCall("POST", "/set", { id: +$("#gsId").value || null, name, place_id: +$("#gsPlace").value || null,
      gear_ids: [...document.querySelectorAll("[data-gs-item]:checked")].map((x) => +x.value) });
  } else if (act === "rmset") { if (confirm(T("Apagar este set?"))) await gearCall("DELETE", `/set/${id}`); }
  else if (act === "editset") {
    const s = G.data.sets.find((x) => x.id === +id), f = $("#setForm");
    f.open = true; $("#gsName").value = s.name; $("#gsId").value = s.id; $("#gsPlace").value = s.place_id || "";
    document.querySelectorAll("[data-gs-item]").forEach((x) => { x.checked = s.gear_ids.includes(+x.value); });
    f.scrollIntoView({ behavior: "smooth" });
  } else if (act === "gsave") {  // liga um set a uma sessão da lista de hunts
    const box = b.closest("[data-gbox]"), [kind, ref] = box.dataset.gbox.split(":");
    try {
      const r = await api("POST", gearUrl("/assign"), { kind, ref_id: +ref, set_id: +box.querySelector("[data-gset]").value || null,
        pause_minutes: Math.max(0, parseInt(box.querySelector("[data-gpause]").value, 10) || 0),
        confirm: !!(box.querySelector("[data-gconfirm]") || {}).checked });
      G.data = { items: r.items, sets: r.sets, prices: r.prices };
      S.page === "boss" ? loadBoss({ quiet: true }) : loadStack({ quiet: true });
    } catch (err) { if (err.status !== 401) alert(err.message); }
  }
});
async function loadGearReport() {
  try {
    const r = await api("GET", gearUrl("/report?weeks=8"));
    const wk = r.weeks.map((w) => `<div class="card" style="margin:8px 0; padding:10px"><div class="row"><b>${esc(tf("Semana de {0}", brData(w.week)))}</b>
        <span class="muted">${esc(tf("{0} de hunt · {1}", hrs(w.hunt_hours), gpx(w.cost)))}</span></div>
        ${w.items.map((i) => `<div class="row muted" style="font-size:13px"><span>${esc(usageLabel(i.label))}</span><span>${hrs(i.hours)} · ${gpx(i.cost)}</span></div>`).join("")}</div>`).join("");
    const pend = r.pending.map((p) => `<div class="row muted" style="font-size:13px"><span>${esc(usageLabel(p.label))}</span>
        <span>${esc(tf("{0}% usado · falta usar ≈ {1}", String(p.fraction).replace(".", ","), gpx(p.unused_value)))}</span></div>`).join("");
    const body = $("#gearReportBody");
    if (!body) return;  // trocou de aba enquanto carregava
    body.innerHTML = `${wk || `<p class="muted">Nenhum gasto registrado ainda. Escolha um set nas suas hunts.</p>`}
      ${pend ? `<h2>Pago e ainda não usado</h2>${pend}` : ""}
      ${r.lifetime && r.lifetime.length ? `<h2>Horas acumuladas por equipamento</h2>${r.lifetime.map((l) => `<div class="row muted" style="font-size:13px"><span data-i18n-skip>${esc(l.item)} · ${esc(T(l.label))}</span><span data-i18n-skip>${hrs(l.hours)}</span></div>`).join("")}` : ""}`;
  } catch (err) { const b = $("#gearReportBody"); if (b) b.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
}

/** Na lista de hunts: qual set foi usado e quanto tempo de pausa (o custo entra no lucro líquido). */
function gearBox(s, kind, ref) {
  if (isHardcore() && s.net_profit !== undefined && G.data && !G.data.sets.length) {  // 0.32.5: sem set ainda: leva direto para criar
    return `<div class="hint" style="margin-top:10px">⚔️ <button class="link" data-gear-open="sets" type="button">${T("Criar um set de imbuements")}</button> ${T("para ver o gasto invisível desta hunt.")}</div>`;
  }
  if (!isHardcore() || s.net_profit === undefined || !G.data || !G.data.sets.length) {
    return s.gear && s.gear.cost ? `<div class="hint">${esc(tf("⚔️ Gastos invisíveis: −{0} ({1}, {2})", gpx(s.gear.cost), s.gear.set_name || "set", hrs(s.gear.hours)))}</div>${s.net_profit !== undefined ? deductedLine(s.net_profit, s.gear.cost) : ""}` : "";
  }
  const cur = s.gear ? s.gear.set_id : null;
  const suggest = !cur && s.place ? (G.data.sets.find((x) => x.place_id === s.place.id) || {}).id : null;
  const sel = cur || suggest || "";
  return `<div class="tagline-row" style="margin-top:10px" data-gbox="${kind}:${ref}">
    <label class="muted">⚔️ Set usado <select data-gset><option value="">Nenhum</option>${G.data.sets.map((x) => `<option value="${x.id}"${x.id === sel ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>
    <label class="muted">Pausa (min) <input data-gpause type="number" min="0" max="1440" value="${s.gear ? s.gear.pause_minutes : 0}" style="width:70px; padding:4px 6px"></label>
    ${s.place ? `<label class="muted"><input type="checkbox" data-gconfirm${s.gear && (s.gear.pinned || s.gear.auto) ? " checked" : ""}> ${esc(T("Usar sempre este set nesta hunt"))}</label>` : ""}
    <button class="btn2" data-gear="gsave" type="button">Salvar</button>
    <button class="link" data-gear-open="sets" type="button">🧩 ${T("Gerenciar sets")}</button>
    ${s.gear && s.gear.cost ? `<span class="muted">${esc(tf("−{0} ({1})", gpx(s.gear.cost), hrs(s.gear.hours)))}</span>` : suggest ? `<span class="muted">${esc(T("sugerido para esta hunt"))}</span>` : ""}
    ${s.gear && (s.gear.pinned || s.gear.auto) ? `<div class="hint" style="flex-basis:100%">🔁 ${esc(T("Set aplicado sozinho (o que você confirmou para esta hunt). Troque quando quiser."))}</div>` : ""}</div>
    ${s.gear && s.gear.cost && s.net_profit !== undefined ? deductedLine(s.net_profit, s.gear.cost) : ""}`;
}

/* ---------- 0.33.0: 📑 Relatórios (Player Hardcore) ----------
   Party, Solo, Boss, Drops e Tudo. Cada um mostra os números do período, o gasto invisível por fonte (imbuements, anel e amuleto),
   gráficos, o texto para WhatsApp/Discord, um card de imagem por gráfico e a planilha do Excel. Só dados que o jogador enviou. */
const R = { kind: "all", days: 30, data: null, metric: "net", place: "", nick: "" };
const R_KINDS = [["all", "🌐", "Tudo"], ["hunts", "🤝", "Party + Solo"], ["party", "👥", "Party"], ["solo", "🧍", "Solo"], ["boss", "👑", "Boss"], ["drops", "💎", "Drops"]];
// 0.33.2: os mesmos botões em todas as abas (o servidor devolve os números de todos de uma vez)
const R_PERIODS = [1, 7, 15, 30, 45, 90, 180, 360, 0];  // 0.38.1: 1 = hoje
const rShort = (n) => (n === 1 ? T("Hoje") : n ? `${n}d` : T("Tudo"));
// 0.33.2: o aparelho lembra o último período escolhido
const R_DAYS_KEY = "artemis.repDays";
try { const v = localStorage.getItem(R_DAYS_KEY); if (v !== null && R_PERIODS.includes(+v)) R.days = +v; } catch {}
const rememberDays = () => { try { localStorage.setItem(R_DAYS_KEY, String(R.days)); } catch {} };
const R_HUNT_KINDS = ["all", "hunts", "party", "solo"];  // abas com filtro por hunt
const rPlace = () => (R_HUNT_KINDS.includes(R.kind) ? R.place : "");
const rScope = (d) => rRange(d) + (d.place ? ` · 📍 ${d.place}` : "");
const R_SECS = {
  all: ["sessions", "days", "places", "loot", "party", "party_weekly", "bosses", "boss_party", "boss_items", "gear_spend"],
  hunts: ["sessions", "days", "places", "loot", "party", "party_weekly", "gear_spend"],
  solo: ["sessions", "days", "places", "loot", "gear_spend"],
  party: ["party", "party_weekly", "gear_spend"],
  boss: ["bosses", "boss_party", "boss_items", "rare", "vault", "gear_spend"],
  drops: ["loot", "boss_items", "rare", "vault"],
};
const R_COL = { pos: "#3ddc97", neg: "#ff6b6b", gold: "#f2c94c", imb: "#8b93ff", ring: "#f2c94c", amulet: "#ff9f6b", blue: "#5ec4ff", mute: "#7d8396" };
const R_TYPE_LABEL = { imbuement: "Imbuements", ring: "Anel", amulet: "Amuleto" };
const shortDay = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const rSigned = (n) => (n < 0 ? "−" : "") + gpx(Math.abs(n));
const rKind = () => R_KINDS.find((k) => k[0] === R.kind) || R_KINDS[0];
const rPeriod = () => (R.sel.size ? daysMarked(R.sel.size) : R.month ? monthLabel(R.month, true) : R.days === 1 ? T("Hoje") : R.days ? tf("{0} dias", R.days) : T("Tudo"));
// 0.37.0: os dias marcados no calendário ou o mês escolhido aparecem no texto, no card e no Excel
const rRange = (d) => (d.selection && d.selection.length === 1 ? tf("1 dia marcado ({0})", brData(d.selection[0]))
  : d.selection && d.selection.length ? tf("{0} dias marcados ({1} → {2})", d.selection.length, brData(d.selection[0]), brData(d.selection[d.selection.length - 1]))
  : d.month ? monthLabel(d.month, true) : d.from ? `${brData(d.from)} → ${brData(d.to)}` : tf("até {0}", brData(d.to)));

async function loadReports() {
  if (R.nick !== S.nick) { R.nick = S.nick; R.place = ""; R.month = ""; R.sel.clear(); R.calMonth = ""; }  // a hunt escolhida é de cada personagem
  const root = $("#reportsResult");
  if (!root) return;
  if (!isHardcore()) {
    root.innerHTML = `<div class="card"><b>🔒 ${T("Os relatórios são só para o Player Hardcore.")}</b>
      <p class="muted">${T("Troque o tipo de player em Configurações para liberar.")}</p>
      <button class="btn2" data-page-link="settings" type="button">⚙️ ${T("Abrir Configurações")}</button></div>`;
    return;
  }
  root.innerHTML = `<div class="seg rep-tabs" role="tablist" id="repTabs" aria-label="${esc(T("Relatórios"))}">${R_KINDS.map(([k, ic, lb]) =>
      `<button type="button" role="tab" data-rep-kind="${k}" aria-selected="${k === R.kind}" class="${k === R.kind ? "on" : ""}"><span aria-hidden="true">${ic}</span> ${esc(T(lb))}</button>`).join("")}</div>
    <div class="rep-periods" id="repChips" role="group" aria-label="${esc(T("Período"))}">${periodBar(null)}</div>
    <div id="repPlaceBox"></div>
    <div id="reportBody">${skeleton("stack")}</div>`;
  await loadReportData();
}
async function loadReportData({ quiet = false } = {}) {
  const body = $("#reportBody");
  if (!body) return;
  clearTimeout(R.selTimer);
  const seq = ++R.seq;  // um pedido mais novo (outro dia marcado) vence o anterior
  if (quiet && body.firstElementChild) body.classList.add("rep-loading");
  else if (!Keep.active() || !body.firstElementChild) body.innerHTML = skeleton("stack");
  if (!quiet) paintChips(null);
  const q = `kind=${R.kind}&days=${R.days}&place=${encodeURIComponent(rPlace())}&month=${R.month}&dates=${[...R.sel].sort().join(",")}`;
  let d;
  try { d = await api("GET", `/api/reports/${encodeURIComponent(S.nick)}?${q}`); }
  catch (err) {
    if (seq !== R.seq) return;
    body.classList.remove("rep-loading");
    if (err.status === 401) return;
    const info = quiet && $(".rep-cal-info");  // 0.37.0: com o calendário na tela, o erro aparece nele (a tela fica)
    if (info) { info.textContent = err.message; info.classList.add("neg"); } else body.innerHTML = `<div class="err">${esc(err.message)}</div>`;
    return;
  }
  if (seq !== R.seq) return;
  body.classList.remove("rep-loading");
  R.data = d;
  R.monthsCache = d.months || R.monthsCache;
  paintChips(d);
  paintPlace(d);
  paintReport();
}
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-rep-kind]");
  if (!t) return;
  R.kind = t.dataset.repKind;
  R.sel.clear();  // os dias com registro mudam de uma aba para outra
  document.querySelectorAll("#repTabs button").forEach((b) => { const on = b.dataset.repKind === R.kind; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); });
  loadReportData();
});
document.addEventListener("click", (e) => {
  const p = e.target.closest("[data-rep-days]");
  if (p) {
    if (+p.dataset.repDays === R.days && !R.month) return;
    R.days = +p.dataset.repDays;
    R.month = ""; R.sel.clear(); R.calMonth = "";
    rememberDays();
    loadReportData();
    return;
  }
  const m = e.target.closest("[data-rep-metric]");
  const box = m && $("#repPanorama");
  if (box) { R.metric = m.dataset.repMetric; box.outerHTML = panoramaCard(R.data); }
});

document.addEventListener("change", (e) => { if (e.target.id === "repPlace") { R.place = e.target.value; R.sel.clear(); loadReportData(); } });

/* ---------- 0.33.2: filtro por hunt ---------- */
function paintPlace(d) {
  const box = $("#repPlaceBox");
  if (!box) return;
  const list = [...(d.place_options || [])];
  if (!d.place_options || (!list.length && !d.place)) { box.innerHTML = ""; return; }
  if (d.place && !list.some((o) => o.place === d.place)) list.push({ place: d.place, n: 0 });  // para poder voltar a "todas"
  box.innerHTML = `<label class="rep-place">📍 <span class="muted">${T("Hunt")}</span>
      <select id="repPlace"><option value="">${esc(T("Todas as hunts"))}</option>${list.map((o) => `<option value="${esc(o.place)}"${o.place === d.place ? " selected" : ""} data-i18n-skip>${esc(o.place)} (${fmt(o.n)})</option>`).join("")}</select></label>
    ${d.place ? `<div class="hint">${esc(T("Com uma hunt escolhida, entram só as sessões marcadas nesse local. O uso informado à mão fica de fora."))}</div>` : ""}`;
}

/* ---------- 0.37.0: 📅 calendário por mês: marcar os dias que entram no relatório e compartilhar ----------
   O período (30, 90, 180, 360 dias ou um mês com dados) vira abas de mês. Cada dia mostra o que houve (🧍 👥 👑) e o
   líquido; tocar marca o dia. Sem dias marcados, os números são do período todo. */
Object.assign(R, { month: "", sel: new Set(), calMonth: "", seq: 0, selTimer: null, monthsCache: [] });
const R_MAIN_DAYS = [1, 7, 30, 90, 180, 360];  // 0.38.1: hoje e 7 dias também na barra
const R_PICK_MAX = 400;  // o servidor aceita até 400 dias marcados de uma vez
const daysMarked = (n) => (n === 1 ? T("1 dia marcado") : tf("{0} dias marcados", fmt(n)));
const calDate = (day) => new Date(`${day}T12:00:00Z`);
const calValue = (d, row) => (d.kind === "drops" ? row.value : row.net);
const monthLabel = (m, long = false) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString(I18N.lang, long ? { month: "long", year: "numeric", timeZone: "UTC" } : { month: "short", timeZone: "UTC" });
const todayIso = () => { const x = new Date(Date.now() - 3 * 3600 * 1000); return x.toISOString().slice(0, 10); };  // dia no horário de Brasília
const calRows = (d) => new Map((d.calendar || []).map((r) => [r.day, r]));
const calIn = (d, day) => (!d.from || day >= d.from) && day <= d.to;
/** Meses do período: do primeiro dia (ou do primeiro dia com dados, em "Tudo") até o último. */
function calMonths(d) {
  const first = (d.from || ((d.calendar || [])[0] || {}).day || d.to).slice(0, 7), last = d.to.slice(0, 7);
  const out = [];
  let y = +first.slice(0, 4), m = +first.slice(5, 7);
  while (out.length < 240) {
    const k = `${y}-${String(m).padStart(2, "0")}`;
    out.push(k);
    if (k >= last) break;
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}
const calShort = (v) => `${v < 0 ? "−" : ""}${kk(Math.abs(v))}`;
function dayText(d, day) {
  const row = calRows(d).get(day);
  if (!row) return tf("{0}: sem registros", brData(day));
  const v = rSigned(calValue(d, row));
  return d.kind === "drops" ? `${brData(day)}: ${v}` : tf("{0}: {1} · registros: {2}", brData(day), v, fmt(row.n)) + (row.xp ? ` · ${fmt(row.xp)} XP` : "");
}
const calIcons = (d, row) => (d.kind === "drops" ? `💎${row.n > 1 ? row.n : ""}`
  : [["solo", "🧍"], ["party", "👥"], ["boss", "👑"]].filter(([k]) => row[k]).map(([k, ic]) => `${ic}${row[k] > 1 ? row[k] : ""}`).join(""));
/** Soma dos dias marcados (ou do período todo), direto do calendário, para o resumo mudar na hora. */
function calSum(d) {
  const rows = (d.calendar || []).filter((r) => !R.sel.size || R.sel.has(r.day));
  return { n: rows.length, v: rows.reduce((a, r) => a + calValue(d, r), 0) };
}
function periodBar(d) {
  const months = [...new Set([...((d && d.months) || R.monthsCache), ...(R.month ? [R.month] : [])])].sort().reverse();
  const extra = !R.month && !R_MAIN_DAYS.includes(R.days) ? [R.days] : [];  // 7, 15, 45 ou Tudo, abertos pelo panorama
  const count = (n) => { const row = d && (d.periods || []).find((x) => x.days === n); return row ? fmt(row.n) : "·"; };
  return [...R_MAIN_DAYS, ...extra].map((n) => `<button type="button" data-rep-days="${n}" aria-pressed="${!R.month && n === R.days}" class="${!R.month && n === R.days ? "on" : ""}">
      <b data-i18n-skip>${esc(n === 1 ? T("Hoje") : n ? tf("{0} dias", n) : T("Tudo"))}</b><small data-i18n-skip>${count(n)}</small></button>`).join("")
    + `<label class="rep-month${R.month ? " on" : ""}"><span>📅 ${esc(T("Mês"))}</span>
      <select id="repMonth" aria-label="${esc(T("Escolher um mês"))}"><option value="">—</option>${months.map((m) => `<option value="${m}"${m === R.month ? " selected" : ""} data-i18n-skip>${esc(monthLabel(m, true))}</option>`).join("")}</select></label>`;
}
function paintChips(d) { const c = $("#repChips"); if (c) c.innerHTML = periodBar(d); }
function calendarCard(d) {
  const months = calMonths(d), rows = calRows(d), today = todayIso();
  if (!months.includes(R.calMonth)) {  // abre no mês do último dia marcado, senão no último mês do período
    const last = [...R.sel].sort().pop();
    R.calMonth = last && months.includes(last.slice(0, 7)) ? last.slice(0, 7) : months[months.length - 1];
  }
  const m = R.calMonth, first = calDate(`${m}-01`), lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const tabs = months.length > 1 ? `<div class="rep-mtabs" role="tablist" aria-label="${esc(T("Meses do período"))}">${months.map((x) => {
      const has = (d.calendar || []).some((r) => r.day.startsWith(x)), picked = [...R.sel].filter((s) => s.startsWith(x)).length;
      return `<button type="button" role="tab" data-rep-cm="${x}" aria-selected="${x === m}" class="${x === m ? "on" : ""}${has ? "" : " none"}">
        <b data-i18n-skip>${esc(monthLabel(x).replace(".", ""))}${months.length > 12 || x.slice(0, 4) !== today.slice(0, 4) ? ` <small>${x.slice(2, 4)}</small>` : ""}</b>${picked ? `<i data-i18n-skip>${picked}</i>` : ""}</button>`;
    }).join("")}</div>` : "";
  const week = [0, 1, 2, 3, 4, 5, 6].map((i) => `<span class="rep-wd" data-i18n-skip>${esc(new Date(Date.UTC(2024, 0, 7 + i)).toLocaleDateString(I18N.lang, { weekday: "short", timeZone: "UTC" }).replace(".", ""))}</span>`).join("");
  const lead = `<span class="rep-cd blank"></span>`.repeat(first.getUTCDay());  // a semana começa no domingo, como no calendário do jogo
  const cells = [];
  for (let n = 1; n <= lastDay; n++) {
    const day = `${m}-${String(n).padStart(2, "0")}`, row = rows.get(day), inside = calIn(d, day), on = R.sel.has(day);
    const v = row ? calValue(d, row) : 0;
    cells.push(`<button type="button" class="rep-cd${row && inside ? " has" : ""}${inside ? "" : " out"}${on ? " sel" : ""}${day === today ? " today" : ""}"
        data-rep-cd="${day}"${row && inside ? "" : " disabled"} aria-pressed="${on}" title="${esc(dayText(d, day))}" aria-label="${esc(dayText(d, day))}">
      <span class="cd-n" data-i18n-skip>${n}</span>${row && inside ? `<span class="cd-ic" data-i18n-skip>${calIcons(d, row)}</span>
      <b class="cd-v ${v < 0 ? "neg" : v > 0 ? "pos" : ""}" data-i18n-skip>${esc(calShort(v))}</b>` : ""}</button>`);
  }
  const monthDays = (d.calendar || []).filter((r) => r.day.startsWith(m) && calIn(d, r.day)).map((r) => r.day);
  const allMonth = monthDays.length && monthDays.every((x) => R.sel.has(x));
  const sum = calSum(d);
  const info = R.sel.size === 1 ? tf("1 dia marcado · {0}", rSigned(sum.v)) : R.sel.size ? tf("{0} dias marcados · {1}", fmt(R.sel.size), rSigned(sum.v))
    : tf("{0} dias com registro no período · {1}. Toque nos dias para escolher o que entra no relatório.", fmt(sum.n), rSigned(sum.v));
  return `<div class="card rep-cal2" id="repCal">
    <div class="row"><b>📅 ${T("Calendário")}</b><span class="muted" data-i18n-skip>${esc(monthLabel(m, true))}</span></div>
    ${tabs}
    <div class="rep-cgrid">${week}${lead}${cells.join("")}</div>
    <div class="rep-cal-tools">
      ${monthDays.length ? `<button type="button" class="btn2" data-rep-pick="month">${esc(T(allMonth ? "Desmarcar o mês" : "✔ Marcar o mês"))}</button>` : ""}
      ${(d.calendar || []).length ? `<button type="button" class="btn2" data-rep-pick="all">${esc(T("Marcar todos os dias"))}</button>` : ""}
      ${R.sel.size ? `<button type="button" class="btn2" data-rep-pick="none">✕ ${esc(T("Limpar"))}</button>` : ""}</div>
    <div class="rep-cal-info" aria-live="polite" data-i18n-skip>${esc(info)}</div>
    <div class="hint">${esc(T(d.kind === "drops" ? "💎 dia com drops · o valor é o loot do dia." : "🧍 solo · 👥 party · 👑 boss · o valor é o líquido do dia."))}</div></div>`;
}
function shareBar() {
  const what = R.sel.size ? daysMarked(R.sel.size) : R.month ? monthLabel(R.month, true) : T("o período todo");
  return `<div class="card rep-share" id="repShare"><div class="row"><b>📤 ${T("Compartilhar")}</b><span class="muted" data-i18n-skip>${esc(what)}</span></div>
    <div class="rep-share-btns">
      <button type="button" class="btn2" data-rep-share="card">🖼️ ${T("Card")}</button>
      <button type="button" class="btn2" data-rep-share="xlsx">📊 Excel</button>
      <button type="button" class="btn2" data-rep-share="text">💬 ${T("Texto")}</button>
      <button type="button" class="btn2" data-rep-share="jpeg">📷 JPEG</button>
      <button type="button" class="btn2" data-rep-share="link">🔗 ${T("Link")}</button></div>
    <div class="row" style="justify-content:flex-end; margin-top:6px"><button type="button" class="link" data-rep-share="mylinks">🔗 ${T("Meus links")}</button></div>
    <div class="err" id="repMsg" role="status"></div></div>`;
}
/** A aba do mês aberto fica à vista na faixa de abas (com 13 meses, no celular ela sairia da tela a cada toque). */
function showMonthTab(prev) {
  const tabs = $(".rep-mtabs"), on = tabs && tabs.querySelector("button.on");
  if (!tabs || !on) return;
  if (prev != null) tabs.scrollLeft = prev;
  if (on.offsetLeft < tabs.scrollLeft || on.offsetLeft + on.offsetWidth > tabs.scrollLeft + tabs.clientWidth)
    tabs.scrollLeft = on.offsetLeft - (tabs.clientWidth - on.offsetWidth) / 2;
}
function repaintCalendar() {
  const prev = ($(".rep-mtabs") || {}).scrollLeft;
  const c = $("#repCal"); if (c && R.data) c.outerHTML = calendarCard(R.data);
  const s = $("#repShare"); if (s) s.outerHTML = shareBar();
  showMonthTab(prev);
}
/** Os dias marcados mudaram: o calendário responde na hora e os números chegam logo depois (um pedido só). */
function selectionChanged() {
  repaintCalendar();
  clearTimeout(R.selTimer);
  R.selTimer = setTimeout(() => loadReportData({ quiet: true }), 450);
}
document.addEventListener("click", (e) => {
  const cm = e.target.closest("[data-rep-cm]");
  if (cm) { R.calMonth = cm.dataset.repCm; repaintCalendar(); return; }
  const cd = e.target.closest("[data-rep-cd]");
  if (cd && !cd.disabled) { const day = cd.dataset.repCd; if (R.sel.has(day)) R.sel.delete(day); else if (R.sel.size < R_PICK_MAX) R.sel.add(day); selectionChanged(); return; }
  const pk = e.target.closest("[data-rep-pick]");
  if (pk && R.data) {
    const d = R.data, inRange = (d.calendar || []).filter((r) => calIn(d, r.day)).map((r) => r.day);
    if (pk.dataset.repPick === "none") R.sel.clear();
    else if (pk.dataset.repPick === "all") inRange.slice(-R_PICK_MAX).forEach((x) => R.sel.add(x));  // os mais recentes
    else {
      const month = inRange.filter((x) => x.startsWith(R.calMonth));
      const all = month.every((x) => R.sel.has(x));
      month.forEach((x) => (all ? R.sel.delete(x) : R.sel.add(x)));
    }
    selectionChanged();
  }
});
document.addEventListener("change", (e) => {
  if (e.target.id !== "repMonth") return;
  R.month = e.target.value; R.sel.clear(); R.calMonth = R.month || "";
  loadReportData();
});

/* ---------- 0.37.0: imagem do calendário (JPEG) ---------- */
function drawCalendarImage(d) {
  const rows = calRows(d), picked = R.sel.size ? R.sel : null;
  let months = picked ? [...new Set([...picked].map((x) => x.slice(0, 7)))].sort() : calMonths(d).filter((m) => (d.calendar || []).some((r) => r.day.startsWith(m)));
  if (!months.length) months = [R.calMonth || d.to.slice(0, 7)];
  months = months.slice(-12);
  const cols = months.length === 1 ? 1 : months.length <= 4 ? 2 : 3, W = 1080, pad = 48, gap = 28;
  const mw = (W - pad * 2 - gap * (cols - 1)) / cols, cw = mw / 7, ch = cols === 1 ? 118 : cols === 2 ? 72 : 52;
  const mh = 46 + 26 + ch * 6, rowsN = Math.ceil(months.length / cols), top = 300, H = top + rowsN * (mh + gap) + 90;
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d"), F = "'Segoe UI', system-ui, sans-serif", hero = reportHero(d);
  const bg = g.createLinearGradient(0, 0, W, H); bg.addColorStop(0, "#0d1020"); bg.addColorStop(1, "#1b1740"); g.fillStyle = bg; g.fillRect(0, 0, W, H);
  g.fillStyle = R_COL.gold; g.font = `800 44px ${F}`; g.fillText("4RT3MI5", pad, 90);
  g.fillStyle = "#c9cde0"; g.font = `500 28px ${F}`; g.textAlign = "right"; g.fillText(`${hero.icon} ${hero.kind}`, W - pad, 90); g.textAlign = "left";
  g.fillStyle = "#fff"; g.font = `800 46px ${F}`; g.fillText(`📅 ${T("Calendário")} · ${S.nick}`.slice(0, 48), pad, 165);
  g.fillStyle = "#9aa0bd"; g.font = `500 28px ${F}`; g.fillText(rScope(d).slice(0, 70), pad, 210);
  g.fillStyle = hero.big < 0 ? R_COL.neg : R_COL.gold; g.font = `800 52px ${F}`; g.fillText(`${hero.label}: ${rSigned(hero.big)}`.slice(0, 44), pad, 272);
  const wd = [0, 1, 2, 3, 4, 5, 6].map((i) => new Date(Date.UTC(2024, 0, 7 + i)).toLocaleDateString(I18N.lang, { weekday: "narrow", timeZone: "UTC" }));
  months.forEach((m, idx) => {
    const x0 = pad + (idx % cols) * (mw + gap), y0 = top + Math.floor(idx / cols) * (mh + gap);
    g.fillStyle = "rgba(255,255,255,.05)"; g.beginPath(); g.roundRect(x0 - 10, y0 - 6, mw + 20, mh + 12, 18); g.fill();
    g.fillStyle = "#fff"; g.font = `700 ${cols === 3 ? 24 : 30}px ${F}`; g.fillText(monthLabel(m, true), x0 + 4, y0 + 34);
    g.fillStyle = "#7d8396"; g.font = `600 ${cols === 3 ? 16 : 20}px ${F}`; g.textAlign = "center";
    wd.forEach((w, i) => g.fillText(w, x0 + cw * i + cw / 2, y0 + 64));
    const first = calDate(`${m}-01`), lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    for (let n = 1; n <= lastDay; n++) {
      const pos = first.getUTCDay() + n - 1, cx = x0 + (pos % 7) * cw, cy = y0 + 76 + Math.floor(pos / 7) * ch;
      const day = `${m}-${String(n).padStart(2, "0")}`, row = rows.get(day), on = row && (!picked || picked.has(day));
      const v = row ? calValue(d, row) : 0;
      g.fillStyle = on ? (v < 0 ? "rgba(255,107,107,.28)" : "rgba(61,220,151,.22)") : "rgba(255,255,255,.04)";
      g.beginPath(); g.roundRect(cx + 2, cy + 2, cw - 4, ch - 4, 8); g.fill();
      if (on) { g.strokeStyle = R_COL.gold; g.lineWidth = 2; g.stroke(); }
      g.fillStyle = on ? "#fff" : "#5d6378"; g.font = `600 ${cols === 3 ? 14 : 18}px ${F}`; g.textAlign = "left";
      g.fillText(String(n), cx + 8, cy + (cols === 3 ? 18 : 24));
      if (on && ch >= 60) {
        g.textAlign = "center"; g.fillStyle = v < 0 ? R_COL.neg : R_COL.pos;
        let fs = cols === 1 ? 26 : 18;  // o valor sempre cabe no dia
        do { g.font = `800 ${fs}px ${F}`; fs--; } while (g.measureText(calShort(v)).width > cw - 10 && fs > 9);
        g.fillText(calShort(v), cx + cw / 2, cy + ch - (cols === 1 ? 22 : 12));
      }
    }
    g.textAlign = "left";
  });
  g.fillStyle = "#7d8396"; g.font = `500 26px ${F}`; g.textAlign = "center"; g.fillText("artemishunt.com.br", W / 2, H - 36); g.textAlign = "left";
  return c;
}

/* ---------- 0.37.0: janela de imagem (card ou JPEG): Compartilhar, Copiar e Baixar ----------
   Copiar: a imagem entra na área de transferência como promessa, ainda dentro do toque — o iPhone e parte dos Android
   só deixam copiar assim (antes a imagem era feita primeiro e a cópia falhava com "Não deu certo"). */
function shareImage(canvas, fname, type = "png") {
  const mime = type === "jpeg" ? "image/jpeg" : "image/png";
  const make = (m) => new Promise((res) => canvas.toBlob(res, m, 0.92));
  const blobP = make(mime), pngP = mime === "image/png" ? blobP : make("image/png");
  openModal(`<h3>${type === "jpeg" ? "📷" : "🖼️"} ${esc(T(type === "jpeg" ? "Imagem do calendário" : "Card do relatório"))}</h3>
    <div class="rep-img-prev"><img id="shImg" alt="${esc(T("Prévia"))}"></div>
    <div class="actions" id="shActs"></div><div class="hint" id="shMsg" role="status"></div>`);
  $("#modalBox").classList.add("box-wide");
  blobP.then((b) => { const img = $("#shImg"); if (b && img) img.src = URL.createObjectURL(b); });
  const probe = new File([new Blob([""], { type: mime })], fname, { type: mime });
  const acts = [];
  if (navigator.canShare && navigator.canShare({ files: [probe] })) acts.push(`<button class="btn" type="button" data-sh="share">${esc(T("Compartilhar"))}</button>`);
  if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) acts.push(`<button class="btn2" type="button" data-sh="copy">${esc(T("Copiar imagem"))}</button>`);
  acts.push(`<button class="btn2" type="button" data-sh="save">${esc(T(type === "jpeg" ? "Baixar JPEG" : "Baixar PNG"))}</button>`, `<button class="btn2" type="button" data-close-modal>${esc(T("Fechar"))}</button>`);
  $("#shActs").innerHTML = acts.join("");
  $("#shActs").onclick = (e) => {
    const b = e.target.closest("[data-sh]"), msg = $("#shMsg");
    if (!b || !msg) return;
    const ok = (t) => { msg.textContent = t; };
    if (b.dataset.sh === "copy") {
      navigator.clipboard.write([new ClipboardItem({ "image/png": pngP.then((x) => { if (!x) throw new Error("png"); return x; }) })])
        .then(() => ok(T("Imagem copiada. Cole no Discord ou no WhatsApp.")))
        .catch(() => ok(T("Este navegador não deixou copiar a imagem. Use Compartilhar ou Baixar.")));
      return;
    }
    blobP.then(async (blob) => {
      if (!blob) throw new Error("toBlob");
      const file = new File([blob], fname, { type: mime });
      if (b.dataset.sh === "share") await navigator.share({ files: [file], title: "4rt3mi5" });
      else {
        const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: fname });
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        ok(T("Imagem salva na pasta de downloads."));
      }
    }).catch((err) => { if (!err || err.name !== "AbortError") ok(T("Não deu certo por aqui. Tente outra opção.")); });
  };
}
const repFile = (what, ext) => `4rt3mi5-${R.kind}-${what}-${R.sel.size ? `${R.sel.size}dias` : R.month || `${R.days}d`}.${ext}`;
function openReportText() {
  const wa = reportText(R.data, "wa"), dc = reportText(R.data, "discord");
  openModal(`<h3>💬 ${esc(T("Texto para WhatsApp e Discord"))}</h3>
    <textarea id="repTextPrev" readonly spellcheck="false" style="min-height:220px" data-i18n-skip>${esc(wa)}</textarea>
    <div class="actions"><button class="btn" type="button" data-copy="${esc(wa)}">📋 ${esc(T("Copiar para WhatsApp"))}</button>
      <button class="btn2" type="button" data-copy="${esc(dc)}">📋 ${esc(T("Copiar para Discord"))}</button>
      <button class="btn2" type="button" data-close-modal>${esc(T("Fechar"))}</button></div>
    <div class="hint">${esc(T("No WhatsApp o negrito usa *assim*; no Discord, **assim**."))}</div>`);
}
async function reportLinksHtml() {
  let list = [];
  try { list = (await api("GET", "/api/report-links")).links; } catch { return ""; }
  if (!list.length) return `<p class="muted">${esc(T("Você ainda não criou nenhum link."))}</p>`;
  return list.map((l) => `<div class="row rep-link-row" data-i18n-skip><span>${esc(l.name)} · ${esc(T(R_KINDS.find((k) => k[0] === l.kind)?.[2] || l.kind))}
      <small class="muted">${l.days ? esc(daysMarked(l.days)) : esc(`${l.from ? brData(l.from) : "…"} → ${brData(l.to)}`)}</small></span>
    <span><button class="copy" type="button" data-copy="${esc(location.origin + "/r/" + l.token)}">${esc(T("Copiar"))}</button>
      <button class="danger-link" type="button" data-rep-unlink="${esc(l.token)}">${esc(T("Apagar"))}</button></span></div>`).join("");
}
async function openReportLink(btn) {
  btn.disabled = true;
  const msg = $("#repMsg");
  try {
    const r = await api("POST", `/api/reports/${encodeURIComponent(S.nick)}/link`, { kind: R.kind, days: R.days, place: rPlace(), month: R.month, dates: [...R.sel].sort() });
    const url = location.origin + r.path;
    openModal(`<h3>🔗 ${esc(T("Link do relatório"))}</h3>
      <p class="muted">${esc(T("Quem abrir o link vê o resumo destes dias, sem precisar de conta. Ele fica no ar até você apagar."))}</p>
      <input type="text" readonly value="${esc(url)}" data-i18n-skip>
      <div class="actions"><button class="btn" type="button" data-copy="${esc(url)}">📋 ${esc(T("Copiar link"))}</button>
        <a class="btn2" href="${esc(r.path)}" target="_blank" rel="noopener">${esc(T("Abrir"))}</a>
        <button class="btn2" type="button" data-close-modal>${esc(T("Fechar"))}</button></div>
      <h2>🔗 ${esc(T("Meus links"))}</h2><div id="repLinks">${esc(T("Carregando…"))}</div>`);
    const box = $("#repLinks"); if (box) box.innerHTML = await reportLinksHtml();
  } catch (ex) { if (ex.status !== 401 && msg) msg.innerHTML = `${esc(ex.message)}${ex.hint ? `<div class="hint">${esc(ex.hint)}</div>` : ""}`; }
  finally { btn.disabled = false; }
}
document.addEventListener("click", async (e) => {
  const un = e.target.closest("[data-rep-unlink]");
  if (un) {
    if (!confirm(T("Apagar este link? Quem tiver o endereço não vai mais conseguir abrir."))) return;
    un.disabled = true;
    try { await api("DELETE", `/api/report-links/${encodeURIComponent(un.dataset.repUnlink)}`); const box = $("#repLinks"); if (box) box.innerHTML = await reportLinksHtml(); }
    catch (ex) { un.disabled = false; if (ex.status !== 401) alert(ex.message); }
    return;
  }
  const sh = e.target.closest("[data-rep-share]");
  if (!sh || !R.data) return;
  const msg = (t, ok) => { const m = $("#repMsg"); if (m) { m.textContent = t; m.style.color = ok ? "var(--ok, #3ddc97)" : ""; } };
  msg("");
  const act = sh.dataset.repShare;
  if (R.data.empty && act !== "link" && act !== "mylinks") { msg(T("Não há nada nesses dias para compartilhar."), false); return; }
  if (act === "mylinks") {
    openModal(`<h3>🔗 ${esc(T("Meus links"))}</h3><div id="repLinks">${esc(T("Carregando…"))}</div>
      <div class="actions"><button class="btn2" type="button" data-close-modal>${esc(T("Fechar"))}</button></div>`);
    const box = $("#repLinks"); if (box) box.innerHTML = await reportLinksHtml();
    return;
  }
  try {
    if (act === "card") return shareImage(drawReportCard(R.data, null), repFile("resumo", "png"));
    if (act === "jpeg") return shareImage(drawCalendarImage(R.data), repFile("calendario", "jpg"), "jpeg");
  } catch { msg(T("Não consegui gerar o card."), false); return; }
  if (act === "text") return openReportText();
  if (act === "link") return openReportLink(sh);
  if (act === "xlsx") {
    sh.disabled = true;
    try { await downloadXlsx(R_SECS[R.kind], R.days, rPlace()); msg(T("Planilha baixada."), true); }
    catch (ex) { msg(ex.message || T("Sem conexão. Tente de novo quando voltar."), false); }
    finally { sh.disabled = false; }
  }
});

/* ---------- 0.33.2: períodos (botões, comparação e panorama) ---------- */

/** Variação contra o período anterior. Sem base positiva não há porcentagem: mostra a diferença. */
function rDelta(now, before, show) {
  const diff = now - before;
  if (!diff) return { cls: "flat", text: `= ${T("igual")}` };
  // se o lucro virou prejuízo, uma porcentagem acima de 100% confunde: também mostra a diferença
  const text = before > 0 && now >= 0 ?`${fmt(Math.round((Math.abs(diff) / before) * 1000) / 10)}%` : show(Math.abs(diff));
  return { cls: diff > 0 ? "up" : "down", text: `${diff > 0 ? "▲" : "▼"} ${text}` };
}
function compareBlock(d) {
  if (d.month || d.selection) return "";  // a comparação vale para os períodos (30, 90…), não para um mês ou dias soltos
  const cur = (d.periods || []).find((x) => x.days === d.days), prev = cur && cur.prev;
  if (!prev) return "";
  const range = `${brData(prev.from)} → ${brData(prev.to)}`;
  if (!prev.n) return `<div class="hint rep-cmp-note">${esc(d.days === 1 ? tf("Sem registros ontem ({0}), então não há comparação.", range) : tf("Sem registros nos {0} dias anteriores ({1}), então não há comparação.", d.days, range))}</div>`;
  const drops = d.kind === "drops", gp = (v) => rSigned(v);
  const items = [[drops ? "Valor do loot" : "Lucro líquido", cur.net, prev.net, gp], [drops ? "Loot por hora" : "Líquido por hora", cur.net_h, prev.net_h, gp]];
  if (!drops && cur.xp_n && prev.xp_n) items.push(["XP por hora", cur.xp_h, prev.xp_h, (v) => fmt(v)]);
  items.push(["Sessões", cur.n, prev.n, (v) => fmt(v)]);
  return `<div class="rep-cmp-title">${esc(d.days === 1 ? T("Comparado com ontem") : tf("Comparado com os {0} dias anteriores", d.days))} <span data-i18n-skip>(${esc(range)})</span></div>
    <div class="rep-cmp">${items.map(([label, a, b, show]) => { const x = rDelta(a, b, show);
      return `<div class="rep-cmp-item"><span class="muted">${esc(T(label))}</span><b class="${x.cls}" data-i18n-skip>${esc(x.text)}</b><small class="muted" data-i18n-skip>${esc(show(b))} → ${esc(show(a))}</small></div>`; }).join("")}</div>
    ${prev.complete ? "" : `<div class="hint">${esc(T("Seu histórico começa no meio do período anterior: compare com cuidado."))}</div>`}`;
}

const rMetrics = (kind) => (kind === "drops" ? [["net", "Valor do loot"], ["net_h", "Loot por hora"]]
  : [["net", "Lucro líquido"], ["net_h", "Líquido por hora"], ["xp_h", "XP por hora"]]);
function panoramaCard(d) {
  const rows = d.periods || [];
  if (!rows.some((r) => r.n)) return "";
  const metrics = rMetrics(d.kind), metric = metrics.some(([k]) => k === R.metric) ? R.metric : "net";
  const has = (r) => r.n > 0 && (metric !== "xp_h" || r.xp_n > 0);
  const max = Math.max(...rows.filter(has).map((r) => Math.abs(r[metric])), 1);
  const show = (v) => (metric === "xp_h" ? `${kk(v)} XP/h` : `${v < 0 ? "−" : ""}${kk(Math.abs(v))}${metric === "net_h" ? "/h" : ""}`);
  return `<div class="card rep-pan" id="repPanorama"><b>🧭 ${T("Panorama dos períodos")}</b>
    <div class="seg" role="group" aria-label="${esc(T("Panorama dos períodos"))}">${metrics.map(([k, l]) => `<button type="button" data-rep-metric="${k}" aria-pressed="${k === metric}" class="${k === metric ? "on" : ""}">${esc(T(l))}</button>`).join("")}</div>
    ${rows.map((r) => `<button type="button" class="rep-pr${r.days === d.days ? " on" : ""}" data-rep-days="${r.days}">
      <span class="rep-pr-l" data-i18n-skip>${esc(rShort(r.days))}</span>
      <span class="rep-pr-track">${has(r) ? `<i class="${r[metric] < 0 ? "bad" : metric === "xp_h" ? "xp" : ""}" style="width:${Math.max(2, (Math.abs(r[metric]) / max) * 100).toFixed(1)}%"></i>` : ""}</span>
      <b class="${has(r) && r[metric] < 0 ? "neg" : ""}" data-i18n-skip>${has(r) ? esc(show(r[metric])) : "—"}</b>
      <small class="muted" data-i18n-skip>${esc(r.n ? tf("{0} registros · {1} dias jogados", fmt(r.n), fmt(r.active_days)) : T("sem registros"))}</small></button>`).join("")}
    <div class="hint">${T("Os períodos são acumulados: o de 30 dias já inclui os 7 e os 15. Toque numa linha para abrir o período.")}</div></div>`;
}

/** Em períodos longos uma barra por dia fica ilegível: junta por semana e, se ainda for muito, por mês. */
function groupSeries(daily, key) {
  const weekOf = (day) => { const x = new Date(`${day}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
  const join = (idOf, labelOf) => {
    const acc = new Map();
    daily.forEach((x) => { const id = idOf(x.day); acc.set(id, (acc.get(id) || 0) + x[key]); });
    return [...acc].map(([id, v]) => ({ l: labelOf(id), v }));
  };
  if (daily.length <= 45) return { unit: "dia", items: daily.map((x) => ({ l: shortDay(x.day), v: x[key] })) };
  const weeks = join(weekOf, shortDay);
  if (weeks.length <= 40) return { unit: "semana", items: weeks };
  return { unit: "mês", items: join((day) => day.slice(0, 7), (m) => `${m.slice(5, 7)}/${m.slice(2, 4)}`) };
}
const R_SERIES = {
  net: { dia: "Lucro líquido por dia", semana: "Lucro líquido por semana", "mês": "Lucro líquido por mês" },
  xp: { dia: "XP por dia", semana: "XP por semana", "mês": "XP por mês" },
  value: { dia: "Valor do loot por dia", semana: "Valor do loot por semana", "mês": "Valor do loot por mês" },
};

/** Gráficos do relatório: o mesmo dado serve para a tela (SVG) e para o card de imagem (canvas). */
function reportSpecs(d) {
  const sp = [];
  const bars = (id, title, rows, unit, color) => rows.length && sp.push({ id, title, type: "bars", unit, items: rows, color });
  const hb = (id, title, rows, unit) => rows.length && sp.push({ id, title, type: "hbars", unit, items: rows });
  const series = (id, key, unit, color) => { const g = groupSeries(d.daily, key); bars(id, R_SERIES[key][g.unit], g.items, unit, color); };
  const gear = d.gear || { by_type: {}, sources: [], total: 0 };
  const types = Object.entries(gear.by_type || {}).filter(([, v]) => v > 0).map(([k, v]) => ({ l: T(R_TYPE_LABEL[k]), v, c: R_COL[k === "imbuement" ? "imb" : k] }));
  const colorOf = (t) => R_COL[t === "imbuement" ? "imb" : t];
  if (d.kind === "drops") {
    hb("items", "Itens que mais valeram", d.items.slice(0, 8).map((i) => ({ l: i.name, v: i.value, s: `${fmt(i.count)}x` })), "gp");
    hb("boss_items", "Itens de boss", (d.boss_items || []).slice(0, 8).map((i) => ({ l: i.name, v: i.value, s: `${fmt(i.count)}x` })), "gp");
    series("daily", "value", "gp", R_COL.gold);
    const vt = d.totals;
    const vs = [["Em estoque", vt.vault_stock, R_COL.blue], ["Vendido", vt.vault_sold, R_COL.pos], ["Usado", vt.vault_used, R_COL.imb]]
      .filter(([, x]) => x && x.value > 0).map(([l, x, c]) => ({ l: T(l), v: x.value, c }));
    if (vs.length) sp.push({ id: "vault", title: "Cofre de drops", type: "donut", unit: "gp", items: vs });
    hb("rare", "Drops raros", (d.rare || []).slice(0, 8).map((r) => ({ l: r.name, v: r.value, s: r.day ? shortDay(r.day) : "" })), "gp");
    return sp;
  }
  series("daily", "net", "gp", null);
  if (d.kind === "boss") {
    hb("bosses", "Bosses mortos", (d.bosses || []).slice(0, 8).map((b) => ({ l: b.name, v: b.kills })), "n");
    hb("items", "Itens de boss que mais valeram", d.items.slice(0, 8).map((i) => ({ l: i.name, v: i.value, s: `${fmt(i.count)}x` })), "gp");
    hb("rare", "Drops raros", (d.rare || []).slice(0, 8).map((r) => ({ l: r.name, v: r.value, s: r.day ? shortDay(r.day) : "" })), "gp");
  } else {
    hb("places", "Lucro líquido por hunt", d.places.slice(0, 8).map((p) => ({ l: p.place, v: p.net, s: `${kk(p.net_h)}/h` })), "gp");
    hb("items", "Itens que mais valeram", d.items.slice(0, 8).map((i) => ({ l: i.name, v: i.value, s: `${fmt(i.count)}x` })), "gp");
    if (d.kind !== "party") series("xp", "xp", "xp", R_COL.blue);
    if (d.kind !== "solo") hb("mates", "Com quem você mais jogou", (d.mates || []).map((m) => ({ l: m.name, v: m.hunts })), "n");
  }
  if (types.length) sp.push({ id: "gear_types", title: "Gasto invisível: de onde veio", type: "donut", unit: "gp", items: types });
  hb("gear_sources", "Gasto invisível por fonte", gear.sources.slice(0, 8).map((s) => ({ l: usageLabel(s.label), v: s.cost, s: `${s.share}%`, c: colorOf(s.type) })), "gp");
  return sp;
}
const rFmt = (v, unit) => (unit === "gp" ? kk(v) : fmt(v));

function svgBars(spec) {
  const W = 360, H = 170, padB = 24, padT = 14, rows = spec.items, n = rows.length;
  const max = Math.max(...rows.map((r) => Math.abs(r.v)), 1), hasNeg = rows.some((r) => r.v < 0);
  const base = hasNeg ? padT + (H - padT - padB) / 2 : H - padB, scale = (hasNeg ? (H - padT - padB) / 2 : H - padT - padB) / max;
  const bw = Math.max(3, Math.min(26, (W - 20) / n - 4)), step = (W - 20) / n;
  const every = Math.ceil(n / 7);
  const bar = rows.map((r, i) => {
    const h = Math.max(1, Math.abs(r.v) * scale), x = 10 + i * step + (step - bw) / 2, y = r.v >= 0 ? base - h : base;
    const col = spec.color || (r.v >= 0 ? R_COL.pos : R_COL.neg);
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${col}"><title>${esc(r.l)}: ${esc(fmt(r.v))}</title></rect>
      ${i % every === 0 ? `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="9" fill="currentColor" opacity=".6">${esc(r.l)}</text>` : ""}`;
  }).join("");
  return `<svg viewBox="0 0 ${W} ${H}" class="rep-svg" role="img" aria-label="${esc(T(spec.title))}"><line x1="6" x2="${W - 6}" y1="${base}" y2="${base}" stroke="currentColor" opacity=".25"/>${bar}</svg>`;
}
function htmlHBars(spec) {
  const rows = spec.items, max = Math.max(...rows.map((r) => Math.abs(r.v)), 1);
  return `<div class="rep-hb">${rows.map((r) => `<div class="rep-hrow"><span class="rep-hl" title="${esc(r.l)}" data-i18n-skip>${esc(r.l)}</span>
      <div class="rep-htrack"><div class="rep-hfill" style="width:${Math.max(2, (Math.abs(r.v) / max) * 100).toFixed(1)}%; background:${r.c || (r.v < 0 ? R_COL.neg : R_COL.gold)}"></div></div>
      <span class="rep-hv" data-i18n-skip>${r.v < 0 ? "−" : ""}${rFmt(Math.abs(r.v), spec.unit)}${r.s ? ` · ${esc(r.s)}` : ""}</span></div>`).join("")}</div>`;
}
function svgDonut(spec) {
  const tot = spec.items.reduce((a, r) => a + r.v, 0) || 1, R0 = 52, C = 2 * Math.PI * R0;
  let off = 0;
  const segs = spec.items.map((r) => { const len = (r.v / tot) * C, s = `<circle r="${R0}" cx="70" cy="70" fill="none" stroke="${r.c}" stroke-width="22" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 70 70)"><title>${esc(r.l)}: ${esc(fmt(r.v))}</title></circle>`; off += len; return s; }).join("");
  const leg = spec.items.map((r) => `<div class="rep-leg"><i style="background:${r.c}"></i><span data-i18n-skip>${esc(r.l)}</span><b data-i18n-skip>${rFmt(r.v, spec.unit)} · ${Math.round((r.v / tot) * 100)}%</b></div>`).join("");
  return `<div class="rep-donut"><svg viewBox="0 0 140 140" role="img" aria-label="${esc(T(spec.title))}">${segs}<text x="70" y="68" text-anchor="middle" font-size="13" font-weight="700" fill="currentColor">${esc(rFmt(tot, spec.unit))}</text>
    <text x="70" y="84" text-anchor="middle" font-size="9" fill="currentColor" opacity=".6">${spec.unit === "gp" ? "gp" : ""}</text></svg><div>${leg}</div></div>`;
}
function chartCard(spec) {
  const body = spec.type === "bars" ? svgBars(spec) : spec.type === "donut" ? svgDonut(spec) : htmlHBars(spec);
  return `<div class="card rep-chart"><div class="row"><b>${esc(T(spec.title))}</b>
      <button class="link" data-rep-card="${spec.id}" type="button" title="${esc(T("Baixar o card de imagem para compartilhar"))}">🖼️ ${T("Card")}</button></div>${body}</div>`;
}

function reportHero(d) {
  const t = d.totals, icon = rKind()[1], kind = T(rKind()[2]);
  if (d.kind === "drops") {
    return { big: t.loot_value + t.boss_value, label: T("Valor total dos drops"), sub: tf("{0} itens · {1} tipos · {2} raros", fmt(t.items), fmt(t.unique), fmt(t.rare)), icon, kind };
  }
  const sub = d.kind === "boss"
    ? tf("{0} sessões · {1} bosses mortos · {2}", fmt(t.n), fmt(t.boss_kills || 0), dur(t.seconds))
    : t.xp_n ? tf("{0} sessões · {1} · {2} XP/h", fmt(t.n), dur(t.seconds), fmt(t.xp_h)) : tf("{0} sessões · {1}", fmt(t.n), dur(t.seconds));
  return { big: t.net, label: T("Lucro líquido"), sub, icon, kind };
}
function reportKpis(d) {
  const t = d.totals;
  if (d.kind === "drops") {
    return [[T("Itens coletados"), fmt(t.items)], [T("Tipos de item"), fmt(t.unique)], [T("Loot das hunts"), gpx(t.loot_value)], [T("Loot de boss"), gpx(t.boss_value)],
      [T("Drops raros"), `${fmt(t.rare)} · ${gpx(t.rare_value)}`], [T("Cofre: em estoque"), `${fmt(t.vault_stock.n)} · ${gpx(t.vault_stock.value)}`],
      [T("Cofre: vendido"), `${fmt(t.vault_sold.n)} · ${gpx(t.vault_sold.value)}`], [T("Cofre: usado"), fmt(t.vault_used.n)]];
  }
  // o gasto invisível fica no cartão dele: não entra nos números que vão para o card de compartilhar
  const k = [[T("Sessões"), fmt(t.n)], [T("Horas de hunt"), dur(t.seconds)],
    [T("Lucro líquido"), rSigned(t.net), t.net >= 0 ? "pos" : "neg"], [T("Líquido por hora"), `${rSigned(t.net_h)}/h`]];
  if (d.kind !== "party" || t.xp) k.push([T("XP ganha"), fmt(t.xp)], [T("XP por hora"), fmt(t.xp_h)]);
  if (d.kind === "all" || d.kind === "hunts") k.push([T("Solo"), fmt(t.solo)], [T("Party"), fmt(t.party)]);
  if (d.kind === "all") k.push([T("Boss"), fmt(t.boss)]);
  if (d.kind === "boss") k.push([T("Bosses mortos"), fmt(t.boss_kills || 0)]);
  return k;
}
function highlightLines(d) {
  const ph = (h) => (h.place ? ` · ${h.place}` : "");
  const L = { best_day: ["🏆", "Melhor dia", (h) => `${brData(h.day)} · ${rSigned(h.value)}`], best_xp_day: ["⭐", "Dia com mais XP", (h) => `${brData(h.day)} · ${fmt(h.value)} XP`],
    best_hunt: ["💰", "Melhor sessão", (h) => `${brData(h.day)}${ph(h)} · ${rSigned(h.value)}`], best_rate: ["⚡", "Melhor ritmo (10 min ou mais)", (h) => `${brData(h.day)}${ph(h)} · ${rSigned(h.value)}/h`],
    longest: ["⏱️", "Sessão mais longa", (h) => `${brData(h.day)}${ph(h)} · ${dur(h.value)}`] };
  return (d.highlights || []).map((h) => L[h.key] && { ic: L[h.key][0], label: L[h.key][1], text: L[h.key][2](h) }).filter(Boolean);
}
function gearCardHtml(d) {
  const g = d.gear;
  if (!g || (!g.total && !(g.manual && g.manual.cost))) return `<div class="card"><b>⚔️ ${T("Gasto invisível")}</b><p class="muted">${T("Nenhum gasto registrado no período. Escolha um set nas suas hunts para o custo aparecer.")}</p></div>`;
  const parts = Object.entries(g.by_type).map(([k, v]) => `<div class="stat"><span class="muted">${esc(T(R_TYPE_LABEL[k]))}</span><b class="neg" data-i18n-skip>−${gpx(v)}</b></div>`).join("");
  return `<div class="card rep-gear"><div class="row"><b>⚔️ ${T("Gasto invisível")}</b><b class="neg" data-i18n-skip>−${gpx(g.total)}</b></div>
    <div class="stats">${parts}</div>
    ${deductedLine(d.totals.net, g.total)}
    ${g.manual && g.manual.cost ? `<div class="hint">${esc(tf("Fora das hunts (uso informado à mão): {0} em {1}.", gpx(g.manual.cost), hrs(g.manual.hours)))}</div>` : ""}
    <div class="hint">${esc(tf("{0} de uso nas hunts do período.", hrs(g.hours)))}</div></div>`;
}

function paintReport() {
  const d = R.data, body = $("#reportBody");
  if (!body || !d) return;
  const hero = reportHero(d);
  if (d.empty) {
    body.innerHTML = `${calendarCard(d)}<div class="card"><b>${hero.icon} ${esc(tf("Nada em {0} neste período.", hero.kind))}</b>
      <p class="muted">${T("Quando você enviar sessões, lootsplits ou bosses, o relatório aparece aqui, com gráficos e cards para compartilhar.")}</p></div>${panoramaCard(d)}`;
    return;
  }
  const specs = reportSpecs(d);
  R.specs = specs;
  const hl = highlightLines(d);
  // 0.37.0: primeiro o calendário (marcar os dias) e o compartilhar; depois os números dos dias marcados
  const tabsAt = ($(".rep-mtabs") || {}).scrollLeft;
  body.innerHTML = `${calendarCard(d)}${shareBar()}<div class="rep-hero"><div class="rep-hero-top"><span class="rep-badge">${hero.icon} ${esc(hero.kind)}</span><span class="muted" data-i18n-skip>${esc(S.nick)} · ${esc(rScope(d))}</span></div>
      <div class="muted">${esc(hero.label)}</div>
      <div class="rep-big ${hero.big < 0 ? "neg" : "gold"}" data-i18n-skip>${rSigned(hero.big)}</div>
      <div class="muted" data-i18n-skip>${esc(hero.sub)}</div>
      ${compareBlock(d)}</div>
    <div class="stats rep-kpis">${reportKpis(d).map(([k, v, c]) => `<div class="stat"><span class="muted">${esc(k)}</span><b class="${c || ""}" data-i18n-skip>${esc(v)}</b></div>`).join("")}</div>
    ${d.kind !== "drops" && d.totals.xp_n && d.totals.xp_n < d.totals.n ? `<div class="hint">${esc(tf("XP por hora calculado só com as {0} de {1} sessões que têm Hunt Analyser.", fmt(d.totals.xp_n), fmt(d.totals.n)))}</div>` : ""}
    ${d.month || d.selection ? "" : panoramaCard(d)}
    ${d.kind === "drops" ? "" : gearCardHtml(d)}
    ${hl.length ? `<div class="card"><b>🏅 ${T("Destaques do período")}</b>${hl.map((h) => `<div class="row rep-hl-row"><span>${h.ic} ${esc(T(h.label))}</span><b data-i18n-skip>${esc(h.text)}</b></div>`).join("")}</div>` : ""}
    <h2>${T("Gráficos")}</h2>${specs.map(chartCard).join("") || `<p class="muted">${T("Sem dados suficientes para gráficos.")}</p>`}
    ${reportTables(d)}
    ${["party", "all", "hunts"].includes(d.kind) ? partyReportCard() : ""}${exportCard()}`;
  showMonthTab(tabsAt);
}
function reportTables(d) {
  let html = "";
  if (d.kind === "drops") {
    if (d.items.length) html += `<details class="card"><summary class="row"><b>📦 ${T("Itens coletados")}</b><span class="muted">▾</span></summary><div class="table-wrap"><table><tr><th>${T("Item")}</th><th>${T("Quantidade")}</th><th>${T("Valor")}</th></tr>
      ${d.items.map((i) => `<tr><td data-i18n-skip>${wikiLink(i.name)}</td><td data-i18n-skip>${fmt(i.count)}</td><td data-i18n-skip>${gpx(i.value)}</td></tr>`).join("")}</table></div></details>`;
    if ((d.rare || []).length) html += `<details class="card" open><summary class="row"><b>💎 ${T("Drops raros")}</b><span class="muted">▾</span></summary>
      ${d.rare.map((r) => `<div class="row rep-hl-row"><span data-i18n-skip>${wikiLink(r.name)}${r.boss ? ` · ${creatureLink(r.boss)}` : ""}</span><b data-i18n-skip>${brData(r.day)} · ${gpx(r.value)}</b></div>`).join("")}</details>`;
    if ((d.vault || []).length) html += `<details class="card"><summary class="row"><b>🗃️ ${T("Cofre de drops")}</b><span class="muted">▾</span></summary>
      ${d.vault.map((v) => `<div class="row rep-hl-row"><span data-i18n-skip>${fmt(v.qty)}x ${wikiLink(v.item)}</span><b data-i18n-skip>${esc(T({ stock: "Em estoque", sold: "Vendido", used: "Usado" }[v.status] || v.status))} · ${gpx(v.value)}</b></div>`).join("")}</details>`;
    return html;
  }
  if ((d.gear.sources || []).length) html += `<details class="card"><summary class="row"><b>⚔️ ${T("Gasto invisível por fonte")}</b><span class="muted">▾</span></summary>
    <div class="table-wrap"><table><tr><th>${T("Tipo")}</th><th>${T("Fonte")}</th><th>${T("Horas")}</th><th>${T("Custo")}</th></tr>
    ${d.gear.sources.map((s) => `<tr><td>${esc(T(R_TYPE_LABEL[s.type]))}</td><td data-i18n-skip>${esc(usageLabel(s.label))}</td><td data-i18n-skip>${hrs(s.hours)}</td><td data-i18n-skip>${gpx(s.cost)}</td></tr>`).join("")}</table></div></details>`;
  if (d.rows.length) html += `<details class="card"><summary class="row"><b>🗒️ ${T("Sessões do período")}</b><span class="muted">▾</span></summary><div class="table-wrap"><table>
    <tr><th>${T("Data")}</th><th>${T("Hunt")}</th><th>${T("Duração")}</th><th>${T("Líquido")}</th></tr>
    ${d.rows.slice(0, 60).map((r) => `<tr><td data-i18n-skip>${esc(when(r.started_at))}</td><td data-i18n-skip>${esc(r.source === "boss" ? `👑 Boss (${r.mode})` : r.place || "—")}</td><td data-i18n-skip>${dur(r.seconds)}</td>
      <td class="${r.net < 0 ? "neg" : ""}" data-i18n-skip>${rSigned(r.net)}${r.gear ? ` · ⚔️ ${kk(r.gear)}` : ""}</td></tr>`).join("")}</table></div>
    ${d.totals.n > 60 ? `<div class="hint">${esc(tf("Mostrando as 60 mais recentes de {0}. O Excel traz o período completo.", fmt(d.totals.n)))}</div>` : ""}</details>`;
  if (d.kind === "boss" && (d.rare || []).length) html += `<details class="card" open><summary class="row"><b>💎 ${T("Drops raros")}</b><span class="muted">▾</span></summary>
      ${d.rare.map((r) => `<div class="row rep-hl-row"><span data-i18n-skip>${wikiLink(r.name)}${r.boss ? ` · ${creatureLink(r.boss)}` : ""}</span><b data-i18n-skip>${brData(r.day)} · ${gpx(r.value)}</b></div>`).join("")}</details>`;
  return html;
}

/* texto para WhatsApp (*negrito*) e Discord (**negrito**) */
function reportText(d, mode) {
  const b = (s) => (mode === "discord" ? `**${s}**` : `*${s}*`), t = d.totals, hero = reportHero(d), L = [];
  L.push(b(`📑 ${T("Relatório")} ${hero.kind} · ${S.nick}`), d.month || d.selection ? rScope(d) : `${rScope(d)} (${T(rPeriod())})`, "");
  if (d.kind === "drops") {
    L.push(`${b(T("Valor total dos drops"))}: ${gpx(hero.big)}`, `📦 ${tf("{0} itens · {1} tipos · {2} raros", fmt(t.items), fmt(t.unique), fmt(t.rare))}`);
    d.items.slice(0, 5).forEach((i, n) => L.push(`${n + 1}. ${i.name} · ${fmt(i.count)}x · ${gpx(i.value)}`));
    (d.rare || []).slice(0, 3).forEach((r) => L.push(`💎 ${r.name} · ${gpx(r.value)}`));
    L.push(`🗃️ ${T("Cofre")}: ${tf("{0} em estoque · {1} vendidos", fmt(t.vault_stock.n), fmt(t.vault_sold.n))}`);
  } else {
    L.push(`${b(T("Lucro líquido"))}: ${rSigned(t.net)} (${rSigned(t.net_h)}/h)`, `📊 ${tf("{0} sessões · {1}", fmt(t.n), dur(t.seconds))}${t.xp ? ` · ${fmt(t.xp)} XP (${fmt(t.xp_h)}/h)` : ""}`);
    if (d.kind === "boss" && (d.bosses || []).length) L.push(`👑 ${d.bosses.slice(0, 3).map((x) => `${x.name} ${fmt(x.kills)}x`).join(", ")}`);
    if (d.places && d.places[0]) L.push(`📍 ${T("Melhor hunt")}: ${d.places[0].place} · ${rSigned(d.places[0].net)}`);
    highlightLines(d).slice(0, 2).forEach((h) => L.push(`${h.ic} ${T(h.label)}: ${h.text}`));
  }
  L.push("", "4rt3mi5 · artemishunt.com.br");
  return L.join("\n");
}

/* card de imagem (canvas): um por gráfico e um do resumo */
function drawReportCard(d, spec) {
  const W = 1080, H = 1350, c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d"), hero = reportHero(d), F = "'Segoe UI', system-ui, sans-serif";
  const bg = g.createLinearGradient(0, 0, W, H); bg.addColorStop(0, "#0d1020"); bg.addColorStop(1, "#1b1740"); g.fillStyle = bg; g.fillRect(0, 0, W, H);
  g.fillStyle = "rgba(242,201,76,.10)"; g.beginPath(); g.arc(W - 80, 90, 360, 0, 7); g.fill();
  g.textBaseline = "alphabetic"; g.fillStyle = R_COL.gold; g.font = `800 46px ${F}`; g.fillText("4RT3MI5", 64, 98);
  g.fillStyle = "#c9cde0"; g.font = `500 30px ${F}`; g.textAlign = "right"; g.fillText(`${hero.icon} ${hero.kind}`, W - 64, 98); g.textAlign = "left";
  const fit = (txt, weight, size, maxW) => { let s = size; do { g.font = `${weight} ${s}px ${F}`; s -= 2; } while (g.measureText(txt).width > maxW && s > 20); };
  g.fillStyle = "#fff";
  const title = spec ? T(spec.title) : `${T("Relatório")} ${hero.kind}`;
  fit(title, 800, 60, W - 128); g.fillText(title, 64, 200);
  g.fillStyle = "#9aa0bd"; g.font = `500 30px ${F}`; fit(`${S.nick} · ${rScope(d)}`, 500, 30, W - 128); g.fillText(`${S.nick} · ${rScope(d)}`, 64, 250);
  g.fillStyle = "#9aa0bd"; g.font = `500 34px ${F}`; g.fillText(hero.label, 64, 340);
  g.fillStyle = hero.big < 0 ? R_COL.neg : R_COL.gold; fit(rSigned(hero.big), 800, 120, W - 128); g.fillText(rSigned(hero.big), 64, 456);
  g.fillStyle = "#c9cde0"; g.font = `500 32px ${F}`; g.fillText(hero.sub, 64, 510);
  const box = { x: 64, y: 560, w: W - 128, h: 640 };
  g.fillStyle = "rgba(255,255,255,.05)"; g.beginPath(); g.roundRect(box.x - 20, box.y - 20, box.w + 40, box.h + 60, 28); g.fill();
  if (spec) {
    if (spec.type === "bars") canvasBars(g, spec, box, F);
    else if (spec.type === "donut") canvasDonut(g, spec, box, F);
    else canvasHBars(g, spec, box, F);
  } else {
    const k = reportKpis(d).slice(0, 8);
    k.forEach(([lb, v], i) => {
      const x = box.x + (i % 2) * (box.w / 2), y = box.y + 60 + Math.floor(i / 2) * 150;
      g.fillStyle = "#9aa0bd"; g.font = `500 28px ${F}`; g.fillText(lb, x, y); g.fillStyle = "#fff"; g.font = `800 40px ${F}`; g.fillText(String(v).slice(0, 22), x, y + 54);
    });
  }
  g.fillStyle = "#7d8396"; g.font = `500 28px ${F}`; g.textAlign = "center"; g.fillText("artemishunt.com.br", W / 2, H - 52);
  return c;
}
function canvasBars(g, spec, box, F) {
  const rows = spec.items, max = Math.max(...rows.map((r) => Math.abs(r.v)), 1), neg = rows.some((r) => r.v < 0);
  const base = neg ? box.y + box.h / 2 - 20 : box.y + box.h - 50, half = neg ? box.h / 2 - 60 : box.h - 110, step = box.w / rows.length, bw = Math.min(54, step * 0.7);
  g.strokeStyle = "rgba(255,255,255,.25)"; g.beginPath(); g.moveTo(box.x, base); g.lineTo(box.x + box.w, base); g.stroke();
  const every = Math.ceil(rows.length / 8);
  rows.forEach((r, i) => {
    const h = Math.max(3, (Math.abs(r.v) / max) * half), x = box.x + i * step + (step - bw) / 2;
    g.fillStyle = spec.color || (r.v >= 0 ? R_COL.pos : R_COL.neg); g.beginPath(); g.roundRect(x, r.v >= 0 ? base - h : base, bw, h, 8); g.fill();
    if (i % every === 0) { g.fillStyle = "#9aa0bd"; g.font = `500 22px ${F}`; g.textAlign = "center"; g.fillText(r.l, x + bw / 2, box.y + box.h - 8); g.textAlign = "left"; }
  });
  const top = rows.reduce((a, r) => (Math.abs(r.v) > Math.abs(a.v) ? r : a), rows[0]);
  g.fillStyle = "#fff"; g.font = `700 28px ${F}`; g.fillText(`${T("Maior")}: ${top.l} · ${rFmt(Math.abs(top.v), spec.unit)}`, box.x, box.y + 24);
}
function canvasHBars(g, spec, box, F) {
  const rows = spec.items.slice(0, 8), max = Math.max(...rows.map((r) => Math.abs(r.v)), 1), rh = Math.min(76, box.h / rows.length);
  rows.forEach((r, i) => {
    const y = box.y + 20 + i * rh;
    g.fillStyle = "#fff"; g.font = `600 28px ${F}`; g.fillText(r.l.length > 30 ? r.l.slice(0, 29) + "…" : r.l, box.x, y + 24);
    const w = Math.max(8, (Math.abs(r.v) / max) * (box.w - 280));
    g.fillStyle = r.c || (r.v < 0 ? R_COL.neg : R_COL.gold); g.beginPath(); g.roundRect(box.x, y + 34, w, 18, 9); g.fill();
    g.fillStyle = "#c9cde0"; g.font = `600 26px ${F}`; g.textAlign = "right"; g.fillText(`${r.v < 0 ? "−" : ""}${rFmt(Math.abs(r.v), spec.unit)}${r.s ? " · " + r.s : ""}`, box.x + box.w, y + 24); g.textAlign = "left";
  });
}
function canvasDonut(g, spec, box, F) {
  const tot = spec.items.reduce((a, r) => a + r.v, 0) || 1, cx = box.x + 250, cy = box.y + 290, R1 = 210;
  let a0 = -Math.PI / 2;
  spec.items.forEach((r) => { const a1 = a0 + (r.v / tot) * Math.PI * 2; g.strokeStyle = r.c; g.lineWidth = 90; g.beginPath(); g.arc(cx, cy, R1 - 45, a0, a1); g.stroke(); a0 = a1; });
  g.fillStyle = "#fff"; g.font = `800 46px ${F}`; g.textAlign = "center"; g.fillText(rFmt(tot, spec.unit), cx, cy + 14); g.textAlign = "left";
  spec.items.forEach((r, i) => {
    const y = box.y + 150 + i * 110, x = box.x + 530;
    g.fillStyle = r.c; g.beginPath(); g.roundRect(x, y - 26, 34, 34, 8); g.fill();
    g.fillStyle = "#fff"; g.font = `600 30px ${F}`; g.fillText(r.l, x + 54, y); g.fillStyle = "#c9cde0"; g.font = `500 26px ${F}`;
    g.fillText(`${rFmt(r.v, spec.unit)} · ${Math.round((r.v / tot) * 100)}%`, x + 54, y + 36);
  });
}
async function downloadXlsx(secs, days, place = "") {
  const res = await timedFetch(S.api + `/api/export/${encodeURIComponent(S.nick)}?sections=${secs.join(",")}&lang=${encodeURIComponent(I18N.lang)}&days=${days}&place=${encodeURIComponent(place)}&tab=${R.kind}&month=${R.month}&dates=${[...R.sel].sort().join(",")}`, { headers: authHeaders() }, 60000);
  if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error((d.detail && d.detail.message) || d.detail || `Erro ${res.status}`); }
  const url = URL.createObjectURL(await res.blob()), a = document.createElement("a");
  a.href = url; a.download = `${S.nick.replace(/[^A-Za-z0-9_-]+/g, "_")}-${R.kind}-${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}
document.addEventListener("click", async (e) => {
  const msg = (t, ok) => { const m = $("#repMsg"); if (m) { m.textContent = t; m.style.color = ok ? "var(--ok, #3ddc97)" : ""; } };
  const cd = e.target.closest("[data-rep-card]");  // 0.37.0: o card de cada gráfico abre a janela com Compartilhar, Copiar e Baixar
  if (cd && R.data) {
    const spec = cd.dataset.repCard === "hero" ? null : (R.specs || []).find((s) => s.id === cd.dataset.repCard);
    try { shareImage(drawReportCard(R.data, spec), repFile(cd.dataset.repCard, "png")); } catch { msg(T("Não consegui gerar o card."), false); }
  }
});

/* ---------- 0.30.0: ⏱️ Sessão ao vivo ----------
   O site não lê o jogo: a pessoa cola o Hunt Analyser de tempos em tempos e o site compara o ritmo com a meta
   e com a média dela. Nada é salvo no servidor; a sessão fica só neste aparelho até ela decidir salvar no Stacker. */
const LIVE_REMIND_MIN = 30;
const liveKey = () => "live:" + (S.nick || "");
async function liveLoad() { try { return JSON.parse((await kv.get(liveKey())) || "null"); } catch { return null; } }
async function liveStore(v) { await kv.set(liveKey(), v ? JSON.stringify(v) : null); }
function liveAverage() {
  const ss = ((S.stack && S.stack.sessions) || []).filter((s) => s.xp && s.duration_seconds >= 600 && !s.other_player);
  return ss.length ? Math.round(ss.reduce((a, s) => a + (s.xp * 3600) / s.duration_seconds, 0) / ss.length) : null;
}
async function paintLive() {
  const box = $("#liveBox");
  if (!box) return;
  const live = await liveLoad();
  if (!live) {
    box.innerHTML = `<div class="card"><b>⏱️ Sessão ao vivo</b>
      <p class="muted" style="margin:4px 0 8px">Acompanhe a hunt enquanto joga: cole o Hunt Analyser de tempos em tempos e veja se está no ritmo da sua meta.</p>
      <label class="muted" for="liveGoal">Meta de XP/h (opcional)</label>
      <input id="liveGoal" inputmode="numeric" autocomplete="off" placeholder="800000" style="margin-top:6px">
      <label class="muted" for="liveRemind" style="display:block; margin-top:8px">Lembrar de atualizar a cada</label>
      <select id="liveRemind" style="margin-top:6px"><option value="15">15 min</option><option value="30" selected>30 min</option><option value="60">1 hora</option></select>
      ${isHardcore() ? `<div class="hint">🔥 Cada atualização fica salva no servidor, acumulada: se pular um horário, a próxima atualização já traz tudo.</div>` : ""}
      <button class="btn2" data-live="start" style="margin-top:10px" type="button">▶ Começar sessão ao vivo</button></div>`;
    return;
  }
  const snaps = live.snaps || [], L = snaps[snaps.length - 1], P = snaps[snaps.length - 2];
  const lines = [];
  let bar = "";
  if (L) {
    const pace = Math.round((L.xp * 3600) / L.secs), avg = liveAverage();
    lines.push(`<div class="big gold" style="font-size:26px;font-weight:800" data-i18n-skip>${fmt(pace)} XP/h</div>`);
    lines.push(`<div class="muted" data-i18n-skip>${esc(tf("Ritmo da hunt até agora, em {0} de sessão.", dur(L.secs)))}</div>`);
    if (P && L.secs > P.secs) {
      const recent = Math.round(((L.xp - P.xp) * 3600) / (L.secs - P.secs));
      lines.push(`<div data-i18n-skip>${esc(tf("Desde a atualização anterior: {0} XP/h.", fmt(recent)))}</div>`);
    }
    if (live.goal) {
      const pct = Math.round((pace / live.goal) * 100);
      bar = `<div class="gbar" style="margin:8px 0"><div style="width:${Math.min(100, pct)}%"></div></div>`;
      lines.push(`<div data-i18n-skip>${esc(tf(pace >= live.goal ? "Meta de {0} XP/h batida 🎯 ({1}%)." : "Meta de {0} XP/h: você está em {1}%.", fmt(live.goal), pct))}</div>`);
    }
    if (avg) lines.push(`<div class="muted" data-i18n-skip>${esc(tf("Sua média nas sessões salvas: {0} XP/h ({1}).", fmt(avg),
      pace >= avg ? tf("{0}% acima", Math.round((pace / avg - 1) * 100)) : tf("{0}% abaixo", Math.round((1 - pace / avg) * 100))))}</div>`);
    const min = Math.floor((Date.now() - new Date(L.at).getTime()) / 60000);
    if (min >= (live.remind || LIVE_REMIND_MIN)) lines.push(`<div class="banner" data-i18n-skip>${esc(tf("⏰ Última atualização há {0} min. Cole uma nova para o ritmo ficar certo.", min))}</div>`);
  } else lines.push(`<div class="muted">Cole o Hunt Analyser atual para ver o ritmo.</div>`);
  box.innerHTML = `<div class="card"><div class="row"><b>⏱️ Sessão ao vivo</b><span class="muted" data-i18n-skip>${live.goal ? esc(tf("Meta: {0} XP/h", fmt(live.goal))) : ""}</span></div>
    <div style="margin-top:6px">${lines.join("")}${bar}</div>
    <div class="row" style="justify-content:flex-start; gap:8px; margin-top:8px"><button class="btn2" data-live="paste" type="button">📋 Colar atualização</button>
      <button class="link" data-live="finish" type="button">⏹ Finalizar</button></div>
    ${isHardcore() ? `<div class="hint">Cada atualização fica salva no servidor, acumulada. Ao finalizar, a sessão já está no Stacker.</div>`
      : `<div class="hint">Nada disso é salvo no servidor. Ao finalizar, você escolhe se salva a sessão no Stacker.</div>`}</div>`;
}
setInterval(() => { if (S.page === "stack") paintLive(); }, 60000);

function openLivePaste() {
  openModal(`<h3>⏱️ Atualizar sessão ao vivo</h3>
    <label class="muted" for="liveText">Cole aqui o Hunt Analyser atual</label>
    <textarea id="liveText" spellcheck="false" style="margin-top:6px" placeholder="Session data: From ... to ...&#10;Session: 00:40h&#10;XP Gain: ..."></textarea>
    <button class="btn2 paste-btn" data-paste-into="liveText" data-paste-err="liveErr" type="button">📋 Colar da área de transferência</button>
    <div class="actions"><button class="btn" data-live="snap" type="button">Atualizar</button><button class="btn2" data-close-modal type="button">Cancelar</button></div>
    <div class="err" id="liveErr"></div>`);
  setTimeout(() => $("#liveText") && $("#liveText").focus(), 50);
}
async function liveSnap(btn) {
  const raw = $("#liveText").value.trim(), err = $("#liveErr");
  if (!raw) { err.textContent = I18N.t("Cole o Hunt Analyser primeiro."); return; }
  btn.disabled = true; err.textContent = "";
  try {
    const p = await api("POST", "/api/stacker/preview", { raw_text: raw });
    const xp = p.xp != null ? p.xp : p.raw_xp;
    if (!p.duration_seconds || xp == null) { err.textContent = I18N.t("Não achei o XP nesse texto."); return; }
    const live = (await liveLoad()) || { goal: null, snaps: [] }, last = live.snaps[live.snaps.length - 1];
    if (last && live.started && live.started !== p.started_at) { err.textContent = I18N.t("Essa atualização é de outra hunt. Finalize a sessão ao vivo para começar outra."); return; }
    if (last && p.duration_seconds <= last.secs) { err.textContent = I18N.t("Essa atualização não é mais nova que a anterior."); return; }
    if (isHardcore()) {  // 0.32.0: o Player Hardcore também guarda cada atualização no servidor (acumulada)
      const send = (confirmNew) => api("POST", "/api/live", { raw_text: raw, nickname: S.nick, confirm: confirmNew });
      try { live.server = await send(false); }
      catch (e) {
        if (e.reason !== "live_reset" || !confirm(e.message)) throw e;
        live.server = await send(true);
      }
      live.serverId = live.server.live.session.id;
    }
    live.started = p.started_at;
    live.snaps.push({ at: new Date().toISOString(), secs: p.duration_seconds, xp });
    live.snaps = live.snaps.slice(-40);
    live.raw = raw.length <= 100000 ? raw : null;
    await liveStore(live);
    closeModal(); paintLive();
  } catch (e) { if (e.status !== 401) err.textContent = e.message; }
  finally { btn.disabled = false; }
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-live]");
  if (!b) return;
  e.preventDefault();
  const act = b.dataset.live;
  if (act === "start") {
    const g = parseInt(($("#liveGoal").value || "").replace(/\D/g, ""), 10);
    await liveStore({ goal: g > 0 ? g : null, remind: +($("#liveRemind") || {}).value || 30, snaps: [] });
    await paintLive(); openLivePaste();
  } else if (act === "paste") openLivePaste();
  else if (act === "snap") liveSnap(b);
  else if (act === "finish") {
    const live = await liveLoad();
    await liveStore(null);
    await paintLive();
    if (live && live.serverId) {  // 0.32.0: já está salva no Stacker, só encerra
      try { await api("POST", `/api/live/${live.serverId}/close`); } catch {}
      loadStack({ quiet: true });
    } else if (live && live.raw && confirm(I18N.t("Salvar esta sessão no Stacker?"))) openStackFlow(live.raw);
  }
});

async function saveStackSession() {
  const raw = $("#flowText").value.trim();
  if (!raw) { $("#flowErr").textContent = "Cole o Hunt Analyser primeiro."; return; }
  const btn = $("#flowSave"); btn.disabled = true; $("#flowErr").textContent = "";
  const before = S.stack;
  try {
    const r = await api("POST", "/api/stacker", { raw_text: raw, nickname: S.nick });
    if (r.switched_from) await switchActiveChar(r.saved_as);  // 0.23.0: a sessão era do personagem da PT do mesmo horário
    celebrateRare(r.rare);
    celebrateRewards(r.rewards);
    const after = await loadStack({ quiet: true });
    if (r.created && !r.switched_from) { celebrateProgress(before, after); checkAchievements(); }
    const s = (after && after.sessions.find((x) => x.id === r.session.id)) || r.session;
    // Feedback com número: o jogador vê o que entrou (XP e XP/h) em vez de só "Salvo".
    const resumo = r.created && s && s.xp != null && s.duration_seconds
      ? ` · ${kk(s.xp)} XP em ${dur(s.duration_seconds)} (${kk(Math.round((s.xp * 3600) / s.duration_seconds))} XP/h)` : "";
    startFlow("solo", r.session.id, {
      note: r.switched_from ? `Salva em ${r.saved_as}: ele tem um lootsplit no mesmo horário.` : "",
      banner: r.created ? `Sessão salva ✔${resumo}` : "Essa sessão já estava salva ✔",
      hasPlace: !!(s.place || s.place_id), hasInput: !!s.input, placeId: (s.place && s.place.id) || s.place_id || 0, hasSet: !!s.gear,
      after: () => loadStack({ quiet: true }).then(() => {
        $("#stackResult").insertAdjacentHTML("afterbegin", `<div class="banner ok">${r.created ? `Sessão adicionada ✔${esc(resumo)}` : "Essa sessão já estava salva ✔"}</div>${compareBanner(Flow.compare || r.compare)}`);
      }),
    });
  } catch (err) {
    btn.disabled = false;
    if (err.status === 0) { await queueDraft("/api/stacker", { raw_text: raw, nickname: S.nick }, $("#flowErr")); $("#flowText").value = ""; }
    else if (err.status === 403 || err.status === 409) $("#flowErr").innerHTML = `${esc(err.message)}<div class="hint">${esc(err.hint || "")}</div>`;
    else if (err.status !== 401) $("#flowErr").textContent = err.message;
  }
}

/** Perguntas depois de salvar, de acordo com o tipo de player. */
function startFlow(kind, id, { banner = "", note = "", hasPlace = false, hasInput = false, hasSession = false, only = null, chain = null, after = null, placeId = 0, hasSet = false } = {}) {
  const t = ptype();
  let steps = [];
  if (chain) { steps = [...chain]; only = chain[0]; }  // 0.22.0: sequência guiada, cada passo já aberto
  else if (only) steps = [only];
  else if (t !== "novato") {
    if (!hasPlace) steps.push("place");
    if (kind === "hunt" && !hasSession) steps.push("session");
    if (isHardcore(t) && !hasInput) steps.push("input");
    if (isHardcore(t) && !hasSet) steps.push("set");  // 0.32.6: por fim, confirma o set de imbuements usado
  }
  Object.assign(Flow, { kind, id, steps, banner, note, after, compare: null, direct: !!only, chained: !!chain, placeId });
  nextFlowStep();
}
function nextFlowStep() {
  const step = Flow.steps.shift();
  const head = (Flow.banner ? `<div class="banner ok"><div>${esc(Flow.banner)}</div>${Flow.note ? `<div class="hint">🔁 ${esc(Flow.note)}</div>` : ""}</div>` : "")
    + (Flow.direct ? flowHuntLabel() : "");  // 0.36.7: aberto pelo botão do card: diz de qual hunt é
  if (!step && Flow.note) {  // sem perguntas (Player Novato): o aviso da troca de personagem aparece na tela
    const note = Flow.note;
    setTimeout(() => $("#stackResult") && $("#stackResult").insertAdjacentHTML("afterbegin", `<div class="banner ok">🔁 ${esc(note)}</div>`), 600);
  }
  Flow.banner = ""; Flow.note = "";
  if (!step) { closeModal(); if (Flow.after) Flow.after(); return; }
  const skip = `<button class="btn2" data-flow="skip" type="button">Não</button>`;
  // na sequência guiada, "Pular" segue para o próximo passo (o que já foi salvo fica salvo)
  const cancel = Flow.direct && Flow.steps.length ? `<button class="btn2" data-flow="skip" type="button">Pular</button>`
    : Flow.chained ? `<button class="btn2" data-flow="end" type="button">Fechar</button>`
    : `<button class="btn2" data-close-modal type="button">Cancelar</button>`;
  if (step === "place") {
    openModal(`${head}<div class="flow-step"><b>${Flow.direct ? "Em qual hunt foi?" : "Deseja salvar em qual hunt você caçou?"}</b>
      <div id="flowPlaceBox" class="${Flow.direct ? "" : "hidden"}" style="margin-top:8px"></div>
      <div class="row2">${Flow.direct ? `<button class="btn" data-flow="place-save" type="button">Salvar</button>${cancel}`
        : `<button class="btn" data-flow="place-yes" type="button">Sim</button>${skip}`}</div>
      <div class="hint">${Flow.direct ? "" : "Se escolher Não, ela fica salva como \"hunt sem local\" e você diz onde foi quando quiser."}</div>
      <div class="err" id="flowErr"></div></div>`);
    if (Flow.direct) showFlowPicker();
  } else if (step === "session") {
    const boss = Flow.kind === "boss";  // 0.36.9: na luta de boss a sessão fica só com você
    openModal(`${head}<div class="flow-step"><b>Deseja juntar o seu Hunt Analyser a este lootsplit?</b>
      <p class="muted" style="margin:4px 0 0">${boss ? esc(T("Os bosses, os itens e as criaturas da luta entram no seu histórico de bosses. Só você vê a sua sessão."))
        : "Todos da PT veem XP, balance, dano e cura da sua sessão. A quantidade de criaturas e de itens fica só com você."}</p>
      ${flowTextBox("Session data: From ... to ...&#10;XP Gain: ...", Flow.direct)}
      <div class="row2">${Flow.direct ? `<button class="btn" data-flow="session-save" type="button">Salvar</button>${cancel}`
        : `<button class="btn" data-flow="text-yes" type="button">Sim</button>${skip}`}</div>
      <div class="err" id="flowErr"></div></div>`);
  } else if (step === "input") {
    openModal(`${head}<div class="flow-step"><b>Deseja compartilhar o Input Analyser?</b>
      <p class="muted" style="margin:4px 0 0">Fica salvo quanto você apanhou, o elemento e as criaturas que mais bateram.
        <b title="${INPUT_LOCK_TIP}">${INPUT_LOCK_TIP}</b></p>
      ${flowTextBox("Received Damage&#10;Total: ...&#10;Max-DPS: ...&#10;Damage Types&#10;...", Flow.direct)}
      <div class="row2">${Flow.direct ? `<button class="btn" data-flow="input-save" type="button">Salvar</button>${cancel}`
        : `<button class="btn" data-flow="text-yes" type="button">Sim</button>${skip}`}</div>
      <div class="err" id="flowErr"></div></div>`);
  } else if (step === "set") {
    Flow.current = step;
    flowSetStep(head);
    return;
  } else if (step === "subs") {
    Flow.current = step;
    flowSubsStep(head);
    return;
  }
  Flow.current = step;
}
/** 0.36.0: "Houve players que substituíram outros players na hunt?" — quem enviou o lootsplit diz quem entrou no lugar
 *  de quem. Personagem cadastrado em 🔁 Meus substitutos junto de outro da mesma conta já vem marcado. */
async function flowSubsStep(head) {
  let h = findHunt(Flow.id);
  if (!h) {
    try { h = (await api("GET", `/api/hunts/${encodeURIComponent(S.nick)}`)).hunts.find((x) => x.id === Flow.id); } catch {}
  }
  if (Flow.current !== "subs") return;
  if (!h || !h.can_delete) return nextFlowStep();
  Flow.hunt = h;
  const sug = h.replacements == null ? (h.repl_suggest || {}) : {};
  // 0.38.1: nada vem marcado sozinho (o "no lugar do main" vinha marcado e o substituto acabava lançado sem querer).
  // O que já foi salvo aparece; os substitutos cadastrados só ganham o aviso e a opção ⭐ no topo da lista.
  const pre = { ...(h.replacements || {}) };
  // 0.36.3: o main ligado a cada substituto aparece sempre na lista. 0.36.7: os personagens da sua conta também
  const reg = h.sub_mains || {}, mains = { ...(h.alt_mains || {}), ...reg }, inParty = new Set(h.players.map((p) => p.name));
  h.players.forEach((p) => {
    if (pre[p.name]) return;
    const t = (h.tags || {})[p.name] || {};
    if (t.sub_manual === "sub") pre[p.name] = t.sub && t.sub.for && !inParty.has(t.sub.for) ? `__for__:${t.sub.for}` : "__absent__";
  });
  const open = Object.keys(pre).length > 0 || Flow.direct || (h.replacements == null && h.players.some((p) => reg[p.name] || sug[p.name]));
  const opt = (value, label, sel) => `<option value="${esc(value)}"${sel ? " selected" : ""} data-i18n-skip>${esc(label)}</option>`;
  const rows = h.players.map((p) => {
    const m = mains[p.name], v = pre[p.name];
    const mainOpt = !m ? "" : inParty.has(m) ? opt(m, tf("⭐ no lugar de {0} (main)", m), v === m)
      : opt(`__for__:${m}`, tf("⭐ no lugar de {0} (main, não veio)", m), v === `__for__:${m}`);
    return `<label class="repl-row"><b data-i18n-skip>${vdot(p.name)}${esc(p.name)}${reg[p.name] ? ` <span class="muted">🔁</span>` : ""}</b>
      <select data-repl="${esc(p.name)}" aria-label="${esc(tf("{0} entrou no lugar de", p.name))}">
        <option value="">${esc(T("— não substituiu ninguém"))}</option>
        ${mainOpt}
        ${h.players.filter((o) => o.name !== p.name && o.name !== m).map((o) => opt(o.name, tf("no lugar de {0}", o.name), v === o.name)).join("")}
        <option value="__absent__"${v === "__absent__" ? " selected" : ""}>${esc(T("no lugar de alguém que não veio"))}</option>
      </select></label>`;
  }).join("");
  const sugNote = h.replacements != null ? [] : h.players.filter((p) => reg[p.name] || sug[p.name]).map((p) => (reg[p.name]
    ? tf("🔗 {0} é substituto do main {1}. Se jogou no lugar dele nesta hunt, escolha ⭐ na linha de {0}.", p.name, reg[p.name])
    : tf("🔗 {0} é da mesma conta de {1}. Se entrou no lugar dele, escolha na linha de {0}.", p.name, sug[p.name])));
  openModal(`${head}<div class="flow-step"><b>🔁 ${esc(T("Houve players que substituíram outros players na hunt?"))}</b>
    <p class="muted" style="margin:4px 0 0">${esc(T("Quem entrou no lugar de alguém deste lootsplit divide a mesma parte com ele: a divisão conta os dois como uma pessoa só."))}</p>
    ${sugNote.map((n) => `<div class="hint" data-i18n-skip>${esc(n)}</div>`).join("")}
    <div id="flowReplBox" class="repl-box${open ? "" : " hidden"}">${rows}</div>
    <div class="row2">${open ? `<button class="btn" data-flow="subs-save" type="button">${esc(T("Salvar"))}</button>`
      : `<button class="btn" data-flow="subs-yes" type="button">${esc(T("Sim"))}</button>`}
      <button class="btn2" data-flow="subs-none" type="button">${esc(T(open ? "Ninguém substituiu" : "Não"))}</button></div>
    <div class="hint">${esc(T("Depois dá para mudar em ⚙️ Ajustes deste lootsplit → 🔁 Substituições."))}</div>
    <div class="err" id="flowErr"></div></div>`);
}
async function flowSubsAct(act, f) {
  const err = $("#flowErr");
  if (act === "subs-yes") {
    $("#flowReplBox").classList.remove("hidden");
    f.outerHTML = `<button class="btn" data-flow="subs-save" type="button">${esc(T("Salvar"))}</button>`;
    return;
  }
  const merged = {}, absent = [], played_for = {};
  if (act === "subs-save") {
    document.querySelectorAll("#flowReplBox [data-repl]").forEach((s) => {
      if (s.value === "__absent__") absent.push(s.dataset.repl);
      else if (s.value.startsWith("__for__:")) played_for[s.dataset.repl] = s.value.slice(8);  // 0.36.3: main que não veio
      else if (s.value) merged[s.dataset.repl] = s.value;
    });
  }
  f.disabled = true;
  try {
    const r = await api("POST", `/api/hunt/${Flow.id}/replacements`, { merged, absent, played_for });
    rememberHunt(r.hunt);
    nextFlowStep();
  } catch (ex) { f.disabled = false; if (ex.status !== 401 && err) err.textContent = ex.message; }
}
/** 0.36.7: "📍 Asura Palace · 10/12/2026 14:00 · 1h30 · 4 jogadores" no topo da janela aberta pelo botão de um card. */
function flowHuntLabel() {
  const h = Flow.kind === "hunt" ? findHunt(Flow.id) : Flow.kind === "boss" ? ((S.boss && S.boss.hunts) || []).find((x) => x.id === Flow.id) : null;
  if (!h) return "";
  const bits = [h.place ? h.place.name : h.rotation ? h.rotation.name : T(Flow.kind === "boss" ? "Lootsplit de bosses" : "sem local"), when(h.started_at), dur(h.duration_seconds), tf("{0} jogadores", h.players_count)];
  return `<div class="flow-hunt">📍 <b data-i18n-skip>${esc(bits[0])}</b> <span class="muted" data-i18n-skip>· ${esc(bits.slice(1).join(" · "))}</span></div>`;
}
/** hunt já carregada na tela (lista, resultado do envio ou histórico) */
function findHunt(id) {
  return (HL.all || []).find((x) => x.id === id) || (S.lastHunts || []).find((x) => x.id === id)
    || [...HUNTS_BY_ID.values()].find((x) => x.id === id && x.kind !== "boss");
}
function rememberHunt(h) {
  if (!h) return;
  HL.all = (HL.all || []).map((x) => (x.id === h.id ? { ...x, ...h } : x));
  S.lastHunts = (S.lastHunts || []).map((x) => (x.id === h.id ? h : x));
}
/** 0.32.6: último passo (Hardcore): confirma o set de imbuements da hunt. Lembra o set de cada hunt e, depois de confirmado,
 *  passa a usá-lo sozinho; o botão ⚔️ Set usado na sessão continua lá para trocar. */
async function flowSetStep(head) {
  openModal(`${head}<div class="flow-step"><b>⚔️ ${T("Set de imbuements")}</b><p class="muted">${T("Carregando…")}</p></div>`);
  let d, sug;
  try {
    d = await api("GET", gearUrl()); G.data = d;
    sug = await api("GET", gearUrl(`/suggest?place_id=${Flow.placeId || 0}&kind=${Flow.kind}&ref_id=${Flow.id}`));
  } catch { return nextFlowStep(); }
  if (Flow.current !== "set") return;  // fechou enquanto carregava
  if (sug.set && sug.confirmed) {  // já confirmado nessa hunt: usa sozinho
    if (!sug.current || sug.current.set_id !== sug.set.id) {
      try { await api("POST", gearUrl("/assign"), { kind: Flow.kind, ref_id: Flow.id, set_id: sug.set.id, pause_minutes: sug.current ? sug.current.pause_minutes : 0, confirm: true }); } catch {}
    }
    return nextFlowStep();
  }
  const known = sug.set ? d.sets.find((x) => x.id === sug.set.id) : null;
  const pre = known ? known.id : (sug.current && sug.current.set_id) || "";
  const pause = sug.current ? sug.current.pause_minutes : 0;
  const options = `<option value="">${T("Nenhum")}</option>${d.sets.map((x) => `<option value="${x.id}"${x.id === pre ? " selected" : ""}>${esc(x.name)}</option>`).join("")}`;
  const pick = `<div id="flowSetPick" class="${known ? "hidden" : ""}" style="margin-top:8px">
      <label class="muted" for="flowSetSel">${T("Set usado")}</label><select id="flowSetSel">${options}</select>
      <div class="row2"><button class="btn" data-flow="set-save" type="button">${T("Salvar")}</button></div></div>`;
  const pauseBox = `<label class="muted" for="flowSetPause" style="display:block; margin-top:8px">${T("Pausa (min)")}
      <input id="flowSetPause" type="number" min="0" max="1440" value="${pause}" style="width:90px"></label>`;
  openModal(`${head}<div class="flow-step">
    <b>${known ? T("É este o set que você usou nesta hunt?") : (d.sets.length ? T("Qual set você usou nesta hunt?") : T("Você ainda não tem um set de imbuements."))}</b>
    ${known ? `<div class="card" style="margin:8px 0"><div class="row"><b data-i18n-skip>${esc(known.name)}</b><span class="muted" data-i18n-skip>${esc(gpx(known.hourly))}/h</span></div>
      <div class="muted" style="font-size:13px" data-i18n-skip>${known.items.map(esc).join(", ")}</div></div>
      <div class="hint">${T("Se confirmar, nas próximas vezes nesta hunt eu uso este set sozinho. Dá para trocar quando quiser, no botão ⚔️ Set usado da sessão.")}</div>` : ""}
    ${d.sets.length ? pauseBox + pick : `<p class="muted">${T("Crie um set com as peças que você usa para ver o gasto invisível dos imbuements.")}</p>`}
    <div class="row2" style="margin-top:8px">${known ? `<button class="btn" data-flow="set-yes" data-set="${known.id}" type="button">${T("✅ Sim, é este")}</button>
      <button class="btn2" data-flow="set-other" type="button">${T("Outro set")}</button>` : ""}
      <button class="btn2" data-flow="set-new" type="button">${T("➕ Criar um novo set")}</button>
      <button class="btn2" data-flow="skip" type="button">${T("Agora não")}</button></div>
    <div class="err" id="flowErr"></div></div>`);
}
async function flowSetAct(act, f) {
  const err = $("#flowErr");
  if (act === "set-other") { $("#flowSetPick").classList.remove("hidden"); f.classList.add("hidden"); return; }
  if (act === "set-new") {  // leva até a aba de sets; o botão ↩ de lá traz de volta
    G.back = { page: S.page };
    Flow.steps = []; Flow.after = null; closeModal(); openGear("sets"); return;
  }
  const pause = Math.max(0, parseInt(($("#flowSetPause") || {}).value, 10) || 0);
  const setId = act === "set-yes" ? +f.dataset.set : +(($("#flowSetSel") || {}).value) || null;
  f.disabled = true;
  try {
    await api("POST", gearUrl("/assign"), { kind: Flow.kind, ref_id: Flow.id, set_id: setId, pause_minutes: pause, confirm: act === "set-yes" });
    nextFlowStep();
  } catch (ex) { f.disabled = false; if (ex.status !== 401 && err) err.textContent = ex.message; }
}
function flowTextBox(placeholder, open) {
  return `<div id="flowTextBox" class="${open ? "" : "hidden"}" style="margin-top:8px">
    <textarea id="flowStepText" spellcheck="false" placeholder="${placeholder}"></textarea>
    <button class="btn2 paste-btn" data-paste-into="flowStepText" data-paste-err="flowErr" type="button">📋 Colar da área de transferência</button></div>`;
}
async function showFlowPicker() {
  const box = $("#flowPlaceBox");
  box.classList.remove("hidden");
  box.innerHTML = pickerHTML();
  await ensurePlaces();
  const lastId = +(await kv.get("last_place")) || 0;
  initPicker(box.firstElementChild, { value: (S.places || []).find((p) => p.id === lastId) });
  box.querySelector(".pk-in").focus();
}
document.addEventListener("click", async (e) => {
  if (e.target.closest("#flowSave")) return saveStackSession();
  const f = e.target.closest("[data-flow]");
  if (!f) return;
  const act = f.dataset.flow, err = $("#flowErr");
  if (act === "skip") return nextFlowStep();
  if (act === "end") { Flow.steps = []; return nextFlowStep(); }  // fecha a sequência e mostra o que ficou salvo
  if (act.startsWith("set-")) return flowSetAct(act, f);
  if (act.startsWith("subs-")) return flowSubsAct(act, f);
  if (act === "place-yes") {
    await showFlowPicker();
    f.closest(".row2").innerHTML = `<button class="btn" data-flow="place-save" type="button">Salvar</button><button class="btn2" data-flow="skip" type="button">Não</button>`;
    return;
  }
  if (act === "text-yes") {
    $("#flowTextBox").classList.remove("hidden"); $("#flowStepText").focus();
    f.closest(".row2").innerHTML = `<button class="btn" data-flow="${Flow.current}-save" type="button">Salvar</button><button class="btn2" data-flow="skip" type="button">Não</button>`;
    return;
  }
  f.disabled = true; if (err) err.textContent = "";
  try {
    if (act === "place-save") {
      const placeId = +($("#flowPlaceBox .picker") || {}).dataset?.placeId || 0;
      if (!placeId) { err.textContent = "Escolha a hunt na lista (digite para procurar)."; f.disabled = false; return; }
      const r = await api("POST", `${flowBase()}/place`, { place_id: placeId });
      kv.set("last_place", String(placeId));
      Flow.compare = r.compare || null;
      Flow.placeId = placeId;  // o passo do set usa a hunt escolhida
    } else {
      const raw = ($("#flowStepText") || {}).value?.trim();
      if (!raw) { err.textContent = "Cole o texto primeiro."; f.disabled = false; return; }
      if (act === "input-save" || act === "input-confirm") {
        const sure = act === "input-confirm";  // 0.31.2: "tenho certeza" depois do aviso de valores baixos
        await api("POST", `${flowBase()}/input`, Flow.kind === "solo" ? { raw_text: raw, confirm: sure } : { raw_text: raw, nickname: S.nick, confirm: sure });
      }
      if (act === "session-save") {
        if (Flow.kind === "boss") {  // 0.36.9: o Hunt Analyser vai para a luta tocada (confere o horário)
          const r = await api("POST", "/api/bosses/session", { raw_text: raw, nickname: S.nick, mode: "party", hunt_id: Flow.id });
          celebrateRare(r.rare);
        } else await api("POST", `${flowBase()}/session`, { raw_text: raw, nickname: S.nick });
      }
    }
    nextFlowStep();
  } catch (ex) {
    f.disabled = false;
    if (ex.status === 401) return;
    if (err) err.innerHTML = `${esc(ex.message)}${ex.hint ? `<div class="hint">${esc(ex.hint)}</div>` : ""}` +
      (ex.reason === "low_input" ? `<div class="row2"><button class="btn2" data-flow="input-confirm" type="button">Os valores estão certos, salvar assim</button></div>` : "");
  }
});

/* "hunt sem local", "input vazio" e os botões da PT: abrem só a pergunta daquele item */
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-add]");
  if (!b) return;
  e.preventDefault();
  const [kind, id, step] = b.dataset.add.split(":");
  startFlow(kind, +id, { only: step, after: () => refreshAfterFlow(kind) });
});
function refreshAfterFlow(kind) {
  if (inHistory()) return loadHistory({ quiet: true });
  if (kind === "solo") return loadStack({ quiet: true });
  if (S.page === "boss") { const nx = $("#bossNext"); if (nx) nx.remove(); return loadBoss({ quiet: true }); }  // 0.36.7/0.36.9
  if (S.page === "home") return loadHome();
  if (S.page === "loot") {
    return loadLootList().then(() => {
      const h = S.lastLoot && HL.all.find((x) => x.id === S.lastLoot);
      if (h) { S.lootBanner = ""; renderLoot(h); paintHuntList(); }
    }).catch(() => {});
  }
}

/** Linha "📍 local" + "Input Analyser" de uma sessão / lootsplit. */
function placeTag(kind, x) {
  const owner = x.can_delete || (kind === "hunt" && x.in_party);  // 0.38.1: na party, qualquer um da PT informa ou altera
  if (!x.place) return owner ? `<button class="tagbtn warn" data-add="${kind}:${x.id}:place" title="Toque para dizer em qual hunt foi">📍 hunt sem local</button>`
    : `<span class="muted">📍 hunt sem local</span>`;
  if (!owner) return `<span class="muted">📍 ${placeLink(x.place.name)}</span>`;
  if (x.place_edits >= 2) return `<span class="muted">📍 ${placeLink(x.place.name)}</span> <span class="hint" style="margin:0">${PLACE_LOCKED_MSG}</span>`;
  return `<span>📍 ${placeLink(x.place.name)}</span> <button class="link" style="font-size:13px" data-add="${kind}:${x.id}:place">✏️ ${esc(T("Alterar local"))}</button>`;
}
function inputTag(kind, x) {
  if (!canShare() || x.input) return "";
  return `<button class="tagbtn warn" data-add="${kind}:${x.id}:input" title="${INPUT_LOCK_TIP}">🛡️ Input Analyser vazio · ＋ adicionar</button>`;
}
/** Dano recebido (Input Analyser): total, elemento e criatura que mais bateram; detalhes abrindo. */
function inputBlock(i, who = "") {
  if (!i) return "";
  const row = (r, mob) => `<div class="row"><span>${mob === true ? creatureLink(r.name) : esc(r.name)}</span><span class="muted">${fmt(r.value)} · ${pctTxt(r.pct)}</span></div>`;
  return `<div class="dmg"><b>🛡️ Dano recebido${who ? " · " + esc(who) : ""}</b>
    ${statGrid([["Total", fmt(i.total)], ["Max-DPS", fmt(i.max_dps)],
      ["Elemento que mais bateu", i.top_type ? `${esc(i.top_type.name)} (${pctTxt(i.top_type.pct)})` : "—"],
      ["Criatura que mais bateu", i.top_mob ? `${creatureLink(i.top_mob.name)} (${pctTxt(i.top_mob.pct)})` : "—"]])}
    <details><summary class="link">Tipos de dano e de onde veio ▾</summary>
      <h2>Tipos de dano</h2>${i.types.map((r) => row(r)).join("") || `<p class="muted">—</p>`}
      <h2>De onde veio</h2>${i.sources.map((r) => row(r, true)).join("") || `<p class="muted">—</p>`}
      <div class="hint">(other) não é criatura: é dano de outras fontes e só entra no total.</div></details></div>`;
}
/** 0.20.0: sessão do mesmo período que não bate com o Party Hunt Analyser (Leader: só supplies; Market: tudo). Sem alarde. */
const DISC_TEXT = {
  "loot": "Houve discrepância no loot em relação ao Party Hunt Analyser.",
  "supplies": "Houve discrepância nos supplies em relação ao Party Hunt Analyser.",
  "balance": "Houve discrepância no balance em relação ao Party Hunt Analyser.",
  "loot,supplies": "Houve discrepância no loot e nos supplies em relação ao Party Hunt Analyser.",
  "loot,balance": "Houve discrepância no loot e no balance em relação ao Party Hunt Analyser.",
  "supplies,balance": "Houve discrepância nos supplies e no balance em relação ao Party Hunt Analyser.",
  "loot,supplies,balance": "Houve discrepância no loot, nos supplies e no balance em relação ao Party Hunt Analyser.",
};
function discrepancyNote(list) {
  const txt = list && list.length ? DISC_TEXT[list.join(",")] : "";
  return txt ? `<div class="hint" style="color:var(--gold)">⚠️ ${txt}</div>` : "";
}
/** O que cada membro da PT compartilhou e os botões para o próprio player juntar o dele. */
function partyShared(h) {
  if (!h.id || !h.in_party) return "";
  const sessions = (h.member_sessions || []).map((s) => `<div class="member-shared"><b>${vdot(s.name)}${esc(s.name)}</b>${s.other_player ? `<span class="who other">${s.played_by ? "🤝 " + esc(s.played_by) : "🤝 outra pessoa"}</span>` : ""}
      <span class="muted" style="font-size:13px"> · Hunt Analyser · ${dur(s.duration_seconds)}</span>
      ${statGrid([["XP", fmt(s.xp)], ["XP/h", fmt(s.xp_h)], ["Balance", fmt(s.balance) + " gp", s.balance >= 0 ? "pos" : "neg"],
        ["Balance/h", fmt(s.balance_h) + " gp"], ["Damage", fmt(s.damage)], ["Healing", fmt(s.healing)]])}
      ${discrepancyNote(s.discrepancy)}
      ${s.own && s.kills && s.kills.length ? `<details><summary class="link">Suas criaturas e itens (só você vê) ▾</summary>
        ${killChips(s.kills)}<div class="chips" style="margin-top:6px">${s.loot.map((l) => wikiLink((S.prices[l.key] || {}).name || l.key, `${fmt(l.count)}x ${esc(l.key)}`, 'class="chip wiki-link"')).join("")}</div></details>` : ""}</div>`).join("");
  const inputs = (h.inputs || []).map((i) => inputBlock(i, i.name)).join("");
  // 0.38.1: juntar o seu Hunt/Input Analyser ficou no quadro "📎 Complete a sua parte" (completeBox), logo acima
  if (!sessions && !inputs) return "";
  return `<h2>📎 Compartilhado pela PT</h2>${sessions}${inputs}`;
}

/* ---------- 0.38.1: 📎 Complete a sua parte — hunt, Hunt Analyser, Input Analyser, pausa e set numa tela só ---------- */
/** Que relatório do Tibia é este texto? Para avisar (e trocar de caixa) quando colam o relatório errado. */
function analyserKind(t) {
  const s = String(t || "");
  if (!s.trim()) return "";
  if (/Loot Type/i.test(s)) return "party";                              // Party Hunt Analyser (o lootsplit)
  if (/XP Gain/i.test(s)) return "session";                              // Hunt Analyser (sessão individual)
  if (/Received Damage|Damage Types|Max-DPS/i.test(s)) return "input";   // Input Analyser (dano recebido)
  return "";
}
const CX_WRONG = {
  party: "Isso é o Party Hunt Analyser (o lootsplit, que já foi enviado). Aqui vai o relatório só do seu personagem.",
  session: "Isso parece o Hunt Analyser (XP, loot e supplies). Ele vai na caixa 📈 Hunt Analyser.",
  input: "Isso parece o Input Analyser (dano recebido). Ele vai na caixa 🛡️ Input Analyser.",
};
/** Uma hunt pede o quadro quando você estava nela com um personagem seu (o ativo) e já compartilha relatórios. */
function cxMine(h) {
  if (!h || !h.id || !h.in_party || !canShare() || h.kind === "boss") return null;
  return h.players.find((p) => p.name.toLowerCase() === (S.nick || "").toLowerCase() && isMine(p.name)) || null;
}
function completeBox(h) {
  const me = cxMine(h);
  if (!me) return "";
  huntRef(h);  // findHunt acha esta hunt também no Início
  const own = (list) => (list || []).some((x) => x.name.toLowerCase() === me.name.toLowerCase());
  const hc = isHardcore();
  const needPlace = !h.place;  // 0.38.1: qualquer um da PT informa; quem informar primeiro já vale para todos
  const has = { session: own(h.member_sessions), input: own(h.inputs), set: !!h.my_set };
  const mp = (h.my_pause || {})[me.name] || null, pp = h.party_pause || null;
  const pause = mp ? mp.minutes : pp ? pp.minutes : 0;
  const items = [["session", has.session], ["input", has.input], ...(hc ? [["set", has.set]] : []), ...(needPlace ? [["place", false]] : [])];
  const done = items.filter(([, ok]) => ok).length, missing = done < items.length;
  const doneLine = (txt) => `<div class="cx-done">${txt}</div>`;
  const textBox = (kind, title, what, why, ph) => has[kind] ? doneLine(`${title} ✔ ${esc(T("compartilhado"))}`) : `
    <section class="cx-sec" data-cx-sec="${kind}">
      <div class="cx-title"><b>${title}</b></div>
      <div class="cx-what"><span>${esc(T("O que é:"))}</span> ${what}</div>
      <div class="cx-what"><span>${esc(T("Para que serve:"))}</span> ${why}</div>
      <textarea id="cx${kind}${h.id}" data-cx="${kind}" spellcheck="false" placeholder="${ph}"></textarea>
      <button class="btn2 paste-btn" data-paste-into="cx${kind}${h.id}" data-paste-err="cxErr${kind}${h.id}" type="button">📋 Colar da área de transferência</button>
      <div class="err" id="cxErr${kind}${h.id}" data-cx-err="${kind}"></div></section>`;
  const place = needPlace ? `<section class="cx-sec" data-cx-sec="place">
      <div class="cx-title"><b>📍 ${esc(T("Em qual hunt foi?"))}</b></div>
      <div class="cx-what">${esc(T("Qualquer um da PT pode informar, e vale para todos: depois ninguém mais precisa. Com o local, a hunt entra nas comparações do mesmo lugar e o set certo entra sozinho."))}</div>
      <div data-cx-place>${pickerHTML()}</div>
      <div class="err" data-cx-err="place"></div></section>` : "";
  const session = textBox("session", "📈 Hunt Analyser",
    esc(T("o relatório da SUA sessão (no Tibia: janela Hunt Analyser → botão de copiar). Traz XP, XP/h, loot, supplies, balance, dano e cura só do seu personagem. Não é o Party Hunt Analyser.")),
    esc(T("entra no seu XP/h, nas metas e nas conquistas. A PT vê XP, balance, dano e cura; criaturas e itens ficam só com você.")),
    "Session data: From ... to ...&#10;Session: 01:30h&#10;XP Gain: ...&#10;Loot: ...");
  const input = textBox("input", "🛡️ Input Analyser",
    esc(T("o relatório do dano que você RECEBEU (no Tibia: janela Input Analyser → botão de copiar). Traz o total de dano levado, o Max-DPS, os tipos de dano e as criaturas que mais bateram.")),
    `${esc(T("mostra o que mais machuca você nesta hunt, para acertar o set e as proteções."))} <b>${esc(T(INPUT_LOCK_TIP))}</b>`,
    "Received Damage&#10;Total: ...&#10;Max-DPS: ...&#10;Damage Types&#10;...");
  // 0.38.1: com pausa já informada (sua ou da PT) ela aparece fixa; só muda tocando em ✏️ Alterar pausa
  const who = mp && mp.own ? T("informada por você") : pp && pp.by ? tf("informada por {0}, vale para a PT", pp.by) : "";
  const pauseInput = `<label class="cx-pause-in${pause ? " hidden" : ""}"><input type="number" data-cx="pause" min="0" max="1440" inputmode="numeric" value="${pause}" data-was="${pause}" aria-label="${esc(T("Pausa (min)"))}"> min</label>`;
  const pauseSec = `<section class="cx-sec cx-inline" data-cx-sec="pause">
      <div class="cx-title"><b>⏸️ ${esc(T("Pausa"))}</b>${pauseInput}
        ${pause ? `<span class="cx-pause-show"><b data-i18n-skip>${esc(tf("{0} min", pause))}</b> <button class="link" type="button" data-cx-alter="pause">✏️ ${esc(T("Alterar pausa"))}</button></span>` : ""}</div>
      ${who ? `<div class="cx-what" data-i18n-skip>${esc(who)}${mp && mp.own && pp && pp.minutes !== mp.minutes ? ` · ${esc(tf("a da PT: {0} min", pp.minutes))}` : ""}</div>` : ""}
      <div class="cx-what">${esc(T("Tempo parado no meio da hunt (banco, AFK, esperando respawn). Fica guardado nesta hunt e aparece no card, no filtro de tempo sem pausa."))}
        ${hc ? esc(T("Se houver um set, a pausa também sai das horas dos imbuements; sem set, ela fica só guardada.")) : ""}</div>
      <div class="err" data-cx-err="pause"></div></section>`;
  const setSec = hc ? `<section class="cx-sec" data-cx-sec="set">
      <div class="cx-title"><b>⚔️ ${esc(T("Set de imbuements"))}</b></div>
      <div class="cx-what">${esc(T("O set que você usou: o gasto dos imbuements aparece só para você e não muda o lucro da hunt."))}</div>
      <div data-cx-set="${h.id}" data-cur="${h.my_set && h.my_set.set_id ? h.my_set.set_id : ""}" data-chosen="${h.my_set ? 1 : 0}"><p class="muted">${esc(T("Carregando…"))}</p></div>
      <div class="err" data-cx-err="set"></div></section>` : "";
  return `<details class="card cx" data-k="cx:${h.id}"${missing ? " open" : ""}><summary class="row">
      <b>📎 ${esc(T("Complete a sua parte"))}</b><span class="muted" data-i18n-skip>${done}/${items.length} ✔</span></summary>
    <div class="hint">${esc(T("Preencha o que quiser, em qualquer ordem: o botão Salvar aparece assim que você preencher algo. O que ficar em branco dá para completar depois."))}</div>
    <div data-cx-box="${h.id}">${place}${session}${input}${pauseSec}${setSec}
      <div class="cx-save hidden"><button class="btn" data-cx-save="${h.id}" type="button">💾 ${esc(T("Salvar"))}</button></div>
      <div class="err" data-cx-err="all"></div></div></details>`;
}
/** Depois de desenhar a lista: liga o seletor de hunt e carrega os sets (uma vez por quadro). */
async function cxHydrate(root = document) {
  root.querySelectorAll("[data-cx-place]:not([data-ready])").forEach((box) => {
    box.dataset.ready = "1";
    ensurePlaces().then(() => initPicker(box.firstElementChild, {}));
  });
  const sets = [...root.querySelectorAll("[data-cx-set]:not([data-ready])")];
  if (!sets.length || !isHardcore()) return;
  sets.forEach((b) => (b.dataset.ready = "1"));
  let d;
  try { d = G.data && G.data.sets ? G.data : await api("GET", gearUrl()); G.data = d; } catch { return; }
  for (const box of sets) {
    const id = +box.dataset.cxSet, h = findHunt(id);
    let pre = box.dataset.cur ? +box.dataset.cur : 0, sug = null;
    if (box.dataset.chosen !== "1") {  // ainda não escolheu: sugere o set que ele usou nessa hunt
      try { sug = await api("GET", gearUrl(`/suggest?place_id=${h && h.place ? h.place.id : 0}&kind=hunt&ref_id=${id}`)); } catch {}
      if (sug && sug.set && d.sets.some((x) => x.id === sug.set.id)) pre = sug.set.id;
    }
    box.dataset.was = box.dataset.chosen === "1" ? String(pre || "") : "";
    box.innerHTML = d.sets.length ? `<select data-cx="set" aria-label="${esc(T("Set usado"))}">
        <option value="">${esc(T(box.dataset.chosen === "1" ? "Nenhum" : "— escolha o set —"))}</option>
        ${d.sets.map((x) => `<option value="${x.id}"${x.id === pre ? " selected" : ""} data-i18n-skip>${esc(x.name)} · ${esc(gpx(x.hourly))}/h</option>`).join("")}</select>
      <label class="check-row"><input type="checkbox" data-cx="pin"${sug && sug.confirmed ? " checked" : ""}> ${esc(T("Usar este set sozinho nas próximas vezes nesta hunt"))}</label>
      ${box.dataset.chosen !== "1" && pre ? `<div class="hint">${esc(T("Sugestão: o set que você usou da última vez nesta hunt. Salve para confirmar."))}</div>` : ""}`
      : `<p class="muted">${esc(T("Você ainda não tem um set. Crie um com as peças que usa para ver o gasto invisível dos imbuements."))}</p>
        <button class="btn2" data-cx-newset type="button">${esc(T("➕ Criar um set"))}</button>`;
    if (box.dataset.chosen !== "1" && pre) cxDirty(box.closest("[data-cx-box]"));
  }
}
/** Mostra o Salvar quando há algo novo para guardar. */
function cxDirty(box) {
  if (!box) return;
  const val = (k) => (box.querySelector(`[data-cx="${k}"]`) || {}).value;
  const p = box.querySelector('[data-cx="pause"]'), s = box.querySelector('[data-cx="set"]');
  const pk = box.querySelector("[data-cx-place] .picker");
  const dirty = !!((val("session") || "").trim() || (val("input") || "").trim() || (pk && pk.dataset.placeId)
    || (p && String(+p.value || 0) !== p.dataset.was)
    || (s && s.value !== (s.closest("[data-cx-set]").dataset.was || "")));
  box.querySelector(".cx-save").classList.toggle("hidden", !dirty);
}
document.addEventListener("input", (e) => {
  const box = e.target.closest("[data-cx-box]");
  if (!box) return;
  const kind = e.target.dataset.cx;
  if (kind === "session" || kind === "input") {  // relatório na caixa errada: avisa e, se der, troca de caixa
    const got = analyserKind(e.target.value), err = box.querySelector(`[data-cx-err="${kind}"]`);
    err.textContent = "";
    if (got && got !== kind) {
      const other = got === "party" ? null : box.querySelector(`[data-cx="${got}"]`);
      if (other && !other.value.trim()) {
        other.value = e.target.value; e.target.value = "";
        (box.querySelector(`[data-cx-err="${got}"]`) || {}).textContent = "";
        err.textContent = T(got === "input" ? "Isso era o Input Analyser: coloquei na caixa dele, logo abaixo ✔" : "Isso era o Hunt Analyser: coloquei na caixa dele, logo acima ✔");
        err.classList.add("ok");
      } else { err.textContent = T(CX_WRONG[got]); err.classList.remove("ok"); }
    }
  }
  cxDirty(box);
});
document.addEventListener("change", (e) => { const box = e.target.closest("[data-cx-box]"); if (box) cxDirty(box); });
document.addEventListener("click", (e) => {
  const pk = e.target.closest("[data-cx-place]");
  if (pk) setTimeout(() => cxDirty(pk.closest("[data-cx-box]")), 0);  // escolheu a hunt na lista
  if (e.target.closest("[data-cx-newset]")) { G.back = { page: S.page }; openGear("sets"); }
  const alt = e.target.closest('[data-cx-alter="pause"]');  // 0.38.1: só muda a pausa quem pedir para alterar
  if (alt) {
    const sec = alt.closest("[data-cx-sec]");
    sec.querySelector(".cx-pause-in").classList.remove("hidden");
    alt.closest(".cx-pause-show").classList.add("hidden");
    sec.querySelector('[data-cx="pause"]').focus();
  }
});
/** Salva cada parte preenchida, na ordem: hunt → Hunt Analyser → Input Analyser → set/pausa. O que falhar fica na
 *  tela com o motivo (o resto já fica salvo). */
async function cxSave(btn, confirmLow = false) {
  const id = +btn.dataset.cxSave, box = btn.closest("[data-cx-box]");
  const h = findHunt(id) || { id, place: null };
  const q = (k) => box.querySelector(`[data-cx="${k}"]`);
  const errOf = (k) => box.querySelector(`[data-cx-err="${k}"]`);
  box.querySelectorAll("[data-cx-err]").forEach((x) => { if (!x.classList.contains("ok")) x.innerHTML = ""; });
  btn.disabled = true;
  const saved = [], failed = [];
  const run = async (k, fn) => {
    try { await fn(); saved.push(k); }
    catch (ex) {
      if (ex.status === 401) throw ex;
      failed.push(k);
      const low = ex.reason === "low_input";
      errOf(k).innerHTML = `${esc(ex.message)}${ex.hint ? `<div class="hint">${esc(ex.hint)}</div>` : ""}`
        + (low ? `<div class="row2"><button class="btn2" data-cx-save="${id}" data-cx-sure="1" type="button">${esc(T("Os valores estão certos, salvar assim"))}</button></div>` : "");
    }
  };
  try {
    const pk = box.querySelector("[data-cx-place] .picker");
    let placeId = h.place ? h.place.id : 0;
    if (pk && +pk.dataset.placeId) {
      await run("place", async () => {
        const r = await api("POST", `/api/hunt/${id}/place`, { place_id: +pk.dataset.placeId });
        placeId = +pk.dataset.placeId; kv.set("last_place", String(placeId));
        return r;
      });
    }
    const sess = q("session"), inp = q("input");
    if (sess && sess.value.trim()) await run("session", () => api("POST", `/api/hunt/${id}/session`, { raw_text: sess.value.trim(), nickname: S.nick }));
    if (inp && inp.value.trim()) await run("input", () => api("POST", `/api/hunt/${id}/input`, { raw_text: inp.value.trim(), nickname: S.nick, confirm: confirmLow }));
    const p = q("pause"), s = q("set");
    const pause = p ? Math.max(0, Math.min(1440, parseInt(p.value, 10) || 0)) : 0;
    const pauseChanged = p && String(pause) !== p.dataset.was;
    const setWas = s ? (s.closest("[data-cx-set]").dataset.was || "") : "";
    if (s && s.value !== setWas) {  // trocou o set: o set leva a pausa junto
      await run("set", () => api("POST", gearUrl("/assign"), { kind: "hunt", ref_id: id, set_id: +s.value || null, pause_minutes: pause,
        confirm: !!(q("pin") || {}).checked }));
    } else if (pauseChanged) {  // só a pausa: vale com ou sem set
      await run("pause", () => api("POST", `/api/pause/${encodeURIComponent(S.nick)}`, { kind: "hunt", ref_id: id, pause_minutes: pause }));
    }
  } catch (ex) { btn.disabled = false; return; }  // 401: a tela de entrada já abriu
  btn.disabled = false;
  if (!saved.length) return;
  const names = { place: T("hunt"), session: "Hunt Analyser", input: "Input Analyser", set: T("set"), pause: T("pausa") };
  const msg = tf("Salvo ✔ {0}", saved.map((k) => names[k]).join(", "));
  if (failed.length) {  // o que deu certo sai da tela; o que falhou fica com o motivo
    saved.forEach((k) => { const sec = box.querySelector(`[data-cx-sec="${k}"]`); if (sec && (k === "session" || k === "input" || k === "place")) sec.outerHTML = `<div class="cx-done">✔ ${esc(names[k])}</div>`; });
    errOf("all").innerHTML = `<span class="pos">${esc(msg)}</span>`;
    cxDirty(box);
    return;
  }
  // tudo salvo: redesenha a hunt (a tela fica no lugar: Keep) e o aviso fica em cima
  if (inHistory()) return loadHistory({ quiet: true });
  if (S.page === "home") return loadHome();
  if (S.page === "loot") {
    await loadLootList();
    const top = $("#lootResult");
    if (top) top.innerHTML = `<div class="banner ok">${esc(msg)}</div>`;
  }
}
// os quadros entram na tela por várias listas (Lootsplit, Início, histórico): liga o seletor e os sets quando aparecem
new MutationObserver(() => {
  if (document.querySelector("[data-cx-place]:not([data-ready]),[data-cx-set]:not([data-ready])")) cxHydrate();
}).observe(document.body, { childList: true, subtree: true });
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-cx-save]");
  if (!b) return;
  e.preventDefault();
  if (b.dataset.cxSure) {  // "os valores estão certos": salva de novo pelo botão principal, já confirmando
    const main = b.closest("[data-cx-box]").querySelector(".cx-save [data-cx-save]");
    return cxSave(main, true);
  }
  cxSave(b);
});
/** 0.38.1: substituto cadastrado de alguém da PT e ninguém informou ainda: aviso curto embaixo do acerto (muda a divisão). */
function replHint(h) {
  if (!h.id || !h.can_delete || h.replacements != null || h.kind === "boss") return "";
  const sug = Object.keys(h.repl_suggest || {}).length || Object.keys(h.sub_mains || {}).length;
  return sug ? `<div class="banner" style="margin-top:8px">🔗 ${esc(T("Há um substituto cadastrado de alguém da PT: confira antes de pagar, porque muda a divisão."))}
    <button class="btn2" style="margin-top:6px" type="button" data-add="hunt:${h.id}:subs">🔁 ${esc(T("Conferir substituições"))}</button></div>` : "";
}

/* ---------- gráfico (mostrar/esconder, trocar métrica) e apagar ---------- */
document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-chart-toggle],[data-metric],[data-del-hunt],[data-del-solo]");
  if (!t) return;
  e.preventDefault();
  if (t.dataset.chartToggle) {
    const box = document.getElementById(t.dataset.chartToggle);
    const opening = box.classList.contains("hidden");
    if (opening && !box.innerHTML) renderChart(t.dataset.chartToggle);
    box.classList.toggle("hidden", !opening);
    t.textContent = opening ? "📊 Ocultar gráfico" : "📊 Gráfico";
    return;
  }
  if (t.dataset.metric) return renderChart(t.dataset.chart, t.dataset.metric);
  const isHunt = !!t.dataset.delHunt;
  if (!confirm(isHunt ? "Apagar esta hunt para todos da PT? Isso não pode ser desfeito." : "Apagar esta sessão do Stacker? Isso não pode ser desfeito.")) return;
  t.disabled = true;
  try {
    if (isHunt) {
      await api("DELETE", `/api/hunt/${t.dataset.delHunt}`);
      if (S.page === "loot") { $("#lootResult").innerHTML = `<div class="banner ok">Hunt apagada.</div>`; loadLootList(); }
      else loadHome();
    } else {
      await api("DELETE", `/api/stacker/session/${t.dataset.delSolo}`);
      loadStack();
    }
  } catch (err) { if (err.status !== 401) alert(err.message); t.disabled = false; }
});

/* ---------- copiar ---------- */
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const ta = Object.assign(document.createElement("textarea"), { value: text });
  document.body.appendChild(ta); ta.select();
  const ok = document.execCommand("copy"); ta.remove(); return ok;
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy]");
  if (!b) return;
  e.preventDefault();
  b.textContent = (await copyText(b.dataset.copy)) ? "Copiado!" : "Copie manualmente";
  setTimeout(() => (b.textContent = "Copiar"), 1500);
});

/* ---------- app desktop: servidor e atualização ---------- */
function setupDesktopExtras() {
  const line = $("#serverLine");
  line.classList.remove("hidden");
  line.innerHTML = `Servidor: <span id="srv">${esc(S.api)}</span> · <button class="link" id="srvEdit" style="font-size:13px">alterar</button>`;
  $("#srvEdit").addEventListener("click", async () => {
    const url = prompt("Endereço do servidor do 4rt3mi5:", S.api);
    if (!url) return;
    S.api = (await window.pywebview.api.set_server(url.trim())).replace(/\/$/, "");
    $("#srv").textContent = S.api;
  });
}
// 0.18.0: a tela nova entra sem fechar o app; o resto instala sozinho quando você fechar.
const UPDATE_EVERY_MS = 30 * 60 * 1000;
async function checkUpdate() {
  const info = await window.pywebview.api.check_update().catch(() => null);
  const box = $("#update");
  if (!info || info.ui === "current") { box.classList.add("hidden"); return; }
  if (info.ui === "ready") {
    box.innerHTML = `<div class="row"><span>Versão <b>${esc(info.version)}</b> pronta. A tela atualiza em 1 segundo, sem fechar o app.</span>
      <button class="copy" id="doUpdate" style="border-color:var(--gold)">Atualizar agora</button></div>`;
    $("#doUpdate").addEventListener("click", async () => {
      const err = await window.pywebview.api.reload_ui().catch((e) => String(e));
      if (err) { box.textContent = tf("Não foi possível atualizar: {0}", err); return; }
      try { sessionStorage.setItem("ui-reload", "1"); } catch {}
      location.reload();
    });
  } else {
    box.innerHTML = `<div class="row"><span>Versão <b>${esc(info.version)}</b> disponível. Ela se instala sozinha quando você fechar o app.</span>
      <button class="copy" id="doUpdate">Reiniciar agora</button></div>`;
    $("#doUpdate").addEventListener("click", async () => {
      box.innerHTML = "Instalando… o app vai fechar e abrir de novo sozinho.";
      const err = await window.pywebview.api.install_update().catch((e) => String(e));
      if (err) box.textContent = tf("Não foi possível atualizar: {0}", err);
    });
  }
  box.classList.remove("hidden");
}

/* ---------- início ---------- */
async function boot() {
  splashShow();
  Embers.start();
  const detected = detectDesktop(1500).then(async (d) => {
    S.desktop = d;
    await Music.load();      // volume/mudo da última vez
    Music.play("anthem");    // a abertura começa com o Anthem, baixinho
    return d;
  });
  let quick = false; // voltou de "Atualizar agora": abertura curta
  try { quick = sessionStorage.getItem("ui-reload") === "1"; sessionStorage.removeItem("ui-reload"); } catch {}
  const [desktop] = await Promise.all([detected, sleep(quick ? 300 : 2600)]);
  S.desktop = desktop;
  await loadSavedLang();
  if (desktop) {
    const cfg = await window.pywebview.api.get_config();
    S.api = cfg.api_base.replace(/\/$/, "");
    S.version = cfg.version;
    setupDesktopExtras();
  } else {
    S.api = "";
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
    S.version = APP_VERSION;  // 0.35.1: o menu mostra a versão que está rodando neste aparelho, não a do servidor
  }
  await waitOnline(true);
  watchVersion();
  // 0.16.0: primeiro a conta (login com senha); a chave vem da conta
  S.acct = await kv.get("acct");
  if (!S.acct) {
    showLogin();
  } else {
    const resume = async () => acctPost("/api/account/resume", { device_token: (await kv.get("token")) || "" });
    let r = await resume();
    while (r.status === 0) { await sleep(2000); await waitOnline(true); r = await resume(); }
    if (r.ok) await enterAccount(r.data);
    else {
      S.acct = null; await kv.set("acct", null);
      showLogin("login");
      $("#loginErr").textContent = MSG_SESSION_ENDED;
    }
  }
  await splashHide();
  startMonitor();
  if (desktop) { checkUpdate(); setInterval(checkUpdate, UPDATE_EVERY_MS); }
}
/* =====================================================================================
   0.10.0 — som, abertura, vocações, comemorações, conquistas, card, colar direto e ícone
   ===================================================================================== */
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const nk = (n) => String(n || "").trim().replace(/\s+/g, " ").toLowerCase();

/* ---------- música (tocada direto do site oficial do Tibia; nunca em loop) ---------- */
const MUSIC_BASE = "https://static.tibia.com/music/";
const TRACKS = {
  anthem: "TIBIA_Anthem.ogg",
  hunts: "TIBIA_17_Special_Boss_Lairs.ogg",
  stack: "TIBIA_14_King_Tibianus_Queen_Eloise_Emperor_Kruzak.ogg",
};
const PAGE_TRACK = { hunts: "hunts", stack: "stack" };
// 0.11.0: o som não é o foco. Barra no máximo = 12% do volume do aparelho; o padrão (25) fica em ~3%.
const MAX_GAIN = 0.12;
// iPhone/iPad ignoram o volume definido pela página (tocaria no volume do aparelho): lá a música fica desligada.
const VOLUME_LOCKED = (() => { try { const a = new Audio(); a.volume = 0.25; return Math.abs(a.volume - 0.25) > 0.01; } catch { return true; } })();
const Music = {
  vol: 25, muted: false, els: {}, ended: new Set(), current: null, blocked: false,
  async load() {
    const v = await kv.get("music_vol"), m = await kv.get("music_muted");
    if (v != null && v !== "" && !isNaN(+v)) this.vol = Math.max(0, Math.min(100, +v));
    this.muted = m === "1";
    this.ui();
  },
  save() { kv.set("music_vol", String(this.vol)); kv.set("music_muted", this.muted ? "1" : "0"); },
  gain() { return this.muted || VOLUME_LOCKED ? 0 : (this.vol / 100) * MAX_GAIN; },
  el(id) {
    if (!this.els[id]) {
      const a = new Audio();
      a.preload = "none"; a.loop = false; a.src = MUSIC_BASE + TRACKS[id];
      a.addEventListener("ended", () => { this.ended.add(id); if (this.current === id) this.current = null; });  // terminou, terminou
      a.addEventListener("error", () => { this.ended.add(id); if (this.current === id) this.current = null; });
      this.els[id] = a;
    }
    return this.els[id];
  },
  play(id) {
    if (this.ended.has(id) || this.current === id) return;
    if (this.current) this.fadeTo(this.els[this.current], 0, true);
    this.current = id;
    this.resume();
  },
  resume() {
    const id = this.current;
    if (!id || VOLUME_LOCKED || this.muted || this.vol === 0 || this.ended.has(id)) return;
    const a = this.el(id);
    clearInterval(a._fade);
    a.volume = 0;
    const p = a.play();
    if (p && p.then) p.then(() => { this.blocked = false; this.fadeTo(a, this.gain()); }).catch(() => { this.blocked = true; });
  },
  stop() { if (this.current) { this.fadeTo(this.els[this.current], 0, true); this.current = null; } },
  fadeTo(a, target, pauseAtEnd) {
    if (!a) return;
    clearInterval(a._fade);
    const from = a.volume, steps = 12;
    let i = 0;
    a._fade = setInterval(() => {
      i++;
      a.volume = Math.max(0, Math.min(1, from + (target - from) * (i / steps)));
      if (i >= steps) { clearInterval(a._fade); if (pauseAtEnd) a.pause(); }
    }, 50);
  },
  /** Hunts e Stacker têm trilha própria; nas outras telas só continua o Anthem da abertura. */
  forPage(page) {
    const t = PAGE_TRACK[page];
    if (t) return this.play(t);
    if (this.current && this.current !== "anthem") this.stop();
  },
  apply() {
    const a = this.current && this.els[this.current];
    if (this.muted || this.vol === 0) { if (a) { clearInterval(a._fade); a.pause(); } }
    else if (a && a.paused) this.resume();
    else if (a) { clearInterval(a._fade); a.volume = this.gain(); }
    this.ui();
  },
  ui() {
    const off = VOLUME_LOCKED || this.muted || this.vol === 0;
    const label = VOLUME_LOCKED ? "Música desligada neste aparelho" : off ? "Ligar a música" : "Silenciar a música";
    $("#sound").classList.toggle("locked", VOLUME_LOCKED);
    const b = $("#soundBtn");
    b.textContent = off ? "🔇" : this.vol < 35 ? "🔈" : this.vol < 70 ? "🔉" : "🔊";
    b.setAttribute("aria-label", label); b.title = label;
    b.setAttribute("aria-pressed", String(off));
    $("#soundVol").value = this.vol;
    $("#sound").classList.toggle("muted", off);
  },
};
$("#soundBtn").addEventListener("click", () => {  // um clique: muda na hora
  if (VOLUME_LOCKED) {
    const sheet = $("#sheet");
    sheet.innerHTML = `<b>🔇 Música desligada neste aparelho</b>
      <div class="muted" style="font-size:14px; margin-top:2px">Aqui o navegador não deixa o site baixar o volume da música,
        então ela ficaria alta demais. No PC e no Android ela toca bem baixinha.</div>
      <div class="actions"><button class="btn2" data-paste-cancel>Entendi</button></div>`;
    sheet.classList.remove("hidden");
    return;
  }
  Music.muted = !(Music.muted || Music.vol === 0);
  if (!Music.muted && Music.vol === 0) Music.vol = 25;
  Music.save(); Music.apply();
});
$("#soundVol").addEventListener("input", (e) => {
  Music.vol = +e.target.value;
  Music.muted = Music.vol === 0;
  Music.save(); Music.apply();
});
// Navegadores só deixam tocar som depois do primeiro toque/tecla: começa a trilha pendente aí.
["pointerdown", "keydown", "touchstart"].forEach((ev) =>
  document.addEventListener(ev, () => { if (Music.blocked) Music.resume(); }, { capture: true, passive: true }));
Music.ui();

/* ---------- abertura: partículas douradas e runa ---------- */
$("#runeMarks").innerHTML = Array.from({ length: 24 }, (_, i) => {
  const a = (i / 24) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
  const p = (r) => `${(100 + c * r).toFixed(1)} ${(100 + s * r).toFixed(1)}`;
  const t = (r, d) => `${(100 + c * r - s * d).toFixed(1)} ${(100 + s * r + c * d).toFixed(1)}`;
  return i % 3 === 0 ? `<path d="M${p(86)} L${p(94)} M${p(90)} L${t(92, 3.5)}"/>`
       : i % 3 === 1 ? `<path d="M${t(86, -2.5)} L${t(94, 2.5)} M${t(86, 2.5)} L${t(94, -2.5)}"/>`
       : `<path d="M${p(86)} L${p(94)}"/>`;
}).join("");
const Embers = {
  running: false, raf: 0, parts: [],
  start() {
    const c = $("#embers");
    if (this.running || !c) return;
    this.running = true;
    const ctx = c.getContext("2d"), dpr = Math.min(2, window.devicePixelRatio || 1), still = reduceMotion();
    let w = 0, h = 0;
    const size = () => { w = c.clientWidth; h = c.clientHeight; c.width = w * dpr; c.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
    size();
    this.onResize = size; window.addEventListener("resize", size);
    const spawn = (anywhere) => ({ x: Math.random() * w, y: anywhere ? Math.random() * h : h + 8, r: 0.6 + Math.random() * 1.7,
                                   vy: 0.25 + Math.random() * 0.75, vx: (Math.random() - 0.5) * 0.25, ph: Math.random() * 6.28 });
    this.parts = Array.from({ length: still ? 16 : Math.round(Math.min(90, (w * h) / 9000)) }, () => spawn(true));
    const tick = () => {
      if (!this.running) return;
      ctx.clearRect(0, 0, w, h);
      for (const p of this.parts) {
        if (!still) { p.y -= p.vy; p.x += p.vx + Math.sin((p.ph += 0.02)) * 0.15; }
        if (p.y < -8) Object.assign(p, spawn(false));
        const a = Math.max(0, Math.min(1, p.y / (h * 0.35)) * (0.55 + 0.45 * Math.sin(p.ph * 3)));
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 4);
        g.addColorStop(0, `rgba(255,241,193,${a})`); g.addColorStop(0.35, `rgba(242,201,76,${a * 0.6})`); g.addColorStop(1, "rgba(242,201,76,0)");
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 4, 0, 6.283); ctx.fill();
      }
      if (!still) this.raf = requestAnimationFrame(tick);
    };
    tick();
  },
  stop() { this.running = false; cancelAnimationFrame(this.raf); window.removeEventListener("resize", this.onResize); },
};

/* ---------- cores por vocação ---------- */
S.voc = {};
const VOC_LABEL = { knight: "Knight", paladin: "Paladin", druid: "Druid", sorcerer: "Sorcerer", monk: "Monk" };
function vocKey(v) {
  v = String(v || "").toLowerCase();
  return v.includes("knight") ? "knight" : v.includes("paladin") ? "paladin" : v.includes("druid") ? "druid"
       : v.includes("sorcerer") ? "sorcerer" : v.includes("monk") ? "monk" : "none";
}
const VOC_HEX = { knight: "#e8705a", paladin: "#4fc39f", druid: "#5aa9f0", sorcerer: "#b382f2", monk: "#f0a04b", none: "#8a93a6" };
// 0.21.0: arte oficial das vocações (Fankit da CipSoft) no círculo do personagem; Monk ainda não tem arte: fica a sigla
const VOC_ART = new Set(["knight", "paladin", "druid", "sorcerer"]);
function paintAvatar(el, name, vocation) {
  const v = vocKey(vocation);
  el.classList.toggle("voc", VOC_ART.has(v));
  el.title = vocation || "";
  el.innerHTML = VOC_ART.has(v) ? `<img src="fk-voc-${v}.png" alt="" data-err="remove">` : esc(initials(name));
}
function vstyle(name) { const v = S.voc[nk(name)]; return v ? `--vc:var(--voc-${vocKey(v)})` : ""; }
function vdot(name) {
  const v = S.voc[nk(name)];
  return `<i class="vdot" data-vn="${esc(nk(name))}" style="${vstyle(name)}" title="${esc(v || "vocação desconhecida")}"></i>`;
}
function vocLegend() {
  return `<div class="voc-legend">${Object.entries(VOC_LABEL).map(([k, t]) => `<span><i class="vdot" style="--vc:var(--voc-${k})"></i>${t}</span>`).join("")}</div>`;
}
/** Busca a vocação de quem ainda não conhecemos. true = descobriu alguma (vale redesenhar). */
async function ensureVocations(names) {
  if (!S.token) return false;  // 0.22.3: sem conta (Lootsplit da tela de entrada) não consulta vocações
  if (S.char && S.nick) S.voc[nk(S.nick)] = S.char.vocation;
  const want = new Map();
  names.forEach((n) => { if (!(nk(n) in S.voc)) want.set(nk(n), n); });
  if (!want.size) return false;
  const list = [...want.values()].slice(0, 20);
  list.forEach((n) => (S.voc[nk(n)] = null));  // marca como "buscando" para não pedir duas vezes
  try {
    const r = await api("GET", "/api/vocations?names=" + encodeURIComponent(list.join(",")));
    let changed = false;
    for (const [n, v] of Object.entries(r)) if (v) { S.voc[nk(n)] = v; changed = true; }
    return changed;
  } catch { return false; }
}
function paintVocations(root) {
  root.querySelectorAll("[data-vn]").forEach((e) => {
    const v = S.voc[e.dataset.vn];
    if (v) { e.style.setProperty("--vc", `var(--voc-${vocKey(v)})`); e.title = v; }
  });
}

/* ---------- números que contam até o valor ---------- */
function countUp(root) {
  if (reduceMotion()) return;
  root.querySelectorAll("[data-count]").forEach((el) => {
    const target = Number(el.dataset.count) || 0, suf = el.dataset.suffix || "";
    if (!target) return;
    const t0 = performance.now(), D = 950;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / D), e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmt(Math.round(target * e)) + suf;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

/* ---------- carregamento com a forma do conteúdo ---------- */
function skeleton(kind) {
  const lines = (n) => Array.from({ length: n }, (_, i) => `<div class="sk sk-line" style="width:${[70, 92, 55, 80][i % 4]}%"></div>`).join("");
  const card = (n, big) => `<div class="card">${lines(1)}${big ? `<div class="sk sk-big"></div>` : ""}${lines(n)}</div>`;
  if (kind === "list") return `<div aria-busy="true" aria-label="Carregando">${card(2)}${card(2)}${card(2)}${card(2)}</div>`;
  const stats = `<div class="stats">${Array.from({ length: kind === "home" ? 6 : 4 }, () => `<div class="sk sk-stat"></div>`).join("")}</div>`;
  return `<div aria-busy="true" aria-label="Carregando">${card(2, true)}<div class="sk sk-line" style="width:120px; margin:26px 0 12px"></div>${stats}<div style="height:12px"></div>${card(3)}${card(3)}</div>`;
}

/* ---------- tela que convida a usar ---------- */
const MARK_SVG = `<svg viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" aria-hidden="true">
  <circle cx="50" cy="50" r="33"/><path d="M22 78 L70 30"/><path d="M80 20 L60 27 L73 40 Z" fill="currentColor" stroke-linejoin="round"/>
  <path d="M25 75 h-8 M25 75 v8 M31 69 h-8 M31 69 v8" stroke-width="3.5"/></svg>`;
function emptyState(kind) {
  if (kind === "home") return `<div class="card empty">${MARK_SVG}
    <h3>Sua primeira hunt começa aqui</h3>
    <p class="muted" style="margin:0">Divida o loot da PT em segundos, guarde cada hunt e veja quem mais bateu e curou.</p>
    <ol><li>No Tibia, abra o <b>Party Hunt Analyser</b> e clique em <b>Copy to clipboard</b>.</li>
      <li>Volte aqui e aperte <b>Ctrl+V</b> em qualquer tela (no celular, toque em <b>📋 Colar</b>).</li>
      <li>Pronto: a divisão aparece e fica salva para toda a PT.</li></ol>
    <button class="btn" data-page-link="loot">💰 Dividir minha primeira hunt</button>
    <div class="hint" style="margin-top:10px">Caça sozinho? Use o <button class="link" data-page-link="stack">📈 Hunt Session Stacker</button>.</div></div>`;
  return `<div class="card empty">${MARK_SVG}
    <h3>Comece seu histórico de caçadas</h3>
    <p class="muted" style="margin:0">Cada sessão vira XP/h, lucro real, recordes, metas, lista de venda e ranking das hunts.</p>
    <ol><li>No Tibia, abra o <b>Hunt Analyser</b> e clique em <b>Copy to clipboard</b>.</li>
      <li>Toque em ＋ Colar Hunt Analyser e em Salvar (ou aperte Ctrl+V em qualquer tela).</li>
      <li>Diga em qual hunt foi agora ou depois, tocando em "hunt sem local".</li></ol>
    <button class="btn" data-open-stack>📋 Colar minha primeira sessão</button></div>`;
}
document.addEventListener("keydown", (e) => {  // cartões clicáveis (role=button) também abrem com Enter/Espaço
  const c = e.target.closest && e.target.closest('[role="button"][data-page-link]');
  if (c && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); c.click(); }
});
document.addEventListener("click", (e) => {
  if (e.target.closest("[data-open-stack]")) return openStackFlow();
  const f = e.target.closest("[data-focus]");
  if (f) { const t = document.getElementById(f.dataset.focus); window.scrollTo(0, 0); t.focus(); }
});

/* ---------- itens: mais valiosos x mais dropados ---------- */
S.itemSort = "value";
function sortItems(items) {
  return [...items].sort(S.itemSort === "count" ? (a, b) => b.count - a.count || b.value - a.value
                                                : (a, b) => b.value - a.value || b.count - a.count);
}
function itemSortSeg() {
  return `<div class="seg" role="tablist" id="itemSortSeg">${[["value", "💎 Mais valiosos"], ["count", "📦 Mais dropados"]].map(([k, t]) =>
    `<button data-item-sort="${k}" class="${S.itemSort === k ? "on" : ""}" role="tab" aria-selected="${S.itemSort === k}">${t}</button>`).join("")}</div>`;
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-item-sort]");
  if (!b || !S.stack) return;
  S.itemSort = b.dataset.itemSort;
  $("#itemSortSeg").outerHTML = itemSortSeg();
  $("#itemsBox").innerHTML = itemList(sortItems(S.stack.period.items));
});

/* ---------- evolução semanal de XP e lucro ---------- */
function weekKey(isoDay) {
  const d = new Date(isoDay.slice(0, 10) + "T12:00:00");
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));  // segunda-feira
  return d.toISOString().slice(0, 10);
}
function wkChart(vals, labels, { color, diverging }) {
  const W = 500, top = 16, base = 106, H = base - top;
  const hi = Math.max(0, ...vals), lo = Math.min(0, ...vals);
  const span = diverging ? (hi - lo || 1) : (hi || 1);
  const zero = diverging ? top + H * (hi / span) : base;
  const slot = W / vals.length, bw = slot * 0.62;
  const bars = vals.map((v, i) => {
    const h = (Math.abs(v) / span) * H, x = i * slot + (slot - bw) / 2, y = v >= 0 ? zero - h : zero;
    const fill = diverging ? (v >= 0 ? "var(--green)" : "var(--red)") : color;
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(v ? 1.5 : 0, h).toFixed(1)}" rx="2"
      style="fill:${fill}; opacity:${i === vals.length - 1 ? 1 : 0.72}"><title>Semana de ${labels[i]}: ${fmt(v)}</title></rect>`;
  }).join("");
  const lbls = labels.map((l, i) => (i % 2 === (labels.length - 1) % 2 ? `<text class="lbl" x="${(i * slot + slot / 2).toFixed(1)}" y="122" text-anchor="middle">${l}</text>` : "")).join("");
  return `<svg viewBox="0 0 ${W} 128" role="img" aria-label="Gráfico semanal">
    <line class="grid" x1="0" x2="${W}" y1="${zero.toFixed(1)}" y2="${zero.toFixed(1)}"/>
    <text class="lbl" x="0" y="10">${kk(hi)}</text>${diverging && lo < 0 ? `<text class="lbl" x="0" y="${base + 2}">−${kk(-lo)}</text>` : ""}
    ${bars}${lbls}</svg>`;
}
function weeklyBlock(sessions) {
  const N = 12, keys = [], d = new Date();
  for (let i = N - 1; i >= 0; i--) { const x = new Date(d); x.setDate(x.getDate() - i * 7); keys.push(weekKey(x.toISOString())); }
  const xp = Object.fromEntries(keys.map((k) => [k, 0])), profit = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const s of sessions) { const k = weekKey(s.started_at); if (k in xp) { xp[k] += s.xp; profit[k] += s.net_profit ?? s.balance; } }
  const xv = keys.map((k) => xp[k]), pv = keys.map((k) => profit[k]);
  if (!xv.some(Boolean) && !pv.some(Boolean)) return "";
  const labels = keys.map((k) => k.slice(8, 10) + "/" + k.slice(5, 7));
  return `<h2>📊 Evolução semanal</h2><div class="card wk">
    <div class="wk-title"><span>XP por semana</span><span>esta semana: <b>${kk(xv[N - 1])}</b></span></div>
    ${wkChart(xv, labels, { color: "var(--bar)" })}
    <div class="wk-title" style="margin-top:14px"><span>Lucro líquido por semana</span><span>esta semana: <b class="${pv[N - 1] >= 0 ? "pos" : "neg"}">${kk(pv[N - 1])}</b></span></div>
    ${wkChart(pv, labels, { diverging: true })}
    <div class="hint">Últimas 12 semanas (segunda a domingo). Lucro líquido = loot pelos preços de NPC − supplies.</div></div>`;
}

/* ---------- ranking da PT (dano, cura e balance) ---------- */
S.ptMetric = "damage"; S.ptDays = 30;
function renderPtRank() {
  const box = $("#ptRank");
  if (!box) return;
  const cutoff = S.ptDays ? Date.now() - S.ptDays * 864e5 : 0;
  const hunts = (S.homeHunts || []).filter((h) => !cutoff || new Date(h.started_at).getTime() >= cutoff);
  const acc = new Map();
  for (const h of hunts) for (const p of h.players) {
    const r = acc.get(nk(p.name)) || { name: p.name, hunts: 0, damage: 0, healing: 0, balance: 0 };
    r.hunts++; r.damage += p.damage || 0; r.healing += p.healing || 0; r.balance += p.balance || 0;
    acc.set(nk(p.name), r);
  }
  const m = S.ptMetric, rows = [...acc.values()].sort((a, b) => b[m] - a[m]);
  const max = Math.max(1, ...rows.map((r) => Math.abs(r[m]))), me = nk(S.nick);
  const seg = (attr, cur, opts) => `<div class="seg" role="tablist">${opts.map(([k, t]) =>
    `<button ${attr}="${k}" class="${String(cur) === String(k) ? "on" : ""}" role="tab" aria-selected="${String(cur) === String(k)}">${t}</button>`).join("")}</div>`;
  box.innerHTML = `${seg("data-pt-metric", m, [["damage", "⚔️ Dano"], ["healing", "✨ Cura"], ["balance", "💰 Balance"]])}
    ${seg("data-pt-days", S.ptDays, [[7, "7 dias"], [30, "30 dias"], [0, "Tudo"]])}
    ${rows.length ? rows.slice(0, 10).map((r, i) => {
      const mine = nk(r.name) === me, v = r[m];
      return `<div class="rank" style="cursor:default">
        <span class="pos" style="font-size:${i < 3 ? 20 : 14}px">${i < 3 ? ["🥇", "🥈", "🥉"][i] : "#" + (i + 1)}</span>
        <span style="min-width:0"><b class="${mine ? "gold" : ""}">${vdot(r.name)}${esc(r.name)}${mine ? " (você)" : ""}</b><br>
          <span class="muted" style="font-size:13px">${r.hunts} hunt${r.hunts === 1 ? "" : "s"} · média ${kk(Math.round(v / r.hunts))}/hunt</span>
          <div class="track" style="margin-top:6px"><div class="fill voc ${mine ? "me" : ""}" style="width:${(Math.max(0, v) / max) * 100}%; ${vstyle(r.name)}"></div></div></span>
        <span style="text-align:right; min-width:64px"><b class="${m === "balance" && v < 0 ? "neg" : ""}">${kk(v)}</b></span></div>`;
    }).join("") : `<p class="muted">Nenhuma party hunt nesse período.</p>`}
    <div class="hint">Soma das party hunts em que ${esc(S.nick)} esteve. Balance = loot − supplies de cada um, antes da divisão.</div>${vocLegend()}`;
}
document.addEventListener("click", (e) => {
  const a = e.target.closest("[data-pt-metric]"), b = e.target.closest("[data-pt-days]");
  if (a) { S.ptMetric = a.dataset.ptMetric; renderPtRank(); }
  if (b) { S.ptDays = +b.dataset.ptDays; renderPtRank(); }
});

/* ---------- comemoração ---------- */
const Burst = {
  raf: 0,
  fire() {
    if (reduceMotion()) return;
    const c = $("#burst"), ctx = c.getContext("2d"), dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = c.clientWidth, h = c.clientHeight;
    c.width = w * dpr; c.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cx = w / 2, cy = h * 0.4, cols = ["#fff1c1", "#f2c94c", "#b8861b", "#ffffff", "#ffd86b"];
    const ps = Array.from({ length: 120 }, () => {
      const a = Math.random() * 6.283, s = 3 + Math.random() * 8;
      return { x: cx, y: cy, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 2.5, r: 2 + Math.random() * 3.2, rot: Math.random() * 6,
               vr: (Math.random() - 0.5) * 0.3, c: cols[(Math.random() * cols.length) | 0], sq: Math.random() < 0.55 };
    });
    const t0 = performance.now();
    cancelAnimationFrame(this.raf);
    const tick = (t) => {
      const k = (t - t0) / 1900;
      ctx.clearRect(0, 0, w, h);
      if (k >= 1) return;
      ctx.globalAlpha = 1 - k * k;
      for (const p of ps) {
        p.vx *= 0.985; p.vy = p.vy * 0.985 + 0.13; p.x += p.vx; p.y += p.vy; p.rot += p.vr;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.fillStyle = p.c;
        if (p.sq) ctx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r); else { ctx.beginPath(); ctx.arc(0, 0, p.r * 0.7, 0, 6.283); ctx.fill(); }
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  },
};
const Cel = { q: [], busy: false, t: 0 };
function celebrate(item) { Cel.q.push(item); if (!Cel.busy) nextCel(); }
function nextCel() {
  clearTimeout(Cel.t);
  const it = Cel.q.shift(), box = $("#celebrate");
  if (!it) { Cel.busy = false; box.classList.add("hidden"); return; }
  Cel.busy = true;
  $("#celEmoji").textContent = it.emoji; $("#celKicker").textContent = it.kicker;
  $("#celTitle").textContent = it.title; $("#celSub").textContent = it.sub || "";
  box.classList.remove("hidden");
  const card = box.querySelector(".cel-card");
  card.style.animation = "none"; void card.offsetWidth; card.style.animation = "";
  Burst.fire();
  Cel.t = setTimeout(nextCel, 5500);
  $("#celOk").focus({ preventScroll: true });
}
$("#celOk").addEventListener("click", nextCel);
$("#celebrate").addEventListener("click", (e) => { if (e.target.id === "celebrate") nextCel(); });

function celebrateRewards(list) {
  for (const r of list || []) {
    S.keyExpires = r.expires_at;
    if (S.me) S.me.expires_at = r.expires_at;
    updateDrawerFoot();
    celebrate({ emoji: "🎁", kicker: "Recompensa desbloqueada", title: `+${r.days} dias de acesso!`,
                sub: `30 dias seguidos alimentando o 4rt3mi5. Seu código agora vale até ${new Date(r.expires_at).toLocaleDateString("pt-BR")}.` });
  }
}
const RARITY_PT = { "very rare": "muito raro", "extremely rare": "extremamente raro" };
/** 💎 Drop raro de boss na sessão que acabou de ser enviada. */
function celebrateRare(list) {
  for (const d of (list || []).slice(0, 3)) {
    celebrate({ emoji: "💎", kicker: `Drop raro de ${d.boss}!`, title: `${d.count > 1 ? d.count + "x " : ""}${d.name || d.item}`,
                sub: [d.rarity ? `${RARITY_PT[d.rarity] || d.rarity} na TibiaWiki` : "", d.value ? `vale ${fmt(d.value)} gp` : ""].filter(Boolean).join(" · ") });
  }
}
function recordText(r) {
  return r.unit === "tempo" ? dur(r.value) : fmt(r.value) + (r.unit === "XP" ? " XP" : r.unit === "XP/h" ? " XP/h" : " " + r.unit);
}
/** Depois de enviar uma sessão: novo recorde pessoal ou meta batida. */
function celebrateProgress(before, after) {
  if (!before || !after || !before.sessions.length) return;
  for (const r of after.records) {
    const old = before.records.find((x) => x.label === r.label);
    if (old && r.value > old.value && r.session_id !== old.session_id)
      celebrate({ emoji: "🏆", kicker: "Novo recorde pessoal", title: r.label, sub: `${recordText(r)} (antes: ${recordText(old)})` });
  }
  for (const g of after.goals) {
    const old = before.goals.find((x) => x.period === g.period && x.metric === g.metric);
    if (g.pct >= 100 && (!old || old.pct < 100))
      celebrate({ emoji: "🎯", kicker: "Meta batida", title: `${GOAL_LABEL[g.period]} · ${METRIC_LABEL[g.metric]}`,
                  sub: `${kk(g.done)} de ${kk(g.target)}${g.metric === "loot" ? " gp" : " XP"}` });
  }
}
/** Compara com as conquistas já vistas neste aparelho e comemora as novas (0.38.0: e a subida de liga). */
async function diffAchievements(d) {
  const store = "ach:" + nk(d.name);
  const seen = JSON.parse((await kv.get(store)) || "null");
  const now = d.achievements.filter((a) => a.unlocked).map((a) => a.id);
  await kv.set(store, JSON.stringify(now));
  const fresh = seen ? d.achievements.filter((a) => a.unlocked && !seen.includes(a.id)) : [];
  // 0.35.4: muitas de uma vez (ex.: conquistas novas do site): um aviso só, em vez de uma fila de comemorações
  if (fresh.length > 3) celebrate({ emoji: "🏅", kicker: "Conquistas desbloqueadas", title: tf("{0} conquistas novas", fresh.length),
                                    sub: "Veja todas em 🏆 Conquistas." });
  else fresh.forEach((a) => celebrate({ emoji: a.emoji, kicker: "Conquista desbloqueada",
                                       title: a.tier ? `${a.title} ${ACH_TIER[a.tier][0]}` : a.title, sub: `${a.description} · +${a.points} ⭐` }));
  if (d.season && d.season.league) {  // 0.38.0: subiu de liga na temporada
    const lk = "achLeague:" + nk(d.name) + ":" + d.season.id, before = await kv.get(lk), order = ACH_LEAGUE_ORDER;
    if (before && order.indexOf(d.season.league.key) > order.indexOf(before))
      celebrate({ emoji: d.season.league.emoji, kicker: T("Nova liga na temporada"), title: T(d.season.league.label), sub: tf("{0} pontos de temporada", fmt(d.season.points)) });
    await kv.set(lk, d.season.league.key);
  }
  achRewardsSave(d);
  celebrateRewards(d.granted);
}
async function checkAchievements() {
  try { await diffAchievements(await api("GET", `/api/achievements/${encodeURIComponent(S.nick)}`)); } catch {}
}

/* ---------- página de conquistas e sequência de dias ---------- */
function streakDays(s) {
  const today = new Date();
  const frozen = s.calendar_frozen || [];
  return s.calendar.map((on, i) => {
    const d = new Date(today); d.setDate(d.getDate() - (s.calendar.length - 1 - i));
    const ice = !on && frozen[i];  // 0.17.0: chave vencida nesse dia — a sequência ficou congelada, não perdida
    return `<i class="${on ? "on" : ""} ${ice ? "ice" : ""} ${i === s.calendar.length - 1 ? "today" : ""}" title="${d.toLocaleDateString("pt-BR")}${on ? ": enviou" : ice ? ": congelado (chave vencida)" : ""}"></i>`;
  }).join("");
}
// 0.20.0: a chave não vence mais, então a sequência de dias não dá mais dias de validade; ela continua como desafio.
function streakCard(s) {
  return `<div class="card streak">
    <div><div class="muted">🔥 Sequência de dias</div><div class="count">${s.current} <span class="muted" style="font: 600 15px system-ui">${s.current === 1 ? "dia seguido" : "dias seguidos"}</span></div></div>
    <div class="days" aria-label="Últimos 30 dias">${streakDays(s)}</div>
    <p style="margin:10px 0 0; font-size:14px">Envie pelo menos uma party hunt (Lootsplit) ou sessão (Stacker) por dia para manter a sequência.</p>
    <div class="hint">${s.active_today ? "Hoje já conta ✔" : "Hoje ainda não conta: envie algo até a meia-noite (horário de Brasília) para manter a sequência."}</div></div>`;
}
function streakTeaser(s) {
  return `<div class="card streak teaser" data-page-link="ach" role="button" tabindex="0" aria-label="Ver conquistas e sequência">
    <div class="count">${s.current}</div>
    <div style="min-width:0; flex:1"><b>🔥 ${s.current === 1 ? "1 dia seguido" : `${s.current} dias seguidos`}</b>
      <div class="muted" style="font-size:13px">Envie uma hunt ou sessão por dia para manter a sequência. ${s.active_today ? "Hoje já conta ✔" : "Falta enviar hoje."}</div></div></div>`;
}
function achProgress(a) {
  const f = a.fmt === "time" ? dur : a.fmt === "kk" ? kk : fmt;
  return `${f(a.value)} / ${f(a.target)}`;
}
/* 0.35.4: níveis e grupos das conquistas (0.38.0: 💎 Diamante, 🎮 No jogo, 🤝 Comunidade e ❓ Secretas) */
const ACH_TIER = { bronze: ["🥉", "Bronze"], prata: ["🥈", "Prata"], ouro: ["🥇", "Ouro"], diamante: ["💎", "Diamante"] };
const ACH_GROUPS = [["hunt", "🏹 Caçadas"], ["party", "👥 Party"], ["boss", "👑 Bosses"], ["game", "🎮 No jogo"], ["progress", "📈 Progresso"],
  ["social", "🤝 Comunidade"], ["special", "🎉 Especiais"], ["secret", "❓ Secretas"]];
const ACH_LEAGUE_ORDER = ["bronze", "prata", "ouro", "diamante", "lenda"];
/** Uma entrada por conquista: os níveis da mesma conquista viram um cartão só, mostrando o próximo nível a buscar. */
function achChains(list) {
  const by = new Map();
  list.forEach((a) => { const k = a.chain || a.id; if (!by.has(k)) by.set(k, []); by.get(k).push(a); });
  return [...by.values()].map((tiers) => {
    const next = tiers.find((a) => !a.unlocked);
    return { show: next || tiers[tiers.length - 1], tiers, all: !next, some: tiers.some((a) => a.unlocked) };
  });
}
/** Início: criatura e boss do dia (boosted). Sem dado, não mostra nada. */
function boostedCard(b) {
  if (!b || (!b.creature && !b.boss)) return "";
  // 0.34.0: imagem oficial do tibia.com (endereço vem do TibiaData); sem ela, tenta a da wiki
  const one = (label, name, url) => name ? `<div style="display:flex;align-items:center;gap:8px;min-width:0">${creatureImg(name, url ? 48 : 32, url || undefined)}
    <span style="min-width:0"><span class="muted" style="font-size:12px;display:block">${label}</span>${creatureLink(name, `<b data-i18n-skip>${esc(name)}</b>`)}</span></div>` : "";
  return `<div class="card"><b>🔥 Boost de hoje</b>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-top:8px">
      ${one("Criatura", b.creature, b.creature_image)}${one("Boss", b.boss, b.boss_image)}</div>
    <div class="hint">Criatura boosted dá mais XP e loot; boss boosted, mais chance de loot. Vale até o próximo server save.</div>
    <div class="hint" style="margin-top:2px">${TN_CREDIT}</div></div>`;
}
/** Início: resumo de conquistas e a próxima mais perto de sair. Falha em silêncio (não atrapalha a tela). */
function achievementsFor(nick) {
  return api("GET", `/api/achievements/${encodeURIComponent(nick)}`).catch(() => null);
}
/** 0.38.0: temas extras do card (💎 Diamante e 🐉 Lenda) liberados pelas conquistas; ficam lembrados no aparelho. */
const ACH_REWARD_KEY = (n) => `artemis.achRewards.${nk(n || S.nick || "")}`;
function achRewardsSave(d) { try { localStorage.setItem(ACH_REWARD_KEY(d.name), JSON.stringify(d.rewards || [])); } catch {} }
function achRewards() { try { return new Set(JSON.parse(localStorage.getItem(ACH_REWARD_KEY()) || "[]")); } catch { return new Set(); } }
const leagueName = (lg) => `${lg.emoji} ${T(lg.label)}`;
function achHomeCard(d) {
  if (!d || !Array.isArray(d.achievements) || !d.achievements.length) return "";
  achRewardsSave(d);
  const s = d.season, m = d.missions || { items: [] };
  const next = m.items.filter((x) => !x.done).sort((a, b) => b.pct - a.pct)[0];
  const rank = s && s.pos ? tf("#{0} de {1}", s.pos, s.players) + (s.pos_world && s.world ? ` · ${tf("#{0} em {1}", s.pos_world, s.world)}` : "") : "";
  return `<div class="card ach-home" data-page-link="ach" role="button" tabindex="0">
    <div class="row"><b>🏆 ${esc(T("Conquistas"))}</b><span class="muted" data-i18n-skip>${s ? esc(`${leagueName(s.league)} · ${fmt(s.points)} ${T("pts")}`) : ""}</span></div>
    ${rank ? `<div class="muted" style="font-size:13px" data-i18n-skip>${esc(rank)}${s.next_gap ? ` · ${esc(tf("faltam {0} para passar {1}", fmt(s.next_gap), s.next_name))}` : ""}</div>` : ""}
    ${m.items.length ? `<div style="margin-top:8px"><span class="muted" style="font-size:13px">${esc(tf("🎯 Missões da semana: {0} de {1}", m.done, m.items.length))}</span>
      ${next ? `<div style="margin-top:4px"><b data-i18n-skip>${next.emoji} ${esc(missionText(next))}</b><div class="gbar"><div style="width:${next.pct}%"></div></div></div>` : `<div class="pos" style="margin-top:4px">${esc(T("Todas cumpridas nesta semana 🌟"))}</div>`}</div>` : ""}
    <div class="link" style="margin-top:6px">${esc(T("Ver conquistas, missões e ranking →"))}</div></div>`;
}

/* ---------- 0.38.0: 🏆 tela de conquistas: temporada, missões, conquistas, ranking e vitrine ---------- */
/** Texto da missão no idioma do site (o número entra no {0}). */
const MISSION_TEXT = {
  uploads: "Envie {0} hunts, sessões ou lutas de boss (10 min ou mais)", days: "Jogue e envie algo em {0} dias diferentes",
  party: "Faça {0} hunts em party (lootsplit enviado)", boss: "Mate {0} bosses", xph: "Faça uma sessão de 10 min ou mais com {0} XP/h",
  places: "Cace em {0} hunts diferentes", boosted: "Cace a criatura boosted no dia do boost", levels: "Ganhe {0} levels no Tibia",
  tibia_ach: "Ganhe {0} pontos de achievement no Tibia", pay: "Marque “Já paguei” em {0} transferências",
};
const missionText = (x) => tf(MISSION_TEXT[x.kind] || x.text, x.kind === "xph" ? kk(x.target) : fmt(x.target));
const AC = { tab: "missions", scope: "geral", season: "", filter: "all", data: null, rank: null };
const AC_TABS = [["missions", "🎯", "Missões"], ["all", "🏅", "Conquistas"], ["rank", "📊", "Ranking"], ["show", "🎖️", "Vitrine"]];
function achSeasonLabel(id) { return id ? tf("Temporada {0} de {1}", id.slice(-1), id.slice(0, 4)) : ""; }
function achHero(d) {
  const s = d.season, lg = s.league, nx = lg.next;
  const pct = nx ? Math.min(100, Math.round(((s.points - lg.min) * 100) / (nx.min - lg.min))) : 100;
  const b = s.breakdown || {};
  return `<div class="ach-hero lg-${lg.key}">
    <div class="row"><span class="muted" data-i18n-skip>${esc(achSeasonLabel(s.id))} · ${esc(s.days_left > 0 ? tf("faltam {0} dias", s.days_left) : T("último dia"))}</span>
      <button class="link" type="button" data-ach-card>🖼️ ${esc(T("Card"))}</button></div>
    <div class="ach-hero-main"><div class="ach-league" aria-hidden="true">${lg.emoji}</div>
      <div><div class="muted">${esc(T("Liga da temporada"))}</div><div class="ach-league-name">${esc(T(lg.label))}</div>
        <div class="ach-points" data-i18n-skip>${fmt(s.points)} <small>${esc(T("pts"))}</small></div></div></div>
    <div class="gbar"><div style="width:${pct}%"></div></div>
    <div class="hint" data-i18n-skip>${nx ? esc(tf("{0} pontos para a liga {1}", fmt(nx.min - s.points), `${nx.emoji} ${T(nx.label)}`)) : esc(T("Liga máxima 🐉"))}</div>
    <div class="ach-chips" data-i18n-skip>
      <span>🏅 ${esc(T("Conquistas"))} <b>${fmt(b.achievements || 0)}</b></span><span>🎯 ${esc(T("Missões"))} <b>${fmt(b.missions || 0)}</b></span>
      <span>🎮 ${esc(T("No jogo"))} <b>${fmt(b.game || 0)}</b></span><span>⭐ ${esc(T("Prestígio"))} <b>${fmt(d.prestige)}</b></span></div>
    ${s.pos ? `<div class="ach-rankline" data-i18n-skip>📊 ${esc(tf("#{0} de {1} no 4rt3mi5", s.pos, s.players))}${s.pos_world && s.world ? ` · ${esc(tf("#{0} de {1} em {2}", s.pos_world, s.players_world, s.world))}` : ""}
      ${s.next_gap ? `<div class="muted" style="font-size:13px">${esc(tf("Faltam {0} pontos para passar {1}.", fmt(s.next_gap), s.next_name))}</div>` : s.pos === 1 && s.points > 0 ? `<div class="pos" style="font-size:13px">${esc(T("Você lidera a temporada 👑"))}</div>` : ""}</div>`
      : d.private ? `<div class="hint">${esc(T("Este jogador não aparece no ranking."))}</div>`
      : d.verified === false ? `<div class="hint">${esc(T("Só personagens verificados entram no ranking. Verifique este em 👤 Meus personagens."))}</div>`
      : d.hidden ? `<div class="hint">${esc(T("Você saiu do ranking: seus pontos contam, mas não aparecem para os outros."))}</div>`
      : d.banned ? `<div class="hint">${esc(T("Este personagem não aparece no ranking."))}</div>`
      : `<div class="hint">${esc(T("Envie uma hunt, sessão ou boss para entrar no ranking da temporada."))}</div>`}</div>`;
}
function achTabs() {
  return `<div class="seg ach-tabs" role="tablist">${AC_TABS.map(([k, ic, l]) => `<button type="button" role="tab" data-ach-tab="${k}" aria-selected="${AC.tab === k}" class="${AC.tab === k ? "on" : ""}"><span aria-hidden="true">${ic}</span> ${esc(T(l))}</button>`).join("")}</div>`;
}
function achMissions(d) {
  const m = d.missions;
  if (!m || !m.items.length) return `<div class="card"><p class="muted">${esc(T("As missões aparecem depois do seu primeiro envio."))}</p></div>`;
  const ends = new Date(`${m.ends}T12:00:00Z`).toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", timeZone: "UTC" });
  return `<div class="card"><div class="row"><b>🎯 ${esc(T("Missões da semana"))}</b><span class="muted" data-i18n-skip>${m.done}/${m.items.length}</span></div>
    <div class="hint" data-i18n-skip>${esc(tf("Feitas para você, pelo seu histórico. Valem até {0}; na segunda chegam novas.", ends))}</div>
    ${m.items.map((x) => `<div class="ach-mission${x.done ? " done" : ""}"><div class="row"><b data-i18n-skip>${x.emoji} ${esc(missionText(x))}</b>
        <span class="${x.done ? "pos" : "muted"}" data-i18n-skip>${x.done ? "✔ +" + d.missionPoints : `+${d.missionPoints}`}</span></div>
      ${x.done ? "" : `<div class="gbar"><div style="width:${x.pct}%"></div></div><div class="hint" data-i18n-skip>${x.kind === "xph" ? `${kk(x.progress)} / ${kk(x.target)} XP/h` : `${fmt(x.progress)} / ${fmt(x.target)}`}</div>`}
      ${x.source === "game" ? `<div class="ach-src">🎮 ${esc(T("conferida no Tibia oficial (atualiza todo dia às 9h)"))}</div>` : ""}</div>`).join("")}
    <div class="ach-bonus${m.perfect ? " on" : ""}" data-i18n-skip>🌟 ${esc(m.perfect ? T("Semana impecável! Bônus garantido.") : T("Cumpra as 5 para ganhar o bônus de semana impecável"))} <b>+${d.perfectBonus}</b></div></div>
    <div class="card"><b>💡 ${esc(T("Como ganhar pontos na temporada"))}</b>
      <ul class="ach-how"><li>${esc(tf("Cada missão: +{0}; as 5 da semana: +{1} de bônus.", d.missionPoints, d.perfectBonus))}</li>
      <li>${esc(T("Cada conquista desbloqueada na temporada: 🥉 10 · 🥈 25 · 🥇 50 · 💎 100 · sem nível 15 · especiais 30 · secretas 40."))}</li>
      <li>${esc(T("No jogo (Tibia oficial): +3 por level e +1 por ponto de achievement ganho na temporada (até 300 cada). As conquistas 🎮 No jogo contam no Prestígio."))}</li>
      <li>${esc(T("Só contam envios de 10 minutos ou mais e sessões jogadas por você."))}</li></ul></div>`;
}
const achDate = (iso) => new Date(iso).toLocaleDateString("pt-BR");
function achCard(c) {
  const a = c.show, many = c.tiers.length > 1, got = c.tiers.filter((t) => t.unlocked).pop();
  const medals = many ? `<div class="ach-tiers">${c.tiers.map((t) => `<span class="${t.unlocked ? "on" : ""}" title="${esc(T(ACH_TIER[t.tier][1]))} · +${t.points}">${ACH_TIER[t.tier][0]}</span>`).join("")}</div>` : "";
  const rare = (got || a).rarity;
  return `<div class="ach ${c.all ? "on" : c.some ? "part" : "lock"}${a.secret && !a.unlocked ? " secret" : ""}"><div class="row"><div class="em">${a.emoji}</div>
      ${rare != null && (got || !a.secret) ? `<span class="ach-rare${rare <= 5 ? " hot" : ""}" title="${esc(T("Quantos jogadores do 4rt3mi5 têm"))}" data-i18n-skip>${rare <= 0 ? "0%" : rare < 1 ? "<1%" : `${Math.round(rare)}%`}</span>` : ""}</div>
    <b>${esc(T(a.title))}</b>
    ${many && !c.all ? `<span class="pill" style="margin:0">${ACH_TIER[a.tier][0]} <span>${esc(T(ACH_TIER[a.tier][1]))}</span></span>` : ""}
    <p>${esc(T(a.description))}</p>${medals}
    ${c.all ? `<div class="done-tag">${many ? "✔ Todos os níveis" : "✔ Desbloqueada"} · +${(got || a).points} ⭐</div>`
            : a.secret ? "" : `<div class="gbar"><div style="width:${a.pct}%"></div></div><div class="hint">${achProgress(a)} · +${a.points} ⭐</div>`}
    ${got && got.unlocked_at ? `<div class="ach-when" data-i18n-skip>${esc(tf("desde {0}", achDate(got.unlocked_at)))}${got.first ? ` · 🥇 ${esc(T("1º do site"))}` : ""}</div>` : ""}</div>`;
}
const AC_FILTERS = [["all", "Todas"], ["near", "Perto de sair"], ["got", "Desbloqueadas"], ["rare", "Raras"]];
function achList(d) {
  const keep = (c) => AC.filter === "all" || (AC.filter === "got" ? c.some : AC.filter === "near" ? !c.all && !c.show.secret && c.show.pct >= 50
    : (c.tiers.filter((t) => t.unlocked).pop() || {}).rarity != null && (c.tiers.filter((t) => t.unlocked).pop() || {}).rarity <= 10);
  const order = (c) => (c.all ? 0 : 1) * 1000 - (c.all ? 0 : c.show.pct);  // completas primeiro; depois as mais perto
  const groups = ACH_GROUPS.map(([g, label]) => {
    const cards = achChains(d.achievements.filter((a) => (a.group || "hunt") === g)).filter(keep).sort((x, y) => order(x) - order(y));
    if (!cards.length) return "";
    const got = d.achievements.filter((a) => (a.group || "hunt") === g && a.unlocked).length;
    const tot = d.achievements.filter((a) => (a.group || "hunt") === g).length;
    return `<h2 class="row"><span>${esc(T(label))}</span><span class="muted" style="text-transform:none; letter-spacing:0">${got}/${tot}</span></h2>
      <div class="ach-grid">${cards.map(achCard).join("")}</div>`;
  }).join("");
  return `${streakCard(d.streak)}
    <div class="seg ach-filter" role="group">${AC_FILTERS.map(([k, l]) => `<button type="button" data-ach-filter="${k}" class="${AC.filter === k ? "on" : ""}" aria-pressed="${AC.filter === k}">${esc(T(l))}</button>`).join("")}</div>
    <h2 data-i18n-skip>${esc(d.name)} · ${esc(tf("{0} de {1} conquistas", d.unlocked, d.total))} · ⭐ ${fmt(d.prestige)}</h2>
    ${groups || `<p class="muted">${esc(T("Nenhuma conquista neste filtro."))}</p>`}
    <div class="hint" style="margin-top:10px">${esc(T("As conquistas são do personagem (quem tem acesso ao app pode ver). A % mostra quantos jogadores do 4rt3mi5 têm cada uma. A sequência de dias é do seu código de acesso."))}</div>`;
}
const AC_SCOPES = [["geral", "🌐", "Geral"], ["mundo", "🗺️", "Meu mundo"], ["amigos", "⭐", "Amigos"], ["parties", "👥", "Parties"]];
function achRank(d) {
  const r = AC.rank;
  const head = `<div class="seg ach-scope" role="tablist">${AC_SCOPES.map(([k, ic, l]) => `<button type="button" data-ach-scope="${k}" class="${AC.scope === k ? "on" : ""}" aria-pressed="${AC.scope === k}"><span aria-hidden="true">${ic}</span> ${esc(T(l))}</button>`).join("")}</div>`;
  if (!r) return `${head}<div class="card"><p class="muted">${esc(T("Carregando…"))}</p></div>`;
  const seasons = `<label class="ach-season">${esc(T("Temporada"))} <select id="achSeason">${r.seasons.map((x) => `<option value="${x}"${x === r.season ? " selected" : ""} data-i18n-skip>${esc(achSeasonLabel(x))}</option>`).join("")}</select></label>`;
  let body;
  if (r.scope === "parties") {
    body = r.teams.length ? `<div class="ach-table">${r.teams.map((t) => `<div class="ach-row${t.mine ? " me" : ""}"><span class="ach-pos">${t.pos <= 3 ? ["🥇", "🥈", "🥉"][t.pos - 1] : `#${t.pos}`}</span>
        <span class="ach-nm"><b data-i18n-skip>${esc(t.name || T("Party de outra conta"))}</b><small class="muted" data-i18n-skip>${esc(t.top ? tf("{0} titulares · destaque: {1}", t.members, t.top) : tf("{0} titulares", t.members))}</small></span>
        <b class="ach-pts" data-i18n-skip>${fmt(t.points)}</b></div>`).join("")}</div>`
      : `<p class="muted">${esc(T("Nenhuma party registrada com 2 ou mais titulares no ranking. Monte a sua em 👥 Minhas parties."))}</p>`;
  } else {
    const row = (x, me) => `<div class="ach-row${me ? " me" : ""}"><span class="ach-pos">${x.pos <= 3 ? ["🥇", "🥈", "🥉"][x.pos - 1] : `#${x.pos}`}</span>
        <span class="ach-trend ${x.trend > 0 ? "up" : x.trend < 0 ? "down" : ""}" data-i18n-skip>${x.trend > 0 ? `▲${x.trend}` : x.trend < 0 ? `▼${-x.trend}` : ""}</span>
        <span class="ach-nm"><b data-i18n-skip>${x.league_emoji} ${esc(x.name)}</b><small class="muted" data-i18n-skip>${esc([x.title, x.world, x.level ? `lv ${x.level}` : ""].filter(Boolean).join(" · "))}${x.showcase.length ? ` · ${x.showcase.join("")}` : ""}</small></span>
        <b class="ach-pts" data-i18n-skip>${fmt(x.points)}</b></div>`;
    const meIn = r.me && r.rows.some((x) => x.pos === r.me.pos);
    body = r.rows.length ? `<div class="ach-table">${r.rows.map((x) => row(x, r.me && x.pos === r.me.pos)).join("")}</div>
        ${r.me && !meIn ? `<div class="ach-table" style="margin-top:6px">${row(r.me, true)}</div>` : ""}
        ${r.total > r.rows.length ? `<div class="hint">${esc(tf("Mostrando os {0} primeiros de {1}.", r.rows.length, r.total))}</div>` : ""}`
      : `<p class="muted">${esc(T(r.scope === "amigos" ? "Ninguém da sua VIP List no ranking ainda. Adicione amigos em ⭐ VIP List." : r.scope === "mundo" && !r.world ? "Não sei o mundo do seu personagem ainda: ele aparece depois da próxima atualização (todo dia às 9h)." : "Ninguém no ranking desta temporada ainda."))}</p>`;
  }
  const out = d.owner ? `<div class="hint" style="margin-top:10px">${esc(T(d.hidden ? "Você está fora do ranking." : "Só pontos e contagens aparecem no ranking, nunca valores em gp."))}
      <button class="link" type="button" data-ach-hide="${d.hidden ? 0 : 1}">${esc(T(d.hidden ? "Voltar ao ranking" : "Sair do ranking"))}</button></div>` : "";
  return `${head}${seasons}<div class="card">${body}</div>${out}`;
}
function achShow(d) {
  const got = d.achievements.filter((a) => a.unlocked);
  const sel = new Set(d.showcase.ids || []);
  const tr = (d.trophies || []).map((t) => `<div class="ach-trophy" data-i18n-skip>🏆 ${esc(tf("{0}º lugar", t.pos))} · ${esc(t.world || "4rt3mi5")} · ${esc(achSeasonLabel(t.season))} · ${fmt(t.points)} ${esc(T("pts"))}</div>`).join("");
  const rewards = new Set(d.rewards || []);
  const theme = (k, label, how) => `<div class="ach-theme${rewards.has(k) ? " on" : ""}"><b>${label}</b><small class="muted">${esc(T(rewards.has(k) ? "Liberado no card de compartilhar 🖼️" : how))}</small></div>`;
  const edit = d.owner ? `<div class="card"><b>🎖️ ${esc(T("Sua vitrine"))}</b>
      <div class="hint">${esc(T("Escolha até 3 conquistas e um título: eles aparecem ao lado do seu nome no ranking e no card."))}</div>
      <label class="muted" style="display:block; margin-top:8px">${esc(T("Título"))}
        <select id="achTitle"><option value="">—</option>${(d.titles || []).map((t) => `<option${t === d.showcase.title ? " selected" : ""} data-i18n-skip>${esc(t)}</option>`).join("")}</select></label>
      <div class="ach-pick">${got.length ? got.map((a) => `<button type="button" class="tagbtn${sel.has(a.id) ? " on" : ""}" data-ach-pick="${a.id}" aria-pressed="${sel.has(a.id)}">${a.emoji} <span>${esc(T(a.title))}</span>${a.tier ? ` ${ACH_TIER[a.tier][0]}` : ""}</button>`).join("")
        : `<p class="muted">${esc(T("Desbloqueie conquistas para montar a vitrine."))}</p>`}</div>
      <div class="err" id="achShowErr"></div></div>` : `<div class="card"><b>🎖️ ${esc(T("Vitrine"))}</b><div style="margin-top:6px" data-i18n-skip>${esc(d.showcase.title || "")} ${[...sel].map((i) => (d.achievements.find((a) => a.id === i) || {}).emoji || "").join(" ")}</div></div>`;
  return `${edit}
    <div class="card"><b>🏆 ${esc(T("Troféus"))}</b>${tr || `<p class="muted">${esc(T("Termine uma temporada entre os 3 primeiros do seu mundo (ou do 4rt3mi5) para ganhar um troféu que fica para sempre."))}</p>`}</div>
    <div class="card"><b>🎨 ${esc(T("Recompensas"))}</b><div class="ach-themes">${theme("diamante", esc(T("💎 Tema Diamante")), "Chegue à liga 💎 Diamante em uma temporada.")}${theme("lenda", esc(T("🐉 Tema Lenda")), "Chegue à liga 🐉 Lenda ou ganhe um troféu de temporada.")}</div></div>
    ${d.owner && S.acct ? `<div class="card" id="achInvite"><b>📣 ${esc(T("Convide amigos"))}</b><p class="muted">${esc(T("Carregando…"))}</p></div>` : ""}`;
}
function achPaintTab() {
  const d = AC.data, box = $("#achTabBody");
  if (!d || !box) return;
  box.style.minHeight = `${box.offsetHeight}px`;  // a aba nova, mais curta, não faz a tela subir
  box.innerHTML = AC.tab === "missions" ? achMissions(d) : AC.tab === "all" ? achList(d) : AC.tab === "rank" ? achRank(d) : achShow(d);
  if (AC.tab === "rank" && !AC.rank && !AC.rankLoading) achLoadRank();
  if (AC.tab === "show") achLoadInvite();
}
async function achLoadRank() {
  const seq = (AC.rankSeq = (AC.rankSeq || 0) + 1);
  AC.rankLoading = true;
  try {
    const r = await api("GET", `/api/achievements-ranking?scope=${AC.scope}&season=${encodeURIComponent(AC.season)}&nick=${encodeURIComponent(S.nick)}`);
    if (seq !== AC.rankSeq) return;
    AC.rank = r;
  } catch (err) {
    if (seq !== AC.rankSeq) return;
    // 0.38.0: com erro (até sessão vencida) fica uma lista vazia: nunca pede de novo em laço
    AC.rank = { scope: AC.scope, season: AC.season, seasons: (AC.rank && AC.rank.seasons) || [], rows: [], teams: [], total: 0 };
    if (err.status === 401) return;
  } finally { if (seq === AC.rankSeq) AC.rankLoading = false; }
  if (AC.tab === "rank" && S.page === "ach") achPaintTab();
}
async function achLoadInvite() {
  const box = $("#achInvite");
  if (!box) return;
  try {
    const r = await api("GET", "/api/invite");
    const link = `${location.origin}/?ref=${encodeURIComponent(r.code)}`;
    box.innerHTML = `<b>📣 ${esc(T("Convide amigos"))}</b>
      <p class="muted" style="margin:4px 0 8px">${esc(T("Mande o seu link. Quando o amigo criar a conta e enviar a primeira hunt ou boss, você avança no 📣 Recrutador."))}</p>
      <input type="text" readonly value="${esc(link)}" data-i18n-skip>
      <div class="row" style="margin-top:8px"><span class="muted" data-i18n-skip>${esc(tf("{0} criaram conta · {1} já enviaram", r.joined, r.active))}</span>
        <button class="copy" type="button" data-copy="${esc(link)}">📋 ${esc(T("Copiar link"))}</button></div>`;
  } catch { box.remove(); }
}
async function loadAch() {
  const el = $("#achBody");
  if (!Keep.active() || !el.firstElementChild) el.innerHTML = skeleton("list");
  let d;
  try { d = await api("GET", `/api/achievements/${encodeURIComponent(S.nick)}`); }
  catch (err) { el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  d.missionPoints = 20; d.perfectBonus = 40;  // os mesmos valores do servidor (achievements.py)
  AC.data = d; AC.rank = null;
  el.innerHTML = `${achHero(d)}${achTabs()}<div id="achTabBody"></div>`;
  achPaintTab();
  await diffAchievements(d);
}
document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-ach-tab],[data-ach-filter],[data-ach-scope],[data-ach-hide],[data-ach-pick],[data-ach-card]");
  if (!t || !AC.data) return;
  e.preventDefault();
  if (t.dataset.achTab) {
    AC.tab = t.dataset.achTab;
    document.querySelectorAll("[data-ach-tab]").forEach((b) => { const on = b.dataset.achTab === AC.tab; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); });
    return achPaintTab();
  }
  if (t.dataset.achFilter) { AC.filter = t.dataset.achFilter; return achPaintTab(); }
  if (t.dataset.achScope) {  // a lista atual fica até a nova chegar
    AC.scope = t.dataset.achScope;
    document.querySelectorAll("[data-ach-scope]").forEach((b) => { const on = b.dataset.achScope === AC.scope; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
    return achLoadRank();
  }
  if (t.dataset.achCard !== undefined) { try { shareImage(drawAchCard(AC.data), `4rt3mi5-conquistas-${nk(AC.data.name).replace(/\s+/g, "-")}.png`); } catch {} return; }
  if (t.dataset.achHide) {
    t.disabled = true;
    try {
      const r = await api("POST", `/api/achievements/${encodeURIComponent(AC.data.name)}/visibility`, { hidden: t.dataset.achHide === "1" });
      AC.data.hidden = r.hidden; t.disabled = false; achLoadRank();
    } catch (err) { t.disabled = false; if (err.status !== 401) alert(err.message); }
    return;
  }
  if (t.dataset.achPick) {
    const ids = new Set(AC.data.showcase.ids || []), id = t.dataset.achPick;
    if (ids.has(id)) ids.delete(id); else if (ids.size < 3) ids.add(id); else { $("#achShowErr").textContent = T("Escolha no máximo 3."); return; }
    return achSaveShowcase([...ids], AC.data.showcase.title);
  }
});
document.addEventListener("change", (e) => {
  if (e.target.id === "achSeason") { AC.season = e.target.value; achLoadRank(); }
  if (e.target.id === "achTitle" && AC.data) achSaveShowcase(AC.data.showcase.ids || [], e.target.value || null);
});
async function achSaveShowcase(ids, title) {
  const err = $("#achShowErr");
  if (err) err.textContent = "";
  try {
    AC.data.showcase = await api("POST", `/api/achievements/${encodeURIComponent(AC.data.name)}/showcase`, { ids, title });
    if (AC.tab === "show") achPaintTab();
  } catch (ex) { if (ex.status !== 401 && err) err.textContent = ex.message; }
}
/** 🖼️ card da temporada: liga, pontos, posição, vitrine e missões (vai pela mesma janela de Compartilhar/Copiar/Baixar). */
function drawAchCard(d) {
  const W = 1080, H = 1350, c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d"), F = "'Segoe UI', system-ui, sans-serif", s = d.season, lg = s.league;
  const pal = { bronze: "#d08a4c", prata: "#c9d2e3", ouro: "#f2c94c", diamante: "#8fe3ff", lenda: "#ff8a5c" }[lg.key] || "#f2c94c";
  const bg = g.createLinearGradient(0, 0, W, H); bg.addColorStop(0, "#0d1020"); bg.addColorStop(1, "#1b1740"); g.fillStyle = bg; g.fillRect(0, 0, W, H);
  g.fillStyle = "rgba(255,255,255,.04)"; g.beginPath(); g.arc(W / 2, 470, 330, 0, 7); g.fill();
  g.textAlign = "left"; g.fillStyle = "#f2c94c"; g.font = `800 46px ${F}`; g.fillText("4RT3MI5", 64, 100);
  g.fillStyle = "#c9cde0"; g.font = `500 30px ${F}`; g.textAlign = "right"; g.fillText(achSeasonLabel(s.id), W - 64, 100);
  g.textAlign = "center"; g.font = `200px ${F}`; g.fillText(lg.emoji, W / 2, 460);
  g.fillStyle = pal; g.font = `800 76px ${F}`; g.fillText(T(lg.label).toUpperCase(), W / 2, 580);
  g.fillStyle = "#fff"; g.font = `800 60px ${F}`; g.fillText(`${d.name}`.slice(0, 28), W / 2, 680);
  if (d.showcase && d.showcase.title) { g.fillStyle = "#c9cde0"; g.font = `500 32px ${F}`; g.fillText(d.showcase.title.slice(0, 40), W / 2, 730); }
  g.fillStyle = "#f2c94c"; g.font = `800 96px ${F}`; g.fillText(`${fmt(s.points)} ${T("pts")}`, W / 2, 860);
  g.fillStyle = "#c9cde0"; g.font = `600 34px ${F}`;
  if (s.pos) g.fillText(tf("#{0} de {1} no 4rt3mi5", s.pos, s.players) + (s.pos_world && s.world ? ` · ${tf("#{0} em {1}", s.pos_world, s.world)}` : ""), W / 2, 930);
  const icons = (d.showcase.ids || []).map((i) => (d.achievements.find((a) => a.id === i) || {}).emoji).filter(Boolean);
  if (icons.length) { g.font = `90px ${F}`; g.fillText(icons.join("  "), W / 2, 1070); }
  g.fillStyle = "#9aa0bd"; g.font = `500 32px ${F}`;
  g.fillText(`🏅 ${d.unlocked}/${d.total} · ⭐ ${fmt(d.prestige)} · 🎯 ${(d.missions || {}).done || 0}/${((d.missions || {}).items || []).length}`, W / 2, 1170);
  g.fillStyle = "#7d8396"; g.font = `500 28px ${F}`; g.fillText("artemishunt.com.br", W / 2, H - 52);
  g.textAlign = "left";
  return c;
}

/* ---------- card para compartilhar ---------- */
const SHARE = new Map();
let shareSeq = 0;
function shareButton(kind, obj) {
  const id = "s" + (++shareSeq);
  SHARE.set(id, { kind, obj });
  return `<button class="link" data-share="${id}" style="margin-top:10px">🖼️ Card para compartilhar</button>`;
}
function rr(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function fitFont(ctx, text, weight, max, maxW, family = "system-ui, Segoe UI, sans-serif") {
  let size = max;
  do { ctx.font = `${weight} ${size}px ${family}`; size -= 4; } while (ctx.measureText(text).width > maxW && size > 20);
}
const perHour = (v, secs) => (secs ? Math.round((v || 0) * 3600 / secs) : 0);
/** XP do meu personagem nesta hunt: só existe quando o Hunt Analyser dele foi juntado à hunt (fica guardado). */
function myHuntXp(h) {
  const list = (h.member_sessions || []).filter((s) => isMine(s.name) && (s.xp || s.raw_xp));
  return list.find((s) => nk(s.name) === nk(S.nick)) || list[0] || null;
}
/* ---------- 0.36.5: 🎨 card personalizável ----------
   O card é montado por filtros: cada pessoa escolhe o que aparece (tempo, XP, raw, lucro bruto/líquido, combate, loot,
   PT...), o formato (feed, quadrado, story) e o tema. O nome da hunt e a marca do 4rt3mi5 ficam sempre.
   As escolhas ficam guardadas neste aparelho, uma para cada tipo de card. */
const CARD_FMT = { feed: [1080, 1350], square: [1080, 1080], story: [1080, 1920] };
const CARD_THEME = {
  ouro: { a: "#f2c94c", a2: "#fff1c1", glow: "242,201,76", glow2: "124,140,255" },
  arcano: { a: "#b4a7ff", a2: "#f0ecff", glow: "150,130,255", glow2: "64,200,255" },
  gelo: { a: "#7fd6ff", a2: "#e6f8ff", glow: "90,190,255", glow2: "169,155,255" },
  esmeralda: { a: "#3ddc97", a2: "#dcffef", glow: "61,220,151", glow2: "242,201,76" },
  diamante: { a: "#8fe3ff", a2: "#f0fbff", glow: "120,220,255", glow2: "200,160,255" },  // 0.38.0: liga 💎 Diamante
  lenda: { a: "#ff8a5c", a2: "#ffe7d6", glow: "255,120,80", glow2: "242,201,76" },       // 0.38.0: liga 🐉 Lenda ou troféu
};
const CARD_NEG = "#ff7a6b", CARD_TXT = "#e9ecf2", CARD_MUTED = "#98a1b3", CARD_SOFT = "#c9cfdb";
const CARD_FONT = "system-ui, Segoe UI, sans-serif";
const signGp = (v) => `${v >= 0 ? "+" : "−"}${fmt(Math.abs(v || 0))} gp`;
const signKk = (v) => `${v < 0 ? "−" : ""}${kk(Math.abs(v || 0))}`;
const titleCase = (s) => String(s || "").replace(/(^|[\s-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

/* --- o que dá para escolher (g = grupo na tela; need = só aparece quando existe o dado; why = opção sem o dado) --- */
const XP_CH = [["both", "XP e Raw"], ["xp", "Só XP"], ["raw", "Só Raw"], ["off", "Esconder"]];
const PROFIT_CH = [["full", "Completo"], ["net", "Líquido"], ["gross", "Bruto"], ["off", "Esconder"]];
const TIME_CH = [["total", "Total"], ["active", "Sem pausa"], ["off", "Esconder"]];
const COUNT_CH = [["0", "Nenhum"], ["3", "3"], ["5", "5"]];
const noGearWhy = (cost) => (v) => (["full", "net"].includes(v) && !cost ? "Sem gasto invisível registrado: cadastre o set usado em ⚔️ Equipamentos." : "");
const CARD_LOOK = [
  { g: "🖼️ Visual", k: "fmt", label: "Formato", def: "feed", ch: [["feed", "Feed 4:5"], ["square", "Quadrado"], ["story", "Story 9:16"]] },
  { g: "🖼️ Visual", k: "theme", label: "Tema", def: "ouro", ch: [["ouro", "Ouro"], ["arcano", "Arcano"], ["gelo", "Gelo"], ["esmeralda", "Esmeralda"], ["diamante", "💎 Diamante"], ["lenda", "🐉 Lenda"]],
    why: () => { const got = typeof achRewards === "function" ? achRewards() : new Set(); return (c) => (c === "diamante" && !got.has("diamante") ? "💎 Diamante: chegue à liga Diamante nas 🏆 Conquistas."
      : c === "lenda" && !got.has("lenda") ? "🐉 Lenda: chegue à liga Lenda ou ganhe um troféu de temporada." : ""); } },
  { g: "🖼️ Visual", k: "date", label: "Data", def: true },
];
const CARD_OPTS = {
  solo: [
    { g: "📌 Destaque", k: "hero", label: "Número em destaque", def: "profit", ch: [["profit", "Lucro"], ["profith", "Lucro/h"], ["xp", "XP"], ["xph", "XP/h"]] },
    { g: "👤 Personagem", k: "name", label: "Nome do personagem", def: true },
    { g: "👤 Personagem", k: "set", label: "Set usado", def: false, need: (s) => !!(s.gear && s.gear.set_name) },
    { g: "⏱️ Tempo", k: "time", label: "Tempo", def: "total", ch: TIME_CH,
      why: (s) => (v) => (v === "active" && !(s.gear && s.gear.pause_minutes) ? "Sem pausa informada nesta sessão (ela entra junto com o set)." : "") },
    { g: "✨ Experiência", k: "xp", label: "Experiência", def: "both", ch: XP_CH },
    { g: "✨ Experiência", k: "xpRate", label: "Por hora", def: true },
    { g: "💰 Lucro", k: "profit", label: "Lucro", def: "full", ch: PROFIT_CH, why: (s) => noGearWhy((s.gear && s.gear.cost) || 0) },
    { g: "💰 Lucro", k: "profitRate", label: "Por hora", def: true },
    { g: "💰 Lucro", k: "lootSup", label: "Loot e supplies", def: false },
    { g: "💰 Lucro", k: "balance", label: "Balance do Tibia", def: false },
    { g: "⚔️ Combate", k: "combat", label: "Dano e cura", def: "rate", ch: [["rate", "Por hora"], ["total", "Total"], ["both", "Os dois"], ["off", "Esconder"]] },
    { g: "🎒 Loot", k: "items", label: "Itens que mais renderam", def: "3", ch: COUNT_CH, need: (s) => (s.loot || []).some((i) => i.value > 0) },
    { g: "🎒 Loot", k: "kills", label: "Mais mortos", def: "3", ch: COUNT_CH, need: (s) => (s.kills || []).length > 0 },
  ],
  hunt: [
    { g: "📌 Destaque", k: "hero", label: "Número em destaque", def: "each", ch: [["each", "Cada um"], ["mine", "Minha parte"], ["total", "Lucro da PT"], ["xp", "Meu XP"]],
      why: (h) => (v) => (v === "xp" && !myHuntXp(h) ? "Junte o seu Hunt Analyser a esta hunt para ter o seu XP." : v === "mine" && !cardMe(h) ? "Nenhum personagem seu nesta PT." : "") },
    { g: "👤 Personagem", k: "name", label: "Meu personagem em destaque", def: true, need: (h) => !!cardMe(h) },
    { g: "⏱️ Tempo", k: "time", label: "Tempo", def: "total", ch: TIME_CH,
      why: (h) => (v) => (v === "active" && !cardGear(h).pause_minutes ? "Sem pausa informada nesta hunt (informe em 📎 Complete a sua parte)." : "") },
    { g: "✨ Experiência", k: "xp", label: "Meu XP", def: "both", ch: XP_CH, need: (h) => !!myHuntXp(h) },
    { g: "✨ Experiência", k: "xpRate", label: "Por hora", def: true, need: (h) => !!myHuntXp(h) },
    { g: "💰 Lucro", k: "profit", label: "Minha parte", def: "full", ch: PROFIT_CH, need: (h) => !!cardMe(h), why: (h) => noGearWhy(cardGear(h).cost) },
    { g: "💰 Lucro", k: "profitRate", label: "Por hora", def: true },
    { g: "💰 Lucro", k: "each", label: "Quanto rendeu para cada um", def: true },
    { g: "💰 Lucro", k: "totals", label: "Loot, supplies e balance da PT", def: false },
    { g: "👥 PT", k: "players", label: "Tamanho da PT", def: true },
    { g: "👥 PT", k: "members", label: "Quem fez o quê", def: "5", ch: [["0", "Esconder"], ["3", "3"], ["5", "5"], ["10", "Todos"]] },
    { g: "👥 PT", k: "mDmg", label: "Dano", def: true, need: (h) => (h.players || []).some((p) => p.damage > 0) },  // sem dano no lootsplit: "0%" não diz nada
    { g: "👥 PT", k: "mHeal", label: "Cura", def: true, need: (h) => (h.players || []).some((p) => p.healing > 0) },
    { g: "👥 PT", k: "mBal", label: "Balance", def: true },
    { g: "👥 PT", k: "mXph", label: "XP/h de cada um", def: true, need: (h) => (h.member_sessions || []).some((s) => s.xp) },
    { g: "👥 PT", k: "mProfit", label: "Lucro de cada um", def: false },
    { g: "👥 PT", k: "transfers", label: "Quem paga a quem", def: false, need: (h) => (h.transfers || []).length > 0 },
  ],
  subs: [
    { g: "📌 Destaque", k: "hero", label: "Número em destaque", def: "profit", ch: [["profit", "Lucro da conta"], ["xp", "XP da conta"]],
      why: (d) => (v) => (v === "xp" && !d.account.xp ? "Ninguém da conta juntou o Hunt Analyser no período." : "") },
    { g: "⏱️ Tempo", k: "time", label: "Horas", def: true },
    { g: "✨ Experiência", k: "xp", label: "Experiência", def: "both", ch: XP_CH },
    { g: "✨ Experiência", k: "xpRate", label: "Por hora", def: true },
    { g: "💰 Lucro", k: "profit", label: "Lucro", def: true },
    { g: "💰 Lucro", k: "profitRate", label: "Por hora", def: true },
    { g: "👥 Personagens", k: "chars", label: "Personagens", def: "4", ch: [["0", "Esconder"], ["2", "2"], ["4", "4"], ["10", "Todos"]] },
    { g: "👥 Personagens", k: "replaced", label: "No lugar de quem", def: true },
  ],
};
/** Meu personagem nesta PT (o ativo, se estiver nela). */
const cardMe = (h) => {
  const mine = (h.players || []).filter((p) => isMine(p.name));
  return (mine.find((p) => nk(p.name) === nk(S.nick)) || mine[0] || {}).name || null;
};
/** Gasto invisível (imbuements) do meu personagem nesta hunt. */
const cardGear = (h) => {
  const me = cardMe(h);
  return (h.my_gear || []).find((g) => me && nk(g.name) === nk(me)) || { cost: 0, pause_minutes: 0 };
};

/* --- escolhas: guardadas por tipo de card; a opção sem dado (ex.: "sem pausa" sem pausa informada) cai na próxima --- */
const CS = { kind: null, obj: null, pref: {}, seq: 0, paintSeq: 0, blob: null, blobSeq: 0, blobPromise: null, blobTimer: 0, hist: false, skipPop: false, wantHist: false };
const cardPrefKey = (kind) => `4rt3mi5.card.${kind}`;
function cardPrefLoad(kind) {
  try {
    const v = JSON.parse(localStorage.getItem(cardPrefKey(kind)) || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};  // salvo estragado: começa do padrão
  } catch { return {}; }
}
function cardPrefSave() { try { localStorage.setItem(cardPrefKey(CS.kind), JSON.stringify(CS.pref)); } catch {} }
const cardOptList = (kind) => [...CARD_LOOK, ...CARD_OPTS[kind]];
function cardResolve(kind, obj, pref) {
  const o = {};
  for (const opt of cardOptList(kind)) {
    let v = Object.prototype.hasOwnProperty.call(pref, opt.k) ? pref[opt.k] : opt.def;
    if (opt.need && !opt.need(obj)) v = opt.ch ? (opt.ch.find(([c]) => c === "off" || c === "0") || opt.ch[0])[0] : false;
    else if (opt.ch) {
      const why = opt.why ? opt.why(obj) : () => "";
      if (!opt.ch.some(([c]) => c === v)) v = opt.def;  // valor que não existe (salvo antigo ou estragado): o padrão
      if (why(v)) v = (opt.ch.find(([c]) => !why(c)) || opt.ch[0])[0];
    } else if (typeof v !== "boolean") v = opt.def;
    o[opt.k] = v;
  }
  return o;
}

/* --- blocos de números --- */
function cardXpTiles(xp, raw, secs, o, skip) {
  if (o.xp === "off") return [];
  const t = [];
  if (o.xp !== "raw") t.push(["XP", kk(xp), "a"]);
  if (o.xp !== "xp") t.push(["Raw XP", kk(raw)]);
  if (o.xpRate) {
    if (o.xp !== "raw") t.push(["XP/h", kk(perHour(xp, secs)), "a"]);
    if (o.xp !== "xp") t.push(["Raw XP/h", kk(perHour(raw, secs))]);
  }
  return t.filter(([l]) => !skip.has(l));
}
function cardProfitTiles(gross, cost, secs, o, skip) {
  if (o.profit === "off" || o.profit === false) return [];
  const net = gross - cost, t = [];
  const tone = (v, hi) => (v < 0 ? "neg" : hi ? "a" : "");
  if (o.profit === "full") t.push(["Lucro bruto", signKk(gross), tone(gross)], ["Gasto invisível", `−${kk(cost)}`, "neg"], ["Lucro líquido", signKk(net), tone(net, true)]);
  else if (o.profit === "net") t.push(["Lucro líquido", signKk(net), tone(net, true)]);
  else t.push(["Lucro bruto", signKk(gross), tone(gross, true)]);
  if (o.profitRate) {
    const v = o.profit === "gross" ? gross : net;
    t.push([o.profit === "gross" ? "Lucro bruto/h" : "Lucro líquido/h", signKk(perHour(v, secs)), tone(v)]);
  }
  return t.filter(([l]) => !skip.has(l));
}
/** Número em destaque: o escolhido, ou o que sobrar quando aquele foi escondido. Devolve o que não deve repetir. */
function cardHero(o, v) {
  let hero = o.hero;
  const profitOff = o.profit === "off" || o.profit === false, xpOff = o.xp === "off";
  if (["profit", "profith", "mine"].includes(hero) && profitOff) hero = xpOff ? "time" : "xp";
  if (["xp", "xph"].includes(hero) && (xpOff || !v.xpOk)) hero = profitOff ? "time" : "profit";
  const raw = o.xp === "raw", xl = raw ? "Raw XP" : "XP", xv = raw ? v.raw : v.xp;
  const pl = o.profit === "gross" ? "Lucro bruto" : "Lucro líquido", pv = o.profit === "gross" ? v.gross : v.gross - v.cost;
  const skip = new Set();
  if (hero === "profit" || hero === "profith") {
    const rate = perHour(pv, v.secs);
    skip.add(pl).add(`${pl}/h`);
    return { skip, hero: hero === "profit"
      ? { label: v.profitLabel || pl, value: signGp(pv), pos: pv >= 0, sub: o.profitRate ? `${signKk(rate)} gp/h` : "" }
      : { label: tf("{0} por hora", T(v.profitLabel || pl)), value: `${signKk(rate)} gp/h`, pos: rate >= 0, sub: tf("{0} no total", signGp(pv)) } };
  }
  if (hero === "xp" || hero === "xph") {
    const rate = perHour(xv, v.secs);
    skip.add(xl).add(`${xl}/h`);
    return { skip, hero: hero === "xp"
      ? { label: v.xpLabel || xl, value: `${fmt(xv)} ${raw ? "raw XP" : "XP"}`, pos: true, sub: o.xpRate ? `${kk(rate)} ${xl}/h` : "" }
      : { label: tf("{0} por hora", xl), value: `${kk(rate)} ${xl}/h`, pos: true, sub: tf("{0} no total", `${kk(xv)} ${xl}`) } };
  }
  skip.add("Tempo").add("Tempo sem pausa");
  if (o.time === "off" || o.time === false) return { skip, hero: null };  // tudo escondido: o card fica sem destaque
  return { skip, hero: { label: "Tempo de hunt", value: dur(v.secs), pos: true, sub: "" } };
}
const cardTimeTile = (o, secs, skip) => (o.time === "off" || o.time === false ? [] :
  [[o.time === "active" ? "Tempo sem pausa" : "Tempo", dur(secs)]].filter(([l]) => !skip.has(l)));

/* --- os três cards --- */
function cardSolo(s, o) {
  const pause = (s.gear && s.gear.pause_minutes) || 0;
  const secs = o.time === "active" ? Math.max(60, s.duration_seconds - pause * 60) : s.duration_seconds;
  const cost = (s.gear && s.gear.cost) || 0, gross = s.net_profit || 0;
  const { hero, skip } = cardHero(o, { secs, gross, cost, xp: s.xp, raw: s.raw_xp, xpOk: true });
  const money = cardProfitTiles(gross, cost, secs, o, skip);
  if (o.lootSup) money.push(["Loot (NPC)", kk(s.loot_value)], ["Supplies", `−${kk(s.supplies)}`, "neg"]);
  if (o.balance) money.push(["Balance do Tibia", signKk(s.balance), s.balance < 0 ? "neg" : ""]);
  const fight = cardTimeTile(o, secs, skip);
  if (o.combat === "total" || o.combat === "both") fight.push(["Damage", kk(s.damage)], ["Healing", kk(s.healing)]);
  if (o.combat === "rate" || o.combat === "both") fight.push(["Damage/h", kk(s.damage_h)], ["Healing/h", kk(s.healing_h)]);
  const items = (s.loot || []).filter((i) => i.value > 0).slice(0, +o.items), topV = Math.max(1, ...items.map((i) => i.value));
  const kills = (s.kills || []).slice(0, +o.kills), topK = Math.max(1, ...kills.map((k) => k.count));
  const who = s.name || S.nick, voc = S.voc[nk(who)];  // a sessão é do personagem dela (não do que está ativo)
  return {
    kicker: "HUNT SESSION", when: o.date ? new Date(s.started_at).toLocaleDateString("pt-BR") : "",
    title: s.place ? s.place.name : T("Hunt sem local"),
    sub: [o.name ? who : null, o.name && s.level ? tf("Level {0}", s.level) : null, o.name && voc ? T(voc) : null,
          o.set && s.gear ? `⚔️ ${s.gear.set_name}` : null].filter(Boolean),
    hero,
    blocks: [
      { title: "Experiência", tiles: cardXpTiles(s.xp, s.raw_xp, secs, o, skip) },
      { title: "Lucro", tiles: money },
      { title: "Sessão", tiles: fight },
      { title: "Itens que mais renderam", rows: items.map((i) => ({ name: `${fmt(i.count)}x ${(S.prices[i.key] || {}).name || i.key}`, right: `${kk(i.value)} gp`, bar: i.value / topV })) },
      { title: "Mais mortos", rows: kills.map((k) => ({ name: titleCase(k.key), right: `${fmt(k.count)}x`, bar: k.count / topK, alt: true })) },
    ],
  };
}
function cardHunt(h, o) {
  const me = cardMe(h), g = cardGear(h), mx = myHuntXp(h);
  const secs = o.time === "active" ? Math.max(60, h.duration_seconds - (g.pause_minutes || 0) * 60) : h.duration_seconds;
  // quem dividiu a vaga (substituto) fica com a parte da vaga, não com o 0 da linha dele
  const meP = me && h.players.find((p) => nk(p.name) === nk(me));
  const slotP = meP && meP.merged_into ? h.players.find((p) => nk(p.name) === nk(meP.merged_into)) : null;
  const mine = !me ? h.profit_each : slotP ? (slotP.profit != null ? slotP.profit : h.profit_each) : view(h, me).profit;
  const total = (h.players || []).reduce((a, p) => a + (p.balance || 0), 0);
  let hv;
  if (o.hero === "each" || o.hero === "total") {  // números da PT: não dependem do filtro "Minha parte"
    const v = o.hero === "each" ? h.profit_each : total, rate = o.hero === "each" ? h.profit_each_per_hour : perHour(total, h.duration_seconds);
    hv = { skip: new Set(o.hero === "each" ? ["Cada um", "Cada um/h"] : []),
           hero: { label: o.hero === "each" ? "Rendeu para cada um" : "Lucro da PT", value: signGp(v), pos: v >= 0, sub: o.profitRate ? `${signKk(rate)} gp/h` : "" } };
  } else {
    const o2 = o.hero === "mine" ? { ...o, hero: "profit" } : o;
    hv = cardHero(o2, { secs, gross: mine, cost: g.cost || 0, xp: mx ? mx.xp : 0, raw: mx ? mx.raw_xp : 0, xpOk: !!mx,
                        profitLabel: o.profit === "gross" ? "Minha parte (bruto)" : "Minha parte (líquido)",
                        xpLabel: mx ? tf("XP de {0}", mx.name) : "" });
  }
  const { hero, skip } = hv;
  // sem regra especial e sem gasto invisível, "minha parte" é o mesmo número de "cada um": aparece uma vez só
  const same = me && mine === h.profit_each && !g.cost;
  if (same && o.hero === "mine") skip.add("Cada um").add("Cada um/h");
  const money = me && !(same && (o.hero === "each" || o.each)) ? cardProfitTiles(mine, g.cost || 0, secs, o, skip) : [];
  const pt = cardTimeTile(o, secs, skip);
  if (o.each) {
    if (!skip.has("Cada um")) pt.push(["Cada um", signKk(h.profit_each), h.profit_each < 0 ? "neg" : ""]);
    if (o.profitRate && !skip.has("Cada um/h")) pt.push(["Cada um/h", signKk(h.profit_each_per_hour)]);
  }
  if (o.totals) pt.push(["Loot da PT", kk(h.loot)], ["Supplies da PT", `−${kk(h.supplies)}`, "neg"], ["Balance da PT", signKk(total), total < 0 ? "neg" : ""]);
  const xpOf = new Map((h.member_sessions || []).map((s) => [nk(s.name), s]));
  const dmgT = (h.players || []).reduce((a, p) => a + Math.max(0, p.damage || 0), 0) || 1;
  const healT = (h.players || []).reduce((a, p) => a + Math.max(0, p.healing || 0), 0) || 1;
  const members = [...(h.players || [])].sort((a, b) => (b.damage || 0) - (a.damage || 0)).slice(0, +o.members).map((p) => {
    const dmg = Math.round((Math.max(0, p.damage || 0) / dmgT) * 100), heal = Math.round((Math.max(0, p.healing || 0) / healT) * 100);
    const s = xpOf.get(nk(p.name)), parts = [];
    if (o.mProfit && !p.merged_into) parts.push(tf("lucro {0}", signKk(p.profit != null ? p.profit : h.profit_each)));  // vaga dividida: o lucro está no outro
    if (o.mDmg) parts.push(tf("{0}% do dano", dmg));
    if (o.mHeal) parts.push(tf("cura {0}%", heal));
    if (o.mBal) parts.push(`balance ${signKk(p.balance)}`);
    if (o.mXph && s && s.xp) parts.push(tf("XP/h {0}", kk(perHour(s.xp, s.duration_seconds))));
    if (p.merged_into) parts.push(tf("🔁 no lugar de {0}", p.merged_into));
    else if (S.voc[nk(p.name)]) parts.push(T(S.voc[nk(p.name)]));
    return { name: p.name + (p.is_leader ? " 👑" : ""), mine: o.name && me && nk(p.name) === nk(me),
             dot: VOC_HEX[vocKey(S.voc[nk(p.name)])], right: parts.shift() || "", sub: parts.join(" · "),
             bar: o.mDmg ? dmg / 100 : o.mHeal ? heal / 100 : null };
  });
  const pays = o.transfers ? h.transfers.map((t) => ({ name: `${t.payer} → ${t.receiver}`, right: `${kk(t.amount)} gp`, sub: t.paid_at ? T("✔ pago") : "" })) : [];
  return {
    kicker: h.kind === "boss" ? "PARTY BOSSES" : "PARTY HUNT", when: o.date ? new Date(h.started_at).toLocaleDateString("pt-BR") : "",
    title: h.place ? h.place.name : T(h.kind === "boss" ? "Lootsplit de bosses" : "Party hunt"),
    sub: [o.name && me ? me : null, o.players ? tf("PT de {0}", h.players_count) : null].filter(Boolean),
    hero,
    blocks: [
      { title: me ? "Minha parte" : "Lucro", tiles: money },
      { title: mx ? tf("XP de {0}", mx.name) : "Experiência", tiles: mx ? cardXpTiles(mx.xp, mx.raw_xp, o.time === "active" ? secs : mx.duration_seconds || secs, o, skip) : [] },
      { title: "A PT", tiles: pt },
      { title: "Quem fez o quê", rows: members, more: Math.max(0, h.players.length - members.length) * (+o.members > 0) },
      { title: "Quem paga a quem", rows: pays },
    ],
  };
}
function cardSubs(d, o) {
  const a = d.account;
  const heroXp = (o.hero === "xp" || !o.profit) && !!a.xp && o.xp !== "off";  // sem lucro no card, o XP vira o destaque
  const raw = o.xp === "raw";
  const hero = !heroXp && !o.profit ? null : heroXp
    ? { label: "XP da conta", value: `${fmt(raw ? a.raw_xp : a.xp)} ${raw ? "raw XP" : "XP"}`, pos: true, sub: o.xpRate && a.xp_h != null ? `${kk(raw ? a.raw_h : a.xp_h)} ${raw ? "Raw XP" : "XP"}/h` : "" }
    : { label: "Conta · main + substitutos", value: signGp(a.gross), pos: a.gross >= 0, sub: o.profitRate && a.gp_h != null ? `${signKk(a.gp_h)} gp/h` : "" };
  const conta = [];
  if (o.time) conta.push(["Horas", dur(a.seconds)]);
  conta.push(["Hunts", fmt(a.hunts)]);
  if (heroXp && o.profit) conta.push(["Lucro", signKk(a.gross), a.gross < 0 ? "neg" : "a"]);
  // o que já está no destaque não repete (com XP no destaque, o raw ainda aparece aqui)
  const xpSkip = new Set(heroXp ? (raw ? ["Raw XP", "Raw XP/h"] : ["XP", "XP/h"]) : []);
  if (a.xp) conta.push(...cardXpTiles(a.xp, a.raw_xp, a.session_seconds, { ...o, xpRate: o.xpRate && a.xp_h != null }, xpSkip));
  const chars = [{ ...d.main_stats, main: true }, ...d.subs.map((s) => ({ ...s, main: false }))];
  const most = Math.max(1, ...chars.map((r) => Math.abs(r.gross)));
  const rows = chars.slice(0, +o.chars).map((r) => {
    const parts = [];
    if (o.time) parts.push(dur(r.seconds));
    if (o.xp !== "off" && r.xp) { if (o.xp !== "raw") parts.push(tf("{0} XP", kk(r.xp))); if (o.xp !== "xp" && r.raw_xp) parts.push(tf("raw {0}", kk(r.raw_xp))); }
    const rh = o.xp === "raw" ? r.raw_h : r.xp_h;  // "só Raw": o por hora também é o raw
    if (o.xpRate && o.xp !== "off" && rh != null) parts.push(`${kk(rh)} ${o.xp === "raw" ? "Raw XP" : "XP"}/h`);
    if (o.profit && o.profitRate && r.gp_h != null) parts.push(tf("{0} gp/h", kk(r.gp_h)));
    parts.push(r.main ? T("personagem principal") : msReplLine(r));
    return { name: `${r.main ? "⭐" : "🔁"} ${r.name}`, right: o.profit ? `${signKk(r.gross)} gp` : huntsN(r.hunts),
             bar: o.profit ? Math.abs(r.gross) / most : null, sub: parts.filter(Boolean).join(" · "), mine: r.main, alt: !r.main };
  });
  const repl = o.replaced ? d.subs.flatMap((s) => (s.replaced || []).filter((r) => r.name).map((r) => ({
    name: `${s.name} → ${r.name}`, right: o.profit ? `${kk(r.gross)} gp` : huntsN(r.hunts),
    sub: [huntsN(r.hunts), o.time ? dur(r.seconds) : null, o.xp !== "off" && r.xp ? tf("{0} XP", kk(r.xp)) : null].filter(Boolean).join(" · ") }))) : [];
  return {
    kicker: "SUBSTITUTOS", when: o.date ? msPeriod(d.days) : "", title: tf("Conta de {0}", d.main_stats.name), sub: [], hero,
    blocks: [
      { title: "A conta", tiles: conta },
      { title: "Cada personagem", rows, more: Math.max(0, chars.length - rows.length) * (+o.chars > 0) },
      { title: "No lugar de quem", rows: repl },
      a.shared && o.profit ? { note: "Quando dois personagens da conta dividem a vaga, o lucro entra uma vez só no total." } : {},
    ],
  };
}

/* --- desenho: fundo, marca, título, destaque, blocos que se ajustam ao espaço e o rodapé com o site --- */
/** Escreve sem sair do espaço: diminui a letra e, se nem assim couber, corta com "…". */
function cardText(ctx, text, weight, max, maxW) {
  let t = String(text);
  fitFont(ctx, t, weight, max, maxW);
  if (ctx.measureText(t).width <= maxW) return t;
  while (t.length > 1 && ctx.measureText(t + "…").width > maxW) t = t.slice(0, -1);
  return t.trimEnd() + "…";
}
/** Quebra um texto em linhas que cabem na largura (com a letra já escolhida). */
function cardWrap(ctx, text, maxW) {
  const lines = [];
  let cur = "";
  for (const w of String(text).split(" ")) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && ctx.measureText(next).width > maxW) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}
function cardSpaced(ctx, px) { if ("letterSpacing" in ctx) ctx.letterSpacing = `${px}px`; }
function cardDraw(ctx, W, H, spec, th) {
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#0a0c11"; ctx.fillRect(0, 0, W, H);
  let g = ctx.createRadialGradient(W * 0.28, 170, 0, W * 0.28, 170, 1050);
  g.addColorStop(0, `rgba(${th.glow},0.22)`); g.addColorStop(1, `rgba(${th.glow},0)`); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  g = ctx.createRadialGradient(W, H, 0, W, H, 900);
  g.addColorStop(0, `rgba(${th.glow2},0.14)`); g.addColorStop(1, `rgba(${th.glow2},0)`); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "rgba(255,255,255,0.022)"; ctx.lineWidth = 2;  // trama diagonal
  for (let x = -H; x < W; x += 44) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + H, H); ctx.stroke(); }
  ctx.save(); ctx.translate(W - 140, H - 280); ctx.rotate(0.3); ctx.strokeStyle = `rgba(${th.glow},0.08)`; ctx.lineWidth = 3;  // runa
  for (const r of [300, 262, 180]) { ctx.beginPath(); ctx.arc(0, 0, r, 0, 6.283); ctx.stroke(); }
  for (let i = 0; i < 24; i++) { const a = (i / 24) * 6.283; ctx.beginPath(); ctx.moveTo(Math.cos(a) * 268, Math.sin(a) * 268); ctx.lineTo(Math.cos(a) * 294, Math.sin(a) * 294); ctx.stroke(); }
  ctx.restore();
  g = ctx.createLinearGradient(0, 0, W, H);  // moldura
  g.addColorStop(0, `rgba(${th.glow},0.6)`); g.addColorStop(0.5, `rgba(${th.glow},0.06)`); g.addColorStop(1, `rgba(${th.glow2},0.5)`);
  ctx.strokeStyle = g; ctx.lineWidth = 3; rr(ctx, 36, 36, W - 72, H - 72, 40); ctx.stroke();
  ctx.fillStyle = th.a; ctx.fillRect(36, 120, 6, 70); ctx.fillRect(W - 42, H - 190, 6, 70);
  // marca (sempre)
  ctx.font = "800 64px Cinzel, Georgia, serif"; cardSpaced(ctx, 6);
  g = ctx.createLinearGradient(0, 100, 0, 160); g.addColorStop(0, th.a2); g.addColorStop(1, th.a);
  ctx.fillStyle = g; ctx.textAlign = "left"; ctx.fillText("4rt3mi5", 84, 158);
  ctx.font = `700 24px ${CARD_FONT}`; cardSpaced(ctx, 5); ctx.fillStyle = th.a; ctx.textAlign = "right"; ctx.fillText(T(spec.kicker), W - 84, 118);
  if (spec.when) { cardSpaced(ctx, 1); ctx.fillStyle = CARD_MUTED; ctx.fillText(cardText(ctx, spec.when, 500, 24, 420), W - 84, 156); }
  cardSpaced(ctx, 0);
  // título (o nome da hunt fica sempre) e a linha de baixo
  const L = H < 1200 ? { t: 236, s: 278, hl: 336, hv: 432, hs: 474, ln: 500 } : { t: 252, s: 298, hl: 368, hv: 472, hs: 518, ln: 550 };
  ctx.textAlign = "left"; ctx.fillStyle = "#ffffff"; ctx.fillText(cardText(ctx, spec.title, 800, 66, W - 168), 84, L.t);
  const sub = spec.sub.join(" · ");
  if (sub) { ctx.fillStyle = CARD_SOFT; ctx.fillText(cardText(ctx, sub, 500, 30, W - 168), 84, L.s); }
  // número em destaque
  const hr = spec.hero;
  if (hr) {
    cardSpaced(ctx, 4); ctx.fillStyle = CARD_MUTED; ctx.fillText(cardText(ctx, T(hr.label).toUpperCase(), 600, 26, W - 168 - 60), 84, L.hl); cardSpaced(ctx, 0);
    const value = cardText(ctx, hr.value, 800, H < 1200 ? 112 : 128, W - 168);
    g = ctx.createLinearGradient(0, L.hv - 110, 0, L.hv);
    if (hr.pos) { g.addColorStop(0, th.a2); g.addColorStop(1, th.a); } else { g.addColorStop(0, "#ffd0c8"); g.addColorStop(1, CARD_NEG); }
    ctx.shadowColor = `rgba(${hr.pos ? th.glow : "255,122,107"},0.45)`; ctx.shadowBlur = 36;
    ctx.fillStyle = g; ctx.fillText(value, 84, L.hv); ctx.shadowBlur = 0; ctx.shadowColor = "transparent";
    if (hr.sub) { ctx.fillStyle = CARD_SOFT; ctx.fillText(cardText(ctx, hr.sub, 500, 30, W - 168), 84, L.hs); }
  } else L.ln = (sub ? L.s : L.t) + 34;
  g = ctx.createLinearGradient(84, 0, W - 84, 0); g.addColorStop(0, th.a); g.addColorStop(1, `rgba(${th.glow},0)`);
  ctx.fillStyle = g; ctx.fillRect(84, L.ln, W - 168, 2);
  // blocos: diminuem um pouco, depois perdem linhas das listas e, por último, o bloco do fim, até caber
  const blocks = spec.blocks.filter((b) => (b.tiles && b.tiles.length) || (b.rows && b.rows.length) || b.note);
  ctx.font = `500 24px ${CARD_FONT}`;
  blocks.forEach((b) => { if (b.note) b.lines = cardWrap(ctx, T(b.note), W - 168); });
  const cut = new Set();  // o que não coube (a tela avisa)
  const top = L.ln + 36, bottom = H - 148, avail = bottom - top;
  const cols = (n) => (n <= 3 ? n : n === 4 ? 2 : 3);
  const rowH = (b, s) => (48 + (b.rows.some((r) => r.bar != null) ? 18 : 0) + (b.rows.some((r) => r.sub) ? 30 : 0) + 8) * s;
  const twoCol = (b) => b.rows && b.rows.length > 1 && !b.rows.some((r) => r.sub || r.dot);  // listas curtas: duas colunas
 const bh = (b, s) => (b.note ? (b.lines.length * 32 + 8) * s : 40 * s + (b.tiles ? Math.ceil(b.tiles.length / cols(b.tiles.length)) * 114 * s - 14 * s
    : Math.ceil(b.rows.length / (twoCol(b) ? 2 : 1)) * rowH(b, s)));
  let s = 1;
  const need = () => blocks.reduce((a, b) => a + bh(b, s), 0) + Math.max(0, blocks.length - 1) * 30 * s;
  if (need() > avail) s = Math.max(0.86, avail / need());  // menor que isso fica difícil de ler no celular
  for (;;) {
    if (need() <= avail) break;
    const big = blocks.filter((b) => b.rows && b.rows.length > 1).sort((x, y) => y.rows.length - x.rows.length)[0];
    if (!big) break;
    big.rows = big.rows.slice(0, -1); big.more = (big.more || 0) + 1; cut.add(big.title);
  }
  while (need() > avail && blocks.length > 1) cut.add(blocks.pop().title || "");
  const gap = 30 * s + (blocks.length > 1 ? Math.min(70, Math.max(0, avail - need()) / (blocks.length - 1)) : 0);
  let y = top + (blocks.length > 1 ? 0 : Math.min(60, Math.max(0, avail - need()) / 3));
  for (const b of blocks) { cardBlock(ctx, W, b, y, s, th, cols, rowH, twoCol(b)); y += bh(b, s) + gap; }
  // rodapé: de onde vêm os dados (sempre)
  g = ctx.createLinearGradient(84, 0, W - 84, 0); g.addColorStop(0, `rgba(${th.glow},0)`); g.addColorStop(0.5, `rgba(${th.glow},0.5)`); g.addColorStop(1, `rgba(${th.glow},0)`);
  ctx.fillStyle = g; ctx.fillRect(84, H - 118, W - 168, 2);
  ctx.textAlign = "center"; ctx.font = `600 26px ${CARD_FONT}`; ctx.fillStyle = CARD_SOFT;
  ctx.fillText(tf("Dados do {0}", "4rt3mi5") + " · artemishunt.com.br", W / 2, H - 74);
  ctx.restore();
  return [...cut].filter(Boolean);
}
function cardBlock(ctx, W, b, y, s, th, cols, rowH, two) {
  if (b.note) {
    ctx.textAlign = "left"; ctx.fillStyle = CARD_MUTED;
    b.lines.forEach((l, i) => ctx.fillText(cardText(ctx, l, 500, Math.round(24 * s), W - 168), 84, y + (26 + i * 32) * s));
    return;
  }
  ctx.textAlign = "left"; ctx.font = `700 ${Math.round(23 * s)}px ${CARD_FONT}`; cardSpaced(ctx, 4); ctx.fillStyle = CARD_MUTED;
  ctx.fillText(T(b.title).toUpperCase(), 84, y + 24 * s); cardSpaced(ctx, 0);
  if (b.more) { ctx.textAlign = "right"; ctx.font = `500 ${Math.round(22 * s)}px ${CARD_FONT}`; ctx.fillText(`+${b.more}`, W - 84, y + 24 * s); }
  y += 40 * s;
  if (b.tiles) {
    const n = cols(b.tiles.length), gap = 14 * s, h = 100 * s;
    const w = (W - 168 - gap * (Math.max(n, 2) - 1)) / Math.max(n, 2);  // um número sozinho não ocupa a linha toda
    b.tiles.forEach(([label, value, tone], i) => {
      const x = 84 + (i % n) * (w + gap), ty = y + Math.floor(i / n) * (h + gap);
      ctx.fillStyle = "rgba(255,255,255,0.05)"; rr(ctx, x, ty, w, h, 20 * s); ctx.fill();
      ctx.strokeStyle = tone === "a" ? `rgba(${th.glow},0.45)` : "rgba(255,255,255,0.09)"; ctx.lineWidth = 2; ctx.stroke();
      if (tone === "a") { ctx.fillStyle = th.a; rr(ctx, x, ty + 22 * s, 5, h - 44 * s, 3); ctx.fill(); }
      ctx.textAlign = "left"; ctx.fillStyle = CARD_MUTED; ctx.fillText(cardText(ctx, T(label), 600, Math.round(22 * s), w - 44), x + 24, ty + 34 * s);
      const v = cardText(ctx, value, 800, Math.round(42 * s), w - 44);
      ctx.fillStyle = tone === "neg" ? CARD_NEG : tone === "a" ? th.a : CARD_TXT; ctx.fillText(v, x + 24, ty + h - 20 * s);
    });
    return;
  }
  const rh = rowH(b, s), hasBar = b.rows.some((r) => r.bar != null);
  const colW = two ? (W - 168 - 40) / 2 : W - 168;
  b.rows.forEach((r, i) => {
    const cx = two ? 84 + (i % 2) * (colW + 40) : 84, R = cx + colW;
    const ry = y + (two ? Math.floor(i / 2) : i) * rh, base = ry + 32 * s;
    let x = cx;
    if (r.dot) { ctx.fillStyle = r.dot; ctx.beginPath(); ctx.arc(cx + 12, base - 11 * s, 10 * s, 0, 6.283); ctx.fill(); x = cx + 36; }
    ctx.textAlign = "right"; ctx.font = `700 ${Math.round(28 * s)}px ${CARD_FONT}`;
    const rw = r.right ? ctx.measureText(r.right).width : 0;
    ctx.fillStyle = CARD_TXT; if (r.right) ctx.fillText(r.right, R, base);
    ctx.textAlign = "left"; const name = cardText(ctx, r.name, r.mine ? 800 : 700, Math.round((two ? 30 : 34) * s), Math.max(60, R - x - rw - 20));
    ctx.fillStyle = r.mine ? th.a : CARD_TXT; ctx.fillText(name, x, base);
    let sy = base;
    if (hasBar) {
      ctx.fillStyle = "rgba(255,255,255,0.08)"; rr(ctx, cx, base + 12 * s, colW, 9 * s, 4.5 * s); ctx.fill();
      if (r.bar != null) {
        ctx.fillStyle = r.dot || (r.alt ? `rgba(${th.glow2},0.95)` : th.a);
        rr(ctx, cx, base + 12 * s, Math.max(9 * s, colW * Math.min(1, r.bar)), 9 * s, 4.5 * s); ctx.fill();
      }
      sy += 18 * s;
    }
    if (r.sub) { ctx.fillStyle = CARD_MUTED; ctx.fillText(cardText(ctx, r.sub, 500, Math.round(23 * s), colW), cx, sy + 30 * s); }
  });
}

/* --- a janela: prévia ao vivo + filtros --- */
function cardControls(o) {
  const groups = [];
  for (const opt of cardOptList(CS.kind)) {
    if (opt.need && !opt.need(CS.obj)) continue;
    let grp = groups.find((x) => x.g === opt.g);
    if (!grp) groups.push(grp = { g: opt.g, segs: [], togs: [] });
    if (opt.ch) {
      const why = opt.why ? opt.why(CS.obj) : () => "";
      const notes = [...new Set(opt.ch.map(([c]) => why(c)).filter(Boolean))];
      grp.segs.push(`<div class="cs-opt"><span class="cs-lbl">${esc(T(opt.label))}</span>
        <div class="seg cs-seg" role="group" aria-label="${esc(T(opt.label))}">${opt.ch.map(([v, l]) => `<button type="button" data-cs="${opt.k}" data-v="${esc(v)}"
          class="${o[opt.k] === v ? "on" : ""}" aria-pressed="${o[opt.k] === v}"${why(v) ? ` disabled title="${esc(T(why(v)))}"` : ""}>${esc(T(l))}</button>`).join("")}</div>
        ${notes.map((n) => `<div class="hint">${esc(T(n))}</div>`).join("")}</div>`);
    } else {
      grp.togs.push(`<button type="button" class="cs-tog${o[opt.k] ? " on" : ""}" data-cs="${opt.k}" data-v="toggle" aria-pressed="${!!o[opt.k]}">${o[opt.k] ? "✓ " : ""}${esc(T(opt.label))}</button>`);
    }
  }
  return groups.map((x) => `<div class="cs-group"><b>${esc(T(x.g))}</b>${x.segs.join("")}${x.togs.length ? `<div class="cs-togs">${x.togs.join("")}</div>` : ""}</div>`).join("");
}
/** A imagem PNG do card como está agora (uma só por versão do card; a 1ª pode levar ~1 s). */
function cardBlobFor(ps) {
  const c = $("#shareCanvas");
  if (!c || CS.paintSeq !== ps) return Promise.resolve(null);
  if (!CS.blobPromise) CS.blobPromise = new Promise((res) => c.toBlob((b) => { if (CS.paintSeq === ps) { CS.blob = b; CS.blobSeq = ps; } res(b); }, "image/png"));
  return CS.blobPromise;
}
function cardPaint() {
  const c = $("#shareCanvas");
  if (!c || !CS.kind) return;
  const o = cardResolve(CS.kind, CS.obj, CS.pref);
  const [W, H] = CARD_FMT[o.fmt] || CARD_FMT.feed;
  if (c.width !== W) c.width = W;
  if (c.height !== H) c.height = H;
  c.className = `cs-${o.fmt}`;
  const spec = ({ hunt: cardHunt, solo: cardSolo, subs: cardSubs })[CS.kind](CS.obj, o);
  const cut = cardDraw(c.getContext("2d"), W, H, spec, CARD_THEME[o.theme] || CARD_THEME.ouro);
  // deixa a imagem pronta para o Compartilhar quando os toques nos filtros param (gerar a cada toque pesa no celular)
  const ps = CS.paintSeq = (CS.paintSeq || 0) + 1;
  CS.blob = null; CS.blobPromise = null;
  clearTimeout(CS.blobTimer);
  CS.blobTimer = setTimeout(() => cardBlobFor(ps), 500);
  const fit = $("#csFit");
  const empty = !spec.hero && !spec.blocks.some((x) => (x.tiles && x.tiles.length) || (x.rows && x.rows.length) || x.note);
  if (fit) fit.textContent = empty ? T("O card está só com o nome da hunt: ligue algum item para ele aparecer.")
    : cut.length ? tf("Não coube tudo neste formato ({0}). Escolha o Story ou esconda algum item.", cut.map((x) => T(x)).join(", ")) : "";
  const box = $("#csOpts");
  if (box) box.innerHTML = cardControls(o);
}
async function openShare(id) {
  const { kind, obj } = SHARE.get(id) || {};
  if (!kind) return;
  const seq = ++CS.seq;  // cada abertura tem o seu número: a que foi fechada ou trocada não mexe na nova
  Object.assign(CS, { kind, obj, pref: cardPrefLoad(kind), blob: null });
  openModal(`<div class="cs"><div class="cs-prev"><h3>🖼️ ${esc(T("Card para compartilhar"))}</h3>
      <div class="cs-stage"><canvas id="shareCanvas" width="1080" height="1350" aria-label="${esc(T("Prévia do card"))}"></canvas></div>
      <div class="hint" id="csFit"></div>
      <div class="actions" id="shareActions"></div><div class="hint" id="shareMsg"></div></div>
    <div class="cs-side"><div class="row"><b>🎛️ ${esc(T("Personalizar o card"))}</b><button class="link" type="button" data-cs-reset>${esc(T("↺ Voltar ao padrão"))}</button></div>
      <div class="hint">${esc(T("Escolha o que aparece. O nome da hunt e a marca do 4rt3mi5 ficam sempre. Suas escolhas ficam guardadas neste aparelho."))}</div>
      <div id="csOpts"></div></div></div>`);
  $("#modalBox").classList.add("box-wide");
  if (CS.skipPop) CS.wantHist = true;  // o "voltar" do card anterior ainda não terminou: marca quando terminar
  else if (!CS.hist) { CS.hist = true; try { history.pushState({ card: 1 }, ""); } catch { CS.hist = false; } }
  if (kind === "hunt") await ensureVocations(obj.players.map((p) => p.name));
  if (kind === "solo") await ensureVocations([obj.name || S.nick]);
  try { await document.fonts.load("800 64px Cinzel"); } catch {}
  if (CS.seq !== seq || !$("#shareCanvas")) return;  // fechou (ou abriu outro card) enquanto carregava
  cardPaint();
  // 0.36.3: sem o Hunt Analyser juntado, o card da party sai sem XP; diz como colocar
  if (kind === "hunt" && !myHuntXp(obj) && obj.kind !== "boss" && obj.players.some((p) => isMine(p.name)))
    $("#shareMsg").textContent = T("Para o seu XP aparecer no card, junte o seu Hunt Analyser a esta hunt (＋ Meu Hunt Analyser). Ele fica guardado.");
  const day = kind === "subs" ? new Date().toISOString().slice(0, 10) : obj.started_at.slice(0, 10);
  const name = `4rt3mi5-${{ hunt: "party", solo: "sessao", subs: "substitutos" }[kind]}-${day}.png`;
  const probe = new File([new Blob([""], { type: "image/png" })], name, { type: "image/png" });
  const acts = [];
  if (navigator.canShare && navigator.canShare({ files: [probe] })) acts.push(`<button class="btn" data-share-act="share">${esc(T("Compartilhar"))}</button>`);
  if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) acts.push(`<button class="btn2" data-share-act="copy">${esc(T("Copiar imagem"))}</button>`);
  acts.push(`<button class="btn2" data-share-act="save">${esc(T("Baixar PNG"))}</button>`, `<button class="btn2" data-close-modal>${esc(T("Fechar"))}</button>`);
  $("#shareActions").innerHTML = acts.join("");
  $("#shareActions").onclick = async (e) => {
    const b = e.target.closest("[data-share-act]");
    if (!b) return;
    const msg = $("#shareMsg"), c = $("#shareCanvas");
    if (!c || b.disabled) return;
    if (b.dataset.shareAct === "copy") {  // 0.37.0: copia dentro do toque (a imagem entra como promessa): no iPhone falhava
      const ready = CS.blob && CS.blobSeq === CS.paintSeq ? Promise.resolve(CS.blob) : (clearTimeout(CS.blobTimer), cardBlobFor(CS.paintSeq));
      navigator.clipboard.write([new ClipboardItem({ "image/png": ready.then((x) => { if (!x) throw new Error("toBlob"); return x; }) })])
        .then(() => { if (msg) msg.textContent = T("Imagem copiada. Cole no Discord ou no WhatsApp."); })
        .catch(() => { if (msg) msg.textContent = T("Este navegador não deixou copiar a imagem. Use Compartilhar ou Baixar."); });
      return;
    }
    b.disabled = true;
    const open = CS.seq;  // se o card for fechado enquanto a imagem é feita, não compartilha
    try {
      // a imagem do card como está na tela (pronta desde a última mudança; se ainda está sendo feita, espera ela)
      let blob = CS.blob && CS.blobSeq === CS.paintSeq ? CS.blob : null;
      if (!blob) {
        if (msg) msg.textContent = T("Preparando a imagem…");
        clearTimeout(CS.blobTimer);
        blob = await cardBlobFor(CS.paintSeq);
        if (msg) msg.textContent = "";
      }
      if (CS.seq !== open) return;
      if (!blob) throw new Error("toBlob");
      const file = new File([blob], name, { type: "image/png" });
      if (b.dataset.shareAct === "share") await navigator.share({ files: [file], title: "4rt3mi5" });
      if (b.dataset.shareAct === "save") {
        const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: file.name });
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        msg.textContent = T("Imagem salva na pasta de downloads.");
      }
    } catch (err) { if (err && err.name !== "AbortError" && msg) msg.textContent = T("Não deu certo por aqui. Tente outra opção."); }
    finally { b.disabled = false; }
  };
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-cs]");
  if (b && CS.kind && !b.disabled) {
    const k = b.dataset.cs;
    CS.pref[k] = b.dataset.v === "toggle" ? !cardResolve(CS.kind, CS.obj, CS.pref)[k] : b.dataset.v;
    cardPrefSave(); cardPaint();
    return;
  }
  if (e.target.closest("[data-cs-reset]") && CS.kind) { CS.pref = {}; cardPrefSave(); cardPaint(); }
});
/* 0.36.3: 🔁 card dos substitutos — a conta (main + substitutos) e o que cada um fez, com quem cada substituto substituiu */
const msPeriod = (days) => (days ? tf("Últimos {0} dias", days) : T("Desde o início"));
const msReplLine = (s) => {
  const named = (s.replaced || []).filter((r) => r.name);
  const own = (s.replaced || []).find((r) => !r.name);
  const parts = named.map((r) => `${r.name} (${r.hunts})`);
  if (own) parts.push(tf("vaga própria ({0})", own.hunts));
  return named.length ? tf("↪ no lugar de {0}", parts.join(" · ")) : parts.join(" · ");
};
/** Texto pronto para colar no Discord/WhatsApp com o mesmo conteúdo do card. */
function msSummary(d) {
  const a = d.account, line = (r) => [huntsN(r.hunts), dur(r.seconds), r.xp ? tf("{0} XP", kk(r.xp)) + (r.raw_xp ? ` (${tf("raw {0}", kk(r.raw_xp))})` : "") : null,
    `${kk(r.gross)} gp`, r.gp_h ? tf("{0} gp/h", kk(r.gp_h)) : null, r.xp_h ? tf("{0} XP/h", kk(r.xp_h)) : null].filter(Boolean).join(" · ");
  const out = [`🔁 ${T("Substitutos")} · ${msPeriod(d.days)}`, "", `⭐ ${d.main_stats.name}: ${line(d.main_stats)}`];
  d.subs.forEach((s) => {
    out.push(`🔁 ${s.name}: ${line(s)}`);
    (s.replaced || []).forEach((r) => out.push(`   ${r.name ? tf("↪ no lugar de {0}", r.name) : T("vaga própria")}: ${line(r)}`));
  });
  out.push("", `📊 ${T("Conta (main + substitutos)")}: ${line(a)}`);
  if (a.shared) out.push(T("Quando dois personagens da conta dividem a vaga, o lucro entra uma vez só no total."));
  out.push("— 4rt3mi5");
  return out.join("\n");
}
document.addEventListener("click", (e) => { const b = e.target.closest("[data-share]"); if (b) { e.preventDefault(); openShare(b.dataset.share); } });

/* ---------- 0.29.0: 📤 Compartilhar (um só lugar para resumo, comandos, imagem e link público) ---------- */
const SHARE_MENU = new Map();
function shareMenuButton(h) {
  const id = "m" + (++shareSeq);
  SHARE_MENU.set(id, h);
  // 0.36.3: o card da hunt a um toque (antes só dentro do menu 📤 Compartilhar)
  const img = "s" + (++shareSeq);
  SHARE.set(img, { kind: "hunt", obj: h });
  return `<button class="copy" data-share="${img}">🖼️ Card</button> <button class="copy" data-share-menu="${id}">📤 Compartilhar</button>`;
}
function shareOption(title, desc, action) {
  return `<div class="row" style="padding:10px 0; border-top:1px solid var(--line); align-items:flex-start">
    <div style="flex:1 1 200px"><b>${title}</b><div class="hint">${desc}</div></div><div>${action}</div></div>`;
}
function openShareMenu(id) {
  const h = SHARE_MENU.get(id);
  if (!h) return;
  const cmds = h.transfers.map((t) => `${t.payer}: ${t.command}`).join("\n");
  const imgId = "s" + (++shareSeq); SHARE.set(imgId, { kind: "hunt", obj: h });
  const canLink = !!h.id && !(S.me && S.me.readonly);
  openModal(`<h3>📤 Compartilhar este lootsplit</h3>
    ${shareOption("📋 Resumo para Discord/WhatsApp", "Texto curto com o resultado e quem paga a quem. Para colar no grupo.",
      `<button class="btn2" data-copy="${esc(splitSummary(h))}">Copiar</button>`)}
    ${h.transfers.length ? shareOption("💸 Só os comandos de transferência", "Uma linha por pagador, para quem vai fazer os pagamentos.",
      `<button class="btn2" data-copy="${esc(cmds)}">Copiar</button>`) : ""}
    ${shareOption("🖼️ Imagem para postar", "Um card pronto com o resultado da hunt.", `<button class="btn2" data-share="${imgId}">Abrir</button>`)}
    ${shareOption("🔗 Link público", canLink
      ? "Quem abrir vê o resultado e as transferências, sem criar conta. Vale 30 dias e você pode cancelar."
      : "Salve este lootsplit na sua conta para poder criar um link.",
      canLink ? `<button class="btn2" data-link-create="${huntBase(h)}">Criar link</button>` : "")}
    <div id="shareLinkBox"></div>
    <div class="actions"><button class="btn2" data-close-modal>Fechar</button></div>`);
}
async function shareLinkAction(btn) {
  // 0.33.2: o botão guarda o endereço do lootsplit (huntBase): hunt e boss têm numeração própria
  const box = $("#shareLinkBox"), base = btn.dataset.linkCreate || btn.dataset.linkRevoke;
  btn.disabled = true;
  try {
    if (btn.dataset.linkRevoke) {
      await api("DELETE", `${base}/link`);
      box.innerHTML = `<div class="hint">Link cancelado. Quem tinha o endereço não consegue mais abrir.</div>`;
      return;
    }
    const r = await api("POST", `${base}/link`);
    const url = (S.api || location.origin) + r.path;
    box.innerHTML = `<div class="msgbox" data-i18n-skip>${esc(url)}</div>
      <div class="row" style="justify-content:flex-end; gap:8px"><button class="btn2" data-link-revoke="${esc(base)}">Cancelar link</button>
      <button class="btn2" data-copy="${esc(url)}">Copiar link</button></div>
      <div class="hint">O link mostra os nomes, os valores e as transferências desta hunt para quem o receber.</div>`;
  } catch (err) { if (err.status !== 401) box.innerHTML = `<div class="err" data-i18n-skip>${esc(err.message)}</div>`; }
  finally { btn.disabled = false; }
}
document.addEventListener("click", (e) => {
  const m = e.target.closest("[data-share-menu]");
  if (m) { e.preventDefault(); openShareMenu(m.dataset.shareMenu); return; }
  const l = e.target.closest("[data-link-create],[data-link-revoke]");
  if (l) { e.preventDefault(); shareLinkAction(l); }
});

/* ---------- janelas ---------- */
function openModal(html) { $("#modalBox").classList.remove("box-wide"); $("#modalBox").innerHTML = html; $("#modal").classList.remove("hidden"); }
function closeModal() {
  $("#modal").classList.add("hidden"); $("#modalBox").innerHTML = "";
  CS.kind = null; CS.obj = null; CS.blob = null; CS.blobPromise = null; clearTimeout(CS.blobTimer); CS.seq++; CS.wantHist = false;
  // o card tinha marcado o "voltar": tira a marca sem trocar a página
  if (CS.hist) { CS.hist = false; CS.skipPop = true; try { history.back(); } catch { CS.skipPop = false; } }
}
$("#modal").addEventListener("click", (e) => { if (e.target.id === "modal" || e.target.closest("[data-close-modal]")) closeModal(); });
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!$("#modal").classList.contains("hidden")) closeModal();
  $("#sheet").classList.add("hidden");
});

/* ---------- colar direto (Ctrl+V em qualquer tela, ou o botão 📋) ---------- */
function detectPaste(t) {
  if (!t || t.length > 200000 || !/Session data:/i.test(t)) return null;
  if (/Loot Type:/i.test(t)) return "party";
  if (/XP Gain:/i.test(t)) return "solo";
  return null;
}
function pasteSummary(t) {
  const s = (t.match(/Session:\s*([\d:]+h?)/i) || [])[1], d = (t.match(/From\s+(\d{4}-\d{2}-\d{2})/i) || [])[1];
  return [s && "Sessão de " + s, d && "em " + dayLabel(d)].filter(Boolean).join(" ") || "Texto do Analyser";
}
async function offerPaste(kind, t) {
  S.pasteText = t;
  const sheet = $("#sheet");
  if (kind === "party") {
    sheet.innerHTML = `<b>📋 Party Hunt Analyser detectado</b>
      <div class="muted" style="font-size:14px; margin-top:2px">${esc(pasteSummary(t))}. Enviar para o Lootsplit em nome de ${esc(S.nick)}?</div>
      <div class="actions"><button class="btn" data-paste-go="party">Enviar agora</button><button class="btn2" data-paste-cancel>Cancelar</button></div>`;
  } else {
    sheet.innerHTML = `<b>📋 Hunt Analyser (sessão solo) detectado</b>
      <div class="muted" style="font-size:14px; margin-top:2px">${esc(pasteSummary(t))}. Salvar no Hunt Session Stacker de ${esc(S.nick)}?</div>
      <div class="actions"><button class="btn" data-paste-go="solo">Salvar agora</button>
        <button class="btn2" data-paste-go="boss">👑 Foi boss</button>
        <button class="btn2" data-paste-cancel>Cancelar</button></div>`;
  }
  sheet.classList.remove("hidden");
}
document.addEventListener("paste", (e) => {
  if ($("#app").classList.contains("hidden")) return;
  if (e.target && e.target.closest && e.target.closest("input, textarea, [contenteditable]")) return;  // colando numa caixa: normal
  const t = (e.clipboardData || window.clipboardData).getData("text");
  const kind = detectPaste(t);
  if (!kind) return;
  e.preventDefault();
  offerPaste(kind, t);
});
document.addEventListener("click", async (e) => {
  if (e.target.closest("[data-paste-cancel]")) { $("#sheet").classList.add("hidden"); return; }
  const g = e.target.closest("[data-paste-go]");
  if (g) {
    $("#sheet").classList.add("hidden");
    const t = S.pasteText;
    if (g.dataset.pasteGo === "party") { await setMode("party", { nav: false }); go("loot"); $("#lootText").value = t; $("#lootBtn").click(); return; }
    if (g.dataset.pasteGo === "boss") { go("boss"); $("#bossText").value = t; $("#bossText").focus(); return; }
    await setMode("solo", { nav: false });
    go("stack");
    openStackFlow(t, true);
    return;
  }
  const p = e.target.closest("[data-paste-into]");
  if (p) {
    const box = document.getElementById(p.dataset.pasteInto);
    const err = p.dataset.pasteErr ? document.getElementById(p.dataset.pasteErr)
              : $("#lootErr");
    try {
      const t = await navigator.clipboard.readText();
      if (!t.trim()) { err.textContent = "A área de transferência está vazia. Copie o texto no Tibia primeiro."; return; }
      box.value = t; err.textContent = "";
      box.dispatchEvent(new Event("input", { bubbles: true }));  // 0.38.1: o quadro "Complete a sua parte" mostra o Salvar
    } catch { err.textContent = "O navegador não deixou ler a área de transferência. Toque e segure na caixa e escolha Colar."; box.focus(); }
  }
});

/* ---------- ícone na tela inicial (só com "Sim" da pessoa) ---------- */
let deferredInstall = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredInstall = e; updateInstallItem(); });
window.addEventListener("appinstalled", () => { deferredInstall = null; kv.set("install_state", "done"); updateInstallItem(); });
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const canInstall = () => !S.desktop && !isStandalone() && (!!deferredInstall || isIOS());
function updateInstallItem() { $("#installItem").classList.toggle("hidden", !canInstall()); }
async function offerInstall() {
  updateInstallItem();
  if (!canInstall() || $("#app").classList.contains("hidden") || !$("#modal").classList.contains("hidden")) return;
  if ((await kv.get("install_state")) === "done") return;
  if (Date.now() - (+(await kv.get("install_later")) || 0) < 30 * 864e5) return;  // "agora não": pergunta de novo em 30 dias
  showInstallDialog();
}
function showInstallDialog() {
  openModal(`<h3>📲 Adicionar o 4rt3mi5 à tela inicial?</h3>
    <p class="muted" style="margin:0 0 4px">Se você tocar em <b style="color:var(--text)">Sim, adicionar</b>:</p>
    <ul>
      <li>Um ícone do 4rt3mi5 (o anel dourado com a flecha) aparece na tela inicial do celular, ou no menu Iniciar do PC.</li>
      <li>Tocando no ícone, o 4rt3mi5 abre em tela cheia, sem a barra do navegador.</li>
      <li>É só um atalho para este site: nada mais é instalado, nenhuma permissão é pedida e você remove quando quiser, como qualquer ícone.</li>
      ${isIOS() ? "<li>No iPhone e no iPad, quem cria o ícone é o Safari: vamos mostrar os 2 toques necessários.</li>"
                : "<li>O navegador ainda mostra uma confirmação dele antes de criar o ícone.</li>"}
    </ul>
    <p class="muted" style="font-size:13px; margin:6px 0 0">Tocando em "Agora não", nada é criado. Dá para fazer depois em ☰ → 📲 Adicionar à tela inicial.</p>
    <div class="actions"><button class="btn" id="instYes">Sim, adicionar</button><button class="btn2" id="instNo">Agora não</button></div>`);
  $("#instYes").addEventListener("click", async () => {
    if (deferredInstall) {
      closeModal();
      deferredInstall.prompt();
      const r = await deferredInstall.userChoice.catch(() => null);
      deferredInstall = null;
      if (r && r.outcome === "accepted") kv.set("install_state", "done");
      updateInstallItem();
    } else if (isIOS()) {
      $("#modalBox").innerHTML = `<h3>Adicionar no iPhone ou iPad</h3>
        <ol class="steps" style="color:var(--text); font-size:15px"><li>Toque em <b>Compartilhar</b> (o quadrado com a seta ↑) na barra do Safari.</li>
        <li>Escolha <b>Adicionar à Tela de Início</b> e confirme.</li></ol>
        <div class="actions"><button class="btn2" data-close-modal>Entendi</button></div>`;
    }
  });
  $("#instNo").addEventListener("click", () => { kv.set("install_later", String(Date.now())); closeModal(); });
}
$("#installItem").addEventListener("click", () => { closeDrawer(); showInstallDialog(); });

/* ---------- 0.21.0: telas por cima de tudo (contato e créditos), abertas pelo rodapé ----------
   Funcionam antes do login (a CipSoft precisa conseguir falar com a gente sem criar conta). */
const Overlay = {
  stack: [],
  open(id) {
    const el = $("#" + id);
    if (!el.classList.contains("hidden")) return;
    closeDrawer();
    el.classList.remove("hidden"); el.scrollTop = 0;
    document.body.classList.add("overpage-open");
    this.stack.push(id);
    try { history.pushState({ over: id }, ""); } catch {}
  },
  /** Fecha a de cima; devolve true se havia alguma aberta. */
  closeTop() {
    const id = this.stack.pop();
    if (!id) return false;
    $("#" + id).classList.add("hidden");
    if (!this.stack.length) document.body.classList.remove("overpage-open");
    return true;
  },
  back() { if (this.stack.length) { try { history.back(); } catch { this.closeTop(); } } },
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && Overlay.stack.length && $("#modal").classList.contains("hidden")) Overlay.back();
});
document.querySelectorAll("[data-over-close]").forEach((b) => b.addEventListener("click", () => Overlay.back()));
$("#openCredits").addEventListener("click", () => Overlay.open("creditsScreen"));

/* Bandeiras desenhadas aqui mesmo (o Windows não desenha bandeira em emoji). */
const FLAGS = {
  "pt-BR": '<rect width="30" height="20" fill="#009b3a"/><path d="M15 2.5 27.5 10 15 17.5 2.5 10z" fill="#fedf00"/><circle cx="15" cy="10" r="4.6" fill="#002776"/>',
  en: '<rect width="30" height="20" fill="#fff"/>' + [0, 2, 4, 6, 8, 10, 12].map((i) => `<rect y="${i * 20 / 13}" width="30" height="${20 / 13}" fill="#b22234"/>`).join("")
    + '<rect width="13" height="10.77" fill="#3c3b6e"/>',
  es: '<rect width="30" height="20" fill="#aa151b"/><rect y="5" width="30" height="10" fill="#f1bf00"/>',
  ja: '<rect width="30" height="20" fill="#fff"/><circle cx="15" cy="10" r="5.5" fill="#bc002d"/>',
  de: '<rect width="30" height="6.67" fill="#000"/><rect y="6.67" width="30" height="6.67" fill="#dd0000"/><rect y="13.33" width="30" height="6.67" fill="#ffce00"/>',
  pl: '<rect width="30" height="10" fill="#fff"/><rect y="10" width="30" height="10" fill="#dc143c"/>',
  fr: '<rect width="10" height="20" fill="#0055a4"/><rect x="10" width="10" height="20" fill="#fff"/><rect x="20" width="10" height="20" fill="#ef4135"/>',
  ru: '<rect width="30" height="6.67" fill="#fff"/><rect y="6.67" width="30" height="6.67" fill="#0039a6"/><rect y="13.33" width="30" height="6.67" fill="#d52b1e"/>',
};
const flagSvg = (code) => `<svg class="flag" viewBox="0 0 30 20" width="24" height="16" aria-hidden="true">${FLAGS[code] || ""}</svg>`;
function flagPicker(el) {
  el.setAttribute("data-i18n-skip", "");
  el.innerHTML = I18N.LANGS.map((l) => `<button type="button" data-lang="${l.code}" class="${l.code === I18N.lang ? "on" : ""}"
      title="${esc(l.name)}">${flagSvg(l.code)}<span lang="${l.code}">${esc(l.name)}</span></button>`).join("");
  el.querySelectorAll("[data-lang]").forEach((b) => b.addEventListener("click", async () => {
    const code = await I18N.use(b.dataset.lang);
    saveLang(code);
  }));
  I18N.onChange((code) => el.querySelectorAll("[data-lang]").forEach((x) => x.classList.toggle("on", x.dataset.lang === code)));
}
flagPicker($("#contactLang"));

/* ---------- contato com o administrador ---------- */
const CONTACT_MAX = 3000;
const EMAIL_RE = /^[^@\s<>"',;]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+$/;
async function openContact() {
  $("#contactForm").classList.remove("hidden");
  $("#contactDone").classList.add("hidden");
  $("#contactErr").textContent = "";
  Overlay.open("contactScreen");
  setTimeout(() => $("#contactEmail").focus(), 60);
  const info = await fetch(S.api + "/api/contact", { headers: NGROK }).then((r) => r.json()).catch(() => null);
  if (info && info.to) $("#contactTo").value = $("#contactTo").defaultValue = info.to;
}
$("#openContact").addEventListener("click", openContact);
function paintContactCount() {
  const n = $("#contactMsg").value.length;
  $("#contactCount").textContent = `${n.toLocaleString("pt-BR")} / ${CONTACT_MAX.toLocaleString("pt-BR")}`;
  $("#contactCount").classList.toggle("neg", n >= CONTACT_MAX);
}
$("#contactMsg").addEventListener("input", paintContactCount);
paintContactCount();

/** Acha o número que o servidor sorteou (prova de trabalho). Devolve null se a pessoa cancelar. */
async function solveCaptcha(ch, onProgress, cancelled) {
  if (!(window.crypto && crypto.subtle)) throw new Error("subtle");
  const enc = new TextEncoder();
  const target = new Uint8Array(ch.challenge.match(/../g).map((h) => parseInt(h, 16)));
  for (let n = 0; n <= ch.maxnumber; n++) {
    const h = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(ch.salt + n)));
    let same = true;
    for (let i = 0; i < 32; i++) if (h[i] !== target[i]) { same = false; break; }
    if (same) return n;
    if (n % 1500 === 0) { onProgress(n / ch.maxnumber); if (cancelled()) return null; }
  }
  return null;
}
function captchaDialog() {
  return new Promise((resolve) => {
    let done = false, cancelled = false;
    openModal(`<h3>🛡️ Confirme que você não é um robô</h3>
      <p class="muted" style="margin-top:0">Isso protege o site de robôs que enviam mensagens em massa. Leva só alguns segundos.</p>
      <label class="capRow"><input type="checkbox" id="capCheck"><span>Não sou um robô</span></label>
      <div class="capBar hidden" id="capBar"><i id="capFill"></i></div>
      <div class="hint" id="capMsg"></div>
      <div class="actions"><button class="btn2" type="button" id="capCancel">Cancelar</button></div>`);
    const finish = (v) => { if (done) return; done = true; obs.disconnect(); resolve(v); };
    // fechou a janela (fora dela, Esc ou Cancelar): desiste
    const obs = new MutationObserver(() => { if ($("#modal").classList.contains("hidden")) { cancelled = true; finish(null); } });
    obs.observe($("#modal"), { attributes: true, attributeFilter: ["class"] });
    $("#capCancel").addEventListener("click", () => { cancelled = true; closeModal(); });
    $("#capCheck").addEventListener("change", async (e) => {
      const box = e.target;
      if (!box.checked) return;
      box.disabled = true;
      $("#capBar").classList.remove("hidden");
      $("#capMsg").textContent = "Conferindo…";
      try {
        const r = await fetch(S.api + "/api/contact/challenge", { headers: NGROK, cache: "no-store" });
        if (!r.ok) throw new Error("http");
        const ch = await r.json();
        const n = await solveCaptcha(ch, (p) => { $("#capFill").style.width = Math.min(96, Math.round(p * 100)) + "%"; }, () => cancelled);
        if (n === null) { if (!cancelled) { $("#capMsg").textContent = "Não deu certo. Feche e tente de novo."; } return; }
        $("#capFill").style.width = "100%";
        $("#capMsg").textContent = "✅ Confirmado!";
        await sleep(350);
        finish({ salt: ch.salt, number: n, challenge: ch.challenge, signature: ch.signature });
        closeModal();
      } catch {
        $("#capMsg").textContent = "Não consegui confirmar agora. Confira a internet e tente de novo.";
        box.disabled = false; box.checked = false;
      }
    });
  });
}
$("#contactForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#contactErr"), btn = $("#contactSend");
  const email = $("#contactEmail").value.trim(), subject = $("#contactSubject").value.trim(), message = $("#contactMsg").value.trim();
  err.textContent = "";
  if (!EMAIL_RE.test(email)) { err.textContent = "Digite o seu e-mail completo, por exemplo nome@gmail.com."; $("#contactEmail").focus(); return; }
  if (message.length < 10) { err.textContent = "Escreva a sua mensagem (pelo menos 10 caracteres)."; $("#contactMsg").focus(); return; }
  const answer = await captchaDialog();
  if (!answer) return;
  btn.disabled = true;
  try {
    const res = await timedFetch(S.api + "/api/contact", {
      method: "POST", headers: { ...NGROK, "Content-Type": "application/json" },
      body: JSON.stringify({ email, subject, message, lang: I18N.lang, captcha: answer, ":boom:": $("#contactBoom").value }),
    }, 30000);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const d = data.detail; err.textContent = (d && d.message) || d || "Não consegui enviar agora. Tente de novo."; return; }
    $("#contactForm").reset(); paintContactCount();
    $("#contactForm").classList.add("hidden");
    $("#contactDone").classList.remove("hidden");
  } catch {
    err.textContent = "Sem conexão com o servidor. Tente de novo quando voltar.";
  } finally { btn.disabled = false; }
});
$("#contactAgain").addEventListener("click", () => {
  $("#contactDone").classList.add("hidden"); $("#contactForm").classList.remove("hidden");
});

boot();

/* ---------- 0.27.0: ⭐ VIP List (quem eu acompanho, o que cada um liberou e os convites que recebi) e aba Amigos ---------- */
const VIP_LABEL = { xp: "Gráficos de XP (diária, mensal, trimestral)", skills: "Skills, achievements e charm points",
  hunts: "Lista de hunts (local e data)", hunt_details: "Detalhes de cada hunt (balance, sua parte e XP solo)",
  gear: "Sets, peças e imbuements (com os custos)" };
const brDateTime = (s) => (s ? `${s.slice(0, 10).split("-").reverse().join("/")} ${s.slice(11, 16)}` : "");
const SKILL_LABEL = { magiclevel: "Magic Level", shielding: "Shielding", distancefighting: "Distance", clubfighting: "Club",
  swordfighting: "Sword", axefighting: "Axe", fistfighting: "Fist", fishing: "Fishing", achievements: "Achievements",
  charmpoints: "Charm Points", goshnarstaint: "Goshnar's Taint", loyaltypoints: "Loyalty", dromescore: "Drome",
  bosspoints: "Boss Points", bountypoints: "Bounty", weeklytasks: "Weekly Tasks", phosphorusrecord: "Phosphorus" };
S.vip = { sort: "level", days: 30 };

function vipStateText(e, nome) {
  if (e.state === "pending") return `Aguardando a resposta de ${esc(nome)}.`;
  if (e.state === "declined") return `${esc(nome)} não aceitou compartilhar. Você pode pedir de novo.`;
  if (e.state === "on") return `Compartilhando com você: ${e.effective.map((s) => esc(VIP_LABEL[s])).join(" · ")}.`;
  return "Nada pedido ainda.";
}

function vipEntryCard(e, scopes) {
  const c = e.calc;
  const nome = e.name;
  const boxes = scopes.map((s) => `<label class="check-row"><input type="checkbox" data-vsc="${s}" ${e.requested.includes(s) || e.state === "off" ? "checked" : ""}> ${esc(VIP_LABEL[s])}</label>`).join("");
  const acao = e.state === "on"
    ? `<button class="btn2" data-voff="${e.id}" style="margin:0">Desligar</button>`
    : e.state === "pending" ? ""
    : `<button class="btn" data-vreq="${e.id}" style="margin:0">Pedir permissão</button>`;
  return `<div class="card" style="margin-bottom:10px" data-vcard="${e.id}">
    <div class="row" style="justify-content:space-between;flex-wrap:wrap">
      <a href="#" data-vview="${esc(nome)}" style="font-weight:700;color:inherit;text-decoration:underline dotted">${esc(nome)}</a>
      <button class="btn2" data-vdel="${esc(nome)}" style="margin:0;padding:4px 10px;font-size:12px">Remover</button>
    </div>
    <div class="muted" style="font-size:13px;margin-top:4px">${e.vocation ? esc(e.vocation) : "–"}${e.level ? " · level " + e.level : ""}${c ? ` · HP ${fmt(c.hp)} · Mana ${fmt(c.mana)} · Cap ${fmt(c.cap)} oz` : ""}</div>
    <div class="row" style="gap:16px;margin-top:8px;flex-wrap:wrap">
      <div><div class="muted" style="font-size:12px">XP ganha 30 dias</div><b>${e.xp.d30.gain == null ? "–" : fmt(e.xp.d30.gain)}</b></div>
      <div><div class="muted" style="font-size:12px">XP ganha 90 dias</div><b>${e.xp.d90.gain == null ? "–" : fmt(e.xp.d90.gain)}</b></div>
      ${e.hunts30 != null ? `<div><div class="muted" style="font-size:12px">Hunts em 30 dias</div><b>${e.hunts30}</b></div>` : ""}
    </div>
    <div class="hint" style="margin-top:8px">${vipStateText(e, nome)}</div>
    ${e.state === "pending" ? "" : `<div style="margin-top:6px">${boxes}</div>`}
    <div class="row" style="margin-top:8px">${acao}</div>
  </div>`;
}

// 0.27.1: quando o personagem adicionado não tem cadastro no site, oferece convidar pelo WhatsApp.
// O país e o número são usados só para montar o link wa.me na hora; nada é guardado nem enviado pelo site.
function inviteMessage(nome) {
  // 0.34.2: a caixa de texto não é traduzida pela tela, então a mensagem já nasce no idioma escolhido
  return tf("Oi! Estou usando o 4rt3mi5 (artemishunt.com.br) para acompanhar hunts e XP no Tibia. Faz o seu cadastro e vincula o seu personagem {0}, assim a gente consegue ver as hunts juntos. Bora?", nome);
}

function closeInviteBox() {
  document.getElementById("inviteBox")?.remove();
}

function openInviteBox(nome) {
  closeInviteBox();
  const box = document.createElement("div");
  box.id = "inviteBox";
  box.setAttribute("style", "position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:70;overflow:auto;padding:16px");
  box.innerHTML = `<div class="card" style="max-width:460px;margin:40px auto;position:relative">
      <b>${esc(nome)} ainda não tem cadastro no site</b>
      <p class="hint" style="white-space:normal;margin-top:6px">Quer convidar essa pessoa para o 4rt3mi5? Ela vai poder ver as hunts, a divisão de loot e os rankings de vocês, e responder ao pedido de VIP assim que vincular o personagem.</p>
      <div data-inv-step="ask" class="row" style="margin-top:10px;gap:8px;flex-wrap:wrap">
        <button class="btn" data-inv-yes style="margin:0">Sim, convidar</button>
        <button class="btn2" data-inv-close style="margin:0">Não, obrigado</button>
      </div>
      <div data-inv-step="phone" class="hidden" style="margin-top:12px">
        <label class="muted" style="font-size:13px">Celular com WhatsApp</label>
        <div id="invPhone" style="margin-top:4px"></div>
        <div class="err hidden" id="invErr" style="margin-top:6px"></div>
        <label class="muted" style="font-size:13px;display:block;margin-top:12px">Mensagem pronta (pode editar)</label>
        <textarea id="invMsg" rows="4" style="width:100%;margin-top:4px">${esc(inviteMessage(nome))}</textarea>
        <div class="row" style="margin-top:10px;gap:8px;flex-wrap:wrap">
          <button class="btn" data-inv-wa style="margin:0">Abrir WhatsApp com a mensagem</button>
          <button class="btn2" data-inv-copy style="margin:0">Copiar mensagem</button>
        </div>
        <p class="hint" style="white-space:normal;margin-top:8px">O WhatsApp abre com a mensagem pronta; você confere e envia por lá.</p>
      </div>
    </div>`;
  const phone = phoneField(box.querySelector("#invPhone"));  // 0.34.3: bandeira do país, como na recuperação de conta
  box.addEventListener("click", (ev) => {
    if (ev.target === box || ev.target.closest("[data-inv-close]")) return closeInviteBox();
    if (ev.target.closest("[data-inv-yes]")) {
      box.querySelector('[data-inv-step="ask"]').classList.add("hidden");
      box.querySelector('[data-inv-step="phone"]').classList.remove("hidden");
      return phone.focus();
    }
    if (ev.target.closest("[data-inv-copy]")) {
      const txt = box.querySelector("#invMsg").value;
      const btn = ev.target.closest("[data-inv-copy]");
      const marca = () => { btn.textContent = "Copiado!"; };
      navigator.clipboard?.writeText(txt).then(marca, () => box.querySelector("#invMsg").select());
      return;
    }
    if (ev.target.closest("[data-inv-wa]")) {
      const full = phone.value();  // código do país + número, só dígitos
      const err = box.querySelector("#invErr");
      // Brasil (+55): DDD com 2 números e celular com 8 ou 9; nos outros países só o tamanho geral de um telefone
      const brazil = full.startsWith("55");
      if (brazil ? !/^55\d{10,11}$/.test(full) : !phone.nationalOk() || full.length > 15) {
        err.textContent = brazil ? "Informe o DDD (2 números) e o celular (8 ou 9 números)."
          : "Escolha o país pela bandeira e digite o WhatsApp com DDD, só números.";
        err.classList.remove("hidden");
        return;
      }
      err.classList.add("hidden");
      const texto = encodeURIComponent(box.querySelector("#invMsg").value);
      window.open(`https://wa.me/${full}?text=${texto}`, "_blank", "noopener");
    }
  });
  document.body.appendChild(box);
}

async function loadVip() {
  let d;
  try { d = await api("GET", "/api/vip/list"); }
  catch (err) { if (err.status !== 401) $("#vipList").innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  $("#vipIncoming").innerHTML = d.incoming.map((c) => `
    <div class="card" style="margin-bottom:10px" data-inv="${c.id}">
      <b>${esc(c.owner_char || "Alguém")}</b> quer ver estas informações de ${esc(c.target_name)}:
      <div style="margin-top:8px">${d.scopes.filter((s) => c.requested.includes(s)).map((s) =>
        `<label class="check-row"><input type="checkbox" data-isc="${s}" checked> ${esc(VIP_LABEL[s])}</label>`).join("")}</div>
      <div class="hint">Desmarque o que não quer compartilhar. Você pode mudar isso depois.</div>
      <div class="row" style="margin-top:8px"><button class="btn" data-vacc="${c.id}" style="margin:0">Aceitar</button><button class="btn2" data-vdec="${c.id}" style="margin:0">Recusar</button></div>
    </div>`).join("");
  $("#vipList").innerHTML = d.entries.length
    ? d.entries.map((e) => vipEntryCard(e, d.scopes)).join("")
    : `<p class="muted">Sua VIP List está vazia. Adicione um nick acima.</p>`;
}

async function loadAmigos() {
  const body = $("#amigosBody");
  document.querySelectorAll("[data-asort]").forEach((b) => b.classList.toggle("on", b.dataset.asort === S.vip.sort));
  document.querySelectorAll("[data-adays]").forEach((b) => b.classList.toggle("on", +b.dataset.adays === S.vip.days));
  body.innerHTML = skeleton("stack");
  let d;
  try { d = await api("GET", `/api/rank/amigos?days=${S.vip.days}&sort=${S.vip.sort}&world=${encodeURIComponent(S.rworld)}`); }
  catch (err) { if (err.status !== 401) body.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  paintWorldSelect($("#amigosWorld"), d.worlds || []);
  if (!d.rows.length) { body.innerHTML = `<p class="muted">${d.world ? esc(tf("Nenhum personagem de {0} aqui ainda.", d.world)) : "Nenhum personagem ainda."}</p>`; return; }
  const W = "white-space:normal";
  body.innerHTML = `<div class="table-wrap"><table style="table-layout:fixed;width:100%"><tr><th style="width:44px;${W}">#</th><th style="${W};text-align:left">Personagem</th><th style="text-align:right;width:112px;${W}">XP ${d.days} dias</th></tr>
    ${d.rows.map((r, i) => `<tr><td style="${W}">${i + 1}</td>
      <td style="${W};text-align:left"><a href="#" data-amigo="${esc(r.name)}" data-origem="${r.origin}" style="font-weight:600;color:inherit;text-decoration:underline dotted">${esc(r.name)}</a>
        <div class="muted" style="font-size:12px">${r.vocation ? esc(r.vocation) : "–"}${r.level ? " · level " + r.level : ""}</div>
        <div class="muted" style="font-size:11px">${Object.entries(r.values).map(([k, v]) => `${esc(SKILL_LABEL[k] || k)} ${fmt(v)}`).join(" · ")}</div></td>
      <td style="text-align:right;${W}">${r.xp_gain == null ? "–" : `<b>${fmt(r.xp_gain)}</b>`}</td></tr>`).join("")}</table></div>`;
}

async function openVipView(nome) {
  $("#playerModal").classList.remove("hidden");
  $("#pmTitle").textContent = nome;
  $("#pmBody").innerHTML = skeleton("stack");
  let d;
  try { d = await api("GET", `/api/vip/view/${encodeURIComponent(nome)}`); }
  catch (err) { $("#pmBody").innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  const c = d.calc, t = d.details;
  let html = `<div class="row" style="flex-wrap:wrap;gap:14px">
      <div><div class="muted">Vocação</div><b>${esc(d.vocation || "–")}</b></div>
      <div><div class="muted">Level</div><b>${d.level ?? "–"}</b></div>
      <div><div class="muted">Mundo</div><b>${esc(d.world || "–")}</b></div>
      ${c ? `<div><div class="muted">HP</div><b>${fmt(c.hp)}</b></div><div><div class="muted">Mana</div><b>${fmt(c.mana)}</b></div><div><div class="muted">Cap</div><b>${fmt(c.cap)} oz</b></div>` : ""}
    </div>
    <div class="row" style="gap:14px;margin-top:12px;flex-wrap:wrap">
      <div><div class="muted">XP ganha 30 dias</div><b>${d.xp.d30.gain == null ? "–" : fmt(d.xp.d30.gain)}</b></div>
      <div><div class="muted">XP ganha 90 dias</div><b>${d.xp.d90.gain == null ? "–" : fmt(d.xp.d90.gain)}</b></div>
      ${d.hunts30 != null ? `<div><div class="muted">Hunts em 30 dias</div><b>${d.hunts30}</b></div>` : ""}
    </div>`;
  if (t.xp) {
    html += `<div class="seg" style="margin-top:14px"><button data-pmc="daily" class="on">Diária</button><button data-pmc="monthly">Mensal</button><button data-pmc="quarterly">Trimestral</button></div><div id="pmSvg" style="margin-top:8px"></div>`;
    S.pm = { charts: t.xp };
  }
  if (t.skills) {
    html += `<h3 style="margin-top:16px">Skills e achievements</h3><div class="hint" style="white-space:normal">${Object.entries(t.skills).map(([k, v]) => `${esc(SKILL_LABEL[k] || k)}: <b>${fmt(v)}</b>`).join(" · ")}</div>`;
  }
  if (t.hunts) {
    const det = !!t.solo_sessions;
    html += `<h3 style="margin-top:16px">Hunts (30 dias)</h3>` + (t.hunts.length
      ? `<div class="table-wrap"><table><tr><th>Quando</th><th>Local</th>${det ? "<th style='text-align:right'>Sua parte</th><th style='text-align:right'>Balance</th>" : ""}</tr>
          ${t.hunts.map((h) => `<tr><td style="white-space:normal">${brDateTime(h.started_at)}</td><td style="white-space:normal">${esc(h.place || "sem local")}</td>${det ? `<td style="text-align:right">${h.profit_each == null ? "–" : fmt(h.profit_each)}</td><td style="text-align:right">${h.balance == null ? "–" : fmt(h.balance)}</td>` : ""}</tr>`).join("")}</table></div>`
      : `<p class="muted">Nenhuma hunt nos últimos 30 dias.</p>`);
  }
  if (t.solo_sessions) {
    html += `<h3 style="margin-top:16px">Hunts solo (30 dias)</h3>` + (t.solo_sessions.length
      ? `<div class="table-wrap"><table><tr><th>Quando</th><th style="text-align:right">XP</th><th style="text-align:right">Balance</th></tr>
          ${t.solo_sessions.map((s) => `<tr><td style="white-space:normal">${brDateTime(s.started_at)}</td><td style="text-align:right">${fmt(s.xp)}</td><td style="text-align:right">${fmt(s.balance)}</td></tr>`).join("")}</table></div>`
      : `<p class="muted">Nenhuma sessão solo nos últimos 30 dias.</p>`);
  }
  if (t.gear) {
    html += `<h3 style="margin-top:16px">Sets e peças</h3>` + (t.gear.sets.length
      ? t.gear.sets.map((s) => `<div class="card" style="margin:6px 0; padding:10px"><div class="row"><b>${esc(s.name)}</b><span class="muted">${s.place ? "📍 " + esc(s.place) + " · " : ""}${fmt(s.hourly)} gp/h</span></div>
          <div class="muted" style="font-size:13px">${s.items.map(esc).join(", ")}</div></div>`).join("") : `<p class="muted">Nenhum set.</p>`)
      + t.gear.items.map((i) => `<div class="card" style="margin:6px 0; padding:10px"><b>${esc(i.name)}</b> <span class="muted">${esc(i.kind)}</span>
          ${i.charges.map((c) => `<div class="muted" style="font-size:13px">${esc(T(c.label))} · ${esc(tf("{0} gp por {1}", fmt(c.cost), hrs(c.hours)))}</div>`).join("")}</div>`).join("");
  }
  if (!Object.keys(t).length) {
    html += `<p class="muted" style="margin-top:14px">Ainda não há detalhes liberados por ${esc(nome)}.</p>`;
  }
  $("#pmBody").innerHTML = html;
  if (t.xp) paintPmChart("daily");
}

document.addEventListener("click", async (e) => {
  const add = e.target.closest("#vipAddBtn"), del = e.target.closest("[data-vdel]"), req = e.target.closest("[data-vreq]"),
    off = e.target.closest("[data-voff]"), acc = e.target.closest("[data-vacc]"), dec = e.target.closest("[data-vdec]"),
    vv = e.target.closest("[data-vview]"), am = e.target.closest("[data-amigo]"), so = e.target.closest("[data-asort]"),
    ad = e.target.closest("[data-adays]");
  try {
    if (add) {
      const nome = ($("#vipAddName").value || "").trim();
      if (!nome) return;
      const feito = await api("POST", "/api/vip/add", { character: nome });
      $("#vipAddName").value = "";
      if (feito && feito.has_account === false) openInviteBox(nome);
      return loadVip();
    }
    if (del) {
      if (!confirm(`Remover ${del.dataset.vdel} da sua VIP List?`)) return;
      await api("DELETE", `/api/vip/${encodeURIComponent(del.dataset.vdel)}`);
      return loadVip();
    }
    if (req) {
      const card = req.closest("[data-vcard]");
      const scopes = [...card.querySelectorAll("[data-vsc]:checked")].map((x) => x.dataset.vsc);
      if (!scopes.length) return alert("Escolha pelo menos uma informação para pedir.");
      const nome = card.querySelector("[data-vview]").dataset.vview;
      await api("POST", `/api/vip/${encodeURIComponent(nome)}/share`, { on: true, scopes });
      return loadVip();
    }
    if (off) {
      const nome = off.closest("[data-vcard]").querySelector("[data-vview]").dataset.vview;
      if (!confirm(`Tem certeza que quer desligar o compartilhamento com ${nome}? Os detalhes somem da sua tela agora. Se ligar de novo, vai precisar pedir permissão outra vez.`)) return;
      await api("POST", `/api/vip/${encodeURIComponent(nome)}/share`, { on: false, scopes: [] });
      return loadVip();
    }
    if (acc || dec) {
      const card = (acc || dec).closest("[data-inv]");
      const id = (acc || dec).dataset.vacc || (acc || dec).dataset.vdec;
      const scopes = [...card.querySelectorAll("[data-isc]:checked")].map((x) => x.dataset.isc);
      await api("POST", `/api/vip/invites/${id}/answer`, { accept: !!acc, scopes: acc ? scopes : [] });
      return loadVip();
    }
    if (vv) { e.preventDefault(); return openVipView(vv.dataset.vview); }
    if (am) { e.preventDefault(); return am.dataset.origem === "mine" ? openPlayer(am.dataset.amigo) : openVipView(am.dataset.amigo); }
    if (so) { S.vip.sort = so.dataset.asort; return loadAmigos(); }
    if (ad) { S.vip.days = +ad.dataset.adays; return loadAmigos(); }
  } catch (err) {
    if (err.status !== 401) alert(err.message);
  }
});
