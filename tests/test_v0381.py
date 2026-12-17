"""0.38.1: lootsplit com o acerto primeiro, "📎 Complete a sua parte" numa tela só e a pausa sem depender do set."""
import json
import re
import subprocess
import unittest
from pathlib import Path

import tests  # noqa: F401  # isola o banco: precisa vir antes de importar o servidor
from artemis.core.session import parse_solo_session
from artemis.server import app as server
from tests import test_bosses as tb
from tests.test_core import EXAMPLE
from tests.test_revamp import solo

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "artemis" / "web"
LANGS = ("en", "es", "ja", "de", "pl", "fr", "ru")


class PausaSemSetTests(unittest.TestCase):
    setUp = tb.BossServerTests.setUp
    tearDown = tb.BossServerTests.tearDown
    login = tb.BossServerTests.login

    def _tipo(self, name, tipo):
        h = self.login(name)
        self.client.post("/api/prefs/player-type", json={"player_type": tipo}, headers=h)
        return h

    def _hunt(self, h, nick="Hilay"):
        return self.client.post("/api/lootsplit", json={"raw_text": EXAMPLE, "nickname": nick}, headers=h).json()["hunt"]

    def _mine(self, h, nick, hid):
        return next(x for x in self.client.get(f"/api/hunts/{nick}", headers=h).json()["hunts"] if x["id"] == hid)

    def _set(self, name, h, place_id=None):
        post = lambda path, body=None: self.client.post(f"/api/gear/{name}{path}", json=body or {}, headers=h)
        gid = post("/item", {"name": "Magic Plate Armor", "kind": "armor", "slots": 3, "elements": []}).json()["items"][0]["id"]
        post(f"/item/{gid}/imbue", {"imbuement": "vampirism", "tier": 3})
        return post("/set", {"name": "Crypts", "gear_ids": [gid], "place_id": place_id}).json()["sets"][0]["id"]

    def test_player_comum_guarda_a_pausa_sem_set(self):
        h = self._tipo("Hilay", "comum")
        hunt = self._hunt(h)
        # o set continua sendo do Hardcore; a pausa não
        self.assertEqual(self.client.post("/api/gear/Hilay/assign", json={"kind": "hunt", "ref_id": hunt["id"], "set_id": None,
                                                                         "pause_minutes": 5}, headers=h).status_code, 403)
        r = self.client.post("/api/pause/Hilay", json={"kind": "hunt", "ref_id": hunt["id"], "pause_minutes": 20}, headers=h)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["pause_minutes"], r.json()["cost"]), (20, 0))
        mine = self._mine(h, "Hilay", hunt["id"])
        self.assertEqual(mine["my_pause"], {"Hilay": {"minutes": 20, "own": True}})
        self.assertEqual(mine["party_pause"], {"minutes": 20, "by": "Hilay"})
        self.assertEqual(mine["my_gear"][0]["pause_minutes"], 20)  # o card usa daqui ("tempo sem pausa")
        self.assertNotIn("my_set", mine)  # só a pausa não conta como "já escolheu o set"
        # mudar e zerar
        self.client.post("/api/pause/Hilay", json={"kind": "hunt", "ref_id": hunt["id"], "pause_minutes": 0}, headers=h)
        self.assertNotIn("my_pause", self._mine(h, "Hilay", hunt["id"]))

    def test_pausa_maior_que_a_hunt_ou_de_outro_personagem(self):
        h = self._tipo("Hilay", "comum")
        hunt = self._hunt(h)
        big = self.client.post("/api/pause/Hilay", json={"kind": "hunt", "ref_id": hunt["id"], "pause_minutes": 1440}, headers=h)
        self.assertEqual(big.status_code, 422)
        self.assertEqual(self.client.post("/api/pause/Jioe", json={"kind": "hunt", "ref_id": hunt["id"], "pause_minutes": 5},
                                          headers=h).status_code, 403)
        self.assertEqual(self.client.post("/api/pause/Hilay", json={"kind": "hunt", "ref_id": 999999, "pause_minutes": 5},
                                          headers=h).status_code, 404)

    def test_pausa_com_set_desconta_das_horas_do_imbuement(self):
        h = self._tipo("Hilay", "hardcore")
        set_id = self._set("Hilay", h)
        hunt = self._hunt(h)
        a = self.client.post("/api/gear/Hilay/assign", json={"kind": "hunt", "ref_id": hunt["id"], "set_id": set_id}, headers=h).json()
        r = self.client.post("/api/pause/Hilay", json={"kind": "hunt", "ref_id": hunt["id"], "pause_minutes": 30}, headers=h).json()
        self.assertAlmostEqual(r["hours"], a["hours"] - 0.5, places=2)
        self.assertLess(r["cost"], a["cost"])
        g = server.store.session_gear_one("Hilay", "hunt", hunt["id"])
        self.assertEqual((g["set_id"], g["pause_minutes"], g["auto"]), (set_id, 30, 0))  # o set continua escolhido à mão

    def test_so_a_pausa_nao_impede_o_set_automatico(self):
        h = self._tipo("Hilay", "hardcore")
        j = self._tipo("Jioe", "hardcore")
        place = self.client.post("/api/places", json={"name": "Crypts da Pausa"}, headers=h).json()["id"]
        set_id = self._set("Jioe", j, place)
        hunt = self._hunt(h)
        server.store.add_party_session(hunt["id"], "Jioe", parse_solo_session(solo(7)).to_dict(), "k")
        self.assertEqual(self.client.post("/api/pause/Jioe", json={"kind": "hunt", "ref_id": hunt["id"], "pause_minutes": 10},
                                          headers=j).status_code, 200)
        self.client.post(f"/api/hunt/{hunt['id']}/place", json={"place_id": place}, headers=h)
        g = server.store.session_gear_one("Jioe", "hunt", hunt["id"])
        self.assertEqual((g["set_id"], g["pause_minutes"], g["auto"]), (set_id, 10, 1))  # o set entrou e levou a pausa
        secs, _ = server._session_seconds("Jioe", "hunt", hunt["id"])
        self.assertAlmostEqual(g["hours"], secs / 3600 - 10 / 60, places=2)


class PtCompartilhaTests(unittest.TestCase):
    """0.38.1: local e pausa informados por um da PT valem para todos; quem informou a própria pausa fica com ela."""
    setUp = tb.BossServerTests.setUp
    tearDown = tb.BossServerTests.tearDown
    login = tb.BossServerTests.login
    _tipo = PausaSemSetTests._tipo
    _hunt = PausaSemSetTests._hunt
    _mine = PausaSemSetTests._mine
    _set = PausaSemSetTests._set

    def test_local_por_qualquer_um_da_pt(self):
        h = self._tipo("Hilay", "comum")
        hunt = self._hunt(h)
        j = self._tipo("Jioe", "comum")
        place = self.client.post("/api/places", json={"name": "Hunt da PT"}, headers=h).json()["id"]
        r = self.client.post(f"/api/hunt/{hunt['id']}/place", json={"place_id": place}, headers=j)  # não foi quem enviou
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self._mine(h, "Hilay", hunt["id"])["place"]["id"], place)  # vale para quem enviou também
        fora = self.login("Forsett")  # não estava na PT
        self.assertEqual(self.client.post(f"/api/hunt/{hunt['id']}/place", json={"place_id": place}, headers=fora).status_code, 403)

    def test_pausa_da_pt_vale_para_quem_nao_informou(self):
        h = self._tipo("Hilay", "hardcore")
        j = self._tipo("Jioe", "hardcore")
        set_j = self._set("Jioe", j)
        hunt = self._hunt(h)
        server.store.add_party_session(hunt["id"], "Jioe", parse_solo_session(solo(7)).to_dict(), "k")
        a = self.client.post("/api/gear/Jioe/assign", json={"kind": "hunt", "ref_id": hunt["id"], "set_id": set_j}, headers=j).json()
        # Hilay informa 30 min: o Jioe (com set e sem pausa dele) herda e as horas do imbuement dele caem meia hora
        self.client.post("/api/pause/Hilay", json={"kind": "hunt", "ref_id": hunt["id"], "pause_minutes": 30}, headers=h)
        g = server.store.session_gear_one("Jioe", "hunt", hunt["id"])
        self.assertEqual((g["pause_minutes"], g["pause_own"], g["set_id"]), (30, 0, set_j))
        self.assertAlmostEqual(g["hours"], a["hours"] - 0.5, places=2)
        self.assertEqual(self._mine(j, "Jioe", hunt["id"])["my_pause"], {"Jioe": {"minutes": 30, "own": False}})
        # o Jioe altera para 10: vira a dele e a da PT; a do Hilay (informada por ele) continua 30
        self.client.post("/api/pause/Jioe", json={"kind": "hunt", "ref_id": hunt["id"], "pause_minutes": 10}, headers=j)
        self.assertEqual(self._mine(h, "Hilay", hunt["id"])["my_pause"], {"Hilay": {"minutes": 30, "own": True}})
        self.assertEqual(self._mine(h, "Hilay", hunt["id"])["party_pause"], {"minutes": 10, "by": "Jioe"})
        # quem ainda não tinha nada guardado lê a da PT
        v = self._tipo("Vcte", "comum")
        self.assertEqual(self._mine(v, "Vcte", hunt["id"])["my_pause"], {"Vcte": {"minutes": 10, "own": False}})

    def test_repetir_a_pausa_da_pt_no_set_nao_vira_propria(self):
        h = self._tipo("Hilay", "comum")
        j = self._tipo("Jioe", "hardcore")
        set_j = self._set("Jioe", j)
        hunt = self._hunt(h)
        self.client.post("/api/pause/Hilay", json={"kind": "hunt", "ref_id": hunt["id"], "pause_minutes": 20}, headers=h)
        self.client.post("/api/gear/Jioe/assign", json={"kind": "hunt", "ref_id": hunt["id"], "set_id": set_j, "pause_minutes": 20}, headers=j)
        g = server.store.session_gear_one("Jioe", "hunt", hunt["id"])
        self.assertEqual((g["pause_minutes"], g["pause_own"]), (20, 0))


class SubstitutoNoLugarDoMainTests(unittest.TestCase):
    setUp = tb.BossServerTests.setUp
    tearDown = tb.BossServerTests.tearDown
    login = tb.BossServerTests.login

    def test_dono_marca_e_o_main_ve_separado(self):
        # Hilay envia o lootsplit; Jioe é de outra conta, cujo main (Forsett) não estava na PT
        h = self.login("Hilay")
        hunt = self.client.post("/api/lootsplit", json={"raw_text": EXAMPLE, "nickname": "Hilay"}, headers=h).json()["hunt"]
        j = self.login("Forsett")
        key = j["X-Access-Key"]
        r = self.client.post("/api/verify/start", json={"character": "Jioe"}, headers=j)  # 2º personagem da mesma conta
        tb.COMMENTS["jioe"] = r.json()["code"]
        server._last_check.clear()
        self.assertEqual(self.client.post("/api/verify/check", json={"code": r.json()["code"]}, headers=j).status_code, 200)
        self.assertTrue(server.store.is_linked(key, "Jioe"))
        self.assertEqual(server.store.main_char(key), "Forsett")
        r = self.client.post(f"/api/hunt/{hunt['id']}/tags", json={"name": "Jioe", "for_main": True}, headers=j)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["hunt"]["tags"]["Jioe"]["sub"]["for"], "Forsett")
        # só o dono do personagem marca
        self.assertEqual(self.client.post(f"/api/hunt/{hunt['id']}/tags", json={"name": "Jioe", "for_main": True}, headers=h).status_code, 403)
        # quem enviou responde "ninguém substituiu": a marca do dono continua
        self.client.post(f"/api/hunt/{hunt['id']}/replacements", json={"merged": {}, "absent": []}, headers=h)
        tags = server.store.tags_for("hunt", [hunt["id"]])[hunt["id"]]
        self.assertTrue(any(t["name_key"] == "jioe" and t["tag"] == "sub" and t["played_by"] == "Forsett" for t in tags))
        # em 🔁 Meus substitutos: Jioe entrou sozinho e o main vê o que ele jogou no lugar dele, separado
        self.assertEqual(self.client.get("/api/mysubs?days=1", headers=j).json()["days"], 1)  # 0.38.1: "Hoje"
        d = self.client.get("/api/mysubs", headers=j).json()
        self.assertEqual([s["name"] for s in d["subs"]], ["Jioe"])
        by = d["main_stats"]["by_subs"]
        self.assertEqual((by[0]["name"], by[0]["hunts"], by[0]["alone_hunts"]), ("Jioe", 1, 1))
        self.assertEqual(d["main_stats"]["hunts"], 0)  # o main não ganha a hunt como se fosse dele
        self.assertEqual(d["main_stats"]["slot"]["hunts"], 1)  # mas a vaga do main soma a hunt do substituto
        self.assertEqual(d["main_stats"]["slot"]["gross"], by[0]["alone_gross"])
        # desmarcar
        self.client.post(f"/api/hunt/{hunt['id']}/tags", json={"name": "Jioe", "for_main": False}, headers=j)
        self.assertEqual(self.client.get("/api/mysubs", headers=j).json()["main_stats"]["by_subs"], [])

    def test_relatorio_tem_hoje(self):
        self.assertEqual(server.REPORT_DAYS[0], 1)


class FrontTests(unittest.TestCase):
    def setUp(self):
        self.js = (WEB / "app.js").read_text(encoding="utf-8")
        self.css = (WEB / "index.html").read_text(encoding="utf-8")

    def body(self, name):
        start = self.js.index(f"function {name}(")
        return self.js[start:self.js.index("\n}\n", start)]

    def test_acerto_vem_primeiro_e_sem_repetir(self):
        item = self.body("historyItem")
        order = ["settleBoard(h, name)", "completeBox(h)", "partyShared(h)", "partyTable(", "lootAdjust(h)"]
        pos = [item.index(x) for x in order]
        self.assertEqual(pos, sorted(pos))
        self.assertNotIn("actionBox(", item)
        self.assertNotIn("transfersBox(", item)
        boss = self.body("bossHuntItem")
        self.assertLess(boss.index("settleBoard(h, S.nick)"), boss.index("partyTable("))
        self.assertNotIn("actionBox(", boss)
        card = self.body("huntCard")
        self.assertIn('board ? "" : actionBox(', card)  # no Início o quadro novo substitui o antigo
        self.assertIn('huntCard(hunts[0], S.nick, "Última hunt", true)', self.js)
        self.assertIn(".settle-payer.me", self.css)

    def test_sem_perguntas_em_sequencia_depois_de_colar(self):
        for gone in ("autoLootFlow", "lootNextStep", "data-loot-step"):
            self.assertNotIn(gone, self.js)
        self.assertNotIn("startFlow(", self.body("renderLoot"))
        shared = self.body("partyShared")
        self.assertNotIn('data-add="hunt:${h.id}:session"', shared)  # juntar ficou no quadro único
        box = self.body("completeBox")
        for part in ('textBox("session"', 'textBox("input"', 'data-cx="pause"', "data-cx-set", "cx-save hidden", "O que é:", "Para que serve:"):
            self.assertIn(part, box)
        self.assertIn('dispatchEvent(new Event("input", { bubbles: true }))', self.js)  # o Colar mostra o Salvar

    def test_substitutos_sem_marcar_sozinho_e_com_filtro(self):
        subs = self.body("flowSubsStep")
        self.assertNotIn("reg[p.name]) pre[p.name]", subs)  # o "no lugar do main" não vem mais marcado sozinho
        self.assertNotIn("...sug, ...(h.replacements", subs)
        self.assertIn("data-tag-formain", self.body("tagsBox"))
        dash = self.body("msDashboard")
        for k in ('"all"', '"main"', '"subs"', "data-ms-view", "by_subs"):
            self.assertIn(k, dash)
        self.assertIn('[1, "Hoje"]', self.js)
        self.assertIn("const R_MAIN_DAYS = [1, 7,", self.js)
        box = self.body("completeBox")
        self.assertIn('data-cx-alter="pause"', box)
        self.assertIn("const needPlace = !h.place;", box)
        self.assertIn('T("Alterar local")', self.js)

    def test_pausa_sem_set_no_envio(self):
        save = self.body("cxSave")
        self.assertIn("/api/pause/", save)
        self.assertLess(save.index('gearUrl("/assign")'), save.index("/api/pause/"))  # trocou o set: o set leva a pausa
        self.assertIn('"Sem pausa informada nesta hunt (informe em 📎 Complete a sua parte)."', self.js)

    def test_reconhece_o_relatorio_colado(self):
        src = self.body("analyserKind") + "\n}\n"
        cases = {"party": "Session data: From x\nLoot Type: Market\nLoot: 1", "session": "Session data: From x\nXP Gain: 10\nLoot: 1",
                 "input": "Received Damage\nTotal: 5\nMax-DPS: 1\nDamage Types", "": "qualquer coisa"}
        script = src + "\nconst c = " + json.dumps(cases) + ";\n" \
            + "console.log(JSON.stringify(Object.fromEntries(Object.entries(c).map(([k, v]) => [k, analyserKind(v)]))));"
        out = subprocess.run(["node", "-e", script], capture_output=True, text=True, encoding="utf-8", check=True).stdout.strip()
        got = json.loads(out)
        self.assertEqual(got, {k: k for k in cases})

    def test_textos_novos_traduzidos(self):
        keys = set(re.findall(r'T\("([^"]+)"\)', self.body("settleBoard") + self.body("completeBox") + self.body("cxHydrate")
                              + self.body("cxSave") + self.body("replHint")))
        keys |= {v for v in re.findall(r'"([^"]+)"', self.body("cxSave")) if v.startswith("Isso era")}
        keys |= set(re.findall(r'tf\("([^"]+)"', self.body("settleBoard") + self.body("cxSave")))
        keys |= {"Isso é o Party Hunt Analyser (o lootsplit, que já foi enviado). Aqui vai o relatório só do seu personagem.",
                 "Isso parece o Hunt Analyser (XP, loot e supplies). Ele vai na caixa 📈 Hunt Analyser.",
                 "Isso parece o Input Analyser (dano recebido). Ele vai na caixa 🛡️ Input Analyser."}
        self.assertGreater(len(keys), 25)
        for lang in LANGS:
            d = json.loads((WEB / f"i18n-{lang}.json").read_text(encoding="utf-8"))
            falta = sorted(k for k in keys if k not in d and k not in ("Salvar",))
            self.assertEqual(falta, [], lang)


if __name__ == "__main__":
    unittest.main()
