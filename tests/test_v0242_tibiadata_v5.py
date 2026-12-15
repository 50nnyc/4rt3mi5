"""0.24.2: busca de personagem na v5 do TibiaData (a v4 de reserva saiu na 0.38.0)."""
import io
import json
import unittest
import urllib.error
from unittest import mock

from artemis.core import tibiadata
from artemis.core.tibiadata import TibiaDataError, fetch_character


def _ok(name="Goraca"):
    body = {"character": {"character": {"name": name, "level": 3173, "vocation": "Master Sorcerer",
                                        "world": "Bona", "comment": "abc"}}}
    resp = io.BytesIO(json.dumps(body).encode())
    resp.__enter__ = lambda s=resp: s
    resp.__exit__ = lambda *a: None
    return resp


def _http(code):
    return urllib.error.HTTPError("u", code, "x", {}, None)


class TibiaDataV5(unittest.TestCase):
    def test_uses_v5_first(self):
        calls = []
        def fake(req, timeout):
            calls.append(req.full_url)
            return _ok()
        with mock.patch.object(tibiadata.urllib.request, "urlopen", fake):
            info = fetch_character("Goraca")
        self.assertEqual(info.name, "Goraca")
        self.assertEqual(info.level, 3173)
        self.assertEqual(len(calls), 1)
        self.assertIn("/v5/character/", calls[0])

    def test_no_v4_fallback_anymore(self):
        # 0.38.0: a v4 sai do ar em 31/12/2026 (já respondia 502); falha da v5 vira erro direto, sem 2ª espera
        calls = []
        def fake(req, timeout):
            calls.append(req.full_url)
            raise _http(502)
        with mock.patch.object(tibiadata.urllib.request, "urlopen", fake):
            with self.assertRaises(TibiaDataError):
                fetch_character("Goraca")
        self.assertEqual(len(calls), 1)
        self.assertIn("/v5/character/", calls[0])

    def test_v5_404_is_not_found_without_asking_v4(self):
        calls = []
        def fake(req, timeout):
            calls.append(req.full_url)
            raise _http(404)
        with mock.patch.object(tibiadata.urllib.request, "urlopen", fake):
            self.assertIsNone(fetch_character("Nao Existe"))
        self.assertEqual(len(calls), 1)

    def test_both_down_raises(self):
        def fake(req, timeout):
            raise _http(502)
        with mock.patch.object(tibiadata.urllib.request, "urlopen", fake):
            with self.assertRaises(TibiaDataError):
                fetch_character("Goraca")


if __name__ == "__main__":
    unittest.main()
