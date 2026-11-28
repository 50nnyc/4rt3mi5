"""0.35.0: 🔋 Stamina Recover (a conta é feita no navegador; aqui se confere a ligação da tela)."""
import unittest
from pathlib import Path

import tests  # noqa: F401  (isola o banco antes de importar o servidor)
from artemis.server import app as server

WEB = Path(__file__).resolve().parent.parent / "artemis" / "web"


class StaminaTests(unittest.TestCase):
    def setUp(self):
        self.html = (WEB / "index.html").read_text(encoding="utf-8")
        self.js = (WEB / "app.js").read_text(encoding="utf-8")

    def test_menu_and_page(self):
        self.assertIn('data-page="stamina"', self.html)
        for el in ("pageStamina", "stamNowH", "stamNowM", "stamGoalH", "stamGoalM", "stamOffline", "stamSafe"):
            self.assertIn(f'id="{el}"', self.html)

    def test_rules_and_defaults(self):
        self.assertIn("const STAM = { max: 42 * 60, green: 39 * 60, goalMin: 30 * 60, logout: 10, "
                      "orangeRate: 3, greenRate: 6 };", self.js)
        self.assertIn("stamSet(39 * 60, STAM.max);", self.js)

    def test_usage_is_counted(self):
        self.assertIn("stamina", server.TRACK_PAGES)
        self.assertIn('stamina: "🔋 Stamina Recover"', (WEB / "admin.js").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
