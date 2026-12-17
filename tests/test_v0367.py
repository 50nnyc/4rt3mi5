"""0.36.7: substituto da própria conta no lootsplit, Hunt Analyser dentro do card e Input Analyser no lootsplit de bosses."""
import json
import unittest
from pathlib import Path

import tests  # noqa: F401  # isola o banco: precisa vir antes de importar o servidor
from artemis.server import app as server
from tests import test_bosses as tb
from tests import test_v023 as v023
from tests.test_core import EXAMPLE
from tests.test_revamp import INPUT_1

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "artemis" / "web"
LANGS = ("en", "es", "ja", "de", "pl", "fr", "ru")


class OwnAltTests(unittest.TestCase):
    setUp, tearDown, login = v023.SubsTests.setUp, v023.SubsTests.tearDown, v023.SubsTests.login

    def test_own_alt_can_play_for_main_without_registering_first(self):
        # o caso do Erethdor: main fora da PT, outro personagem da conta jogou no lugar dele
        h = self.login("Erethdor", "Hilay")
        hunt = self.client.post("/api/lootsplit", json={"raw_text": EXAMPLE, "nickname": "Hilay"}, headers=h).json()["hunt"]
        self.assertEqual(hunt["alt_mains"], {"Hilay": "Erethdor"})
        self.assertEqual(hunt["sub_mains"], {})  # ainda não cadastrado: aparece a opção, sem vir marcada
        r = self.client.post(f"/api/hunt/{hunt['id']}/replacements", json={"played_for": {"Hilay": "Erethdor"}}, headers=h)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["hunt"]["tags"]["Hilay"]["sub"]["for"], "Erethdor")
        subs = self.client.get("/api/mysubs", headers=h).json()
        self.assertEqual([s["name"] for s in subs["subs"]], ["Hilay"])  # entrou sozinho em Meus substitutos

    def test_other_accounts_main_still_needs_registration(self):
        self.login("Bobeek Main", "Bobeek")  # conta de outra pessoa, sem cadastrar o Bobeek como substituto
        h = self.login("Hilay")
        hunt = self.client.post("/api/lootsplit", json={"raw_text": EXAMPLE, "nickname": "Hilay"}, headers=h).json()["hunt"]
        self.assertEqual(hunt["alt_mains"], {})  # não mostra de quem é o personagem dos outros
        r = self.client.post(f"/api/hunt/{hunt['id']}/replacements", json={"played_for": {"Bobeek": "Bobeek Main"}}, headers=h)
        self.assertEqual(r.status_code, 422)


class BossInputTests(unittest.TestCase):
    setUp, tearDown, login = tb.BossServerTests.setUp, tb.BossServerTests.tearDown, tb.BossServerTests.login

    def test_input_analyser_on_boss_lootsplit(self):
        h = self.login("Hilay")
        boss = self.client.post("/api/bosses/lootsplit", json={"raw_text": EXAMPLE, "nickname": "Hilay"}, headers=h).json()["hunt"]
        url = f"/api/bosses/hunt/{boss['id']}/input"
        body = {"raw_text": INPUT_1, "nickname": "Hilay", "confirm": True}
        self.client.post("/api/prefs/player-type", json={"player_type": "novato"}, headers=h)
        self.assertEqual(self.client.post(url, json=body, headers=h).status_code, 403)  # Player Novato não junta (igual às hunts)
        self.client.post("/api/prefs/player-type", json={"player_type": "comum"}, headers=h)
        r = self.client.post(url, json=body, headers=h)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual([i["name"] for i in r.json()["hunt"]["inputs"]], ["Hilay"])
        self.assertEqual(self.client.post(url, json=body, headers=h).status_code, 409)  # salvou, não edita
        fora = self.login("Alguem Fora")
        self.assertEqual(self.client.post(url, json={**body, "nickname": "Alguem Fora"}, headers=fora).status_code, 403)
        lista = self.client.get("/api/bosses/Hilay", headers=h).json()["hunts"]
        self.assertEqual(next(x for x in lista if x["id"] == boss["id"])["inputs"][0]["name"], "Hilay")
        self.client.delete(f"/api/bosses/hunt/{boss['id']}", headers=h)  # apagar a luta leva o Input Analyser junto
        left = server.store._conn.execute("SELECT COUNT(*) FROM damage_inputs WHERE kind = 'boss' AND ref_id = ?", (boss["id"],)).fetchone()[0]
        self.assertEqual(left, 0)


class FrontTests(unittest.TestCase):
    def setUp(self):
        self.js = (WEB / "app.js").read_text(encoding="utf-8")

    def test_own_analyser_inside_hunt_card(self):
        self.assertIn("html: () => historyItem(h, nick, own) };", self.js)
        self.assertNotIn('class="card hi-sub"', self.js)  # não há mais o card solto embaixo
        start = self.js.index("function historyItem(")
        item = self.js[start:self.js.index("\n}\n", start)]
        # 0.38.1: o acerto vem primeiro; juntar o seu Hunt Analyser fica no quadro "Complete a sua parte", logo depois
        self.assertLess(item.index("settleBoard(h, name)"), item.index("completeBox(h)"))
        self.assertLess(item.index("completeBox(h)"), item.index("partyShared(h)"))

    def test_flow_says_which_hunt_and_boss_input(self):
        self.assertIn("(Flow.direct ? flowHuntLabel() : \"\")", self.js)
        self.assertIn('data-add="boss:${h.id}:input"', self.js)
        self.assertIn('Flow.kind === "boss" ? `/api/bosses/hunt/${Flow.id}`', self.js)
        self.assertIn("alt_mains", self.js)

    def test_translations_and_changelog(self):
        for lang in LANGS:
            d = json.loads((WEB / f"i18n-{lang}.json").read_text(encoding="utf-8"))
            for k in ("Meu Input Analyser desta luta", "Input Analyser da luta", "{0} jogadores", "Quem paga a quem"):
                self.assertTrue(d.get(k), f"{lang}: {k}")
        rel = next(r for r in json.loads((ROOT / "artemis" / "data" / "changelog.json").read_text(encoding="utf-8"))["releases"]
                   if r["version"] == "0.36.7")
        for lang in LANGS:
            self.assertEqual(len(rel["tr"][lang]["changes"]), len(rel["changes"]), lang)


if __name__ == "__main__":
    unittest.main()
