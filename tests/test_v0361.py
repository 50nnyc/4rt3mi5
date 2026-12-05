"""0.36.1: ⚖️ Main × substitutos — gp/h e XP/h do main e de cada substituto, no mesmo período."""
import unittest

import tests  # noqa: F401  # isola o banco: precisa vir antes de importar o servidor
from tests import test_v023 as v023
from tests.test_core import EXAMPLE

TOTAL = 9_278_162


class CompareTests(unittest.TestCase):
    setUp, tearDown, login = v023.SubsTests.setUp, v023.SubsTests.tearDown, v023.SubsTests.login

    def test_main_and_subs_side_by_side(self):
        hilay = self.login("Hilay", "Bobeek")
        self.assertEqual(self.client.get("/api/mysubs", headers=hilay).json()["compare"], [])  # sem substituto, sem quadro
        self.client.post("/api/mysubs", json={"name": "Bobeek"}, headers=hilay)
        h = self.client.post("/api/lootsplit", json={"raw_text": EXAMPLE, "nickname": "Hilay"}, headers=hilay).json()["hunt"]
        self.client.post(f"/api/hunt/{h['id']}/replacements", json={"merged": {"Bobeek": "Hilay"}}, headers=hilay)
        rows = self.client.get("/api/mysubs", headers=hilay).json()["compare"]
        self.assertEqual([(r["name"], r["main"]) for r in rows], [("Hilay", True), ("Bobeek", False)])
        per_hour = round((TOTAL // 3) * 3600 / h["duration_seconds"])
        self.assertEqual([r["gp_h"] for r in rows], [per_hour, per_hour])  # dividiram a mesma vaga
        self.assertEqual([r["xp_h"] for r in rows], [None, None])          # sem Hunt Analyser não há XP/h
        self.assertEqual([r["hunts"] for r in rows], [1, 1])


if __name__ == "__main__":
    unittest.main()
