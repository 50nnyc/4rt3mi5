"""0.36.2: revisão geral — repetições, traduções que faltavam, links legíveis e Início carregado uma vez."""
import json
import unittest
from pathlib import Path

WEB = Path(__file__).resolve().parent.parent / "artemis" / "web"
LANGS = ("en", "es", "ja", "de", "pl", "fr", "ru")


class ReviewTests(unittest.TestCase):
    def setUp(self):
        self.js = (WEB / "app.js").read_text(encoding="utf-8")
        self.html = (WEB / "index.html").read_text(encoding="utf-8")
        self.i18n = (WEB / "i18n.js").read_text(encoding="utf-8")

    def test_tibia_coin_inside_each_character_card(self):
        start = self.js.index("function renderChars(")
        body = self.js[start:self.js.index("\n}\n", start)]
        self.assertIn('<div class="card"><div class="row">', body)
        self.assertIn("${tcBar(c.name, true, i > 0)}</div>", body)  # o valor fica dentro do card; a explicação, só no primeiro
        self.assertIn(".tc-inner", self.html)

    def test_empty_error_box_takes_no_space(self):
        self.assertIn(".err:empty { margin-top: 0; min-height: 0; }", self.html)

    def test_links_readable_on_dark_background(self):
        self.assertIn(".hint a, .muted a { color: var(--accent); }", self.html)
        self.assertIn('style="font-size:13px; color:var(--accent)">${n.translated', self.js)

    def test_boost_credit_on_its_own_line(self):
        self.assertIn('<div class="hint" style="margin-top:2px">${TN_CREDIT}</div></div>`;', self.js)

    def test_language_listeners_only_on_real_change(self):
        self.assertIn("const changed = code !== lang;", self.i18n)
        self.assertIn("if (changed) listeners.forEach(", self.i18n)

    def test_vault_click_after_close_is_ignored(self):
        self.assertIn("if (!PT.vault) return;", self.js)

    def test_achievement_title_translatable(self):
        self.assertIn("<b data-i18n-skip>${next.emoji} ${esc(missionText(next))}</b>", self.js)  # 0.38.0: a missão, traduzida pelo tf

    def test_new_texts_translated(self):
        keys = ["Ganho {0} dias",
                "🤝 Não fui eu que joguei: outra pessoa jogou no seu personagem; esta hunt sai das suas comparações de desempenho."]
        for lang in LANGS:
            d = json.loads((WEB / f"i18n-{lang}.json").read_text(encoding="utf-8"))
            for k in keys:
                self.assertTrue(d.get(k), f"{lang}: falta {k}")
                self.assertNotEqual(d[k], k, f"{lang}: {k} sem tradução")


if __name__ == "__main__":
    unittest.main()
