/* 0.36.5: passa por TODAS as combinações de filtros dos três cards (party, solo e substitutos), em todos os formatos,
   com vários tipos de dado (com/sem set, pausa, XP, loot, transferências, boss, personagem substituto...), e desenha
   cada card num canvas de mentira que anota cada texto. Falha se algo quebrar, mostrar NaN/undefined, sair da borda,
   invadir o rodapé, repetir um número do destaque ou mostrar o que foi escondido.
   Uso: node tests/card_fuzz.js  (o test_v0365 roda este arquivo). Imprime um JSON com o resumo. */
const fs = require("fs");
const path = require("path");
const APP = fs.readFileSync(path.join(__dirname, "..", "artemis", "web", "app.js"), "utf8");
const cut = (a, b) => APP.slice(APP.indexOf(a), APP.indexOf(b));

const STUBS = `
const memo = (f) => { const m = new Map(); return (n) => { let v = m.get(n); if (v === undefined) { v = f(n); m.set(n, v); } return v; }; };  // Intl é lento
const fmt = memo((n) => Number(n || 0).toLocaleString("pt-BR"));
const kk = memo((n) => Math.abs(n) >= 1e6 ? (n / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + "kk"
                : Math.abs(n) >= 1e3 ? (n / 1e3).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "k" : String(n || 0));
const dur = (s) => \`\${Math.floor((s || 0) / 3600)}h\${String(Math.floor(((s || 0) % 3600) / 60)).padStart(2, "0")}\`;
const T = (s) => s, tf = (s, ...a) => String(s).replace(/\\{(\\d)\\}/g, (_, i) => a[+i]);
const perHour = (v, secs) => (secs ? Math.round((v || 0) * 3600 / secs) : 0);
const nk = (s) => String(s).toLowerCase();
const S = { nick: "Hilay", voc: { hilay: "Royal Paladin", bobeek: "Elite Knight" }, prices: { "dragon ham": { name: "Dragon Ham" } } };
const MINE = new Set(["hilay", "bobeek"]);
const isMine = (n) => MINE.has(nk(n));
const VOC_HEX = { rp: "#4caf50", ek: "#e57373" }, vocKey = (v) => (v === "Royal Paladin" ? "rp" : v === "Elite Knight" ? "ek" : "");
const view = (h, name) => { const me = h.players.find((p) => nk(p.name) === nk(name)); return { profit: me && me.profit != null ? me.profit : h.profit_each }; };
const huntsN = (n) => (n === 1 ? "1 hunt" : n + " hunts");
const msPeriod = (days) => (days ? "Últimos " + days + " dias" : "Desde o início");
const msReplLine = (s) => (s.replaced || []).map((r) => r.name || "vaga própria").join(" · ");
const esc = (s) => String(s);
function myHuntXp(h) {
  const list = (h.member_sessions || []).filter((s) => isMine(s.name) && (s.xp || s.raw_xp));
  return list.find((s) => nk(s.name) === nk(S.nick)) || list[0] || null;
}
`;
const CODE = STUBS + cut("function rr(ctx,", "const perHour = ") + cut("/* ---------- 0.36.5: 🎨 card personalizável", "/* --- a janela: prévia ao vivo + filtros --- */");

/* canvas de mentira: guarda cada texto com a posição e a largura estimada (a mesma conta do fitFont) */
function mockCtx(log) {
  let size = 10;
  const grad = () => ({ addColorStop() {} });
  const ctx = {
    textAlign: "left", fillStyle: "", strokeStyle: "", lineWidth: 1, textBaseline: "", shadowColor: "", shadowBlur: 0, letterSpacing: "0px",
    set font(f) { this._f = f; const m = /(\d+(?:\.\d+)?)px/.exec(f); size = m ? +m[1] : size; }, get font() { return this._f; },
    measureText(t) { return { width: [...String(t)].length * size * 0.56 }; },
    fillText(t, x, y) { log.push({ t: String(t), x, y, w: this.measureText(t).width, align: this.textAlign, size }); },
    fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, save() {}, restore() {}, translate() {}, rotate() {},
    arc() {}, fill() {}, arcTo() {}, closePath() {}, createRadialGradient: grad, createLinearGradient: grad,
  };
  return ctx;
}

const HARNESS = `
let inBlock = false;
const origBlock = cardBlock;
cardBlock = function (...a) { inBlock = true; try { return origBlock(...a); } finally { inBlock = false; } };
module.exports = { CARD_FMT, CARD_LOOK, CARD_OPTS, CARD_THEME, cardResolve, cardSolo, cardHunt, cardSubs, cardDraw,
  setMine: (names) => { MINE.clear(); names.forEach((n) => MINE.add(n)); }, isInBlock: () => inBlock };
`;
const mod = { exports: {} };
new Function("module", CODE + HARNESS)(mod);
const C = mod.exports;

/* --- dados de exemplo (cada um puxa um caminho diferente) --- */
const base = { started_at: "2026-12-10T10:00:00", duration_seconds: 7200, place: { id: 1, name: "Asura Palace" } };
const FIX = {
  solo: [
    { ...base, name: "Bobeek", xp: 3100000, raw_xp: 2070000, balance: 843600, supplies: 336000, loot_value: 79500, net_profit: -256513, damage: 8e6, healing: 1e6,
      damage_h: 5e6, healing_h: 1.5e6, level: 312, gear: null,
      loot: [{ key: "dragon ham", count: 4, value: 40000 }, { key: "platinum coin", count: 354, value: 35400 }, { key: "x", count: 1, value: 100 }, { key: "y", count: 1, value: 0 }],
      kills: [{ key: "frost dragon", count: 143 }, { key: "dawnfire asura", count: 122 }, { key: "dragon", count: 35 }, { key: "a", count: 1 }, { key: "b", count: 1 }, { key: "c", count: 1 }] },
    { ...base, place: null, xp: 0, raw_xp: 0, balance: 0, supplies: 0, loot_value: 0, net_profit: 0, damage: 0, healing: 0, damage_h: 0, healing_h: 0,
      gear: { cost: 120000, pause_minutes: 30, set_name: "Set de fogo com nome bem comprido para ver se cabe", hours: 1.5 }, loot: [], kills: [] },
    { ...base, duration_seconds: 60, xp: 987654321, raw_xp: 0, balance: -12345678901, supplies: 99999999999, loot_value: 1, net_profit: 99999999999, damage: 1, healing: 0,
      damage_h: 1, healing_h: 0, level: 2000, gear: { cost: 5, pause_minutes: 9999, set_name: "S", hours: 0 },
      loot: [{ key: "um item com um nome muito muito muito comprido de verdade", count: 123456, value: 99999999 }], kills: [{ key: "uma criatura com nome enorme também", count: 9999999 }] },
  ],
  hunt: [],
  subs: [],
};
const P = (name, o = {}) => ({ name, is_leader: false, loot: 1000, supplies: 500, balance: 500, damage: 1000, healing: 100, profit: 300, ...o });
FIX.hunt.push(
  { ...base, kind: "hunt", players_count: 4, profit_each: 3102750, profit_each_per_hour: 2070000, loot: 14000000, supplies: 1590000, balance: 12410000,
    transfers: [], my_gear: [], member_sessions: [],
    players: [P("Hilay", { profit: 3102750 }), P("Reserva Vip", { profit: 3102750 }), P("Vcte", { is_leader: true, profit: 3102750 }), P("Bobeek", { profit: 3102750 })] },
  { ...base, place: null, kind: "hunt", players_count: 12, profit_each: -50000, profit_each_per_hour: -25000, loot: 1, supplies: 600000, balance: -599999,
    transfers: [{ payer: "Hilay", receiver: "Fulano", amount: 100000, paid_at: "2026-12-10" }, { payer: "Beltrano Com Nome Grande", receiver: "Hilay", amount: 5 }],
    my_gear: [{ name: "Hilay", set_name: "Set", hours: 1.5, cost: 200000, pause_minutes: 30 }],
    member_sessions: [{ name: "Hilay", xp: 4500000, raw_xp: 3000000, duration_seconds: 7000 }, { name: "Outro", xp: 100, raw_xp: 0, duration_seconds: 0 }],
    players: Array.from({ length: 12 }, (_, i) => P(i === 0 ? "Hilay" : "Jogador " + i, { damage: i * 100, healing: 0, profit: i === 3 ? 0 : -50000, merged_into: i === 3 ? "Jogador 2" : undefined })) },
  // eu sou o substituto que dividiu a vaga com outro (merged_into): a minha parte é a da vaga
  { ...base, kind: "hunt", players_count: 3, profit_each: 900000, profit_each_per_hour: 450000, loot: 3e6, supplies: 3e5, balance: 2.7e6, transfers: [], my_gear: [],
    member_sessions: [{ name: "Bobeek", xp: 1e6, raw_xp: 7e5, duration_seconds: 7200 }],
    players: [P("Bobeek", { profit: 0, merged_into: "Fulano" }), P("Fulano", { profit: 900000 }), P("Ciclano", { profit: 900000 })] },
  // lootsplit de boss, sem nada meu
  { ...base, place: null, kind: "boss", players_count: 2, profit_each: 0, profit_each_per_hour: 0, transfers: [], my_gear: [], member_sessions: [],
    players: [P("Estranho", { damage: undefined, healing: undefined, balance: undefined, profit: undefined }), P("Outro", { damage: 0, healing: 0 })] },
);
const ms = (name, o = {}) => ({ name, hunts: 10, seconds: 60300, estimated_seconds: 0, with_session: 3, xp: 5e6, raw_xp: 3e6, gross: 35270000, shared: 0,
  hours: 16.75, gp_h: 2110000, xp_h: 300000, raw_h: 200000, replaced: [], ...o });
FIX.subs.push(
  { days: 0, main_stats: ms("Bobeek"), subs: [ms("Hilay", { replaced: [{ name: "Bobeek", hunts: 3, seconds: 9000, gross: 1e6, xp: 1e5 }, { name: null, hunts: 7, seconds: 9000, gross: 1e6, xp: 0 }] })],
    account: { hunts: 11, seconds: 70000, estimated_seconds: 0, session_seconds: 60000, xp: 1e7, raw_xp: 6e6, gross: 68460000, shared: 1, hours: 19.4, gp_h: 3.5e6, xp_h: 6e5, raw_h: 3.6e5 } },
  { days: 30, main_stats: ms("Bobeek", { xp: 0, raw_xp: 0, xp_h: null, raw_h: null, gp_h: null }),
    subs: [1, 2, 3, 4, 5].map((i) => ms("Sub " + i, { xp: 0, raw_xp: 0, xp_h: null, gross: -i * 1000, gp_h: null })),
    account: { hunts: 1, seconds: 0, estimated_seconds: 0, session_seconds: 0, xp: 0, raw_xp: 0, gross: 0, shared: 0, hours: 0, gp_h: null, xp_h: null, raw_h: null } },
);

/* --- todas as combinações (o tema só muda as cores: um tema basta para a conta de posição) --- */
const STEP = +process.env.CARD_FUZZ_STEP || 1;  // o teste rápido pula combinações; sem a variável, passa por todas
let n = 0;
function* combos(kind) {
  // formato: cada card é desenhado nos 3; tema: só muda as cores; data: alterna ligada/desligada a cada combinação
  const opts = C.CARD_OPTS[kind];
  const choices = opts.map((o) => (o.ch ? o.ch.map(([v]) => v) : [true, false]));
  const idx = choices.map(() => 0);
  for (;;) {
    if (++n % STEP === 0) {
      const pref = { date: n % 2 === 0 };
      for (let i = 0; i < opts.length; i++) pref[opts[i].k] = choices[i][idx[i]];
      yield pref;
    }
    let i = 0;
    while (i < idx.length && ++idx[i] === choices[i].length) { idx[i] = 0; i++; }
    if (i === idx.length) return;
  }
}
const BAD = /NaN|undefined|null|\[object|Infinity/;
const problems = {};  // erro -> quantas vezes e até 3 exemplos
const report = (msg, ctx) => { const p = problems[msg] || (problems[msg] = { count: 0, examples: [] }); p.count++; if (p.examples.length < 3) p.examples.push(ctx); };
/* o desenho depende só da arrumação (blocos, quantidades e tamanho dos textos): cada arrumação é desenhada uma vez */
const layoutKey = (spec) => JSON.stringify([spec.title.length, spec.sub.join(" · ").length, !!spec.when, spec.hero && [spec.hero.label.length, spec.hero.value.length, (spec.hero.sub || "").length],
  spec.blocks.map((b) => [b.title && b.title.length, b.note && b.note.length, (b.tiles || []).map((t) => [t[0].length, t[1].length]),
    (b.rows || []).map((r) => [r.name.length, (r.right || "").length, (r.sub || "").length, r.bar != null, !!r.dot]), b.more || 0])]);
const drawn = new Set();
const stats = {};
for (const kind of ["solo", "hunt", "subs"]) {
  const build = { solo: C.cardSolo, hunt: C.cardHunt, subs: C.cardSubs }[kind];
  stats[kind] = { prefs: 0, unique: 0, drawn: 0 };
  FIX[kind].forEach((obj, fi) => {
    for (const mine of kind === "hunt" ? [["hilay", "bobeek"], []] : [["hilay", "bobeek"]]) {
      C.setMine(mine);
      const seen = new Set();
      for (const pref of combos(kind)) {
        stats[kind].prefs++;
        let o;
        try { o = C.cardResolve(kind, obj, pref); } catch (e) { report("cardResolve quebrou: " + e.message, { kind, fi, pref }); continue; }
        const key = JSON.stringify(o);
        if (seen.has(key)) continue;
        seen.add(key);
        stats[kind].unique++;
        // a escolha da pessoa vale, a não ser que não exista o dado
        for (const opt of [...C.CARD_LOOK, ...C.CARD_OPTS[kind]]) {
          if (!(opt.k in pref) || (opt.need && !opt.need(obj))) continue;
          const why = opt.why ? opt.why(obj)(pref[opt.k]) : "";
          if (!why && o[opt.k] !== pref[opt.k]) report("a escolha não foi respeitada: " + opt.k, { kind, fi, pref: pref[opt.k], got: o[opt.k] });
        }
        let spec;
        try { spec = build(obj, o); } catch (e) { report("montar o card quebrou: " + e.message, { kind, fi, o }); continue; }
        if (!spec.title || BAD.test(spec.title)) report("título vazio", { kind, fi, o });
        // o destaque não se repete embaixo
        const labels = spec.blocks.flatMap((b) => (b.tiles || []).map((t) => t[0]));
        const dup = labels.find((l, i) => labels.indexOf(l) !== i);
        if (dup) report("número repetido: " + dup, { kind, fi, o });
        if (spec.hero && labels.includes(spec.hero.label)) report("destaque repetido embaixo: " + spec.hero.label, { kind, fi, o });
        // o que foi escondido não aparece
        if (o.date === false && spec.when) report("data aparece escondida", { kind, fi });
        if ((o.xp === "off") && labels.some((l) => /XP/.test(l))) report("XP aparece escondido", { kind, fi, o, labels });
        if (o.xp === "raw" && labels.some((l) => l === "XP" || l === "XP/h")) report("XP aparece em só raw", { kind, fi, labels });
        if (o.xp === "xp" && labels.some((l) => /Raw/.test(l))) report("Raw aparece em só XP", { kind, fi, labels });
        if (o.xpRate === false && labels.some((l) => /XP\/h/.test(l))) report("XP/h aparece desligado", { kind, fi, labels });
        const subs = spec.blocks.flatMap((b) => (b.rows || []).map((r) => (r.sub || "") + " " + (r.right || "")));
        if (kind === "subs" && o.xp === "raw" && subs.some((x) => / XP\/h/.test(x) && !/Raw XP\/h/.test(x))) report("XP/h normal em só raw (linhas)", { kind, fi, subs });
        if (kind === "subs" && o.xp === "off" && subs.some((x) => /XP/.test(x))) report("XP nas linhas com XP escondido", { kind, fi, subs });
        const merged = new Set((obj.players || []).filter((p) => p.merged_into).map((p) => p.name));
        if (kind === "hunt" && o.mProfit && spec.blocks[3].rows.some((r) => merged.has(r.name.replace(" 👑", "")) && /lucro/.test(r.right + " " + r.sub))) report("lucro 0 de quem dividiu a vaga", { kind, fi });
        if (kind === "hunt" && fi === 2 && (o.hero === "mine") && spec.hero && /\+0 gp/.test(spec.hero.value)) report("minha parte 0 na vaga dividida", { kind, fi, hero: spec.hero });
        if ((o.profit === "off" || o.profit === false) && labels.some((l) => /^Lucro|Gasto/.test(l))) report("lucro aparece escondido", { kind, fi, labels });
        if (o.profit === "gross" && labels.some((l) => /líquido|Gasto/.test(l))) report("líquido em só bruto", { kind, fi, labels });
        if (o.profit === "net" && labels.some((l) => /bruto|Gasto/.test(l))) report("bruto em só líquido", { kind, fi, labels });
        if (o.profitRate === false && labels.some((l) => /^Lucro.*\/h$/.test(l))) report("lucro/h aparece desligado", { kind, fi, labels });
        if ((o.time === "off" || o.time === false) && labels.some((l) => /^Tempo|^Horas/.test(l))) report("tempo aparece escondido", { kind, fi, labels });
        if (o.time === "off" && spec.hero && spec.hero.label === "Tempo de hunt") report("tempo no destaque escondido", { kind, fi });
        if (kind === "solo" && o.name && obj.name && !spec.sub.includes(obj.name)) report("card solo com o nome errado", { kind, fi, sub: spec.sub });
        if (kind === "solo" && o.name === false && spec.sub.some((x) => /Hilay|Bobeek|Level/.test(x))) report("nome aparece escondido", { kind, fi });
        // desenha em todos os formatos (uma vez por arrumação)
        const lk = kind + layoutKey(spec);
        if (drawn.has(lk) || process.env.CARD_FUZZ_NODRAW) continue;
        drawn.add(lk); stats[kind].drawn++;
        for (const fmtk of Object.keys(C.CARD_FMT)) {
          const [W, H] = C.CARD_FMT[fmtk], log = [];
          const ctx = mockCtx(log);
          const origFill = ctx.fillText;
          ctx.fillText = function (t, x, y) { origFill.call(this, t, x, y); log[log.length - 1].block = C.isInBlock(); };
          let cutList;
          try { cutList = C.cardDraw(ctx, W, H, spec, C.CARD_THEME.ouro); } catch (e) { report("desenhar quebrou: " + e.message, { kind, fi, fmtk, o }); continue; }
          if (!Array.isArray(cutList)) report("cardDraw sem a lista do que não coube", { kind, fi });
          if (!log.some((l) => l.t === "4rt3mi5") || !log.some((l) => /artemishunt\.com\.br/.test(l.t))) report("sem a marca do site", { kind, fi, fmtk });
          if (!log.some((l) => l.t === spec.title)) report("sem o nome da hunt", { kind, fi, fmtk });
          for (const l of log) {
            if (BAD.test(l.t)) report("texto estranho: " + l.t, { kind, fi, fmtk, o });
            const x0 = l.align === "right" ? l.x - l.w : l.align === "center" ? l.x - l.w / 2 : l.x;
            if (x0 < 40 || x0 + l.w > W - 40) report("texto sai da borda", { kind, fi, fmtk, t: l.t, x0: Math.round(x0), w: Math.round(l.w), size: l.size });
            if (l.y > H - 40 || l.y < 40) report("texto fora do card", { kind, fi, fmtk, t: l.t, y: l.y });
            if (l.block && l.y > H - 124) report("bloco invade o rodapé", { kind, fi, fmtk, t: l.t, y: Math.round(l.y), H, o });
            if (l.size < 16) report("letra pequena demais", { kind, fi, fmtk, t: l.t, size: l.size });
          }
        }
      }
    }
  });
}
console.log(JSON.stringify({ stats, problems }, null, 1));
