"""0.37.0: Relatórios em calendário — período ou mês com dados, dias marcados, Excel dos dias marcados, link público
(foto do relatório que vale até o dono apagar) e cópia da imagem dentro do toque."""
import json
import unittest
from pathlib import Path

import tests  # noqa: F401  # isola o banco: precisa vir antes de importar o servidor
from artemis.server import app as server
from tests import test_bosses as tb
from tests.test_core import EXAMPLE

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "artemis" / "web"
LANGS = ("en", "es", "ja", "de", "pl", "fr", "ru")


class SelectionTests(unittest.TestCase):
    def test_day_selection(self):
        rng, sel = server._report_sel(30, "", "")
        self.assertIs(rng, sel)
        rng, sel = server._report_sel(30, "2026-02", "2026-02-03,2026-02-05")
        self.assertEqual((rng.since, rng.until), ("2026-02-01", "2026-02-28"))
        self.assertTrue(sel.ok("2026-02-05T10:00:00"))
        self.assertFalse(sel.ok("2026-02-04"))
        self.assertEqual(sel.first, "2026-02-03")
        self.assertEqual(server._month_range("2026-12"), ("2026-12-01", "2026-12-31"))
        with self.assertRaises(server.HTTPException):
            server._report_sel(30, "2026-13", "")
        with self.assertRaises(server.HTTPException):
            server._report_sel(30, "", "2026-02-30")
        _, sel = server._report_sel(30, "2026-12", "2026-11-03,2026-12-05")
        self.assertEqual(sorted(sel.dates), ["2026-12-05"])  # dia fora do mês não entra nos números
        rng, _ = server._report_sel(30, "", "")
        self.assertTrue(rng.ok("2999-01-01"))  # sem teto: sessão com data de "amanhã" (outro fuso) não some


class ReportApiTests(unittest.TestCase):
    setUp, tearDown, login = tb.BossServerTests.setUp, tb.BossServerTests.tearDown, tb.BossServerTests.login

    def hardcore(self, nick="Hilay"):
        h = self.login(nick)
        self.client.post("/api/prefs/player-type", json={"player_type": "hardcore"}, headers=h)
        return h

    def test_month_dates_calendar_and_link(self):
        h = self.hardcore()
        r = self.client.post("/api/bosses/session", json={"raw_text": tb.BOSS_SOLO, "nickname": "Hilay", "mode": "solo"}, headers=h)
        self.assertEqual(r.status_code, 200, r.text)
        self.client.post("/api/bosses/session", json={"raw_text": tb.session_for("18:52:10").replace("2026-11-04", "2026-11-09"),
                                                      "nickname": "Hilay", "mode": "solo"}, headers=h)
        d = self.client.get("/api/reports/Hilay?kind=boss&month=2026-11", headers=h).json()
        self.assertEqual((d["from"], d["to"], d["month"]), ("2026-11-01", "2026-11-30", "2026-11"))
        self.assertEqual([c["day"] for c in d["calendar"]], ["2026-11-04", "2026-11-09"])
        self.assertEqual(d["calendar"][0]["boss"], 1)
        self.assertIn("2026-11", d["months"])
        self.assertEqual(d["totals"]["n"], 2)
        one = self.client.get("/api/reports/Hilay?kind=boss&month=2026-11&dates=2026-11-09", headers=h).json()
        self.assertEqual(one["totals"]["n"], 1)  # os números só dos dias marcados
        self.assertEqual(len(one["calendar"]), 2)  # o calendário continua mostrando o mês todo
        self.assertEqual(one["selection"], ["2026-11-09"])
        self.assertEqual(self.client.get("/api/reports/Hilay?kind=boss&dates=ontem", headers=h).status_code, 422)
        x = self.client.get("/api/export/Hilay?sections=bosses&month=2026-11&dates=2026-11-09", headers=h)
        self.assertEqual(x.status_code, 200)
        # link público: uma foto dos dias marcados, sem a lista de sessões nem com quem jogou
        r = self.client.post("/api/reports/Hilay/link", json={"kind": "boss", "month": "2026-11", "dates": ["2026-11-09"]}, headers=h)
        self.assertEqual(r.status_code, 200, r.text)
        token = r.json()["token"]
        self.assertEqual(r.json()["path"], f"/r/{token}")
        pub = self.client.get(f"/api/public/report/{token}").json()  # sem conta
        self.assertEqual(pub["selection"], ["2026-11-09"])
        self.assertEqual([c["day"] for c in pub["calendar"]], ["2026-11-09"])
        for k in ("rows", "mates", "place_options", "periods", "gear"):  # nem o gasto invisível
            self.assertNotIn(k, pub)
        page = self.client.get(f"/r/{token}")
        self.assertEqual(page.status_code, 200)
        self.assertIn("og:description", page.text)
        self.assertEqual(self.client.get("/r/naoexiste123").status_code, 404)
        mine = self.client.get("/api/report-links", headers=h).json()["links"]
        self.assertEqual([x["token"] for x in mine], [token])
        other = self.hardcore("Jioe")
        self.assertEqual(self.client.delete(f"/api/report-links/{token}", headers=other).status_code, 404)  # só o dono apaga
        self.assertEqual(self.client.post("/api/reports/Hilay/link", json={"kind": "boss"}, headers=other).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/report-links/{token}", headers=h).status_code, 200)
        self.assertEqual(self.client.get(f"/api/public/report/{token}").status_code, 404)
        empty = self.client.post("/api/reports/Hilay/link", json={"kind": "boss", "dates": ["2026-01-01"]}, headers=h)
        self.assertEqual(empty.status_code, 422)  # nada nesses dias


class FrontTests(unittest.TestCase):
    def setUp(self):
        self.js = (WEB / "app.js").read_text(encoding="utf-8")

    def test_calendar_and_share(self):
        for x in ("function calendarCard(", "data-rep-cd=", "data-rep-cm=", "data-rep-pick=", 'data-rep-share="link"',
                  'data-rep-share="jpeg"', "function drawCalendarImage(", "function shareImage(", "&dates=${[...R.sel]"):
            self.assertIn(x, self.js)
        self.assertNotIn("data-rep-copy=", self.js)  # o compartilhar fica num lugar só (não se repete no resumo)
        start = self.js.index("function shareImage(")
        body = self.js[start:self.js.index("\n}\n", start)]
        # copiar a imagem acontece dentro do toque: a promessa vai direto para o ClipboardItem, sem esperar antes
        copy = body[body.index('if (b.dataset.sh === "copy")'):body.index("return;", body.index('if (b.dataset.sh === "copy")'))]
        self.assertNotIn("await", copy)
        self.assertIn('"image/png": ready.then', self.js)  # o mesmo conserto no card de hunt/solo/substitutos
        self.assertTrue((WEB / "report.html").exists() and (WEB / "report.js").exists())
        self.assertNotIn("innerHTML", (WEB / "report.js").read_text(encoding="utf-8"))  # página pública só com textContent

    def test_translations_and_changelog(self):
        keys = ("Calendário", "Marcar todos os dias", "{0} dias marcados", "Link do relatório", "Copiar imagem", "Imagem do calendário")
        for lang in LANGS:
            d = json.loads((WEB / f"i18n-{lang}.json").read_text(encoding="utf-8"))
            for k in keys:
                self.assertTrue(d.get(k), f"{lang}: {k}")
        rel = next(r for r in json.loads((ROOT / "artemis" / "data" / "changelog.json").read_text(encoding="utf-8"))["releases"]
                   if r["version"] == "0.37.0")
        for lang in LANGS:
            self.assertEqual(len(rel["tr"][lang]["changes"]), len(rel["changes"]), lang)


if __name__ == "__main__":
    unittest.main()
