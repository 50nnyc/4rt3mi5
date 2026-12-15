"""0.37.1: a varredura não guarda todas as respostas ao mesmo tempo (a VM de 1 GB travava no swap)."""
import threading
import unittest

from artemis.core import rankscan


class _StoreFalso:
    """Só o que run_scan usa; não toca em banco nenhum."""

    def __init__(self):
        self.tops = None
        self.updates = None
        self.runs = []

    def rank_count(self): return 1
    def rank_top_replace(self, day, tops): self.tops = tops
    def rank_world_top_replace(self, day, rows): pass
    def rank_load_many(self, keys): return {}
    def rank_apply(self, *, day, updates, changes): self.updates = updates
    def xp_save(self, *a): pass
    def scan_run_add(self, **kw): self.runs.append(kw)


class VarreduraComPoucaMemoria(unittest.TestCase):
    def _rodar(self, fetch_page, mundos=("Antica", "Bona", "Celesta"), workers=3, pages=4):
        store = _StoreFalso()
        r = rankscan.run_scan(store, day="2026-12-14", tracked={"alvo": "Alvo"}, fetch_page=fetch_page,
                              fetch_worlds=lambda: list(mundos), key_fn=str.lower,
                              categories=("experience", "magiclevel"), workers=workers, pages=pages)
        return store, r

    def test_le_todas_as_paginas_e_nunca_passa_do_limite_em_andamento(self):
        trava = threading.Lock()
        estado = {"agora": 0, "maximo": 0, "chamadas": 0}
        liberar = threading.Event()

        def pagina(w, c, p):
            with trava:
                estado["agora"] += 1
                estado["chamadas"] += 1
                estado["maximo"] = max(estado["maximo"], estado["agora"])
            liberar.wait(0.01)  # segura um pouco para as consultas se sobreporem
            with trava:
                estado["agora"] -= 1
            nome = "Alvo" if (w, c, p) == ("Bona", "magiclevel", 1) else f"J {w} {c} {p}"
            return [{"name": nome, "level": 100 + p, "value": 1000 * p, "vocation": "Druid"}]

        store, r = self._rodar(pagina)
        self.assertTrue(r["ok"])
        self.assertEqual(r["requests"], 3 * 2 * 4)
        self.assertEqual(estado["chamadas"], 3 * 2 * 4)
        self.assertEqual(r["errors"], 0)
        # 3 workers: no máximo 3 consultas rodando de fato ao mesmo tempo
        self.assertLessEqual(estado["maximo"], 3)
        self.assertEqual(len(store.tops["level"]), 3 * 4)
        self.assertEqual(r["matched"], 1)
        self.assertEqual(store.updates[0]["world"], "Bona")

    def test_fila_de_pedidos_fica_limitada(self):
        """O pool nunca recebe mais que workers x EM_VOO_POR_WORKER pedidos de uma vez (antes recebia todos)."""
        enviados = []
        original = rankscan.ThreadPoolExecutor

        class PoolContado(original):
            def submit(self, *a, **kw):
                f = super().submit(*a, **kw)
                enviados.append(f)
                pendentes = sum(1 for x in enviados if not x.done())
                self.maior = max(getattr(self, "maior", 0), pendentes)
                PoolContado.maior_global = max(getattr(PoolContado, "maior_global", 0), pendentes)
                return f

        rankscan.ThreadPoolExecutor = PoolContado
        try:
            _store, r = self._rodar(lambda w, c, p: [{"name": f"J{p}", "level": 1, "value": p}], workers=2, pages=20)
        finally:
            rankscan.ThreadPoolExecutor = original
        self.assertEqual(r["requests"], 3 * 2 * 20)
        self.assertLessEqual(PoolContado.maior_global, 2 * rankscan.EM_VOO_POR_WORKER)

    def test_erro_numa_pagina_conta_e_segue(self):
        def pagina(w, c, p):
            if (w, p) == ("Celesta", 2):
                raise RuntimeError("TibiaData fora")
            return [{"name": f"J {w} {p}", "level": 10, "value": p}]

        _store, r = self._rodar(pagina)
        self.assertTrue(r["ok"])
        self.assertEqual(r["requests"], 24)
        self.assertEqual(r["errors"], 2)  # Celesta página 2 nas duas categorias

    def test_devolve_memoria_nao_quebra(self):
        self.assertIsInstance(rankscan.devolve_memoria(), bool)


if __name__ == "__main__":
    unittest.main()
