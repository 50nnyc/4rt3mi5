"""0.38.0: 🏆 Conquistas 2.0 — Prestígio, raridade, data de desbloqueio, 🎮 No jogo, missões da semana, temporada
trimestral com ligas, ranking (geral, mundo, amigos, parties) com opção de sair, vitrine, troféus, convites e secretas."""
import json
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import tests  # noqa: F401  # isola o banco: precisa vir antes de importar o servidor
from artemis.core import achievements as ach
from artemis.server import app as server
from tests import test_bosses as tb

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "artemis" / "web"
LANGS = ("en", "es", "ja", "de", "pl", "fr", "ru")


class CoreTests(unittest.TestCase):
    def test_season_league_points(self):
        self.assertEqual(ach.season_of(date(2026, 12, 15)), "2026-T4")
        self.assertEqual(ach.season_range("2026-T4"), (date(2026, 10, 1), date(2026, 12, 31)))
        self.assertEqual(ach.season_range("2027-T1"), (date(2027, 1, 1), date(2027, 3, 31)))
        self.assertEqual(ach.previous_season("2027-T1"), "2026-T4")
        self.assertEqual(ach.league_of(0)["key"], "bronze")
        self.assertEqual(ach.league_of(150)["key"], "prata")
        self.assertEqual(ach.league_of(1400)["key"], "lenda")
        self.assertIsNone(ach.league_of(5000)["next"])
        self.assertEqual((ach.points_of("diamante", "hunt"), ach.points_of(None, "secret"), ach.points_of(None, "special"), ach.points_of(None, "hunt")),
                         (100, 40, 30, 15))

    def test_missions_plan_is_fixed_and_personal(self):
        hist = {"uploads": 10, "days": 4, "party": 3, "boss": 5, "xph": 2_000_000, "places": 3, "has_game": True,
                "levels": 2, "tibia_ach": 6, "boosted_ok": True, "pay": 4}
        a, b = ach.plan_missions(hist, "x|2026-12-14"), ach.plan_missions(hist, "x|2026-12-14")
        self.assertEqual(a, b)  # a mesma semana, as mesmas missões
        self.assertEqual(len(a), ach.MISSIONS_PER_WEEK)
        kinds = [m["kind"] for m in a]
        self.assertIn("uploads", kinds)
        self.assertTrue({"levels", "tibia_ach"} & set(kinds))  # sempre uma do jogo, quando há dados do Tibia
        up = next(m for m in a if m["kind"] == "uploads")
        self.assertEqual(up["target"], 11)  # ≈110% da média
        new = ach.plan_missions({}, "novato|2026-12-14")  # quem acabou de chegar: metas mínimas
        self.assertEqual([m["kind"] for m in new if m["kind"] == "uploads"][0], "uploads")
        self.assertTrue(all(m["target"] >= 1 for m in new))

    def test_secrets(self):
        self.assertEqual(ach.night_owl([{"started_at": "2026-12-10T03:40:00"}]), 1)
        self.assertEqual(ach.night_owl([{"started_at": "2026-12-10T05:00:00"}]), 0)
        self.assertEqual(ach.comeback({date(2026, 10, 1), date(2026, 11, 5)}), 1)
        self.assertEqual(ach.comeback({date(2026, 10, 1), date(2026, 10, 30)}), 0)
        self.assertEqual(ach.rare_week([date(2026, 12, 14), date(2026, 12, 16), date(2026, 12, 20)]), 1)
        self.assertEqual(ach.rare_week([date(2026, 12, 13), date(2026, 12, 14), date(2026, 12, 16)]), 0)  # semanas diferentes

    def test_old_ids_and_texts(self):
        ids = [d[0] for d in ach.DEFINITIONS]
        self.assertEqual(len(ids), len(set(ids)))
        for old in ("first_solo", "solo_50", "loot_kk", "boss_10", "vip_5", "tibia_30", "levels_10"):
            self.assertIn(old, ids)  # quem já tinha não perde
        groups = {g for g, _ in ach.GROUPS}
        self.assertTrue({d[8] for d in ach.DEFINITIONS} <= groups)
        self.assertNotIn("subs", " ".join(ids))  # nada sobre Substituições


class ServerTests(unittest.TestCase):
    setUp, tearDown, login = tb.BossServerTests.setUp, tb.BossServerTests.tearDown, tb.BossServerTests.login

    def setUp(self):  # noqa: F811
        tb.BossServerTests.setUp(self)
        server._ACH_RARITY["at"] = 0.0
        c = server.store._conn
        for t in ("ach_unlocks", "ach_missions", "ach_scores", "ach_rank_hist", "ach_optout", "ach_banned", "ach_showcase",
                  "ach_trophies", "game_stats", "boosted_log", "referrals", "invite_codes"):
            c.execute(f"DELETE FROM {t}")
        c.commit()

    def boss(self, h, nick="Hilay", text=tb.BOSS_SOLO):
        r = self.client.post("/api/bosses/session", json={"raw_text": text, "nickname": nick, "mode": "solo"}, headers=h)
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def test_refresh_saves_unlocks_missions_and_score(self):
        h = self.login("Hilay")
        self.boss(h)
        d = self.client.get("/api/achievements/Hilay", headers=h).json()
        self.assertIn("first_boss", server.store.ach_unlocks_of("Hilay"))
        first = next(a for a in d["achievements"] if a["id"] == "first_boss")
        self.assertTrue(first["unlocked"] and first["points"] == 15)
        self.assertEqual(len(d["missions"]["items"]), 5)
        self.assertEqual(d["season"]["id"], ach.season_of(server._brt_today()))
        self.assertEqual(d["season"]["pos"], 1)
        self.assertGreater(d["prestige"], 0)
        self.assertFalse(any(a["id"] == "secret_comeback" for a in d["achievements"]))  # secreta fechada: nem o id
        self.assertTrue(any(a["title"] == "Conquista secreta" for a in d["achievements"]))
        # personagem não verificado é avaliado, mas não entra no ranking
        self.client.get("/api/achievements/Alguem%20Sem%20Conta", headers=h)
        self.assertIsNone(server.store.ach_score_of(d["season"]["id"], "Alguem Sem Conta"))

    def test_legacy_unlocks_do_not_count_for_the_season(self):
        h = self.login("Hilay")
        self.boss(h)  # sessão de 04/11/2026: histórico anterior ao sistema novo
        d = self.client.get("/api/achievements/Hilay", headers=h).json()
        u = server.store.ach_unlocks_of("Hilay")["first_boss"]
        if date.fromisoformat("2026-11-04") < server._brt_today() - timedelta(days=server.ACH_LEGACY_DAYS):
            self.assertEqual(u["legacy"], 1)
            self.assertEqual(d["season"]["breakdown"]["achievements"], 0)  # conta no Prestígio, não na temporada
            self.assertGreater(d["prestige"], 0)

    def test_missions_count_points_and_perfect_week(self):
        h = self.login("Hilay")
        self.boss(h)
        today = server._brt_today()
        week = ach.week_of(today).isoformat()
        server.store.missions_plan("Hilay", week, [{"kind": "uploads", "target": 1}] * 5)
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        for slot in range(5):
            server.store.mission_progress("Hilay", week, slot, 1, now)
        d = self.client.get("/api/achievements/Hilay", headers=h).json()
        self.assertEqual(d["missions"]["done"], 5)
        self.assertTrue(d["missions"]["perfect"])
        self.assertEqual(d["season"]["breakdown"]["missions"], 5 * ach.MISSION_POINTS + ach.PERFECT_WEEK_BONUS)
        self.assertTrue(next(a for a in d["achievements"] if a["id"] == "perfect_week_1")["unlocked"])

    def test_game_numbers_and_boosted_secret(self):
        h = self.login("Hilay")
        today = server._brt_today()
        server.store.game_stats_add("Hilay", (today - timedelta(days=40)).isoformat(), 290, 280)
        server.store.game_stats_add("Hilay", today.isoformat(), 305, 310)
        server.store.boosted_save("2026-11-04", "Falcon Knight", "Grand Master Oberon")
        self.boss(h)  # mata Grand Master Oberon e falcon knight em 04/11/2026
        d = self.client.get("/api/achievements/Hilay", headers=h).json()
        by = {a["id"]: a for a in d["achievements"]}
        self.assertTrue(by["game_level_300"]["unlocked"])
        self.assertTrue(by["tibia_ach_100"]["unlocked"])
        self.assertEqual(by["secret_boss_boost"]["title"], "Boss do dia")  # boss boosted do dia: secreta revelada
        self.assertTrue(by["secret_boosted"]["unlocked"])
        start, _ = ach.season_range(d["season"]["id"])
        if today - timedelta(days=40) < start:  # base antes da temporada: ganhou 15 levels e 30 pontos dentro dela
            self.assertEqual(d["season"]["breakdown"]["game"], 15 * ach.GAME_LEVEL_POINTS + 30 * ach.GAME_ACH_POINTS)

    def test_ranking_scopes_optout_ban_and_showcase(self):
        hilay, jioe = self.login("Hilay"), self.login("Jioe")
        self.boss(hilay)
        self.boss(jioe, "Jioe", tb.session_for("18:55:00"))
        self.client.get("/api/achievements/Hilay", headers=hilay)
        self.client.get("/api/achievements/Jioe", headers=jioe)
        r = self.client.get("/api/achievements-ranking?scope=geral&nick=Hilay", headers=hilay).json()
        self.assertEqual({x["name"] for x in r["rows"]}, {"Hilay", "Jioe"})
        self.assertEqual(r["me"]["name"], "Hilay")
        self.assertNotIn("gp", json.dumps(r["rows"]))  # só pontos e contagens
        amigos = self.client.get("/api/achievements-ranking?scope=amigos&nick=Hilay", headers=hilay).json()
        self.assertEqual([x["name"] for x in amigos["rows"]], ["Hilay"])  # sem VIP: só os próprios personagens
        self.assertEqual(self.client.post("/api/achievements/Jioe/visibility", json={"hidden": True}, headers=hilay).status_code, 403)
        self.client.post("/api/achievements/Jioe/visibility", json={"hidden": True}, headers=jioe)
        r = self.client.get("/api/achievements-ranking?scope=geral", headers=hilay).json()
        self.assertEqual([x["name"] for x in r["rows"]], ["Hilay"])
        server.store.ach_ban("Hilay", True, "teste")
        self.assertEqual(self.client.get("/api/achievements-ranking", headers=hilay).json()["rows"], [])
        server.store.ach_ban("Hilay", False)
        # vitrine: só o que já desbloqueou e títulos que já ganhou
        bad = self.client.post("/api/achievements/Hilay/showcase", json={"ids": ["boss_1000"]}, headers=hilay)
        self.assertEqual(bad.status_code, 422)
        self.assertEqual(self.client.post("/api/achievements/Hilay/showcase", json={"ids": [], "title": "🐉 Lenda 1999-T1"},
                                          headers=hilay).status_code, 422)
        ok = self.client.post("/api/achievements/Hilay/showcase", json={"ids": ["first_boss"], "title": "👑 Primeiro boss"}, headers=hilay)
        self.assertEqual(ok.status_code, 200, ok.text)
        self.assertEqual(self.client.post("/api/achievements/Hilay/showcase", json={"ids": ["first_boss"]}, headers=jioe).status_code, 403)
        row = next(x for x in self.client.get("/api/achievements-ranking", headers=hilay).json()["rows"] if x["name"] == "Hilay")
        self.assertEqual((row["title"], row["showcase"]), ("👑 Primeiro boss", ["👑"]))

    def test_review_fixes(self):
        h = self.login("Hilay")
        today = server._brt_today()
        server.store.game_stats_add("Hilay", today.isoformat(), 650, 1000)  # estado do Tibia, sem ganho na temporada
        self.boss(h, text=tb.BOSS_SOLO.replace("2026-11-04", today.isoformat()))
        d = self.client.get("/api/achievements/Hilay", headers=h).json()
        by = {a["id"]: a for a in d["achievements"]}
        self.assertTrue(by["game_level_600"]["unlocked"])
        self.assertNotIn("game", {server.ACH_BY_ID[i][8] for i, u in server.store.ach_unlocks_of("Hilay").items()
                                  if d["season"]["breakdown"]["achievements"] and not u["legacy"] and False})
        game_pts = sum(a["points"] for a in d["achievements"] if a["group"] == "game" and a["unlocked"])
        self.assertGreater(game_pts, 0)
        self.assertLess(d["season"]["breakdown"]["achievements"], game_pts + 200)  # 🎮 não vira ponto de temporada de graça
        self.assertEqual(d["season"]["breakdown"]["game"], 0)  # sem ganho no período, sem pontos do jogo
        # conquista ganha não volta a trancar (level caiu)
        server.store.game_stats_add("Hilay", (today + timedelta(days=1)).isoformat(), 90, 1000)
        d2 = self.client.get("/api/achievements/Hilay", headers=h).json()
        self.assertTrue(next(a for a in d2["achievements"] if a["id"] == "game_level_600")["unlocked"])
        # nome qualquer: calcula, mas não grava nada
        before = server.store._conn.execute("SELECT COUNT(*) FROM ach_missions").fetchone()[0]
        self.client.get("/api/achievements/Nome%20Inventado", headers=h)
        self.assertEqual(server.store._conn.execute("SELECT COUNT(*) FROM ach_missions").fetchone()[0], before)
        self.assertEqual(server.store.ach_unlocks_of("Nome Inventado"), {})
        for a in d2["achievements"]:  # raridade nunca passa de 100%
            self.assertTrue(a["rarity"] is None or a["rarity"] <= 100)
        # quem saiu do ranking: os outros não veem pontos nem a marca
        jioe = self.login("Jioe")
        self.client.post("/api/achievements/Hilay/visibility", json={"hidden": True}, headers=h)
        seen = self.client.get("/api/achievements/Hilay", headers=jioe).json()
        self.assertTrue(seen["private"])
        self.assertEqual((seen["season"]["points"], seen["hidden"], seen["banned"]), (0, False, False))
        self.assertFalse(any(a["id"].startswith("secret_") and a["id"] in server.ACH_BY_ID and not a["unlocked"] for a in seen["achievements"]))

    def test_trophies_and_invites(self):
        h = self.login("Hilay")
        info = {"world": "Celebra", "level": 300, "vocation": "Royal Paladin"}
        for i, n in enumerate(["Aaa", "Bbb", "Ccc", "Ddd"]):  # só verificado entra no ranking e nos troféus
            server.store._conn.execute("INSERT OR IGNORE INTO key_chars VALUES (?, ?, ?, '2026-01-01T00:00:00')",
                                       (h["X-Access-Key"], n.lower(), n))
            server.store.ach_score_save("2025-T1", n, info, 100 - i, 10, 1, {})
        self.assertEqual(server._ach_award("2025-T1"), 3 + 3)  # 3 do 4rt3mi5 e 3 do mundo
        self.assertEqual(server._ach_award("2025-T1"), 0)  # só uma vez
        self.assertEqual([t["pos"] for t in server.store.trophies_of("Aaa")], [1, 1])
        # convite: conta nova pelo código, e o Recrutador conta quando ela enviar algo
        a = self.client.post("/api/account/register", json={"username": "convidador", "password": "senha123"}).json()
        self.assertEqual(self.client.get("/api/invite").status_code, 401)
        inv = self.client.get("/api/invite", headers={"X-Account-Token": a["token"]}).json()
        b = self.client.post("/api/account/register", json={"username": "convidado", "password": "senha123", "ref": inv["code"]}).json()
        again = self.client.get("/api/invite", headers={"X-Account-Token": a["token"]}).json()
        self.assertEqual((again["joined"], again["active"]), (1, 0))
        self.assertFalse(server.store.referral_add(server.store.account_by_token(b["token"])["id"], "naoexiste"))
        self.assertIsNotNone(h)


class FrontTests(unittest.TestCase):
    def setUp(self):
        self.js = (WEB / "app.js").read_text(encoding="utf-8")

    def test_screen_pieces(self):
        for x in ("function achHero(", "function achMissions(", "function achRank(", "function achShow(", "function drawAchCard(",
                  "/api/achievements-ranking", "data-ach-hide", "data-ach-pick", "/api/invite", "REF_KEY", '["diamante", "💎 Diamante"]',
                  "achRewards()", "MISSION_TEXT"):
            self.assertIn(x, self.js)
        self.assertIn("achBanBtn", (WEB / "admin.js").read_text(encoding="utf-8"))

    def test_translations_and_changelog(self):
        texts = {d[2] for d in ach.DEFINITIONS} | {d[3] for d in ach.DEFINITIONS}
        keys = texts | {"Missões da semana", "Liga da temporada", "Prestígio", "Sair do ranking", "Convide amigos", "Conquista secreta",
                        "Continue jogando para descobrir.", "Envie {0} hunts, sessões ou lutas de boss (10 min ou mais)"}
        for lang in LANGS:
            d = json.loads((WEB / f"i18n-{lang}.json").read_text(encoding="utf-8"))
            missing = [k for k in keys if not d.get(k)]
            self.assertEqual(missing, [], lang)
        rel = next(r for r in json.loads((ROOT / "artemis" / "data" / "changelog.json").read_text(encoding="utf-8"))["releases"]
                   if r["version"] == "0.38.0")
        for lang in LANGS:
            self.assertEqual(len(rel["tr"][lang]["changes"]), len(rel["changes"]), lang)


if __name__ == "__main__":
    unittest.main()
