"""0.35.5: 🎯 Metas e progresso separado do Stacker, Tibia Coin num lugar só, notícias e alterações recolhidas."""
import re
import unittest
from pathlib import Path

import tests  # noqa: F401  (isola o banco antes de importar o servidor)
from artemis.server import app as server

WEB = Path(__file__).resolve().parent.parent / "artemis" / "web"


class ProgressPageTests(unittest.TestCase):
    def setUp(self):
        self.js = (WEB / "app.js").read_text(encoding="utf-8")
        self.html = (WEB / "index.html").read_text(encoding="utf-8")

    def body(self, fn):
        start = self.js.index(f"async function {fn}(")
        return self.js[start:self.js.index("\n}\n", start)]

    def test_menu_page_and_tracking(self):
        self.assertIn('data-page="progress"', self.html)
        self.assertIn('id="pageProgress"', self.html)
        self.assertIn("progress", server.TRACK_PAGES)

    def test_blocks_moved_out_of_the_stacker(self):
        stack, prog = self.body("loadStack"), self.body("loadProgress")
        for block in ("goalsBlock(", "weeklyBlock(", "byPlaceBlock(", "forecastBlock(", "recordsBlock(", "sellBlock("):
            self.assertNotIn(block, stack, f"{block} ainda está no Stacker")
            self.assertIn(block, prog, f"{block} faltou em Metas e progresso")
        self.assertIn('data-page-link="progress"', stack)
        self.assertIn('S.page === "progress"', stack)  # salvar meta/venda redesenha a tela certa

    def test_tibia_coin_setting_only_in_my_characters(self):
        calls = re.findall(r"\$\{tcBar\(", self.js)
        self.assertEqual(len(calls), 1, "o campo da Tibia Coin deve aparecer só em Meus personagens")
        self.assertIn("${tcBar(c.name, true, i > 0)}", self.js)  # 0.36.2: dentro do card do personagem


if __name__ == "__main__":
    unittest.main()
