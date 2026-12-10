"""0.36.6: 💬 O que os CMs estão falando? — os posts dos CMs no fórum (colados pelo administrador), ligados às notícias;
a busca no arquivo de notícias foi para 📰 Novidades do Tibia."""
import json
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

import tests  # noqa: F401  # isola o banco: precisa vir antes de importar o servidor
from artemis.core import cmposts
from tests import test_v023 as v023
from tests.test_server import server

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "artemis" / "web"
LANGS = ("en", "es", "ja", "de", "pl", "fr", "ru")

# páginas no formato do tibia.com (texto inventado para o teste)
LIST_HTML = """<table><tr><td><table><tr><td>CM Post List</td></tr></table>
<table><tr><td>Post Date</td><td>Forum Board and Thread Title</td><td></td></tr>
<tr style="background-color:#F1E0C6;"><td>Dec&nbsp;10&nbsp;2026, 10:40:10&nbsp;CET</td><td style="width:90%;">Auditorium (English Only)<br>News Ticker Messages December 2026</td><td>[<a href="https://www.tibia.com/forum/?action=thread&amp;postid=1003#post1003">View</a>]</td></tr>
<tr style="background-color:#D4C0A1;"><td>Jul&nbsp;03&nbsp;2026, 09:09:00&nbsp;CEST</td><td style="width:90%;">Auditorium (English Only)<br>Thread: Winter Update 2026</td><td>[<a href="https://www.tibia.com/forum/?action=thread&amp;postid=1001#post1001">View</a>]</td></tr>
</table></td></tr></table>"""


def post(pid, author, rank, text, date, cm=True, edited=""):
    cls = "ForumPost CipPostWithBorderImage" if cm else "ForumPost"
    icon = '<img class="CipPostIcon" src="x.gif">' if cm else ""
    return (f'<td><div class="{cls}" id="Post_{pid}"><div class="PostBody"><div class="PostUpper"><div class="PostCharacterText"><div><b>'
            f'<a href="https://www.tibia.com/community/?subtopic=characters&amp;name={author}" class="BreakLongWords">{author}</a></b><br>'
            f'<font class="ff_smallinfo">{rank}<br>{icon}<br></font></div></div><div class="PostText"><div class="ForumDesktopElements"><br></div>'
            f'{text}</div></div><div class="PostLower"><div class="PostDetailsHelper"><div class="PostDetails">{date}{edited}</div></div>'
            f'<div class="PostActions"><div class="AdditionalBox">Post #{pid}</div></div></div></div></div></td>')


THREAD_HTML = ('<div class="ForumBreadCrumbs"><a href="https://www.tibia.com/forum/?action=main&amp;sectionid=12">Community Boards</a> | '
               '<a href="https://www.tibia.com/forum/?action=board&amp;boardid=89516">Auditorium (English Only)</a> | <b>Thread: Win...</b></div>'
               '<div class="ForumTitleText"><b>Thread: Winter Update 2026</b></div>'
               '<a href="https://www.tibia.com/forum/?action=thread&threadid=777&pagenumber=2">2</a>'
               + post(1001, "Rejana", "Community Manager", '<blockquote class="QuoteText">Is it a bug?</blockquote>The bug was fixed with the '
                      'server save. <script>alert(1)</script>See <a href="?action=thread&amp;postid=999#post999">here</a>.',
                      "03.07.2026 09:09:00", edited="<br>Edited by Rejana<br>on 03.07.2026 10:00:00")
               + post(1002, "Jogador", "Legend of Marksmanship", "I found a bug in the event", "03.07.2026 10:09:00", cm=False)
               + post(1004, "Mirade", "Community Manager", "We extended the event until next week.", "04.12.2026 08:22:29"))


class ParserTests(unittest.TestCase):
    def test_list(self):
        r = cmposts.parse(LIST_HTML)
        self.assertEqual(r["kind"], "list")
        self.assertEqual([(x["post_id"], x["posted_at"], x["thread"]) for x in r["rows"]],
                         [(1003, "2026-12-10T09:40:10+00:00", "News Ticker Messages December 2026"),  # CET = +1
                          (1001, "2026-07-03T07:09:00+00:00", "Thread: Winter Update 2026")])        # CEST = +2

    def test_thread_keeps_only_cm_posts_and_cleans_text(self):
        r = cmposts.parse(THREAD_HTML)
        self.assertEqual((r["kind"], r["thread"], r["board"], r["thread_id"], r["all_posts"]),
                         ("thread", "Thread: Winter Update 2026", "Auditorium (English Only)", 777, 3))
        self.assertEqual([p["post_id"] for p in r["posts"]], [1001, 1004])  # o post do jogador fica de fora
        p = r["posts"][0]
        self.assertEqual((p["author"], p["posted_at"], p["edited_at"]), ("Rejana", "2026-07-03T07:09:00+00:00", "2026-07-03T08:00:00+00:00"))
        self.assertNotIn("script", p["content_html"])
        self.assertIn('href="https://www.tibia.com/forum/?action=thread&amp;postid=999#post999"', p["content_html"])  # link completo
        self.assertIn("<blockquote>Is it a bug?</blockquote>", p["content_html"])
        self.assertEqual(p["topics"], ["bug", "maintenance"])  # do texto do CM (a citação do jogador não conta)
        self.assertEqual(r["posts"][1]["posted_at"], "2026-12-04T07:22:29+00:00")  # inverno: CET

    def test_topics_and_thread_key(self):
        self.assertEqual(cmposts.topics("News Ticker Messages December 2026", ""), ["ticker"])
        self.assertEqual(cmposts.topics("", "The bot users were banned."), ["rules"])
        self.assertEqual(cmposts.thread_key("Thread:  Winter  Update 2026"), "winter update 2026")

    def test_unknown_page(self):
        with self.assertRaises(cmposts.CmPostsError):
            cmposts.parse("<html><body>outra coisa</body></html>")


class EndpointTests(unittest.TestCase):
    setUp_base, tearDown, login = v023.SubsTests.setUp, v023.SubsTests.tearDown, v023.SubsTests.login

    def setUp(self):
        self.setUp_base()
        conn = server.store._conn
        conn.execute("DELETE FROM cm_posts")
        conn.execute("DELETE FROM tibia_news WHERE id IN (91001, 91002)")
        conn.commit()
        self.admin = {"X-Admin-Token": server.CONFIG["admin_token"]}

    def test_admin_paste_and_public_view(self):
        self.assertEqual(self.client.post("/api/admin/cmposts", json={"raw_html": LIST_HTML}).status_code, 401)
        r = self.client.post("/api/admin/cmposts", json={"raw_html": LIST_HTML}, headers=self.admin).json()
        self.assertEqual((r["kind"], r["found"], r["added"], r["total"], r["with_text"]), ("list", 2, 2, 2, 0))
        self.assertEqual({m["post_id"] for m in r["missing"]}, {1001, 1003})  # falta colar o tópico
        r = self.client.post("/api/admin/cmposts", json={"raw_html": THREAD_HTML}, headers=self.admin).json()
        self.assertEqual((r["kind"], r["found"], r["added"], r["updated"], r["with_text"]), ("thread", 2, 1, 1, 2))
        self.assertEqual([m["post_id"] for m in r["missing"]], [1003])
        bad = self.client.post("/api/admin/cmposts", json={"raw_html": "<html>" + "x" * 40 + "</html>"}, headers=self.admin)
        self.assertEqual(bad.status_code, 422)
        # notícia com o mesmo título do tópico: as duas se ligam
        server.store.save_tibia_news_list([{"id": 91001, "date": "2026-12-04", "title": "Winter Update 2026", "category": "development", "type": "news"}])
        h = self.login("Hilay")
        d = self.client.get("/api/tibia/cms?days=365", headers=h).json()
        winter = [p for p in d["posts"] if p["thread"] == "Thread: Winter Update 2026"]
        self.assertEqual({p["id"] for p in winter}, {1001, 1004})
        self.assertEqual(winter[0]["news"]["id"], 91001)
        self.assertEqual(winter[0]["thread_topics"], ["update"])  # do título: aparece uma vez, no tópico
        ticker = next(p for p in d["posts"] if p["id"] == 1003)
        self.assertIsNone(ticker["html"])
        self.assertEqual(ticker["thread_topics"], ["ticker"])
        a = self.client.get("/api/tibia/archive?from=2026-12-01&to=2026-12-31", headers=h).json()
        self.assertEqual(next(n for n in a["rows"] if n["id"] == 91001)["cm"], 2)
        # aviso do Início: sem visita, os últimos 3 dias; com visita, o que veio depois
        new = self.client.get("/api/tibia/cms/new", headers=h).json()
        self.assertEqual(new["latest_id"], 1004)
        self.assertEqual(self.client.get("/api/tibia/cms/new?after=1003", headers=h).json()["count"], 1)
        self.assertEqual(self.client.get("/api/tibia/cms/new?after=1004", headers=h).json()["count"], 0)
        # o administrador apaga um post
        self.assertEqual(self.client.delete("/api/admin/cmposts/1003", headers=self.admin).json()["total"], 2)

    def test_recent_count_on_first_visit(self):
        now = datetime.now(timezone.utc)
        server.store.save_cm_list([{"post_id": 5, "posted_at": (now - timedelta(hours=5)).isoformat(), "board": "b", "thread": "t"},
                                   {"post_id": 6, "posted_at": (now - timedelta(days=9)).isoformat(), "board": "b", "thread": "t"}],
                                  cmposts.thread_key)
        h = self.login("Hilay")
        self.assertEqual(self.client.get("/api/tibia/cms/new", headers=h).json()["count"], 1)
        self.assertEqual(len(self.client.get("/api/tibia/cms?days=7", headers=h).json()["posts"]), 1)


class FrontTests(unittest.TestCase):
    def setUp(self):
        self.js = (WEB / "app.js").read_text(encoding="utf-8")
        self.html = (WEB / "index.html").read_text(encoding="utf-8")

    def test_archive_moved_to_news_and_cms_is_forum(self):
        tnews = self.html[self.html.index('id="pageTnews"'):self.html.index('id="pageCms"')]
        self.assertIn('id="archForm"', tnews)
        cms = self.html[self.html.index('id="pageCms"'):self.html.index('id="pageCal"')]
        self.assertNotIn("archForm", cms)
        self.assertIn("`/api/tibia/cms?", self.js)
        self.assertIn("cmHomeCard", self.js)
        admin = (WEB / "admin.html").read_text(encoding="utf-8")
        self.assertIn('id="cmHtml"', admin)

    def test_changelog_and_translations(self):
        rel = next(r for r in json.loads((ROOT / "artemis" / "data" / "changelog.json").read_text(encoding="utf-8"))["releases"]
                   if r["version"] == "0.36.6")
        for lang in LANGS:
            self.assertEqual(len(rel["tr"][lang]["changes"]), len(rel["changes"]), lang)
        keys = ["💬 Os CMs comentaram isto ({0})", "{0} falas novas dos CMs no fórum", "Copiar o resumo da semana",
                "O texto deste post ainda não foi trazido para cá.", "🐞 Correção de bug", "respondeu {0} vezes hoje"]
        for lang in LANGS:
            d = json.loads((WEB / f"i18n-{lang}.json").read_text(encoding="utf-8"))
            for k in keys:
                self.assertTrue(d.get(k), f"{lang}: {k}")


if __name__ == "__main__":
    unittest.main()
