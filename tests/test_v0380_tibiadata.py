"""0.38.0: TibiaData só na v5 (a v4 sai do ar em 31/12/2026) e varredura que aguenta o TibiaData fora do ar."""
import asyncio
import io
import json
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

import tests  # noqa: F401  # isola o banco: precisa vir antes de importar o servidor
from artemis.core import rankscan, tibiaboosted, tibiadata, tibialibrary, tibianews
from artemis.server import app as server

ROOT = Path(__file__).resolve().parents[1]


class _StoreFalso:
    def __init__(self):
        self.tops = None
        self.world_rows = None
        self.updates = None
        self.runs = []

    def rank_count(self): return 1
    def rank_top_replace(self, day, tops): self.tops = tops
    def rank_world_top_replace(self, day, rows): self.world_rows = rows
    def rank_load_many(self, keys): return {}
    def rank_apply(self, *, day, updates, changes): self.updates = updates
    def xp_save(self, *a): pass
    def scan_run_add(self, **kw): self.runs.append(kw)


def _rodar(fetch_page, mundos=("Antica", "Bona")):
    store = _StoreFalso()
    r = rankscan.run_scan(store, day="2026-12-15", tracked={"alvo": "Alvo"}, fetch_page=fetch_page,
                          fetch_worlds=lambda: list(mundos), key_fn=str.lower,
                          categories=("experience", "charmpoints"), workers=2, pages=2)
    return store, r


class SoV5(unittest.TestCase):
    def test_nenhum_endereco_da_v4(self):
        for mod in (tibiaboosted, tibialibrary, tibianews, tibiadata):
            src = Path(mod.__file__).read_text(encoding="utf-8")
            self.assertNotIn("api.tibiadata.com/v4", src, mod.__name__)
        self.assertTrue(tibiaboosted.CREATURES_URL.startswith("https://api.tibiadata.com/v5/"))
        self.assertTrue(tibiaboosted.BOSSES_URL.startswith("https://api.tibiadata.com/v5/"))
        self.assertTrue(tibialibrary.CREATURE_URL.startswith("https://api.tibiadata.com/v5/creature/"))
        self.assertTrue(tibianews.ARCHIVE_URL.startswith("https://api.tibiadata.com/v5/news/archive/"))
        self.assertTrue(tibianews.ITEM_URL.startswith("https://api.tibiadata.com/v5/news/id/"))
        self.assertFalse(hasattr(tibiadata, "API_URL_FALLBACK"))

    def test_boosted_le_a_resposta_da_v5(self):
        # formato real da v5 (15/12/2026)
        criaturas = {"creatures": {"boosted": {"name": "Crusader", "race": "crusader", "featured": True,
                                               "image_url": "https://static.tibia.com/images/global/header/monsters/crusader.gif"},
                                   "creature_list": []}}
        bosses = {"boostable_bosses": {"boosted": {"name": "Megasylvan Yselda", "featured": True,
                                                   "image_url": "https://static.tibia.com/images/global/header/monsters/yselda.gif"},
                                       "boostable_boss_list": []}}
        out = tibiaboosted.parse_boosted(criaturas, bosses)
        self.assertEqual(out["creature"], "Crusader")
        self.assertEqual(out["boss"], "Megasylvan Yselda")
        self.assertTrue(out["boss_image"].endswith("yselda.gif"))

    def test_personagem_le_achievement_points_da_v5(self):
        body = {"character": {"character": {"name": "Bubble", "level": 273, "vocation": "Knight", "world": "Refugia",
                                            "achievement_points": 85, "comment": "x"}}}
        resp = io.BytesIO(json.dumps(body).encode())
        resp.__enter__ = lambda s=resp: s
        resp.__exit__ = lambda *a: None
        with mock.patch.object(tibiadata.urllib.request, "urlopen", lambda req, timeout: resp):
            info = tibiadata.fetch_character("Bubble")
        self.assertEqual((info.level, info.achievement_points), (273, 85))


class VarreduraComTibiaDataForaDoAr(unittest.TestCase):
    def test_maioria_das_consultas_falhando_nao_troca_o_ranking(self):
        def pagina(w, c, p):
            if (w, c, p) == ("Antica", "experience", 1):
                return [{"name": "Alvo", "level": 500, "value": 1, "vocation": "Druid"}]
            raise tibiadata.TibiaDataError("HTTP 502")

        store, r = _rodar(pagina)
        self.assertFalse(r["ok"])
        self.assertIn("instável", r["note"])
        self.assertIsNone(store.tops)        # ranking geral intacto
        self.assertIsNone(store.world_rows)  # ranking por mundo intacto
        self.assertIsNone(store.updates)     # nada de XP/valores do dia
        self.assertEqual(store.runs[-1]["ok"], False)

    def test_poucas_falhas_ainda_valem(self):
        def pagina(w, c, p):
            if (w, c, p) == ("Bona", "charmpoints", 2):
                raise tibiadata.TibiaDataError("HTTP 502")
            return [{"name": "Alvo" if (w, c, p) == ("Antica", "experience", 1) else f"J{w}{c}{p}",
                     "level": 400, "value": 10 * p, "vocation": "Druid"}]

        store, r = _rodar(pagina)
        self.assertTrue(r["ok"])
        self.assertEqual(r["errors"], 1)
        self.assertIsNotNone(store.tops)

    def test_lista_de_mundos_vazia_e_falha(self):
        store, r = _rodar(lambda *a: [], mundos=())
        self.assertFalse(r["ok"])
        self.assertIsNone(store.tops)

    def test_banco_nao_apaga_o_ranking_com_lista_vazia(self):
        st = server.store
        st.rank_top_replace("2026-12-14", {"magiclevel": [(120, "Fora Mago", "Antica", 500, "Druid")]})
        st.rank_top_replace("2026-12-15", {})
        n = st._conn.execute("SELECT COUNT(*) FROM rank_top WHERE metric = 'magiclevel'").fetchone()[0]
        self.assertEqual(n, 1)

    def test_tenta_de_novo_de_hora_em_hora(self):
        respostas = [{"ok": False, "note": "falha ao listar os mundos"}, {"ok": False, "note": "x"},
                     {"ok": True, "matched": 7}]
        esperas = []

        async def dorme(s):
            esperas.append(s)

        with mock.patch.object(server, "_scan_now", lambda: respostas.pop(0)):
            r = asyncio.run(server._scan_with_retries(sleep=dorme))
        self.assertTrue(r["ok"])
        self.assertEqual(esperas, [server.SCAN_RETRY_EVERY] * 2)

    def test_desiste_depois_das_tentativas(self):
        chamadas = []
        esperas = []

        async def dorme(s):
            esperas.append(s)

        def falha():
            chamadas.append(1)
            raise RuntimeError("fora do ar")

        with mock.patch.object(server, "_scan_now", falha):
            r = asyncio.run(server._scan_with_retries(sleep=dorme))
        self.assertFalse(r["ok"])
        self.assertEqual(len(chamadas), server.SCAN_TRIES)
        self.assertEqual(len(esperas), server.SCAN_TRIES - 1)  # não espera depois da última


if __name__ == "__main__":
    unittest.main()
