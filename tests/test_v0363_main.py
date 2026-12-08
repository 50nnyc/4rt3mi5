"""0.36.3: a caixa de substituições sempre mostra o main ligado ao substituto, mesmo quando o main não está na PT."""
import unittest
from pathlib import Path

import tests  # noqa: F401  # isola o banco: precisa vir antes de importar o servidor
from tests import test_v023 as v023
from tests.test_core import EXAMPLE

WEB = Path(__file__).resolve().parent.parent / "artemis" / "web"
SEM_HILAY = EXAMPLE.replace("Hilay\n", "Kaelz\n")  # a PT sem o main da conta


class MainOfSubTests(unittest.TestCase):
    setUp, tearDown, login = v023.SubsTests.setUp, v023.SubsTests.tearDown, v023.SubsTests.login

    def upload(self, text):
        acc = self.login("Hilay", "Bobeek")  # main Hilay; Bobeek é o substituto da conta
        self.client.post("/api/mysubs", json={"name": "Bobeek"}, headers=acc)
        r = self.client.post("/api/lootsplit", json={"raw_text": text, "nickname": "Bobeek"}, headers=acc)
        self.assertEqual(r.status_code, 200, r.text)
        return acc, r.json()["hunt"]

    def test_main_comes_with_the_hunt_even_when_absent(self):
        _, h = self.upload(SEM_HILAY)
        self.assertEqual(h["sub_mains"], {"Bobeek": "Hilay"})
        self.assertEqual(h["repl_suggest"], {})  # o main não está na PT: não há vaga para juntar

    def test_main_in_party_too(self):
        _, h = self.upload(EXAMPLE)
        self.assertEqual(h["sub_mains"], {"Bobeek": "Hilay"})
        self.assertEqual(h["repl_suggest"], {"Bobeek": "Hilay"})

    def test_played_for_main_goes_to_the_right_place(self):
        acc, h = self.upload(SEM_HILAY)
        r = self.client.post(f"/api/hunt/{h['id']}/replacements", json={"played_for": {"Bobeek": "Hilay"}}, headers=acc)
        self.assertEqual(r.status_code, 200, r.text)
        hunt = r.json()["hunt"]
        self.assertEqual(hunt["tags"]["Bobeek"]["sub"], {"auto": False, "for": "Hilay"})
        self.assertEqual(hunt["replacements"], {})  # não junta vaga: o main não estava na divisão
        self.assertEqual(hunt["profit_each"], 9_278_162 // 4)
        d = self.client.get("/api/mysubs", headers=acc).json()
        self.assertEqual([(r["name"], r["hunts"]) for r in d["subs"][0]["replaced"]], [("Hilay", 1)])
        self.assertEqual(d["account"]["hunts"], 1)  # a hunt do substituto entra na conta do main

    def test_only_the_linked_main(self):
        acc, h = self.upload(SEM_HILAY)
        url = f"/api/hunt/{h['id']}/replacements"
        self.assertEqual(self.client.post(url, json={"played_for": {"Bobeek": "Outro Nick"}}, headers=acc).status_code, 422)
        self.assertEqual(self.client.post(url, json={"played_for": {"Bobeek": "Jioe"}}, headers=acc).status_code, 422)
        self.assertEqual(self.client.post(url, json={"played_for": {"Jioe": "Hilay"}}, headers=acc).status_code, 422)

    def test_front_lists_the_main_always(self):
        js = (WEB / "app.js").read_text(encoding="utf-8")
        self.assertIn('tf("⭐ no lugar de {0} (main, não veio)", m)', js)
        self.assertIn('tf("⭐ no lugar de {0} (main)", m)', js)
        self.assertIn("{ merged, absent, played_for }", js)


if __name__ == "__main__":
    unittest.main()
