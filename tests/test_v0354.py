"""0.35.4: 51 conquistas, em níveis e grupos, com bosses, party, progresso e o especial dos 30 anos."""
import json
import re
import unittest
from datetime import date
from pathlib import Path

import tests  # noqa: F401  (isola o banco antes de importar o servidor)
from artemis.core import achievements as ach
from artemis.server import app as server

WEB = Path(__file__).resolve().parent.parent / "artemis" / "web"
LANGS = ("en", "es", "ja", "de", "pl", "fr", "ru")


def ids():
    return [d[0] for d in ach.DEFINITIONS]


class DefinitionTests(unittest.TestCase):
    def test_count_ids_and_old_ids_kept(self):
        self.assertEqual(len(ach.DEFINITIONS), 92)  # 0.38.0: 💎 Diamante, 🎮 No jogo, missões, comunidade e secretas
        self.assertEqual(len(set(ids())), 92, "id repetido")
        old = {"first_solo", "first_party", "solo_50", "party_25", "marathon", "loot_kk", "xp_kk", "explorer", "slayer",
               "frontline", "guardian", "week", "merchant"}
        self.assertLessEqual(old, set(ids()), "conquista antiga sumiu: quem já tinha perderia")

    def test_chains_grow(self):
        chains: dict[str, list] = {}
        for d in ach.DEFINITIONS:
            if d[6]:
                chains.setdefault(d[6], []).append(d)
        for name, tiers in chains.items():
            with self.subTest(chain=name):
                self.assertEqual([t[7] for t in tiers], ["bronze", "prata", "ouro", "diamante"][:len(tiers)])
                self.assertEqual([t[4] for t in tiers], sorted(t[4] for t in tiers))
                self.assertEqual(len({t[5] for t in tiers}), 1, "níveis da mesma conquista usam o mesmo número")
        self.assertTrue({d[8] for d in ach.DEFINITIONS} <= {g for g, _ in ach.GROUPS})

    def test_every_text_is_translated(self):
        texts = {d[2] for d in ach.DEFINITIONS} | {d[3] for d in ach.DEFINITIONS}
        for lang in LANGS:
            dic = json.loads((WEB / f"i18n-{lang}.json").read_text(encoding="utf-8"))
            pats = [re.compile("^" + re.escape(k).replace(re.escape("{0}"), ".+?") + "$") for k in dic if "{0}" in k]
            missing = [t for t in texts if t not in dic and not any(p.match(t) for p in pats)]
            self.assertEqual(missing, [], f"{lang}: conquista sem tradução")


class RuleTests(unittest.TestCase):
    def test_profit_run(self):
        s = lambda d, b: {"started_at": f"2026-11-{d:02d}T10:00:00", "balance": b}
        self.assertEqual(ach.profit_run([s(1, 5), s(2, 9), s(3, -1), s(4, 2), s(5, 3), s(6, 4)]), 3)

    def test_rotation_weeks(self):
        mon = date(2026, 11, 2)
        rots = [(date(2026, 11, 2 + 7 * i), "Rotação X") for i in range(4)] + [(mon, "Rotação Y")]
        self.assertEqual(ach.rotation_weeks(rots), 4)
        self.assertEqual(ach.rotation_weeks([(date(2026, 11, 2), "X"), (date(2026, 11, 16), "X")]), 1)  # pulou uma semana

    def test_goals_met(self):
        solo = [{"started_at": "2026-11-10T15:00:00", "xp": 600, "loot_value": 10},
                {"started_at": "2026-11-11T15:00:00", "xp": 600, "loot_value": 10}]
        goals = [{"period": "day", "metric": "xp", "target": 1000}, {"period": "week", "metric": "xp", "target": 1000}]
        self.assertEqual(ach.goals_met(solo, goals), 1)  # o dia não chega a 1000; a semana chega

    def test_extra_numbers_and_tibia_30(self):
        got = {a["id"]: a for a in ach.evaluate("Hilay", [], [], extra={"sent_splits": 10, "boss_kills": 60, "boss_days": [ach.TIBIA_30]})}
        self.assertTrue(got["leader"]["unlocked"])
        self.assertTrue(got["boss_50"]["unlocked"] and not got["boss_200"]["unlocked"])
        self.assertTrue(got["tibia_30"]["unlocked"])
        self.assertEqual((got["boss_200"]["tier"], got["boss_200"]["chain"], got["boss_200"]["group"]), ("ouro", "boss_kills", "boss"))
        self.assertFalse(got["vip_5"]["unlocked"])  # número que não veio conta como 0


class ServerTests(unittest.TestCase):
    def test_extra_numbers_from_the_database(self):
        st = server.store
        for t in ("hunt_payments", "party_members", "parties"):
            st._conn.execute(f"DELETE FROM {t}")
        st._conn.execute("INSERT INTO parties (name, kind, owner_key, created_at) VALUES ('PT', 'hunt', 'k', '2026-11-30T00:00:00')")
        pid = st._conn.execute("SELECT max(id) FROM parties").fetchone()[0]
        st._conn.execute("INSERT INTO party_members VALUES (?, 'heroi teste', 'Heroi Teste', 'main')", (pid,))
        st._conn.execute("INSERT INTO hunt_payments VALUES ('hunt', 999999, 'heroi teste', 'outro', 10, '2026-11-30T00:00:00', NULL)")
        st._conn.commit()
        extra = server._ach_extra("Heroi Teste", [])
        self.assertEqual((extra["teams"], extra["paid"], extra["boss_entries"], extra["levels"]), (1, 1, 0, 0))
        self.assertNotIn("goals", extra)

    def test_achievements_page_groups_and_tiers(self):
        js = (WEB / "app.js").read_text(encoding="utf-8")
        for part in ("function achChains(", "const ACH_TIER = {", "const ACH_GROUPS = [", "fresh.length > 3"):
            self.assertIn(part, js)


class ScriptSyntaxTests(unittest.TestCase):
    """0.35.4: um nome repetido (const TIER) quebrava o app.js inteiro e nenhum teste via. Confere com o Node, se houver."""

    def test_scripts_parse(self):
        import shutil
        import subprocess
        node = shutil.which("node")
        if not node:
            self.skipTest("Node não instalado neste computador")
        for f in ("app.js", "i18n.js", "admin.js", "envio.js", "split.js", "sw.js"):
            with self.subTest(arquivo=f):
                r = subprocess.run([node, "--check", str(WEB / f)], capture_output=True, text=True)
                self.assertEqual(r.returncode, 0, r.stderr[-600:])


if __name__ == "__main__":
    unittest.main()
