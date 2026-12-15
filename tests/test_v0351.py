"""0.35.1: entrada com o TibiaData fora do ar, aviso de versão nova e senha do painel fora do log."""
import re
import unittest
from pathlib import Path
from unittest import mock

import tests  # noqa: F401  (isola o banco antes de importar o servidor)
from fastapi import HTTPException

from artemis import __version__
from artemis.core import tibiadata
from artemis.server import app as server

ROOT = Path(__file__).resolve().parent.parent


def outage(*_a, **_k):
    raise tibiadata.TibiaDataError("Não foi possível consultar o TibiaData: timed out")


class KnownCharacterTests(unittest.TestCase):
    def setUp(self):
        server._char_cache.clear()
        server.store._conn.execute("DELETE FROM char_info")

    def test_known_character_enters_with_saved_data(self):
        server.store.save_char_info("Heroi Salvo", "Elite Knight", 321, "Celebra")
        with mock.patch.object(server, "fetch_character", outage):
            got = server.character("heroi salvo", {})
        self.assertEqual((got["name"], got["level"], got["vocation"], got["world"]),
                         ("Heroi Salvo", 321, "Elite Knight", "Celebra"))
        self.assertTrue(got["saved_at"])

    def test_waits_less_when_there_is_saved_data(self):
        asked = []

        def slow(name, timeout=10):
            asked.append(timeout)
            outage()

        server.store.save_char_info("Heroi Salvo", "Elite Knight", 321)
        with mock.patch.object(server, "fetch_character", slow):
            self.assertEqual(server.character("Heroi Salvo", {})["world"], "")  # guardado antes da coluna do mundo
            with self.assertRaises(HTTPException):
                server.character("Heroi Novo", {})
        self.assertEqual(asked, [server.KNOWN_CHAR_TIMEOUT, 10])

    def test_unknown_character_still_reports_the_failure(self):
        with mock.patch.object(server, "fetch_character", outage), self.assertRaises(HTTPException) as e:
            server.character("Heroi Novo", {})
        self.assertEqual(e.exception.status_code, 503)

    def test_character_that_no_longer_exists_is_not_revived(self):
        server.store.save_char_info("Heroi Salvo", "Elite Knight", 321, "Celebra")
        with mock.patch.object(server, "fetch_character", lambda *a, **k: None), self.assertRaises(HTTPException) as e:
            server.character("Heroi Salvo", {})
        self.assertEqual(e.exception.status_code, 404)

    def test_failure_is_logged_without_the_name(self):
        def cut(*_a, **_k):
            raise ConnectionResetError("conexão cortada")

        with mock.patch.object(tibiadata.urllib.request, "urlopen", cut), \
                self.assertLogs("artemis.tibiadata", "WARNING") as logs, \
                self.assertRaises(tibiadata.TibiaDataError):
            tibiadata.fetch_character("Nome Secreto")
        self.assertEqual(len(logs.output), 1)  # só a v5 (0.38.0: a v4 de reserva saiu)
        self.assertNotIn("Secreto", " ".join(logs.output))


class VersionAndLogTests(unittest.TestCase):
    def test_script_version_matches_server_version(self):
        js = (ROOT / "artemis" / "web" / "app.js").read_text(encoding="utf-8")
        self.assertEqual(re.search(r'const APP_VERSION = "([^"]+)";', js).group(1), __version__,
                         "ao subir a versão, atualize APP_VERSION no app.js")

    def test_startup_banner_has_no_admin_password(self):
        src = (ROOT / "artemis" / "server" / "__main__.py").read_text(encoding="utf-8")
        banner = next(line for line in src.splitlines() if "Painel: http" in line)
        self.assertNotIn("admin_token", banner)


if __name__ == "__main__":
    unittest.main()
