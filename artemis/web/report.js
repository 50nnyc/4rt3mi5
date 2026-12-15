/* 0.37.0: página do link público de um relatório. Tudo entra na tela por textContent (nada de HTML vindo do servidor). */
(function () {
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => Number(n || 0).toLocaleString("pt-BR");
  const kk = (n) => {
    const a = Math.abs(n || 0), s = n < 0 ? "−" : "";
    return a >= 1e6 ? `${s}${(a / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}kk` : a >= 1e3 ? `${s}${Math.round(a / 1e3)}k` : `${s}${a}`;
  };
  const gp = (n) => `${n < 0 ? "−" : ""}${fmt(Math.abs(n || 0))} gp`;
  const br = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : "");
  const dur = (s) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return `${h}h${String(m).padStart(2, "0")}`; };
  const KIND = { all: "🌐 Tudo", hunts: "🤝 Party + Solo", party: "👥 Party", solo: "🧍 Solo", boss: "👑 Boss", drops: "💎 Drops" };
  const token = location.pathname.split("/").filter(Boolean).pop() || "";

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function section(title, rows) {
    if (!rows.length) return;
    const c = el("div", "card");
    c.appendChild(el("b", null, title));
    const box = el("div"); box.style.marginTop = "6px";
    rows.forEach(([l, r, cls]) => { const row = el("div", "row"); row.append(el("span", null, l), el("b", cls || null, r)); box.appendChild(row); });
    c.appendChild(box);
    $("lists").appendChild(c);
  }
  function calendar(d) {
    const box = $("cal");
    const drops = d.kind === "drops";
    const byDay = new Map((d.calendar || []).map((c) => [c.day, c]));
    const days = d.selection && d.selection.length ? d.selection : [...byDay.keys()];
    if (!days.length) { box.appendChild(el("p", "muted", "Sem dias com registro.")); return; }
    const months = [...new Set(days.map((x) => x.slice(0, 7)))].sort();
    const chosen = new Set(days);
    const wd = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
    for (const m of months) {
      const wrap = el("div", "month");
      const first = new Date(`${m}-01T12:00:00Z`);
      wrap.appendChild(el("b", null, first.toLocaleDateString("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" })));
      const grid = el("div", "grid");
      wd.forEach((w) => grid.appendChild(el("div", "wd", w)));
      for (let i = 0; i < first.getUTCDay(); i++) grid.appendChild(el("div", "day off"));
      const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
      for (let n = 1; n <= last; n++) {
        const day = `${m}-${String(n).padStart(2, "0")}`, row = byDay.get(day), on = chosen.has(day) && row;
        const cell = el("div", "day" + (on ? " has" : ""));
        cell.appendChild(el("span", "n", String(n)));
        if (on) { const v = drops ? row.value : row.net; cell.appendChild(el("span", "v " + (v < 0 ? "neg" : "pos"), kk(v))); }
        grid.appendChild(cell);
      }
      wrap.appendChild(grid);
      box.appendChild(wrap);
    }
  }
  function paint(d) {
    document.title = `4rt3mi5 · Relatório de ${d.name}`;
    $("title").textContent = `Relatório de ${d.name}`;
    const scope = d.selection && d.selection.length ? `${d.selection.length} dias escolhidos (${br(d.selection[0])} → ${br(d.selection[d.selection.length - 1])})`
      : `${br(d.from) || "início"} → ${br(d.to)}`;
    $("meta").textContent = `${KIND[d.kind] || d.kind} · ${scope}${d.place ? ` · 📍 ${d.place}` : ""}`;
    const t = d.totals || {};
    const drops = d.kind === "drops";
    $("bigLabel").textContent = drops ? "Valor total dos drops" : "Lucro líquido";
    const big = drops ? (t.loot_value || 0) + (t.boss_value || 0) : t.net || 0;
    $("big").textContent = gp(big);
    if (big < 0) $("big").classList.add("neg");
    $("bigSub").textContent = drops ? `${fmt(t.items)} itens · ${fmt(t.rare)} raros` : `${fmt(t.n)} sessões · ${dur(t.seconds || 0)}${t.xp ? ` · ${fmt(t.xp_h)} XP/h` : ""}`;
    const k = drops ? [["Itens", fmt(t.items)], ["Tipos", fmt(t.unique)], ["Raros", fmt(t.rare)], ["Valor dos raros", gp(t.rare_value)]]
      : [["Sessões", fmt(t.n)], ["Horas", dur(t.seconds || 0)], ["Lucro/h", `${gp(t.net_h)}/h`], ["XP", fmt(t.xp)], ["XP/h", fmt(t.xp_h)]];
    if (!drops && t.boss_kills) k.push(["Bosses mortos", fmt(t.boss_kills)]);
    k.forEach(([a, b]) => { const x = el("div", "kpi"); x.append(el("span", null, a), el("b", null, b)); $("kpis").appendChild(x); });
    calendar(d);
    const HL = { best_day: "🏆 Melhor dia", best_xp_day: "⭐ Dia com mais XP", best_hunt: "💰 Melhor sessão", best_rate: "⚡ Melhor ritmo", longest: "⏱️ Sessão mais longa" };
    section("🏅 Destaques", (d.highlights || []).filter((h) => HL[h.key]).map((h) => [HL[h.key],
      `${br(h.day)}${h.place ? ` · ${h.place}` : ""} · ${h.key === "best_xp_day" ? `${fmt(h.value)} XP` : h.key === "longest" ? dur(h.value) : gp(h.value) + (h.key === "best_rate" ? "/h" : "")}`]));
    section("📍 Hunts", (d.places || []).map((p) => [p.place, `${gp(p.net)} · ${kk(p.net_h)}/h`, p.net < 0 ? "neg" : ""]));
    section("👑 Bosses", (d.bosses || []).map((b) => [b.name, `${fmt(b.kills)}x`]));
    section("📦 Itens que mais valeram", (d.items || []).map((i) => [`${fmt(i.count)}x ${i.name}`, gp(i.value)]));
    section("💎 Drops raros", (d.rare || []).map((r) => [`${r.name}${r.boss ? ` · ${r.boss}` : ""}`, `${br(r.day)} · ${gp(r.value)}`]));
    $("loading").classList.add("hidden");
    $("view").classList.remove("hidden");
  }
  fetch(`/api/public/report/${encodeURIComponent(token)}`)
    .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error((d.detail && d.detail.message) || (typeof d.detail === "string" && d.detail) || "Esse link não existe mais."); return d; })
    .then(paint)
    .catch((e) => { $("loading").classList.add("hidden"); $("closedMsg").textContent = e.message; $("closed").classList.remove("hidden"); });
})();
