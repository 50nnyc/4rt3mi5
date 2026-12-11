"""0.36.5: card personalizável — filtros escolhem o que aparece; o nome da hunt e a marca do site ficam sempre."""
import json
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "artemis" / "web"
APP = (WEB / "app.js").read_text(encoding="utf-8")
LANGS = ("en", "es", "ja", "de", "pl", "fr", "ru")

# o miolo do card (opções, escolhas e montagem) roda no node com o mínimo do app em volta
START = APP.index("const CARD_FMT = ")
END = APP.index("function cardSpaced(")
STUBS = r"""
const fmt = (n) => String(Math.round(n || 0));
const kk = (n) => String(Math.round(n || 0));
const T = (s) => s, tf = (s, ...a) => s.replace(/\{(\d)\}/g, (_, i) => a[+i]);
const dur = (s) => `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
const perHour = (v, secs) => (secs ? Math.round((v || 0) * 3600 / secs) : 0);
const nk = (s) => String(s).toLowerCase();
const S = { nick: "Hilay", voc: {}, prices: {} };
const isMine = (n) => nk(n) === "hilay";
const VOC_HEX = {}, vocKey = () => "";
const view = (h, name) => ({ profit: h.players.find((p) => nk(p.name) === nk(name)).profit });
const myHuntXp = (h) => (h.member_sessions || []).find((s) => isMine(s.name) && s.xp) || null;
const huntsN = (n) => `${n} hunts`, msPeriod = () => "", msReplLine = () => "";
const esc = (s) => s;
"""


def run(script: str):
    code = STUBS + APP[START:END] + "\n" + script
    out = subprocess.run(["node", "-e", code], capture_output=True, text=True, encoding="utf-8")
    if out.returncode:
        raise AssertionError(out.stderr)
    return json.loads(out.stdout)


SOLO = """const solo = { started_at: "2026-12-10T10:00:00", duration_seconds: 7200, xp: 3000000, raw_xp: 2000000, balance: 500000,
  supplies: 300000, loot_value: 900000, net_profit: 600000, damage: 1, healing: 1, damage_h: 1, healing_h: 1, level: 300,
  place: { name: "Asura Palace" }, loot: [], kills: [], gear: null };"""
HUNT = """const hunt = { kind: "hunt", started_at: "2026-12-10T10:00:00", duration_seconds: 3600, players_count: 2, profit_each: 1000,
  profit_each_per_hour: 1000, loot: 3000, supplies: 1000, transfers: [], place: null, my_gear: [], member_sessions: [],
  players: [{ name: "Hilay", damage: 10, healing: 5, balance: 1500, profit: 1000 }, { name: "Bobeek", damage: 5, healing: 5, balance: 500, profit: 1000 }] };"""
tiles = "(spec) => spec.blocks.flatMap((b) => (b.tiles || []).map((t) => t[0]))"


class CardFilterTests(unittest.TestCase):
    def test_options_without_data_fall_back(self):
        r = run(SOLO + "console.log(JSON.stringify(cardResolve('solo', solo, { time: 'active', profit: 'full' })));")
        self.assertEqual(r["time"], "total")    # sem pausa informada, "sem pausa" não vale
        self.assertEqual(r["profit"], "gross")  # sem gasto invisível, só o bruto
        self.assertEqual((r["fmt"], r["theme"], r["date"]), ("feed", "ouro", True))

    def test_hero_is_not_repeated_below(self):
        r = run(SOLO + f"const o = cardResolve('solo', solo, {{}}); const s = cardSolo(solo, o);"
                       f"console.log(JSON.stringify({{ hero: s.hero, tiles: ({tiles})(s) }}));")
        self.assertEqual(r["hero"]["label"], "Lucro bruto")
        self.assertNotIn("Lucro bruto", r["tiles"])
        self.assertNotIn("Lucro bruto/h", r["tiles"])  # o por hora já está embaixo do destaque
        for label in ("XP", "Raw XP", "XP/h", "Raw XP/h", "Tempo"):
            self.assertIn(label, r["tiles"])

    def test_full_profit_with_hidden_cost_and_active_time(self):
        r = run(SOLO + "solo.gear = { cost: 100000, pause_minutes: 30, set_name: 'Set A' };"
                       f"const o = cardResolve('solo', solo, {{ time: 'active', profit: 'full', hero: 'xp', set: true }});"
                       f"const s = cardSolo(solo, o); console.log(JSON.stringify({{ o, hero: s.hero, sub: s.sub, tiles: ({tiles})(s),"
                       "  money: s.blocks[1].tiles }));")
        self.assertEqual(r["o"]["time"], "active")
        self.assertIn("Tempo sem pausa", r["tiles"])
        money = {t[0]: t[1] for t in r["money"]}
        self.assertEqual(money["Lucro bruto"], "600000")
        self.assertEqual(money["Gasto invisível"], "−100000")
        self.assertEqual(money["Lucro líquido"], "500000")
        self.assertEqual(money["Lucro líquido/h"], "333333")  # 500k em 1h30 sem pausa
        self.assertEqual(r["hero"]["label"], "XP")
        self.assertIn("⚔️ Set A", r["sub"])

    def test_raw_only_and_hidden_parts(self):
        r = run(SOLO + f"const o = cardResolve('solo', solo, {{ xp: 'raw', profit: 'off', combat: 'off', time: 'off', name: false }});"
                       f"const s = cardSolo(solo, o); console.log(JSON.stringify({{ hero: s.hero, sub: s.sub, title: s.title, tiles: ({tiles})(s) }}));")
        self.assertEqual(r["hero"]["label"], "Raw XP")  # sem lucro, o destaque vira o XP (raw)
        self.assertEqual(r["hero"]["sub"], "1000000 Raw XP/h")
        self.assertEqual(r["tiles"], [])                  # o por hora já está no destaque: não repete
        self.assertEqual(r["sub"], [])
        self.assertEqual(r["title"], "Asura Palace")      # o nome da hunt fica sempre

    def test_party_share_equal_to_each_is_not_repeated(self):
        r = run(HUNT + f"const o = cardResolve('hunt', hunt, {{}}); const s = cardHunt(hunt, o);"
                       f"console.log(JSON.stringify({{ hero: s.hero, tiles: ({tiles})(s), o, members: s.blocks[3].rows.length }}));")
        self.assertEqual(r["hero"]["label"], "Rendeu para cada um")
        self.assertNotIn("Lucro bruto", r["tiles"])  # minha parte = cada um: aparece uma vez só
        self.assertNotIn("Cada um", r["tiles"])
        self.assertEqual(r["o"]["xp"], "off")         # sem Hunt Analyser, sem XP
        self.assertEqual(r["members"], 2)


class CardCombinationTests(unittest.TestCase):
    def test_sample_of_all_filter_combinations(self):
        """Amostra (1 a cada 997) de todas as combinações de filtros, em 3 formatos e vários tipos de dado: nada quebra,
        sai da borda, invade o rodapé, repete o destaque ou mostra o que foi escondido. Sem a variável CARD_FUZZ_STEP,
        `node tests/card_fuzz.js` passa por todas (leva uns 15 minutos)."""
        import os
        out = subprocess.run(["node", str(ROOT / "tests" / "card_fuzz.js")], capture_output=True, text=True, encoding="utf-8",
                             env={**os.environ, "CARD_FUZZ_STEP": "997"})
        self.assertEqual(out.returncode, 0, out.stderr)
        r = json.loads(out.stdout)
        self.assertEqual(r["problems"], {}, json.dumps(r["problems"], ensure_ascii=False)[:2000])
        self.assertGreater(r["stats"]["hunt"]["unique"], 1000)


class CardFrontTests(unittest.TestCase):
    def test_brand_always_and_formats(self):
        body = APP[APP.index("function cardDraw("):APP.index("function cardBlock(")]
        self.assertIn('ctx.fillText("4rt3mi5", 84, 158)', body)
        self.assertIn("artemishunt.com.br", body)
        self.assertIn('story: [1080, 1920]', APP)
        self.assertIn('4rt3mi5.card.${kind}', APP)  # escolhas guardadas por tipo de card

    def test_open_close_share_safety(self):
        """Achados da revisão: fechar antes de terminar de abrir, voltar do celular, toque duplo, imagem pronta."""
        open_ = APP[APP.index("async function openShare("):APP.index("/* 0.36.3: 🔁 card dos substitutos")]
        self.assertIn('if (CS.seq !== seq || !$("#shareCanvas")) return;', open_)  # fechou enquanto carregava
        self.assertIn("if (!c || b.disabled) return;", open_)                    # toque duplo
        self.assertIn("if (CS.seq !== open) return;", open_)                     # fechou antes de compartilhar
        self.assertIn("CS.blobTimer = setTimeout(() => cardBlobFor(ps), 500);", APP)  # uma imagem quando os toques param
        pop = APP[APP.index('window.addEventListener("popstate"'):APP.index("function updateBack()")]
        self.assertIn("if (CS.hist) { CS.hist = false; closeModal(); return; }", pop)  # voltar fecha o card
        start = APP.index("function closeModal() {")
        close = APP[start:APP.index("\n}\n", start)]
        self.assertIn("CS.skipPop = true; try { history.back(); }", close)

    def test_saved_choices_are_checked(self):
        r = run(SOLO + "const bad = [JSON.parse('\"abc\"'), [1], { fmt: 'xx', combat: 3, date: 'no', theme: null }];"
                       "console.log(JSON.stringify(bad.map((p) => cardResolve('solo', solo, p && typeof p === 'object' && !Array.isArray(p) ? p : {}))"
                       ".map((o) => [o.fmt, o.combat, o.date, o.theme])));")
        self.assertEqual(r, [["feed", "rate", True, "ouro"]] * 3)  # estragado volta ao padrão (não à 1ª opção)

    def test_texts_translated(self):
        keys = ["Personalizar o card", "Número em destaque", "Sem pausa", "XP e Raw", "Só Raw", "Completo", "Gasto invisível",
                "Lucro líquido/h", "Quem paga a quem", "Dados do {0}", "Quadrado",
                "Não coube tudo neste formato ({0}). Escolha o Story ou esconda algum item.",
                "Escolha o que aparece. O nome da hunt e a marca do 4rt3mi5 ficam sempre. Suas escolhas ficam guardadas neste aparelho."]
        for lang in LANGS:
            d = json.loads((WEB / f"i18n-{lang}.json").read_text(encoding="utf-8"))
            for k in keys:
                self.assertTrue(d.get(k), f"{lang}: {k}")

    def test_changelog(self):
        rels = json.loads((ROOT / "artemis" / "data" / "changelog.json").read_text(encoding="utf-8"))["releases"]
        rel = next(r for r in rels if r["version"] == "0.36.5")
        for lang in LANGS:
            self.assertEqual(len(rel["tr"][lang]["changes"]), len(rel["changes"]), lang)


if __name__ == "__main__":
    unittest.main()
