"""💬 Posts dos CMs (Community Managers) no fórum do tibia.com, a partir do que o administrador cola no painel.

O tibia.com não deixa o servidor baixar as páginas do fórum, então o administrador abre a página no navegador e cola o
código dela (Ctrl+U, Ctrl+A, Ctrl+C) no painel. Dois tipos de página servem:

- **CM Post Archive** (a lista): data, área do fórum, tópico e o número de cada post dos CMs;
- **um tópico** (o link "View" da lista): o texto de cada post, quem escreveu e se foi editado. Só os posts dos CMs
  ficam guardados; os dos jogadores são ignorados.

Do HTML colado só saem dados; o texto do post passa pela mesma limpeza das notícias (lista fechada de tags).
"""
from __future__ import annotations

import html
import re
import urllib.parse
from datetime import datetime, timedelta, timezone

from artemis.core import tibianews

POST_URL = "https://www.tibia.com/forum/?action=thread&postid={id}#post{id}"
MAX_TEXT = 20_000  # caracteres do texto limpo de um post

_TAGS = re.compile(r"<script.*?</script>|<style.*?</style>|<[^>]+>", re.S | re.I)
# uma linha da lista: as células não podem conter outra tabela (a página tem tabelas dentro de tabelas)
_CELL = r"((?:(?!<t[dr]\b|</tr>).)*?)"
_LIST_ROW = re.compile(rf"<tr[^>]*>\s*<td[^>]*>{_CELL}</td>\s*<td[^>]*>{_CELL}</td>\s*<td[^>]*>(?:(?!</tr>|<tr\b).)*?postid=(\d+)",
                       re.S | re.I)
_LIST_DATE = re.compile(r"([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{4}),?\s+(\d{1,2}):(\d{2}):(\d{2})\s*(CES?T)?")
_POST_START = re.compile(r"<div[^>]*\bid=\"Post_(\d+)\"[^>]*>", re.I)
_AUTHOR = re.compile(r"subtopic=characters(?:&amp;|&)name=([^\"'&]+)", re.I)
_RANK = re.compile(r"<font[^>]*class=\"ff_smallinfo\"[^>]*>(.*?)<br", re.S | re.I)
_TEXT_START = re.compile(r"<div[^>]*class=\"PostText\"[^>]*>", re.I)
_TEXT_END = re.compile(r"<div[^>]*class=\"PostLower\"", re.I)
_DETAILS = re.compile(r"<div[^>]*class=\"PostDetails\"[^>]*>(.*?)</div>", re.S | re.I)
_FORUM_DATE = re.compile(r"(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2}):(\d{2})")
_EDITED = re.compile(r"Edited\s+by\s+(.+?)\s+on\s+(\d{2}\.\d{2}\.\d{4}\s+\d{2}:\d{2}:\d{2})", re.S | re.I)
_TITLE = re.compile(r"class=\"ForumTitleText\"[^>]*>\s*(?:<b>)?(.*?)(?:</b>)?\s*</div>", re.S | re.I)
_CRUMBS = re.compile(r"class=\"ForumBreadCrumbs\"[^>]*>(.*?)</div>", re.S | re.I)
_CRUMB_LINK = re.compile(r"<a[^>]*boardid=\d+[^>]*>(.*?)</a>", re.S | re.I)
_THREAD_ID = re.compile(r"threadid=(\d+)", re.I)
_MONTHS = {m: i for i, m in enumerate(("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1)}
_CM_RANK = re.compile(r"community\s*manager|\bCM\b", re.I)


class CmPostsError(ValueError):
    """O texto colado não parece nem o CM Post Archive nem um tópico do fórum do tibia.com."""


def _text(s: str) -> str:
    return " ".join(html.unescape(_TAGS.sub(" ", s or "")).split())


def _berlin_offset(naive: datetime) -> timedelta:
    """Horário do fórum (Alemanha): CEST (+2) do último domingo de março ao último domingo de outubro; CET (+1) no resto."""
    def last_sunday(year: int, month: int) -> datetime:
        d = datetime(year, month + 1, 1) - timedelta(days=1)
        return d - timedelta(days=(d.weekday() + 1) % 7)
    start = last_sunday(naive.year, 3).replace(hour=2)
    end = last_sunday(naive.year, 10).replace(hour=3)
    return timedelta(hours=2) if start <= naive < end else timedelta(hours=1)


def _utc(naive: datetime, label: str | None = None) -> str:
    off = timedelta(hours=2 if label == "CEST" else 1) if label else _berlin_offset(naive)
    return (naive - off).replace(tzinfo=timezone.utc).isoformat()


def _forum_date(s: str) -> str | None:
    m = _FORUM_DATE.search(s or "")
    if not m:
        return None
    d, mo, y, hh, mi, ss = (int(x) for x in m.groups())
    try:
        return _utc(datetime(y, mo, d, hh, mi, ss))
    except ValueError:
        return None


def thread_key(title: str) -> str:
    """Título do tópico para comparar (o Auditorium usa "Thread: <título da notícia>")."""
    t = " ".join(html.unescape(title or "").split())
    t = re.sub(r"^thread:\s*", "", t, flags=re.I)
    return t.casefold()


def parse_list(raw: str) -> list[dict]:
    """CM Post Archive: [{post_id, posted_at (UTC), board, thread}] na ordem da página."""
    out, seen = [], set()
    for date_cell, where, pid in _LIST_ROW.findall(raw or ""):
        m = _LIST_DATE.search(_text(date_cell).replace("\xa0", " "))
        if not m or m.group(1).lower() not in _MONTHS:
            continue
        mon, day, year, hh, mi, ss, label = m.groups()
        try:
            when = _utc(datetime(int(year), _MONTHS[mon.lower()], int(day), int(hh), int(mi), int(ss)), label)
        except ValueError:
            continue
        parts = [p for p in (_text(x) for x in re.split(r"<br\s*/?>", where, flags=re.I)) if p]
        if int(pid) in seen:
            continue
        seen.add(int(pid))
        out.append({"post_id": int(pid), "posted_at": when, "board": (parts[0] if parts else "")[:120],
                    "thread": (parts[1] if len(parts) > 1 else "")[:200]})
    return out


def _post_html(block: str) -> str:
    s = _TEXT_START.search(block)
    if not s:
        return ""
    e = _TEXT_END.search(block, s.end())
    body = block[s.end():e.start() if e else len(block)]
    body = re.sub(r"<div[^>]*class=\"ForumDesktopElements\"[^>]*>.*?</div>", "", body, flags=re.S | re.I)
    # links do próprio fórum vêm sem o endereço ("?action=thread…"): completa para abrir no tibia.com
    body = re.sub(r"(href=[\"'])\?", r"\1https://www.tibia.com/forum/?", body, flags=re.I)
    clean = tibianews.sanitize(body)
    clean = re.sub(r"^(?:\s*<br>\s*)+|(?:\s*<br>\s*)+$", "", clean)
    return clean[:MAX_TEXT]


def parse_thread(raw: str) -> dict:
    """Um tópico do fórum: {thread, board, thread_id, posts: [só os dos CMs]}."""
    raw = raw or ""
    t = _TITLE.search(raw)
    thread = _text(t.group(1))[:200] if t else ""
    board = ""
    c = _CRUMBS.search(raw)
    if c:
        links = _CRUMB_LINK.findall(c.group(1))
        board = _text(links[-1])[:120] if links else ""
    tid = _THREAD_ID.search(raw)
    starts = list(_POST_START.finditer(raw))
    posts = []
    for i, m in enumerate(starts):
        block = raw[m.start():starts[i + 1].start() if i + 1 < len(starts) else len(raw)]
        opening = m.group(0)
        rank_m = _RANK.search(block)
        rank = _text(rank_m.group(1)) if rank_m else ""
        is_cm = "CipPost" in opening or "cip_post_icon" in block[:3000] or bool(_CM_RANK.search(rank))
        if not is_cm:
            continue
        a = _AUTHOR.search(block)
        author = urllib.parse.unquote_plus(html.unescape(a.group(1)))[:40] if a else ""
        details = _DETAILS.search(block)
        dtext = _text(details.group(1)) if details else ""
        ed = _EDITED.search(dtext)
        body = _post_html(block)
        own = _text(re.sub(r"<blockquote>.*?</blockquote>", " ", body, flags=re.S))  # sem a citação do jogador
        posts.append({"post_id": int(m.group(1)), "author": author, "rank": rank[:60], "posted_at": _forum_date(dtext),
                      "edited_at": _forum_date(ed.group(2)) if ed else None, "content_html": body,
                      "content_text": _text(body)[:MAX_TEXT], "topics": topics("", own)})  # do título: ver thread_topics
    return {"thread": thread, "board": board, "thread_id": int(tid.group(1)) if tid else None, "posts": posts,
            "all_posts": len(starts)}


def parse(raw: str) -> dict:
    """Descobre o tipo da página colada. {"kind": "list"|"thread", ...}."""
    if _POST_START.search(raw or ""):
        data = parse_thread(raw)
        return {"kind": "thread", **data}
    rows = parse_list(raw)
    if rows:
        return {"kind": "list", "rows": rows}
    raise CmPostsError("Não reconheci a página. No tibia.com, abra o CM Post Archive (ou o tópico pelo link View), "
                       "aperte Ctrl+U, depois Ctrl+A e Ctrl+C, e cole aqui.")


# ------------------------------------------------------------------ selos de assunto (o que o post é)
_TOPICS = (
    ("ticker", re.compile(r"news ticker", re.I), True),
    ("bug", re.compile(r"\bbugs?\b|\bfix(?:ed|es|ing)?\b|\bissues?\b|\berrors?\b|\bglitch|\bcrash", re.I), False),
    ("update", re.compile(r"\bupdates?\b|\bpatch(?:es)?\b|\brelease[ds]?\b|\bbalanc|\bnew features?\b|\bchangelog", re.I), False),
    ("event", re.compile(r"\bevents?\b|\bcalendar\b|\banniversary\b|\bdouble (?:xp|exp|loot|skill)|rapid respawn|\bboosted\b", re.I), False),
    ("rules", re.compile(r"\brules?\b|\bbann(?:ed|ishment)\b|\bpunish|\babus(?:e|ed|ing)\b|\bbot(?:s|ting)?\b|\bcheat", re.I), False),
    ("maintenance", re.compile(r"server save|maintenance|downtime|\brestart|\boffline\b|\blag\b|connection problems|ddos", re.I), False),
)


def topics(thread: str, text: str) -> list[str]:
    """Até 3 selos: ticker (pelo tópico), bug, update, event, rules, maintenance (pelo título e pelo texto)."""
    out = []
    for key, rx, thread_only in _TOPICS:
        if rx.search(thread or "") or (not thread_only and rx.search(text or "")):
            out.append(key)
    return out[:3]
