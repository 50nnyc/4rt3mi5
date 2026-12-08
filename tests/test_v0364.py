"""0.36.4: telas que acompanham a troca de idioma, datas no idioma, Meus substitutos sem repetição e horas estimadas da conta."""
import json
import re
import subprocess
import unittest
from pathlib import Path

import tests  # noqa: F401  # isola o banco: precisa vir antes de importar o servidor
from tests import test_v023 as v023
from tests.test_core import EXAMPLE
from tests.test_v0363 import session_for

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "artemis" / "web"
APP = (WEB / "app.js").read_text(encoding="utf-8")
LANGS = ("en", "es", "ja", "de", "pl", "fr", "ru")


class AccountHoursTests(unittest.TestCase):
    setUp, tearDown, login = v023.SubsTests.setUp, v023.SubsTests.tearDown, v023.SubsTests.login

    def test_account_hours_are_estimated_without_hunt_analyser(self):
        hilay = self.login("Hilay", "Bobeek")
        self.client.post("/api/mysubs", json={"name": "Bobeek"}, headers=hilay)
        self.client.post("/api/lootsplit", json={"raw_text": EXAMPLE, "nickname": "Hilay"}, headers=hilay)
        a = self.client.get("/api/mysubs", headers=hilay).json()["account"]
        self.assertGreater(a["seconds"], 0)
        self.assertEqual(a["estimated_seconds"], a["seconds"])  # ninguém da conta juntou o Hunt Analyser

    def test_account_hours_are_real_with_hunt_analyser(self):
        hilay = self.login("Hilay", "Bobeek")
        self.client.post("/api/mysubs", json={"name": "Bobeek"}, headers=hilay)
        h = self.client.post("/api/lootsplit", json={"raw_text": EXAMPLE, "nickname": "Hilay"}, headers=hilay).json()["hunt"]
        r = self.client.post(f"/api/hunt/{h['id']}/session", json={"raw_text": session_for(h, "1,000,000", "1,500,000"),
                                                                  "nickname": "Hilay"}, headers=hilay)
        self.assertEqual(r.status_code, 200, r.text)
        a = self.client.get("/api/mysubs", headers=hilay).json()["account"]
        self.assertEqual(a["estimated_seconds"], 0)

    def test_net_profit_still_uses_the_set_of_each_hunt(self):
        hilay = self.login("Hilay", "Bobeek")
        self.client.post("/api/mysubs", json={"name": "Bobeek"}, headers=hilay)
        self.client.post("/api/lootsplit", json={"raw_text": EXAMPLE, "nickname": "Hilay"}, headers=hilay)
        sub = self.client.get("/api/mysubs", headers=hilay).json()["subs"][0]
        self.assertEqual((sub["with_set"], sub["missing_set"], sub["cost"]), (0, 1, 0))


class FrontTests(unittest.TestCase):
    def test_language_change_repaints_these_pages(self):
        block = APP[APP.index("I18N.onChange(async () => {"):]
        block = block[:block.index("\n});")]
        for code in ('S.page === "mysubs"', 'S.page === "reports"', "HIST[S.page]"):
            self.assertIn(code, block)

    def test_hours_are_hours_and_minutes(self):
        """Hora não tem fração: 16,75 h são 16h45."""
        start = APP.index("const hrs = (h) => {")
        fn = APP[start:APP.index("};", start) + 2]
        out = subprocess.run(["node", "-e", fn + "\nconsole.log(JSON.stringify([16.75, 20, 0.5, 1.999, 0, null].map(hrs)))"],
                             capture_output=True, text=True, check=True).stdout
        self.assertEqual(json.loads(out), ["16h45", "20h00", "0h30", "2h00", "0h00", "0h00"])
        for old in ('String(r.hours).replace(".", ",")', '"~" + fmt(r.hours)', 'String(c.hours).replace(".", ",")'):
            self.assertNotIn(old, APP)

    def test_my_subs_has_no_repeated_panel(self):
        self.assertNotIn("function msCompare", APP)
        self.assertNotIn("Ritmo da conta", APP)
        self.assertIn("function msExtra", APP)
        self.assertIn('if (!list.some((r) => r.name)) return "";', APP)  # só a vaga própria: sem a lista
        self.assertIn("d.subs.length < 2 ? \"\"", APP)                   # um substituto: sem os botões

    def test_new_strings_are_translated(self):
        keys = ["Lucro líquido est.",
                "Lucro por hora: a parte de cada um dividida pelas horas. XP por hora: só nas hunts com Hunt Analyser.",
                "verificado em {0}", "{0} gp por {1}"]
        for lang in LANGS:
            d = json.loads((WEB / f"i18n-{lang}.json").read_text(encoding="utf-8"))
            for k in keys:
                self.assertTrue(d.get(k), f"{lang}: {k}")

    def test_changelog_and_version(self):
        rel = json.loads((ROOT / "artemis" / "data" / "changelog.json").read_text(encoding="utf-8"))["releases"][0]
        self.assertEqual(rel["version"], "0.36.4")
        for lang in LANGS:
            self.assertEqual(len(rel["tr"][lang]["changes"]), len(rel["changes"]), lang)
        self.assertEqual(re.search(r'APP_VERSION = "([^"]+)"', APP).group(1), "0.36.4")


if __name__ == "__main__":
    unittest.main()
