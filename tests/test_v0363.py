"""0.36.3: card da hunt com XP (Hunt Analyser guardado), conta main + substitutos sem contar duas vezes e card dos substitutos."""
import json
import unittest
from pathlib import Path

import tests  # noqa: F401  # isola o banco: precisa vir antes de importar o servidor
from tests import test_v023 as v023
from tests.test_core import EXAMPLE
from tests.test_session import SOLO

WEB = Path(__file__).resolve().parent.parent / "artemis" / "web"
TOTAL = 9_278_162


def session_for(h: dict, raw: str, xp: str) -> str:
    """O SOLO de exemplo no mesmo horário do lootsplit (a sessão só entra se for do mesmo período)."""
    f = lambda iso: iso.replace("T", ", ")[:20].replace("-", "-")  # noqa: E731
    head = f"Session data: From {f(h['started_at'])} to {f(h['ended_at'])}"
    body = SOLO.split("\n", 1)[1].replace("5,123,456", raw).replace("7,684,000", xp)
    return head + "\n" + body


class AccountTests(unittest.TestCase):
    setUp, tearDown, login = v023.SubsTests.setUp, v023.SubsTests.tearDown, v023.SubsTests.login

    def setup_merged(self):
        hilay = self.login("Hilay", "Bobeek")  # main Hilay; Bobeek é o outro personagem da conta
        self.client.post("/api/mysubs", json={"name": "Bobeek"}, headers=hilay)
        h = self.client.post("/api/lootsplit", json={"raw_text": EXAMPLE, "nickname": "Hilay"}, headers=hilay).json()["hunt"]
        for name, raw, xp in (("Hilay", "2,000,000", "3,000,000"), ("Bobeek", "1,000,000", "1,500,000")):
            r = self.client.post(f"/api/hunt/{h['id']}/session", json={"raw_text": session_for(h, raw, xp), "nickname": name}, headers=hilay)
            self.assertEqual(r.status_code, 200, r.text)
        self.client.post(f"/api/hunt/{h['id']}/replacements", json={"merged": {"Bobeek": "Hilay"}}, headers=hilay)
        return hilay, h

    def test_xp_from_hunt_analyser_is_kept_for_the_card(self):
        hilay, h = self.setup_merged()
        hunt = next(x for x in self.client.get("/api/hunts/Hilay", headers=hilay).json()["hunts"] if x["id"] == h["id"])
        mine = {s["name"]: s for s in hunt["member_sessions"]}
        self.assertEqual((mine["Hilay"]["xp"], mine["Hilay"]["raw_xp"]), (3_000_000, 2_000_000))
        self.assertEqual((mine["Bobeek"]["xp"], mine["Bobeek"]["raw_xp"]), (1_500_000, 1_000_000))

    def test_replaced_and_account_total_count_the_slot_once(self):
        hilay, h = self.setup_merged()
        d = self.client.get("/api/mysubs", headers=hilay).json()
        sub = d["subs"][0]
        self.assertEqual([(r["name"], r["hunts"], r["xp"]) for r in sub["replaced"]], [("Hilay", 1, 1_500_000)])
        slot = TOTAL // 3  # 4 jogadores, Bobeek e Hilay numa vaga só: divide em 3
        self.assertEqual(sub["gross"], slot)
        self.assertEqual(d["main_stats"]["gross"], slot)
        a = d["account"]
        self.assertEqual(a["gross"], slot)  # a vaga dividida entra uma vez, não duas
        self.assertEqual((a["hunts"], a["shared"]), (1, 1))
        self.assertEqual((a["xp"], a["raw_xp"]), (4_500_000, 3_000_000))  # XP é de cada personagem: soma
        self.assertEqual(a["seconds"], d["main_stats"]["seconds"])  # a hunt conta uma vez nas horas
        self.assertIsNotNone(a["raw_h"])
        self.assertEqual(sub["raw_h"], round(1_000_000 * 3600 / sub["seconds"]))

    def test_own_slot_when_no_replacement(self):
        hilay = self.login("Hilay", "Bobeek")
        self.client.post("/api/mysubs", json={"name": "Bobeek"}, headers=hilay)
        self.client.post("/api/lootsplit", json={"raw_text": EXAMPLE, "nickname": "Hilay"}, headers=hilay)
        d = self.client.get("/api/mysubs", headers=hilay).json()
        self.assertEqual([(r["name"], r["hunts"]) for r in d["subs"][0]["replaced"]], [(None, 1)])
        self.assertEqual(d["account"]["gross"], 2 * (TOTAL // 4))  # duas vagas separadas: soma as duas

    def test_no_subs_no_account(self):
        hilay = self.login("Hilay", "Bobeek")
        d = self.client.get("/api/mysubs", headers=hilay).json()
        self.assertIsNone(d["account"])
        self.assertIsNone(d["main_stats"])


class CardTests(unittest.TestCase):
    def setUp(self):
        self.js = (WEB / "app.js").read_text(encoding="utf-8")

    def test_hunt_card_has_all_xp_numbers(self):
        start = self.js.index("function drawHuntCard(")
        body = self.js[start:self.js.index("\n}\n", start)]
        for label in ('["XP", ', '["XP/h", ', '["Raw XP", ', '["Raw XP/h", '):
            self.assertIn(label, body)
        self.assertIn("myHuntXp(h)", body)

    def test_solo_card_has_raw(self):
        start = self.js.index("function drawSoloCard(")
        body = self.js[start:self.js.index("\n}\n", start)]
        self.assertIn('["Raw XP", ', body)
        self.assertIn('["Raw XP/h", ', body)

    def test_card_one_tap_and_subs_card(self):
        self.assertIn('data-share="${img}">🖼️ Card</button>', self.js)
        self.assertIn("subs: drawSubsCard", self.js)
        self.assertIn("data-ms-card", self.js)

    def test_new_texts_translated(self):
        keys = ["XP DE {0}", "CONTA · MAIN + SUBSTITUTOS", "NO LUGAR DE QUEM", "Card dos substitutos", "Main + substitutos",
                "↪ no lugar de {0}", "Quando dois personagens da conta dividem a vaga, o lucro entra uma vez só no total."]
        for lang in ("en", "es", "ja", "de", "pl", "fr", "ru"):
            d = json.loads((WEB / f"i18n-{lang}.json").read_text(encoding="utf-8"))
            for k in keys:
                self.assertTrue(d.get(k), f"{lang}: falta {k}")


if __name__ == "__main__":
    unittest.main()
