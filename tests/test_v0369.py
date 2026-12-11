"""0.36.9: refinamento dos bosses — cofre que não some, apagar sem levar o dos outros, horas de imbuement de volta,
craft sem duplo uso, venda que não perde a data, quem guarda o item mexe nele, Hunt Analyser juntado pela luta,
aviso de luta repetida, acertos de boss no Início e a tela reorganizada."""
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


class BossVaultTests(unittest.TestCase):
    setUp, tearDown, login = tb.BossServerTests.setUp, tb.BossServerTests.tearDown, tb.BossServerTests.login

    def split(self, h, nick="Hilay", text=EXAMPLE):
        r = self.client.post("/api/bosses/lootsplit", json={"raw_text": text, "nickname": nick}, headers=h)
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()["hunt"]

    def test_session_vault_moves_to_fight_when_lootsplit_arrives(self):
        h = self.login("Hilay")
        sid = self.client.post("/api/bosses/session", json={"raw_text": tb.BOSS_SOLO, "nickname": "Hilay", "mode": "party"},
                               headers=h).json()["session_id"]
        r = self.client.post(f"/api/vault/session/{sid}/drops", json={"item": "Icy Crypt Rune", "dropped_by": "Hilay"}, headers=h)
        self.assertEqual(r.status_code, 200, r.text)
        hunt = self.split(h)
        d = self.client.get("/api/bosses/Hilay", headers=h).json()
        fight = next(x for x in d["hunts"] if x["id"] == hunt["id"])
        self.assertEqual([x["item"] for x in fight["vault"]["drops"]], ["Icy Crypt Rune"])  # antes sumia da tela
        self.assertEqual(d["totals"]["party"], 1)  # o modo vem do vínculo real com a luta
        self.assertEqual(d["totals"]["solo"], 0)

    def test_delete_fight_keeps_other_members_vault(self):
        hilay, jioe = self.login("Hilay"), self.login("Jioe")
        hunt = self.split(hilay)
        self.client.post(f"/api/vault/hunt/{hunt['id']}/drops", json={"item": "Icy Crypt Rune", "dropped_by": "Jioe"}, headers=jioe)
        r = self.client.delete(f"/api/bosses/hunt/{hunt['id']}", headers=hilay)
        self.assertEqual(r.status_code, 409)  # o drop do Jioe não some sem aviso
        self.assertIn("registro", r.text)
        did = self.client.get(f"/api/vault/hunt/{hunt['id']}", headers=jioe).json()["drops"][0]["id"]
        self.client.delete(f"/api/vault/drops/{did}", headers=jioe)
        self.assertEqual(self.client.delete(f"/api/bosses/hunt/{hunt['id']}", headers=hilay).status_code, 200)

    def test_holder_edits_drop_and_resale_keeps_date(self):
        hilay, jioe = self.login("Hilay"), self.login("Jioe")
        hunt = self.split(hilay)
        v = self.client.post(f"/api/vault/hunt/{hunt['id']}/drops", json={"item": "Icy Crypt Rune", "dropped_by": "Jioe"},
                             headers=hilay).json()
        did = v["drops"][0]["id"]
        sell = {"action": "sell", "sold_total": 1_000_000, "market_fee": True}
        r = self.client.post(f"/api/vault/drops/{did}", json=sell, headers=jioe)  # quem está com o item vende
        self.assertEqual(r.status_code, 200, r.text)
        server.store._conn.execute("UPDATE vault_drops SET sold_at = '2026-01-01T10:00:00' WHERE id = ?", (did,))
        server.store._conn.commit()
        self.client.post(f"/api/vault/drops/{did}", json=sell, headers=jioe)  # salvar de novo a mesma venda
        self.assertEqual(server.store.vault_drop(did)["sold_at"], "2026-01-01T10:00:00")
        outsider = self.login("Alguem Fora")
        self.assertEqual(self.client.post(f"/api/vault/drops/{did}", json=sell, headers=outsider).status_code, 403)
        # quem está com o item não apaga nem desfaz o registro de outra pessoa (não some com a própria dívida)
        self.assertEqual(self.client.delete(f"/api/vault/drops/{did}", headers=jioe).status_code, 403)
        self.assertEqual(self.client.post(f"/api/vault/drops/{did}", json={"action": "stock"}, headers=jioe).status_code, 403)
        self.assertEqual(self.client.post(f"/api/vault/drops/{did}", json={"action": "stock"}, headers=hilay).status_code, 200)

    def test_craft_edit_keeps_sale_and_double_tap_is_refused(self):
        h = self.login("Hilay")
        hunt = self.split(h)
        runes = ["Ancient Crypt Rune", "Deathly Crypt Rune", "Fiery Crypt Rune", "Icy Crypt Rune", "Necromantic Crypt Rune"]
        for item in runes:
            self.client.post(f"/api/vault/hunt/{hunt['id']}/drops", json={"item": item, "dropped_by": "Hilay"}, headers=h)
        drops = self.client.get(f"/api/vault/hunt/{hunt['id']}", headers=h).json()["drops"]
        body = {"set": "crypt", "drop_ids": [d["id"] for d in drops], "seller": "Hilay", "sold_total": 50_000_000}
        r = self.client.post(f"/api/vault/hunt/{hunt['id']}/crafts", json=body, headers=h)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self.client.post(f"/api/vault/hunt/{hunt['id']}/crafts", json=body, headers=h).status_code, 422)
        with self.assertRaises(ValueError):  # o segundo toque, se passasse da conferência, não usa a runa de novo
            server.store.take_one_vault_drop(drops[0]["id"])
        cid = r.json()["crafts"][0]["id"]
        r = self.client.post(f"/api/vault/crafts/{cid}", json={}, headers=h)  # só trocar o item não apaga a venda
        self.assertEqual(r.json()["crafts"][0]["sold_total"], 50_000_000)
        r = self.client.post(f"/api/vault/crafts/{cid}", json={"sold_total": None}, headers=h)  # desfazer a venda é explícito
        self.assertIsNone(r.json()["crafts"][0]["sold_total"])

    def test_join_own_hunt_analyser_to_a_fight(self):
        h = self.login("Hilay")
        hunt = self.split(h)
        other_day = tb.BOSS_SOLO.replace("2026-11-04", "2026-11-09")
        r = self.client.post("/api/bosses/session", json={"raw_text": other_day, "nickname": "Hilay", "mode": "party",
                                                          "hunt_id": hunt["id"]}, headers=h)
        self.assertEqual(r.status_code, 422)  # não é do horário da luta
        r = self.client.post("/api/bosses/session", json={"raw_text": tb.BOSS_SOLO, "nickname": "Hilay", "mode": "party",
                                                          "hunt_id": hunt["id"]}, headers=h)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["party"]["id"], hunt["id"])
        fight = self.client.get("/api/bosses/Hilay", headers=h).json()["hunts"][0]
        self.assertEqual(fight["boss_names"], ["Grand Master Oberon"])
        other = self.split(h, text=EXAMPLE.replace("18:50:49", "18:51:10"))  # a mesma sessão numa luta repetida: avisa
        r = self.client.post("/api/bosses/session", json={"raw_text": tb.BOSS_SOLO, "nickname": "Hilay", "mode": "party",
                                                          "hunt_id": other["id"]}, headers=h)
        self.assertEqual(r.status_code, 409)
        fora = self.login("Alguem Fora")
        r = self.client.post("/api/bosses/session", json={"raw_text": tb.BOSS_SOLO, "nickname": "Alguem Fora", "mode": "party",
                                                          "hunt_id": hunt["id"]}, headers=fora)
        self.assertEqual(r.status_code, 403)

    def test_deleting_session_releases_imbuement_hours(self):
        h = self.login("Hilay")
        sid = self.client.post("/api/bosses/session", json={"raw_text": tb.BOSS_SOLO, "nickname": "Hilay", "mode": "solo"},
                               headers=h).json()["session_id"]
        conn = server.store._conn
        conn.execute("INSERT INTO session_gear (kind, ref_id, name_key, set_id, assigned_at) "
                     "VALUES ('boss', ?, 'hilay', NULL, '2026-11-04T20:00:00')", (sid,))
        conn.commit()
        self.assertEqual(self.client.delete(f"/api/bosses/session/{sid}", headers=h).status_code, 200)
        left = conn.execute("SELECT COUNT(*) FROM session_gear WHERE kind = 'boss' AND ref_id = ?", (sid,)).fetchone()[0]
        self.assertEqual(left, 0)

    def test_duplicate_fight_is_flagged_and_pending_route(self):
        h = self.login("Hilay")
        a = self.split(h)
        moved = EXAMPLE.replace("18:50:49", "18:51:30")  # outro da PT colou alguns segundos depois
        b = self.split(h, text=moved)
        self.assertNotEqual(a["id"], b["id"])
        hunts = {x["id"]: x for x in self.client.get("/api/bosses/Hilay", headers=h).json()["hunts"]}
        self.assertEqual(hunts[b["id"]].get("dup_of"), a["id"])
        self.assertNotIn("dup_of", hunts[a["id"]])
        nxt = EXAMPLE.replace("2026-11-04, 18:50:49", "2026-11-04, 20:30:00").replace("2026-11-04, 20:21:07", "2026-11-04, 21:40:00")
        c = self.split(h, text=nxt)  # a próxima luta da rotação, logo em seguida: não é repetida
        hunts = {x["id"]: x for x in self.client.get("/api/bosses/Hilay", headers=h).json()["hunts"]}
        self.assertNotIn("dup_of", hunts[c["id"]])
        did = self.client.post(f"/api/vault/hunt/{a['id']}/drops", json={"item": "Icy Crypt Rune", "dropped_by": "Hilay"},
                               headers=h).json()["drops"][0]["id"]
        self.client.post(f"/api/vault/drops/{did}", json={"action": "sell", "sold_total": 3_000_000}, headers=h)
        r = self.client.get("/api/bosses/Hilay/pending", headers=h)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(len(r.json()["hunts"]), 3)
        sold = next(x for x in r.json()["hunts"] if x["id"] == a["id"])["vault"]["drops"][0]
        self.assertTrue(sold["transfers"])  # os acertos do cofre também chegam ao Início
        self.assertEqual(self.client.get("/api/bosses/Hilay/pending", headers=self.login("Jioe")).status_code, 403)


class FrontTests(unittest.TestCase):
    def setUp(self):
        self.js = (WEB / "app.js").read_text(encoding="utf-8")
        self.html = (WEB / "index.html").read_text(encoding="utf-8")

    def body(self, name):
        start = self.js.index(f"function {name}(")
        return self.js[start:self.js.index("\n}\n", start)]

    def test_fight_card_order_and_no_repeated_transfers(self):
        card = self.body("bossHuntItem")
        order = ["actionBox(v, h)", "transfersBox(h, v.inParty ? S.nick : \"\")", "partyTable(", "chartToggle(", "bossShared(h, own)",
                 "vaultBlock(h.vault)", "lootAdjust(h)"]
        pos = [card.index(x) for x in order]
        self.assertEqual(pos, sorted(pos))
        self.assertNotIn("bossInputs(h)", card)  # o Input Analyser foi para "📎 Juntado pela PT"
        self.assertIn('data-add="boss:${h.id}:session"', self.body("bossShared"))

    def test_quiet_after_paste_and_smart_paste(self):
        split = self.body("bossPartySplit")
        self.assertNotIn("huntCard(", split)  # a luta não aparece duas vezes
        self.assertNotIn("scrollIntoView", split)  # a tela não pula
        self.assertIn("S.bossOpen = r.hunt.id", split)
        self.assertIn("bossPasteKind(raw)", self.js)
        self.assertNotIn("data-boss-split", self.js)  # pergunta que nunca aparecia
        self.assertNotIn("bossModeNote", self.html)

    def test_solo_list_first_and_stats_folded(self):
        render = self.body("renderBoss")
        self.assertLess(render.index("solo.map(bossSessionItem)"), render.rindex("bossStats(d)"))
        self.assertNotIn("<h2>Bosses</h2>${bossTable(d.bosses)}\n    ${rareBlock", render)
        self.assertIn("!rare.has(it.key)", self.body("bossStats"))  # o drop raro não se repete em "Itens dos bosses"

    def test_vault_lighter_and_pending_everywhere(self):
        vault = self.body("vaultBlock")
        self.assertNotIn("Salvar preço", vault)  # o preço salva sozinho
        self.assertIn("🔨 Craftar", vault)
        self.assertNotIn("Usar o conjunto", self.js)
        self.assertIn("isMine(t.payer) && isMine(t.receiver)", self.body("vaultPending"))
        self.assertIn('id="bossBadge"', self.html)
        self.assertIn("/pending`", self.js)
        self.assertIn('Flow.kind === "boss"', self.js)
        self.assertIn("font-size: 16px", self.html)

    def test_translations_and_changelog(self):
        keys = ("Juntado pela PT", "Meu Hunt Analyser desta luta", "Estatísticas de bosses", "Quer completar?", "🔨 Craftar",
                "Como funciona o cofre", "Nos bosses você ainda paga {0} gp.", "Lutas de boss ({0})", "Parece repetida")
        for lang in LANGS:
            d = json.loads((WEB / f"i18n-{lang}.json").read_text(encoding="utf-8"))
            for k in keys:
                self.assertTrue(d.get(k), f"{lang}: {k}")
        rel = next(r for r in json.loads((ROOT / "artemis" / "data" / "changelog.json").read_text(encoding="utf-8"))["releases"]
                   if r["version"] == "0.36.9")
        for lang in LANGS:
            self.assertEqual(len(rel["tr"][lang]["changes"]), len(rel["changes"]), lang)


if __name__ == "__main__":
    unittest.main()
