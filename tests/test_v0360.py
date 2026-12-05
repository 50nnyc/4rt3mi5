"""0.36.0: 🔁 Meus substitutos — cadastro, sugestão no lootsplit, substituto e substituído numa parte só, e o dashboard."""
import unittest
from datetime import date, timedelta

import tests  # noqa: F401  # isola o banco: precisa vir antes de importar o servidor
from artemis.core.report import apply_rules, report_from_text
from artemis.server import app as server
from tests.test_core import EXAMPLE
from tests import test_v023 as v023

TOTAL = 9_278_162  # Bobeek 271.551 · Hilay 6.726.875 · Jioe −204.839 · Vcte 2.484.575


class MergedSplitTests(unittest.TestCase):
    def test_sub_and_replaced_share_one_slot(self):
        r = apply_rules(report_from_text(EXAMPLE), {"excluded": [], "fixed": {}, "merged": {"bobeek": "Hilay"}})
        self.assertEqual(r["profit_each"], TOTAL // 3)
        self.assertEqual(r["slots"], 3)
        self.assertEqual(r["replacements"], {"Bobeek": "Hilay"})
        p = {x["name"]: x for x in r["players"]}
        self.assertEqual((p["Bobeek"]["merged_into"], p["Bobeek"]["profit"], p["Bobeek"]["diff"]), ("Hilay", 0, 0))
        self.assertEqual(p["Hilay"]["merged_with"], ["Bobeek"])
        self.assertEqual(p["Hilay"]["diff"], 6_726_875 + 271_551 - TOTAL // 3)
        self.assertFalse(any("Bobeek" in (t["payer"], t["receiver"]) for t in r["transfers"]))
        # tudo o que falta para quem recebe chega por transferência (o resto da divisão fica com quem paga)
        self.assertEqual(sum(t["amount"] for t in r["transfers"]),
                         -sum(x["diff"] for x in r["players"] if x["diff"] < 0))

    def test_answered_without_subs_and_not_answered(self):
        self.assertIsNone(apply_rules(report_from_text(EXAMPLE), None)["replacements"])
        r = apply_rules(report_from_text(EXAMPLE), {"merged": {}})
        self.assertEqual((r["replacements"], r["profit_each"]), ({}, TOTAL // 4))

    def test_chains_and_unknown_names_are_ignored(self):
        r = apply_rules(report_from_text(EXAMPLE), {"merged": {"Bobeek": "Hilay", "Hilay": "Vcte", "Fulano": "Jioe"}})
        self.assertEqual(r["replacements"], {})
        self.assertEqual(r["profit_each"], TOTAL // 4)


class MySubsApiTests(unittest.TestCase):
    setUp, tearDown, login = v023.SubsTests.setUp, v023.SubsTests.tearDown, v023.SubsTests.login

    def hunt(self, hdr, nick="Hilay"):
        return self.client.get(f"/api/hunts/{nick}", headers=hdr).json()["hunts"][0]

    def test_register_suggest_and_merge(self):
        hilay = self.login("Hilay", "Bobeek")   # main Hilay; Bobeek é o substituto dele
        jioe = self.login("Jioe")
        r = self.client.post("/api/mysubs", json={"name": "Hilay"}, headers=hilay)
        self.assertEqual(r.status_code, 422)     # o main não pode ser substituto
        self.assertEqual(self.client.post("/api/mysubs", json={"name": "Jioe"}, headers=hilay).status_code, 403)
        r = self.client.post("/api/mysubs", json={"name": "bobeek"}, headers=hilay)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual([c["name"] for c in r.json()["chars"] if c["sub"]], ["Bobeek"])

        hid = self.client.post("/api/lootsplit", json={"raw_text": EXAMPLE, "nickname": "Hilay"}, headers=hilay).json()["hunt"]["id"]
        h = self.hunt(hilay)
        self.assertEqual(h["repl_suggest"], {"Bobeek": "Hilay"})
        self.assertIsNone(h["replacements"])
        # só quem enviou marca as substituições
        body = {"merged": {"Bobeek": "Hilay"}, "absent": []}
        self.assertEqual(self.client.post(f"/api/hunt/{hid}/replacements", json=body, headers=jioe).status_code, 403)
        r = self.client.post(f"/api/hunt/{hid}/replacements", json=body, headers=hilay)
        self.assertEqual(r.status_code, 200, r.text)
        h = r.json()["hunt"]
        self.assertEqual(h["profit_each"], TOTAL // 3)
        self.assertEqual(h["replacements"], {"Bobeek": "Hilay"})
        self.assertEqual(h["tags"]["Bobeek"]["sub_manual"], "sub")
        # a PT inteira vê a mesma divisão
        self.assertEqual(self.hunt(jioe, "Jioe")["profit_each"], TOTAL // 3)
        # regras de divisão continuam valendo junto (Jioe fora): a vaga de Hilay + Bobeek e a de Vcte dividem
        r = self.client.post(f"/api/hunt/{hid}/rules", json={"excluded": ["Jioe"]}, headers=hilay).json()["hunt"]
        self.assertEqual(r["replacements"], {"Bobeek": "Hilay"})
        self.assertEqual(r["profit_each"], TOTAL // 2)
        # substituir quem está fora da divisão não dá
        bad = {"merged": {"Vcte": "Jioe"}, "absent": []}
        self.assertEqual(self.client.post(f"/api/hunt/{hid}/replacements", json=bad, headers=hilay).status_code, 422)

    def test_answer_no_keeps_payments(self):
        hilay = self.login("Hilay")
        h = self.client.post("/api/lootsplit", json={"raw_text": EXAMPLE, "nickname": "Hilay"}, headers=hilay).json()["hunt"]
        t = next(t for t in h["transfers"] if t["receiver"] == "Hilay" or t["payer"] == "Hilay")
        self.client.post(f"/api/hunt/{h['id']}/paid", json={"payer": t["payer"], "receiver": t["receiver"]}, headers=hilay)
        r = self.client.post(f"/api/hunt/{h['id']}/replacements", json={"merged": {}, "absent": ["Jioe"]}, headers=hilay).json()["hunt"]
        self.assertEqual(r["replacements"], {})
        self.assertTrue(any(x["paid_at"] for x in r["transfers"]))   # nada mudou na divisão: o "já paguei" fica
        self.assertEqual(r["tags"]["Jioe"]["sub_manual"], "sub")      # no lugar de alguém que não veio
        self.assertEqual(r["tags"]["Vcte"]["sub_manual"], "nosub")    # a resposta do líder vale sobre o palpite

    def test_dashboard(self):
        hilay = self.login("Hilay", "Bobeek")
        self.client.post("/api/mysubs", json={"name": "Bobeek"}, headers=hilay)
        hid = self.client.post("/api/lootsplit", json={"raw_text": EXAMPLE, "nickname": "Hilay"}, headers=hilay).json()["hunt"]["id"]
        self.client.post(f"/api/hunt/{hid}/replacements", json={"merged": {"Bobeek": "Hilay"}}, headers=hilay)
        today = date.today()
        server.store.xp_save("Bobeek", (today - timedelta(days=1)).isoformat(), 1_000_000)
        server.store.xp_save("Bobeek", today.isoformat(), 4_500_000)
        d = self.client.get("/api/mysubs", headers=hilay).json()
        self.assertEqual(d["main"], "Hilay")
        s = d["subs"][0]
        self.assertEqual((s["name"], s["hunts"], s["shared"]), ("Bobeek", 1, 1))
        self.assertEqual(s["gross"], TOTAL // 3)                      # a parte da vaga que ele dividiu com Hilay
        self.assertEqual(s["seconds"], s["estimated_seconds"])        # sem Hunt Analyser: duração do lootsplit
        self.assertEqual(s["xp_effective"], 3_500_000)
        self.assertIsNone(s["raw_effective"])                         # sem Hunt Analyser não há proporção raw/XP
        self.assertEqual(d["total"]["gross"], TOTAL // 3)
        self.assertEqual(s["places"][0]["hunts"], 1)
        # tirar dos substitutos tira do dashboard
        d = self.client.post("/api/mysubs", json={"name": "Bobeek", "on": False}, headers=hilay).json()
        self.assertEqual(d["subs"], [])
        self.assertEqual(self.client.get("/api/mysubs").status_code, 401)


if __name__ == "__main__":
    unittest.main()
