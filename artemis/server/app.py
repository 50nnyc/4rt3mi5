"""Servidor do 4rt3mi5: API + site (o mesmo site roda dentro do app desktop).

Acesso:
1. O criador gera um código de acesso (máx. 30 dias) - `admin.bat create "Nome"`.
2. No primeiro uso o app pede o main character; o servidor gera um CÓDIGO DE VERIFICAÇÃO,
   a pessoa coloca no comentário do personagem no tibia.com e o servidor confere pelo TibiaData.
   A partir daí o código de acesso fica preso a esse personagem: quem copiar o código de
   outra pessoa não consegue passar da verificação.
3. Cada aparelho verificado recebe um token (X-Device-Token). Depois disso o comentário pode
   ser apagado. Outros personagens (alts / main novo) são vinculados do mesmo jeito.
4. Qualquer aparelho liberado VÊ as informações de qualquer personagem, mas só ENVIA
   (Lootsplit / Stacker) em nome de personagens vinculados ao seu código.
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import os
import secrets
import sys
import threading
import time
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import re
from collections import deque
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from pydantic import BaseModel, Field

from artemis import APP_NAME, __version__
from artemis.core import achievements as ach
from artemis.core import bosses as boss_core
from artemis.core import samesession as same_core
from artemis.core import captcha
from artemis.core import rotations as rot
from artemis.core import damage as damage_core
from artemis.core import imbuing
from artemis.core import xlsx as xlsx_core
from artemis.core import party as party_core
from artemis.core import report as report_core
from artemis.core.parser import ParseError
from artemis.core.report import profit_of, report_from_text
from artemis.core.session import item_key, parse_solo_session
from artemis.core.levels import level_for_xp, xp_at, xp_to_next_level
from artemis.core import cmposts, tibiacal, tibianews, tibiaboosted, tibialibrary
from artemis.core import translate as translate_core
from artemis.core import rankscan
from artemis.core import vocation as vocation_core
from artemis.core.tibiadata import (HIGHSCORE_CATEGORIES, TibiaDataError, fetch_character, fetch_experience,
                                    fetch_highscore_page, fetch_worlds_list)

from . import mailer
from .db import BASE_PLAYER_TYPES, Store, extra_player_types, name_key, normalize_key, session_content_hash

INVALID_KEY = "Chave de acesso inválida, envie mensagem ao criador."
DEVICE_NOT_VERIFIED = "Este aparelho ainda não foi verificado. Informe o seu main character."
KEY_TAKEN = ("Este código de acesso já está vinculado a outro personagem. "
             "Informe um personagem seu que já foi verificado com este código.")
FORBIDDEN_UPLOAD = "Você não pode subir informações deste personagem."
FORBIDDEN_HINT = "Vincule este personagem ao seu código em ☰ → Meus personagens."
CHECK_COOLDOWN = 10  # segundos entre conferências do mesmo código


def _base_dir() -> Path:
    return Path(sys.executable).parent if getattr(sys, "frozen", False) else Path.cwd()


DATA_DIR = Path(os.environ.get("ARTEMIS_DATA_DIR", _base_dir() / "data"))
WEB_DIR = Path(__file__).resolve().parent.parent / "web"
CONFIG_PATH = DATA_DIR / "server.json"


def load_config() -> dict:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    cfg = {"host": "0.0.0.0", "port": 8000}
    if CONFIG_PATH.exists():
        cfg.update(json.loads(CONFIG_PATH.read_text(encoding="utf-8")))
    changed = False
    if not cfg.get("admin_token"):  # senha do painel de administração (só do criador)
        cfg["admin_token"] = secrets.token_urlsafe(18)
        changed = True
    # 0.17.0: "pepper" das senhas das contas. Fica FORA do banco: quem copiar só o banco (ou um backup dele) não
    # consegue testar senha nenhuma. Se ARTEMIS_PW_PEPPER estiver definido no ambiente (.env), ele vale.
    if not cfg.get("pw_pepper"):
        cfg["pw_pepper"] = secrets.token_hex(32)
        changed = True
    if changed:
        CONFIG_PATH.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    return cfg


CONFIG = load_config()
store = Store(DATA_DIR / "artemis.db")
store.pepper = os.environ.get("ARTEMIS_PW_PEPPER") or CONFIG["pw_pepper"]

# Tabela de itens/NPCs da TibiaWiki BR (gerada pelo importador, versionada no projeto).
WIKI_FILE = Path(__file__).resolve().parent.parent / "data" / "tibiawiki.json"
if WIKI_FILE.exists():
    _wiki = json.loads(WIKI_FILE.read_text(encoding="utf-8"))
    if _wiki.get("imported_at") != store.wiki_imported_at():
        print("Carregando itens da TibiaWiki:", store.load_wiki(_wiki))
HUNTS_FILE = WIKI_FILE.parent / "hunts.json"
if HUNTS_FILE.exists():
    _h = json.loads(HUNTS_FILE.read_text(encoding="utf-8"))
    if _h.get("imported_at") != store.meta("hunts_imported_at"):
        print("Carregando hunts da TibiaWiki:", store.load_places(_h))


BACKUP_DIR = DATA_DIR / "backups"
BACKUP_KEEP = int(os.environ.get("ARTEMIS_BACKUP_KEEP", "14"))  # backups diários guardados (os mais velhos saem)


def daily_backup(now: datetime | None = None) -> Path | None:
    """Um backup por dia em data/backups/artemis-AAAAMMDD.db; mantém só os BACKUP_KEEP mais novos."""
    now = now or datetime.now()
    path = BACKUP_DIR / f"artemis-{now:%Y%m%d}.db"
    if path.exists():
        return None
    store.backup_to(path)
    store.set_meta("last_backup", now.isoformat(timespec="seconds"))
    for old in sorted(BACKUP_DIR.glob("artemis-*.db"), reverse=True)[BACKUP_KEEP:]:
        old.unlink(missing_ok=True)
    return path


@asynccontextmanager
async def lifespan(_app: FastAPI):
    async def purge_loop():
        while True:
            store.purge_expired()
            await asyncio.sleep(600)  # a cada 10 minutos apaga chaves vencidas

    async def backup_loop():
        while True:
            try:
                await asyncio.to_thread(daily_backup)
            except Exception as e:  # backup nunca derruba o servidor
                print("Falha no backup automático:", e)
            await asyncio.sleep(3600)  # confere a cada hora se o backup do dia já foi feito
    async def news_loop():
        await asyncio.sleep(5)
        while True:
            try:
                await asyncio.to_thread(sync_tibia_news)
            except Exception as e:  # notícia nunca derruba o servidor
                print("Falha ao atualizar as notícias do Tibia:", e)
            await asyncio.sleep(NEWS_SYNC_EVERY)
    async def xp_loop():
        # 0.25.1: snapshot de XP de todos os cadastrados, todo dia às 09h (Brasília)
        while True:
            await asyncio.sleep(_seconds_until_next_update())
            await _scan_with_retries()  # 0.38.0: com novas tentativas se o TibiaData estiver fora do ar
            try:  # 0.38.0: conquistas, missões e ranking da temporada (depois da varredura, com a memória já devolvida)
                r = await asyncio.to_thread(_ach_nightly)
                print(f"Conquistas: {r['chars']} personagens, {r['awarded']} troféus")
            except Exception as e:  # noqa: BLE001
                print("Falha nas conquistas da noite:", e)
            finally:
                rankscan.devolve_memoria()
    tasks = [asyncio.create_task(purge_loop()), asyncio.create_task(backup_loop()),
             asyncio.create_task(xp_loop())]
    if NEWS_SYNC_EVERY > 0:
        tasks.append(asyncio.create_task(news_loop()))
    yield
    for task in tasks:
        task.cancel()


app = FastAPI(title=APP_NAME, version=__version__, lifespan=lifespan,
              docs_url=None, redoc_url=None, openapi_url=None)  # sem documentação pública da API


@app.exception_handler(RequestValidationError)
async def invalid_input(_request: Request, exc: RequestValidationError):
    """Dados fora do formato/tamanho permitido: mensagem curta, sem ecoar o que foi enviado."""
    fields = sorted({str(e.get("loc", ["", "?"])[-1]) for e in exc.errors()})
    return JSONResponse(status_code=422, content={"detail": {"message": "Dados inválidos ou grandes demais: " + ", ".join(fields),
                                                             "reason": "invalid"}})


# ------------------------------------------------------------------ limite de requisições (anti-abuso)
MAX_BODY = 512 * 1024                          # nenhum envio legítimo passa disso
RATE_RULES = {"read": (240, 60), "write": (40, 60), "upload": (30, 600),   # (máx., janela em s) por IP
              "img": (600, 60), "track": (120, 60)}                         # imagens (/img/wiki/...) e uso das telas
UPLOAD_PATHS = {"/api/lootsplit", "/api/stacker", "/api/stacker/preview","/api/places", "/api/lootsplit/preview", "/api/public/lootsplit",
                "/api/bosses/session", "/api/bosses/lootsplit", "/api/store/free",
                "/api/account/register", "/api/recovery", "/api/recovery/login", "/api/contact",
                "/api/link/info", "/api/link/send", "/api/links"}  # 0.23.0: link de envio
SLOW_DOWN = "Muitas requisições em pouco tempo. Aguarde um pouco e tente de novo."
_hits: dict[tuple[str, str], deque] = {}


def _rate_bucket(request: Request) -> str | None:
    path = request.url.path
    if not path.startswith("/api/") or path == "/api/health":
        return None
    if request.method == "POST" and path in UPLOAD_PATHS:
        return "upload"
    if path == "/api/track":
        return "track"
    return "write" if request.method in ("POST", "DELETE", "PUT", "PATCH") else "read"


def _rate_limited(ip: str, bucket: str) -> bool:
    limit, window = RATE_RULES[bucket]
    now = time.monotonic()
    q = _hits.setdefault((ip, bucket), deque())
    while q and now - q[0] > window:
        q.popleft()
    if len(q) >= limit:
        return True
    q.append(now)
    if len(_hits) > 20000:  # memória limitada: descarta os mais antigos
        for k in list(_hits)[:5000]:
            _hits.pop(k, None)
    return False


@app.middleware("http")
async def abuse_guard(request: Request, call_next):
    length = request.headers.get("content-length")
    if length and (not length.isdigit() or int(length) > MAX_BODY):
        return JSONResponse(status_code=413, content={"detail": {"message": "Envio grande demais.", "reason": "size"}})
    if request.method in ("POST", "PUT", "PATCH") and not length and request.url.path.startswith("/api/"):
        body = await request.body()  # sem Content-Length (chunked): confere o tamanho real
        if len(body) > MAX_BODY:
            return JSONResponse(status_code=413, content={"detail": {"message": "Envio grande demais.", "reason": "size"}})
    bucket = _rate_bucket(request)
    if bucket and _rate_limited(client_ip(request), bucket):
        return JSONResponse(status_code=429, content={"detail": {"message": SLOW_DOWN, "reason": "rate"}},
                            headers={"Retry-After": "60"})
    return await call_next(request)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    resp = await call_next(request)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Referrer-Policy"] = "no-referrer"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    resp.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    if request.headers.get("x-forwarded-proto") == "https":  # pelo túnel: força HTTPS por 1 ano
        resp.headers["Strict-Transport-Security"] = "max-age=31536000"
    if request.url.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"  # respostas com dados de conta não ficam em cache
    return resp


# ------------------------------------------------------------------ 0.22.3: conta de visitante (só visualização)
# A conta de visitante (ex.: a da CipSoft) abre todas as telas, mas não envia, salva nem altera nada no banco.
# O bloqueio é no servidor: qualquer POST/DELETE com a chave (ou a sessão de conta) do visitante é recusado,
# menos entrar/sair, as contas que só calculam (sem salvar) e o formulário de contato.
GUEST_READONLY = "Conta de visitante: só visualização. Nada pode ser enviado, salvo ou alterado."
GUEST_ALLOWED = {"/api/auth", "/api/account/login", "/api/account/resume", "/api/account/logout",
                 "/api/lootsplit/preview", "/api/stacker/preview", "/api/public/lootsplit", "/api/contact"}


def _is_guest(request: Request) -> bool:
    key = request.headers.get("x-access-key", "")
    if key and store.key_readonly(key):
        return True
    return store.account_token_readonly(request.headers.get("x-account-token", ""))


@app.middleware("http")
async def guest_readonly(request: Request, call_next):
    path = request.url.path
    if (request.method not in ("GET", "HEAD", "OPTIONS") and path.startswith("/api/") and path not in GUEST_ALLOWED
            and await asyncio.to_thread(_is_guest, request)):
        if path == "/api/track":  # nem os contadores de uso das telas
            return JSONResponse({"ok": True})
        return JSONResponse(status_code=403, content={"detail": {"message": GUEST_READONLY, "reason": "readonly"}})
    return await call_next(request)


# ------------------------------------------------------------------ 0.23.0: app para Windows descontinuado
# O app de Windows abre a tela num endereço local (127.0.0.1/localhost) e chama a API do servidor de outro endereço.
# Essas chamadas agora recebem 410 com a mensagem (o app mostra no login). O site no próprio PC (mesma origem) continua.
# Fica ANTES do CORS no arquivo: assim o CORS embrulha a resposta e o app consegue ler a mensagem.
_DESKTOP_ORIGIN = re.compile(r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$")


def _from_desktop_app(request: Request) -> bool:
    origin = request.headers.get("origin", "")
    return bool(_DESKTOP_ORIGIN.match(origin)) and origin.split("://", 1)[1] != request.headers.get("host", "")


@app.middleware("http")
async def desktop_discontinued(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api/") and path != "/api/health" and request.method != "OPTIONS" and _from_desktop_app(request):
        return JSONResponse(status_code=410, content={"detail": {"message": DESKTOP_GONE, "reason": "desktop"}})
    return await call_next(request)


# ------------------------------------------------------------------ 0.21.0: visitas ao site (só contadores)
# Conta quem abre a página no navegador (o app de Windows abre a tela dele mesmo e não entra aqui).
# Visitante único: uma marca embaralhada (IP + navegador + segredo do servidor) que vale só no dia/mês
# e é apagada quando o período acaba. O IP nunca é guardado.
_BOT_UA = re.compile(r"bot|crawl|spider|slurp|curl|wget|python|httpx|go-http|java/|okhttp|uptime|monitor|"
                     r"headless|lighthouse|preview|facebookexternalhit|whatsapp|telegram|discord|scan", re.I)


def _visit_mark(period: str, ip: str, ua: str) -> str:
    return hmac.new(store.visit_salt().encode(), f"{period}|{ip}|{ua}".encode("utf-8", "replace"), hashlib.sha256).hexdigest()[:32]


def _count_visit(ip: str, ua: str) -> None:
    try:
        day = ach.local_day(datetime.now(timezone.utc).isoformat()).isoformat()
        store.count_visit(day, _visit_mark(day, ip, ua), _visit_mark(day[:7], ip, ua))
    except Exception as e:  # contar visita nunca atrapalha a página
        print("Falha ao contar visita:", type(e).__name__)


@app.middleware("http")
async def visit_counter(request: Request, call_next):
    resp = await call_next(request)
    if (request.method == "GET" and request.url.path == "/" and resp.status_code == 200
            and not request.headers.get("sec-purpose", "").startswith("prefetch")):
        ua = request.headers.get("user-agent", "")
        if ua and not _BOT_UA.search(ua):
            await asyncio.to_thread(_count_visit, client_ip(request), ua[:300])
    return resp


# ------------------------------------------------------------------ limite contra força bruta
FAIL_LIMIT = 10          # tentativas erradas de código/senha...
FAIL_WINDOW = 600        # ...em 10 minutos bloqueiam o IP por esse tempo
TOO_MANY = "Muitas tentativas com código inválido. Aguarde alguns minutos e tente de novo."
_fails: dict[str, list[float]] = {}


def client_ip(request: Request) -> str:
    # O ngrok ACRESCENTA o IP real no fim do X-Forwarded-For; o começo pode ter sido inventado por quem chama
    # (e serviria para fugir do bloqueio contra força bruta). Por isso vale o último.
    fwd = request.headers.get("x-forwarded-for", "")
    return fwd.split(",")[-1].strip() if fwd else (request.client.host if request.client else "?")


def _check_blocked(ip: str) -> None:
    now = time.monotonic()
    recent = [t for t in _fails.get(ip, []) if now - t < FAIL_WINDOW]
    _fails[ip] = recent
    if len(recent) >= FAIL_LIMIT:
        raise HTTPException(429, {"message": TOO_MANY, "reason": "rate"})


def _record_fail(ip: str) -> None:
    _fails.setdefault(ip, []).append(time.monotonic())
    if len(_fails) > 5000:  # não deixa a tabela crescer sem limite
        for k in list(_fails)[:1000]:
            _fails.pop(k, None)
app.add_middleware(
    CORSMiddleware,  # o app desktop carrega o site localmente (127.0.0.1) e chama a API daqui
    allow_origin_regex=r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$",  # outros sites não podem usar a API pelo navegador
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["X-Access-Key", "X-Device-Token", "X-Account-Token", "Content-Type", "ngrok-skip-browser-warning"],
)


# ------------------------------------------------------------------ autenticação
def require_key(request: Request, x_access_key: str = Header(default="")) -> dict:
    ip = client_ip(request)
    _check_blocked(ip)
    key = store.validate_key(x_access_key)
    if key is None:
        _record_fail(ip)
        raise HTTPException(401, {"message": INVALID_KEY, "reason": "key"})
    return key


def optional_device(access: dict = Depends(require_key), x_device_token: str = Header(default="")) -> tuple[dict, str | None]:
    return access, (x_device_token if store.device_valid(access["key"], x_device_token) else None)


def require_session(session: tuple = Depends(optional_device)) -> dict:
    access, device = session
    if device is None:
        raise HTTPException(401, {"message": DEVICE_NOT_VERIFIED, "reason": "device"})
    return access


# Cache curto das consultas ao TibiaData (só para exibição; verificação sempre consulta de novo).
_char_cache: dict[str, tuple[float, object]] = {}
_last_check: dict[str, float] = {}
KNOWN_CHAR_TIMEOUT = 4  # 0.35.1: segundos por tentativa quando já há dado guardado do personagem


_VALID_NAME = re.compile(r"[A-Za-zÀ-ÿ' .-]{2,40}")


def lookup_character(name: str, fresh: bool = False, timeout: float = 10):
    if not _VALID_NAME.fullmatch(name or ""):  # nome impossível no Tibia: nem consulta o TibiaData
        return None
    k = name_key(name)
    hit = _char_cache.get(k)
    if hit and not fresh and time.monotonic() - hit[0] < 120:
        return hit[1]
    try:
        ch = fetch_character(name, timeout=timeout)
    except TibiaDataError as e:
        if "não encontrado" not in str(e):
            raise HTTPException(503, f"Não foi possível consultar o TibiaData agora. {e}")
        ch = None
    _char_cache[k] = (time.monotonic(), ch)
    if ch is not None:  # guarda vocação/level para colorir por vocação sem consultar de novo
        store.save_char_info(ch.name, ch.vocation, ch.level, ch.world)
    return ch


def char_or_404(name: str, fresh: bool = False, timeout: float = 10):
    ch = lookup_character(name, fresh, timeout)
    if ch is None:
        raise HTTPException(404, "Personagem não encontrado no Tibia.")
    return ch


def user_expires(access: dict) -> str | None:
    """Vencimento mostrado para a pessoa. Código vitalício ("amigo do adm"): nenhum, e nada diz que é vitalício."""
    return None if access.get("lifetime") else access.get("expires_at")


def me_payload(access: dict) -> dict:
    current = store.validate_key(access["key"]) or access
    return {"expires_at": user_expires(current), "main_char": current.get("main_char"),
            "chars": store.key_chars(access["key"]), "player_type": store.player_type(access["key"]),
            "player_type_chosen": store.player_type_chosen(access["key"]),
            "player_types": list(_open_player_types()), "player_type_info": _extra_type_info(),
            "hardcore_types": list(_hardcore_types()), "readonly": bool(current.get("readonly")),
            # 0.23.0: o que chegou pelo link de envio nas últimas 24 h e tentativas de vincular os seus personagens
            # em outra conta (últimos 30 dias)
            "link_sends": store.sends_by_others(access["key"], datetime.now(timezone.utc) - timedelta(days=1)),
            "char_claims": store.char_claims_since([c["name"] for c in store.key_chars(access["key"])],
                                                   datetime.now(timezone.utc) - timedelta(days=30))}


NAME_MAX = 40          # nomes do Tibia têm até 29 caracteres
RAW_MAX = 200_000      # texto colado do analyser (uma sessão longa tem poucos KB)
Name = Annotated[str, Field(min_length=1, max_length=NAME_MAX)]


class CharIn(BaseModel):
    character: Name


class CodeIn(BaseModel):
    code: Annotated[str, Field(max_length=40)]


class UploadIn(BaseModel):
    raw_text: Annotated[str, Field(min_length=1, max_length=RAW_MAX)]
    nickname: Name
    place_id: int | None = Field(default=None, ge=1)  # Stacker: em qual hunt foi a sessão
    for_char: Name | None = None  # 0.23.0: jogador autorizado enviando pelo dono deste personagem


CHANGELOG_FILE = Path(__file__).resolve().parent.parent / "data" / "changelog.json"


@app.get("/api/changelog")
def changelog():
    """Novidades de cada versão (aba 📰 Novidades). Público: não tem dado de ninguém."""
    try:
        data = json.loads(CHANGELOG_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {"releases": []}
    return {"version": __version__, "releases": data.get("releases", [])}


# ------------------------------------------------------------------ 📰 notícias do Tibia (0.22.0)
# Latest News e News Archive do tibia.com, pela TibiaData. O índice inteiro fica no banco; o texto de cada
# notícia é baixado aos poucos (e na hora, quando alguém abre). Fonte fora do ar: tudo sai do que já está guardado.
NEWS_SYNC_EVERY = int(os.environ.get("ARTEMIS_NEWS_SYNC", "1800"))   # segundos (0 desliga; os testes desligam)
NEWS_FETCH_PER_SYNC = 40          # textos novos baixados por rodada (não sobrecarrega a fonte)
NEWS_ON_DEMAND = (60, 60)         # textos baixados na hora (todas as pessoas juntas) por minuto
NEWS_LATEST_DAYS = 90             # como o Latest News do tibia.com
_news_fetches: deque = deque()
_news_lock = threading.Lock()


def _news_budget() -> bool:
    limit, window = NEWS_ON_DEMAND
    now = time.monotonic()
    while _news_fetches and now - _news_fetches[0] > window:
        _news_fetches.popleft()
    if len(_news_fetches) >= limit:
        return False
    _news_fetches.append(now)
    return True


def _news_ok(ok: bool) -> None:
    store.set_meta("tibia_news_source", "ok" if ok else "offline")
    if ok:
        store.set_meta("tibia_news_ok_at", datetime.now().astimezone().isoformat(timespec="seconds"))


def sync_tibia_news() -> dict:
    """Atualiza a lista (tudo na primeira vez; depois só os últimos 30 dias) e baixa alguns textos que faltam."""
    if not _news_lock.acquire(blocking=False):
        return {"skipped": True}
    try:
        first = store.tibia_news_count() == 0
        try:
            new = store.save_tibia_news_list(tibianews.fetch_archive(9999 if first else 30))
        except tibianews.TibiaNewsError:
            _news_ok(False)
            return {"ok": False}
        fetched = 0
        for nid in store.tibia_news_missing(NEWS_FETCH_PER_SYNC):
            try:
                item = tibianews.fetch_item(nid)
            except tibianews.TibiaNewsError:
                break
            if item:
                store.save_tibia_news_content(nid, item["title"], item["content_html"], item["content_text"])
                fetched += 1
        _news_ok(True)
        return {"ok": True, "new": new, "fetched": fetched}
    finally:
        _news_lock.release()


NEWS_PER_REQUEST = 10             # textos que faltam, baixados juntos (em paralelo) numa mesma abertura de tela


def _news_with_content(rows: list[dict]) -> list[dict]:
    """Baixa na hora o texto que ainda falta (em paralelo, dentro do limite). Sem fonte, devolve o que tiver."""
    from concurrent.futures import ThreadPoolExecutor
    missing = [r for r in rows if r.get("content_html") is None][:NEWS_PER_REQUEST]
    missing = [r for r in missing if _news_budget()]
    if not missing:
        return rows

    def get(r: dict):
        try:
            return r, tibianews.fetch_item(r["id"], timeout=8)
        except tibianews.TibiaNewsError:
            return r, False
    with ThreadPoolExecutor(max_workers=5) as pool:
        results = list(pool.map(get, missing))
    if any(item is False for _, item in results):
        _news_ok(False)
    for r, item in results:
        if item:
            store.save_tibia_news_content(r["id"], item["title"], item["content_html"], item["content_text"])
            r.update(title=item["title"] or r["title"], content_html=item["content_html"])
    return rows


def _news_out(r: dict) -> dict:
    return {"id": r["id"], "date": r["date"], "title": r["title"], "category": r["category"], "type": r["type"],
            "url": tibianews.TIBIA_NEWS_URL.format(id=r["id"]), "content_html": r.get("content_html"),
            "saved": r.get("content_html") is not None if "content_html" in r else bool(r.get("saved")),
            "translated": bool(r.get("translated"))}


# ------------------------------------------------------------------ 🌐 tradução automática (0.22.2)
# Notícias, News Archive e calendário vêm em inglês; o resto do app tem tradução própria (i18n-*.json).
TRANSLATE_KEY = os.environ.get("ARTEMIS_DEEPL_KEY", "").strip()
TRANSLATE_MONTHLY = int(os.environ.get("ARTEMIS_TRANSLATE_MONTHLY", "995000"))  # caracteres/mês (o grátis do DeepL é 1 milhão)
TRANSLATE_MARGIN = 5000            # folga em relação ao limite que o próprio DeepL informa
TRANSLATE_USAGE_EVERY = 3600       # segundos entre consultas do uso real no DeepL
_tr_usage: dict = {"at": -1e9, "used": 0, "limit": 0}


def _deepl_room(chars: int) -> bool:
    """Confere no DeepL (no máximo 1x por hora, somando o que foi gasto desde então) se ainda cabe."""
    now = time.monotonic()
    if now - _tr_usage["at"] > TRANSLATE_USAGE_EVERY:
        try:
            used, limit = translate_core.usage(TRANSLATE_KEY)
            _tr_usage.update(at=now, used=used, limit=limit)
        except translate_core.TranslateError as e:
            print(e)
            _tr_usage["at"] = now  # tenta de novo daqui a 1 h; enquanto isso vale o contador nosso
    if not _tr_usage["limit"]:
        return True
    return _tr_usage["used"] + chars <= _tr_usage["limit"] - TRANSLATE_MARGIN


def _lang(lang: str) -> str | None:
    """Idioma do app que tem tradução automática; None = mostrar o original (inglês)."""
    return lang if lang in translate_core.TARGETS else None


def _translate(texts: list[str], lang: str | None, html: bool = False) -> tuple[list[str], bool]:
    """Traduz usando o que já está guardado; o que falta vai ao DeepL (dentro da cota do mês).
    Retorna (textos, algum foi traduzido?). Sem chave, sem cota ou com o serviço fora: devolve o original."""
    if not lang or not texts:
        return texts, False
    hashes = [store.text_hash(t, html) for t in texts]
    known = store.translations(sorted(set(hashes)), lang)
    missing = {h: t for h, t in zip(hashes, texts) if h not in known and t.strip()}
    if missing and TRANSLATE_KEY:
        month_key = "translate_chars:" + datetime.now().strftime("%Y-%m")
        used = int(store.meta(month_key) or 0)
        chars = sum(len(t) for t in missing.values())
        if used + chars <= TRANSLATE_MONTHLY and _deepl_room(chars):
            try:
                got = translate_core.translate(TRANSLATE_KEY, list(missing.values()), lang, html=html)
            except translate_core.TranslateError as e:
                print("Tradução indisponível:", e)
            else:
                if html:  # o que volta do serviço passa de novo pela lista fechada de tags
                    got = [tibianews.sanitize(g) for g in got]
                rows = list(zip(missing.keys(), got))
                store.save_translations(rows, lang)
                store.set_meta(month_key, str(used + chars))
                _tr_usage["used"] += chars
                known.update(rows)
    out = [known.get(h, t) for h, t in zip(hashes, texts)]
    return out, any(h in known for h in hashes)


def _translate_news(rows: list[dict], lang: str | None, content: bool = True) -> list[dict]:
    if not lang or not rows:
        return rows
    titles, t_ok = _translate([r["title"] for r in rows], lang)
    for r, t in zip(rows, titles):
        r["title"] = t
    with_body = [r for r in rows if content and r.get("content_html")]
    bodies, b_ok = _translate([r["content_html"] for r in with_body], lang, html=True)
    for r, b in zip(with_body, bodies):
        r["content_html"] = b
    if t_ok or b_ok:
        for r in rows:
            r["translated"] = True
    return rows


def _news_status() -> dict:
    return {"updated_at": store.meta("tibia_news_ok_at"), "offline": store.meta("tibia_news_source") == "offline",
            "total": store.tibia_news_count()}


@app.get("/api/tibia/latest")
def tibia_latest(lang: str = "", _: dict = Depends(require_session)):
    """📰 Novidades: o que está no Latest News do tibia.com (ticker, artigo em destaque e notícias), no idioma do app."""
    since = (date.today() - timedelta(days=NEWS_LATEST_DAYS)).isoformat()
    tickers = _news_with_content(store.tibia_news_latest(("ticker",), 8))
    featured = _news_with_content(store.tibia_news_latest(("article",), 1))
    news = _news_with_content(store.tibia_news_latest(("news",), 30, since) or store.tibia_news_latest(("news",), 10))
    cm = _cm_counts(featured + news)  # antes da tradução: a ligação é pelo título original
    _translate_news(tickers + featured + news, _lang(lang))
    return {**_news_status(), "tickers": [_news_out(r) for r in tickers],
            "featured": {**_news_out(featured[0]), "cm": cm.get(featured[0]["id"], 0)} if featured else None,
            "news": [{**_news_out(r), "cm": cm.get(r["id"], 0)} for r in news]}


def _cm_counts(rows: list[dict]) -> dict[int, int]:
    """0.36.6: quantos posts dos CMs há no tópico do fórum de cada notícia ("Thread: <título>")."""
    keys = {r["id"]: cmposts.thread_key(r["title"]) for r in rows}
    counts = store.cm_thread_counts(list(keys.values()))
    return {i: counts.get(k, 0) for i, k in keys.items()}


@app.get("/api/tibia/headline")
def tibia_headline(lang: str = "", _: dict = Depends(require_session)):
    """Destaque do Início: a notícia (ou artigo) mais nova do tibia.com, no idioma do app."""
    rows = _news_with_content(store.tibia_news_latest(("news", "article"), 1))
    if not rows:
        return None
    _translate_news(rows, _lang(lang))
    return _news_out(rows[0])


_BOOSTED_CACHE: dict = {"at": 0.0, "data": None}
_BOOSTED_TTL = 1800  # 30 min: o boost só muda uma vez por dia (server save)


@app.get("/api/tibia/boosted")
def tibia_boosted(_: dict = Depends(require_session)):
    """Criatura e boss do dia, para o Início. Cache curto na memória; fonte fora do ar não quebra a tela."""
    now = time.time()
    if _BOOSTED_CACHE["data"] is not None and now - _BOOSTED_CACHE["at"] < _BOOSTED_TTL:
        return _BOOSTED_CACHE["data"]
    try:
        data = tibiaboosted.fetch_boosted()
    except tibiaboosted.TibiaBoostedError:
        return _BOOSTED_CACHE["data"]  # último valor conhecido (ou None)
    _BOOSTED_CACHE.update(at=now, data=data)
    if data:  # 0.38.0: o boost de cada dia fica guardado (missão e conquista secreta do boost)
        store.boosted_save(datetime.now(BRT).date().isoformat(), data.get("creature"), data.get("boss"))
    return data


# ------------------------------------------------------------------ 0.34.0: imagens oficiais e card de detalhes
_LIBRARY_CACHE: dict = {"at": 0.0, "tried": 0.0, "data": None}
_CREATURE_CACHE: dict[str, tuple[float, dict]] = {}  # no máximo uma entrada por criatura do catálogo
_LIBRARY_TTL = 86400      # catálogo e detalhes mudam só em atualização do jogo
_LIBRARY_RETRY = 600      # TibiaData fora do ar: espera antes de tentar de novo


def _library() -> dict | None:
    now = time.time()
    if _LIBRARY_CACHE["data"] is not None and now - _LIBRARY_CACHE["at"] < _LIBRARY_TTL:
        return _LIBRARY_CACHE["data"]
    if now - _LIBRARY_CACHE["tried"] < _LIBRARY_RETRY:
        return _LIBRARY_CACHE["data"]
    _LIBRARY_CACHE["tried"] = now
    try:
        _LIBRARY_CACHE.update(data=tibialibrary.fetch_catalog(), at=now)
    except tibialibrary.TibiaLibraryError:
        pass  # fica o último catálogo (ou nenhum)
    return _LIBRARY_CACHE["data"]


def _creature_detail(race: str) -> dict | None:
    now = time.time()
    hit = _CREATURE_CACHE.get(race)
    if hit and now - hit[0] < _LIBRARY_TTL:
        return hit[1]
    try:
        data = tibialibrary.fetch_creature(race)
    except tibialibrary.TibiaLibraryError:
        return hit[1] if hit else None
    _CREATURE_CACHE[race] = (now, data)
    return data


@app.get("/api/tibia/images")
def tibia_images(_: dict = Depends(require_session)):
    """Imagem oficial (tibia.com, via TibiaData) de cada criatura e boss conhecidos, pelo nome em minúsculas."""
    lib = _library()
    if lib is None:
        return {"images": {}, "pages": {}}
    images, pages = {}, {}
    for name in boss_core.known_names():
        if boss_core.boss_info(name):
            url = tibialibrary.find_boss(lib, name)
        else:
            race = tibialibrary.find_race(lib, name)
            url = lib["races"].get(race) if race else None
            if race:
                pages[name] = race
        if url:
            images[name] = url
    return {"images": images, "pages": pages}


def _card_creature(name: str) -> dict | None:
    """Criatura ou boss: o que vem do tibia.com e o que vem da TibiaWiki em inglês, cada bloco com a sua fonte."""
    lib = _library()
    boss = boss_core.boss_info(name)
    if boss:
        image = tibialibrary.find_boss(lib, name) if lib else None
        rows = [[k, v] for k, v in (("class", boss.get("class")), ("hp", boss.get("hp")), ("exp", boss.get("exp"))) if v]
        lists = [[k, v] for k, v in (("loot", sorted(boss["loot"])), ("rare", sorted(boss["rare"]))) if v]
        blocks = [{"source": "fandom", "rows": rows, "lists": lists}] if rows or lists else []
        return {"kind": "boss", "name": boss["name"], "image": image, "blocks": blocks,
                "tibiacom": {"url": tibialibrary.BOSSES_PAGE, "list": True} if image else None}
    loot = boss_core.creature_loot(name)
    race = tibialibrary.find_race(lib, name) if lib else None
    detail = _creature_detail(race) if race else None
    if not (loot or race):
        return None
    blocks, texts = [], None
    if detail:
        rows = [[k, detail[k]] for k in ("hp", "exp", "summon_mana", "convince_mana") if detail[k]]
        rows += [["paralysable", detail["paralysable"]], ["sees_invisible", detail["sees_invisible"]]]
        lists = [[k, detail[k]] for k in ("weakness", "strong", "immune", "healed", "loot") if detail[k]]
        blocks.append({"source": "tibiacom", "rows": rows, "lists": lists})
        if detail["description"] or detail["behaviour"]:
            texts = {"source": "tibiacom", "behaviour": detail["behaviour"], "description": detail["description"]}
    if loot:
        blocks.append({"source": "fandom", "rows": [], "lists": [["loot", loot]]})
    return {"kind": "creature", "name": name, "image": lib["races"].get(race) if race else None, "blocks": blocks,
            "texts": texts, "tibiacom": {"url": tibialibrary.CREATURE_PAGE.format(race), "list": False} if race else None}


@app.get("/api/card")
def detail_card(kind: str = Query(..., pattern="^(item|creature|npc|hunt)$"), name: str = Query(..., min_length=1, max_length=80),
                access: dict = Depends(require_session)):
    """Card que aparece ao passar o mouse (ou tocar) num item, criatura, boss, NPC ou hunt."""
    name = " ".join(name.split())
    if kind == "item":
        key = store.resolve_item(item_key(name))
        price = store.price_info([key], access["key"])[key]
        card = {"kind": "item", "name": price["name"], "price": price} if price.get("source") == "moeda" or price["type"] or price["npc_price"] else None
    elif kind == "creature":
        card = _card_creature(name)
    elif kind == "npc":
        npc = store.npc_card(name)
        card = None
        if npc:
            rows = [[k, v] for k, v in (("city", npc["city"]), ("location", npc["location"]),
                                        ("buys_total", npc["buys_total"])) if v]
            lists = [["buys", npc["buys"]]] if npc["buys"] else []
            card = {"kind": "npc", "name": npc["name"], "coords": npc["coords"],
                    "blocks": [{"source": "wikibr", "rows": rows, "lists": lists}]}
    else:
        p = store.wiki_place(name)
        card = None
        if p:
            rows = [[k, v] for k, v in (("city", p["city"]), ("location", p["location"]), ("level", p["level"])) if v]
            rows += [["premium", True]] if p["premium"] else []
            card = {"kind": "hunt", "name": p["name"],
                    "coords": [p["x"], p["y"], p["z"]] if p["x"] is not None else None,
                    "blocks": [{"source": "wikibr", "rows": rows, "lists": []}]}
    if card is None:
        raise HTTPException(404, "Ainda não há detalhes para este nome.")
    return card


@app.get("/api/tibia/archive")
def tibia_archive(date_from: str = Query("", alias="from"), date_to: str = Query("", alias="to"),
                  categories: str = ",".join(tibianews.CATEGORIES), types: str = ",".join(tibianews.TYPES),
                  q: str = Query("", max_length=80), lang: str = "", _: dict = Depends(require_session)):
    """📰 Busca no News Archive (padrão: última semana, tudo marcado). 0.36.6: fica em Novidades do Tibia."""
    today = date.today()
    try:
        d_to = date.fromisoformat(date_to) if date_to else today
        d_from = date.fromisoformat(date_from) if date_from else d_to - timedelta(days=7)
    except ValueError:
        raise HTTPException(422, "Data inválida. Use o calendário do filtro.")
    if d_from > d_to:
        d_from, d_to = d_to, d_from
    cats = [c for c in categories.lower().split(",") if c in tibianews.CATEGORIES]
    typs = [t for t in types.lower().split(",") if t in tibianews.TYPES]
    rows, total = store.tibia_news_search(d_from.isoformat(), d_to.isoformat(), cats, typs, q.strip())
    cm = _cm_counts(rows)
    _translate_news(rows, _lang(lang), content=False)  # na lista só os títulos; o texto traduz ao abrir
    return {**_news_status(), "from": d_from.isoformat(), "to": d_to.isoformat(), "count": total,
            "rows": [{**_news_out(r), "cm": cm.get(r["id"], 0)} for r in rows]}


CM_DAYS = (7, 30, 90, 365)


def _cm_out(r: dict, news: dict) -> dict:
    return {"id": r["post_id"], "posted_at": r["posted_at"], "edited_at": r["edited_at"], "board": r["board"],
            "thread": r["thread"], "author": r["author"], "html": r["content_html"], "topics": [t for t in r["topics"].split(",") if t],
            "thread_topics": cmposts.topics(r["thread"], ""),  # do título: aparece uma vez, no tópico
            "url": cmposts.POST_URL.format(id=r["post_id"]), "news": news.get(r["thread_key"])}


@app.get("/api/tibia/cms")
def tibia_cms(days: int = 30, q: str = Query("", max_length=80), lang: str = "", _: dict = Depends(require_session)):
    """💬 O que os CMs estão falando: os posts dos CMs no fórum (o que o administrador colou), do mais novo ao mais velho.
    Cada post vem com os selos de assunto e, quando o tópico é de uma notícia, o link para ela."""
    days = days if days in CM_DAYS else 30
    since = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    rows = store.cm_posts(since, q.strip())
    keys = {r["thread_key"] for r in rows if r["thread_key"]}
    news = {}
    for n in store.tibia_news_latest(("news", "article"), 400):
        k = cmposts.thread_key(n["title"])
        if k in keys and k not in news:
            news[k] = {"id": n["id"], "title": n["title"], "date": n["date"], "url": tibianews.TIBIA_NEWS_URL.format(id=n["id"])}
    lg = _lang(lang)
    translated = False
    if lg and rows:
        with_text = [r for r in rows if r["content_html"]]
        bodies, b_ok = _translate([r["content_html"] for r in with_text], lg, html=True)
        for r, b in zip(with_text, bodies):
            r["content_html"] = b
        translated = b_ok
    return {**store.cm_stats(), "days": days, "translated": translated, "posts": [_cm_out(r, news) for r in rows]}


@app.get("/api/tibia/cms/new")
def tibia_cms_new(after: int = -1, _: dict = Depends(require_session)):
    """Quantas falas novas dos CMs desde a última visita (para o aviso no Início). Sem visita ainda (after < 0): as dos
    últimos 3 dias."""
    st = store.cm_stats()
    if after < 0:
        count = store.cm_count_since((datetime.now(timezone.utc) - timedelta(days=3)).isoformat())
    else:
        count = store.cm_new_after(after)
    return {"count": count, "latest_id": st["latest_id"] or 0}


@app.get("/api/tibia/calendar")
def tibia_calendar(month: str = "", lang: str = "", _: dict = Depends(require_session)):
    """📅 Calendário de eventos (o que o administrador colou do tibia.com; a colagem mais nova de cada mês).
    As descrições dos eventos vêm no idioma do app; o nome do evento fica como no jogo."""
    months = [m["month"] for m in store.calendar_months()]
    if not months:
        return {"months": [], "month": None, "calendar": None}
    current = date.today().strftime("%Y-%m")
    if month not in months:
        month = current if current in months else min((m for m in months if m >= current), default=months[0])
    cal = store.calendar(month)
    translated = False
    if cal and _lang(lang):
        names = [n for n, ev in cal["events"].items() if ev.get("description")]
        texts, translated = _translate([cal["events"][n]["description"] for n in names], _lang(lang))
        for n, t in zip(names, texts):
            cal["events"][n]["description"] = t
    return {"months": sorted(months), "month": month, "calendar": cal, "translated": translated}


@app.get("/api/tibia/news/{news_id}")
def tibia_news_item(news_id: int, lang: str = "", _: dict = Depends(require_session)):
    row = store.tibia_news_item(news_id)
    if row is None:
        raise HTTPException(404, "Notícia não encontrada.")
    _news_with_content([row])
    _translate_news([row], _lang(lang))
    return {**_news_out(row), "offline": row.get("content_html") is None}


@app.api_route("/api/health", methods=["GET", "HEAD"])  # HEAD: monitores externos (UptimeRobot grátis só usa HEAD)
def health():
    return {"ok": True, "app": APP_NAME, "version": __version__}


# ------------------------------------------------------------------ 0.23.0: app para Windows descontinuado
# O 4rt3mi5 agora é só o site. O botão de download saiu do ar e o app instalado não conversa mais com o servidor.
SITE_URL = "https://artemishunt.com.br"
DESKTOP_GONE = f"O app de Windows do 4rt3mi5 foi descontinuado. Use o 4rt3mi5 pelo navegador: {SITE_URL}"


@app.get("/api/download")
def download_meta():
    """0.23.0: não há mais instalador para baixar."""
    return {"available": False, "discontinued": True, "message": DESKTOP_GONE, "site": SITE_URL}


@app.get("/download", include_in_schema=False)
def download_redirect():
    """Endereço antigo do instalador: volta para o site."""
    return RedirectResponse("/", status_code=302, headers={"Cache-Control": "no-store"})

# ------------------------------------------------------------------ imagens da TibiaWiki guardadas no banco
# O site pede /img/wiki/<Nome>.gif; na primeira vez o servidor busca na TibiaWiki BR e guarda no banco.
# Depois disso a imagem sai do banco, sem depender da wiki. Se a wiki não responder, o navegador é
# mandado para o endereço original (que o CSP já permite).
WIKI_IMG_URL = "https://www.tibiawiki.com.br/wiki/Especial:Redirecionar/file/{}.gif"
_IMG_NAME = re.compile(r"[\w À-ÿ'().,&+!-]{1,80}")
IMG_MAX = 300_000
IMG_MISS_RETRY = timedelta(days=7)     # imagem que não existe: tenta de novo depois de uma semana
IMG_FETCH_LIMIT = (120, 60)             # buscas novas na wiki (todas as pessoas juntas) por minuto
_img_fetches: deque = deque()


def _fetch_wiki_image(name: str) -> tuple[str, bytes] | None | bool:
    """(tipo, bytes) se achou; None se não existe na wiki; False se a wiki não respondeu."""
    import urllib.error
    import urllib.parse
    import urllib.request
    url = WIKI_IMG_URL.format(urllib.parse.quote(name.replace(" ", "_")))
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (4rt3mi5 image cache)"})
        with urllib.request.urlopen(req, timeout=10) as r:
            host = urllib.parse.urlparse(r.geturl()).hostname or ""
            ctype = (r.headers.get("Content-Type") or "").split(";")[0].strip()
            if not host.endswith("tibiawiki.com.br") or not ctype.startswith("image/"):
                return None
            data = r.read(IMG_MAX + 1)
            return None if len(data) > IMG_MAX else (ctype, data)
    except urllib.error.HTTPError as e:
        return None if e.code == 404 else False
    except OSError:
        return False


def _img_budget() -> bool:
    limit, window = IMG_FETCH_LIMIT
    now = time.monotonic()
    while _img_fetches and now - _img_fetches[0] > window:
        _img_fetches.popleft()
    if len(_img_fetches) >= limit:
        return False
    _img_fetches.append(now)
    return True


@app.get("/img/wiki/{file}", include_in_schema=False)
async def wiki_image(file: str, request: Request):
    name = file[:-4] if file.lower().endswith(".gif") else file
    name = " ".join(name.replace("_", " ").split())
    if not _IMG_NAME.fullmatch(name):
        return Response(status_code=404)
    if _rate_limited(client_ip(request), "img"):
        return Response(status_code=429, headers={"Retry-After": "60"})
    cached = store.wiki_image(name)
    if cached is not None and cached["data"] is not None:
        return Response(cached["data"], media_type=cached["content_type"],
                        headers={"Cache-Control": "public, max-age=2592000, immutable"})
    original = WIKI_IMG_URL.format(name.replace(" ", "_"))
    if cached is not None and datetime.fromisoformat(cached["fetched_at"]) > datetime.now().astimezone() - IMG_MISS_RETRY:
        return Response(status_code=404, headers={"Cache-Control": "public, max-age=86400"})
    if not _img_budget():
        return RedirectResponse(original, status_code=302)
    got = await asyncio.to_thread(_fetch_wiki_image, name)
    if got is False:
        return RedirectResponse(original, status_code=302)
    store.save_wiki_image(name, got[0] if got else None, got[1] if got else None)
    if got is None:
        return Response(status_code=404, headers={"Cache-Control": "public, max-age=86400"})
    return Response(got[1], media_type=got[0], headers={"Cache-Control": "public, max-age=2592000, immutable"})


_LOCAL_ORIGIN = re.compile(r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$")


def _log_login(request: Request, access: dict) -> None:
    store.log_login(access["key"], "app" if _LOCAL_ORIGIN.match(request.headers.get("origin", "")) else "site")


@app.post("/api/auth")
def auth(request: Request, session: tuple = Depends(optional_device), x_account_token: str = Header(default="")):
    access, device = session
    if device is not None:  # abertura do app/site já liberado = 1 entrada (histórico do painel do criador)
        _log_login(request, access)
    acc = store.account_by_token(x_account_token) if x_account_token else None
    owner = store.account_for_key(access["key"]) if acc else None
    return {"valid": True, "expires_at": user_expires(access), "claimed": bool(access.get("main_char")),
            "device_verified": device is not None,
            "other_account": bool(owner and owner["id"] != acc["id"])}  # 0.16.0: código já é de outra conta


# ------------------------------------------------------------------ 0.16.0: contas (login com senha)
USERNAME_RE = re.compile(r"[A-Za-z0-9]{3,20}")
PASSWORD_RE = re.compile(r"[A-Za-z0-9_!@-]{6,64}")
LOGIN_FAIL_LIMIT = 30     # 30 senhas erradas...
LOGIN_BLOCK = 30 * 60     # ...bloqueiam o IP por 30 minutos
WRONG_PASSWORD = "Conta/Senha incorreta(s)."  # 0.17.0: não diz qual dos dois está errado
LOGIN_BLOCKED = "Muitas tentativas com senha errada. Por segurança, o acesso ficou bloqueado por 30 minutos."
ACCOUNT_NEEDED = "Entre na sua conta de novo."
_login_fails: dict[str, int] = {}
_login_blocked: dict[str, float] = {}


class AccountIn(BaseModel):
    username: Annotated[str, Field(max_length=40)]
    password: Annotated[str, Field(max_length=100)]
    confirm: Annotated[str | None, Field(default=None, max_length=100)] = None
    device_token: Annotated[str, Field(default="", max_length=100)] = ""
    ref: Annotated[str, Field(default="", max_length=20)] = ""  # 0.38.0: código de convite de quem chamou


def require_account(x_account_token: str = Header(default="")) -> dict:
    acc = store.account_by_token(x_account_token)
    if acc is None:
        raise HTTPException(401, {"message": ACCOUNT_NEEDED, "reason": "account"})
    return acc


def _login_check_blocked(ip: str) -> None:
    until = _login_blocked.get(ip)
    if until and time.monotonic() < until:
        raise HTTPException(429, {"message": LOGIN_BLOCKED, "reason": "login_blocked"})
    if until:
        _login_blocked.pop(ip, None)


def _login_fail(ip: str) -> None:
    n = _login_fails.get(ip, 0) + 1
    if n >= LOGIN_FAIL_LIMIT:
        _login_blocked[ip] = time.monotonic() + LOGIN_BLOCK
        _login_fails.pop(ip, None)
        raise HTTPException(429, {"message": LOGIN_BLOCKED, "reason": "login_blocked"})
    _login_fails[ip] = n
    if len(_login_fails) > 5000:
        for k in list(_login_fails)[:1000]:
            _login_fails.pop(k, None)


def _account_enter(acc: dict, token: str, device_token: str = "") -> dict:
    """Depois da senha (ou ao reabrir): devolve a chave da conta e um aparelho liberado, se já houver personagem."""
    out = {"token": token, "username": acc["username"], "key": None, "device_token": None, "expires_at": None,
           "store_claimed": bool(acc["store_claimed"]), "key_expired": False}
    key = store.get_key(acc["access_key"]) if acc["access_key"] else None
    if key is None:
        return out
    out.update(key=key["key"], expires_at=user_expires(key))
    if store.is_expired(key):  # 0.17.0: chave vencida continua na conta; a pessoa renova e volta de onde parou
        out["key_expired"] = True
        return out
    if key.get("main_char"):  # a conta já passou pela verificação: este aparelho entra direto
        out["device_token"] = (device_token if store.device_valid(key["key"], device_token)
                               else store.issue_device(key["key"], key["main_char"]))
    return out


@app.post("/api/account/register")
def account_register(body: AccountIn):
    if not USERNAME_RE.fullmatch(body.username):
        raise HTTPException(422, "A conta deve ter de 3 a 20 letras ou números, sem espaços nem caracteres especiais.")
    if not PASSWORD_RE.fullmatch(body.password):
        raise HTTPException(422, "A senha deve ter de 6 a 64 caracteres: números, letras e os caracteres especiais _ ! @ -")
    if body.confirm is not None and body.confirm != body.password:
        raise HTTPException(422, "As senhas não são iguais.")
    acc = store.create_account(body.username, body.password)
    if acc is None:
        raise HTTPException(409, "Essa conta já existe. Escolha outro nome ou toque em Entrar.")
    if body.ref:  # 0.38.0: quem convidou ganha o 📣 Recrutador quando o amigo enviar a primeira hunt ou boss
        store.referral_add(acc["id"], body.ref.strip())
    return _account_enter(acc, store.new_account_session(acc["id"]))


@app.post("/api/account/login")
def account_login(body: AccountIn, request: Request):
    ip = client_ip(request)
    _login_check_blocked(ip)
    acc = store.check_password(body.username.strip(), body.password)
    if acc is None:
        _login_fail(ip)
        raise HTTPException(401, {"message": WRONG_PASSWORD, "reason": "password"})
    _login_fails.pop(ip, None)
    return _account_enter(acc, store.new_account_session(acc["id"]), body.device_token)


class ResumeIn(BaseModel):
    device_token: Annotated[str, Field(default="", max_length=100)] = ""


@app.post("/api/account/resume")
def account_resume(body: ResumeIn, x_account_token: str = Header(default=""), acc: dict = Depends(require_account)):
    """Reabrir o app/site já logado."""
    return _account_enter(acc, x_account_token, body.device_token)


@app.post("/api/account/renew")
def account_renew(x_account_token: str = Header(default=""), acc: dict = Depends(require_account)):
    """0.17.0: renovação grátis de 7 dias pela conta, inclusive com a chave já vencida."""
    key = store.get_key(acc["access_key"]) if acc["access_key"] else None
    if key is None:
        raise HTTPException(404, "Sua conta ainda não tem chave de acesso.")
    renewed = store.renew_account_key(key["key"])
    return {**_account_enter(store.account(acc["id"]), x_account_token), "renewed": renewed}


class ResetIn(BaseModel):
    username: Annotated[str, Field(max_length=40)]
    code: Annotated[str, Field(max_length=40)]
    password: Annotated[str, Field(max_length=100)]
    confirm: Annotated[str | None, Field(default=None, max_length=100)] = None


@app.post("/api/account/reset")
def account_reset(body: ResetIn, request: Request):
    """0.17.0: nova senha com o código de uso único que o adm mandou pelo WhatsApp."""
    ip = client_ip(request)
    _login_check_blocked(ip)
    if not PASSWORD_RE.fullmatch(body.password):
        raise HTTPException(422, "A senha deve ter de 6 a 64 caracteres: números, letras e os caracteres especiais _ ! @ -")
    if body.confirm is not None and body.confirm != body.password:
        raise HTTPException(422, "As senhas não são iguais.")
    acc = store.use_reset_code(body.username.strip(), body.code, body.password)
    if acc is None:
        _login_fail(ip)  # conta com as senhas erradas: 30 erros bloqueiam o IP
        raise HTTPException(401, {"message": "Conta ou código incorretos (ou o código já venceu).", "reason": "password"})
    _login_fails.pop(ip, None)
    return _account_enter(acc, store.new_account_session(acc["id"]))


@app.post("/api/account/logout")
def account_logout(x_account_token: str = Header(default="")):
    store.end_account_session(x_account_token)
    return {"ok": True}


@app.post("/api/account/link")
def account_link(access: dict = Depends(require_session), acc: dict = Depends(require_account)):
    """Liga à conta a chave que acabou de passar pela verificação neste aparelho."""
    if not store.link_account_key(acc["id"], access["key"]):
        raise HTTPException(409, {"message": "Esse código de acesso já pertence a outra conta.", "reason": "key_taken"})
    return {"ok": True, "key": access["key"]}


WHATSAPP_RE = re.compile(r"\d{10,15}")
RECOVERY_REASONS = {"lost_code", "char_taken", "key_taken"}


class RecoveryIn(BaseModel):
    whatsapp: Annotated[str, Field(max_length=30)]
    reason: Annotated[str, Field(max_length=20)]
    character: Annotated[str | None, Field(default=None, max_length=NAME_MAX)] = None


@app.post("/api/recovery")
def recovery(body: RecoveryIn, acc: dict = Depends(require_account)):
    """Pedido para o adm chamar no WhatsApp e recuperar o código de acesso."""
    phone = re.sub(r"\D", "", body.whatsapp)
    if not WHATSAPP_RE.fullmatch(phone):
        raise HTTPException(422, "Digite o WhatsApp com DDD, só números (ex.: 21 99999-9999).")
    if body.reason not in RECOVERY_REASONS:
        raise HTTPException(422, "Motivo inválido.")
    if body.character and not _VALID_NAME.fullmatch(body.character):
        raise HTTPException(422, "Nome de personagem inválido.")
    if len(store.open_recoveries(acc["id"])) >= 3:
        raise HTTPException(429, "Você já enviou pedidos. Aguarde o administrador entrar em contato.")
    store.add_recovery(acc, phone, body.reason, body.character)
    return {"ok": True}


class LostLoginIn(BaseModel):
    whatsapp: Annotated[str, Field(max_length=30)]
    username: Annotated[str, Field(default="", max_length=40)] = ""
    character: Annotated[str | None, Field(default=None, max_length=NAME_MAX)] = None


LOST_LOGIN_PER_IP = 3          # pedidos por IP a cada 24 h (rota sem login)
LOST_LOGIN_MAX_OPEN = 100      # teto de pedidos abertos desse tipo
_lost_login_hits: dict[str, list[float]] = {}


@app.post("/api/recovery/login")
def recovery_login(body: LostLoginIn, request: Request):
    """0.17.0: "Esqueceu conta/senha?" — quem não consegue entrar deixa o WhatsApp para o adm."""
    phone = re.sub(r"\D", "", body.whatsapp)
    if not WHATSAPP_RE.fullmatch(phone):
        raise HTTPException(422, "Escolha o país e digite o WhatsApp com DDD, só números.")
    username = body.username.strip()
    if username and not USERNAME_RE.fullmatch(username):
        username = ""  # o que a pessoa lembra pode estar errado; só guarda se for um nome possível
    if body.character and not _VALID_NAME.fullmatch(body.character):
        raise HTTPException(422, "Nome de personagem inválido.")
    ip = client_ip(request)
    now = time.monotonic()
    hits = [t for t in _lost_login_hits.get(ip, []) if now - t < 86400]
    if len(hits) >= LOST_LOGIN_PER_IP or store.count_open_recoveries("lost_login") >= LOST_LOGIN_MAX_OPEN:
        raise HTTPException(429, "Você já enviou pedidos. Aguarde o administrador entrar em contato.")
    _lost_login_hits[ip] = hits + [now]
    store.add_recovery(None, phone, "lost_login", body.character, username)
    return {"ok": True}


# ------------------------------------------------------------------ 0.13.0: uso das telas (só contadores)
TRACK_PAGES = {"home", "loot", "stack", "boss", "hunts", "rank", "ach", "chars", "news", "settings",
               "download", "subs", "parties", "gear",  # 0.21.0; 0.23.0: 🤝 Substituições; 0.24.0: 🛡️ parties; 0.32.0: ⚔️
               "reports", "vip", "tnews", "cms", "cal", "myhunts", "mybosses",  # 0.33.2: telas do menu que ficavam fora da contagem
               "stamina", "progress", "mysubs"}  # 0.35.0: 🔋 Stamina Recover; 0.35.5: 🎯 Metas e progresso; 0.36.0: 🔁


class TrackIn(BaseModel):
    page: str = Field(max_length=20)
    action: bool = False


@app.post("/api/track")
def track(body: TrackIn, _: dict = Depends(require_session)):
    """Conta visita/ação por tela e por dia, sem guardar quem foi (painel do criador)."""
    if body.page not in TRACK_PAGES:
        raise HTTPException(422, "Tela desconhecida.")
    store.track_screen(body.page, body.action, ach.local_day(datetime.now(timezone.utc).isoformat()).isoformat())
    return {"ok": True}


# ------------------------------------------------------------------ 0.21.0: contato com o administrador
# Tela aberta a qualquer pessoa (inclusive sem conta, como a CipSoft). Contra robôs: campo escondido ":boom:",
# CAPTCHA próprio (prova de trabalho, sem script de fora) e limites por IP e por dia.
CONTACT_EMAIL = os.environ.get("ARTEMIS_CONTACT_EMAIL", "contato@artemishunt.com.br")  # o endereço que aparece na tela
CONTACT_MAX = 3000
CONTACT_SUBJECT_MAX = 120
CONTACT_PER_IP = (3, 3600)       # 3 mensagens por hora por IP
CONTACT_PER_DAY = 60             # teto de mensagens (todas as pessoas) em 24 h
CONTACT_LANGS = {"pt-BR", *("en", "es", "ja", "de", "pl", "fr", "ru")}
EMAIL_RE = re.compile(r"[^@\s<>\"',;]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+")
CAPTCHA_SECRET = secrets.token_bytes(32)   # muda a cada reinício: desafios antigos deixam de valer
_captcha_used: dict[str, float] = {}
_contact_hits: dict[str, list[float]] = {}
CAPTCHA_FAILED = "A confirmação de que você não é um robô expirou. Envie de novo."


class ContactIn(BaseModel):
    email: Annotated[str, Field(max_length=254)]
    subject: Annotated[str, Field(default="", max_length=CONTACT_SUBJECT_MAX)] = ""
    message: Annotated[str, Field(max_length=CONTACT_MAX)]
    lang: Annotated[str, Field(default="pt-BR", max_length=8)] = "pt-BR"
    captcha: dict = Field(default_factory=dict)
    boom: Annotated[str, Field(default="", max_length=500, alias=":boom:")] = ""  # campo escondido: só robô preenche


@app.get("/api/contact")
def contact_info():
    return {"to": CONTACT_EMAIL, "max": CONTACT_MAX, "subject_max": CONTACT_SUBJECT_MAX}


@app.get("/api/contact/challenge")
def contact_challenge():
    return captcha.issue(CAPTCHA_SECRET)


def _deliver_contact(contact_id: int, email: str, subject: str, message: str, lang: str, when: str) -> None:
    if mailer.send(email, subject, message, lang, when):
        store.mark_contact(contact_id, sent=True)


@app.post("/api/contact")
def contact_send(body: ContactIn, request: Request):
    lang = body.lang if body.lang in CONTACT_LANGS else "pt-BR"
    if body.boom.strip():  # robô: finge que deu certo (ele não percebe) e não envia nada a ninguém
        store.add_contact(body.email[:254], "", body.message[:200], lang, robot=True)
        return {"ok": True}
    email = body.email.strip()
    if not EMAIL_RE.fullmatch(email):
        raise HTTPException(422, "Digite o seu e-mail completo, por exemplo nome@gmail.com.")
    subject = " ".join(body.subject.split())  # sem quebras de linha (o assunto vai no cabeçalho do e-mail)
    message = body.message.replace("\r\n", "\n").strip()
    if len(message) < 10:
        raise HTTPException(422, "Escreva a sua mensagem (pelo menos 10 caracteres).")
    try:
        captcha.verify(CAPTCHA_SECRET, body.captcha, _captcha_used)
    except captcha.CaptchaError:
        raise HTTPException(400, {"message": CAPTCHA_FAILED, "reason": "captcha"})
    ip, now = client_ip(request), time.monotonic()
    limit, window = CONTACT_PER_IP
    hits = [t for t in _contact_hits.get(ip, []) if now - t < window]
    if len(hits) >= limit or store.contacts_since(datetime.now(timezone.utc) - timedelta(days=1)) >= CONTACT_PER_DAY:
        raise HTTPException(429, {"message": "Você já enviou mensagens agora há pouco. Aguarde um pouco para enviar outra.",
                                  "reason": "rate"})
    _contact_hits[ip] = hits + [now]
    if len(_contact_hits) > 5000:
        for k in list(_contact_hits)[:1000]:
            _contact_hits.pop(k, None)
    contact_id = store.add_contact(email, subject, message, lang, robot=False)
    when = datetime.now(timezone.utc).strftime("%d/%m/%Y %H:%M")
    threading.Thread(target=_deliver_contact, args=(contact_id, email, subject, message, lang, when), daemon=True).start()
    return {"ok": True}


# ------------------------------------------------------------------ 0.13.0: loja (chave grátis)
STORE_FREE_DAYS = 7
STORE_FREE_PER_DAY = 20   # no máximo 20 chaves grátis por dia no total
STORE_SALT = secrets.token_hex(16)  # IP vira hash com sal que muda a cada reinício: o banco nunca guarda o IP


def _store_free_on() -> bool:
    return store.meta("store_free") != "off"


@app.get("/api/store")
def store_info():
    return {"free": _store_free_on(), "free_days": STORE_FREE_DAYS}


@app.post("/api/store/free")
def store_free(request: Request, acc: dict = Depends(require_account)):
    if not _store_free_on():
        raise HTTPException(403, "A chave gratuita está pausada no momento. Peça um código para quem te indicou o 4rt3mi5.")
    # 0.16.0: a loja gera a chave uma vez só por conta (é o cadastro)
    if acc["store_claimed"] or (acc["access_key"] and store.validate_key(acc["access_key"])):
        raise HTTPException(409, "Sua conta já gerou a chave gratuita. Se perdeu o acesso, fale com o administrador.")
    ip_hash = hashlib.sha256((STORE_SALT + client_ip(request)).encode()).hexdigest()
    day_ago = datetime.now(timezone.utc) - timedelta(days=1)
    if store.store_claims_since(day_ago, ip_hash):
        raise HTTPException(429, "Você já gerou uma chave gratuita hoje. Use a que recebeu ou tente amanhã.")
    if store.store_claims_since(day_ago) >= STORE_FREE_PER_DAY:
        raise HTTPException(429, "As chaves gratuitas de hoje acabaram. Tente de novo amanhã.")
    store.add_store_claim(ip_hash)
    k = store.create_key(STORE_FREE_DAYS, f"Loja (grátis) · {acc['username']}")
    store.link_account_key(acc["id"], k["key"], store_claim=True)
    return {"key": k["key"], "expires_at": k["expires_at"]}


CHAR_TAKEN = "Este personagem já possui código de acesso."


def _check_char_free(key: str, name: str) -> None:
    """0.15.0: personagem em uma chave só, e no máximo 50 personagens por chave."""
    owner = store.char_owner(name)
    if owner and owner != key:
        raise HTTPException(409, {"message": CHAR_TAKEN, "reason": "char_taken"})
    if not owner and store.char_count(key) >= store.MAX_CHARS_PER_KEY:
        raise HTTPException(400, f"Sua chave já tem {store.MAX_CHARS_PER_KEY} personagens, o máximo. "
                                 "Remova um em Meus personagens para adicionar outro.")


@app.post("/api/verify/start")
def verify_start(body: CharIn, request: Request, session: tuple = Depends(optional_device)):
    access, device = session
    # 0.25.0: personagem já verificado há menos de 30 dias, ou verificado à mão: entra sem consultar o TibiaData
    # Aparelho já conhecido (com token) dispensa a checagem por 30 dias; verificação manual vale em qualquer aparelho.
    # Chave copiada num aparelho novo continua precisando provar o personagem no comentário.
    nome = " ".join(body.character.split())
    info = store.trust_info(nome)
    if store.is_linked(access["key"], nome) and store.trust_valid(nome) and \
            (device is not None or bool(info and info["manual"])):
        token = device or store.issue_device(access["key"], nome)
        _log_login(request, access)
        return {"token": token, "character": nome, "me": me_payload(access), "trusted": True}
    # Sem o TibiaData (fora do ar ou com erro para esse nome) o login não pode travar: o código é gerado
    # mesmo assim, com mais tempo. A prova continua sendo o código no comentário, conferido em verify/check.
    minutes, unconfirmed = 60, False
    try:
        name = char_or_404(body.character).name
    except HTTPException as e:
        if e.status_code != 503:
            raise
        name = " ".join((body.character or "").split())
        if not _VALID_NAME.fullmatch(name):
            raise HTTPException(422, "Nome de personagem inválido.")
        minutes, unconfirmed = 240, True
    owner = store.char_owner(name)
    if owner and owner != access["key"]:  # 0.23.0: o dono fica sabendo que alguém tentou vincular o personagem dele
        store.note_char_claim(name)
    _check_char_free(access["key"], name)
    # Contato de confiança (main forçado pelo criador): entra direto, sem código de verificação.
    if access.get("trusted") and store.is_linked(access["key"], name):
        token = device or store.issue_device(access["key"], name)
        _log_login(request, access)
        return {"token": token, "character": name, "me": me_payload(access), "trusted": True}
    # Código já tem dono: um aparelho novo só pode verificar com um personagem já vinculado.
    if access.get("main_char") and device is None and not store.is_linked(access["key"], name):
        raise HTTPException(403, KEY_TAKEN)
    v = store.start_verification(access["key"], name, minutes=minutes)
    out = {"code": v["code"], "character": name, "expires_at": v["expires_at"]}
    if unconfirmed:
        out["unconfirmed"] = True
        out["hint"] = ("O TibiaData está instável agora, então ainda não conferimos o personagem. "
                       "Coloque o código no comentário do personagem no tibia.com e toque em conferir; "
                       "o código vale por 4 horas.")
    return out


@app.post("/api/verify/check")
def verify_check(body: CodeIn, request: Request, session: tuple = Depends(optional_device)):
    access, device = session
    v = store.get_verification(access["key"], body.code)
    if v is None:
        raise HTTPException(410, "Código de verificação expirado. Gere outro.")
    wait = CHECK_COOLDOWN - (time.monotonic() - _last_check.get(v["code"], 0))
    if wait > 0:
        raise HTTPException(429, f"Aguarde {int(wait) + 1}s para conferir de novo.")
    _last_check[v["code"]] = time.monotonic()
    ch = char_or_404(v["name"], fresh=True)
    if v["code"] not in normalize_key(ch.comment):
        raise HTTPException(409, {
            "message": f"Ainda não encontramos o código no comentário de {ch.name}.",
            "hint": "Confira se salvou o comentário no tibia.com. O TibiaData pode levar alguns minutos para atualizar; "
                    "vamos conferir de novo sozinhos.",
        })
    _check_char_free(access["key"], ch.name)  # outra chave pode ter verificado o mesmo personagem nesse meio tempo
    token = store.complete_verification(access["key"], v["code"], ch.name, device)
    store.trust_upsert(ch.name)  # 0.25.0: verificado agora; a próxima checagem automática é daqui a 30 dias
    _log_login(request, access)
    return {"token": token, "character": ch.name, "me": me_payload(access)}


@app.get("/api/me")
def me(access: dict = Depends(require_session)):
    return me_payload(access)


class PlayerTypeIn(BaseModel):
    player_type: Annotated[str, Field(max_length=20)]


# Tipos que a pessoa pode escolher. Tipos extras podem ser ligados no .env (ARTEMIS_EXTRA_PLAYER_TYPES);
# nome e descrição em data/player_types.json.
PLAYER_TYPES_OPEN = BASE_PLAYER_TYPES


def _open_player_types() -> tuple:
    return PLAYER_TYPES_OPEN + extra_player_types()


def _sharing_types() -> tuple:
    """Quem junta sessão e Input Analyser ao que é da PT (os tipos extras contam como Hardcore)."""
    return ("hardcore", "comum") + extra_player_types()


def _hardcore_types() -> tuple:
    return ("hardcore",) + extra_player_types()


def _extra_type_info() -> dict:
    extra = [t for t in _open_player_types() if t not in PLAYER_TYPES_OPEN]
    if not extra:
        return {}
    try:
        info = json.loads((DATA_DIR / "player_types.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        info = {}
    return {t: info.get(t, {}) for t in extra}


@app.post("/api/prefs/player-type")
def set_player_type(body: PlayerTypeIn, access: dict = Depends(require_session)):
    """0.20.0: tipo de player (na criação da conta e em ⚙️ Configurações; vale para a conta toda)."""
    if body.player_type not in _open_player_types():
        raise HTTPException(422, "Tipo de player inválido.")
    store.set_player_type(access["key"], body.player_type)
    return me_payload(access)


@app.post("/api/key/renew-free")
def renew_free(access: dict = Depends(require_session)):
    """0.14.0: o próprio usuário renova 7 dias grátis. 0.15.0: só quando faltam menos de 3 dias e com personagem verificado."""
    if access.get("lifetime"):
        return {"renewed": False, "days_left": None, "me": me_payload(access)}
    if not access.get("main_char"):
        raise HTTPException(403, "Verifique um personagem antes de renovar a chave.")
    renewed, current = store.renew_free(access["key"])
    current = current or access
    left = (datetime.fromisoformat(current["expires_at"]) - datetime.now(timezone.utc)).total_seconds() / 86400
    return {"renewed": renewed, "days_left": int(left), "free_days": store.FREE_RENEW_DAYS,
            "window_days": store.RENEW_WINDOW_DAYS, "me": me_payload(current)}


@app.post("/api/chars/main")
def set_main(body: CharIn, access: dict = Depends(require_session)):
    if not store.set_main(access["key"], body.character):
        raise HTTPException(404, "Esse personagem não está vinculado ao seu código.")
    return me_payload(access)


@app.delete("/api/chars/{name}")
def unlink(name: str, access: dict = Depends(require_session)):
    if not store.unlink(access["key"], name):
        raise HTTPException(400, "Não foi possível remover (o main não pode ser removido; troque o main antes).")
    return me_payload(access)


@app.get("/api/character/{name}")
def character(name: str, _: dict = Depends(require_session)):
    # 0.35.1: o TibiaData lento ou fora do ar não trava a entrada de um personagem já conhecido: espera menos
    # e devolve o último dado guardado, dizendo de quando é.
    known = store.char_last(name) if _VALID_NAME.fullmatch(name) else None
    try:
        ch = char_or_404(name, timeout=KNOWN_CHAR_TIMEOUT if known else 10)
    except HTTPException as e:
        if e.status_code != 503 or not known:
            raise
        return {"name": known["name"], "level": known["level"], "vocation": known["vocation"],
                "world": known["world"] or "", "saved_at": known["updated_at"]}
    return {"name": ch.name, "level": ch.level, "vocation": ch.vocation, "world": ch.world}


def require_uploader(nickname: str, access: dict) -> str:
    if not store.is_linked(access["key"], nickname):
        raise HTTPException(403, {"message": FORBIDDEN_UPLOAD, "hint": FORBIDDEN_HINT})
    return next(c["name"] for c in store.key_chars(access["key"]) if name_key(c["name"]) == name_key(nickname))


# ------------------------------------------------------------------ 0.23.0: 🤝 personagem certo e substituições
NOT_IN_PARTY_UPLOAD = "Nenhum personagem seu está nesse Party Hunt Analyser."
NOT_IN_PARTY_HINT = "Jogou no personagem de outra pessoa? Peça a ela um link de envio (☰ → 🤝 Substituições)."
NO_GRANT = "Você não está autorizado a enviar por esse personagem (ou a autorização acabou)."
LINK_NOT_FOUND = "Link de envio não encontrado. Confira com quem te enviou."
LINK_CLOSED = "Esse link de envio não vale mais (venceu, foi cancelado ou chegou ao limite de envios). Peça um novo."
LINK_OUT_OF_TIME = "Essa hunt não é do período do link de envio."
LINK_HOURS = (6, 24, 72, 168)
LINK_WINDOW = timedelta(hours=14)  # o horário do analyser é o do PC de quem jogou (outro fuso)


def _party_char(players: list[dict], nickname: str, access: dict) -> tuple[str, str | None] | None:
    """Personagem do código que está na PT: (nome, de qual personagem trocou) ou None.
    Se o personagem escolhido não está na PT mas outro do mesmo código está, troca sozinho."""
    in_party = {name_key(p["name"]) for p in players}
    mine = store.key_chars(access["key"])
    if name_key(nickname) in in_party and any(name_key(c["name"]) == name_key(nickname) for c in mine):
        return next(c["name"] for c in mine if name_key(c["name"]) == name_key(nickname)), None
    for c in sorted(mine, key=lambda c: not c["is_main"]):
        if name_key(c["name"]) in in_party:
            return c["name"], nickname
    return None


def _grant_for(char_names, access: dict, scope: str) -> tuple[dict, str] | None:
    """Jogador autorizado: link ativo que deixa um personagem deste código enviar por um destes personagens."""
    mine = [c["name"] for c in store.key_chars(access["key"])]
    wanted = {name_key(n) for n in char_names}
    for g in store.grants_for(mine):
        if g["name_key"] in wanted and scope in g["scopes"] and g["owner_key"] != access["key"]:
            return g, next(n for n in mine if name_key(n) == g["operator_key"])
    return None


def _who(via: str, played_by: str | None) -> dict:
    return {"via": via, "other_player": 1, "played_by": played_by}


def _in_link_window(link: dict, started_at: str) -> None:
    """A hunt precisa ser do período do link (com folga de fuso): nada de mandar hunt antiga por ele."""
    try:
        t = datetime.fromisoformat(started_at).replace(tzinfo=None)
        lo = datetime.fromisoformat(link["created_at"]).replace(tzinfo=None) - LINK_WINDOW
        hi = datetime.fromisoformat(link["expires_at"]).replace(tzinfo=None) + LINK_WINDOW
    except (TypeError, ValueError):
        return
    if not lo <= t <= hi:
        raise HTTPException(422, LINK_OUT_OF_TIME)


def _spend_link(link: dict) -> None:
    if not store.use_link(link["id"]):
        raise HTTPException(410, {"message": LINK_CLOSED, "reason": "link"})


def _check_duplicate(table: str, data: dict, name: str, owner_key: str) -> None:
    """A mesma sessão (mesmos horários e números) não fica salva em dois personagens."""
    dup = store.session_by_content(table, session_content_hash(data))
    if not dup or dup["name_key"] == name_key(name):
        return
    if dup["uploader_key"] == owner_key or store.is_linked(owner_key, dup["name"]):
        raise HTTPException(409, {"message": f"Essa sessão já está salva em {dup['name']}.",
                                  "hint": "A mesma sessão não fica em dois personagens. Escolheu o personagem errado? "
                                          "Apague a sessão de lá e envie de novo.", "reason": "duplicate"})
    raise HTTPException(409, {"message": "Essa sessão já foi enviada por outra conta.",
                              "hint": "Se o personagem é seu, fale com o administrador.", "reason": "duplicate"})


def _hunts_at(names: list[str], started_at: str, ended_at: str, boss: bool = False) -> list[tuple[str, dict]]:
    """Lootsplits (comuns ou de bosses) destes personagens que cruzam o horário da sessão: [(name_key, report)]."""
    try:
        lo = (datetime.fromisoformat(started_at) - timedelta(hours=12)).isoformat()
        hi = (datetime.fromisoformat(ended_at) + boss_core.LINK_TOLERANCE).isoformat()
    except (TypeError, ValueError):
        return []
    return [(k, rep) for k, rep in store.party_hunts_between(names, lo, hi, boss)
            if rep.get("ended_at") and boss_core.overlaps(started_at, ended_at, rep["started_at"], rep["ended_at"])]


def _overlapping_char(started_at: str, ended_at: str, access: dict, boss: bool = False) -> str | None:
    """Stacker: se só um personagem do código tem um lootsplit no mesmo horário, a sessão é dele."""
    chars = {name_key(c["name"]): c["name"] for c in store.key_chars(access["key"])}
    found = {chars[k] for k, _ in _hunts_at(list(chars.values()), started_at, ended_at, boss) if k in chars}
    return found.pop() if len(found) == 1 else None


# ------------------------------------------------------------------ lootsplit
def _save_party_hunt(report: dict, raw: str, name: str, owner_key: str | None, via: str | None = None) -> tuple[dict, bool, dict | None]:
    """0.31.0: um lootsplit por sessão da PT, não importa quem enviou.
    Devolve (hunt, created, aviso). aviso = None (novo) ou {"kind": "same" | "updated", "by", "at"}:
    a sessão já estava salva por outra pessoa; se o texto novo é mais completo, o registro é atualizado no lugar."""
    same = store.similar_hunts(report)
    if not same:
        hunt, created = store.add_hunt(report, raw, name, owner_key, via=via)
        return hunt, created, None
    base = min(same, key=lambda h: h["id"])  # a mais antiga fica como a "oficial"
    note = {"kind": "same", "by": base.get("submitted_by"), "at": base.get("created_at"), "id": base["id"]}
    if same_core.is_more_complete(report, base):
        upd = store.update_hunt_report(base["id"], report, raw)
        if upd is not None:
            return upd, False, {**note, "kind": "updated"}
    return store.hunt(base["id"]), False, note


def _parse_party(raw: str) -> dict:
    try:
        return report_from_text(raw)
    except ParseError as e:
        raise HTTPException(422, str(e))


def _public(row: dict, access: dict) -> dict:
    """Esconde dados internos e diz se quem está vendo pode apagar (só quem enviou)."""
    owner = row.pop("uploader_key", None)
    for k in ("submitted_by", "fingerprint", "name_key", "content_hash"):
        row.pop(k, None)
    row["can_delete"] = bool(owner) and owner == access["key"]
    return row


def _delete_own(table: str, row_id: int, access: dict) -> None:
    exists, owner = store.uploader_of(table, row_id)
    if not exists:
        raise HTTPException(404, "Não encontrado (talvez já tenha sido apagado).")
    if owner != access["key"]:
        raise HTTPException(403, "Só quem enviou pode apagar.")
    (store.delete_hunt if table == "hunts" else store.delete_solo)(row_id)


# 0.20.0: o que cada membro da PT juntou ao lootsplit. Quantidade de criaturas e de itens fica só com o dono.
_MEMBER_PUBLIC = ("started_at", "ended_at", "duration_seconds", "xp", "raw_xp", "balance", "supplies",
                  "damage", "damage_h", "healing", "healing_h")


def _input_view(i: dict) -> dict:
    return {**i, **damage_core.summary(i)}


SAME_PERIOD_SECONDS = 60  # folga entre o relógio do Hunt Analyser e o do Party Hunt Analyser


def _discrepancy(s: dict, h: dict) -> list[str]:
    """Sessão do membro x a linha dele no Party Hunt Analyser. Só conta quando é o mesmo período da party hunt.
    Loot type Leader: o loot fica com o líder, então só os supplies são comparados. Market: loot, supplies e balance."""
    try:
        same = all(abs((datetime.fromisoformat(s[a]) - datetime.fromisoformat(h[b])).total_seconds()) <= SAME_PERIOD_SECONDS
                   for a, b in (("started_at", "started_at"), ("ended_at", "ended_at")))
    except (KeyError, TypeError, ValueError):
        return []
    p = next((p for p in h.get("players", []) if name_key(p["name"]) == name_key(s["name"])), None)
    if not same or p is None:
        return []
    mine = {"supplies": s.get("supplies", 0), "balance": s.get("balance", 0),
            "loot": s.get("balance", 0) + s.get("supplies", 0)}  # no Tibia, Balance = Loot − Supplies
    fields = ("supplies",) if (h.get("loot_type") or "").strip().lower() == "leader" else ("loot", "supplies", "balance")
    return [f for f in fields if p.get(f) is not None and mine[f] != p[f]]


def _member_view(s: dict, access: dict, h: dict | None = None) -> dict:
    own = s.get("uploader_key") == access["key"]
    out = {"name": s["name"], "own": own, **{k: s.get(k, 0) for k in _MEMBER_PUBLIC},
           "other_player": bool(s.get("other_player")), "played_by": s.get("played_by")}
    out["discrepancy"] = _discrepancy(s, h) if h else []
    out["xp_h"] = _per_hour(out["xp"], out["duration_seconds"])
    out["balance_h"] = _per_hour(out["balance"], out["duration_seconds"])
    if own:
        out["kills"] = [{"key": c, "count": n} for c, n in s.get("kills", [])]
        out["loot"] = [{"key": k, "count": n} for k, n in s.get("loot", [])]
    return out


def _place_ref(place_id: int | None, cache: dict) -> dict | None:
    if not place_id:
        return None
    if place_id not in cache:
        p = store.place(place_id)
        cache[place_id] = {"id": p["id"], "name": p["name"]} if p else None
    return cache[place_id]


def _auto_subs(players: list[str], hunt_id: int, rosters: dict[int, dict[str, str]]) -> dict[str, str | None]:
    """0.23.0: 🔁 Substituto automático. A formação de costume são os lootsplits do mesmo tamanho com quase a mesma
    PT (no máximo 1 diferente). Quem aparece em 60% deles é "fixo". Se falta exatamente 1 fixo e entrou exatamente
    1 que não é fixo, esse é o substituto (no lugar de quem faltou). Precisa de pelo menos 2 lootsplits parecidos."""
    keys = {name_key(p): p for p in players}
    n = len(keys)
    if n < 2:
        return {}
    similar = [r for hid, r in rosters.items() if hid != hunt_id and len(r) == n and len(keys.keys() & r.keys()) >= n - 1]
    if len(similar) < 2:
        return {}
    counts: dict[str, int] = {}
    for r in similar:
        for k in r:
            counts[k] = counts.get(k, 0) + 1
    core = {k for k, c in counts.items() if c * 10 >= len(similar) * 6}
    extras = [k for k in keys if k not in core]
    missing = [k for k in core if k not in keys]
    if len(extras) != 1 or len(missing) != 1:
        return {}
    in_place = next(r[missing[0]] for r in similar if missing[0] in r)
    return {keys[extras[0]]: in_place}


def _tags_view(players: list[dict], tags: list[dict], auto: dict[str, str | None]) -> dict[str, dict]:
    """Marcações de cada jogador: {nome: {"other": bool, "played_by": str|None, "sub": {"auto": bool, "for": nome}}}."""
    by_key = {name_key(p["name"]): p["name"] for p in players}
    out: dict[str, dict] = {}
    manual = {}
    sub_for = {}  # 0.36.3: no lugar de quem (o main da conta, quando ele não estava no lootsplit)
    for t in tags:
        name = by_key.get(t["name_key"])
        if not name:
            continue
        if t["tag"] == "other":
            out.setdefault(name, {}).update(other=True, played_by=t["played_by"])
        else:
            manual[name] = t["tag"]
            if t["tag"] == "sub":
                sub_for[name] = t["played_by"]
    for name in by_key.values():
        if manual.get(name) == "sub":
            out.setdefault(name, {})["sub"] = {"auto": False, "for": sub_for.get(name)}
        elif manual.get(name) != "nosub" and name in auto:
            out.setdefault(name, {})["sub"] = {"auto": True, "for": auto[name]}
        if name in out or manual.get(name):  # "não é substituto" sozinho também precisa chegar na tela
            out.setdefault(name, {})["sub_manual"] = manual.get(name)
    return out


def _is_orphan(h: dict, cache: dict) -> bool:
    """Lootsplit enviado por quem não estava na PT (antes da 0.23.0 isso era possível)."""
    up = h.get("uploader_key")
    if not up:
        return True
    if up not in cache:
        cache[up] = {name_key(c["name"]) for c in store.key_chars(up)}
    return not any(name_key(p["name"]) in cache[up] for p in h["players"])


def _hunts_out(hunts: list[dict], access: dict, kind: str = "hunt") -> list[dict]:
    """Lootsplits para a tela: local da hunt e, só para quem estava na PT, o que os membros compartilharam,
    as marcações (🤝 jogado por outra pessoa / 🔁 substituto) e se dá para assumir o lootsplit."""
    mine = {name_key(c["name"]) for c in store.key_chars(access["key"])}
    ids = [h["id"] for h in hunts if h.get("id")]
    inputs, members = store.inputs_for("hunt", ids), store.party_sessions_for(ids)
    tags = store.tags_for(kind, ids)
    party_ids = [h["id"] for h in hunts if h.get("id") and any(name_key(p["name"]) in mine for p in h["players"])]
    rosters = {}
    if kind == "hunt" and party_ids:
        names = {name_key(p["name"]) for h in hunts if h.get("id") in party_ids for p in h["players"]}
        rosters = store.rosters_with(sorted(names))
    places: dict = {}
    owners: dict = {}
    out = []
    for h in hunts:
        in_party = any(name_key(p["name"]) in mine for p in h["players"])
        hid = h.get("id")
        raw = dict(h)
        orphan = in_party and hid and _is_orphan(raw, owners)
        h = _public(h, access)
        h["place"] = _place_ref(h.get("place_id"), places)
        h["in_party"] = in_party
        h["my_gear"] = []  # 0.32.2: o custo dos imbuements dos meus personagens nessa hunt (só aparece para mim)
        if in_party and kind == "hunt" and hid:
            hp = store.hunt_pause_get("hunt", hid)  # 0.38.1: a pausa da PT (quem informou primeiro)
            if hp:
                h["party_pause"] = {"minutes": hp["minutes"], "by": hp["set_by"]}
            for p in raw["players"]:
                if name_key(p["name"]) not in mine:
                    continue
                g = store.session_gear_one(p["name"], "hunt", hid)
                # 0.32.6: já passou pela pergunta do set (mesmo "sem set"). 0.38.1: só a pausa, sem set, não conta como set
                if g and "my_set" not in h and (g["set_id"] or not g["auto"]):
                    h["my_set"] = {"set_id": g["set_id"], "set_name": g["set_name"], "auto": bool(g["auto"])}
                pause = _effective_pause(p["name"], "hunt", hid, g)  # 0.38.1: a própria ou a da PT, com ou sem set
                if pause:
                    h.setdefault("my_pause", {})[p["name"]] = {"minutes": pause, "own": bool(g and g.get("pause_own"))}
                if (g and g["cost"]) or pause:
                    h["my_gear"].append({"name": p["name"], "set_name": (g or {}).get("set_name"), "hours": round((g or {}).get("hours") or 0, 2),
                                         "cost": (g or {}).get("cost") or 0, "auto": bool((g or {}).get("auto")),
                                         "pause_minutes": pause})  # 0.36.5: card "tempo sem pausa"
        h["inputs"] = [_input_view(i) for i in inputs.get(hid, [])] if in_party else []
        h["member_sessions"] = [_member_view(s, access, raw) for s in members.get(hid, [])] if in_party else []
        auto = {}
        if in_party:  # 0.24.0: a party registrada manda; sem ela, o palpite pelos lootsplits parecidos
            names = [p["name"] for p in raw["players"]]
            auto = _registered_subs(names, kind) or (_auto_subs(names, hid, rosters) if kind == "hunt" else {})
        h["tags"] = _tags_view(raw["players"], tags.get(hid, []), auto) if in_party else {}
        # 0.36.0: personagem cadastrado em 🔁 Meus substitutos junto de outro da mesma conta: já vem sugerido
        h["repl_suggest"] = _sub_suggest([p["name"] for p in raw["players"]]) if in_party and kind == "hunt" and hid else {}
        # 0.36.3: o main ao qual cada substituto da PT está ligado (aparece sempre na caixa de substituições)
        h["sub_mains"] = _sub_mains([p["name"] for p in raw["players"]]) if in_party and kind == "hunt" and hid else {}
        # 0.36.7: personagens da MINHA conta (fora o main) também podem ser marcados "no lugar do main", sem cadastro antes
        h["alt_mains"] = _own_alt_mains([p["name"] for p in raw["players"]], access["key"]) if in_party and kind == "hunt" and hid else {}
        h["can_claim"] = bool(orphan) and not h["can_delete"]
        h["orphan"] = bool(orphan)
        out.append(h)
    return out


def _mark_similar(hunts: list[dict]) -> None:
    """0.31.0: cada lootsplit leva a lista dos outros que parecem ser a mesma sessão (para o aviso "possível duplicada")."""
    ordered = sorted(hunts, key=lambda h: h["started_at"])
    for i, a in enumerate(ordered):
        a.setdefault("similar", [])
        t0 = datetime.fromisoformat(a["started_at"])
        for b in ordered[i + 1:]:
            if (datetime.fromisoformat(b["started_at"]) - t0).total_seconds() > 12 * 3600:
                break
            b.setdefault("similar", [])
            if same_core.same_session(a, b):
                for x, y in ((a, b), (b, a)):
                    x["similar"].append({"id": y["id"], "started_at": y["started_at"], "duration_seconds": y["duration_seconds"],
                                         "players_count": y["players_count"], "balance": y["balance"], "by": y.get("submitted_by")})


@app.get("/api/hunts/{name}")
def player_hunts(name: str, everything: bool = False, access: dict = Depends(require_session)):
    raw = store.hunts_for_player(name, -1) if everything else store.hunts_for_player(name)
    by = {h["id"]: h.get("submitted_by") for h in raw}
    out = _hunts_out(raw, access)
    for h in out:
        h["submitted_by"] = by.get(h["id"])
    _mark_similar(out)
    return {"hunts": out}


class MergeIn(BaseModel):
    other_id: int = Field(ge=1)


@app.post("/api/hunt/{hunt_id}/merge")
def merge_hunt(hunt_id: int, body: MergeIn, access: dict = Depends(require_session)):
    """0.31.0: junta duas cópias do mesmo lootsplit. Fica a mais completa; local, Input Analysers, sessões, marcações,
    pagamentos e link público da outra passam para ela. Só quem estava na PT.
    (Ver _hunts_out: quem não é do lootsplit nem recebe o nome de quem enviou.)"""
    a, b = store.hunt(hunt_id), store.hunt(body.other_id)
    if a is None or b is None:
        raise HTTPException(404, "Lootsplit não encontrado (talvez tenha sido apagado).")
    mine = {name_key(c["name"]) for c in store.key_chars(access["key"])}
    if not all(any(name_key(p["name"]) in mine for p in h["players"]) for h in (a, b)):
        raise HTTPException(403, "Só quem estava na PT, nos dois lootsplits, pode juntá-los.")
    if hunt_id == body.other_id or not same_core.same_session(a, b):
        raise HTTPException(422, "Esses lootsplits não parecem ser da mesma sessão.")
    keep, drop = sorted((a, b), key=lambda h: (tuple(-v for v in same_core.completeness(h)), h["id"]))
    merged = store.merge_hunts(keep["id"], drop["id"])
    if merged is None:
        raise HTTPException(404, "Lootsplit não encontrado (talvez tenha sido apagado).")
    return {"kept": keep["id"], "removed": drop["id"], "hunt": _hunts_out([merged], access)[0]}


@app.delete("/api/hunt/{hunt_id}")
def delete_hunt(hunt_id: int, access: dict = Depends(require_session)):
    _delete_own("hunts", hunt_id, access)
    return {"deleted": hunt_id}


class RulesIn(BaseModel):
    excluded: Annotated[list[Name], Field(max_length=10)] = []
    fixed: Annotated[dict[Name, Annotated[int, Field(ge=0, le=100_000_000_000)]], Field(max_length=10)] = {}


class PaidIn(BaseModel):
    payer: Name
    receiver: Name
    paid: bool = True


def _load_hunt(kind: str, hunt_id: int) -> dict:
    h = store.hunt(hunt_id) if kind == "hunt" else store.boss_hunt(hunt_id)
    if h is None:
        raise HTTPException(404, "Lootsplit não encontrado (talvez tenha sido apagado).")
    return h


def _hunt_payload(kind: str, hunt_id: int, access: dict) -> dict:
    h = _load_hunt(kind, hunt_id)
    return _hunts_out([h], access)[0] if kind == "hunt" else _boss_hunt_view(h, access)


def _boss_hunt_view(h: dict, access: dict, owners: dict | None = None) -> dict:
    """Lootsplit de bosses para a tela (0.23.0: com as marcações e o "assumir")."""
    raw = dict(h)
    orphan = _is_orphan(raw, owners if owners is not None else {})
    out = _public(h, access)
    out["tags"] = _tags_view(raw["players"], store.tags_for("boss", [raw["id"]])[raw["id"]],
                             _registered_subs([p["name"] for p in raw["players"]], "boss"))
    out["orphan"] = orphan
    out["can_claim"] = orphan and not out["can_delete"]
    # 0.36.7: o Input Analyser de cada um da PT nesta luta (só quem estava na PT vê o lootsplit de bosses)
    out["inputs"] = [_input_view(i) for i in store.inputs_for("boss", [raw["id"]])[raw["id"]]]
    return out


def _set_rules(kind: str, hunt_id: int, body: RulesIn, access: dict) -> dict:
    """Regras de divisão: só quem enviou o lootsplit define. Zera as marcações de "já paguei"."""
    h = _load_hunt(kind, hunt_id)
    if h.get("uploader_key") != access["key"]:
        raise HTTPException(403, "Só quem enviou o lootsplit pode mudar as regras de divisão.")
    if not any(store.is_linked(access["key"], p["name"]) for p in h["players"]):  # 0.23.0: quem não estava na PT, não
        raise HTTPException(403, "Só quem estava na PT pode mudar as regras de divisão.")
    names = {p["name"].lower(): p["name"] for p in h["players"]}
    unknown = [n for n in [*body.excluded, *body.fixed] if n.lower() not in names]
    if unknown:
        raise HTTPException(422, f"{unknown[0]} não está nesse lootsplit.")
    excluded = sorted({names[n.lower()] for n in body.excluded})
    fixed = {names[n.lower()]: v for n, v in body.fixed.items() if names[n.lower()] not in excluded}
    # 0.36.0: as substituições (quem ocupou a vaga de quem) continuam; quem sai da divisão igual sai delas
    old = store.split_rules(kind, hunt_id) or {}
    merged = report_core.clean_merged(old, names, set(excluded) | set(fixed)) if "merged" in old else None
    slots = len(names) - len(merged or {})
    if len(excluded) + len(fixed) >= slots:
        raise HTTPException(422, "Pelo menos um jogador precisa continuar na divisão igual.")
    rules = {"excluded": excluded, "fixed": fixed} if excluded or fixed else None
    if merged is not None:
        rules = {**(rules or {"excluded": [], "fixed": {}}), "merged": merged}
    store.set_split_rules(kind, hunt_id, rules, access["key"])
    return {"hunt": _hunt_payload(kind, hunt_id, access)}


# ------------------------------------------------------------------ 0.36.0: 🔁 substituições no lootsplit
class ReplacementsIn(BaseModel):
    merged: Annotated[dict[Name, Name], Field(max_length=10)] = {}   # {quem entrou: no lugar de quem (está no lootsplit)}
    absent: Annotated[list[Name], Field(max_length=10)] = []         # entrou no lugar de alguém que não veio
    # 0.36.3: entrou no lugar do main da conta dele, que não está no lootsplit {substituto: main}
    played_for: Annotated[dict[Name, Name], Field(max_length=10)] = {}


def _own_alt_mains(players: list[str], key: str) -> dict[str, str]:
    """0.36.7: {personagem da conta de quem está vendo: main dessa conta}, para os que não são o main. Só da própria conta
    (não mostra a ninguém de quem é cada personagem)."""
    main = store.main_char(key)
    if not main:
        return {}
    mine = {name_key(c["name"]) for c in store.key_chars(key)}
    return {p: main for p in players if name_key(p) in mine and name_key(p) != name_key(main)}


def _sub_mains(players: list[str]) -> dict[str, str]:
    """0.36.3: {substituto: main da conta} para quem da PT está em 🔁 Meus substitutos de alguma conta. É o main ao qual
    ele está ligado, esteja ou não no lootsplit: a caixa de substituições sempre mostra esse nome."""
    owners = store.sub_owners(players)
    out: dict[str, str] = {}
    for p in players:
        key = owners.get(name_key(p))
        main = store.main_char(key) if key else None
        if main and name_key(main) != name_key(p):
            out[p] = main
    return out


def _sub_suggest(players: list[str]) -> dict[str, str]:
    """{substituto: personagem da mesma conta na PT}. O dono cadastrou o personagem em 🔁 Meus substitutos:
    ele ocupa a vaga do main dessa conta (ou de outro personagem dela que esteja na PT)."""
    owners = store.sub_owners(players)
    out: dict[str, str] = {}
    by_key = {name_key(p): p for p in players}
    for nk, key in owners.items():
        sub = by_key.get(nk)
        mine = [by_key[name_key(c["name"])] for c in store.key_chars(key)
                if name_key(c["name"]) in by_key and name_key(c["name"]) != nk and name_key(c["name"]) not in owners]
        if not sub or not mine:
            continue
        main = name_key(store.main_char(key) or "")
        out[sub] = next((m for m in mine if name_key(m) == main), mine[0])
    return out


@app.post("/api/hunt/{hunt_id}/replacements")
def hunt_replacements(hunt_id: int, body: ReplacementsIn, access: dict = Depends(require_session)):
    """Quem substituiu quem nesta hunt (só quem enviou o lootsplit, estando na PT). Quem entrou no lugar de alguém
    do próprio lootsplit divide a mesma vaga (uma parte só); no lugar de quem não veio, só fica marcado 🔁."""
    h = _load_hunt("hunt", hunt_id)
    if h.get("uploader_key") != access["key"] or not any(store.is_linked(access["key"], p["name"]) for p in h["players"]):
        raise HTTPException(403, "Só quem enviou o lootsplit (e estava na PT) marca as substituições.")
    names = {p["name"].lower(): p["name"] for p in h["players"]}
    for n in [*body.merged, *body.merged.values(), *body.absent]:
        if n.lower() not in names:
            raise HTTPException(422, f"{n} não está nesse lootsplit.")
    old = store.split_rules("hunt", hunt_id) or {}
    blocked = set(old.get("excluded") or []) | set((old.get("fixed") or {}).keys())
    want = {names[a.lower()]: names[b.lower()] for a, b in body.merged.items()}
    merged = report_core.clean_merged({"merged": want}, names, blocked)
    if len(merged) != len(want):
        bad = next(a for a in want if a not in merged)
        raise HTTPException(422, f"Não dá para juntar {bad}: confira se ninguém foi marcado duas vezes "
                                 "e se não está fora da divisão ou com valor fixo.")
    absent = {names[n.lower()] for n in body.absent} - set(merged)
    # 0.36.3: no lugar do main da conta, que não veio: só o main ligado ao substituto (🔁 Meus substitutos do dono)
    played_for: dict[str, str] = {}
    if body.played_for:
        mains = {**_own_alt_mains(list(names.values()), access["key"]), **_sub_mains(list(names.values()))}
        for a, b in body.played_for.items():
            sub = names.get(a.lower())
            if sub is None:
                raise HTTPException(422, f"{a} não está nesse lootsplit.")
            if sub in merged:
                raise HTTPException(422, f"{sub} já foi marcado no lugar de alguém do lootsplit.")
            if b.lower() in names:
                raise HTTPException(422, f"{b} está no lootsplit: escolha o nome dele na lista.")
            if name_key(mains.get(sub, "")) != name_key(b):
                raise HTTPException(422, f"{b} não é o main ligado a {sub}.")
            played_for[sub] = mains[sub]
        absent |= set(played_for)
    if len(names) - len(merged) - len(blocked) < 1:
        raise HTTPException(422, "Pelo menos um jogador precisa continuar na divisão igual.")
    same = report_core.clean_merged(old, names, blocked) == merged if "merged" in old else not merged
    rules = {"excluded": old.get("excluded") or [], "fixed": old.get("fixed") or {}, "merged": merged}
    store.set_split_rules("hunt", hunt_id, rules, access["key"], keep_paid=same)
    own_marks = {name_key(t["name_key"]) for t in store.tags_for("hunt", [hunt_id]).get(hunt_id, [])
                 if t["tag"] == "sub" and t.get("set_by") and t["set_by"] != access["key"] and t.get("played_by")
                 and store.is_linked(t["set_by"], t["name_key"])}
    for n in names.values():  # a marcação 🔁 acompanha (cofre e formação da PT); a resposta do líder vale sobre o palpite
        if n in merged or n in absent:
            store.set_tag("hunt", hunt_id, n, "sub", True, merged.get(n) or played_for.get(n), access["key"])
        elif name_key(n) in own_marks:
            continue  # 0.38.1: o dono do personagem marcou "no lugar do meu main": a resposta do líder não apaga
        else:
            store.set_tag("hunt", hunt_id, n, "nosub", True, None, access["key"])
    # 0.36.7: personagem da minha conta que jogou no lugar do meu main entra sozinho em 🔁 Meus substitutos
    own = _own_alt_mains(list(names.values()), access["key"])
    for n, main in own.items():
        if name_key(played_for.get(n) or merged.get(n) or "") == name_key(main):
            store.set_my_sub(access["key"], n, True)
    return {"hunt": _hunt_payload("hunt", hunt_id, access)}


def _set_paid(kind: str, hunt_id: int, body: PaidIn, access: dict) -> dict:
    """'Já paguei' / 'recebi': quem marca precisa ter o pagador ou o recebedor vinculado ao código."""
    h = _load_hunt(kind, hunt_id)
    t = next((t for t in h["transfers"] if name_key(t["payer"]) == name_key(body.payer)
              and name_key(t["receiver"]) == name_key(body.receiver)), None)
    if t is None:
        raise HTTPException(404, "Essa transferência não existe nesse lootsplit.")
    # 0.29.0: o líder da PT (quem enviou o lootsplit estando nela, ou o líder do jogo) marca por quem esqueceu
    is_leader = (h.get("uploader_key") == access["key"] and any(store.is_linked(access["key"], p["name"]) for p in h["players"])) \
        or any(p.get("is_leader") and store.is_linked(access["key"], p["name"]) for p in h["players"])
    if not (is_leader or store.is_linked(access["key"], t["payer"]) or store.is_linked(access["key"], t["receiver"])):
        raise HTTPException(403, {"message": "Só quem paga, quem recebe ou o líder da PT pode marcar essa transferência.",
                                  "hint": FORBIDDEN_HINT})
    store.set_paid(kind, hunt_id, t["payer"], t["receiver"], t["amount"], access["key"], body.paid)
    return {"hunt": _hunt_payload(kind, hunt_id, access)}


@app.post("/api/hunt/{hunt_id}/rules")
def hunt_rules(hunt_id: int, body: RulesIn, access: dict = Depends(require_session)):
    return _set_rules("hunt", hunt_id, body, access)


# ------------------------------------------------------------------ 0.23.0: marcações e "assumir lootsplit"
class TagIn(BaseModel):
    name: Name
    other: bool | None = None                           # 🤝 jogado por outra pessoa (só o dono do personagem)
    played_by: Name | None = None                       # quem jogou (opcional)
    sub: Literal["auto", "yes", "no"] | None = None     # 🔁 substituto (qualquer um da PT)
    for_main: bool | None = None                        # 0.38.1: 🔁 o meu personagem jogou no lugar do meu main (que não veio)


def _clean_name(name: str | None) -> str | None:
    if not name:
        return None
    n = " ".join(name.split())
    if not _VALID_NAME.fullmatch(n):
        raise HTTPException(422, "Nome de personagem inválido.")
    return n


def _set_tags(kind: str, hunt_id: int, body: TagIn, access: dict) -> dict:
    h = _load_hunt(kind, hunt_id)
    names = {name_key(p["name"]): p["name"] for p in h["players"]}
    target = names.get(name_key(body.name))
    if target is None:
        raise HTTPException(422, f"{body.name} não está nesse lootsplit.")
    if not any(store.is_linked(access["key"], n) for n in names.values()):
        raise HTTPException(403, {"message": "Só quem estava na PT pode marcar.", "hint": FORBIDDEN_HINT})
    if body.other is not None:
        if not store.is_linked(access["key"], target):
            raise HTTPException(403, "Só o dono do personagem marca que outra pessoa jogou.")
        store.set_tag(kind, hunt_id, target, "other", body.other, _clean_name(body.played_by), access["key"])
    if body.sub is not None:
        if body.sub == "auto":
            store.set_tag(kind, hunt_id, target, "sub", False)
            store.set_tag(kind, hunt_id, target, "nosub", False)
        else:
            store.set_tag(kind, hunt_id, target, "sub" if body.sub == "yes" else "nosub", True, None, access["key"])
    if body.for_main is not None:
        # 0.38.1: o dono do personagem diz que jogou no lugar do main dele, mesmo quando outra pessoa enviou o lootsplit.
        # Não muda a divisão (o main não estava na PT): só conta como "no lugar do main" em 🔁 Meus substitutos.
        if kind != "hunt" or not store.is_linked(access["key"], target):
            raise HTTPException(403, "Só o dono do personagem marca que jogou no lugar do main dele.")
        main = store.main_char(access["key"])
        if not main or name_key(main) == name_key(target):
            raise HTTPException(422, "Esse personagem é o main da conta.")
        if name_key(main) in names:
            raise HTTPException(422, f"{main} está no lootsplit: a substituição fica em 🔁 Substituições, com quem enviou.")
        if (h.get("rules") or {}).get("merged", {}).get(target):
            raise HTTPException(422, f"{target} já foi marcado no lugar de alguém do lootsplit.")
        if body.for_main:
            store.set_tag(kind, hunt_id, target, "nosub", False)
            store.set_tag(kind, hunt_id, target, "sub", True, main, access["key"])
            store.set_my_sub(access["key"], target, True)  # entra sozinho em 🔁 Meus substitutos (como na 0.36.7)
        else:
            store.set_tag(kind, hunt_id, target, "sub", False)
            store.set_tag(kind, hunt_id, target, "nosub", True, None, access["key"])
    return {"hunt": _hunt_payload(kind, hunt_id, access)}


def _claim(kind: str, hunt_id: int, access: dict) -> dict:
    h = _load_hunt(kind, hunt_id)
    mine = [p["name"] for p in h["players"] if store.is_linked(access["key"], p["name"])]
    if not mine:
        raise HTTPException(403, {"message": "Só quem estava na PT pode assumir o lootsplit.", "hint": FORBIDDEN_HINT})
    if not _is_orphan(h, {}):
        raise HTTPException(409, "Esse lootsplit já foi enviado por alguém da PT.")
    store.claim_hunt(kind, hunt_id, access["key"], mine[0])
    return {"hunt": _hunt_payload(kind, hunt_id, access)}


@app.post("/api/hunt/{hunt_id}/tags")
def hunt_tags(hunt_id: int, body: TagIn, access: dict = Depends(require_session)):
    return _set_tags("hunt", hunt_id, body, access)


@app.post("/api/hunt/{hunt_id}/claim")
def hunt_claim(hunt_id: int, access: dict = Depends(require_session)):
    return _claim("hunt", hunt_id, access)


@app.post("/api/hunt/{hunt_id}/paid")
def hunt_paid(hunt_id: int, body: PaidIn, access: dict = Depends(require_session)):
    return _set_paid("hunt", hunt_id, body, access)


@app.post("/api/lootsplit/preview")
def lootsplit_preview(body: UploadIn, _: dict = Depends(require_session)):
    """Só calcula, sem salvar (usado quando o envio não é permitido)."""
    return _parse_party(body.raw_text)


# ------------------------------------------------------------------ 0.22.3: sem conta (Lootsplit e 2 notícias)
class PublicLootIn(BaseModel):
    raw_text: Annotated[str, Field(min_length=1, max_length=RAW_MAX)]


@app.post("/api/public/lootsplit")
def public_lootsplit(body: PublicLootIn):
    """Lootsplit para quem não tem conta: só calcula e devolve. Nada é gravado no banco."""
    return _parse_party(body.raw_text)


PUBLIC_NEWS = 2  # notícias que quem não tem conta pode ler (o resto pede a conta)


@app.get("/api/public/news")
def public_news(lang: str = ""):
    """As 2 notícias mais novas do tibia.com (pela TibiaData), no idioma escolhido na tela de entrada."""
    rows = _news_with_content(store.tibia_news_latest(("news",), PUBLIC_NEWS))
    _translate_news(rows, _lang(lang))
    return {"updated_at": store.meta("tibia_news_ok_at"), "news": [_news_out(r) for r in rows]}


# ------------------------------------------------------------------ 0.29.0: link público do lootsplit
_SPLIT_TOKEN = re.compile(r"[A-Za-z0-9_-]{8,24}")


def _split_link_guard(kind: str, hunt_id: int, access: dict) -> dict:
    h = _load_hunt(kind, hunt_id)
    in_party = any(store.is_linked(access["key"], p["name"]) for p in h["players"])
    if not (in_party or h.get("uploader_key") == access["key"]):
        raise HTTPException(403, {"message": "Só quem estava na PT pode criar o link.", "hint": FORBIDDEN_HINT})
    return h


def _split_link_create(kind: str, hunt_id: int, access: dict) -> dict:
    _split_link_guard(kind, hunt_id, access)
    link = store.split_link_create(kind, hunt_id, access["key"])
    return {"path": f"/l/{link['token']}", "expires_at": link["expires_at"], "days": store.SPLIT_LINK_DAYS}


def _split_link_revoke(kind: str, hunt_id: int, access: dict) -> dict:
    _split_link_guard(kind, hunt_id, access)
    store.split_link_revoke(kind, hunt_id)
    return {"revoked": True}


@app.post("/api/hunt/{hunt_id}/link")
def split_link_create(hunt_id: int, access: dict = Depends(require_session)):
    """Cria (ou renova) o link público deste lootsplit. Quem tem o endereço vê o resultado, sem conta."""
    return _split_link_create("hunt", hunt_id, access)


@app.delete("/api/hunt/{hunt_id}/link")
def split_link_revoke(hunt_id: int, access: dict = Depends(require_session)):
    return _split_link_revoke("hunt", hunt_id, access)


@app.post("/api/bosses/hunt/{hunt_id}/link")
def boss_split_link_create(hunt_id: int, access: dict = Depends(require_session)):
    """0.33.2: o mesmo link público para o lootsplit de bosses (que tem numeração própria)."""
    return _split_link_create("boss", hunt_id, access)


@app.delete("/api/bosses/hunt/{hunt_id}/link")
def boss_split_link_revoke(hunt_id: int, access: dict = Depends(require_session)):
    return _split_link_revoke("boss", hunt_id, access)


def _split_by_token(token: str) -> tuple[str, dict] | None:
    """(tipo, lootsplit) do link, ou None se não vale mais."""
    target = store.split_link_target(token) if _SPLIT_TOKEN.fullmatch(token) else None
    if target is None:
        return None
    kind, hunt_id = target
    h = store.hunt(hunt_id) if kind == "hunt" else store.boss_hunt(hunt_id)
    return (kind, h) if h is not None else None


def _public_split(kind: str, h: dict) -> dict:
    """Só o que o resultado mostra: nada de código de acesso, quem enviou ou impressão digital."""
    place = store.place(h["place_id"]) if h.get("place_id") else None
    return {"kind": kind, "started_at": h["started_at"], "duration_seconds": h["duration_seconds"], "players_count": h["players_count"],
            "profit_each": h["profit_each"], "profit_each_per_hour": h["profit_each_per_hour"],
            "place": place["name"] if place else None,
            "transfers": [{"payer": t["payer"], "receiver": t["receiver"], "amount": t["amount"], "command": t["command"],
                           "paid": bool(t.get("paid_at"))} for t in h["transfers"]]}


@app.get("/api/public/split/{token}")
def public_split(token: str):
    found = _split_by_token(token)
    if found is None:
        raise HTTPException(404, "Esse link não vale mais (venceu ou foi cancelado). Peça um novo a quem enviou.")
    return _public_split(*found)


@app.get("/l/{token}", include_in_schema=False)
def split_page(token: str):
    """Página do link público: sem conta, sem indexar, com texto de prévia para Discord/WhatsApp."""
    import html as _html
    page = (WEB_DIR / "split.html").read_text(encoding="utf-8")
    found = _split_by_token(token)
    if found is not None:
        kind, h = found
        title = "Lootsplit de bosses" if kind == "boss" else "Lootsplit"
        desc = f"{h['players_count']} jogadores · cada um ficou com {h['profit_each']:,} gp".replace(",", ".")
        page = page.replace("<!--OG-->", f'<meta property="og:title" content="{title} · 4rt3mi5"><meta property="og:description" content="{_html.escape(desc)}"><meta property="og:type" content="website">')
    return Response(page, media_type="text/html", headers={"Cache-Control": "no-store"},
                    status_code=200 if found is not None else 404)


@app.get("/split.js", include_in_schema=False)
def split_script():
    return FileResponse(WEB_DIR / "split.js", media_type="text/javascript", headers={"Cache-Control": "no-cache"})


@app.post("/api/lootsplit")
def lootsplit_upload(body: UploadIn, access: dict = Depends(require_session)):
    """0.23.0: só salva se um personagem do código está na PT (troca sozinho para ele) ou se o dono de um
    personagem da PT autorizou este jogador (fica salvo para o dono, marcado como jogado por outra pessoa)."""
    report = _parse_party(body.raw_text)
    require_uploader(body.nickname, access)
    got = _party_char(report["players"], body.nickname, access)
    if got:
        name, switched = got
        hunt, created, same = _save_party_hunt(report, body.raw_text, name, access["key"])
        return {"created": created, "hunt": _hunts_out([hunt], access)[0], "rewards": grant_rewards(access["key"]),
                "saved_as": name, "switched_from": switched, "same": same}
    grant = _grant_for([p["name"] for p in report["players"]], access, "party")
    if grant is None:
        raise HTTPException(403, {"message": NOT_IN_PARTY_UPLOAD, "hint": NOT_IN_PARTY_HINT})
    link, me = grant
    _in_link_window(link, report["started_at"])
    _spend_link(link)
    hunt, created, same = _save_party_hunt(report, body.raw_text, link["name"], link["owner_key"], via="operator")
    tagged = store.set_tag("hunt", hunt["id"], link["name"], "other", True, me, access["key"])
    if not (created or tagged):
        store.refund_link(link["id"])
    return {"created": created, "hunt": _hunts_out([store.hunt(hunt["id"])], access)[0], "rewards": [],
            "saved_as": link["name"], "for_owner": True, "same": same}


# ------------------------------------------------------------------ 0.20.0: local da hunt, Input Analyser e sessões da PT
PLACE_EDIT_LIMIT = 2  # trocas do local depois de definido; a primeira escolha não conta
PLACE_LOCKED = "Para alterar novamente, entre em contato com o administrador."
INPUT_ONLY_HARDCORE = "O Player Novato não compartilha o Input Analyser. Troque o tipo de player em ⚙️ Configurações."
SESSION_NOT_NOVATO = "O Player Novato não compartilha a sessão. Troque o tipo de player em ⚙️ Configurações."
INPUT_LOCKED = "Esse Input Analyser já foi salvo e não pode ser editado."


class PlaceSet(BaseModel):
    place_id: int = Field(ge=1)


class RawIn(BaseModel):
    raw_text: Annotated[str, Field(min_length=1, max_length=RAW_MAX)]
    confirm: bool = False  # 0.31.2: "tenho certeza" quando o Input Analyser parece baixo demais


class MemberRawIn(RawIn):
    nickname: Name
    for_char: Name | None = None  # 0.23.0: jogador autorizado juntando a sessão pelo dono
    confirm: bool = False  # 0.31.2: "tenho certeza" quando o Input Analyser parece baixo demais


def _change_place(table: str, row_id: int, place_id: int, access: dict) -> dict:
    """Define o local (grátis) ou troca (no máximo 2 vezes; depois só o administrador).
    0.38.1: no lootsplit da party, qualquer um que estava na PT define ou altera (quem informar primeiro já vale
    para todos; ninguém mais precisa informar)."""
    st = store.place_state(table, row_id)
    if st is None:
        raise HTTPException(404, "Não encontrado (talvez tenha sido apagado).")
    in_party = table == "hunts" and any(store.is_linked(access["key"], p["name"])
                                         for p in (store.hunt(row_id) or {}).get("players", []))
    if st["uploader_key"] != access["key"] and not in_party:
        raise HTTPException(403, "Só quem estava na PT pode definir o local da hunt."
                            if table == "hunts" else "Só quem enviou pode definir o local da hunt.")
    place = store.place(place_id)
    if place is None:
        raise HTTPException(404, "Hunt não encontrada.")
    if st["place_id"] != place_id:
        is_change = st["place_id"] is not None
        if is_change and st["place_edits"] >= PLACE_EDIT_LIMIT:
            raise HTTPException(403, PLACE_LOCKED)
        store.update_place(table, row_id, place_id, is_change)
        st = store.place_state(table, row_id)
    return {"place": {"id": place["id"], "name": place["name"]}, "place_edits": st["place_edits"],
            "locked": st["place_edits"] >= PLACE_EDIT_LIMIT}


def _parse_input(raw: str) -> dict:
    try:
        return damage_core.parse_input(raw)
    except ParseError as e:
        raise HTTPException(422, str(e))


LOW_INPUT = "Esse Input Analyser está com valores muito baixos para essa hunt."
LOW_INPUT_HINT = ("Dica: talvez o seu Input Analyser esteja em \"Recent values\". Troque para \"Session values\", "
                  "copie de novo e cole aqui. Se os valores estão corretos, confirme para salvar assim mesmo.")


def _check_low_input(data: dict, duration: int | None, peers: list[int], confirm: bool) -> None:
    """Pergunta antes de salvar (o Input Analyser salvo não se edita) quando o total parece baixo demais."""
    if not confirm and damage_core.looks_low(data, duration, peers):
        raise HTTPException(409, {"message": LOW_INPUT, "hint": LOW_INPUT_HINT, "reason": "low_input"})


def _require_type(access: dict, allowed: tuple, message: str) -> None:
    if store.player_type(access["key"]) not in allowed:
        raise HTTPException(403, message)


def _party_member(hunt_id: int, nickname: str, access: dict) -> tuple[dict, str]:
    """Personagem do código que estava nesse lootsplit (0.23.0: troca sozinho para o personagem certo)."""
    h = _load_hunt("hunt", hunt_id)
    require_uploader(nickname, access)
    got = _party_char(h["players"], nickname, access)
    if got is None:
        raise HTTPException(403, {"message": NOT_IN_PARTY_HUNT, "hint": "Use o personagem que estava na PT."})
    return h, got[0]


NOT_IN_PARTY_HUNT = "Seu personagem não está nesse lootsplit."


@app.post("/api/hunt/{hunt_id}/place")
def hunt_place(hunt_id: int, body: PlaceSet, access: dict = Depends(require_session)):
    out = _change_place("hunts", hunt_id, body.place_id, access)
    _auto_gear_party(hunt_id)  # 0.32.2: quem tem set para esse local já paga o tempo dos imbuements
    return out


@app.post("/api/hunt/{hunt_id}/input")
def hunt_input(hunt_id: int, body: MemberRawIn, access: dict = Depends(require_session)):
    """Input Analyser de um membro da PT (só Player Hardcore). Salvou, não edita."""
    _require_type(access, _sharing_types(), INPUT_ONLY_HARDCORE)
    h, name = _party_member(hunt_id, body.nickname, access)
    data = _parse_input(body.raw_text)
    peers = [i["total"] for i in store.inputs_for("hunt", [hunt_id]).get(hunt_id, []) if i["name"].lower() != name.lower()]
    _check_low_input(data, h.get("duration_seconds"), peers, body.confirm)
    row, created = store.add_input("hunt", hunt_id, name, data, access["key"])
    if not created:
        raise HTTPException(409, INPUT_LOCKED)
    return {"input": _input_view(row), "hunt": _hunt_payload("hunt", hunt_id, access)}


@app.post("/api/hunt/{hunt_id}/session")
def hunt_member_session(hunt_id: int, body: MemberRawIn, access: dict = Depends(require_session)):
    """Hunt Analyser de um membro da PT junto ao lootsplit (Player Comum ou Hardcore).
    0.23.0: o jogador autorizado (for_char) junta pelo dono; vale o tipo de player do dono."""
    try:
        session = parse_solo_session(body.raw_text)
    except ParseError as e:
        raise HTTPException(422, str(e))
    link = None
    if body.for_char:
        h = _load_hunt("hunt", hunt_id)
        require_uploader(body.nickname, access)
        grant = _grant_for([body.for_char], access, "party")
        if grant is None or grant[0]["name_key"] not in {name_key(p["name"]) for p in h["players"]}:
            raise HTTPException(403, NO_GRANT)
        link, me = grant
        if store.player_type(link["owner_key"]) not in _sharing_types():
            raise HTTPException(403, SESSION_NOT_NOVATO)
        name, owner_key, who = link["name"], link["owner_key"], _who("operator", me)
    else:
        _require_type(access, _sharing_types(), SESSION_NOT_NOVATO)
        h, name = _party_member(hunt_id, body.nickname, access)
        owner_key, who = access["key"], None
    ended = h.get("ended_at")
    if ended and not boss_core.overlaps(session.started_at, session.ended_at, h["started_at"], ended):
        raise HTTPException(422, "Essa sessão não é do mesmo horário do lootsplit.")
    if link:
        _spend_link(link)
    _, created = store.add_party_session(hunt_id, name, session.to_dict(), owner_key, who)
    if not created:
        if link:
            store.refund_link(link["id"])
        raise HTTPException(409, "Você já juntou a sua sessão a esse lootsplit." if not link
                            else f"A sessão de {name} já está junto a esse lootsplit.")
    _auto_gear_party(hunt_id)  # 0.32.2: a duração da sessão do membro pode ser a mais exata
    return {"hunt": _hunt_payload("hunt", hunt_id, access)}


# ------------------------------------------------------------------ conquistas e sequência de dias
def _upload_days(key: str) -> set:
    return {ach.local_day(t) for t in store.upload_times(key)}


def grant_rewards(key: str) -> list[dict]:
    """Concede (uma vez só) +7 dias de validade a cada 30 dias seguidos enviando hunts/sessões."""
    out = []
    for rid in ach.streak_rewards(_upload_days(key), store.pause_days(key)):
        r = store.grant_reward(key, rid, ach.STREAK_REWARD_DAYS)
        if r:
            out.append(r)
    return out


def streak_payload(key: str) -> dict:
    info = ach.streak_info(_upload_days(key), frozen=store.pause_days(key))
    current = store.validate_key(key) or {}
    info.update(rewards=store.rewards(key), expires_at=user_expires(current))
    return info


@app.get("/api/streak")
def streak(access: dict = Depends(require_session)):
    """Sequência de dias do código de quem está vendo (cartão do Início)."""
    granted = grant_rewards(access["key"])
    return {**streak_payload(access["key"]), "granted": granted}


log = logging.getLogger("artemis.server")


def _ach_extra(name: str, solo: list[dict]) -> dict:
    """0.35.4: números das conquistas novas. Não depende de quem está vendo (as conquistas são públicas):
    só contagens, nada de valores, nomes de outros jogadores ou itens."""
    owner = store.char_owner(name)
    out = store.ach_counts(name, owner)
    out["goals_met"] = ach.goals_met(solo, out.pop("goals"))
    sessions = store.boss_sessions_for(name)
    kills, loot = store.boss_details([s["id"] for s in sessions])
    s_kills, s_loot = store.solo_details([s["id"] for s in solo if s.get("source", "solo") == "solo"])
    keys = {store.resolve_item(k) for rows in (*loot.values(), *s_loot.values()) for k, _ in rows}
    prices = store.price_info(list(keys), owner or "")
    unit = lambda k: (prices.get(k) or {}).get("unit_price") or 0
    per_boss: dict[str, int] = {}
    rare = 0
    rare_days: list[date] = []  # 0.38.0: 3 raros na mesma semana (conquista secreta)
    rotations: list[tuple] = []
    for s in sessions:
        for b in boss_core.bosses_in(kills[s["id"]]):
            per_boss[b["key"]] = per_boss.get(b["key"], 0) + b["count"]
        resolved = [(store.resolve_item(k), n) for k, n in loot[s["id"]]]
        got = len(boss_core.rare_drops(kills[s["id"]], resolved, True, unit))
        rare += got
        rare_days += [date.fromisoformat(str(s["started_at"])[:10])] * got
        r = rot.identify(kills[s["id"]])
        if r:
            rotations.append((ach.local_day(s["started_at"]), r["name"]))
    for sid, ks in s_kills.items():  # bosses mortos em hunts comuns do Stacker também contam
        for b in boss_core.bosses_in(ks):
            per_boss[b["key"]] = per_boss.get(b["key"], 0) + b["count"]
        rare += len(boss_core.rare_drops(ks, [(store.resolve_item(k), n) for k, n in s_loot[sid]], False, unit))
    boss_hunts = store.boss_hunts_for(name)
    crafts = 0
    for kind, ids in (("hunt", [h["id"] for h in boss_hunts]), ("session", [s["id"] for s in sessions])):
        crafts += sum(len(v["crafts"]) for v in store.vault(kind, ids).values())
    out.update(boss_entries=len(sessions) + len(boss_hunts), boss_kills=sum(per_boss.values()), boss_kinds=len(per_boss),
               rare=rare, rare_week=ach.rare_week(rare_days), crafts=crafts, rotation_weeks=ach.rotation_weeks(rotations),
               boss_days=[ach.local_day(s["started_at"]) for s in sessions] + [ach.local_day(h["started_at"]) for h in boss_hunts])
    first, last = store.xp_first(name), store.xp_latest(name)
    out["levels"] = max(0, level_for_xp(last["xp"]) - level_for_xp(first["xp"])) if first and last else 0
    return out


@app.get("/api/achievements/{name}")
def achievements(name: str, access: dict = Depends(require_session)):
    """Conquistas do personagem (qualquer um pode ver) + a sequência de dias do código de quem está vendo.
    0.38.0: com Prestígio, raridade, data de desbloqueio, missões da semana, temporada, ranking, vitrine e troféus."""
    granted = grant_rewards(access["key"])
    data = _ach_refresh(name)
    return {**_ach_view(name, data, access), "streak": streak_payload(access["key"]), "granted": granted}


# ------------------------------------------------------------------ 0.38.0: 🏆 Conquistas 2.0
ACH_LEGACY_DAYS = 7          # quem já tinha dados antes da 0.38.0: o que já estava desbloqueado não vale pontos de temporada
ACH_LONG_SECONDS = 600       # missão e ranking só contam envios de 10 minutos ou mais (contra envio picado)
ACH_RARITY_TTL = 3600
_ACH_RARITY: dict = {"at": 0.0, "counts": {}, "total": 0}
ACH_BY_ID = {d[0]: d for d in ach.DEFINITIONS}


def _brt_today() -> date:
    return datetime.now(BRT).date()


def _day(iso) -> date:
    """Dia do envio como o jogo mostra (o horário do Hunt Analyser não tem fuso)."""
    return date.fromisoformat(str(iso)[:10])


def _ach_activity(name: str) -> list[dict]:
    """Tudo que o personagem enviou, como lançamentos simples: dia, segundos, XP, hunt, tipo, criaturas e bosses mortos.
    Sessões jogadas por outra pessoa ficam de fora (o ranking é de quem jogou)."""
    out: list[dict] = []
    solo = [s for s in store.solo_for_player(name) if not s.get("other_player")]
    s_kills, _ = store.solo_details([s["id"] for s in solo])
    for s in solo:
        ks = s_kills.get(s["id"], [])
        out.append({"day": _day(s["started_at"]), "at": str(s["started_at"]), "secs": int(s["duration_seconds"] or 0),
                    "xp": int(s["xp"] or 0), "place": s.get("place_id"), "kind": "solo",
                    "kills": {str(k).lower() for k, _ in ks}, "boss": sum(b["count"] for b in boss_core.bosses_in(ks))})
    for h in store.hunts_for_player(name):
        out.append({"day": _day(h["started_at"]), "at": str(h["started_at"]), "secs": int(h.get("duration_seconds") or 0),
                    "xp": 0, "place": h.get("place_id"), "kind": "party", "kills": set(), "boss": 0})
    bsess = [s for s in store.boss_sessions_for(name) if not s.get("other_player")]
    b_kills, _ = store.boss_details([s["id"] for s in bsess])
    linked = set()
    for s in bsess:
        ks = b_kills.get(s["id"], [])
        if s.get("boss_hunt_id"):
            linked.add(s["boss_hunt_id"])
        out.append({"day": _day(s["started_at"]), "at": str(s["started_at"]), "secs": int(s["duration_seconds"] or 0),
                    "xp": int(s["xp"] or 0), "place": None, "kind": "boss",
                    "kills": {str(k).lower() for k, _ in ks}, "boss": sum(b["count"] for b in boss_core.bosses_in(ks))})
    for h in store.boss_hunts_for(name):  # lootsplit de boss sem a sessão do personagem também é um envio
        if h["id"] not in linked:
            out.append({"day": _day(h["started_at"]), "at": str(h["started_at"]), "secs": int(h.get("duration_seconds") or 0),
                        "xp": 0, "place": None, "kind": "boss", "kills": set(), "boss": 0})
    return out


def _game_at(stats: list[dict], field: str, day: date, before: bool = False):
    """Último valor do Tibia (level ou pontos de achievement) até `day` (ou antes de `day`)."""
    val = None
    for st in stats:
        d = date.fromisoformat(st["day"])
        if (d < day if before else d <= day) and st.get(field) is not None:
            val = st[field]
    return val


def _game_gain(stats: list[dict], field: str, start: date, end: date) -> int:
    """Quanto o valor do Tibia subiu entre `start` e `end` (a base é o último antes de `start` ou o 1º do período)."""
    base = _game_at(stats, field, start, before=True)
    if base is None:
        inside = [st[field] for st in stats if st.get(field) is not None and start <= date.fromisoformat(st["day"]) <= end]
        base = inside[0] if inside else None
    last = _game_at(stats, field, end)
    return max(0, last - base) if base is not None and last is not None else 0


def _singular(name: str) -> str:
    """O Hunt Analyser escreve o plural ("dragon lords"): compara pelo singular."""
    n = " ".join(str(name).lower().split())
    return n[:-2] if n.endswith("es") and not n.endswith("ses") else n[:-1] if n.endswith("s") else n


def _boosted_hit(acts: list[dict], boosted: dict, field: str) -> int:
    """Lançamentos que mataram a criatura (ou o boss) boosted do próprio dia."""
    n = 0
    for a in acts:
        b = (boosted.get(a["day"].isoformat()) or {}).get(field)
        if b and _singular(b) in {_singular(k) for k in a["kills"]}:
            n += 1
    return n


def _mission_value(kind: str, acts: list[dict], name: str, stats: list[dict], boosted: dict, start: date, end: date) -> int:
    long = [a for a in acts if start <= a["day"] <= end and a["secs"] >= ACH_LONG_SECONDS]  # envio picado não conta
    if kind == "uploads":
        return len(long)
    if kind == "days":
        return len({a["day"] for a in long})
    if kind == "party":
        return sum(1 for a in long if a["kind"] == "party")
    if kind == "boss":
        return sum(a["boss"] for a in long)
    if kind == "xph":
        return max((_per_hour(a["xp"], a["secs"]) for a in long if a["xp"]), default=0)
    if kind == "places":
        return len({a["place"] for a in long if a["place"]})
    if kind == "boosted":
        return min(1, _boosted_hit(long, boosted, "creature"))
    if kind == "levels":
        return _game_gain(stats, "level", start, end)
    if kind == "tibia_ach":
        return _game_gain(stats, "ach_points", start, end)
    if kind == "pay":
        return store.payments_marked(name, start.isoformat(), end.isoformat())
    return 0


def _mission_history(acts: list[dict], name: str, stats: list[dict], boosted: dict, monday: date) -> dict:
    """Médias das 4 semanas anteriores: base das metas da semana."""
    weeks = [(monday - timedelta(days=7 * i), monday - timedelta(days=7 * i - 6)) for i in range(1, 5)]
    avg = lambda kind: sum(_mission_value(kind, acts, name, stats, boosted, a, b) for a, b in weeks) / 4  # noqa: E731
    long = [a for a in acts if weeks[-1][0] <= a["day"] < monday and a["secs"] >= ACH_LONG_SECONDS and a["xp"]]
    has_game = any(st.get("level") or st.get("ach_points") is not None for st in stats)
    return {"uploads": avg("uploads"), "days": avg("days"), "party": avg("party"), "boss": avg("boss"),
            "places": avg("places"), "pay": avg("pay"),
            "xph": (sum(_per_hour(a["xp"], a["secs"]) for a in long) / len(long)) if len(long) >= 3 else 0,
            "has_game": has_game, "levels": avg("levels") if has_game else 0, "tibia_ach": avg("tibia_ach") if has_game else 0,
            "boosted_ok": any(d >= (monday - timedelta(days=7)).isoformat() for d in boosted)}


def _missions(name: str, acts: list[dict], stats: list[dict], boosted: dict, today: date, persist: bool = True) -> dict:
    """As 5 missões da semana: criadas uma vez (fixas a semana toda), com o progresso de agora.
    A semana anterior também é conferida (a hunt de domingo à noite enviada na segunda ainda vale para ela).
    `persist=False` (personagem não verificado): só calcula, não grava nada."""
    monday = ach.week_of(today)
    week = monday.isoformat()
    now = datetime.now(BRT).isoformat(timespec="seconds")  # dia da missão no horário de Brasília (temporada certa)
    if persist:
        prev = (monday - timedelta(days=7)).isoformat()
        for r in store.missions_of(name, prev):
            if not r["done_at"]:
                v = _mission_value(r["kind"], acts, name, stats, boosted, monday - timedelta(days=7), monday - timedelta(days=1))
                if v != r["progress"] or v >= r["target"]:
                    store.mission_progress(name, prev, r["slot"], v, now if v >= r["target"] else None)
    rows = store.missions_of(name, week) if persist else []
    if not rows:
        plan = ach.plan_missions(_mission_history(acts, name, stats, boosted, monday), f"{name_key(name)}|{week}")
        if persist:
            store.missions_plan(name, week, plan)
            rows = store.missions_of(name, week)
        else:
            rows = [{"slot": i, "kind": m["kind"], "target": m["target"], "progress": 0, "done_at": None} for i, m in enumerate(plan)]
    items = []
    for r in rows:
        v = _mission_value(r["kind"], acts, name, stats, boosted, monday, monday + timedelta(days=6))
        done = r["done_at"] or (now if v >= r["target"] else None)
        if persist and (v != r["progress"] or done != r["done_at"]):
            store.mission_progress(name, week, r["slot"], v, done)
        emoji, text, source = ach.mission_text(r["kind"], r["target"])
        items.append({"slot": r["slot"], "kind": r["kind"], "emoji": emoji, "text": text, "source": source,
                      "target": r["target"], "progress": min(v, r["target"]), "done": bool(done),
                      "pct": min(100, round(v * 100 / r["target"])) if r["target"] else 100})
    n = sum(1 for m in items if m["done"])
    return {"week": week, "ends": (monday + timedelta(days=6)).isoformat(), "items": items, "done": n,
            "perfect": n == len(items) == ach.MISSIONS_PER_WEEK,
            "points": n * ach.MISSION_POINTS + (ach.PERFECT_WEEK_BONUS if n == ach.MISSIONS_PER_WEEK else 0)}


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _season_points(name: str, season: str, unlocks: dict, stats: list[dict]) -> dict:
    start, end = ach.season_range(season)
    # 🎮 No jogo é estado (level, pontos que o personagem já tem): na temporada vale só o que subiu nela (abaixo)
    a_pts = sum(ach.points_of(ACH_BY_ID[i][7], ACH_BY_ID[i][8]) for i, u in unlocks.items()
                if i in ACH_BY_ID and ACH_BY_ID[i][8] != "game" and u["season"] == season and not u["legacy"])
    lo, hi = start.isoformat(), end.isoformat()
    done = store.missions_done(name)
    inside = [m for m in done if lo <= m["done_at"][:10] <= hi]
    weeks: dict[str, list] = {}
    for m in done:
        weeks.setdefault(m["week"], []).append(m["done_at"][:10])
    # semana impecável: vale na temporada do dia em que a 5ª missão foi cumprida
    perfect = sum(1 for ds in weeks.values() if len(ds) >= ach.MISSIONS_PER_WEEK and lo <= max(ds) <= hi)
    m_pts = len(inside) * ach.MISSION_POINTS + perfect * ach.PERFECT_WEEK_BONUS
    g_lv = min(ach.GAME_LEVEL_CAP, _game_gain(stats, "level", start, end) * ach.GAME_LEVEL_POINTS)
    g_ap = min(ach.GAME_ACH_CAP, _game_gain(stats, "ach_points", start, end) * ach.GAME_ACH_POINTS)
    return {"achievements": a_pts, "missions": m_pts, "game": g_lv + g_ap, "total": a_pts + m_pts + g_lv + g_ap,
            "levels": _game_gain(stats, "level", start, end), "tibia_ach": _game_gain(stats, "ach_points", start, end)}


def _ach_values(name: str, acts: list[dict], stats: list[dict], boosted: dict) -> dict:
    """Números das conquistas 0.38.0 (🎮 no jogo, missões, convites, pódio e secretas)."""
    out: dict = {}
    lv = _game_at(stats, "level", date.max)
    if lv is None:
        lv = (store.char_info_any(name) or {}).get("level")
    if lv:
        out["game_level"] = lv
    aps = [st["ach_points"] for st in stats if st.get("ach_points") is not None]
    if aps:
        out["tibia_ach"], out["tibia_ach_gain"] = aps[-1], max(0, aps[-1] - aps[0])
    vals = (store.rank_player(name) or {}).get("values") or {}
    out["charm"] = int(vals.get("charmpoints") or 0)
    out["bosspts"] = int(vals.get("bosspoints") or 0)
    done = store.missions_done(name)
    out["missions"] = len(done)
    weeks: dict[str, int] = {}
    for m in done:
        weeks[m["week"]] = weeks.get(m["week"], 0) + 1
    out["perfect_weeks"] = sum(1 for n in weeks.values() if n >= ach.MISSIONS_PER_WEEK)
    owner = store.char_owner(name)
    acc = store.account_for_key(owner) if owner else None
    out["recruits"] = store.recruits(acc["id"])[1] if acc else 0
    out["podiums"] = 0 if store.ach_is_banned(name) else sum(1 for t in store.trophies_of(name) if t["scope"] == "world" and t["pos"] <= 3)
    out["boost_hunt"] = min(1, _boosted_hit(acts, boosted, "creature"))
    out["boost_boss"] = min(1, _boosted_hit(acts, boosted, "boss"))
    out["night_owl"] = ach.night_owl([{"started_at": a["at"]} for a in acts if a["kind"] in ("solo", "boss")])
    out["comeback"] = ach.comeback({a["day"] for a in acts})
    return out


def _ach_refresh(name: str) -> dict:
    """Avalia as conquistas, guarda os desbloqueios novos (com data), atualiza as missões e a pontuação da temporada.
    Serve a tela e o cálculo noturno. Nada aqui depende de quem está vendo (as conquistas são públicas)."""
    today = _brt_today()
    season = ach.season_of(today)
    owner = store.char_owner(name)
    persist = bool(owner)  # só personagem verificado grava desbloqueios, missões e pontuação
    sessions, _ = _enriched_sessions(name, {"key": owner or ""}, "solo")
    # justo para o ranking: sessão jogada por outra pessoa e envio de menos de 10 minutos não contam nas conquistas
    sessions = [x for x in sessions if not x.get("other_player") and int(x.get("duration_seconds") or 0) >= ACH_LONG_SECONDS]
    hunts = store.hunts_for_player(name)
    acts = _ach_activity(name)
    stats = store.game_stats(name)
    boosted = store.boosted_days()
    try:
        extra = _ach_extra(name, sessions)
    except Exception:  # noqa: BLE001 — conquista nova com problema não pode derrubar a tela inteira
        log.exception("conquistas extras de %s", name)
        extra = {}
    try:
        missions = _missions(name, acts, stats, boosted, today, persist)
        extra.update(_ach_values(name, acts, stats, boosted))
    except Exception:  # noqa: BLE001
        log.exception("missões e conquistas 0.38.0 de %s", name)
        missions = {"week": ach.week_of(today).isoformat(), "items": [], "done": 0, "perfect": False, "points": 0,
                    "ends": (ach.week_of(today) + timedelta(days=6)).isoformat()}
    items = ach.evaluate(name, sessions, hunts, store.sold_count(name), store.pause_days(owner or ""), extra)
    unlocks = store.ach_unlocks_of(name) if persist else {}
    for a in items:  # conquista ganha não volta a trancar (level que caiu, saiu do highscore, saiu da VIP List...)
        if a["id"] in unlocks and not a["unlocked"]:
            a.update(unlocked=True, value=a["target"], pct=100)
    fresh = [a["id"] for a in items if a["unlocked"] and a["id"] not in unlocks] if persist else []
    if fresh:
        # quem já tinha histórico antes do sistema novo: o que já estava feito conta no Prestígio, não na temporada
        legacy = not unlocks and any(a["day"] < today - timedelta(days=ACH_LEGACY_DAYS) for a in acts)
        store.ach_unlock_add(name, fresh, _iso_now(), season, legacy)
        unlocks = store.ach_unlocks_of(name)
    pts = _season_points(name, season, unlocks, stats)
    prestige = sum(a["points"] for a in items if a["unlocked"])
    info = store.char_info_any(name)
    if persist and acts:  # ranking: só personagem verificado que já enviou algo
        store.ach_score_save(season, name, info, pts["total"], prestige, sum(a["unlocked"] for a in items), pts)
    return {"items": items, "unlocks": unlocks, "missions": missions, "season": season, "points": pts,
            "prestige": prestige, "info": info, "fresh": fresh, "verified": persist}


def _ach_rarity() -> tuple[dict, int]:
    now = time.time()
    if now - _ACH_RARITY["at"] > ACH_RARITY_TTL:
        counts, total = store.ach_rarity()
        _ACH_RARITY.update(at=now, counts=counts, total=total)
    return _ACH_RARITY["counts"], _ACH_RARITY["total"]


def _ach_rank_pos(season: str, name: str) -> dict:
    rows = store.ach_scores(season)
    nk = name_key(name)
    me = next((i for i, r in enumerate(rows) if r["name_key"] == nk), None)
    if me is None:
        return {"pos": None, "players": len(rows), "pos_world": None, "players_world": 0, "next_gap": None}
    world = rows[me]["world"]
    same = [r for r in rows if world and r["world"] == world]
    pw = next((i for i, r in enumerate(same) if r["name_key"] == nk), None)
    return {"pos": me + 1, "players": len(rows), "pos_world": pw + 1 if pw is not None else None, "players_world": len(same),
            "world": world, "next_gap": (rows[me - 1]["points"] - rows[me]["points"] + 1) if me > 0 else None,
            "next_name": rows[me - 1]["name"] if me > 0 else None}


def _ach_titles(name: str, items: list[dict], trophies: list[dict]) -> list[str]:
    """Títulos que o personagem pode escolher: o nível mais alto de cada conquista, ligas de temporadas passadas e troféus."""
    best: dict[str, dict] = {}
    order = {None: 0, "bronze": 1, "prata": 2, "ouro": 3, "diamante": 4}
    for a in items:
        if a["unlocked"] and order[a["tier"]] >= order[(best.get(a["chain"]) or {}).get("tier")]:
            best[a["chain"]] = a
    titles = [f"{a['emoji']} {a['title']}" + (f" {TIER_ICON[a['tier']]}" if a["tier"] else "") for a in best.values()]
    for s in store.ach_seasons():
        row = store.ach_score_of(s, name)
        if row and s != ach.season_of(_brt_today()):
            lg = ach.league_of(row["points"])
            if lg["key"] != "bronze":
                titles.append(f"{lg['emoji']} {lg['label']} {s}")
    for t in trophies:
        where = t["world"] or "4rt3mi5"
        titles.append(f"🏆 {t['pos']}º de {where} {t['season']}")
    return titles


TIER_ICON = {"bronze": "🥉", "prata": "🥈", "ouro": "🥇", "diamante": "💎"}


def _ach_rewards(name: str, trophies: list[dict]) -> list[str]:
    """Temas extras do card de compartilhar: 💎 Diamante (alguma temporada na liga Diamante ou acima) e
    🐉 Lenda (liga Lenda ou um pódio de temporada)."""
    best = max((store.ach_score_of(s, name) or {"points": 0})["points"] for s in store.ach_seasons()) if store.ach_seasons() else 0
    out = []
    if best >= ach.LEAGUES[1][3]:
        out.append("diamante")
    if best >= ach.LEAGUES[0][3] or trophies:
        out.append("lenda")
    return out


def _ach_view(name: str, data: dict, access: dict) -> dict:
    counts, total = _ach_rarity()
    firsts = store.ach_first_unlockers([a["id"] for a in data["items"]])
    nk = name_key(name)
    out_items = []
    for n, a in enumerate(data["items"]):
        u = data["unlocks"].get(a["id"])
        it = {**a, "unlocked_at": u["unlocked_at"] if u and not u["legacy"] else None, "legacy": bool(u and u["legacy"]),
              "rarity": min(100.0, round(counts.get(a["id"], 0) * 100 / total, 1)) if total else None, "first": firsts.get(a["id"]) == nk}
        if a["secret"] and not a["unlocked"]:  # secreta: só aparece depois de desbloqueada (nem o id vai junto)
            it.update(id=f"secret_{n}", chain=f"secret_{n}", emoji="❓", title="Conquista secreta",
                      description="Continue jogando para descobrir.", value=0, pct=0, rarity=None)
        out_items.append(it)
    banned = store.ach_is_banned(name)
    trophies = [] if banned else store.trophies_of(name)
    season = data["season"]
    start, end = ach.season_range(season)
    owner = store.is_linked(access["key"], name)
    show = store.showcase_get(name)
    hidden = store.ach_hidden(name)
    private = (hidden or banned) and not owner  # quem saiu do ranking: os outros não veem pontos, liga nem posição
    pts = data["points"] if not private else {"achievements": 0, "missions": 0, "game": 0, "total": 0, "levels": 0, "tibia_ach": 0}
    pos = _ach_rank_pos(season, name) if not private else {"pos": None, "players": 0, "pos_world": None, "players_world": 0, "next_gap": None}
    return {"name": name, "achievements": out_items, "unlocked": sum(a["unlocked"] for a in data["items"]),
            "total": len(data["items"]), "prestige": data["prestige"], "fresh": data["fresh"] if owner else [],
            "season": {"id": season, "start": start.isoformat(), "end": end.isoformat(), "days_left": (end - _brt_today()).days,
                       "points": pts["total"], "breakdown": pts, "league": ach.league_of(pts["total"]), **pos},
            "missions": data["missions"], "showcase": show, "trophies": trophies, "owner": owner, "verified": data["verified"],
            "hidden": hidden if owner else False, "banned": banned if owner else False,
            "titles": _ach_titles(name, data["items"], trophies) if owner else [],
            "private": private,
            "rewards": _ach_rewards(name, trophies),
            "info": {k: data["info"].get(k) for k in ("world", "vocation", "level")}}


class AchShowcaseIn(BaseModel):
    ids: Annotated[list[str], Field(max_length=3)] = []
    title: Annotated[str | None, Field(max_length=80)] = None


class AchVisibilityIn(BaseModel):
    hidden: bool


@app.post("/api/achievements/{name}/showcase")
def ach_showcase(name: str, body: AchShowcaseIn, access: dict = Depends(require_session)):
    """Vitrine: até 3 conquistas desbloqueadas e um título (dos que o personagem já ganhou). Só o dono escolhe."""
    require_owner(name, access)
    unlocked = set(store.ach_unlocks_of(name))
    ids = list(dict.fromkeys(i for i in body.ids if i in unlocked))
    if len(ids) != len(set(body.ids)):
        raise HTTPException(422, "Escolha só conquistas que você já desbloqueou.")
    title = body.title or None
    if title:
        data = _ach_refresh(name)
        if title not in _ach_titles(name, data["items"], [] if store.ach_is_banned(name) else store.trophies_of(name)):
            raise HTTPException(422, "Esse título ainda não é seu.")
    store.showcase_set(name, ids, title)
    return store.showcase_get(name)


@app.post("/api/achievements/{name}/visibility")
def ach_visibility(name: str, body: AchVisibilityIn, access: dict = Depends(require_session)):
    """Sair (ou voltar) do ranking das conquistas. As conquistas continuam no perfil; só o ranking deixa de mostrar."""
    require_owner(name, access)
    store.ach_optout_set(name, body.hidden)
    return {"hidden": store.ach_hidden(name)}


ACH_RANK_SCOPES = ("geral", "mundo", "amigos", "parties")
ACH_RANK_LIMIT = 100


def _ach_row(r: dict, pos: int, before: dict, field: int | None = 0) -> dict:
    prev = before.get(r["name_key"]) if field is not None else None
    old = prev[field] if prev else None
    lg = ach.league_of(r["points"])
    return {"pos": pos, "name": r["name"], "world": r["world"], "vocation": r["vocation"], "level": r["level"],
            "points": r["points"], "prestige": r["prestige"], "unlocked": r["unlocked"], "league": lg["key"],
            "league_emoji": lg["emoji"], "title": r.get("title"),
            "showcase": [ACH_BY_ID[i][1] for i in r.get("showcase") or [] if i in ACH_BY_ID],
            "trend": (old - pos) if old else None}


@app.get("/api/achievements-ranking")
def ach_ranking(scope: str = "geral", season: str = "", nick: str = "", access: dict = Depends(require_session)):
    """🏆 Ranking das conquistas da temporada: geral, do mundo, dos amigos (VIP List) e das parties registradas.
    Só pontos e contagens (nunca valores em gp). Quem saiu do ranking ou foi barrado não aparece."""
    scope = scope if scope in ACH_RANK_SCOPES else "geral"
    current = ach.season_of(_brt_today())
    seasons = sorted(set(store.ach_seasons()) | {current}, reverse=True)
    season = season if season in seasons else current
    rows = store.ach_scores(season)
    before = store.ach_rank_before(season, _brt_today().isoformat())
    me_nk = name_key(nick) if nick and store.is_linked(access["key"], nick) else ""
    world = (store.char_info_any(nick) or {}).get("world") if me_nk else None
    my_chars = {name_key(c["name"]) for c in store.key_chars(access["key"])}
    if scope == "parties":
        mine = {r["name_key"] for r in rows}
        by = {r["name_key"]: r for r in rows}
        teams = []
        for p in store.parties_all():
            members = [m for m in p["members"] if m["role"] == "main"]
            scored = [by[name_key(m["name"])] for m in members if name_key(m["name"]) in mine]
            if len(scored) < 2:
                continue
            top = max(scored, key=lambda r: r["points"])
            mine_team = any(name_key(m["name"]) in my_chars for m in p["members"])
            teams.append({"name": p["name"], "members": len(members), "scored": len(scored),
                          "points": sum(r["points"] for r in scored), "top": top["name"], "mine": mine_team})
        teams.sort(key=lambda t: (-t["points"], t["name"].lower()))
        for i, t in enumerate(teams):
            t["pos"] = i + 1
            if not t["mine"]:  # party é privada: a dos outros aparece sem nome e sem quem joga nela
                t["name"], t["top"] = None, None
        return {"scope": scope, "season": season, "seasons": seasons, "teams": teams[:ACH_RANK_LIMIT]}
    if scope == "mundo":
        rows = [r for r in rows if world and r["world"] == world]
    elif scope == "amigos":
        friends = {name_key(c["name"]) for c in store.key_chars(access["key"])}
        friends |= {v["target_nk"] for v in store.vip_list_owner(access["key"])}
        rows = [r for r in rows if r["name_key"] in friends]
    field = 1 if scope == "mundo" else 0 if scope == "geral" else None  # em Amigos a posição de ontem não se compara
    out = [_ach_row(r, i + 1, before, field) for i, r in enumerate(rows)]
    me = next((x for x, r in zip(out, rows) if r["name_key"] == me_nk), None)
    return {"scope": scope, "season": season, "seasons": seasons, "world": world, "total": len(out),
            "rows": out[:ACH_RANK_LIMIT], "me": me, "hidden": store.ach_hidden(nick) if me_nk else False}


@app.get("/api/invite")
def invite_get(acc: dict = Depends(require_account)):
    """Link de convite da conta e quantos amigos já vieram por ele (o Recrutador conta quem já enviou algo)."""
    joined, active = store.recruits(acc["id"])
    return {"code": store.invite_code(acc["id"]), "joined": joined, "active": active}


def _ach_nightly() -> dict:
    """Todo dia depois da varredura (09h): guarda o boost do dia, os números do Tibia de cada personagem verificado,
    recalcula as conquistas (ranking pronto), guarda as posições e entrega os troféus da temporada que acabou."""
    import gc
    today = _brt_today()
    try:
        b = tibiaboosted.fetch_boosted()
        if b:
            store.boosted_save(today.isoformat(), b.get("creature"), b.get("boss"))
    except Exception:  # noqa: BLE001 — sem boost hoje, segue
        pass
    names = [n for n in store.verified_chars() if not store.ach_is_banned(n)]
    done = errors = streak = 0
    for n in names:
        if streak < 5:  # TibiaData fora do ar: depois de 5 erros seguidos, só recalcula com o que já tem
            try:
                ch = fetch_character(n)
                if ch is not None:
                    store.game_stats_add(ch.name, today.isoformat(), ch.level or None, ch.achievement_points)
                    store.save_char_info(ch.name, ch.vocation, ch.level, ch.world)
                streak = 0
                time.sleep(0.3)
            except Exception:  # noqa: BLE001 — tenta de novo amanhã
                errors += 1
                streak += 1
        try:
            _ach_refresh(n)
            done += 1
        except Exception:  # noqa: BLE001
            log.exception("conquistas (noite) de %s", n)
        gc.collect()
    season = ach.season_of(today)
    rows = store.ach_scores(season)
    worlds: dict[str, int] = {}
    hist = []
    for i, r in enumerate(rows):
        worlds[r["world"] or ""] = worlds.get(r["world"] or "", 0) + 1
        hist.append((r["name_key"], i + 1, worlds[r["world"] or ""]))
    store.ach_rank_hist_save(today.isoformat(), season, hist)
    awarded = _ach_award(ach.previous_season(season))
    _ACH_RARITY["at"] = 0.0
    return {"chars": done, "errors": errors, "awarded": awarded}


def _ach_award(season: str) -> int:
    """Troféus da temporada que acabou: 3 primeiros do 4rt3mi5 e 3 primeiros de cada mundo (só uma vez)."""
    if store.trophies_awarded(season):
        return 0
    rows = [r for r in store.ach_scores(season) if r["points"] > 0]
    if not rows:
        return 0
    out = [(season, "geral", "", i + 1, r["name_key"], r["name"], r["points"]) for i, r in enumerate(rows[:3])]
    by_world: dict[str, list] = {}
    for r in rows:
        if r["world"]:
            by_world.setdefault(r["world"], []).append(r)
    for w, rs in by_world.items():
        out += [(season, "world", w, i + 1, r["name_key"], r["name"], r["points"]) for i, r in enumerate(rs[:3])]
    store.trophies_add(out)
    return len(out)


@app.get("/api/vocations")
def vocations(names: str = "", _: dict = Depends(require_session)):
    """Vocação de até 20 personagens (para colorir a PT). Usa o cache; consulta o TibiaData só os que faltam."""
    wanted = [" ".join(n.split()) for n in names.split(",") if n.strip()][:20]
    wanted = [n for n in wanted if _VALID_NAME.fullmatch(n)]
    known = store.char_infos(wanted)
    out, fetched = {}, 0
    for n in wanted:
        info = known.get(name_key(n))
        if info is None and fetched < 10:
            fetched += 1
            try:
                ch = lookup_character(n)
            except HTTPException:
                ch = None
            info = {"vocation": ch.vocation, "level": ch.level} if ch else None
        out[n] = info["vocation"] if info else None
    return out


# ------------------------------------------------------------------ hunt session stacker
def _totals(sessions: list[dict]) -> dict:
    keys = ("raw_xp", "xp", "supplies", "balance", "damage", "healing", "duration_seconds")
    t = {k: sum(s[k] for s in sessions) for k in keys}
    hours = t["duration_seconds"] / 3600
    for k in ("raw_xp", "xp", "balance", "damage", "healing"):
        t[f"{k}_per_hour"] = round(t[k] / hours) if hours else 0
    t["sessions"] = len(sessions)
    return t


PERIOD_DAYS = (7, 15, 30, 90, 180, 365)  # semana, quinzena, mês, 3 meses, 6 meses, 1 ano


def _sum_counts(pairs) -> list[dict]:
    acc: dict[str, int] = {}
    for k, n in pairs:
        acc[k] = acc.get(k, 0) + n
    return [{"key": k, "count": n} for k, n in sorted(acc.items(), key=lambda kv: -kv[1])]


MIN_RECORD_SECONDS = 600  # recordes "por hora" ignoram sessões com menos de 10 minutos



def _per_hour(value: int, seconds: int) -> int:
    return round(value * 3600 / seconds) if seconds else 0


def _records(sessions: list[dict]) -> list[dict]:
    sessions = [s for s in sessions if not s.get("other_player")]  # 0.23.0: recorde é de quem jogou no próprio
    longs = [s for s in sessions if s["duration_seconds"] >= MIN_RECORD_SECONDS]
    defs = [
        ("Maior XP/h", longs, lambda s: _per_hour(s["xp"], s["duration_seconds"]), "XP/h"),
        ("Mais XP numa sessão", sessions, lambda s: s["xp"], "XP"),
        ("Maior balance/h", longs, lambda s: _per_hour(s["balance"], s["duration_seconds"]), "gp/h"),
        ("Maior lucro líquido/h", longs, lambda s: _per_hour(s["net_profit"], s["duration_seconds"]), "gp/h"),
        ("Maior loot numa sessão", sessions, lambda s: s["loot_value"], "gp"),
        ("Sessão mais longa", sessions, lambda s: s["duration_seconds"], "tempo"),
    ]
    out = []
    for label, pool, f, unit in defs:
        if pool:
            best = max(pool, key=f)
            out.append({"label": label, "value": f(best), "unit": unit, "session_id": best["id"],
                        "started_at": best["started_at"], "place": (best.get("place") or {}).get("name")})
    return out


_exp_cache: dict[str, tuple[float, tuple[int, int] | None]] = {}


def current_experience(ch, sessions: list[dict]) -> tuple[int, str]:
    """XP atual do personagem e a origem ("highscore" ou "level").

    Usa o highscore de experiência do mundo (top 1000, atualizado ~1x/dia) e soma
    o XP das sessões enviadas depois da atualização. Fora do top 1000, parte do
    início do level atual (tabela oficial de experiência).
    """
    level = ch.level
    k = name_key(ch.name)
    hit = _exp_cache.get(k)
    if hit and time.monotonic() - hit[0] < 1800:
        hs = hit[1]
    else:
        hs = fetch_experience(ch.name, ch.world, level) if ch.world else None
        _exp_cache[k] = (time.monotonic(), hs)
    floor, ceil = xp_at(level), xp_at(level + 1) - 1
    if not hs:
        return floor, "level"
    xp, age_min = hs
    since = (datetime.now() - timedelta(minutes=age_min)).isoformat()
    xp += sum(s["xp"] for s in sessions if (s.get("ended_at") or s["started_at"]) >= since)
    if level_for_xp(xp) < level:  # highscore antigo demais: o level do site é mais novo
        return floor, "level"
    return min(max(xp, floor), ceil), "highscore"


def _forecast(name: str, sessions: list[dict]) -> dict | None:
    try:
        ch = lookup_character(name)
    except HTTPException:
        ch = None
    if not ch:
        return None
    level = ch.level
    cur, source = current_experience(ch, sessions)
    week_ago = (datetime.now() - timedelta(days=7)).isoformat()
    xp_week = sum(s["xp"] for s in sessions if s["started_at"] >= week_ago)
    secs = sum(s["duration_seconds"] for s in sessions)
    xp_h = _per_hour(sum(s["xp"] for s in sessions), secs)
    per_day = xp_week / 7
    lvl_size = xp_to_next_level(level)
    pct = round((cur - xp_at(level)) * 100 / lvl_size, 1) if lvl_size else 0

    def row(target: int) -> dict:
        need = max(0, xp_at(target) - cur)
        return {"level": target, "total_xp": xp_at(target), "xp_left": need,
                "days": round(need / per_day, 1) if per_day else None,
                "hours": round(need / xp_h, 1) if xp_h else None}

    targets = [level + i for i in range(1, 6)]
    for step in (50, 100):
        m = (level // step + 1) * step
        if m not in targets:
            targets.append(m)
    table = [row(t) for t in sorted(targets)]
    nxt = table[0]
    mark = (level // 50 + 1) * 50
    mrow = next(r for r in table if r["level"] == mark)
    return {
        "level": level, "xp_now": cur, "xp_source": source, "level_pct": pct,
        "xp_per_day": round(per_day), "xp_per_hour": xp_h,
        "next_level": level + 1, "xp_next_level": nxt["xp_left"],
        "days_next_level": nxt["days"], "hours_next_level": nxt["hours"],
        "mark": mark, "xp_mark": mrow["xp_left"], "days_mark": mrow["days"],
        "table": table,
    }


def _goals(name: str, sessions: list[dict]) -> list[dict]:
    now = datetime.now()
    today = now.date().isoformat()
    week_start = (now - timedelta(days=now.weekday())).date().isoformat()  # segunda-feira
    pools = {"day": [s for s in sessions if s["started_at"][:10] == today],
             "week": [s for s in sessions if s["started_at"][:10] >= week_start]}
    out = []
    for g in store.goals(name):
        done = sum(s["xp"] if g["metric"] == "xp" else s["loot_value"] for s in pools[g["period"]])
        out.append({**g, "done": done, "pct": min(100, round(done * 100 / g["target"])) if g["target"] else 0})
    order = {("day", "xp"): 0, ("day", "loot"): 1, ("week", "xp"): 2, ("week", "loot"): 3}
    return sorted(out, key=lambda g: order[(g["period"], g["metric"])])


def _sell_list(name: str, sessions: list[dict], prices: dict) -> list[dict]:
    watch = store.sell_watch(name)
    acc: dict[str, int] = {}
    for s in sessions:
        for it in s["loot"]:
            since = (watch.get(it["key"]) or {}).get("since")
            if since is None or s["started_at"] > since:
                acc[it["key"]] = acc.get(it["key"], 0) + it["count"]
    out = []
    for key, count in acc.items():
        p = prices[key]
        if p.get("source") == "moeda":
            continue  # moedas não se vendem
        target = (watch.get(key) or {}).get("target")
        out.append({"key": key, "count": count, "value": count * p["unit_price"], "target": target,
                    "reached": bool(target and count >= target),
                    "best": p["buyers"][0] if p["buyers"] else None, "since": (watch.get(key) or {}).get("since")})
    for key, w in watch.items():  # item com aviso mas zerado depois de "vendi"
        if key not in acc and w.get("target"):
            out.append({"key": key, "count": 0, "value": 0, "target": w["target"], "reached": False, "best": None,
                        "since": w.get("since")})
    return sorted(out, key=lambda it: (not it["reached"], -it["value"], -it["count"]))


def _party_rows(name: str, skip_hashes: set) -> list[dict]:
    """0.32.0: o Hunt Analyser que o personagem juntou a cada Party Hunt Analyser, no mesmo formato das sessões solo.
    Fica de fora a sessão que o jogador também enviou como solo (mesma impressão digital): não conta duas vezes."""
    nk = name_key(name)
    hunts = store.hunts_for_player(name, -1)
    members = store.party_sessions_for([h["id"] for h in hunts])
    rows = []
    for h in hunts:
        for ps in members.get(h["id"], []):
            if name_key(ps["name"]) != nk:
                continue
            ch = session_content_hash(ps)
            if ch and ch in skip_hashes:
                continue
            row = {k: ps.get(k, 0) for k in ("duration_seconds", "raw_xp", "xp", "supplies", "balance", "damage",
                                              "damage_h", "healing", "healing_h")}
            row.update(id=-h["id"], hunt_id=h["id"], source="party", started_at=ps.get("started_at") or h["started_at"],
                       ended_at=ps.get("ended_at"), session_label=ps.get("session_label"), place_id=h.get("place_id"),
                       other_player=1 if ps.get("other_player") else 0, played_by=ps.get("played_by"),
                       can_delete=False, profit_each=h.get("profit_each"), players_count=h.get("players_count"),
                       my_profit=profit_of(h, name),
                       _kills=ps.get("kills") or [], _loot=ps.get("loot") or [])
            rows.append(row)
    return rows


def _enriched_sessions(name: str, access: dict, source: str = "all") -> tuple[list[dict], dict]:
    """Sessões do Stacker com hunt, criaturas, itens, valor do loot e lucro líquido; e os preços usados.
    0.32.0: `source` = "all" (solo + party), "solo" ou "party"."""
    solo_raw = store.solo_for_player(name)
    hashes = {s.get("content_hash") for s in solo_raw if s.get("content_hash")}
    sessions = [_public(s, access) for s in solo_raw]
    for s in sessions:
        s["source"] = "solo"
    party = _party_rows(name, hashes) if source != "solo" else []
    if source == "party":
        sessions = []
    kills, loot = store.solo_details([s["id"] for s in sessions])
    for s in party:
        kills[s["id"]] = [tuple(k) for k in s.pop("_kills")]
        loot[s["id"]] = [tuple(i) for i in s.pop("_loot")]
    sessions = sorted(sessions + party, key=lambda s: (s["started_at"], s["id"]), reverse=True)
    keys = {store.resolve_item(k) for rows in loot.values() for k, _ in rows}
    keys |= set(store.sell_watch(name))
    prices = store.price_info(list(keys), access["key"])
    places = {p["id"]: p for p in (store.place(pid) for pid in {s.get("place_id") for s in sessions} if pid) if p}
    for s in sessions:
        s.pop("raw_text", None)
        pl = places.get(s.get("place_id"))
        s["place"] = {"id": pl["id"], "name": pl["name"]} if pl else None
        s["kills"] = [{"key": c, "count": n} for c, n in kills[s["id"]]]
        items = _sum_counts((store.resolve_item(k), n) for k, n in loot[s["id"]])
        for it in items:
            it["value"] = it["count"] * prices[it["key"]]["unit_price"]
        s["loot"] = sorted(items, key=lambda it: (-it["value"], -it["count"]))
        s["loot_value"] = sum(it["value"] for it in items)
        s["net_profit"] = s["loot_value"] - s["supplies"]  # lucro líquido real: loot pelos preços de NPC - supplies
        mine = s.pop("my_profit", None)
        if s["source"] == "party" and mine is not None:
            s["net_profit"] = mine  # na party vale o que coube ao personagem no lootsplit (com as regras de divisão)
    # 0.32.0: imbuements e gastos invisíveis do set usado em cada sessão. 0.33.3: só aparecem; não descontam do lucro
    refs = [("solo", s["id"]) if s["source"] == "solo" else ("hunt", s["hunt_id"]) for s in sessions]
    gear = store.session_gear_for(name, refs)
    for s, ref in zip(sessions, refs):
        g = gear.get(ref)
        pref = store.pref_get(name, s["place_id"]) if g and s.get("place_id") else None  # 0.32.7: set confirmado para essa hunt
        s["gear"] = {"set_id": g["set_id"], "set_name": g["set_name"],
                     "pause_minutes": _effective_pause(name, ref[0], ref[1], g) if ref[0] == "hunt" else g["pause_minutes"],  # 0.38.1
                     "hours": g["hours"], "cost": g["cost"], "auto": bool(g["auto"]),
                     "pinned": bool(pref and pref["confirmed"] and pref["set_id"] == g["set_id"])} if g else None
        s["gear_cost"] = g["cost"] if g else 0
    # 0.20.0: Input Analyser de cada sessão (só aparece para quem enviou)
    inputs = store.inputs_for("solo", [s["id"] for s in sessions if s["source"] == "solo" and s["can_delete"]])
    nk = name_key(name)
    h_inputs = store.inputs_for("hunt", [s["hunt_id"] for s in sessions if s["source"] == "party"])
    for s in sessions:
        if s["source"] == "party":
            got = [i for i in h_inputs.get(s["hunt_id"], []) if name_key(i["name"]) == nk]
        else:
            got = inputs.get(s["id"]) or []
        s["input"] = _input_view(got[0]) if got else None
        s["place_locked"] = s.get("place_edits", 0) >= PLACE_EDIT_LIMIT
    return sessions, prices


# 0.20.0: quantidade de criaturas mortas e de itens coletados é do dono do personagem; os outros veem só o geral
_OWNER_ONLY_SESSION = ("kills", "loot", "loot_value", "net_profit", "input", "place_edits", "place_locked",
                       "played_by", "via", "content_hash", "other_player", "profit_each", "players_count",
                       "hunt_id", "gear", "gear_cost")  # 0.23.0: quem jogou fica só com o dono


def _generic_only(data: dict) -> dict:
    for s in data["sessions"]:
        for k in _OWNER_ONLY_SESSION:
            s.pop(k, None)
    p = data["period"]
    p.update(items=[], kills=[], loot_value=0, net_profit=0, net_profit_per_hour=0, unpriced=0, gear_cost=0)
    data.update(prices={}, goals=[], sell=[], alerts=[], by_place=None,
                records=[r for r in data["records"] if r["label"] not in ("Maior lucro líquido/h", "Maior loot numa sessão")])
    return data


def _by_place(sessions: list[dict]) -> dict | None:
    """📊 Comparar as suas hunts: XP/h e balance/h de cada local (sessões de 10 min ou mais)."""
    acc: dict[int, dict] = {}
    for s in sessions:
        if not s.get("place") or s["duration_seconds"] < COMPARE_MIN_SECONDS or s.get("other_player"):
            continue
        a = acc.setdefault(s["place"]["id"], {"place": s["place"]["name"], "sessions": 0, "seconds": 0, "xp": 0,
                                              "balance": 0, "best_xp_h": 0, "best_gold_h": None})
        a["sessions"] += 1
        a["seconds"] += s["duration_seconds"]
        a["xp"] += s["xp"]
        a["balance"] += s["balance"]
        a["best_xp_h"] = max(a["best_xp_h"], _per_hour(s["xp"], s["duration_seconds"]))
        g = _per_hour(s["balance"], s["duration_seconds"])
        a["best_gold_h"] = g if a["best_gold_h"] is None else max(a["best_gold_h"], g)
    rows = []
    for a in acc.values():
        rows.append({"place": a["place"], "sessions": a["sessions"], "hours": round(a["seconds"] / 3600, 1),
                     "xp_h": _per_hour(a["xp"], a["seconds"]), "gold_h": _per_hour(a["balance"], a["seconds"]),
                     "best_xp_h": a["best_xp_h"], "best_gold_h": a["best_gold_h"] or 0})
    if not rows:
        return None
    rows.sort(key=lambda r: -r["xp_h"])
    return {"rows": rows, "best_xp": rows[0]["place"], "best_gold": max(rows, key=lambda r: r["gold_h"])["place"]}


@app.get("/api/stacker/{name}")
def stacker(name: str, period: int = 7, source: str = "all", access: dict = Depends(require_session)):
    period = period if period in PERIOD_DAYS else 7
    source = source if source in ("all", "solo", "party") else "all"
    sessions, prices = _enriched_sessions(name, access, source)
    cutoff = (datetime.now() - timedelta(days=period)).isoformat()
    in_period = [s for s in sessions if s["started_at"] >= cutoff]
    p_items = _sum_counts((it["key"], it["count"]) for s in in_period for it in s["loot"])
    for it in p_items:
        it["value"] = it["count"] * prices[it["key"]]["unit_price"]
    p_items.sort(key=lambda it: (-it["value"], -it["count"]))
    totals = _totals(in_period)
    loot_value = sum(it["value"] for it in p_items)
    gear_cost = sum(s["gear_cost"] for s in in_period)  # 0.32.0: imbuements, anéis e amuletos
    period_data = {
        "days": period,
        "totals": totals,
        "items": p_items,
        "kills": _sum_counts((k["key"], k["count"]) for s in in_period for k in s["kills"]),
        "loot_value": loot_value,
        "gear_cost": gear_cost,
        "net_profit": loot_value - totals["supplies"],
        "net_profit_per_hour": _per_hour(loot_value - totals["supplies"], totals["duration_seconds"]),
        "unpriced": sum(1 for it in p_items if not prices[it["key"]]["unit_price"]),
    }
    day = sessions[0]["started_at"][:10] if sessions else None
    sell = _sell_list(name, sessions, prices)
    owner = store.is_linked(access["key"], name)
    data = {
        "is_owner": owner,
        "day": day,
        "day_totals": _totals([s for s in sessions if s["started_at"][:10] == day]),
        "lifetime": _totals(sessions),
        "sessions": sessions,
        "period": period_data,
        "prices": prices,
        "goals": _goals(name, sessions),
        "forecast": _forecast(name, sessions),
        "records": _records(sessions),
        "sell": sell,
        "alerts": [it for it in sell if it["reached"]],
        "by_place": _by_place(sessions),
        "source": source,
        "counts": {"solo": sum(1 for s in sessions if s["source"] == "solo"),
                   "party": sum(1 for s in sessions if s["source"] == "party")},
        "input_total": sum((s["input"] or {}).get("total") or 0 for s in sessions),
    }
    return data if owner else _generic_only(data)


def require_owner(name: str, access: dict) -> None:
    if not store.is_linked(access["key"], name):
        raise HTTPException(403, "Só o dono do personagem pode alterar isso.")


class GoalIn(BaseModel):
    period: Literal["day", "week"]
    metric: Literal["xp", "loot"]
    target: int | None = Field(default=None, ge=0, le=10**13)


@app.post("/api/goals/{name}")
def set_goal(name: str, body: GoalIn, access: dict = Depends(require_session)):
    require_owner(name, access)
    if body.period not in ("day", "week") or body.metric not in ("xp", "loot"):
        raise HTTPException(422, "Meta inválida.")
    store.set_goal(name, body.period, body.metric, body.target if body.target and body.target > 0 else None)
    return {"goals": store.goals(name)}


class SellIn(BaseModel):
    item: Annotated[str, Field(min_length=1, max_length=80)]
    target: int | None = Field(default=None, ge=0, le=10_000_000)


@app.post("/api/sell/{name}")
def set_sell_target(name: str, body: SellIn, access: dict = Depends(require_session)):
    """Avisar quando juntar `target` unidades do item."""
    require_owner(name, access)
    store.set_sell(name, store.resolve_item(item_key(body.item)), body.target if body.target and body.target > 0 else None)
    return {"ok": True}


@app.post("/api/sell/{name}/sold")
def mark_sold(name: str, body: SellIn, access: dict = Depends(require_session)):
    """'Vendi': zera a contagem do item (o histórico no banco continua)."""
    require_owner(name, access)
    store.set_sell(name, store.resolve_item(item_key(body.item)), sold_at=datetime.now().isoformat(timespec="seconds"),
                   update_target=False)
    return {"ok": True}


# ------------------------------------------------------------------ hunts (locais, ranking, comparação)
class PlaceIn(BaseModel):
    name: Annotated[str, Field(max_length=60)]
    city: Annotated[str, Field(max_length=40)] | None = None


# Nomes de hunt criados por usuários: letras (com acento), números, espaço e pontuação simples.
_PLACE_NAME = re.compile(r"[\w À-ÿ'().,&/-]+")
PLACES_PER_KEY = 30


@app.get("/api/places")
def list_places(_: dict = Depends(require_session)):
    return store.places()


@app.post("/api/places")
def create_place(body: PlaceIn, access: dict = Depends(require_session)):
    name = " ".join(body.name.split())
    city = " ".join((body.city or "").split()) or None
    if not 3 <= len(name) <= 60:
        raise HTTPException(422, "Nome da hunt deve ter de 3 a 60 caracteres.")
    if not _PLACE_NAME.fullmatch(name) or (city and not _PLACE_NAME.fullmatch(city)):
        raise HTTPException(422, "Use só letras, números, espaços e pontuação simples no nome da hunt.")
    if store.places_created_by(access["key"]) >= PLACES_PER_KEY:
        raise HTTPException(429, f"Limite de {PLACES_PER_KEY} hunts criadas por código de acesso atingido.")
    return store.create_place(name, city, access["key"])


@app.post("/api/stacker/session/{session_id}/place")
def set_place(session_id: int, body: PlaceSet, access: dict = Depends(require_session)):
    """Local da sessão: escolher é livre; trocar depois, só 2 vezes (0.20.0)."""
    out = _change_place("solo_sessions", session_id, body.place_id, access)
    row = store.solo_session(session_id)
    if row:
        _auto_gear_solo(row["name"], session_id)  # 0.32.5: o set dessa hunt entra sozinho
    out["compare"] = _compare_with_average(row["name"], row) if row else None
    return out


@app.post("/api/stacker/session/{session_id}/input")
def solo_input(session_id: int, body: RawIn, access: dict = Depends(require_session)):
    """Input Analyser da sessão do Stacker (só Player Hardcore). Salvou, não edita."""
    _require_type(access, _sharing_types(), INPUT_ONLY_HARDCORE)
    row = store.solo_session(session_id)
    if row is None:
        raise HTTPException(404, "Sessão não encontrada.")
    if row["uploader_key"] != access["key"]:
        raise HTTPException(403, "Só quem enviou a sessão pode juntar o Input Analyser.")
    data = _parse_input(body.raw_text)
    _check_low_input(data, row.get("duration_seconds"), [], body.confirm)
    saved, created = store.add_input("solo", session_id, row["name"], data, access["key"])
    if not created:
        raise HTTPException(409, INPUT_LOCKED)
    return {"input": _input_view(saved)}


def _place_stats(mode: str, **kw) -> list[dict]:
    """0.22.0: hunts solo comparam com hunts solo; hunts em party, com hunts em party."""
    return store.party_place_stats(**kw) if mode == "party" else store.place_stats(**kw)


@app.get("/api/places/ranking")
def places_ranking(sort: str = "xp", min_level: int | None = None, max_level: int | None = None, mode: str = "solo",
                   vocation: str = "", _: dict = Depends(require_session)):
    mode = "party" if mode == "party" else "solo"
    voc = vocation.lower() if vocation.lower() in ("knight", "paladin", "druid", "sorcerer", "monk") else None
    rows = _place_stats(mode, min_level=min_level, max_level=max_level, vocation=voc)
    key = "gold_per_hour" if sort == "gold" else "xp_per_hour"
    return {"sort": sort, "mode": mode, "rows": sorted(rows, key=lambda r: -r[key])}


@app.get("/api/places/mine")
def places_mine(nick: str, mode: str = "solo", access: dict = Depends(require_session)):
    """Histórico do próprio personagem por hunt (solo ou party), da que mais rende XP/h para a que menos rende."""
    mode = "party" if mode == "party" else "solo"
    if not store.is_linked(access["key"], nick):
        return {"mode": mode, "rows": []}
    rows = _place_stats(mode, name=nick)
    return {"mode": mode, "rows": sorted(rows, key=lambda r: (-r["xp_per_hour"], -r["gold_per_hour"]))}


@app.get("/api/places/compare")
def places_compare(ids: str, nick: str = "", mode: str = "solo", access: dict = Depends(require_session)):
    """Básico (XP/h, gold/h, level) para todas as hunts. Detalhes (criaturas, itens, dano) só das hunts do próprio
    player; o dano recebido de todos (Input Analysers públicos) só para o Player Hardcore."""
    mode = "party" if mode == "party" else "solo"
    place_ids = [int(i) for i in ids.split(",") if i.strip().isdigit()][:3]
    general = {r["id"]: r for r in _place_stats(mode, place_ids=place_ids)}
    own = bool(nick) and store.is_linked(access["key"], nick)  # "Seu ..." só do próprio personagem
    mine = {r["id"]: r for r in _place_stats(mode, place_ids=place_ids, name=nick)} if own else {}
    hardcore = store.player_type(access["key"]) in _hardcore_types()
    out = []
    for pid in place_ids:
        p = store.place(pid)
        if not p:
            continue
        row = {"place": p, "stats": general.get(pid), "mine": mine.get(pid), "top_kills": [], "top_items": [],
               "my_damage": None, "damage": None}
        if mine.get(pid):
            kills, loot = store.party_place_top(pid, nick) if mode == "party" else store.place_top(pid, name=nick)
            loot_keys = [store.resolve_item(k) for k, _ in loot]
            prices = store.price_info(loot_keys, access["key"])
            items = _sum_counts((store.resolve_item(k), n) for k, n in loot)
            for it in items:
                it["value"] = it["count"] * prices[it["key"]]["unit_price"]
                it["name"] = prices[it["key"]]["name"]
            top_items = sorted((it for it in items if it["value"] > 0), key=lambda it: -it["value"])[:5]
            row["top_kills"] = [{"key": k, "count": n} for k, n in kills]
            row["top_items"] = [{"key": it["key"], "name": it["name"], "count": it["count"], "value": it["value"]} for it in top_items]
            my_inputs = store.inputs_for_place(pid, mode=mode, name=nick)
            row["my_damage"] = damage_core.combine(my_inputs) if my_inputs else None
        if hardcore:
            inputs = store.inputs_for_place(pid, mode=mode)
            row["damage"] = damage_core.combine(inputs) if inputs else None
        out.append(row)
    return out


# ------------------------------------------------------------------ 🥇 ranking entre amigos (só quem aceitar)
RANKING_METRICS = {"xp", "xp_h", "profit", "profit_h", "hours"}


class RankingJoinIn(BaseModel):
    join: bool


@app.get("/api/ranking")
def ranking(period: int = 7, metric: str = "xp", nick: str = "", others: int = 0, _: dict = Depends(require_session)):
    """Ranking das sessões do Stacker de quem entrou no ranking. Quem não entrou nunca aparece.
    0.23.0: sessões jogadas por outra pessoa só entram com others=1."""
    period = period if period in (7, 30) else 7
    metric = metric if metric in RANKING_METRICS else "xp"
    since = (datetime.now() - timedelta(days=period)).isoformat(timespec="seconds")
    rows = []
    for r in store.ranking_rows(since, include_others=bool(others)):
        secs = r["seconds"]
        rows.append({"name": r["name"], "vocation": r["vocation"], "level": r["level"], "sessions": r["sessions"],
                     "xp": r["xp"], "profit": r["balance"], "hours": round(secs / 3600, 1),
                     "xp_h": _per_hour(r["xp"], secs), "profit_h": _per_hour(r["balance"], secs)})
    rows.sort(key=lambda r: (-r[metric], r["name"]))
    return {"period": period, "metric": metric, "rows": rows, "joined": bool(nick) and store.ranking_member(nick),
            "others": bool(others)}


@app.post("/api/ranking/{name}")
def ranking_join(name: str, body: RankingJoinIn, access: dict = Depends(require_session)):
    """Entrar/sair do ranking: só o dono do personagem decide."""
    real = require_uploader(name, access)
    store.ranking_join(real, body.join)
    return {"joined": store.ranking_member(real)}


# ------------------------------------------------------------------ 0.25.0: XP do TibiaData (30/90 dias) e ranking pessoal
XP_DAYS = (30, 90)
XP_TRACK_START = date(2026, 11, 21)              # o tracker só conta XP a partir deste dia
XP_NOTE_UNTIL = XP_TRACK_START + timedelta(days=90)  # a observação com a data some sozinha depois disso
XP_UPDATE_HOUR = 9                                # snapshot diário às 09h (horário de Brasília, UTC-3)
BRT = timezone(timedelta(hours=-3))


class CustomRankIn(BaseModel):
    character: Name


class TrustIn(BaseModel):
    character: Name
    manual: bool = True


def _scan_now() -> dict:
    """0.26.0: varredura de todos os mundos (XP, skills e demais categorias). Roda 1 vez por dia, às 09h BRT.
    Guarda só os personagens acompanhados (cadastrados no site e citados em party session) e compara com o dia anterior."""
    day = datetime.now(BRT).date().isoformat()
    tracked = {name_key(n): n for n in store.xp_tracked_names()}
    try:
        return rankscan.run_scan(store, day=day, tracked=tracked, fetch_page=fetch_highscore_page,
                                 fetch_worlds=fetch_worlds_list, key_fn=name_key, categories=HIGHSCORE_CATEGORIES)
    finally:
        rankscan.devolve_memoria()  # 0.37.1: a VM tem 1 GB; o que a varredura usou volta para o sistema


def _xp_snapshot_all() -> int:
    """Compatibilidade: o snapshot de XP agora sai da varredura. Devolve quantos acompanhados foram encontrados."""
    return _scan_now().get("matched", 0)


SCAN_TRIES = 7            # 0.38.0: 09h e mais 6 tentativas, de hora em hora, se o TibiaData estiver fora do ar
SCAN_RETRY_EVERY = 3600   # segundos entre as tentativas


async def _scan_with_retries(sleep=asyncio.sleep) -> dict:
    """0.38.0: antes, uma falha às 09h deixava o ranking e o XP sem o dia. Agora tenta de novo de hora em hora."""
    result: dict = {"ok": False, "note": "não rodou"}
    for tentativa in range(1, SCAN_TRIES + 1):
        try:
            result = await asyncio.to_thread(_scan_now)
        except Exception as e:  # noqa: BLE001 — ranking nunca derruba o servidor
            result = {"ok": False, "note": str(e)}
        if result.get("ok"):
            print(f"XP do TibiaData: {result.get('matched', 0)} personagens guardados")
            return result
        print(f"Varredura do TibiaData falhou ({result.get('note')}); tentativa {tentativa} de {SCAN_TRIES}")
        if tentativa < SCAN_TRIES:
            await sleep(SCAN_RETRY_EVERY)
    return result


def _seconds_until_next_update(now: datetime | None = None) -> float:
    """Segundos até o próximo 09h BRT (hoje, se ainda não passou; senão amanhã)."""
    agora = now or datetime.now(BRT)
    alvo = agora.replace(hour=XP_UPDATE_HOUR, minute=0, second=0, microsecond=0)
    if alvo <= agora:
        alvo += timedelta(days=1)
    return (alvo - agora).total_seconds()


def _xp_rows(names: list[str], days: int) -> list[dict]:
    """XP ganho nos últimos `days` dias, só a partir de 21/11/2026 e do 1º ponto de cada personagem.
    partial = a contagem começou depois da janela (histórico ainda curto)."""
    hoje = datetime.now(BRT).date()
    janela = (hoje - timedelta(days=days)).isoformat()
    corte = XP_TRACK_START.isoformat()
    inicio = max(janela, corte)
    rows = []
    for n in names:
        latest = store.xp_latest(n)
        if latest is None:
            # 0.27.1: sem highscore (fora do top 1000) → usa o XP das sessões solo enviadas no período
            sess = store.xp_session_gain(n, inicio)
            if sess is None:
                rows.append({"name": n, "xp": None, "gain": None, "since": None, "partial": True, "source": None})
            else:
                rows.append({"name": n, "xp": None, "gain": sess["gain"], "since": sess["first_day"],
                             "partial": sess["first_day"] > janela, "source": "sessoes"})
            continue
        # referência: último ponto até o início da contagem, desde que não seja anterior a 21/11/2026;
        # se não houver, o primeiro ponto a partir daí; se ainda não houver nenhum, ganho zero por enquanto
        ref = store.xp_baseline(n, inicio)
        if ref is None or ref["day"] < corte:
            ref = store.xp_first_from(n, inicio) or latest
        base = ref
        rows.append({"name": n, "xp": latest["xp"], "gain": latest["xp"] - base["xp"], "since": base["day"],
                     "partial": base["day"] > janela, "source": "highscore"})
    rows.sort(key=lambda r: (r["gain"] is None, -(r["gain"] or 0), r["name"].lower()))
    return rows


def _filter_world(rows: list[dict], world: str) -> tuple[list[dict], list[str], str]:
    """0.30.1: filtro por mundo das abas Usuários do 4rt3mi5 e Amigos. Vazio = todos os mundos.
    Devolve (linhas filtradas, mundos que aparecem nas linhas, mundo aplicado)."""
    worlds = sorted({r["world"] for r in rows if r.get("world")})
    escolhido = next((w for w in worlds if w.lower() == (world or "").strip().lower()), "")
    if escolhido:
        rows = [r for r in rows if r.get("world") == escolhido]
    return rows, worlds, escolhido


@app.get("/api/xp-ranking")
def xp_ranking(days: int = 30, scope: str = "board", world: str = "", access: dict = Depends(require_session)):
    """scope=board: todos os personagens cadastrados no site (público). scope=mine: a lista pessoal de quem pediu.
    Lê só os snapshots guardados às 09h BRT; não consulta o TibiaData."""
    days = days if days in XP_DAYS else 30
    if scope == "mine":
        names = [c["name"] for c in store.custom_list(access["key"])]
    else:
        names = store.xp_board_names()
    hoje = datetime.now(BRT).date()
    rows = _xp_rows(names, days)
    for r in rows:  # 0.30.1: mundo de cada personagem acompanhado (sem ele, só aparece em "Todos os mundos")
        p = store.rank_player(r["name"])
        r["world"] = p["world"] if p else None
    rows, worlds, world = _filter_world(rows, world)
    return {"days": days, "scope": "mine" if scope == "mine" else "board", "rows": rows, "worlds": worlds, "world": world,
            "update": {"hour": XP_UPDATE_HOUR, "tz": "America/Sao_Paulo (UTC-3)"},
            "track_start": XP_TRACK_START.isoformat(),
            "note_visible": hoje < XP_NOTE_UNTIL, "note_until": XP_NOTE_UNTIL.isoformat()}


@app.post("/api/xp-ranking/mine")
def xp_mine_add(body: CustomRankIn, access: dict = Depends(require_session)):
    nome = " ".join(body.character.split())
    if not _VALID_NAME.fullmatch(nome):
        raise HTTPException(422, "Nome de personagem inválido.")
    store.custom_add(access["key"], nome)
    return {"ok": True, "names": [c["name"] for c in store.custom_list(access["key"])]}


@app.delete("/api/xp-ranking/mine/{name}")
def xp_mine_remove(name: str, access: dict = Depends(require_session)):
    store.custom_remove(access["key"], " ".join(name.split()))
    return {"ok": True, "names": [c["name"] for c in store.custom_list(access["key"])]}


def _admin_gate(request: Request, x_admin_token: str = Header(default="")) -> None:
    require_admin(request, x_admin_token)  # definido mais abaixo; chamado só na requisição


@app.post("/api/admin/xp-snapshot", dependencies=[Depends(_admin_gate)])
def xp_snapshot_now():
    """Roda a varredura agora, sem esperar as 09h (pode repetir: a comparação é sempre com o último valor guardado)."""
    return _scan_now()


@app.get("/api/admin/scan-stats", dependencies=[Depends(_admin_gate)])
def scan_stats():
    """Painel de admin: tempo da primeira carga, tempo de cada atualização e totais."""
    runs = store.scan_runs(30)
    primeira = next((r for r in reversed(store.scan_runs(1000)) if r["first_load"] and r["ok"]), None)
    ok = [r for r in runs if r["ok"]]
    return {
        "first_load": primeira,
        "last": ok[0] if ok else None,
        "avg_seconds": round(sum(r["seconds"] for r in ok) / len(ok), 1) if ok else None,
        "tracked_players": store.rank_count(),
        "runs": runs,
        "schedule": {"hour": XP_UPDATE_HOUR, "tz": "America/Sao_Paulo (UTC-3)"},
    }


@app.post("/api/admin/char-trust", dependencies=[Depends(_admin_gate)])
def char_trust_admin(body: TrustIn):
    """Verificação manual pelo administrador: o personagem entra sem depender do TibiaData, sempre."""
    nome = " ".join(body.character.split())
    if not _VALID_NAME.fullmatch(nome):
        raise HTTPException(422, "Nome de personagem inválido.")
    store.trust_upsert(nome, manual=body.manual)
    return {"ok": True, "character": nome, "trust": store.trust_info(nome)}


# ------------------------------------------------------------------ 0.26.1: rankings (geral, por jogador)
RANK_PAGE = 100
# XP aqui NUNCA é o total do personagem: o ranking de XP é sempre o ganho em 30/90 dias (aba Usuários do 4rt3mi5)
RANK_METRICS = ["level", "magiclevel", "shielding", "distancefighting", "clubfighting", "swordfighting",
                "axefighting", "fistfighting", "fishing", "achievements", "charmpoints", "goshnarstaint",
                "loyaltypoints", "dromescore", "bosspoints", "bountypoints", "weeklytasks", "phosphorusrecord"]


@app.get("/api/rank/geral")
def rank_geral(metric: str = "level", page: int = 1, world: str = "", _: dict = Depends(require_session)):
    """Ranking geral: top 1000 por métrica, de todos os mundos (100 por página). 0.30.0: com `world`, só aquele mundo
    (o top guardado do mundo; enquanto não houver, os dele dentro do top 1000 geral)."""
    metric = metric if metric in RANK_METRICS else "level"
    worlds = store.rank_worlds()
    world = next((w for w in worlds if w.lower() == world.strip().lower()), "") if world else ""
    if world:
        page = max(page, 1)
        rows, total, source = store.rank_world_page(metric, world, (page - 1) * RANK_PAGE, RANK_PAGE)
        pages = max(1, -(-total // RANK_PAGE))
        return {"metric": metric, "page": min(page, pages), "pages": pages, "per_page": RANK_PAGE, "day": store.rank_top_day(),
                "metrics": RANK_METRICS, "rows": rows, "world": world, "worlds": worlds, "total": total, "source": source}
    page = min(max(page, 1), 10)
    rows = store.rank_top_page(metric, (page - 1) * RANK_PAGE, RANK_PAGE)
    return {"metric": metric, "page": page, "pages": 10, "per_page": RANK_PAGE, "day": store.rank_top_day(),
            "metrics": RANK_METRICS, "rows": rows, "world": "", "worlds": worlds}


@app.get("/api/rank/player/{name}")
def rank_player(name: str, _: dict = Depends(require_session)):
    """Janela pública de um jogador acompanhado: XP diária, mensal e trimestral (a partir de 21/11/2026), HP/mana/cap
    calculados e alterações de skill, achievements e charm points (sem trocas de mundo)."""
    p = store.rank_player(" ".join(name.split()))
    if p is None:
        raise HTTPException(404, "Personagem não acompanhado.")
    corte = XP_TRACK_START.isoformat()
    pts = store.xp_series(p["name"], corte)
    diarios = [{"day": b["day"], "gain": b["xp"] - a["xp"]} for a, b in zip(pts, pts[1:])]
    mensais, trimestrais = {}, {}
    for d in diarios:
        ano, mes = d["day"][:4], int(d["day"][5:7])
        mensais[f"{ano}-{mes:02d}"] = mensais.get(f"{ano}-{mes:02d}", 0) + d["gain"]
        tri = f"{ano}-T{(mes - 1) // 3 + 1}"
        trimestrais[tri] = trimestrais.get(tri, 0) + d["gain"]
    # alterações de skills/achievements/charm points; o XP total não aparece (XP é só o ganho em 30/90 dias)
    mudancas = [m for m in store.rank_changes_for(p["name"], corte)
                if m["kind"] != "world" and m["category"] != "experience"]
    return {
        "name": p["name"], "world": p["world"], "vocation": p["vocation"], "level": p["level"],
        "calc": vocation_core.calcular(p["level"], p["vocation"]),
        "xp": {"d30": _xp_rows([p["name"]], 30)[0], "d90": _xp_rows([p["name"]], 90)[0]},
        "charts": {"daily": diarios[-90:],
                   "monthly": [{"month": k, "gain": v} for k, v in sorted(mensais.items())],
                   "quarterly": [{"quarter": k, "gain": v} for k, v in sorted(trimestrais.items())]},
        "changes": mudancas[:60],
        "track_start": corte, "updated_day": p["updated_day"],
    }


# ------------------------------------------------------------------ 0.27.0: VIP List
VIP_SCOPES = ["xp", "skills", "hunts", "hunt_details", "gear"]  # 0.32.0: gear = sets e peças (Player Hardcore)
# xp = gráficos de XP diária/mensal/trimestral · skills = níveis de skill, achievements e charm points
# hunts = lista de hunts (local e data) · hunt_details = balance, parte de cada um, duração e XP das sessões solo


class VipAddIn(BaseModel):
    character: Name


class VipShareIn(BaseModel):
    on: bool
    scopes: list[str] = []


class VipAnswerIn(BaseModel):
    accept: bool
    scopes: list[str] = []


def _csv(texto: str | None) -> list[str]:
    return [x for x in (texto or "").split(",") if x in VIP_SCOPES]


def _vip_effective(link: dict) -> list[str]:
    """Só vale o que o dono pediu E a outra pessoa aceitou. Sem resposta, nada."""
    if not link["requested"] or link["approved"] is None:
        return []
    aceitos = _csv(link["approved"])
    return [s for s in _csv(link["requested"]) if s in aceitos]


def _vip_state(link: dict) -> str:
    if not link["requested"]:
        return "off"
    if link["approved"] is None:
        return "pending"
    return "on" if _vip_effective(link) else "declined"


def _since(days: int) -> str:
    return (datetime.now(BRT).date() - timedelta(days=days)).isoformat()


def _xp_charts(name: str) -> dict:
    corte = XP_TRACK_START.isoformat()
    pts = store.xp_series(name, corte)
    diarios = [{"day": b["day"], "gain": b["xp"] - a["xp"]} for a, b in zip(pts, pts[1:])]
    mensais, trimestrais = {}, {}
    for d in diarios:
        ano, mes = d["day"][:4], int(d["day"][5:7])
        mensais[f"{ano}-{mes:02d}"] = mensais.get(f"{ano}-{mes:02d}", 0) + d["gain"]
        trimestrais[f"{ano}-T{(mes - 1) // 3 + 1}"] = trimestrais.get(f"{ano}-T{(mes - 1) // 3 + 1}", 0) + d["gain"]
    return {"daily": diarios[-90:],
            "monthly": [{"month": k, "gain": v} for k, v in sorted(mensais.items())],
            "quarterly": [{"quarter": k, "gain": v} for k, v in sorted(trimestrais.items())]}


def _vip_basic(name: str) -> dict:
    """Informação básica (sempre visível para quem adicionou): nick, vocação, level, HP/mana/cap, XP 30/90 dias
    e hunts em 30 dias. As hunts só aparecem para quem tem conta no site (sem conta, o campo some)."""
    p = store.rank_player(name)
    level = p["level"] if p else None
    voc = p["vocation"] if p else None
    tem_conta = store.char_has_account(name)
    return {
        "name": p["name"] if p else name, "tracked": p is not None, "world": p["world"] if p else None,
        "vocation": voc, "level": level, "calc": vocation_core.calcular(level, voc),
        "xp": {"d30": _xp_rows([name], 30)[0], "d90": _xp_rows([name], 90)[0]},
        "hunts30": len(store.party_hunts_since(name, _since(30))) if tem_conta else None,
    }


def _gear_public(name: str) -> dict:
    """Sets e peças que o jogador libera na VIP List (sem hunts e sem o lucro delas)."""
    items = store.gear_list(name)
    by_id = {i["id"]: i for i in items}
    out_items = []
    for it in items:
        out_items.append({"name": it["name"], "kind": imbuing.GEAR_KINDS.get(it["kind"], it["kind"]), "slots": it["slots"],
                          "charges": [{"label": ("Recarga com silver token" if c["imbuement"].startswith("charge:")
                                                 else f"{imbuing.CATALOG[c['imbuement']]['name'].split(' (')[0]} {imbuing.TIERS[c['tier'] - 1]}"),
                                       "cost": c["total_cost"], "hours": c["hours_total"]} for c in it["charges"]]})
    sets = []
    for s in store.set_list(name):
        place = store.place(s["place_id"]) if s["place_id"] else None
        sets.append({"name": s["name"], "place": place["name"] if place else None,
                     "items": [by_id[g]["name"] for g in s["gear_ids"] if g in by_id],
                     "hourly": sum(round(c["total_cost"] / (c["hours_total"] or imbuing.HOURS))
                                   for g in s["gear_ids"] if g in by_id for c in by_id[g]["charges"])})
    return {"items": out_items, "sets": sets}


def _vip_details(name: str, eff: list[str]) -> dict:
    out = {}
    if "gear" in eff:
        out["gear"] = _gear_public(name)
    if "xp" in eff:
        out["xp"] = _xp_charts(name)
    if "skills" in eff:
        p = store.rank_player(name)
        out["skills"] = {k: v for k, v in (p["values"] if p else {}).items() if k != "experience"}
    if "hunts" in eff or "hunt_details" in eff:
        hunts = store.party_hunts_since(name, _since(30))
        if "hunt_details" in eff:
            out["hunts"] = hunts
            out["solo_sessions"] = store.solo_sessions_for(name, _since(30))
        else:
            out["hunts"] = [{"started_at": h["started_at"], "place": h["place"]} for h in hunts]
    return out


def _my_names(access: dict) -> list[str]:
    return [c["name"] for c in store.key_chars(access["key"])]


@app.get("/api/vip/list")
def vip_list(access: dict = Depends(require_session)):
    """Minha VIP List (com o que cada um liberou) e os convites que eu recebi."""
    entradas = []
    for link in store.vip_list_owner(access["key"]):
        entradas.append({**_vip_basic(link["target_name"]), "id": link["id"], "state": _vip_state(link),
                         "requested": _csv(link["requested"]), "effective": _vip_effective(link)})
    minhas_nk = [name_key(n) for n in _my_names(access)]
    convites = []
    for link in store.vip_invites_for(minhas_nk):
        convites.append({"id": link["id"], "owner_char": link["owner_char"], "target_name": link["target_name"],
                         "requested": _csv(link["requested"]), "added_at": link["added_at"]})
    return {"entries": entradas, "incoming": convites, "scopes": VIP_SCOPES}


@app.post("/api/vip/add")
def vip_add(body: VipAddIn, access: dict = Depends(require_session)):
    nome = " ".join(body.character.split())
    if not _VALID_NAME.fullmatch(nome):
        raise HTTPException(422, "Nome de personagem inválido.")
    if store.is_linked(access["key"], nome):
        raise HTTPException(422, "Esse personagem já é seu.")
    store.vip_add(access["key"], access.get("main_char"), nome)
    # 0.27.1: sem cadastro no site o pedido fica parado; o front oferece convidar a pessoa para o site
    return {"ok": True, "has_account": store.char_has_account(nome)}


@app.delete("/api/vip/{name}")
def vip_remove(name: str, access: dict = Depends(require_session)):
    store.vip_remove(access["key"], " ".join(name.split()))
    return {"ok": True}


@app.post("/api/vip/{name}/share")
def vip_share(name: str, body: VipShareIn, access: dict = Depends(require_session)):
    """Dono liga/desliga o pedido. Ligar pede permissão de novo (resposta zerada). Desligar tira os detalhes na hora."""
    link = store.vip_get(access["key"], " ".join(name.split()))
    if link is None:
        raise HTTPException(404, "Esse personagem não está na sua VIP List.")
    if body.on:
        escolhidos = [s for s in body.scopes if s in VIP_SCOPES]
        if not escolhidos:
            raise HTTPException(422, "Escolha pelo menos uma informação para pedir.")
        store.vip_set_request(link["id"], ",".join(escolhidos))
    else:
        store.vip_set_request(link["id"], "")
    return {"ok": True}


@app.post("/api/vip/invites/{link_id}/answer")
def vip_answer(link_id: int, body: VipAnswerIn, access: dict = Depends(require_session)):
    """Quem recebeu o convite aceita (com o que quer compartilhar) ou recusa. Vale também para revogar depois."""
    link = store.vip_by_id(link_id)
    if link is None or not store.is_linked(access["key"], link["target_name"]):
        raise HTTPException(404, "Convite não encontrado.")
    if not link["requested"]:
        raise HTTPException(409, "O dono desligou esse pedido.")
    aprovados = [s for s in body.scopes if s in _csv(link["requested"])] if body.accept else []
    store.vip_answer(link_id, ",".join(aprovados))
    return {"ok": True, "approved": aprovados}


@app.get("/api/vip/view/{name}")
def vip_view(name: str, access: dict = Depends(require_session)):
    """Ficha de quem está na minha VIP List: sempre o básico; o detalhe só do que a pessoa liberou."""
    nome = " ".join(name.split())
    link = store.vip_get(access["key"], nome)
    if link is None:
        raise HTTPException(404, "Esse personagem não está na sua VIP List.")
    eff = _vip_effective(link)
    return {**_vip_basic(nome), "state": _vip_state(link), "effective": eff,
            "details": _vip_details(nome, eff)}


@app.get("/api/rank/amigos")
def rank_amigos(days: int = 30, sort: str = "level", world: str = "", access: dict = Depends(require_session)):
    """Aba Amigos: meus personagens + quem está na minha VIP List (mesmo sem aceite). Ordena por level ou XP ganha."""
    days = days if days in XP_DAYS else 30
    nomes = [(n, "mine") for n in _my_names(access)] + [(l["target_name"], "vip") for l in store.vip_list_owner(access["key"])]
    linhas = []
    for nome, origem in nomes:
        b = _vip_basic(nome)
        linhas.append({"name": b["name"], "origin": origem, "tracked": b["tracked"], "world": b["world"],
                       "vocation": b["vocation"], "level": b["level"],
                       "xp_gain": (b["xp"]["d30"] if days == 30 else b["xp"]["d90"])["gain"],
                       "values": {k: v for k, v in ((store.rank_player(nome) or {"values": {}})["values"]).items()
                                  if k != "experience"}})
    if sort == "xp":
        linhas.sort(key=lambda r: (r["xp_gain"] is None, -(r["xp_gain"] or 0), r["name"].lower()))
    else:
        linhas.sort(key=lambda r: (r["level"] is None, -(r["level"] or 0), r["name"].lower()))
    linhas, worlds, world = _filter_world(linhas, world)
    return {"days": days, "sort": "xp" if sort == "xp" else "level", "rows": linhas, "worlds": worlds, "world": world}


class PriceIn(BaseModel):
    item: Annotated[str, Field(min_length=1, max_length=80)]
    price: int | None = None


@app.post("/api/items/price")
def set_item_price(body: PriceIn, access: dict = Depends(require_session)):
    """Preço informado pelo usuário (só para itens que nenhum NPC compra) -> entra na média de todos."""
    key = store.resolve_item(item_key(body.item))
    info = store.price_info([key], access["key"])[key]
    if info["npc_price"]:
        raise HTTPException(400, "Esse item já tem preço de NPC.")
    if body.price is not None and not 0 <= body.price <= 10_000_000_000:
        raise HTTPException(422, "Preço inválido.")
    store.set_user_price(key, access["key"], body.price)
    return store.price_info([key], access["key"])[key]


@app.post("/api/stacker/preview")
def stacker_preview(body: PublicLootIn, _: dict = Depends(require_session)):
    """0.30.0: lê o Hunt Analyser sem salvar (sessão ao vivo: o site só compara o ritmo com a meta)."""
    try:
        s = parse_solo_session(body.raw_text).to_dict()
    except ParseError as e:
        raise HTTPException(422, str(e))
    return {k: s.get(k) for k in ("started_at", "ended_at", "duration_seconds", "xp", "raw_xp", "balance", "supplies")}


@app.post("/api/stacker")
def stacker_upload(body: UploadIn, access: dict = Depends(require_session)):
    try:
        session = parse_solo_session(body.raw_text)
    except ParseError as e:
        raise HTTPException(422, str(e))
    name = require_uploader(body.nickname, access)
    switched, link, who, owner_key = None, None, None, access["key"]
    if body.for_char:  # 0.23.0: jogador autorizado enviando pelo dono
        grant = _grant_for([body.for_char], access, "solo")
        if grant is None:
            raise HTTPException(403, NO_GRANT)
        link, me = grant
        _in_link_window(link, session.started_at)
        name, owner_key, who = link["name"], link["owner_key"], _who("operator", me)
    else:  # 0.23.0: a sessão é do mesmo horário de um lootsplit de outro personagem seu? Salva nele.
        other = _overlapping_char(session.started_at, session.ended_at, access)
        if other and name_key(other) != name_key(name):
            switched, name = name, other
    mine = None if link else store.live_same_start(name, session.started_at)
    if mine and mine["live"] and mine["uploader_key"] == owner_key:  # 0.32.0: é a continuação da sessão ao vivo
        row, _ = store.live_update(mine["id"], name, session.to_dict(), body.raw_text)
        row.pop("raw_text", None)
        return {"created": False, "session": _public(row, access), "rewards": [], "rare": [], "compare": None,
                "saved_as": name, "live_updated": True}
    _check_duplicate("solo_sessions", session.to_dict(), name, owner_key)
    if body.place_id is not None and store.place(body.place_id) is None:
        raise HTTPException(404, "Hunt não encontrada.")
    try:  # level do personagem no momento do envio (para o level médio das hunts)
        ch = lookup_character(name)
        level = ch.level if ch else None
    except HTTPException:
        level = None
    if link:
        _spend_link(link)
    row, created = store.add_solo(name, session.fingerprint(name), session.to_dict(), owner_key, body.raw_text,
                                  body.place_id, level, who)
    row.pop("raw_text", None)
    if created and not link:
        _auto_gear_solo(name, row["id"])  # 0.32.5: com local escolhido, o set da hunt entra sozinho
    if link:
        if not created:
            store.refund_link(link["id"])
        return {"created": created, "session": _public(row, access), "rewards": [], "rare": [], "compare": None,
                "saved_as": name, "for_owner": True}
    return {"created": created, "session": _public(row, access), "rewards": grant_rewards(access["key"]),
            "rare": _session_rare(session, False, access) if created else [],
            "compare": _compare_with_average(name, row), "saved_as": name, "switched_from": switched}


COMPARE_MIN_SECONDS = 600  # sessões curtas distorcem a média (mesmo corte do ranking de Hunts)


def _compare_with_average(name: str, row: dict) -> dict | None:
    """Sessão x média do próprio personagem na mesma hunt (XP/h e balance/h)."""
    place = store.place(row["place_id"]) if row.get("place_id") else None
    if place is None or row["duration_seconds"] < COMPARE_MIN_SECONDS or row.get("other_player"):
        return None
    others = [s for s in store.solo_for_player(name)  # 0.23.0: sem as sessões jogadas por outra pessoa
              if s["place_id"] == place["id"] and s["id"] != row["id"] and s["duration_seconds"] >= COMPARE_MIN_SECONDS
              and not s.get("other_player")]
    out = {"place": place["name"], "sessions": len(others),
           "xp_h": _per_hour(row["xp"], row["duration_seconds"]),
           "gold_h": _per_hour(row["balance"], row["duration_seconds"])}
    if not others:
        return out
    secs = sum(s["duration_seconds"] for s in others)
    out["avg_xp_h"] = _per_hour(sum(s["xp"] for s in others), secs)
    out["avg_gold_h"] = _per_hour(sum(s["balance"] for s in others), secs)

    def pct(v: int, avg: int) -> int | None:
        return round((v - avg) * 100 / abs(avg)) if avg else None
    out["xp_pct"], out["gold_pct"] = pct(out["xp_h"], out["avg_xp_h"]), pct(out["gold_h"], out["avg_gold_h"])
    return out


# ------------------------------------------------------------------ 0.32.0: imbuements e gastos invisíveis (só Hardcore)
GEAR_ONLY_HARDCORE = "Imbuements e gastos invisíveis são só para o Player Hardcore. Troque o tipo em ⚙️ Configurações."
IMB_ITEMS = sorted({m["item"] for c in imbuing.CATALOG.values() for m in c["materials"]} | set(imbuing.DEFAULT_TOKEN_PRICES))
_IMB_DEFAULTS = {**imbuing.DEFAULT_ITEM_PRICES, **imbuing.DEFAULT_TOKEN_PRICES}


def _gear_guard(name: str, access: dict) -> None:
    require_owner(name, access)
    _require_type(access, _hardcore_types(), GEAR_ONLY_HARDCORE)


def _world_of(name: str) -> str | None:
    try:
        ch = lookup_character(name)
    except HTTPException:
        return None
    return getattr(ch, "world", None) if ch else None


def _imb_prices(access: dict, name: str) -> dict[str, dict]:
    """Preço de cada item: o que o jogador informou, senão a média do mundo dele, senão a média de todos, senão o padrão."""
    world = _world_of(name)
    mine = store.imb_prices_mine(access["key"])
    in_world = store.imb_prices_all(world) if world else {}
    everyone = store.imb_prices_all()
    rows = {}
    for item in IMB_ITEMS:
        avg_w, avg_all = imbuing.average_price(in_world.get(item, [])), imbuing.average_price(everyone.get(item, []))
        default = _IMB_DEFAULTS.get(item)
        eff = mine.get(item) or avg_w or avg_all or default
        src = "mine" if mine.get(item) else "world" if avg_w else "all" if avg_all else "default" if default else None
        rows[item] = {"item": item, "mine": mine.get(item), "avg_world": avg_w, "avg_all": avg_all, "default": default,
                      "effective": eff, "source": src, "players": len(in_world.get(item, []))}
    return rows


def _eff(rows: dict[str, dict]) -> dict[str, int]:
    return {k: v["effective"] for k, v in rows.items() if v["effective"]}


def _charge_view(c: dict) -> dict:
    total = c["hours_total"] or imbuing.HOURS
    c["hourly"] = round(imbuing.hourly(c["total_cost"], total))
    within = c["hours_used"] % total  # 21 h de uso = 1 ciclo inteiro + 1 h do próximo (5%)
    c["cycles"] = int(c["hours_used"] // total)
    c["hours_left"] = round(total - within, 2)
    c["fraction"] = round(within / total * 100, 1)
    return c


def _life_label(key: str) -> str:
    if key.startswith("charge:"):
        return "Recarga com silver token"
    return imbuing.CATALOG[key]["name"].split(" (")[0] if key in imbuing.CATALOG else key


def _gear_payload(name: str, access: dict) -> dict:
    prices = _imb_prices(access, name)
    items = store.gear_list(name)
    for it in items:
        it["kind_name"] = imbuing.GEAR_KINDS.get(it["kind"], it["kind"])
        it["charges"] = [_charge_view(c) for c in it["charges"]]
        it["hourly"] = sum(c["hourly"] for c in it["charges"])
    life = store.lifetime_for([i["id"] for i in items])
    for it in items:  # 0.32.2: horas acumuladas por tipo de imbuement (só cresce)
        it["lifetime"] = [{"imbuement": k, "label": _life_label(k), "hours": round(h, 2)}
                          for k, h in sorted(life.get(it["id"], {}).items(), key=lambda kv: -kv[1]) if h > 0]
        it["lifetime_hours"] = round(sum(x["hours"] for x in it["lifetime"]), 2)
    sets = store.set_list(name)
    by_id = {i["id"]: i for i in items}
    for s in sets:
        s["items"] = [by_id[g]["name"] for g in s["gear_ids"] if g in by_id]
        s["hourly"] = sum(by_id[g]["hourly"] for g in s["gear_ids"] if g in by_id)
        s["slots"] = sum(len(by_id[g]["charges"]) for g in s["gear_ids"] if g in by_id)
    return {"items": items, "sets": sets, "prices": prices}


@app.get("/api/gear/catalog")
def gear_catalog(_: dict = Depends(require_session)):
    return {"imbuements": list(imbuing.CATALOG.values()), "kinds": imbuing.GEAR_KINDS, "tiers": imbuing.TIERS,
            "fees": imbuing.SHRINE_FEE, "hours": imbuing.HOURS, "accessories": list(imbuing.ACCESSORIES.values()),
            "allowed": {k: imbuing.allowed_imbuements(k) for k in imbuing.GEAR_KINDS}, "items": IMB_ITEMS,
            "max_slots": imbuing.MAX_SLOTS, "elements": list(imbuing.ELEMENTS), "blocks": imbuing.ELEMENT_BLOCKS,
            "known": [[i["name"], i["kind"], i["slots"], i["elements"]] for i in imbuing.known_items()]}


@app.get("/api/gear/{name}")
def gear_get(name: str, access: dict = Depends(require_session)):
    _gear_guard(name, access)
    return _gear_payload(name, access)


class GearPriceIn(BaseModel):
    item: Annotated[str, Field(max_length=60)]
    price: int | None = Field(default=None, ge=0, le=2_000_000_000)


@app.post("/api/gear/{name}/price")
def gear_price(name: str, body: GearPriceIn, access: dict = Depends(require_session)):
    _gear_guard(name, access)
    if body.item not in IMB_ITEMS:
        raise HTTPException(422, "Item desconhecido.")
    store.imb_price_set(access["key"], body.item, body.price, _world_of(name))
    return {"prices": _imb_prices(access, name)}


class GearItemIn(BaseModel):
    name: Annotated[str, Field(min_length=1, max_length=60)]
    kind: Literal[tuple(imbuing.GEAR_KINDS)]  # type: ignore[valid-type]
    slots: int = Field(default=2, ge=0, le=imbuing.MAX_SLOTS)
    native: list[str] = Field(default_factory=list, max_length=12)  # efeitos que o item já traz (bloqueiam o imbuement)
    elements: list[str] = Field(default_factory=list, max_length=7)  # 0.32.2: elementos de fábrica (bloqueiam o mesmo elemento)
    catalog: str | None = None  # anel/amuleto recarregável do catálogo


def _clean_native(native: list[str]) -> list[str]:
    return [n for n in dict.fromkeys(native) if n in imbuing.CATALOG]


def _clean_elements(elements: list[str]) -> list[str]:
    return [e for e in imbuing.ELEMENTS if e in elements]


@app.post("/api/gear/{name}/item")
def gear_item_add(name: str, body: GearItemIn, access: dict = Depends(require_session)):
    _gear_guard(name, access)
    if len(store.gear_list(name)) >= 80:
        raise HTTPException(422, "Limite de itens atingido.")
    catalog = None
    if body.kind in ("ring", "amulet"):
        acc = imbuing.ACCESSORIES.get(body.catalog or "")
        if not acc or acc["kind"] != body.kind:
            raise HTTPException(422, "Escolha o anel ou amuleto da lista.")
        catalog = acc["key"]
        body.name = acc["name"]
    store.gear_add(name, " ".join(body.name.split()), body.kind, body.slots, _clean_native(body.native), catalog,
                   _clean_elements(body.elements))
    return _gear_payload(name, access)


def _my_item(name: str, gear_id: int) -> dict:
    it = store.gear_item(gear_id)
    if not it or it["name_key"] != name_key(name):
        raise HTTPException(404, "Item não encontrado.")
    return it


@app.put("/api/gear/{name}/item/{gear_id}")
def gear_item_edit(name: str, gear_id: int, body: GearItemIn, access: dict = Depends(require_session)):
    _gear_guard(name, access)
    it = _my_item(name, gear_id)
    if not it["catalog"]:  # 0.32.4: não deixa o item ficar incoerente com o que já está imbuído
        active = next(g for g in store.gear_list(name) if g["id"] == gear_id)["charges"]
        if len(active) > body.slots:
            raise HTTPException(422, "O item tem mais imbuements do que esses slots. Tire um imbuement antes de reduzir os slots.")
        clash = [ch["imbuement"] for ch in active
                 if ch["imbuement"] in imbuing.blocked_by(_clean_elements(body.elements)) or ch["imbuement"] in _clean_native(body.native)]
        if clash:
            raise HTTPException(422, "Esse efeito de fábrica bloqueia um imbuement que já está no item. Tire o imbuement antes.")
    store.gear_update(gear_id, it["name"] if it["catalog"] else " ".join(body.name.split()), body.slots, _clean_native(body.native),
                      _clean_elements(body.elements))
    return _gear_payload(name, access)


@app.delete("/api/gear/{name}/item/{gear_id}")
def gear_item_delete(name: str, gear_id: int, access: dict = Depends(require_session)):
    _gear_guard(name, access)
    _my_item(name, gear_id)
    store.gear_delete(gear_id)
    return _gear_payload(name, access)


class ImbueIn(BaseModel):
    imbuement: str
    tier: int = Field(ge=1, le=3)


def _plan_for(name: str, access: dict, imbuement: str, tier: int) -> dict:
    """Plano mais barato do imbuement; erro 422 se faltar preço (confira ANTES de encerrar o imbuement antigo)."""
    eff = _eff(_imb_prices(access, name))
    plan = imbuing.best_plan(imbuement, tier, eff, eff.get("gold token"))
    if plan["total"] is None:
        raise HTTPException(422, "Informe o preço de todos os itens desse imbuement, em Preços dos itens.")
    return plan


def _new_charge(name: str, access: dict, it: dict, imbuement: str, tier: int) -> dict:
    plan = _plan_for(name, access, imbuement, tier)
    return store.charge_add(it["id"], imbuement, tier, plan, plan["total"], imbuing.HOURS)


@app.post("/api/gear/{name}/item/{gear_id}/imbue")
def gear_imbue(name: str, gear_id: int, body: ImbueIn, access: dict = Depends(require_session)):
    _gear_guard(name, access)
    it = _my_item(name, gear_id)
    if it["catalog"]:
        raise HTTPException(422, "Anel e amuleto não levam imbuement.")
    mine = next(g for g in store.gear_list(name) if g["id"] == gear_id)
    current = [ch["imbuement"] for ch in mine["charges"]]
    err = imbuing.check_imbue(it["kind"], it["slots"], json.loads(it["native"] or "[]"), current, body.imbuement, body.tier,
                              json.loads(it.get("elements") or "[]"))
    if err:
        raise HTTPException(422, err)
    _new_charge(name, access, it, body.imbuement, body.tier)
    return _gear_payload(name, access)


@app.post("/api/gear/{name}/item/{gear_id}/recharge")
def gear_recharge(name: str, gear_id: int, access: dict = Depends(require_session)):
    """Anel/amuleto: nova recarga com silver tokens (custo pelo preço informado)."""
    _gear_guard(name, access)
    it = _my_item(name, gear_id)
    acc = imbuing.ACCESSORIES.get(it["catalog"] or "")
    if not acc:
        raise HTTPException(422, "Esse item não é recarregável.")
    if next(g for g in store.gear_list(name) if g["id"] == gear_id)["charges"]:  # só lista as recargas ativas
        raise HTTPException(409, "A recarga atual ainda está ativa. Reinicie o contador para trocar.")
    silver = _eff(_imb_prices(access, name)).get("silver token")
    if not silver:
        raise HTTPException(422, "Informe o preço do silver token.")
    cost = imbuing.accessory_charge_cost(acc["key"], silver)
    store.charge_add(gear_id, "charge:" + acc["key"], 0, {"silver_tokens": acc["silver_tokens"], "silver_price": silver},
                     cost, imbuing.accessory_hours(acc["key"]))
    return _gear_payload(name, access)


def _my_charge(name: str, charge_id: int) -> tuple[dict, dict]:
    c = store.charge_get(charge_id)
    it = store.gear_item(c["gear_id"]) if c else None
    if not c or not it or it["name_key"] != name_key(name) or c["ended_at"]:
        raise HTTPException(404, "Imbuement não encontrado.")
    return c, it


def _charge_label(it: dict, c: dict) -> str:
    if c["imbuement"].startswith("charge:"):
        return f"{it['name']} (recarga)"
    return f"{it['name']} · {imbuing.CATALOG[c['imbuement']]['name'].split(' (')[0]} {imbuing.TIERS[c['tier'] - 1]}"


class HoursIn(BaseModel):
    hours: float = Field(ge=0, le=100)


@app.post("/api/gear/{name}/charge/{charge_id}/hours")
def gear_charge_hours(name: str, charge_id: int, body: HoursIn, access: dict = Depends(require_session)):
    """"Usei e não informei": soma horas de uso a esse imbuement (entram no custo, fora de qualquer hunt)."""
    _gear_guard(name, access)
    c, it = _my_charge(name, charge_id)
    if body.hours > 0:
        store.charge_add_hours(charge_id, body.hours)
        store.usage_add(name, "manual", 0, charge_id, _charge_label(it, c), body.hours,
                        imbuing.use_cost(c["total_cost"], body.hours, c["hours_total"]), datetime.now(BRT).date().isoformat())
    return _gear_payload(name, access)


@app.post("/api/gear/{name}/charge/{charge_id}/restart")
def gear_charge_restart(name: str, charge_id: int, body: HoursIn, access: dict = Depends(require_session)):
    """Reinicia o contador (o imbuement foi refeito): as horas que sobraram se perdem, as horas extras entram no custo
    e o novo ciclo já usa os preços de hoje."""
    _gear_guard(name, access)
    c, it = _my_charge(name, charge_id)
    accessory = c["imbuement"].startswith("charge:")
    if not accessory:
        _plan_for(name, access, c["imbuement"], c["tier"])  # 0.32.4: sem preço, nada é encerrado (antes o item ficava sem o imbuement)
    if body.hours > 0:
        store.usage_add(name, "manual", 0, charge_id, _charge_label(it, c), body.hours,
                        imbuing.use_cost(c["total_cost"], body.hours, c["hours_total"]), datetime.now(BRT).date().isoformat())
        store.life_add_extra(charge_id, body.hours)  # entra no acumulado do equipamento
    store.charge_end(charge_id)
    if accessory:
        acc = imbuing.ACCESSORIES[c["imbuement"][7:]]
        silver = _eff(_imb_prices(access, name)).get("silver token") or c["plan"].get("silver_price") or 0
        store.charge_add(it["id"], c["imbuement"], 0, {"silver_tokens": acc["silver_tokens"], "silver_price": silver},
                         imbuing.accessory_charge_cost(acc["key"], silver), c["hours_total"])
    else:
        _new_charge(name, access, it, c["imbuement"], c["tier"])
    return _gear_payload(name, access)


class SwapIn(BaseModel):
    imbuement: str
    tier: int = Field(ge=1, le=3)
    hours: float = Field(default=0, ge=0, le=100)  # horas usadas do imbuement antigo que não entraram em nenhuma hunt


@app.post("/api/gear/{name}/charge/{charge_id}/swap")
def gear_charge_swap(name: str, charge_id: int, body: SwapIn, access: dict = Depends(require_session)):
    """0.32.4: troca o imbuement de um slot (outro tipo ou outro nível) de uma vez: o antigo sai, o novo entra com contador zerado."""
    _gear_guard(name, access)
    c, it = _my_charge(name, charge_id)
    if c["imbuement"].startswith("charge:"):
        raise HTTPException(422, "Anel e amuleto não levam imbuement.")
    mine = next(g for g in store.gear_list(name) if g["id"] == it["id"])
    others = [ch["imbuement"] for ch in mine["charges"] if ch["id"] != charge_id]
    err = imbuing.check_imbue(it["kind"], it["slots"], json.loads(it["native"] or "[]"), others, body.imbuement, body.tier,
                              json.loads(it.get("elements") or "[]"))
    if err:
        raise HTTPException(422, err)
    plan = _plan_for(name, access, body.imbuement, body.tier)
    if body.hours > 0:
        store.usage_add(name, "manual", 0, charge_id, _charge_label(it, c), body.hours,
                        imbuing.use_cost(c["total_cost"], body.hours, c["hours_total"]), datetime.now(BRT).date().isoformat())
        store.life_add_extra(charge_id, body.hours)
    store.charge_end(charge_id)
    store.charge_add(it["id"], body.imbuement, body.tier, plan, plan["total"], imbuing.HOURS)
    return _gear_payload(name, access)


@app.delete("/api/gear/{name}/charge/{charge_id}")
def gear_charge_remove(name: str, charge_id: int, access: dict = Depends(require_session)):
    _gear_guard(name, access)
    _my_charge(name, charge_id)
    store.charge_end(charge_id)
    return _gear_payload(name, access)


@app.get("/api/gear/{name}/plan")
def gear_plan(name: str, imbuement: str, tier: int = 3, access: dict = Depends(require_session)):
    """Quanto custa montar o imbuement e o jeito mais barato (market x gold token)."""
    _gear_guard(name, access)
    if imbuement not in imbuing.CATALOG or tier not in (1, 2, 3):
        raise HTTPException(422, "Imbuement inválido.")
    eff = _eff(_imb_prices(access, name))
    return imbuing.best_plan(imbuement, tier, eff, eff.get("gold token"))


class SetIn(BaseModel):
    id: int | None = Field(default=None, ge=1)
    name: Annotated[str, Field(min_length=1, max_length=40)]
    place_id: int | None = Field(default=None, ge=1)
    gear_ids: list[int] = Field(default_factory=list, max_length=20)


@app.post("/api/gear/{name}/set")
def gear_set_save(name: str, body: SetIn, access: dict = Depends(require_session)):
    _gear_guard(name, access)
    mine = {i["id"] for i in store.gear_list(name)}
    if any(g not in mine for g in body.gear_ids):
        raise HTTPException(422, "Item que não é seu.")
    if body.id and not any(s["id"] == body.id for s in store.set_list(name)):
        raise HTTPException(404, "Set não encontrado.")
    if body.place_id is not None and store.place(body.place_id) is None:
        raise HTTPException(404, "Hunt não encontrada.")
    if not body.id and len(store.set_list(name)) >= 40:
        raise HTTPException(422, "Limite de sets atingido.")
    store.set_save(name, body.id, " ".join(body.name.split()), body.place_id, body.gear_ids)
    return _gear_payload(name, access)


@app.delete("/api/gear/{name}/set/{set_id}")
def gear_set_delete(name: str, set_id: int, access: dict = Depends(require_session)):
    _gear_guard(name, access)
    if not any(s["id"] == set_id for s in store.set_list(name)):
        raise HTTPException(404, "Set não encontrado.")
    store.set_delete(set_id)
    return _gear_payload(name, access)


class AssignIn(BaseModel):
    kind: Literal["solo", "hunt", "boss"]
    ref_id: int = Field(ge=1)
    set_id: int | None = Field(default=None, ge=1)
    pause_minutes: int = Field(default=0, ge=0, le=1440)
    confirm: bool = False  # 0.32.6: "é esse mesmo": nas próximas vezes nessa hunt o set entra sozinho


def _session_seconds(name: str, kind: str, ref_id: int) -> tuple[int, str]:
    """(segundos jogados, dia) da sessão do personagem; 404 se não for dele."""
    nk = name_key(name)
    if kind == "solo":
        row = store.solo_session(ref_id)
    elif kind == "boss":
        row = store.boss_session(ref_id)
    else:
        row = None
        mine = next((h for h in store.hunts_for_player(name) if h["id"] == ref_id), None)
        if mine:
            mem = next((m for m in store.party_sessions_for([ref_id])[ref_id] if name_key(m["name"]) == nk), None)
            row = mem or mine
    if not row or (kind != "hunt" and row["name_key"] != nk):
        raise HTTPException(404, "Sessão não encontrada.")
    return int(row.get("duration_seconds") or 0), str(row["started_at"])[:10]


def _auto_gear_party(hunt_id: int) -> None:
    """0.32.2: lootsplit compartilhado por alguém: cada jogador Hardcore que tem set para o local da hunt (e ainda não
    escolheu outro à mão) paga o tempo dos imbuements, entra no saldo dele e no relatório semanal da party."""
    h = store.hunt(hunt_id)
    if not h or not h.get("place_id"):
        return
    for p in h["players"]:
        owner = store.char_owner(p["name"])
        if not owner or store.player_type(owner) not in _hardcore_types():
            continue
        cur = store.session_gear_one(p["name"], "hunt", hunt_id)
        if cur and not cur["auto"]:
            continue  # o próprio jogador já escolheu (ou tirou) o set
        st = _auto_set(p["name"], h["place_id"])
        if st and (not cur or cur["set_id"] != st["id"] or cur["auto"]):
            try:  # 0.38.1: a pausa que vale para ele (a própria ou a da PT)
                _apply_gear(p["name"], "hunt", hunt_id, st["id"], _effective_pause(p["name"], "hunt", hunt_id, cur), auto=True)
            except HTTPException:
                continue


def _pref_set(name: str, place_id: int | None) -> tuple[dict | None, bool]:
    """0.32.6: o set que o jogador usou nessa hunt (e se já confirmou "é esse mesmo"); sem preferência, o último set ligado ao local."""
    if not place_id:
        return None, False
    pref = store.pref_get(name, place_id)
    st = store.set_get(pref["set_id"]) if pref else None
    if st and st["name_key"] == name_key(name):
        return st, pref["confirmed"]
    return store.last_set_for_place(name, place_id), False


def _auto_set(name: str, place_id: int | None) -> dict | None:
    """Set que entra sozinho: o que o jogador confirmou para a hunt, ou o que ele ligou ao local ao montar o set."""
    st, confirmed = _pref_set(name, place_id)
    if st and (confirmed or st.get("place_id") == place_id):
        return st
    return None


def _place_of(kind: str, ref_id: int) -> int | None:
    row = store.solo_session(ref_id) if kind == "solo" else store.hunt(ref_id) if kind == "hunt" else None
    return (row or {}).get("place_id")


def _auto_gear_solo(name: str, session_id: int) -> None:
    """0.32.5: sessão solo com local definido e jogador Hardcore com set para esse local: o set entra sozinho
    (só se ele ainda não escolheu, nem tirou, o set à mão)."""
    row = store.solo_session(session_id)
    if not row or not row.get("place_id") or row.get("other_player"):
        return
    owner = store.char_owner(name)
    if not owner or store.player_type(owner) not in _hardcore_types():
        return
    cur = store.session_gear_one(name, "solo", session_id)
    if cur and not cur["auto"]:
        return
    st = _auto_set(name, row["place_id"])
    if st and (not cur or cur["set_id"] != st["id"] or cur["auto"]):
        try:
            _apply_gear(name, "solo", session_id, st["id"], cur["pause_minutes"] if cur else 0, auto=True)
        except HTTPException:
            pass


def _effective_pause(name: str, kind: str, ref_id: int, cur: dict | None = None) -> int:
    """0.38.1: a pausa que vale para o personagem: a que ele mesmo informou; senão, a da PT (quem informou primeiro)."""
    if cur is None:
        cur = store.session_gear_one(name, kind, ref_id)
    if cur and cur.get("pause_own"):
        return int(cur["pause_minutes"] or 0)
    hp = store.hunt_pause_get(kind, ref_id) if kind in ("hunt", "boss") else None
    if hp:
        return int(hp["minutes"])
    return int((cur or {}).get("pause_minutes") or 0)


def _apply_gear(name: str, kind: str, ref_id: int, set_id: int | None, pause: int, auto: bool = False,
                pause_own: bool | None = None) -> dict:
    """Debita dos imbuements do set o tempo da hunt (menos a pausa): custo proporcional às 20 horas de cada um.
    0.38.1: pause_own=None mantém a marca de antes (pausa própria ou herdada da PT)."""
    seconds, day = _session_seconds(name, kind, ref_id)
    if pause_own is None:
        old = store.session_gear_one(name, kind, ref_id)
        pause_own = bool(old and old.get("pause_own"))
    store.release_session_gear(name, kind, ref_id)
    if not set_id:
        if kind in ("hunt", "solo"):  # 0.32.2: "sem set" escolhido à mão: o automático da party não volta a mexer
            store.session_gear_save(name, kind, ref_id, None, None, pause, 0, 0, False, pause_own)
        return {"cost": 0, "hours": 0}
    st = store.set_get(set_id)
    if not st or st["name_key"] != name_key(name):
        raise HTTPException(404, "Set não encontrado.")
    hours = max(0.0, seconds / 3600 - pause / 60)
    items = {i["id"]: i for i in store.gear_list(name)}
    total = 0
    for gid in st["gear_ids"]:
        it = items.get(gid)
        for c in (it or {}).get("charges", []):
            cost = imbuing.use_cost(c["total_cost"], hours, c["hours_total"])
            store.usage_add(name, kind, ref_id, c["id"], _charge_label(it, c), hours, cost, day)
            store.charge_add_hours(c["id"], hours)
            total += cost
    store.session_gear_save(name, kind, ref_id, set_id, st["name"], pause, hours, total, auto, pause_own)
    return {"cost": total, "hours": round(hours, 2)}


@app.post("/api/gear/{name}/assign")
def gear_assign(name: str, body: AssignIn, access: dict = Depends(require_session)):
    """Liga um set a uma hunt (solo, party ou boss). O custo aparece só para o jogador, sem mudar o lucro da hunt."""
    _gear_guard(name, access)
    # 0.38.1: a pausa só vira "dele" se ele mudou o número; repetir a da PT continua herdando dela
    cur = store.session_gear_one(name, body.kind, body.ref_id)
    own = bool(cur and cur.get("pause_own")) or body.pause_minutes != _effective_pause(name, body.kind, body.ref_id, cur)
    out = _apply_gear(name, body.kind, body.ref_id, body.set_id, body.pause_minutes, pause_own=own)
    place_id = _place_of(body.kind, body.ref_id)
    if place_id:  # 0.32.6: lembra o set dessa hunt; só vale sozinho depois que o jogador confirma
        if body.set_id:
            old = store.pref_get(name, place_id)
            keep = bool(old and old["set_id"] == body.set_id and old["confirmed"])
            store.pref_set(name, place_id, body.set_id, body.confirm or keep)
        else:
            store.pref_clear(name, place_id)
    return {**out, **_gear_payload(name, access)}


class PauseIn(BaseModel):
    kind: Literal["solo", "hunt", "boss"]
    ref_id: int = Field(ge=1)
    pause_minutes: int = Field(ge=0, le=1440)


def _set_pause(name: str, kind: str, ref_id: int, pause: int, own: bool) -> dict:
    """Guarda a pausa de um personagem; com set, recalcula as horas dos imbuements."""
    cur = store.session_gear_one(name, kind, ref_id)
    if cur and cur["set_id"]:
        return _apply_gear(name, kind, ref_id, cur["set_id"], pause, auto=bool(cur["auto"]), pause_own=own)
    # sem set: guarda só a pausa. Sem escolha anterior, fica "automático": o set da hunt ainda pode entrar sozinho
    store.session_gear_save(name, kind, ref_id, None, None, pause, 0, 0, bool(cur["auto"]) if cur else True, own)
    return {"cost": 0, "hours": 0}


@app.post("/api/pause/{name}")
def session_pause(name: str, body: PauseIn, access: dict = Depends(require_session)):
    """0.38.1: a pausa da sessão vale sozinha (qualquer tipo de player): fica guardada e aparece no card ("tempo sem
    pausa"). Com um set já ligado à sessão, ela também sai das horas dos imbuements (o set é recalculado).
    Na party ela vira a pausa da PT: vale para quem ainda não informou a própria (quem informou continua com a dele)."""
    require_owner(name, access)
    seconds, _day = _session_seconds(name, body.kind, body.ref_id)
    if body.pause_minutes * 60 >= max(seconds, 1):
        raise HTTPException(422, "A pausa não pode ser maior que a duração da hunt.")
    out = _set_pause(name, body.kind, body.ref_id, body.pause_minutes, True)
    if body.kind in ("hunt", "boss"):
        h = store.hunt(body.ref_id) if body.kind == "hunt" else store.boss_hunt(body.ref_id)
        store.hunt_pause_set(body.kind, body.ref_id, body.pause_minutes, name)
        for p in (h or {}).get("players", []):
            if name_key(p["name"]) == name_key(name):
                continue
            other = store.session_gear_one(p["name"], body.kind, body.ref_id)
            if other is None or other.get("pause_own"):
                continue  # sem nada guardado, ele já lê a pausa da PT; quem informou a própria fica com ela
            try:
                _set_pause(p["name"], body.kind, body.ref_id, body.pause_minutes, False)
            except HTTPException:
                continue
    return {**out, "pause_minutes": body.pause_minutes}


@app.get("/api/gear/{name}/suggest")
def gear_suggest(name: str, place_id: int = 0, kind: str = "", ref_id: int = 0, access: dict = Depends(require_session)):
    """Qual set sugerir para a hunt (o que ele usou da última vez), se já confirmou, e o que está aplicado na sessão agora."""
    _gear_guard(name, access)
    st, confirmed = _pref_set(name, place_id)
    cur = store.session_gear_one(name, kind, ref_id) if kind in ("solo", "hunt", "boss") and ref_id else None
    pause = _effective_pause(name, kind, ref_id, cur) if kind in ("solo", "hunt", "boss") and ref_id else 0  # 0.38.1
    return {"set": st, "confirmed": confirmed,
            "current": {"set_id": cur["set_id"], "pause_minutes": pause, "auto": bool(cur["auto"])} if cur
            else ({"set_id": None, "pause_minutes": pause, "auto": True} if pause else None)}


@app.get("/api/gear/{name}/report")
def gear_report(name: str, weeks: int = 8, access: dict = Depends(require_session)):
    """Relatório semanal: horas e custo de cada item, mais o que já foi pago e ainda não foi usado."""
    _gear_guard(name, access)
    weeks = max(1, min(weeks, 52))
    today = datetime.now(BRT).date()
    start = today - timedelta(days=today.weekday() + 7 * (weeks - 1))
    rows = store.usage_report(name, start.isoformat())
    out: dict[str, dict] = {}
    for r in rows:
        d = datetime.fromisoformat(r["day"]).date()
        wk = (d - timedelta(days=d.weekday())).isoformat()
        w = out.setdefault(wk, {"week": wk, "cost": 0, "hunt_hours": 0.0, "items": {}, "_sessions": {}})
        w["cost"] += r["cost"]
        it = w["items"].setdefault(r["label"], {"label": r["label"], "hours": 0.0, "cost": 0})
        it["hours"] += r["hours"]
        it["cost"] += r["cost"]
        if r["kind"] != "manual":
            w["_sessions"][(r["kind"], r["ref_id"])] = r["hours"]
    for w in out.values():
        w["hunt_hours"] = round(sum(w.pop("_sessions").values()), 2)
        w["items"] = sorted(({**i, "hours": round(i["hours"], 2)} for i in w["items"].values()), key=lambda i: -i["cost"])
    pending = []
    for it in store.gear_list(name):
        for c in it["charges"]:
            c = _charge_view(c)
            pending.append({"label": _charge_label(it, c), "hours_used": round(c["hours_used"], 2), "hours_total": c["hours_total"],
                            "fraction": c["fraction"], "paid": c["total_cost"],
                            "unused_value": round(c["total_cost"] * (1 - c["fraction"] / 100)), "cycles": c["cycles"]})
    life = store.lifetime_for([i["id"] for i in store.gear_list(name)])
    total = [{"item": it["name"], "label": _life_label(k), "hours": round(h, 2)}
             for it in store.gear_list(name) for k, h in sorted(life.get(it["id"], {}).items(), key=lambda kv: -kv[1]) if h > 0]
    return {"weeks": sorted(out.values(), key=lambda w: w["week"], reverse=True), "pending": pending, "lifetime": total}


# ------------------------------------------------------------------ 0.32.2: relatório semanal da party
def _week_of(day: str) -> str:
    d = datetime.fromisoformat(day[:10]).date()
    return (d - timedelta(days=d.weekday())).isoformat()


def _party_weeks(name: str, weeks: int, since: str = "", only: set | None = None, sel: "DaySel | None" = None) -> list[dict]:
    """Por semana (segunda a domingo): hunts em party, horas, o que coube ao personagem, o custo dos imbuements dele
    (se tiver set) e com quem mais jogou."""
    weeks = max(1, min(weeks, 52))
    today = datetime.now(BRT).date()
    first = (today - timedelta(days=today.weekday() + 7 * (weeks - 1))).isoformat()
    nk = name_key(name)
    first = since or first  # no Excel vale o período escolhido nos Relatórios
    hunts = [h for h in store.hunts_for_player(name, -1)
             if str(h["started_at"])[:10] >= first and (only is None or h["id"] in only) and (sel is None or sel.ok(h["started_at"]))]
    gear = store.session_gear_for(name, [("hunt", h["id"]) for h in hunts])
    out: dict[str, dict] = {}
    places: dict = {}
    for h in hunts:
        wk = _week_of(str(h["started_at"]))
        w = out.setdefault(wk, {"week": wk, "hunts": 0, "seconds": 0, "profit": 0, "gear_cost": 0, "net": 0,
                                "mates": {}, "list": []})
        me = next((p for p in h["players"] if name_key(p["name"]) == nk), None)
        mine = me["profit"] if me and me.get("profit") is not None else (h.get("profit_each") or 0)
        g = gear.get(("hunt", h["id"]))
        cost = g["cost"] if g else 0
        w["hunts"] += 1
        w["seconds"] += int(h.get("duration_seconds") or 0)
        w["profit"] += mine
        w["gear_cost"] += cost
        w["net"] += mine
        for p in h["players"]:
            if name_key(p["name"]) != nk:
                m = w["mates"].setdefault(p["name"], {"name": p["name"], "hunts": 0})
                m["hunts"] += 1
        place = _place_ref(h.get("place_id"), places)
        w["list"].append({"id": h["id"], "started_at": h["started_at"], "place": place["name"] if place else None,
                          "players": h.get("players_count"), "seconds": int(h.get("duration_seconds") or 0),
                          "profit": mine, "gear_cost": cost, "set_name": g["set_name"] if g else None,
                          "mates": [p["name"] for p in h["players"] if name_key(p["name"]) != nk]})
    rows = []
    for w in sorted(out.values(), key=lambda x: x["week"], reverse=True):
        w["mates"] = sorted(w["mates"].values(), key=lambda m: (-m["hunts"], m["name"].lower()))[:8]
        w["per_hour"] = _per_hour(w["net"], w["seconds"])
        w["deducted"] = w["net"] - w["gear_cost"]  # lucro deduzido do gasto invisível (só informação)
        rows.append(w)
    return rows


@app.get("/api/party-report/{name}")
def party_report(name: str, weeks: int = 8, access: dict = Depends(require_session)):
    """Relatório semanal da party do personagem (só o dono vê, só Hardcore)."""
    _report_guard(name, access)
    return {"weeks": _party_weeks(name, weeks), "gear": store.player_type(access["key"]) in _hardcore_types()}


# ------------------------------------------------------------------ 0.33.0: 📑 Relatórios (só Player Hardcore)
REPORTS_ONLY_HARDCORE = "Os relatórios são só para o Player Hardcore. Troque o tipo em ⚙️ Configurações."
REPORT_KINDS = ("all", "hunts", "party", "solo", "boss", "drops")  # all = tudo (com bosses); hunts = party + solo
SPEND_KINDS = {"all": ("solo", "hunt", "boss"), "hunts": ("solo", "hunt"), "party": ("hunt",), "solo": ("solo",), "boss": ("boss",)}
REPORT_DAYS = (1, 7, 15, 30, 45, 90, 180, 360, 0)  # 0 = tudo; 0.38.1: 1 = hoje (diário)
EVERY_HUNT = -1  # os relatórios somam todos os lootsplits, sem o limite das listas da tela


def _report_guard(name: str, access: dict) -> None:
    require_owner(name, access)
    _require_type(access, _hardcore_types(), REPORTS_ONLY_HARDCORE)


def _since(days: int) -> str:
    """Primeiro dia do período: "7 dias" são hoje e os 6 anteriores."""
    return "" if not days else (datetime.now(BRT).date() - timedelta(days=days - 1)).isoformat()


class DaySel:
    """0.37.0: os dias de um relatório: um período (de/até) ou os dias marcados no calendário."""

    def __init__(self, since: str = "", until: str = "", dates=None):
        self.since, self.until = since or "", until or ""
        self.dates = frozenset(dates) if dates is not None else None

    def ok(self, day) -> bool:
        d = str(day)[:10]
        if self.dates is not None:
            return d in self.dates
        return (not self.since or d >= self.since) and (not self.until or d <= self.until)

    @property
    def first(self) -> str:
        return min(self.dates) if self.dates else self.since


def _pick(entries: list[dict], sel: DaySel) -> list[dict]:
    return [e for e in entries if sel.ok(e["day"])]


_MONTH = re.compile(r"20\d\d-(0[1-9]|1[0-2])")
REPORT_DATES_MAX = 400  # dias marcados de uma vez (12 meses e um pouco)


def _month_range(month: str) -> tuple[str, str]:
    y, m = int(month[:4]), int(month[5:7])
    end = date(y + (m == 12), m % 12 + 1, 1) - timedelta(days=1)
    return date(y, m, 1).isoformat(), end.isoformat()


def _report_sel(days: int, month: str, dates: str) -> tuple[DaySel, DaySel]:
    """(período do calendário, dias que entram nos números). Sem dias marcados, os números são do período todo."""
    if month:
        if not _MONTH.fullmatch(month):
            raise HTTPException(422, "Mês inválido.")
        rng = DaySel(*_month_range(month))
    else:  # sem teto: sessão com data de "amanhã" (relógio do jogo em outro fuso) também entra
        rng = DaySel(_since(days))
    if not dates:
        return rng, rng
    picked = set()
    for d in dates.split(","):
        d = d.strip()
        try:
            picked.add(date.fromisoformat(d).isoformat())
        except ValueError:
            raise HTTPException(422, "Dia inválido na seleção.")
    picked = {d for d in picked if rng.ok(d)}  # dia fora do período não entra (ex.: a tela virou a meia-noite)
    if len(picked) > REPORT_DATES_MAX:
        raise HTTPException(422, f"Escolha no máximo {REPORT_DATES_MAX} dias.")
    return rng, (DaySel(dates=picked) if picked else rng)


def _within(entries: list[dict], since: str, until: str = "") -> list[dict]:
    return [e for e in entries if (not since or e["day"] >= since) and (not until or e["day"] <= until)]


def _window(entries: list[dict]) -> dict:
    t = _totals_of(entries, 0)
    out = {k: t[k] for k in ("n", "seconds", "net", "net_h", "xp", "xp_h", "xp_n")}
    out["active_days"] = len({e["day"] for e in entries})
    return out


def _periods(entries: list[dict]) -> list[dict]:
    """Os mesmos registros somados em cada período, e no período anterior de mesmo tamanho (para comparar).
    `complete`: o histórico já existia no primeiro dia do período anterior."""
    today = datetime.now(BRT).date()
    first = min((e["day"] for e in entries), default=None)
    rows = []
    for d in REPORT_DAYS:
        row = {"days": d, "from": _since(d) or None, **_window(_within(entries, _since(d))), "prev": None}
        if d:
            start = (today - timedelta(days=2 * d - 1)).isoformat()
            end = (today - timedelta(days=d)).isoformat()
            row["prev"] = {"from": start, "to": end, "complete": bool(first) and first <= start,
                           **_window(_within(entries, start, end))}
        rows.append(row)
    return rows


def _gear_spend(name: str, since: str, kinds: tuple, refs: set | None = None, sel: DaySel | None = None) -> dict:
    """Gasto invisível do período por fonte: imbuements, anel e amuleto (cada peça e cada imbuement à parte).
    `kinds`: de onde vêm os usos (solo, hunt = party, boss). "manual" (usei e não informei) vem separado."""
    rows = store.usage_report(name, since or "0000-00-00")
    if sel is not None:  # 0.37.0: só os dias marcados no calendário
        rows = [r for r in rows if sel.ok(r["day"])]
    if refs is not None:  # 0.33.2: filtro por hunt: só o uso das sessões daquele local (o informado à mão não tem local)
        rows = [r for r in rows if (r["kind"], r["ref_id"]) in refs]
    meta = store.charge_meta([r["charge_id"] for r in rows if r["charge_id"]])
    types = {"imbuement": 0, "ring": 0, "amulet": 0}
    sources: dict[tuple, dict] = {}
    by_day: dict[str, int] = {}
    manual = {"cost": 0, "hours": 0.0}
    for r in rows:
        if r["kind"] == "manual":
            manual["cost"] += r["cost"]
            manual["hours"] += r["hours"]
            continue
        if r["kind"] not in kinds:
            continue
        m = meta.get(r["charge_id"]) if r["charge_id"] else None
        if m and m["item_kind"] in ("ring", "amulet"):
            typ = m["item_kind"]
        elif m and m["imbuement"].startswith("charge:"):
            typ = "amulet"
        else:
            typ = "ring" if str(r["label"]).endswith("(recarga)") and not m else "imbuement"
        types[typ] += r["cost"]
        s = sources.setdefault((typ, r["label"]), {"type": typ, "label": r["label"], "hours": 0.0, "cost": 0})
        s["hours"] += r["hours"]
        s["cost"] += r["cost"]
        by_day[r["day"]] = by_day.get(r["day"], 0) + r["cost"]
    total = sum(types.values())
    src = sorted(sources.values(), key=lambda s: -s["cost"])
    for s in src:
        s["hours"] = round(s["hours"], 2)
        s["share"] = round(s["cost"] * 100 / total, 1) if total else 0
    return {"total": total, "by_type": types, "sources": src, "by_day": [{"day": d, "cost": c} for d, c in sorted(by_day.items())],
            "hours": round(sum(s["hours"] for s in src), 2), "manual": {"cost": manual["cost"], "hours": round(manual["hours"], 2)}}


def _day_series(entries: list[dict]) -> list[dict]:
    days: dict[str, dict] = {}
    for e in entries:
        d = days.setdefault(e["day"], {"day": e["day"], "net": 0, "gear": 0, "xp": 0, "seconds": 0, "n": 0,
                                       "solo": 0, "party": 0, "boss": 0})
        if e.get("source") in ("solo", "party", "boss"):  # 0.37.0: o que houve no dia, para o calendário
            d[e["source"]] += 1
        d["net"] += e["net"]
        d["gear"] += e["gear"]
        d["xp"] += e["xp"]
        d["seconds"] += e["seconds"]
        d["n"] += 1
    return [days[k] for k in sorted(days)]


def _place_rows(entries: list[dict]) -> list[dict]:
    acc: dict[str, dict] = {}
    for e in entries:
        if not e.get("place"):
            continue
        a = acc.setdefault(e["place"], {"place": e["place"], "n": 0, "seconds": 0, "net": 0, "gear": 0, "xp": 0, "xp_seconds": 0})
        a["xp_seconds"] += e.get("xp_seconds", e["seconds"])
        a["n"] += 1
        a["seconds"] += e["seconds"]
        a["net"] += e["net"]
        a["gear"] += e["gear"]
        a["xp"] += e["xp"]
    rows = []
    for a in acc.values():
        a["net_h"] = _per_hour(a["net"], a["seconds"])
        a["xp_h"] = _per_hour(a["xp"], a.pop("xp_seconds"))
        rows.append(a)
    return sorted(rows, key=lambda r: -r["net"])


def _highlights(entries: list[dict], days: list[dict]) -> list[dict]:
    """Só fatos tirados dos números (nada inventado): melhor dia, maior sessão, melhor ritmo, mais longa."""
    out = []
    if days:
        best = max(days, key=lambda d: d["net"])
        out.append({"key": "best_day", "day": best["day"], "value": best["net"]})
        top_xp = max(days, key=lambda d: d["xp"])
        if top_xp["xp"] > 0:
            out.append({"key": "best_xp_day", "day": top_xp["day"], "value": top_xp["xp"]})
    long_e = [e for e in entries if e["seconds"] >= 600]
    if entries:
        b = max(entries, key=lambda e: e["net"])
        out.append({"key": "best_hunt", "day": b["day"], "value": b["net"], "place": b.get("place")})
    if long_e:
        r = max(long_e, key=lambda e: _per_hour(e["net"], e["seconds"]))
        out.append({"key": "best_rate", "day": r["day"], "value": _per_hour(r["net"], r["seconds"]), "place": r.get("place")})
        lg = max(long_e, key=lambda e: e["seconds"])
        out.append({"key": "longest", "day": lg["day"], "value": lg["seconds"], "place": lg.get("place")})
    return out


def _totals_of(entries: list[dict], gear_total: int) -> dict:
    secs = sum(e["seconds"] for e in entries)
    net = sum(e["net"] for e in entries)
    xp = sum(e["xp"] for e in entries)
    xp_times = [e.get("xp_seconds", e["seconds"]) for e in entries]
    return {"n": len(entries), "seconds": secs, "xp": xp, "xp_h": _per_hour(xp, sum(xp_times)), "xp_n": sum(1 for x in xp_times if x),
            "net": net, "net_h": _per_hour(net, secs),
            "gear": gear_total, "deducted": net - gear_total}


def _session_entries(sessions: list[dict], since: str) -> list[dict]:
    out = []
    for s in sessions:
        day = str(s["started_at"])[:10]
        if since and day < since:
            continue
        out.append({"day": day, "started_at": s["started_at"], "source": s["source"], "place": (s.get("place") or {}).get("name"),
                    "seconds": int(s["duration_seconds"] or 0), "xp": int(s["xp"] or 0), "net": int(s["net_profit"]),
                    "gear": int(s["gear_cost"]), "set": (s.get("gear") or {}).get("set_name"),
                    "loot": s["loot"], "kills": s["kills"], "supplies": int(s["supplies"] or 0), "loot_value": int(s["loot_value"]),
                    "hunt_id": s.get("hunt_id"),
                    "ref": ("hunt", s["hunt_id"]) if s["source"] == "party" else ("solo", s.get("id"))})
    return out


def _lootsplit_entries(name: str, since: str, only_without_own: bool) -> list[dict]:
    """Lootsplits da party do personagem. `only_without_own`: só os que não têm Hunt Analyser dele (já contados nas sessões)."""
    nk = name_key(name)
    hunts = [h for h in store.hunts_for_player(name, EVERY_HUNT) if not since or str(h["started_at"])[:10] >= since]
    members = store.party_sessions_for([h["id"] for h in hunts])
    gear = store.session_gear_for(name, [("hunt", h["id"]) for h in hunts])
    places: dict = {}
    out = []
    for h in hunts:
        has_own = any(name_key(m["name"]) == nk for m in members.get(h["id"], []))
        if only_without_own and has_own:
            continue
        me = next((p for p in h["players"] if name_key(p["name"]) == nk), None)
        mine = me["profit"] if me and me.get("profit") is not None else (h.get("profit_each") or 0)
        g = gear.get(("hunt", h["id"]))
        cost = g["cost"] if g else 0
        pl = _place_ref(h.get("place_id"), places)
        own = next((m for m in members.get(h["id"], []) if name_key(m["name"]) == nk), None)
        out.append({"day": str(h["started_at"])[:10], "started_at": h["started_at"], "source": "party", "place": pl["name"] if pl else None,
                    "seconds": int(h.get("duration_seconds") or 0), "xp": int((own or {}).get("xp") or 0), "net": int(mine),
                    "gear": int(cost), "set": g["set_name"] if g else None, "loot": [], "kills": [], "supplies": 0, "loot_value": 0,
                    "players": h.get("players_count"), "mates": [p["name"] for p in h["players"] if name_key(p["name"]) != nk],
                    "profit": int(mine), "hunt_id": h["id"], "ref": ("hunt", h["id"]),
                    "xp_seconds": int(own.get("duration_seconds") or h.get("duration_seconds") or 0) if own else 0})
    return out


def _top_items(entries: list[dict], prices: dict, limit: int = 12) -> list[dict]:
    items = _sum_counts((it["key"], it["count"]) for e in entries for it in e["loot"])
    for it in items:
        p = prices.get(it["key"]) or {}
        it["name"] = p.get("name") or it["key"]
        it["value"] = it["count"] * (p.get("unit_price") or 0)
    return sorted(items, key=lambda it: (-it["value"], -it["count"]))[:limit]


def _top_kills(entries: list[dict], limit: int = 10) -> list[dict]:
    return _sum_counts((k["key"], k["count"]) for e in entries for k in e["kills"])[:limit]


def _mates(entries: list[dict], limit: int = 8) -> list[dict]:
    acc: dict[str, dict] = {}
    for e in entries:
        for m in e.get("mates", []):
            a = acc.setdefault(m, {"name": m, "hunts": 0, "net": 0})
            a["hunts"] += 1
            a["net"] += e["net"]
    return sorted(acc.values(), key=lambda a: (-a["hunts"], a["name"].lower()))[:limit]


def _entry_row(e: dict) -> dict:
    return {"started_at": e["started_at"], "source": e["source"], "place": e.get("place"), "seconds": e["seconds"], "xp": e["xp"],
            "net": e["net"], "gear": e["gear"], "set": e.get("set"), "players": e.get("players"), "mode": e.get("mode")}


def _boss_entries(name: str, data: dict) -> list[dict]:
    """Bosses como lançamentos dos Relatórios: cada luta uma vez só. Com lootsplit de bosses vale o que coube ao
    personagem; sem lootsplit, o loot (NPC) menos os supplies. Lootsplit sem Hunt Analyser do personagem também entra."""
    nk = name_key(name)
    hunts = {h["id"]: h for h in data["hunts"]}
    raw = {r["id"]: r for r in store.boss_sessions_for(name)}
    prints = {h["id"]: h.get("fingerprint") for h in store.boss_hunts_for(name)}
    counted: set = set()
    out = []

    def mates(h: dict) -> list[str]:
        return [p["name"] for p in h["players"] if name_key(p["name"]) != nk]

    for s in data["sessions"]:
        h = hunts.get(s.get("boss_hunt_id"))
        net = int(s["net_profit"])
        if h is not None:  # duas sessões da mesma luta: a divisão conta uma vez
            net = 0 if h["id"] in counted else int(profit_of(h, name))
            counted.add(h["id"])
        out.append({"day": str(s["started_at"])[:10], "started_at": s["started_at"], "source": "boss", "place": None,
                    "seconds": int(s["duration_seconds"] or 0), "xp": int(s["xp"] or 0), "net": net,
                    "gear": int(s["gear_cost"]), "set": (s.get("gear") or {}).get("set_name"), "mode": s["mode"],
                    "loot": s["loot"], "kills": s["kills"], "supplies": int(s["supplies"] or 0), "loot_value": int(s["loot_value"]),
                    "players": h.get("players_count") if h else None, "mates": mates(h) if h else [],
                    "ref": ("boss", s["id"]), "content_hash": (raw.get(s["id"]) or {}).get("content_hash"),
                    "fingerprint": prints.get(h["id"]) if h else None})
    for h in hunts.values():
        if h["id"] in counted:
            continue
        out.append({"day": str(h["started_at"])[:10], "started_at": h["started_at"], "source": "boss", "place": None,
                    "seconds": int(h.get("duration_seconds") or 0), "xp": 0, "xp_seconds": 0, "net": int(profit_of(h, name)),
                    "gear": 0, "set": None, "mode": "party", "loot": [], "kills": [], "supplies": 0, "loot_value": 0,
                    "players": h.get("players_count"), "mates": mates(h), "ref": ("boss_hunt", h["id"]),
                    "content_hash": None, "fingerprint": prints.get(h["id"])})
    return out


def _boss_not_in_hunts(name: str, entries: list[dict]) -> list[dict]:
    """Para o "Tudo": tira o boss que a pessoa também enviou como hunt (a mesma sessão ou o mesmo Party Hunt Analyser)."""
    hashes = {s.get("content_hash") for s in store.solo_for_player(name)}
    hashes |= {session_content_hash(s) for s in _party_rows(name, set())}
    hashes.discard(None)
    prints = {h.get("fingerprint") for h in store.hunts_for_player(name, EVERY_HUNT)} - {None}
    return [e for e in entries if e["content_hash"] not in hashes and e["fingerprint"] not in prints]


def _report_hunts(name: str, access: dict, kind: str, days: int, place: str = "",
                  rng: DaySel | None = None, sel: DaySel | None = None) -> dict:
    rng = rng or DaySel(_since(days))
    sel = sel or rng
    if kind == "solo":
        sessions, prices = _enriched_sessions(name, access, "solo")
        entries = _session_entries(sessions, "")
    elif kind == "party":
        entries = _lootsplit_entries(name, "", False)
        sessions, prices = _enriched_sessions(name, access, "party")
        by_hunt = {s["hunt_id"]: s for s in sessions if s.get("hunt_id")}
        for e in entries:  # itens e criaturas vêm do Hunt Analyser do próprio jogador, quando ele juntou
            s = by_hunt.get(e["hunt_id"])
            if s:
                e["loot"], e["kills"], e["loot_value"] = s["loot"], s["kills"], s["loot_value"]
    else:  # hunts e all: sessões do Stacker (solo + party com Hunt Analyser) + lootsplits sem Hunt Analyser do jogador
        sessions, prices = _enriched_sessions(name, access, "all")
        entries = _session_entries(sessions, "")
        splits = {e["hunt_id"]: e for e in _lootsplit_entries(name, "", False)}
        for e in entries:  # a sessão de party também diz com quem a pessoa jogou
            split = splits.get(e["hunt_id"]) if e["source"] == "party" else None
            if split:
                e["mates"], e["players"] = split["mates"], split["players"]
        entries += _lootsplit_entries(name, "", True)
        if kind == "all":  # tudo mesmo: soma também os bosses
            bosses = bosses_overview(name, access)
            extra = _boss_not_in_hunts(name, _boss_entries(name, bosses))
            prices = {**bosses["prices"], **prices}
            entries += extra
    spend_kinds = SPEND_KINDS[kind]
    counts: dict[str, int] = {}
    for e in entries:
        if e.get("place"):
            counts[e["place"]] = counts.get(e["place"], 0) + 1
    refs = None
    if place:  # filtra antes de tudo: período, comparação e panorama passam a falar só desta hunt
        entries = [e for e in entries if e.get("place") == place]
        refs = {e["ref"] for e in entries}
    periods = _periods(entries)
    months = sorted({e["day"][:7] for e in entries}, reverse=True)
    calendar = _day_series(_pick(entries, rng))
    entries = _pick(entries, sel)
    spend = _gear_spend(name, sel.first, spend_kinds, refs, sel)
    entries.sort(key=lambda e: e["started_at"])
    series = _day_series(entries)
    totals = _totals_of(entries, spend["total"])
    totals["solo"] = sum(1 for e in entries if e["source"] == "solo")
    totals["party"] = sum(1 for e in entries if e["source"] == "party")
    totals["boss"] = sum(1 for e in entries if e["source"] == "boss")
    totals["loot_value"] = sum(e["loot_value"] for e in entries)
    totals["supplies"] = sum(e["supplies"] for e in entries)
    options = [{"place": k, "n": n} for k, n in sorted(counts.items(), key=lambda kv: kv[0].lower())]
    return {"place": place or None, "place_options": options, "calendar": calendar, "months": months,
            "periods": periods, "totals": totals, "daily": series, "places": _place_rows(entries)[:10], "items": _top_items(entries, prices),
            "kills": _top_kills(entries), "highlights": _highlights(entries, series), "gear": spend,
            "mates": _mates(entries) if kind != "solo" else [], "rows": [_entry_row(e) for e in reversed(entries)][:200]}


def _report_boss(name: str, access: dict, days: int, rng: DaySel | None = None, sel: DaySel | None = None) -> dict:
    rng = rng or DaySel(_since(days))
    sel = sel or rng
    data = bosses_overview(name, access)
    sess = [s for s in data["sessions"] if sel.ok(s["started_at"])]
    entries = _boss_entries(name, data)
    periods = _periods(entries)
    months = sorted({e["day"][:7] for e in entries}, reverse=True)
    calendar = _day_series(_pick(entries, rng))
    entries = _pick(entries, sel)
    entries.sort(key=lambda e: e["started_at"])
    spend = _gear_spend(name, sel.first, ("boss",), None, sel)
    series = _day_series(entries)
    totals = _totals_of(entries, spend["total"])
    totals["loot_value"] = sum(int(s["loot_value"]) for s in sess)
    totals["supplies"] = sum(int(s["supplies"] or 0) for s in sess)
    ids = {s["id"] for s in sess}
    per_boss: dict[str, dict] = {}
    for s in sess:
        for b in s.get("bosses", []):
            p = per_boss.setdefault(b["key"], {"key": b["key"], "name": b["name"], "kills": 0, "sessions": 0})
            p["kills"] += b["count"]
            p["sessions"] += 1
    totals["boss_kills"] = sum(b["kills"] for b in per_boss.values())
    items = _sum_counts((it["key"], it["count"]) for s in sess for it in s["loot"])
    for it in items:
        p = data["prices"].get(it["key"]) or {}
        it["name"] = p.get("name") or it["key"]
        it["value"] = it["count"] * (p.get("unit_price") or 0)
    items.sort(key=lambda it: (-it["value"], -it["count"]))
    rare = [d for d in data["rare_drops"] if sel.ok(d["started_at"])]
    return {"periods": periods, "calendar": calendar, "months": months, "totals": totals, "daily": series, "places": [], "items": items[:12], "kills": [], "highlights": _highlights(entries, series),
            "gear": spend, "mates": [], "bosses": sorted(per_boss.values(), key=lambda b: (-b["kills"], b["name"]))[:12],
            "rare": [{"name": d.get("name") or d.get("item"), "boss": d.get("boss"), "value": d.get("value", 0), "day": str(d["started_at"])[:10]}
                     for d in rare][:12],
            "rows": [_entry_row(e) for e in reversed(entries)][:200]}


def _vault_rows(data: dict) -> list[dict]:
    rows = []
    for owner in (*data["hunts"], *data["sessions"]):
        for d in (owner.get("vault") or {}).get("drops", []):
            rows.append(d)
    return rows


def _report_drops(name: str, access: dict, days: int, rng: DaySel | None = None, sel: DaySel | None = None) -> dict:
    rng = rng or DaySel(_since(days))
    sel = sel or rng
    sessions, prices = _enriched_sessions(name, access, "all")
    every = _session_entries(sessions, "")
    entries = _pick(every, sel)
    items = _top_items(entries, prices, 15)
    boss = bosses_overview(name, access)
    periods = _periods([{**e, "net": e["loot_value"], "gear": 0} for e in every]
                       + [{"day": str(b["started_at"])[:10], "net": int(b["loot_value"]), "gear": 0, "xp": int(b["xp"] or 0),
                           "seconds": int(b["duration_seconds"] or 0)} for b in boss["sessions"]])
    bsess = [s for s in boss["sessions"] if sel.ok(s["started_at"])]
    boss_items = _sum_counts((it["key"], it["count"]) for s in bsess for it in s["loot"])
    for it in boss_items:
        p = boss["prices"].get(it["key"]) or {}
        it["name"] = p.get("name") or it["key"]
        it["value"] = it["count"] * (p.get("unit_price") or 0)
    boss_items.sort(key=lambda it: (-it["value"], -it["count"]))
    rare = [d for d in boss["rare_drops"] if sel.ok(d["started_at"])]
    vault = [d for d in _vault_rows(boss) if sel.ok(d["dropped_on"])]
    by_status = {"stock": {"n": 0, "value": 0}, "sold": {"n": 0, "value": 0}, "used": {"n": 0, "value": 0}}
    for d in vault:
        b = by_status.setdefault(d["status"], {"n": 0, "value": 0})
        b["n"] += d["qty"]
        b["value"] += d["net"] if d["status"] == "sold" else d["estimate"]
    per_day: dict[str, int] = {}
    for e in entries:
        per_day[e["day"]] = per_day.get(e["day"], 0) + e["loot_value"]
    for s in bsess:
        d = str(s["started_at"])[:10]
        per_day[d] = per_day.get(d, 0) + int(s["loot_value"])
    daily = [{"day": d, "value": v} for d, v in sorted(per_day.items())]
    # 0.37.0: o calendário mostra o período todo; os números, só os dias marcados
    cal: dict[str, dict] = {}
    for e in every:
        if rng.ok(e["day"]):
            c = cal.setdefault(e["day"], {"day": e["day"], "value": 0, "n": 0})
            c["value"] += e["loot_value"]
            c["n"] += 1
    for b in boss["sessions"]:
        d = str(b["started_at"])[:10]
        if rng.ok(d):
            c = cal.setdefault(d, {"day": d, "value": 0, "n": 0})
            c["value"] += int(b["loot_value"])
            c["n"] += 1
    months = sorted({e["day"][:7] for e in every} | {str(b["started_at"])[:7] for b in boss["sessions"]}, reverse=True)
    total_items = sum(i["count"] for i in _sum_counts((it["key"], it["count"]) for e in entries for it in e["loot"]))
    return {"periods": periods, "totals": {"items": total_items, "unique": len({it["key"] for e in entries for it in e["loot"]}),
                       "loot_value": sum(e["loot_value"] for e in entries), "boss_value": sum(int(s["loot_value"]) for s in bsess),
                       "rare": len(rare), "rare_value": sum(int(d.get("value", 0)) for d in rare),
                       "vault_stock": by_status["stock"], "vault_sold": by_status["sold"], "vault_used": by_status["used"],
                       "days": len(daily), "n": len(entries) + len(bsess)},
            "daily": daily, "calendar": [cal[k] for k in sorted(cal)], "months": months,
            "items": items, "boss_items": boss_items[:12], "kills": [], "places": [],
            "rare": [{"name": d.get("name") or d.get("item"), "boss": d.get("boss"), "value": d.get("value", 0), "day": str(d["started_at"])[:10]}
                     for d in rare][:15],
            "vault": [{"item": d["item"], "qty": d["qty"], "status": d["status"], "value": d["net"] if d["status"] == "sold" else d["estimate"],
                       "day": d["dropped_on"], "by": d["dropped_by"]} for d in vault][:60],
            "highlights": [], "gear": {"total": 0, "by_type": {"imbuement": 0, "ring": 0, "amulet": 0}, "sources": [], "by_day": [],
                                       "hours": 0, "manual": {"cost": 0, "hours": 0}}, "mates": [], "rows": []}


def _report_body(name: str, access: dict, kind: str, days: int, place: str, month: str, dates: str) -> dict:
    if kind not in REPORT_KINDS:
        raise HTTPException(422, "Relatório inválido.")
    days = days if days in REPORT_DAYS else 30
    rng, sel = _report_sel(days, month, dates)
    if kind == "boss":
        body = _report_boss(name, access, days, rng, sel)
    elif kind == "drops":
        body = _report_drops(name, access, days, rng, sel)
    else:
        body = _report_hunts(name, access, kind, days, place, rng, sel)
    now = datetime.now(BRT)
    last = max([c["day"] for c in body.get("calendar") or []] + [now.date().isoformat()])
    return {"kind": kind, "days": days, "name": name, "from": rng.since or None, "to": rng.until or last,
            "month": month or None, "selection": sorted(sel.dates) if sel.dates is not None else None,
            "generated_at": now.isoformat(timespec="seconds"), "empty": not (body["totals"].get("n") or body["totals"].get("items")), **body}


@app.get("/api/reports/{name}")
def reports(name: str, kind: str = "all", days: int = 30, place: Annotated[str, Query(max_length=120)] = "",
            month: Annotated[str, Query(max_length=7)] = "", dates: Annotated[str, Query(max_length=4500)] = "",
            access: dict = Depends(require_session)):
    """📑 Relatório do personagem (party, solo, boss, drops ou tudo) com totais, séries para os gráficos, destaques e o gasto
    invisível por fonte. Só o dono, só Player Hardcore. Nada é estimado fora dos dados que o jogador enviou.
    0.37.0: `month` (AAAA-MM) troca o período por um mês; `dates` (dias marcados no calendário, separados por vírgula)
    faz os números valerem só para esses dias. `calendar` é sempre o período todo; `months`, os meses com dados."""
    _report_guard(name, access)
    return _report_body(name, access, kind, days, place, month, dates)


# ------------------------------------------------------------------ 0.37.0: link público do relatório
REPORT_LINKS_MAX = 50


class ReportLinkIn(BaseModel):
    kind: Literal["all", "hunts", "party", "solo", "boss", "drops"] = "all"
    days: int = 30
    place: Annotated[str, Field(max_length=120)] = ""
    month: Annotated[str, Field(max_length=7)] = ""
    dates: Annotated[list[str], Field(max_length=REPORT_DATES_MAX)] = []


def _public_report(r: dict) -> dict:
    """A foto que o link mostra: totais, calendário dos dias, destaques e listas. Sem nomes de outros jogadores
    (com quem jogou), sem a lista de sessões e sem nada da conta."""
    keep_days = set(r["selection"]) if r.get("selection") else None
    cal = [c for c in r.get("calendar") or [] if keep_days is None or c["day"] in keep_days]
    t = r["totals"]
    return {"kind": r["kind"], "name": r["name"], "from": r.get("from"), "to": r.get("to"), "month": r.get("month"),
            "selection": r.get("selection"), "place": r.get("place"), "generated_at": r["generated_at"],
            "totals": {k: t.get(k) for k in ("n", "seconds", "net", "net_h", "xp", "xp_h", "solo", "party", "boss", "boss_kills",
                                             "items", "unique", "rare", "rare_value", "loot_value", "boss_value") if t.get(k) is not None},
            "calendar": cal, "highlights": r.get("highlights") or [],
            "places": [{"place": p["place"], "n": p["n"], "net": p["net"], "net_h": p["net_h"]} for p in (r.get("places") or [])[:8]],
            "items": [{"name": i["name"], "count": i["count"], "value": i["value"]} for i in (r.get("items") or [])[:8]],
            "bosses": [{"name": b["name"], "kills": b["kills"]} for b in (r.get("bosses") or [])[:8]],
            "rare": [{"name": x["name"], "boss": x.get("boss"), "value": x["value"], "day": x["day"]} for x in (r.get("rare") or [])[:8]]}


@app.post("/api/reports/{name}/link")
def report_link_create(name: str, body: ReportLinkIn, access: dict = Depends(require_session)):
    """Cria um link público com uma foto do relatório (o período ou os dias marcados). Vale até o dono apagar."""
    _report_guard(name, access)
    if len(store.report_links_for(access["key"])) >= REPORT_LINKS_MAX:
        raise HTTPException(429, {"message": f"Você já tem {REPORT_LINKS_MAX} links de relatório.",
                                  "hint": "Apague alguns em 🔗 Meus links antes de criar outro."})
    r = _report_body(name, access, body.kind, body.days, body.place, body.month, ",".join(body.dates))
    if r["empty"]:
        raise HTTPException(422, "Não há nada nesses dias para compartilhar.")
    token = store.report_link_create(access["key"], name, body.kind, _public_report(r))
    return {"path": f"/r/{token}", "token": token}


@app.get("/api/report-links")
def report_links(access: dict = Depends(require_session)):
    return {"links": store.report_links_for(access["key"])}


@app.delete("/api/report-links/{token}")
def report_link_delete(token: str, access: dict = Depends(require_session)):
    if not store.report_link_delete(token, access["key"]):
        raise HTTPException(404, "Link não encontrado (talvez já tenha sido apagado).")
    return {"deleted": token}


def _report_by_token(token: str) -> dict | None:
    return store.report_link(token) if _SPLIT_TOKEN.fullmatch(token) else None


@app.get("/api/public/report/{token}")
def public_report(token: str):
    row = _report_by_token(token)
    if row is None:
        raise HTTPException(404, "Esse link não existe mais (o dono apagou).")
    return row["payload"]


@app.get("/r/{token}", include_in_schema=False)
def report_page(token: str):
    """Página do link do relatório: sem conta, sem indexar, com a prévia para Discord/WhatsApp."""
    import html as _html
    page = (WEB_DIR / "report.html").read_text(encoding="utf-8")
    row = _report_by_token(token)
    if row is not None:
        p = row["payload"]
        net = (p.get("totals") or {}).get("net")
        br = lambda d: f"{d[8:10]}/{d[5:7]}/{d[:4]}" if d else "início"  # noqa: E731
        desc = f"{p['name']} · " + (f"{len(p['selection'])} dias" if p.get("selection") else f"{br(p.get('from'))} → {br(p.get('to'))}")
        if net is not None:
            desc += f" · lucro {net:,} gp".replace(",", ".")
        page = page.replace("<!--OG-->", f'<meta property="og:title" content="Relatório · 4rt3mi5"><meta property="og:description" content="{_html.escape(desc)}"><meta property="og:type" content="website">')
    return Response(page, media_type="text/html", headers={"Cache-Control": "no-store"}, status_code=200 if row is not None else 404)


@app.get("/report.js", include_in_schema=False)
def report_script():
    return FileResponse(WEB_DIR / "report.js", media_type="text/javascript", headers={"Cache-Control": "no-cache"})


# ------------------------------------------------------------------ 0.32.2: valor da Tibia Coin (em gold coins)
TC_MAX = 100_000  # gp por 1 Tibia Coin (o jogo gira em torno de 40 mil; sobra margem)


class CoinIn(BaseModel):
    gold: int = Field(ge=0, le=TC_MAX)


def _coin_payload(name: str) -> dict:
    g = store.coin_get(name)
    return {"name": name, "gold": g, "x1": g, "x25": g * 25, "x250": g * 250}


@app.get("/api/coin/{name}")
def coin_get(name: str, access: dict = Depends(require_session)):
    require_owner(name, access)
    return _coin_payload(name)


@app.post("/api/coin/{name}")
def coin_set(name: str, body: CoinIn, access: dict = Depends(require_session)):
    """Quantas gold coins vale 1 Tibia Coin para esse personagem (0 apaga). Todas as telas convertem por esse valor."""
    require_owner(name, access)
    store.coin_set(name, body.gold)
    return _coin_payload(name)


# ------------------------------------------------------------------ 0.32.2: exportar para planilha (Excel)
EXPORT_SECTIONS = {
    "sessions": "Sessões (solo + party)", "days": "Resumo por dia", "places": "Comparação por hunt", "loot": "Itens coletados",
    "party": "Lootsplits da party", "party_weekly": "Party por semana", "xp": "XP do personagem", "bosses": "Sessões de boss",
    "gear_items": "Equipamentos e imbuements", "gear_weekly": "Imbuements por semana",
    "gear_spend": "Gasto invisível por fonte", "boss_party": "Lootsplits de bosses", "boss_items": "Itens de boss", "vault": "Cofre de drops", "rare": "Drops raros",
}
_GEAR_SECTIONS = ("gear_items", "gear_weekly", "gear_spend")
_ELEM_PT = {"physical": "Físico", "holy": "Sagrado", "earth": "Terra", "energy": "Energia", "death": "Morte", "ice": "Gelo", "fire": "Fogo"}


def _mins(seconds) -> float:
    return round((seconds or 0) / 60, 1)


def _export_sheets(name: str, access: dict, sections: list[str], tr: dict | None = None, lang: str = "", days: int = 0,
                   place: str = "", tab: str = "", sel: DaySel | None = None) -> list[tuple[str, list[str], list[list]]]:
    tr = tr or {}
    sel = sel or DaySel(_since(days))  # 0.33.0: o relatório exporta o mesmo período que mostra (0.37.0: ou os dias marcados)
    since = sel.first

    def num(v) -> str:  # número dentro de texto: vírgula decimal, como as células (en/ja usam ponto)
        s = f"{v:g}" if isinstance(v, (int, float)) else str(v)
        return s if lang in ("en", "ja") else s.replace(".", ",")
    out: list[tuple[str, list[str], list[list]]] = []
    hardcore = store.player_type(access["key"]) in _hardcore_types()
    need = {"sessions", "days", "places", "loot"} & set(sections)
    sessions, prices = _enriched_sessions(name, access, "all") if need or place else ([], {})
    only = refs = None  # filtro por hunt dos Relatórios
    if place:
        cache: dict = {}
        only = {h["id"] for h in store.hunts_for_player(name, EVERY_HUNT)
                if (_place_ref(h.get("place_id"), cache) or {}).get("name") == place}
        sessions = [s for s in sessions if (s.get("place") or {}).get("name") == place]
        refs = {("hunt", i) for i in only} | {("solo", s["id"]) for s in sessions if s["source"] == "solo"}
    sessions = [s for s in sessions if sel.ok(s["started_at"])]
    for sec in sections:
        if sec == "sessions":
            out.append(("Sessões", ["Data", "Origem", "Hunt", "Duração (min)", "XP", "Raw XP", "Balance (gp)", "Supplies (gp)",
                                    "Loot em NPC (gp)", "Lucro líquido (gp)", "XP/h", "Lucro líquido/h (gp)", "Imbuements (gp)",
                                            "Lucro deduzido do gasto invisível (gp)", "Set"],
                        [[str(s["started_at"])[:16].replace("T", " "), "party" if s["source"] == "party" else "solo",
                          (s.get("place") or {}).get("name"), _mins(s["duration_seconds"]), s["xp"], s["raw_xp"], s["balance"],
                          s["supplies"], s["loot_value"], s["net_profit"], _per_hour(s["xp"], s["duration_seconds"]),
                          _per_hour(s["net_profit"], s["duration_seconds"]), s["gear_cost"], s["net_profit"] - s["gear_cost"],
                          (s.get("gear") or {}).get("set_name")]
                         for s in reversed(sessions)]))
        elif sec == "days":
            days: dict[str, dict] = {}
            for s in sessions:
                d = days.setdefault(str(s["started_at"])[:10], {"n": 0, "sec": 0, "xp": 0, "bal": 0, "loot": 0, "gear": 0, "net": 0})
                d["n"] += 1
                d["sec"] += s["duration_seconds"]
                d["xp"] += s["xp"]
                d["bal"] += s["balance"]
                d["loot"] += s["loot_value"]
                d["gear"] += s["gear_cost"]
                d["net"] += s["net_profit"]
            out.append(("Por dia", ["Dia", "Sessões", "Horas", "XP", "XP/h", "Balance (gp)", "Loot em NPC (gp)",
                                    "Lucro líquido (gp)", "Lucro líquido/h (gp)", "Imbuements (gp)",
                                    "Lucro deduzido do gasto invisível (gp)"],
                        [[k, d["n"], round(d["sec"] / 3600, 2), d["xp"], _per_hour(d["xp"], d["sec"]), d["bal"], d["loot"],
                          d["net"], _per_hour(d["net"], d["sec"]), d["gear"], d["net"] - d["gear"]] for k, d in sorted(days.items())]))
        elif sec == "places":
            bp = _by_place(sessions)
            out.append(("Por hunt", ["Hunt", "Sessões", "Horas", "XP/h", "Balance/h (gp)", "Melhor XP/h", "Melhor balance/h (gp)"],
                        [[r["place"], r["sessions"], r["hours"], r["xp_h"], r["gold_h"], r["best_xp_h"], r["best_gold_h"]]
                         for r in (bp["rows"] if bp else [])]))
        elif sec == "loot":
            tot: dict[str, dict] = {}
            for s in sessions:
                for it in s["loot"]:
                    t = tot.setdefault(it["key"], {"count": 0, "value": 0})
                    t["count"] += it["count"]
                    t["value"] += it["value"]
            out.append(("Itens coletados", ["Item", "Quantidade", "Valor em NPC (gp)"],
                        [[k, t["count"], t["value"]] for k, t in sorted(tot.items(), key=lambda kv: -kv[1]["value"])]))
        elif sec == "party":
            nk = name_key(name)
            hunts = [h for h in store.hunts_for_player(name, EVERY_HUNT)
                     if sel.ok(h["started_at"]) and (only is None or h["id"] in only)]
            gear = store.session_gear_for(name, [("hunt", h["id"]) for h in hunts])
            places: dict = {}
            rows = []
            for h in reversed(hunts):
                me = next((p for p in h["players"] if name_key(p["name"]) == nk), None)
                mine = me["profit"] if me and me.get("profit") is not None else (h.get("profit_each") or 0)
                g = gear.get(("hunt", h["id"]))
                pl = _place_ref(h.get("place_id"), places)
                rows.append([str(h["started_at"])[:16].replace("T", " "), pl["name"] if pl else None, h.get("players_count"),
                             _mins(h.get("duration_seconds")), h.get("profit_each"), mine, g["cost"] if g else 0,
                             mine - (g["cost"] if g else 0), ", ".join(p["name"] for p in h["players"])])
            out.append(("Lootsplits", ["Data", "Hunt", "Jogadores", "Duração (min)", "Lucro por pessoa (gp)", "Seu rateio (gp)",
                                       "Imbuements (gp)", "Lucro deduzido do gasto invisível (gp)", "Quem jogou"], rows))
        elif sec == "party_weekly":
            out.append(("Party por semana", ["Semana (segunda)", "Hunts", "Horas", "Seu rateio (gp)", "Imbuements (gp)",
                                             "Lucro deduzido do gasto invisível (gp)", "Lucro líquido/h (gp)", "Quem mais jogou com você"],
                        [[w["week"], w["hunts"], round(w["seconds"] / 3600, 2), w["profit"], w["gear_cost"], w["deducted"], w["per_hour"],
                          ", ".join(f"{m['name']} ({m['hunts']})" for m in w["mates"])] for w in reversed(_party_weeks(name, 52, since, only, sel))]))
        elif sec == "xp":
            ch = _xp_charts(name)
            out.append(("XP por dia", ["Dia", "XP ganha"], [[d["day"], d["gain"]] for d in ch["daily"]]))
            out.append(("XP por mês", ["Mês", "XP ganha"], [[m["month"], m["gain"]] for m in ch["monthly"]]))
            out.append(("XP por trimestre", ["Trimestre", "XP ganha"], [[q["quarter"], q["gain"]] for q in ch["quarterly"]]))
        elif sec == "bosses":
            out.append(("Bosses", ["Data", "Modo", "Duração (min)", "XP", "Balance (gp)", "Supplies (gp)"],
                        [[str(b["started_at"])[:16].replace("T", " "), b["mode"], _mins(b["duration_seconds"]), b["xp"], b["balance"],
                          b["supplies"]] for b in reversed(store.boss_sessions_for(name))
                         if sel.ok(b["started_at"])]))
        elif sec == "boss_party":
            out.append(("Lootsplits de bosses", ["Data", "Jogadores", "Duração (min)", "Lucro por pessoa (gp)", "Seu rateio (gp)",
                                                 "Quem jogou"],
                        [[str(h["started_at"])[:16].replace("T", " "), h.get("players_count"), _mins(h.get("duration_seconds")),
                          h.get("profit_each"), profit_of(h, name), ", ".join(p["name"] for p in h["players"])]
                         for h in reversed(store.boss_hunts_for(name)) if sel.ok(h["started_at"])]))
        elif sec == "gear_spend" and hardcore:
            sp = _gear_spend(name, since, SPEND_KINDS.get(tab, SPEND_KINDS["all"]), refs, sel)
            tname = {"imbuement": "Imbuement", "ring": "Anel", "amulet": "Amuleto"}
            out.append(("Gasto invisível", ["Tipo", "Fonte", "Horas", "Custo (gp)", "Parte do total (%)"],
                        [[tr.get(tname[s["type"]], tname[s["type"]]), s["label"], s["hours"], s["cost"], s["share"]] for s in sp["sources"]]
                        + [[tr.get("Total", "Total"), "", sp["hours"], sp["total"], 100 if sp["total"] else 0],
                           [tr.get("Uso fora de hunts", "Uso fora de hunts"), "", sp["manual"]["hours"], sp["manual"]["cost"], None]]))
            out.append(("Gasto invisível por dia", ["Dia", "Custo (gp)"], [[d["day"], d["cost"]] for d in sp["by_day"]]))
        elif sec in ("boss_items", "vault", "rare"):
            boss = bosses_overview(name, access)
            if sec == "boss_items":
                its = _sum_counts((it["key"], it["count"]) for s in boss["sessions"]
                                  if sel.ok(s["started_at"]) for it in s["loot"])
                rows = [[(boss["prices"].get(i["key"]) or {}).get("name") or i["key"], i["count"],
                         i["count"] * ((boss["prices"].get(i["key"]) or {}).get("unit_price") or 0)] for i in its]
                out.append(("Itens de boss", ["Item", "Quantidade", "Valor (gp)"], sorted(rows, key=lambda r: -r[2])))
            elif sec == "vault":
                out.append(("Cofre de drops", ["Dia do drop", "Item", "Quantidade", "Situação", "Valor (gp)", "Quem dropou"],
                            [[d["dropped_on"], d["item"], d["qty"], {"stock": "Em estoque", "sold": "Vendido", "used": "Usado"}.get(d["status"], d["status"]),
                              d["net"] if d["status"] == "sold" else d["estimate"], d["dropped_by"]]
                             for d in _vault_rows(boss) if sel.ok(d["dropped_on"])]))
            else:
                out.append(("Drops raros", ["Dia", "Item", "Boss", "Valor (gp)"],
                            [[str(d["started_at"])[:10], d.get("name") or d.get("item"), d.get("boss"), d.get("value", 0)]
                             for d in boss["rare_drops"] if sel.ok(d["started_at"])]))
        elif sec == "gear_items" and hardcore:
            rows = []
            items = store.gear_list(name)
            life = store.lifetime_for([i["id"] for i in items])
            for it in items:
                active = [(_charge_label(it, c), _charge_view(c)) for c in it["charges"]]
                lf = life.get(it["id"], {})
                rows.append([it["name"], tr.get(imbuing.GEAR_KINDS.get(it["kind"], it["kind"]), imbuing.GEAR_KINDS.get(it["kind"], it["kind"])), it["slots"],
                             ", ".join(tr.get(_ELEM_PT[e], _ELEM_PT[e]) for e in it["elements"]),
                             "; ".join(lbl.split(" · ")[-1] for lbl, _ in active),
                             sum(c["total_cost"] for _, c in active), sum(round(c["hours_used"], 2) for _, c in active),
                             round(sum(lf.values()), 2),
                             "; ".join(f"{_life_label(k)}: {num(round(h, 2))} h" for k, h in sorted(lf.items(), key=lambda kv: -kv[1]) if h > 0)])
            out.append(("Equipamentos", ["Item", "Tipo", "Slots", "Elementos de fábrica", "Imbuements ativos", "Pago (gp)", "Horas usadas",
                                         "Horas acumuladas", "Acumulado por imbuement"], rows))
        elif sec == "gear_weekly" and hardcore:
            rep = gear_report(name, 52, access)
            out.append(("Imbuements por semana", ["Semana (segunda)", "Horas de hunt", "Custo (gp)", "Itens"],
                        [[w["week"], w["hunt_hours"], w["cost"], "; ".join(f"{i['label']} ({num(i['hours'])} h, {format(round(i['cost']), ',').replace(',', ',' if lang in ('en', 'ja') else '.')} gp)" for i in w["items"])]
                         for w in reversed(rep["weeks"])]))
    return out


@app.get("/api/export/sections")
def export_sections(access: dict = Depends(require_session)):
    _require_type(access, _hardcore_types(), REPORTS_ONLY_HARDCORE)  # 0.33.0: relatórios e planilhas só para o Hardcore
    return {"sections": [{"key": k, "label": v} for k, v in EXPORT_SECTIONS.items()]}


_UI_LANGS = ("en", "es", "ja", "de", "pl", "fr", "ru")
_UI_DICT: dict[str, dict] = {}


def _ui_dict(lang: str) -> dict:
    """Dicionário de textos da tela (os mesmos i18n-*.json do site) para traduzir cabeçalhos da planilha."""
    if lang not in _UI_LANGS:
        return {}
    if lang not in _UI_DICT:
        try:
            _UI_DICT[lang] = json.loads((WEB_DIR / f"i18n-{lang}.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            _UI_DICT[lang] = {}
    return _UI_DICT[lang]


@app.get("/api/export/{name}")
def export_xlsx(name: str, sections: str = "", lang: str = "", days: int = 0,
                place: Annotated[str, Query(max_length=120)] = "", tab: str = "",
                month: Annotated[str, Query(max_length=7)] = "", dates: Annotated[str, Query(max_length=4500)] = "",
                access: dict = Depends(require_session)):
    """Planilha do Excel com os dados por trás dos gráficos e das listas (só o dono do personagem, só Hardcore).
    `lang`: idioma do site; abas e cabeçalhos saem nele (o que não tiver tradução fica em português).
    `days`: período (os de REPORT_DAYS); 0 = tudo."""
    _report_guard(name, access)
    chosen = [s for s in dict.fromkeys(x.strip() for x in sections.split(",")) if s in EXPORT_SECTIONS] or list(EXPORT_SECTIONS)
    days = days if days in REPORT_DAYS else 0
    _, sel = _report_sel(days, month, dates)  # 0.37.0: o mesmo mês ou os mesmos dias marcados no calendário
    d = _ui_dict(lang)
    sheets = [(d.get(n, n), [d.get(h, h) for h in heads], rows)
              for n, heads, rows in _export_sheets(name, access, chosen, d, lang, days, place, tab, sel)]
    data = xlsx_core.build(sheets)
    fname = re.sub(r"[^A-Za-z0-9_-]+", "_", name) + "-" + datetime.now(BRT).date().isoformat() + ".xlsx"
    return Response(data, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{fname}"', "Cache-Control": "no-store"})


# ------------------------------------------------------------------ 0.32.0: hunt session ao vivo (só Hardcore)
LIVE_ONLY_HARDCORE = "A sessão ao vivo é só para o Player Hardcore. Troque o tipo em ⚙️ Configurações."
LIVE_RESET = ("O Hunt Analyser parece ter sido reiniciado (o horário de início mudou). Se for uma hunt nova, "
              "confirme para abrir outra sessão ao vivo; a anterior fica salva do jeito que estava.")


class LiveIn(UploadIn):
    confirm: bool = False  # confirma que é uma hunt nova depois de o analisador ter sido reiniciado


def _live_view(row: dict | None) -> dict | None:
    """A sessão ao vivo com o ritmo de cada intervalo (diferença entre um envio e o seguinte)."""
    if not row:
        return None
    pts = store.live_points(row["id"])
    out, prev = [], None
    for p in pts:
        secs = p["duration_seconds"] - (prev["duration_seconds"] if prev else 0)
        item = {"ended_at": p["ended_at"], "duration_seconds": p["duration_seconds"], "xp": p["xp"], "balance": p["balance"],
                "interval_seconds": secs if prev else p["duration_seconds"]}
        d_xp = p["xp"] - (prev["xp"] if prev else 0)
        d_bal = p["balance"] - (prev["balance"] if prev else 0)
        item["xp_h"] = _per_hour(d_xp, secs) if secs > 0 else 0
        item["balance_h"] = _per_hour(d_bal, secs) if secs > 0 else 0
        out.append(item)
        prev = p
    row = _public(dict(row), {"key": None})
    for k in ("raw_text",):
        row.pop(k, None)
    return {"session": row, "points": out}


@app.post("/api/live")
def live_upload(body: LiveIn, access: dict = Depends(require_session)):
    """Cola o Hunt Analyser da hunt em andamento quantas vezes quiser. Cada colagem é acumulada: vale a mais
    completa e o que já foi enviado nunca se perde, mesmo que um intervalo fique sem envio."""
    _require_type(access, _hardcore_types(), LIVE_ONLY_HARDCORE)
    try:
        session = parse_solo_session(body.raw_text)
    except ParseError as e:
        raise HTTPException(422, str(e))
    name = require_uploader(body.nickname, access)
    data = session.to_dict()
    mine = store.live_same_start(name, session.started_at)
    if mine is None:
        open_row = store.live_open(name)
        if open_row and not body.confirm:
            raise HTTPException(409, {"message": LIVE_RESET, "reason": "live_reset"})
        if open_row:
            store.live_close(open_row["id"])
        if body.place_id is not None and store.place(body.place_id) is None:
            raise HTTPException(404, "Hunt não encontrada.")
        try:
            ch = lookup_character(name)
            level = ch.level if ch else None
        except HTTPException:
            level = None
        row, created = store.live_start(name, session.fingerprint(name), data, access["key"], body.raw_text,
                                        body.place_id, level)
        advanced = True
    else:
        if mine["uploader_key"] != access["key"]:
            raise HTTPException(403, "Só quem abriu a sessão ao vivo continua enviando.")
        row, advanced = store.live_update(mine["id"], name, data, body.raw_text)
        created = False
    view = _live_view(row)
    return {"created": created, "advanced": advanced, "live": view}


@app.get("/api/live/{name}")
def live_get(name: str, access: dict = Depends(require_session)):
    """A sessão ao vivo aberta do personagem (só o dono vê)."""
    require_owner(name, access)
    _require_type(access, _hardcore_types(), LIVE_ONLY_HARDCORE)
    return {"live": _live_view(store.live_open(name))}


@app.post("/api/live/{session_id}/close")
def live_close(session_id: int, access: dict = Depends(require_session)):
    exists, owner = store.uploader_of("solo_sessions", session_id)
    if not exists:
        raise HTTPException(404, "Não encontrado.")
    if owner != access["key"]:
        raise HTTPException(403, "Só quem enviou pode encerrar.")
    store.live_close(session_id)
    return {"closed": session_id}


@app.delete("/api/stacker/session/{session_id}")
def delete_solo(session_id: int, access: dict = Depends(require_session)):
    row = store.solo_session(session_id)
    _delete_own("solo_sessions", session_id, access)
    if row:  # 0.32.0: as horas dos imbuements usadas nessa sessão voltam
        store.release_session_gear(row["name"], "solo", session_id)
    return {"deleted": session_id}


# ------------------------------------------------------------------ 👑 rotação de bosses
BOSS_PRIVATE = "Os dados de bosses são privados: só o dono do personagem vê."
NOT_IN_PARTY = "Seu personagem não está nesse Party Hunt Analyser."


class BossSessionIn(BaseModel):
    raw_text: Annotated[str, Field(min_length=1, max_length=RAW_MAX)]
    nickname: Name
    mode: Literal["solo", "party"]
    for_char: Name | None = None  # 0.23.0: jogador autorizado enviando pelo dono
    hunt_id: int | None = Field(default=None, ge=1)  # 0.36.9: juntar o próprio Hunt Analyser a esta luta


class BossSplitIn(BaseModel):
    raw_text: Annotated[str, Field(min_length=1, max_length=RAW_MAX)]
    nickname: Name
    session_id: int | None = Field(default=None, ge=1)  # sessão de boss que a pessoa acabou de enviar


def _hunt_brief(h: dict) -> dict:
    return {"id": h["id"], "started_at": h["started_at"], "players_count": h["players_count"],
            "profit_each": h["profit_each"], "players": [p["name"] for p in h["players"]]}


def _link_session_to_party(row: dict) -> dict | None:
    """Sessão sem lootsplit: procura uma party de bosses do mesmo personagem no mesmo horário."""
    best = None
    for h in store.boss_hunts_for(row["name"]):
        if boss_core.overlaps(row["started_at"], row["ended_at"], h["started_at"], h["ended_at"]):
            gap = abs((datetime.fromisoformat(h["started_at"]) - datetime.fromisoformat(row["started_at"])).total_seconds())
            if best is None or gap < best[0]:
                best = (gap, h)
    if best is None:
        return None
    store.link_boss_session(row["id"], best[1]["id"])
    return best[1]


@app.post("/api/bosses/session")
def boss_session_upload(body: BossSessionIn, access: dict = Depends(require_session)):
    """Hunt Analyser de bosses (solo ou party). Fica visível só para o dono."""
    try:
        session = parse_solo_session(body.raw_text)
    except ParseError as e:
        raise HTTPException(422, str(e))
    name = require_uploader(body.nickname, access)
    switched, link, who, owner_key = None, None, None, access["key"]
    if body.for_char:  # 0.23.0: jogador autorizado enviando pelo dono
        grant = _grant_for([body.for_char], access, "boss")
        if grant is None:
            raise HTTPException(403, NO_GRANT)
        link, me = grant
        _in_link_window(link, session.started_at)
        name, owner_key, who = link["name"], link["owner_key"], _who("operator", me)
    elif body.hunt_id is not None:  # 0.36.9: "＋ Meu Hunt Analyser" no cartão da luta
        target = store.boss_hunt(body.hunt_id)
        if target is None:
            raise HTTPException(404, "Luta não encontrada (talvez tenha sido apagada).")
        got = _party_char(target["players"], name, access)
        if got is None:
            raise HTTPException(403, {"message": NOT_IN_PARTY_HUNT, "hint": "Use o personagem que estava na PT."})
        if got[0] != name:
            switched, name = name, got[0]
        if not boss_core.overlaps(session.started_at, session.ended_at, target["started_at"], target["ended_at"]):
            raise HTTPException(422, "Esse Hunt Analyser não é do horário desta luta. Confira se copiou a sessão certa.")
    else:
        other = _overlapping_char(session.started_at, session.ended_at, access, boss=True)
        if other and name_key(other) != name_key(name):
            switched, name = name, other
    _check_duplicate("boss_sessions", session.to_dict(), name, owner_key)
    if link:
        _spend_link(link)
    row, created = store.add_boss_session(name, "boss|" + session.fingerprint(name), session.to_dict(), body.mode,
                                          owner_key, who)
    if link and not created:
        store.refund_link(link["id"])
    if body.hunt_id is not None and link is None:
        if row["boss_hunt_id"] not in (None, body.hunt_id):  # 0.36.9: já está em outra luta: avisa em vez de fingir que juntou
            other = store.boss_hunt(row["boss_hunt_id"])
            raise HTTPException(409, {"message": "Essa sessão já está juntada a outra luta.",
                                      "hint": f"Luta de {other['started_at'][:16].replace('T', ' ')}." if other else ""})
        store.link_boss_session(row["id"], body.hunt_id)
        row["boss_hunt_id"] = body.hunt_id
    hunt = store.boss_hunt(row["boss_hunt_id"]) if row["boss_hunt_id"] else _link_session_to_party(row)
    mine = link is None
    return {"created": created, "session_id": row["id"], "mode": row["mode"],
            "bosses": boss_core.bosses_in(session.kills),
            "rare": _session_rare(session, True, access) if created and mine else [],
            "party": _hunt_brief(hunt) if hunt else None, "rewards": grant_rewards(access["key"]) if mine else [],
            "saved_as": name, "switched_from": switched, "for_owner": not mine}


@app.post("/api/bosses/lootsplit")
def boss_lootsplit(body: BossSplitIn, access: dict = Depends(require_session)):
    """Lootsplit de bosses: aparece na aba de bosses de todos da PT e puxa as sessões deles do mesmo horário."""
    report = _parse_party(body.raw_text)
    require_uploader(body.nickname, access)
    got = _party_char(report["players"], body.nickname, access)  # 0.23.0: troca sozinho para o personagem da PT
    if got is None:
        grant = _grant_for([p["name"] for p in report["players"]], access, "boss")
        if grant is None:
            raise HTTPException(403, {"message": NOT_IN_PARTY, "hint": NOT_IN_PARTY_HINT})
        link, me = grant
        _in_link_window(link, report["started_at"])
        _spend_link(link)
        hunt, created = store.add_boss_hunt(report, link["name"], link["owner_key"], via="operator")
        tagged = store.set_tag("boss", hunt["id"], link["name"], "other", True, me, access["key"])
        if not (created or tagged):
            store.refund_link(link["id"])
        linked = _link_party_sessions(report, hunt)
        return {"created": created, "hunt": _public(store.boss_hunt(hunt["id"]), access), "linked": linked, "rewards": [],
                "saved_as": link["name"], "for_owner": True}
    uploader, switched = got
    own = None
    if body.session_id is not None:
        own = store.boss_session(body.session_id)
        if own is None:
            raise HTTPException(404, "Sessão de boss não encontrada.")
        if own["uploader_key"] != access["key"] or own["name_key"] not in {name_key(p["name"]) for p in report["players"]}:
            raise HTTPException(403, "Essa sessão não é sua.")
    hunt, created = store.add_boss_hunt(report, uploader, access["key"])
    linked = 0
    if own is not None and own.get("boss_hunt_id") in (None, hunt["id"]) \
            and boss_core.overlaps(own["started_at"], own["ended_at"], hunt["started_at"], hunt["ended_at"]):
        store.link_boss_session(own["id"], hunt["id"])
        linked += 1
    linked += _link_party_sessions(report, hunt)
    return {"created": created, "hunt": _public(hunt, access), "linked": linked, "rewards": grant_rewards(access["key"]),
            "saved_as": uploader, "switched_from": switched}


def _link_party_sessions(report: dict, hunt: dict) -> int:
    """Sessões de boss dos membros, do mesmo horário, ainda sem lootsplit: ficam ligadas a esta party."""
    linked = 0
    for s in store.unlinked_boss_sessions([p["name"] for p in report["players"]]):
        if boss_core.overlaps(s["started_at"], s["ended_at"], hunt["started_at"], hunt["ended_at"]):
            store.link_boss_session(s["id"], hunt["id"])
            linked += 1
    return linked


def _rare(kills, resolved, whole_session: bool, prices: dict) -> list[dict]:
    """Drops raros de boss (very/extremely rare na TibiaWiki ou item caro), com o valor pelos preços do app."""
    drops = boss_core.rare_drops(kills, resolved, whole_session,
                                 lambda k: (prices.get(k) or {}).get("unit_price") or 0)
    return [{**d, "key": d["item"], "value": d["unit"] * d["count"]} for d in drops]


def _session_rare(session, whole_session: bool, access: dict) -> list[dict]:
    """Drops raros de uma sessão recém-enviada (para a comemoração no app)."""
    if not boss_core.bosses_in(session.kills):
        return []
    resolved = [(store.resolve_item(item_key(k)), n) for k, n in session.loot]
    prices = store.price_info(list({k for k, _ in resolved}), access["key"])
    out = _rare(session.kills, resolved, whole_session, prices)
    for d in out:
        d["name"] = prices[d["key"]]["name"]
    return out


def _valued(pairs, prices: dict) -> list[dict]:
    items = _sum_counts(pairs)
    for it in items:
        it["value"] = it["count"] * prices[it["key"]]["unit_price"]
    return sorted(items, key=lambda it: (-it["value"], -it["count"]))


@app.get("/api/bosses/{name}")
def bosses_overview(name: str, access: dict = Depends(require_session)):
    """👑 Rotação de bosses do personagem: só o dono vê (e as parties em que ele estava)."""
    if not store.is_linked(access["key"], name):
        raise HTTPException(403, {"message": BOSS_PRIVATE, "hint": FORBIDDEN_HINT})
    sessions = [_public(s, access) for s in store.boss_sessions_for(name)]
    kills, loot = store.boss_details([s["id"] for s in sessions])
    solo = store.solo_for_player(name)
    s_kills, s_loot = store.solo_details([s["id"] for s in solo])
    keys = {store.resolve_item(k) for rows in (*loot.values(), *s_loot.values()) for k, _ in rows}
    prices = store.price_info(list(keys), access["key"])
    owners: dict = {}
    hunts = {h["id"]: _boss_hunt_view(h, access, owners) for h in store.boss_hunts_for(name)}
    per_boss: dict[str, dict] = {}
    rare: list[dict] = []  # 💎 histórico de drops raros

    def add_boss(b: dict, count: int, value: int, when: str, source: str) -> None:
        pb = per_boss.setdefault(b["key"], {"key": b["key"], "name": b["name"], "class": b.get("class"), "kills": 0,
                                            "value": 0, "last": None, "from_hunts": 0})
        pb["kills"] += count
        pb["value"] += value
        pb["last"] = max(pb["last"] or "", when)
        if source == "hunt":
            pb["from_hunts"] += count

    boss_gear = store.session_gear_for(name, [("boss", s["id"]) for s in sessions])  # 0.32.0: gastos invisíveis
    for s in sessions:
        s["kills"] = [{"key": c, "count": n} for c, n in kills[s["id"]]]
        resolved = [(store.resolve_item(k), n) for k, n in loot[s["id"]]]
        s["loot"] = _valued(resolved, prices)
        s["loot_value"] = sum(it["value"] for it in s["loot"])
        g = boss_gear.get(("boss", s["id"]))
        s["gear"] = {"set_id": g["set_id"], "set_name": g["set_name"], "pause_minutes": g["pause_minutes"],
                     "hours": g["hours"], "cost": g["cost"], "auto": bool(g["auto"])} if g else None
        s["gear_cost"] = g["cost"] if g else 0
        s["net_profit"] = s["loot_value"] - s["supplies"]
        s["bosses"] = boss_core.bosses_in(kills[s["id"]])
        split = boss_core.attribute_loot(kills[s["id"]], resolved, whole_session=True)
        rest = sum(n * prices[k]["unit_price"] for k, n in split.pop("_outros", []))
        for b in s["bosses"]:
            v = sum(n * prices[k]["unit_price"] for k, n in split.get(b["key"], []))
            if len(s["bosses"]) == 1:
                v += rest  # um boss só na sessão: todo o loot é dele
            add_boss(b, b["count"], v, s["started_at"], "boss")
        for d in _rare(kills[s["id"]], resolved, True, prices):
            rare.append({**d, "started_at": s["started_at"], "source": "boss", "session_id": s["id"]})
        h = hunts.get(s.get("boss_hunt_id"))
        s["party"] = _hunt_brief(h) if h else None

    # Bosses mortos em sessões comuns do Hunt Session Stacker: loot estimado (itens exclusivos do boss).
    from_hunts = []
    for s in solo:
        found = boss_core.bosses_in(s_kills[s["id"]])
        if not found:
            continue
        resolved = [(store.resolve_item(k), n) for k, n in s_loot[s["id"]]]
        split = boss_core.attribute_loot(s_kills[s["id"]], resolved, whole_session=False)
        items = _valued(((k, n) for b in found for k, n in split.get(b["key"], [])), prices)
        for b in found:
            add_boss(b, b["count"], sum(n * prices[k]["unit_price"] for k, n in split.get(b["key"], [])), s["started_at"], "hunt")
        from_hunts.append({"session_id": s["id"], "started_at": s["started_at"], "bosses": found, "items": items,
                           "value": sum(it["value"] for it in items)})
        for d in _rare(s_kills[s["id"]], resolved, False, prices):
            rare.append({**d, "started_at": s["started_at"], "source": "hunt", "session_id": s["id"]})

    # 0.23.0: nome da rotação (pelos bosses mortos) e 🗃️ cofre de cada lootsplit / sessão sem lootsplit
    vault_h = store.vault("hunt", list(hunts))
    for h in hunts.values():
        linked = store.boss_sessions_of_hunt(h["id"])
        h["members"] = [m["name"] for m in linked]
        h_kills, _ = store.boss_details([m["id"] for m in linked])
        h["rotation"] = rot.identify([k for ks in h_kills.values() for k in ks])
        # 0.36.9: o nome dos bosses da luta (de todas as sessões juntadas; sem as quantidades de ninguém)
        h["boss_names"] = sorted({b["name"] for ks in h_kills.values() for b in boss_core.bosses_in(ks)})
        subs = [n for n, t in (h.get("tags") or {}).items() if t.get("sub")]
        h["vault"] = _vault_view({"kind": "hunt", "id": h["id"], "members": [p["name"] for p in h["players"]], "subs": subs,
                                  "day": h["started_at"]}, vault_h[h["id"]], access)
    solo_ids = [s["id"] for s in sessions if not s.get("boss_hunt_id") or s["boss_hunt_id"] not in hunts]
    vault_s = store.vault("session", solo_ids)
    for s in sessions:
        s["rotation"] = rot.identify(kills[s["id"]])
        if s["id"] in vault_s:
            s["vault"] = _vault_view({"kind": "session", "id": s["id"], "members": [s["name"]], "subs": [],
                                      "day": s["started_at"]}, vault_s[s["id"]], access)
    by_day: dict[tuple, list] = {}
    for s in sessions:
        by_day.setdefault((s["started_at"][:10], s["mode"]), []).append(s)
    rotations_by_day = []
    for (day, mode), ss in sorted(by_day.items(), reverse=True):
        r = rot.identify([k for s in ss for k in kills[s["id"]]])
        if r:
            rotations_by_day.append({"day": day, "mode": mode, "name": r["name"], "groups": r["groups"],
                                     "sessions": len(ss), "balance": sum(s["balance"] for s in ss)})
    _mark_boss_dups(list(hunts.values()))
    linked_hunts = {s["boss_hunt_id"] for s in sessions if s.get("boss_hunt_id")}
    sessions_profit = sum(s["balance"] for s in sessions if s.get("boss_hunt_id") not in hunts)
    party_profit = sum(profit_of(h, name) for h in hunts.values())  # considera as regras de divisão
    hunts_value = sum(x["value"] for x in from_hunts)
    secs = sum(s["duration_seconds"] for s in sessions)
    totals = {
        "sessions": len(sessions), "solo": sum(1 for s in sessions if not s.get("boss_hunt_id")),
        "party": sum(1 for s in sessions if s.get("boss_hunt_id")), "parties": len(hunts),
        "boss_kills": sum(b["kills"] for b in per_boss.values()),
        "duration_seconds": secs, "xp": sum(s["xp"] for s in sessions),
        "supplies": sum(s["supplies"] for s in sessions), "balance": sum(s["balance"] for s in sessions),
        "loot_value": sum(s["loot_value"] for s in sessions),
        "sessions_profit": sessions_profit, "party_profit": party_profit, "hunts_value": hunts_value,
        "profit": sessions_profit + party_profit + hunts_value,
        "profit_per_hour": _per_hour(sessions_profit + party_profit, secs),
    }
    all_items = _valued(((it["key"], it["count"]) for s in sessions for it in s["loot"]), prices)
    # 💰 itens de boss que nenhum NPC compra: a pessoa informa o preço (entra na média de todos)
    boss_keys = {it["key"] for it in all_items} | {it["key"] for x in from_hunts for it in x["items"]}
    no_npc = sorted((k for k in boss_keys if not prices[k]["npc_price"] and prices[k].get("source") != "moeda"),
                    key=lambda k: (bool(prices[k]["unit_price"]), prices[k]["name"]))
    return {"name": name, "totals": totals, "bosses": sorted(per_boss.values(), key=lambda b: (-b["kills"], b["name"])),
            "sessions": sessions, "hunts": sorted(hunts.values(), key=lambda h: h["started_at"], reverse=True),
            "linked_hunts": len(linked_hunts), "from_hunts": from_hunts, "items": all_items, "prices": prices,
            "rare_drops": sorted(rare, key=lambda d: d["started_at"], reverse=True),
            "no_npc": no_npc, "unpriced": sum(1 for k in no_npc if not prices[k]["unit_price"]),
            "rotations": rotations_by_day, "fee": rot.fee_rule()}


def _near(a: str, b: str, minutes: int = 3) -> bool:
    return abs((datetime.fromisoformat(a) - datetime.fromisoformat(b)).total_seconds()) <= minutes * 60


def _mark_boss_dups(hunts: list[dict]) -> None:
    """0.36.9: dois da PT colaram o mesmo Party Hunt Analyser (mesma PT, horários que se cruzam): avisa na luta repetida."""
    ordered = sorted(hunts, key=lambda h: h["id"])
    for i, h in enumerate(ordered):
        team = {name_key(p["name"]) for p in h["players"]}
        for o in ordered[:i]:
            if {name_key(p["name"]) for p in o["players"]} == team and _near(h["started_at"], o["started_at"]) \
                    and _near(h["ended_at"], o["ended_at"]):  # início e fim quase iguais (lutas em sequência não contam)
                h["dup_of"] = o["id"]
                break


@app.get("/api/bosses/{name}/pending")
def bosses_pending(name: str, access: dict = Depends(require_session)):
    """0.36.9: lootsplits de bosses do personagem, leves, para os acertos pendentes do Início e a bolinha do menu."""
    if not store.is_linked(access["key"], name):
        raise HTTPException(403, {"message": BOSS_PRIVATE, "hint": FORBIDDEN_HINT})
    owners: dict = {}
    hunts = [_boss_hunt_view(h, access, owners) for h in store.boss_hunts_for(name)]
    vault_h = store.vault("hunt", [h["id"] for h in hunts])  # os acertos do cofre de cada luta também contam
    for h in hunts:
        subs = [n for n, t in (h.get("tags") or {}).items() if t.get("sub")]
        h["vault"] = _vault_view({"kind": "hunt", "id": h["id"], "members": [p["name"] for p in h["players"]], "subs": subs,
                                  "day": h["started_at"]}, vault_h[h["id"]], access)
    return {"hunts": hunts}


def _delete_own_boss(table: str, row_id: int, access: dict) -> None:
    exists, owner = store.boss_uploader(table, row_id)
    if not exists:
        raise HTTPException(404, "Não encontrado (talvez já tenha sido apagado).")
    if owner != access["key"]:
        raise HTTPException(403, "Só quem enviou pode apagar.")
    if table == "boss_hunts":  # 0.36.9: não apaga o que os outros guardaram no cofre da luta
        foreign = store.vault_foreign_records("hunt", row_id, access["key"])
        if foreign:
            raise HTTPException(409, {"message": f"Outros membros têm {foreign} registro(s) no cofre desta luta.",
                                      "hint": "Peça para apagarem os registros deles antes, ou mantenha a luta."})
    else:  # 0.36.9: as horas dos imbuements usadas na sessão voltam
        store.release_ref_gear("boss", row_id)
    store.delete_boss(table, row_id)


@app.delete("/api/bosses/session/{session_id}")
def delete_boss_session(session_id: int, access: dict = Depends(require_session)):
    _delete_own_boss("boss_sessions", session_id, access)
    return {"deleted": session_id}


def _require_boss_member(hunt_id: int, access: dict) -> None:
    """Lootsplit de boss é privado: só quem tem personagem da PT mexe nele."""
    h = _load_hunt("boss", hunt_id)
    if not any(store.is_linked(access["key"], p["name"]) for p in h["players"]):
        raise HTTPException(403, {"message": BOSS_PRIVATE, "hint": FORBIDDEN_HINT})


@app.post("/api/bosses/hunt/{hunt_id}/rules")
def boss_hunt_rules(hunt_id: int, body: RulesIn, access: dict = Depends(require_session)):
    _require_boss_member(hunt_id, access)
    return _set_rules("boss", hunt_id, body, access)


@app.post("/api/bosses/hunt/{hunt_id}/paid")
def boss_hunt_paid(hunt_id: int, body: PaidIn, access: dict = Depends(require_session)):
    _require_boss_member(hunt_id, access)
    return _set_paid("boss", hunt_id, body, access)


@app.post("/api/bosses/hunt/{hunt_id}/input")
def boss_hunt_input(hunt_id: int, body: MemberRawIn, access: dict = Depends(require_session)):
    """0.36.7: Input Analyser de um membro da PT na luta de boss (só Player Hardcore). Salvou, não edita."""
    _require_type(access, _sharing_types(), INPUT_ONLY_HARDCORE)
    _require_boss_member(hunt_id, access)
    h = _load_hunt("boss", hunt_id)
    require_uploader(body.nickname, access)
    got = _party_char(h["players"], body.nickname, access)
    if got is None:
        raise HTTPException(403, {"message": NOT_IN_PARTY_HUNT, "hint": "Use o personagem que estava na PT."})
    name = got[0]
    data = _parse_input(body.raw_text)
    peers = [i["total"] for i in store.inputs_for("boss", [hunt_id])[hunt_id] if name_key(i["name"]) != name_key(name)]
    _check_low_input(data, h.get("duration_seconds"), peers, body.confirm)
    row, created = store.add_input("boss", hunt_id, name, data, access["key"])
    if not created:
        raise HTTPException(409, INPUT_LOCKED)
    return {"input": _input_view(row), "hunt": _hunt_payload("boss", hunt_id, access)}


@app.delete("/api/bosses/hunt/{hunt_id}")
def delete_boss_hunt(hunt_id: int, access: dict = Depends(require_session)):
    _delete_own_boss("boss_hunts", hunt_id, access)
    return {"deleted": hunt_id}


@app.post("/api/bosses/hunt/{hunt_id}/tags")
def boss_hunt_tags(hunt_id: int, body: TagIn, access: dict = Depends(require_session)):
    _require_boss_member(hunt_id, access)
    return _set_tags("boss", hunt_id, body, access)


@app.post("/api/bosses/hunt/{hunt_id}/claim")
def boss_hunt_claim(hunt_id: int, access: dict = Depends(require_session)):
    _require_boss_member(hunt_id, access)
    return _claim("boss", hunt_id, access)


# ------------------------------------------------------------------ 0.23.0: 🗃️ cofre da rotação de bosses
VAULT_ITEM_MAX = 60
VAULT_GP_MAX = 100_000_000_000
NOT_VAULT_OWNER = "Só quem registrou esse drop ou quem está com ele pode alterar."


def _vault_ref(kind: str, ref_id: int, access: dict) -> dict:
    """Quem estava na rotação (os membros da divisão) e o dia do drop. Só quem estava lá mexe no cofre."""
    if kind == "hunt":
        h = store.boss_hunt(ref_id)
        if h is None:
            raise HTTPException(404, "Lootsplit não encontrado (talvez tenha sido apagado).")
        members = [p["name"] for p in h["players"]]
        tags = _tags_view(h["players"], store.tags_for("boss", [ref_id])[ref_id], _registered_subs(members, "boss"))
        subs = [n for n, t in tags.items() if t.get("sub")]
        day = h["started_at"]
    elif kind == "session":
        s = store.boss_session(ref_id)
        if s is None:
            raise HTTPException(404, "Sessão de boss não encontrada.")
        members, subs, day = [s["name"]], [], s["started_at"]
    else:
        raise HTTPException(404, "Não encontrado.")
    if not any(store.is_linked(access["key"], m) for m in members):
        raise HTTPException(403, {"message": BOSS_PRIVATE, "hint": FORBIDDEN_HINT})
    return {"kind": kind, "id": ref_id, "members": members, "subs": subs, "day": day}


def _transfers_with_paid(transfers: list[dict], paid: dict) -> list[dict]:
    for t in transfers:
        p = paid.get((name_key(t["payer"]), name_key(t["receiver"])))
        t["paid_at"] = p["paid_at"] if p and p["amount"] == t["amount"] else None
    return transfers


def _vault_view(ref: dict, data: dict, access: dict) -> dict:
    """Cofre de uma rotação: drops (estoque/vendido/usado), conjuntos usados e quem paga quem."""
    members, n = ref["members"], len(ref["members"])
    paid_d = store.payments_of("drop", [d["id"] for d in data["drops"]])
    paid_c = store.payments_of("craft", [c["id"] for c in data["crafts"]])
    drops = []
    for d in data["drops"]:
        fee = rot.market_fee(d["sold_total"] or 0, d["sold_at"]) if d["status"] == "sold" and d["market_fee"] else 0
        net = (d["sold_total"] or 0) - fee if d["status"] == "sold" else 0
        # chave do item: #número + dia do drop (vários itens iguais ficam distinguíveis)
        drops.append({"id": d["id"], "code": f"#{d['id']}", "dropped_on": d.get("dropped_on") or ref["day"][:10],
                      "item": d["item"], "qty": d["qty"], "dropped_by": d["dropped_by"], "price_each": d["price_each"],
                      "estimate": (d["price_each"] or 0) * d["qty"], "status": d["status"], "sold_total": d["sold_total"],
                      "market_fee": bool(d["market_fee"]), "fee": fee, "net": net, "each": net // n if n else 0,
                      "sold_at": d["sold_at"], "craft_id": d["craft_id"], "set": rot.set_of(d["item"]),
                      "can_edit": d["owner_key"] == access["key"] or store.is_linked(access["key"], d["dropped_by"]),
                      "can_delete": d["owner_key"] == access["key"],
                      "created_at": d["created_at"],
                      "transfers": _transfers_with_paid(rot.shares(net, members, d["dropped_by"]), paid_d[d["id"]])})
    crafts = []
    for c in data["crafts"]:
        s = rot.SETS[c["set_key"]]
        cost = sum(int(b["cost"]) for b in c["bought"])
        fee = rot.market_fee(c["sold_total"] or 0, c["sold_at"]) if c["sold_total"] and c["market_fee"] else 0
        net = (c["sold_total"] or 0) - fee - cost if c["sold_total"] else 0
        crafts.append({"id": c["id"], "set": c["set_key"], "label": s["label"], "result": c["result"], "seller": c["seller"],
                       "bought": c["bought"], "cost": cost, "sold_total": c["sold_total"], "market_fee": bool(c["market_fee"]),
                       "fee": fee, "net": net, "each": net // n if n and net > 0 else 0,
                       "per_item": net // len(s["items"]) if net > 0 else 0, "sold_at": c["sold_at"],
                       "used": [{"id": d["id"], "code": f"#{d['id']}", "item": d["item"], "dropped_by": d["dropped_by"],
                                 "dropped_on": d.get("dropped_on") or ref["day"][:10]}
                                for d in data["drops"] if d["craft_id"] == c["id"]],
                       "can_edit": c["owner_key"] == access["key"] or store.is_linked(access["key"], c["seller"]),
                       "can_delete": c["owner_key"] == access["key"],
                       "transfers": _transfers_with_paid(rot.shares(net, members, c["seller"]), paid_c[c["id"]])})
    sets = {}
    for key, s in rot.SETS.items():
        have = {i: sum(d["qty"] for d in data["drops"] if d["status"] == "stock" and d["item"] == i) for i in s["items"]}
        if any(have.values()):
            sets[key] = {"label": s["label"], "have": have, "missing": [i for i in s["items"] if not have[i]],
                         "results": s["results"], "npc": s["npc"]}
    return {"ref": {"kind": ref["kind"], "id": ref["id"]}, "members": members, "subs": ref["subs"], "day": ref["day"],
            "drops": drops, "crafts": crafts, "sets": sets}


def _vault_payload(kind: str, ref_id: int, access: dict) -> dict:
    ref = _vault_ref(kind, ref_id, access)
    return _vault_view(ref, store.vault(kind, [ref_id])[ref_id], access)


class VaultDropIn(BaseModel):
    item: Annotated[str, Field(min_length=2, max_length=VAULT_ITEM_MAX)]
    qty: int = Field(default=1, ge=1, le=1000)
    dropped_by: Name
    price_each: int | None = Field(default=None, ge=0, le=VAULT_GP_MAX)
    dropped_on: date | None = None  # dia do drop (padrão: o dia da rotação)


class VaultDropEdit(BaseModel):
    action: Literal["price", "sell", "stock"]
    price_each: int | None = Field(default=None, ge=0, le=VAULT_GP_MAX)
    sold_total: int | None = Field(default=None, ge=1, le=VAULT_GP_MAX)
    market_fee: bool = False


class BoughtIn(BaseModel):
    item: Annotated[str, Field(min_length=2, max_length=VAULT_ITEM_MAX)]
    cost: int = Field(ge=0, le=VAULT_GP_MAX)


class VaultCraftIn(BaseModel):
    set: Literal["crypt"]
    drop_ids: Annotated[list[int], Field(max_length=10)] = []
    bought: Annotated[list[BoughtIn], Field(max_length=10)] = []
    result: Annotated[str, Field(max_length=VAULT_ITEM_MAX)] | None = None
    seller: Name
    sold_total: int | None = Field(default=None, ge=1, le=VAULT_GP_MAX)
    market_fee: bool = False


class VaultCraftEdit(BaseModel):
    result: Annotated[str, Field(max_length=VAULT_ITEM_MAX)] | None = None
    sold_total: int | None = Field(default=None, ge=1, le=VAULT_GP_MAX)
    market_fee: bool = False


class VaultPaidIn(PaidIn):
    kind: Literal["drop", "craft"]
    id: int = Field(ge=1)


def _member(ref: dict, name: str, what: str) -> str:
    real = next((m for m in ref["members"] if name_key(m) == name_key(name)), None)
    if real is None:
        raise HTTPException(422, f"{name} não estava nessa rotação.")
    return real


def _clean_item(item: str) -> str:
    item = rot.canonical_item(item)
    if not _PLACE_NAME.fullmatch(item):
        raise HTTPException(422, "Use só letras, números e pontuação simples no nome do item.")
    return item


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


@app.get("/api/vault/{kind}/{ref_id}")
def vault_get(kind: str, ref_id: int, access: dict = Depends(require_session)):
    return _vault_payload(kind, ref_id, access)


@app.post("/api/vault/{kind}/{ref_id}/drops")
def vault_add_drop(kind: str, ref_id: int, body: VaultDropIn, access: dict = Depends(require_session)):
    """Registrar um drop da rotação (pode ter caído para outro membro)."""
    ref = _vault_ref(kind, ref_id, access)
    who = _member(ref, body.dropped_by, "dropped_by")
    if len(store.vault(kind, [ref_id])[ref_id]["drops"]) >= 200:
        raise HTTPException(429, "Esse cofre já tem drops demais.")
    day = body.dropped_on.isoformat() if body.dropped_on else ref["day"][:10]
    if day > (date.today() + timedelta(days=1)).isoformat() or day < "2000-01-01":
        raise HTTPException(422, "Data do drop inválida.")
    store.add_vault_drop(kind, ref_id, _clean_item(body.item), body.qty, who, body.price_each, access["key"], day)
    return _vault_payload(kind, ref_id, access)


def _own_drop(drop_id: int, access: dict, holder_ok: bool = False) -> dict:
    d = store.vault_drop(drop_id)
    if d is None:
        raise HTTPException(404, "Drop não encontrado (talvez tenha sido apagado).")
    _vault_ref(d["ref_kind"], d["ref_id"], access)
    # 0.36.9: quem está com o item muda o preço e marca a venda; apagar e desfazer continuam só com quem registrou
    if d["owner_key"] != access["key"] and not (holder_ok and store.is_linked(access["key"], d["dropped_by"])):
        raise HTTPException(403, NOT_VAULT_OWNER)
    return d


@app.post("/api/vault/drops/{drop_id}")
def vault_edit_drop(drop_id: int, body: VaultDropEdit, access: dict = Depends(require_session)):
    """Preço (só quem registrou), vendido (com ou sem a taxa do Market) ou de volta ao estoque."""
    d = _own_drop(drop_id, access, holder_ok=body.action in ("price", "sell"))
    if d["status"] == "used":
        raise HTTPException(409, "Esse drop já foi usado num conjunto. Desfaça o uso para mexer nele.")
    if body.action == "price":
        store.update_vault_drop(drop_id, price_each=body.price_each)
    elif body.action == "sell":
        if not body.sold_total:
            raise HTTPException(422, "Informe por quanto foi vendido (valor total).")
        fee = 1 if body.market_fee else 0
        same = d["status"] == "sold" and d["sold_total"] == body.sold_total and d["market_fee"] == fee
        if not same:  # 0.36.9: salvar de novo a mesma venda não muda a data nem desmarca os pagamentos
            store.update_vault_drop(drop_id, status="sold", sold_total=body.sold_total, market_fee=fee, sold_at=_now())
    else:
        store.update_vault_drop(drop_id, status="stock", sold_total=None, market_fee=0, sold_at=None)
    return _vault_payload(d["ref_kind"], d["ref_id"], access)


@app.delete("/api/vault/drops/{drop_id}")
def vault_delete_drop(drop_id: int, access: dict = Depends(require_session)):
    d = _own_drop(drop_id, access)
    if d["status"] == "used":
        raise HTTPException(409, "Esse drop já foi usado num conjunto. Desfaça o uso para mexer nele.")
    store.delete_vault_drop(drop_id)
    return _vault_payload(d["ref_kind"], d["ref_id"], access)


@app.post("/api/vault/{kind}/{ref_id}/crafts")
def vault_add_craft(kind: str, ref_id: int, body: VaultCraftIn, access: dict = Depends(require_session)):
    """Usar um conjunto (ex.: uma Crypt Rune de cada): as do estoque + as que faltaram e foram compradas."""
    ref = _vault_ref(kind, ref_id, access)
    s = rot.SETS[body.set]
    stock = {d["id"]: d for d in store.vault(kind, [ref_id])[ref_id]["drops"] if d["status"] == "stock"}
    used = {}
    for did in body.drop_ids:
        d = stock.get(did)
        if d is None or d["item"] not in s["items"] or d["item"] in used:
            raise HTTPException(422, "Escolha um item de cada tipo que está no estoque desta rotação.")
        used[d["item"]] = did
    bought = []
    for b in body.bought:
        item = rot.canonical_item(b.item)
        if item not in s["items"] or item in used or any(x["item"] == item for x in bought):
            raise HTTPException(422, "Os itens comprados precisam ser os que faltaram no conjunto.")
        bought.append({"item": item, "cost": b.cost})
    if len(used) + len(bought) != len(s["items"]):
        raise HTTPException(422, f"O conjunto precisa de um de cada: {', '.join(s['items'])}.")
    seller = _member(ref, body.seller, "seller")
    result = _clean_item(body.result) if body.result else None
    ids: list[int] = []
    try:
        for did in used.values():  # tudo conferido: separa 1 de cada do estoque
            ids.append(store.take_one_vault_drop(did))
    except ValueError:  # 0.36.9: outro toque usou a mesma runa um instante antes: devolve o que já tinha separado
        for i in ids:
            store.update_vault_drop(i, status="stock")
        raise HTTPException(409, "Esse item acabou de ser usado em outro conjunto. Atualize a tela.")
    cid = store.add_vault_craft(kind, ref_id, body.set, ids, bought, result, seller, access["key"])
    if body.sold_total:
        store.update_vault_craft(cid, sold_total=body.sold_total, market_fee=1 if body.market_fee else 0, sold_at=_now())
    return _vault_payload(kind, ref_id, access)


def _own_craft(craft_id: int, access: dict, holder_ok: bool = False) -> dict:
    c = store.vault_craft(craft_id)
    if c is None:
        raise HTTPException(404, "Não encontrado (talvez já tenha sido apagado).")
    _vault_ref(c["ref_kind"], c["ref_id"], access)
    if c["owner_key"] != access["key"] and not (holder_ok and store.is_linked(access["key"], c["seller"])):
        raise HTTPException(403, NOT_VAULT_OWNER)  # 0.36.9: quem vende marca a venda; desfazer o craft é de quem registrou
    return c


@app.post("/api/vault/crafts/{craft_id}")
def vault_edit_craft(craft_id: int, body: VaultCraftEdit, access: dict = Depends(require_session)):
    c = _own_craft(craft_id, access, holder_ok=True)
    fields = {"result": _clean_item(body.result) if body.result else c["result"]}
    if "sold_total" in body.model_fields_set:  # 0.36.9: só mexe na venda se ela veio no pedido
        fee = 1 if body.market_fee else 0
        if body.sold_total != c["sold_total"] or fee != c["market_fee"]:
            fields.update(sold_total=body.sold_total, market_fee=fee, sold_at=_now() if body.sold_total else None)
    store.update_vault_craft(craft_id, **fields)
    return _vault_payload(c["ref_kind"], c["ref_id"], access)


@app.delete("/api/vault/crafts/{craft_id}")
def vault_delete_craft(craft_id: int, access: dict = Depends(require_session)):
    c = _own_craft(craft_id, access)
    store.delete_vault_craft(craft_id)
    return _vault_payload(c["ref_kind"], c["ref_id"], access)


@app.post("/api/vault/paid")
def vault_paid(body: VaultPaidIn, access: dict = Depends(require_session)):
    """'Já paguei' / 'recebi' da parte de cada um na venda de um drop ou de um conjunto."""
    row = store.vault_drop(body.id) if body.kind == "drop" else store.vault_craft(body.id)
    if row is None:
        raise HTTPException(404, "Não encontrado (talvez já tenha sido apagado).")
    payload = _vault_payload(row["ref_kind"], row["ref_id"], access)
    items = payload["drops"] if body.kind == "drop" else payload["crafts"]
    x = next(i for i in items if i["id"] == body.id)
    t = next((t for t in x["transfers"] if name_key(t["payer"]) == name_key(body.payer)
              and name_key(t["receiver"]) == name_key(body.receiver)), None)
    if t is None:
        raise HTTPException(404, "Essa transferência não existe.")
    if not (store.is_linked(access["key"], t["payer"]) or store.is_linked(access["key"], t["receiver"])):
        raise HTTPException(403, {"message": "Só quem paga ou quem recebe pode marcar essa transferência.", "hint": FORBIDDEN_HINT})
    store.set_paid(body.kind, body.id, t["payer"], t["receiver"], t["amount"], access["key"], body.paid)
    return _vault_payload(row["ref_kind"], row["ref_id"], access)


# ------------------------------------------------------------------ 0.24.0: 👥 parties registradas e 🗃️ cofre da party
PARTY_MAX_OWNED = 20
PARTY_MAX_MEMBERS = 15
PARTY_ITEMS_MAX = 500
PARTY_PRIVATE = "Só quem é da party (titular ou substituto) vê e mexe nela."
NOT_PARTY_OWNER = "Só quem criou a party muda a formação."
ORIGIN_LABEL = {"drop": "Drop", "service": "Service", "buy": "Compra"}


class PartyMemberIn(BaseModel):
    name: Name
    role: Literal["main", "sub"] = "main"


class PartyIn(BaseModel):
    name: Annotated[str, Field(min_length=2, max_length=40)]
    kind: Literal["hunt", "boss", "both"] = "both"
    rotation: Literal["graveborn"] | None = None
    members: Annotated[list[PartyMemberIn], Field(min_length=1, max_length=PARTY_MAX_MEMBERS)]


class PartyItemIn(BaseModel):
    item: Annotated[str, Field(min_length=2, max_length=VAULT_ITEM_MAX)]
    qty: int = Field(default=1, ge=1, le=1000)
    origin: Literal["drop", "service", "buy"] = "drop"
    cost_each: int | None = Field(default=None, ge=0, le=VAULT_GP_MAX)
    holder: Name
    obtained_on: date | None = None
    note: Annotated[str, Field(max_length=80)] | None = None
    client: Name | None = None                  # service: o cliente
    rune_value: int | None = Field(default=None, ge=0, le=VAULT_GP_MAX)  # service: valor da runa (padrão: preço do cofre)


class PartyItemEdit(BaseModel):
    action: Literal["sell", "stock", "origin", "holder"]
    sold_total: int | None = Field(default=None, ge=1, le=VAULT_GP_MAX)
    market_fee: bool = False
    seller: Name | None = None
    origin: Literal["drop", "service", "buy"] | None = None
    cost_each: int | None = Field(default=None, ge=0, le=VAULT_GP_MAX)
    holder: Name | None = None
    client: Name | None = None
    rune_value: int | None = Field(default=None, ge=0, le=VAULT_GP_MAX)


class PartyPriceIn(BaseModel):
    item: Annotated[str, Field(min_length=2, max_length=VAULT_ITEM_MAX)]
    price: int | None = Field(default=None, ge=0, le=VAULT_GP_MAX)


class PartyCraftIn(BaseModel):
    set: Literal["crypt"]
    item_ids: Annotated[list[int], Field(min_length=1, max_length=10)]
    result: Annotated[str, Field(max_length=VAULT_ITEM_MAX)] | None = None
    holder: Name


class PartyCraftEdit(BaseModel):
    result: Annotated[str, Field(max_length=VAULT_ITEM_MAX)] | None = None
    sold_total: int | None = Field(default=None, ge=1, le=VAULT_GP_MAX)
    market_fee: bool = False
    seller: Name | None = None


class PartyPaidIn(PaidIn):
    kind: Literal["item", "craft", "service"]
    id: int = Field(ge=1)


def _party_access(party_id: int, access: dict) -> dict:
    p = store.party(party_id)
    if p is None:
        raise HTTPException(404, "Party não encontrada (talvez tenha sido apagada).")
    if p["owner_key"] != access["key"] and not any(store.is_linked(access["key"], m["name"]) for m in p["members"]):
        raise HTTPException(403, {"message": PARTY_PRIVATE, "hint": FORBIDDEN_HINT})
    return p


def _party_who(p: dict, name: str | None) -> str:
    real = next((m["name"] for m in p["members"] if name and name_key(m["name"]) == name_key(name)), None)
    if real is None:
        raise HTTPException(422, f"{name} não é da party {p['name']}.")
    return real


def _mains(p: dict) -> list[str]:
    return [m["name"] for m in p["members"] if m["role"] == "main"]


def _party_brief(p: dict, access: dict) -> dict:
    return {"id": p["id"], "name": p["name"], "kind": p["kind"], "rotation": p["rotation"],
            "set": party_core.ROTATION_SETS.get(p["rotation"] or ""),
            "members": p["members"], "can_edit": p["owner_key"] == access["key"], "created_at": p["created_at"]}


def _party_vault_view(p: dict, access: dict) -> dict:
    """Estoque total do cofre da party, quanto cada item vale, vendas (com quem paga quem) e crafts."""
    data = store.party_vault(p["id"])
    mains = _mains(p)
    prices = data["prices"]

    def price_of(item: str) -> int | None:
        r = prices.get(name_key(item))
        return r["price"] if r else None

    paid_i = store.payments_of("pitem", [i["id"] for i in data["items"]])
    paid_s = store.payments_of("psvc", [i["id"] for i in data["items"] if i["origin"] == "service"])
    paid_c = store.payments_of("pcraft", [c["id"] for c in data["crafts"]])
    items = []
    for i in data["items"]:
        price = price_of(i["item"])
        lo, hi = party_core.unit_range(i["origin"], i["cost_each"], price)
        out = {"id": i["id"], "code": f"#{i['id']}", "item": i["item"], "qty": i["qty"], "origin": i["origin"],
               "origin_label": ORIGIN_LABEL[i["origin"]], "cost_each": i["cost_each"], "holder": i["holder"],
               "obtained_on": i["obtained_on"], "note": i["note"], "status": i["status"], "price": price,
               "min": lo * i["qty"], "max": hi * i["qty"], "value": (price or 0) * i["qty"],
               "set": rot.set_of(i["item"]), "craft_id": i["craft_id"], "ref_price": i["ref_price"],
               "can_delete": i["owner_key"] == access["key"] or p["owner_key"] == access["key"], "created_at": i["created_at"],
               "client": i.get("client")}
        if i["origin"] == "service" and i.get("client"):
            sv = party_core.service_shares(i["cost_each"], i["qty"], mains, i["client"])
            out["service"] = {"client": i["client"], "rune_value": (i["cost_each"] or 0) * 2, "half": sv["total"],
                              "each": sv["each"], "transfers": _transfers_with_paid(sv["transfers"], paid_s[i["id"]])}
        if i["status"] == "sold":
            refunds = [(i["holder"], (i["cost_each"] or 0) * i["qty"])] if i["origin"] == "buy" else []
            s = party_core.sale(i["sold_total"], bool(i["market_fee"]), i["sold_at"], mains, i["seller"] or i["holder"], refunds)
            out.update(sold_total=i["sold_total"], market_fee=bool(i["market_fee"]), sold_at=i["sold_at"],
                       seller=i["seller"] or i["holder"], fee=s["fee"], refund=s["refund"], net=s["net"], each=s["each"],
                       transfers=_transfers_with_paid(s["transfers"], paid_i[i["id"]]))
        items.append(out)
    crafts = []
    for c in data["crafts"]:
        used = [x for x in items if x["craft_id"] == c["id"]]
        out = {"id": c["id"], "set": c["set_key"], "label": rot.SETS[c["set_key"]]["label"], "result": c["result"],
               "holder": c["holder"], "min": c["min_value"], "max": c["max_value"], "cost": c["cost"],
               "sold_total": c["sold_total"], "market_fee": bool(c["market_fee"]), "sold_at": c["sold_at"],
               "used": [{"id": u["id"], "code": u["code"], "item": u["item"], "origin": u["origin"], "cost_each": u["cost_each"],
                         "ref_price": u["ref_price"], "holder": u["holder"]} for u in used],
               "can_delete": c["owner_key"] == access["key"] or p["owner_key"] == access["key"], "created_at": c["created_at"]}
        if c["sold_total"]:
            refunds = [(u["holder"], u["cost_each"] or 0) for u in used if u["origin"] == "buy"]
            s = party_core.sale(c["sold_total"], bool(c["market_fee"]), c["sold_at"], mains, c["holder"], refunds)
            out.update(fee=s["fee"], refund=s["refund"], net=s["net"], each=s["each"],
                       transfers=_transfers_with_paid(s["transfers"], paid_c[c["id"]]))
        crafts.append(out)
    # estoque total por item (todas as unidades no estoque, de qualquer origem)
    stock: dict[str, dict] = {}
    for x in items:
        if x["status"] != "stock":
            continue
        s = stock.setdefault(name_key(x["item"]), {"item": x["item"], "qty": 0, "price": x["price"], "value": 0,
                                                   "min": 0, "max": 0, "origins": {"drop": 0, "service": 0, "buy": 0}})
        s["qty"] += x["qty"]
        s["value"] += x["value"]
        s["min"] += x["min"]
        s["max"] += x["max"]
        s["origins"][x["origin"]] += x["qty"]
    for k, r in prices.items():  # preço salvo de item que não está no estoque agora também aparece (para editar)
        stock.setdefault(k, {"item": r["item"], "qty": 0, "price": r["price"], "value": 0, "min": 0, "max": 0,
                             "origins": {"drop": 0, "service": 0, "buy": 0}})
    set_key = party_core.ROTATION_SETS.get(p["rotation"] or "")
    craft_set = None
    if set_key:
        s = rot.SETS[set_key]
        have = {it: sum(x["qty"] for x in items if x["status"] == "stock" and x["item"] == it) for it in s["items"]}
        craft_set = {"key": set_key, "label": s["label"], "items": s["items"], "results": s["results"], "npc": s["npc"],
                     "have": have, "missing": [it for it in s["items"] if not have[it]]}
    st = [x for x in items if x["status"] == "stock"]
    totals = {"units": sum(x["qty"] for x in st), "value": sum(x["value"] for x in st),
              "min": sum(x["min"] for x in st), "max": sum(x["max"] for x in st),
              "invested": sum((x["cost_each"] or 0) * x["qty"] for x in st if x["origin"] == "buy"),
              "unpriced": sorted({x["item"] for x in st if x["price"] is None})}
    return {"party": _party_brief(p, access), "mains": mains, "stock": sorted(stock.values(), key=lambda s: (-s["qty"], s["item"])),
            "items": items, "crafts": crafts, "craft_set": craft_set, "totals": totals, "fee": rot.fee_rule()}


def _clean_members(body: PartyIn, access: dict) -> list[dict]:
    seen, members = set(), []
    for m in body.members:
        n = _clean_name(m.name)
        if name_key(n) in seen:
            raise HTTPException(422, f"{n} está repetido na party.")
        seen.add(name_key(n))
        members.append({"name": n, "role": m.role})
    if not any(m["role"] == "main" for m in members):
        raise HTTPException(422, "A party precisa de pelo menos um titular.")
    if not any(store.is_linked(access["key"], m["name"]) for m in members):
        raise HTTPException(403, {"message": "Coloque pelo menos um personagem seu na party.", "hint": FORBIDDEN_HINT})
    return members


def _party_name(name: str) -> str:
    name = " ".join(name.split())
    if not _PLACE_NAME.fullmatch(name):
        raise HTTPException(422, "Use só letras, números e pontuação simples no nome da party.")
    return name


@app.get("/api/parties")
def parties_mine(access: dict = Depends(require_session)):
    """Parties em que algum personagem da conta está (ou que a conta criou)."""
    chars = [c["name"] for c in store.key_chars(access["key"])]
    return {"parties": [_party_brief(p, access) for p in store.parties_with(chars)],
            "rotations": [{"key": k, "label": next(g["label"] for g in rot.GROUPS if g["key"] == k),
                           "set": s, "set_label": rot.SETS[s]["label"]} for k, s in party_core.ROTATION_SETS.items()]}


@app.post("/api/parties")
def party_create(body: PartyIn, access: dict = Depends(require_session)):
    if store.parties_owned(access["key"]) >= PARTY_MAX_OWNED:
        raise HTTPException(429, f"Você já criou {PARTY_MAX_OWNED} parties. Apague uma que não usa mais.")
    pid = store.save_party(None, _party_name(body.name), body.kind, body.rotation, _clean_members(body, access), access["key"])
    return {"party": _party_brief(store.party(pid), access)}


@app.post("/api/parties/{party_id}")
def party_update(party_id: int, body: PartyIn, access: dict = Depends(require_session)):
    p = _party_access(party_id, access)
    if p["owner_key"] != access["key"]:
        raise HTTPException(403, NOT_PARTY_OWNER)
    members = _clean_members(body, access)
    # quem tem item guardado ou craft em mãos não sai da party (senão o cofre fica sem dono)
    vault = store.party_vault(party_id)
    keep = {name_key(i["holder"]) for i in vault["items"] if i["status"] == "stock"}
    keep |= {name_key(c["holder"]) for c in vault["crafts"] if not c["sold_total"]}
    gone = keep - {name_key(m["name"]) for m in members}
    if gone:
        raise HTTPException(409, "Quem ainda guarda itens do cofre precisa continuar na party (pode virar substituto).")
    store.save_party(party_id, _party_name(body.name), body.kind, body.rotation, members, access["key"])
    return {"party": _party_brief(store.party(party_id), access)}


@app.delete("/api/parties/{party_id}")
def party_delete(party_id: int, access: dict = Depends(require_session)):
    p = _party_access(party_id, access)
    if p["owner_key"] != access["key"]:
        raise HTTPException(403, NOT_PARTY_OWNER)
    store.delete_party(party_id)
    return {"deleted": party_id}


@app.get("/api/parties/{party_id}/vault")
def party_vault_get(party_id: int, access: dict = Depends(require_session)):
    return _party_vault_view(_party_access(party_id, access), access)


def _check_day(d: date | None) -> str:
    day = (d or date.today()).isoformat()
    if day > (date.today() + timedelta(days=1)).isoformat() or day < "2000-01-01":
        raise HTTPException(422, "Data inválida.")
    return day


def _service_terms(p: dict, item: str, client: str | None, rune_value: int | None) -> tuple[int, str]:
    """🟢 Service: a runa garantida do cliente. A party paga a ele a metade do valor da runa (informado ou o preço do
    cofre), dividida entre os titulares. Devolve (metade, cliente)."""
    client = _clean_name(client)
    if not client:
        raise HTTPException(422, "Informe quem é o cliente (o personagem que recebe a metade da runa).")
    if rune_value is None:
        rune_value = next((r["price"] for k, r in store.party_vault(p["id"])["prices"].items() if k == name_key(item)), None)
    if not rune_value:
        raise HTTPException(422, f"Informe quanto vale a {item} (ou coloque o preço dela no cofre).")
    return party_core.service_half(rune_value), client


@app.post("/api/parties/{party_id}/vault/items")
def party_item_add(party_id: int, body: PartyItemIn, access: dict = Depends(require_session)):
    """Guardar um item no cofre: drop, service (runa garantida do cliente) ou compra (preço pago obrigatório)."""
    p = _party_access(party_id, access)
    if body.origin == "buy" and body.cost_each is None:
        raise HTTPException(422, "Informe quanto foi pago (cada).")
    if len(store.party_vault(party_id)["items"]) >= PARTY_ITEMS_MAX:
        raise HTTPException(429, "Esse cofre já tem itens demais.")
    note = " ".join(body.note.split()) if body.note else None
    if note and not _PLACE_NAME.fullmatch(note):
        raise HTTPException(422, "Use só letras, números e pontuação simples na observação.")
    item, qty, cost, client = _clean_item(body.item), body.qty, body.cost_each if body.origin == "buy" else None, None
    if body.origin == "service":
        qty = 1  # uma runa garantida por service
        cost, client = _service_terms(p, item, body.client, body.rune_value)
    store.add_party_item(party_id, item, qty, body.origin, cost, _party_who(p, body.holder),
                         _check_day(body.obtained_on), note, access["key"], client)
    return _party_vault_view(p, access)


def _party_item_of(party_id: int, item_id: int, access: dict) -> tuple[dict, dict]:
    p = _party_access(party_id, access)
    i = store.party_item(item_id)
    if i is None or i["party_id"] != party_id:
        raise HTTPException(404, "Item não encontrado (talvez tenha sido apagado).")
    return p, i


@app.post("/api/parties/{party_id}/vault/items/{item_id}")
def party_item_edit(party_id: int, item_id: int, body: PartyItemEdit, access: dict = Depends(require_session)):
    """Vendido (pede o valor), de volta ao estoque, trocar a origem (sacolinha) ou quem guarda."""
    p, i = _party_item_of(party_id, item_id, access)
    if i["status"] == "used":
        raise HTTPException(409, "Esse item já foi usado num craft. Desfaça o craft para mexer nele.")
    if body.action == "sell":
        if not body.sold_total:
            raise HTTPException(422, "Informe por quanto foi vendido (valor total).")
        seller = _party_who(p, body.seller or i["holder"])
        store.update_party_item(item_id, status="sold", sold_total=body.sold_total, market_fee=1 if body.market_fee else 0,
                                sold_at=_now(), seller=seller)
    elif body.action == "stock":
        store.update_party_item(item_id, status="stock", sold_total=None, market_fee=0, sold_at=None, seller=None)
        store.forget_payments("pitem", item_id)
    elif body.action == "origin":
        if not body.origin:
            raise HTTPException(422, "Escolha a origem: Drop, Service ou Compra.")
        if body.origin == "buy" and body.cost_each is None:
            raise HTTPException(422, "Informe quanto foi pago (cada).")
        cost, client = (body.cost_each if body.origin == "buy" else None), None
        if body.origin == "service":
            if i["qty"] > 1:
                raise HTTPException(422, "Service é uma runa só. Separe a unidade antes (apague e guarde de novo).")
            cost, client = _service_terms(p, i["item"], body.client, body.rune_value)
        store.forget_payments("psvc", item_id)
        store.update_party_item(item_id, origin=body.origin, cost_each=cost, client=client)
    else:
        store.update_party_item(item_id, holder=_party_who(p, body.holder))
    return _party_vault_view(p, access)


@app.delete("/api/parties/{party_id}/vault/items/{item_id}")
def party_item_delete(party_id: int, item_id: int, access: dict = Depends(require_session)):
    p, i = _party_item_of(party_id, item_id, access)
    if i["owner_key"] != access["key"] and p["owner_key"] != access["key"]:
        raise HTTPException(403, "Só quem guardou o item (ou quem criou a party) pode apagar.")
    if i["status"] == "used":
        raise HTTPException(409, "Esse item já foi usado num craft. Desfaça o craft para mexer nele.")
    store.delete_party_item(item_id)
    return _party_vault_view(p, access)


@app.post("/api/parties/{party_id}/vault/prices")
def party_price_set(party_id: int, body: PartyPriceIn, access: dict = Depends(require_session)):
    """Quanto o item está valendo (média praticada). Qualquer membro muda a qualquer momento; vazio = sem preço."""
    p = _party_access(party_id, access)
    store.set_party_price(party_id, _clean_item(body.item), body.price, access["key"])
    return _party_vault_view(p, access)


@app.post("/api/parties/{party_id}/vault/crafts")
def party_craft_add(party_id: int, body: PartyCraftIn, access: dict = Depends(require_session)):
    """🔨 Craftar: uma unidade de cada item do conjunto, escolhida do estoque (qualquer sacolinha).
    Guarda a faixa de preço do item craftado; o valor de venda só é pedido quando vender."""
    p = _party_access(party_id, access)
    if party_core.ROTATION_SETS.get(p["rotation"] or "") != body.set:
        raise HTTPException(422, "Essa party não crafta esse conjunto.")
    s = rot.SETS[body.set]
    data = store.party_vault(party_id)
    stock = {i["id"]: i for i in data["items"] if i["status"] == "stock"}
    picked: dict[str, dict] = {}
    for iid in body.item_ids:
        i = stock.get(iid)
        if i is None or i["item"] not in s["items"] or i["item"] in picked:
            raise HTTPException(422, "Escolha um item de cada tipo que está no estoque do cofre.")
        picked[i["item"]] = i
    if len(picked) != len(s["items"]):
        raise HTTPException(422, f"O craft precisa de um de cada: {', '.join(s['items'])}. "
                                 "Se alguém comprou o que faltava, guarde antes como 🔴 Compra.")
    holder = _party_who(p, body.holder)
    result = _clean_item(body.result) if body.result else None
    if result and result not in s["results"]:
        raise HTTPException(422, f"Escolha um dos itens: {', '.join(s['results'])}.")
    prices = {k: r["price"] for k, r in data["prices"].items()}
    used, parts = [], []
    for i in picked.values():
        price = prices.get(name_key(i["item"]))
        parts.append({"origin": i["origin"], "cost_each": i["cost_each"], "price": price})
        used.append((store.split_party_item(i["id"]), price))  # tudo conferido: separa 1 unidade de cada
    cid = store.add_party_craft(party_id, body.set, used, result, holder, party_core.craft_range(parts), access["key"])
    return {**_party_vault_view(p, access), "craft_id": cid}


def _party_craft_of(party_id: int, craft_id: int, access: dict) -> tuple[dict, dict]:
    p = _party_access(party_id, access)
    c = store.party_craft(craft_id)
    if c is None or c["party_id"] != party_id:
        raise HTTPException(404, "Craft não encontrado (talvez tenha sido desfeito).")
    return p, c


@app.post("/api/parties/{party_id}/vault/crafts/{craft_id}")
def party_craft_edit(party_id: int, craft_id: int, body: PartyCraftEdit, access: dict = Depends(require_session)):
    """Item que saiu e venda (o valor só é pedido aqui, quando vender). Sem sold_total = ainda não vendido."""
    p, c = _party_craft_of(party_id, craft_id, access)
    s = rot.SETS[c["set_key"]]
    result = _clean_item(body.result) if body.result else c["result"]
    if result and result not in s["results"]:
        raise HTTPException(422, f"Escolha um dos itens: {', '.join(s['results'])}.")
    holder = _party_who(p, body.seller) if body.seller else c["holder"]
    if not body.sold_total:
        store.forget_payments("pcraft", craft_id)
    store.update_party_craft(craft_id, result=result, holder=holder, sold_total=body.sold_total,
                             market_fee=1 if body.sold_total and body.market_fee else 0,
                             sold_at=_now() if body.sold_total else None)
    return _party_vault_view(p, access)


@app.delete("/api/parties/{party_id}/vault/crafts/{craft_id}")
def party_craft_delete(party_id: int, craft_id: int, access: dict = Depends(require_session)):
    p, c = _party_craft_of(party_id, craft_id, access)
    if c["owner_key"] != access["key"] and p["owner_key"] != access["key"]:
        raise HTTPException(403, "Só quem registrou o craft (ou quem criou a party) pode desfazer.")
    store.delete_party_craft(craft_id)
    return _party_vault_view(p, access)


@app.post("/api/parties/{party_id}/vault/paid")
def party_paid(party_id: int, body: PartyPaidIn, access: dict = Depends(require_session)):
    """'Já paguei' / 'Recebi' de uma venda do cofre da party."""
    p = _party_access(party_id, access)
    view = _party_vault_view(p, access)
    rows = view["crafts"] if body.kind == "craft" else view["items"]
    x = next((r for r in rows if r["id"] == body.id), None) or {}
    pay_list = (x.get("service") or {}).get("transfers", []) if body.kind == "service" else x.get("transfers", [])
    t = next((t for t in pay_list if name_key(t["payer"]) == name_key(body.payer)
              and name_key(t["receiver"]) == name_key(body.receiver)), None)
    if t is None:
        raise HTTPException(404, "Essa transferência não existe.")
    if not (store.is_linked(access["key"], t["payer"]) or store.is_linked(access["key"], t["receiver"])):
        raise HTTPException(403, {"message": "Só quem paga ou quem recebe pode marcar essa transferência.", "hint": FORBIDDEN_HINT})
    store.set_paid({"item": "pitem", "craft": "pcraft", "service": "psvc"}[body.kind], body.id, t["payer"], t["receiver"], t["amount"],
                   access["key"], body.paid)
    return _party_vault_view(p, access)


def _registered_subs(players: list[str], kind: str) -> dict[str, str | None]:
    """🔁 Substitutos pelas parties registradas (kind = 'hunt' ou 'boss')."""
    return party_core.subs_from_parties(players, store.parties_with(players), kind)


@app.get("/api/rotations")
def rotations_catalog(_: dict = Depends(require_session)):
    """Grupos de bosses conhecidos e a regra da taxa do Market."""
    return {"groups": rot.catalog(), "fee": rot.fee_rule(), "fee_rules": [{"since": s[:10], "pct": p, "cap": c}
                                                                          for s, p, c in rot.FEE_RULES], "fee_min": rot.FEE_MIN}


# ------------------------------------------------------------------ 0.23.0: 🤝 quem jogou a sessão (dono marca)
class PlayerIn(BaseModel):
    other: bool
    played_by: Name | None = None


def _mark_session(table: str, session_id: int, body: PlayerIn, access: dict) -> dict:
    row = store.solo_session(session_id) if table == "solo_sessions" else store.boss_session(session_id)
    if row is None:
        raise HTTPException(404, "Sessão não encontrada.")
    if not store.is_linked(access["key"], row["name"]):
        raise HTTPException(403, "Só o dono do personagem pode alterar isso.")
    played_by = _clean_name(body.played_by) if body.other else None
    store.set_session_player(table, session_id, body.other, played_by)
    return {"other_player": body.other, "played_by": played_by}


@app.post("/api/stacker/session/{session_id}/player")
def solo_player(session_id: int, body: PlayerIn, access: dict = Depends(require_session)):
    return _mark_session("solo_sessions", session_id, body, access)


@app.post("/api/bosses/session/{session_id}/player")
def boss_player(session_id: int, body: PlayerIn, access: dict = Depends(require_session)):
    return _mark_session("boss_sessions", session_id, body, access)


# ------------------------------------------------------------------ 0.23.0: 🤝 links de envio (dono)
class LinkIn(BaseModel):
    character: Name
    operator: Name | None = None
    scopes: Annotated[list[Literal["solo", "party", "boss"]], Field(min_length=1, max_length=3)]
    hours: int = 24
    max_uses: int = Field(default=10, ge=1, le=50)


def _link_out(link: dict) -> dict:
    state = ("revoked" if link["revoked_at"] else "used" if link["uses"] >= link["max_uses"]
             else "active" if link["active"] else "expired")
    return {"id": link["id"], "character": link["name"], "operator": link["operator"], "scopes": link["scopes"],
            "created_at": link["created_at"], "expires_at": link["expires_at"], "max_uses": link["max_uses"],
            "uses": link["uses"], "state": state}


@app.post("/api/links")
def create_link(body: LinkIn, access: dict = Depends(require_session)):
    """Link de envio: quem receber envia os analyzers deste personagem (o link só envia; não lê nada)."""
    name = require_uploader(body.character, access)
    if body.hours not in LINK_HOURS:
        raise HTTPException(422, "Validade inválida.")
    operator = _clean_name(body.operator)
    if operator and store.is_linked(access["key"], operator):
        raise HTTPException(422, "Esse personagem já é seu. Informe o personagem de quem vai jogar por você.")
    if store.active_links_count(access["key"]) >= store.MAX_ACTIVE_LINKS:
        raise HTTPException(429, f"Você já tem {store.MAX_ACTIVE_LINKS} links de envio valendo. Cancele um para criar outro.")
    link, token = store.create_link(access["key"], name, operator, sorted(set(body.scopes)), body.hours, body.max_uses)
    return {"link": _link_out(link), "token": token}


@app.delete("/api/links/{link_id}")
def revoke_link(link_id: int, access: dict = Depends(require_session)):
    if not store.revoke_link(link_id, access["key"]):
        raise HTTPException(404, "Link não encontrado (ou já cancelado).")
    return {"links": [_link_out(x) for x in store.links_of(access["key"])]}


# ------------------------------------------------------------------ 0.36.0: 🔁 Meus substitutos
class MySubIn(BaseModel):
    name: Name
    on: bool = True


class SubSetIn(BaseModel):
    set_id: int = Field(ge=1)


def _sub_stats(name: str, since: str | None) -> dict:
    """Números de um substituto: horas (Hunt Analyser da PT; sem ele, a duração do lootsplit), XP estimada (do Hunt
    Analyser), XP efetiva (highscore, diferença dia a dia), lucro bruto (a parte dele na divisão) e líquido estimado
    (menos os imbuements do set). Quando ele dividiu a vaga com alguém, a parte é a da vaga (marcada como dividida)."""
    nk = name_key(name)
    hunts = [h for h in store.hunts_for_player(name, -1) if not since or str(h["started_at"])[:10] >= since]
    members = store.party_sessions_for([h["id"] for h in hunts])
    tags = store.tags_for("hunt", [h["id"] for h in hunts])
    gears = store.session_gear_for(name, [("hunt", h["id"]) for h in hunts])  # 0.36.4: uma consulta em vez de uma por hunt
    places: dict = {}
    replaced: dict = {}  # 0.36.3: no lugar de quem ele jogou ("" = vaga própria, sem substituição marcada)
    t = {"hunts": 0, "seconds": 0, "estimated_seconds": 0, "session_seconds": 0, "xp": 0, "raw_xp": 0, "with_session": 0,
         "gross": 0, "cost": 0, "with_set": 0, "shared": 0}
    for h in hunts:
        me = next((p for p in h["players"] if name_key(p["name"]) == nk), None)
        if me is None:
            continue
        ms = next((m for m in members.get(h["id"], []) if name_key(m["name"]) == nk), None)
        secs = int((ms or {}).get("duration_seconds") or h.get("duration_seconds") or 0)
        into = me.get("merged_into")
        gross = profit_of(h, into) if into else profit_of(h, name)
        g = gears.get(("hunt", h["id"]))
        xp, raw = (int(ms.get("xp") or 0), int(ms.get("raw_xp") or 0)) if ms else (0, 0)
        t["hunts"] += 1
        t["seconds"] += secs
        if not ms:
            t["estimated_seconds"] += secs
        else:
            t["with_session"] += 1
            t["session_seconds"] += secs
            t["xp"] += xp
            t["raw_xp"] += raw
        t["gross"] += gross
        tag = next((x for x in tags.get(h["id"], []) if x["name_key"] == nk and x["tag"] == "sub"), None)
        who = into or (tag or {}).get("played_by") or ""
        r = replaced.setdefault(who, {"name": who or None, "hunts": 0, "seconds": 0, "gross": 0, "xp": 0, "raw_xp": 0,
                                      "shared": 0, "alone_hunts": 0, "alone_seconds": 0, "alone_gross": 0})
        r["hunts"] += 1
        r["seconds"] += secs
        r["gross"] += gross
        r["xp"] += xp
        r["raw_xp"] += raw
        # 0.38.1: dividindo a vaga (os dois na PT) o lucro já está no do outro; sozinho no lugar dele, é a vaga inteira
        if into:
            r["shared"] += 1
        else:
            r["alone_hunts"] += 1
            r["alone_seconds"] += secs
            r["alone_gross"] += gross
        if g:
            t["with_set"] += 1
            t["cost"] += int(g["cost"] or 0)
        if into:
            t["shared"] += 1
        pid = h.get("place_id") or 0
        pl = places.setdefault(pid, {"place_id": pid, "name": None, "hunts": 0, "seconds": 0, "gross": 0, "last": ""})
        pl["hunts"] += 1
        pl["seconds"] += secs
        pl["gross"] += gross
        pl["last"] = max(pl["last"], str(h["started_at"]))
    for pid, pl in places.items():
        place = store.place(pid) if pid else None
        pl["name"] = place["name"] if place else None
    series = store.xp_series(name, since or "0000-00-00")
    eff = series[-1]["xp"] - series[0]["xp"] if len(series) >= 2 else None
    ratio = t["raw_xp"] / t["xp"] if t["xp"] else None
    # 0.36.1: ritmo para comparar main × substitutos (gp/h nas horas de lootsplit; XP/h só onde há Hunt Analyser)
    gph = round(t["gross"] * 3600 / t["seconds"]) if t["seconds"] else None
    xph = round(t["xp"] * 3600 / t["session_seconds"]) if t["session_seconds"] else None
    rawh = round(t["raw_xp"] * 3600 / t["session_seconds"]) if t["session_seconds"] else None
    return {**t, "hours": round(t["seconds"] / 3600, 2), "net": t["gross"] - t["cost"], "gp_h": gph, "xp_h": xph,
            "raw_h": rawh, "missing_set": t["hunts"] - t["with_set"],
            "replaced": sorted(replaced.values(), key=lambda r: (r["name"] is None, -r["hunts"], (r["name"] or "").lower())),
            "xp_effective": eff, "raw_effective": round(eff * ratio) if eff is not None and ratio else None,
            "xp_days": len(series), "places": sorted(places.values(), key=lambda p: (-p["hunts"], p["name"] or "~"))}


def _account_total(names: list[str], since: str | None) -> dict:
    """0.36.3: main + substitutos somados sem contar nada duas vezes. Cada hunt entra uma vez (horas = a sessão mais
    longa da conta nela; sem Hunt Analyser, a duração do lootsplit); o lucro entra uma vez por vaga (substituto que
    dividiu a vaga com outro personagem da conta não soma de novo); o XP é de cada personagem, então soma."""
    keys = {name_key(n) for n in names}
    hunts: dict = {}
    for n in names:
        for h in store.hunts_for_player(n, -1):
            if not since or str(h["started_at"])[:10] >= since:
                hunts[h["id"]] = h
    members = store.party_sessions_for(list(hunts))
    t = {"hunts": 0, "seconds": 0, "estimated_seconds": 0, "session_seconds": 0, "xp": 0, "raw_xp": 0, "gross": 0, "shared": 0}
    for hid, h in hunts.items():
        mine = [p for p in h["players"] if name_key(p["name"]) in keys]
        if not mine:
            continue
        ms = [m for m in members.get(hid, []) if name_key(m["name"]) in keys]
        slots = {p.get("merged_into") or p["name"] for p in mine}
        t["hunts"] += 1
        t["shared"] += len(mine) - len(slots)
        t["gross"] += sum(profit_of(h, s) for s in slots)
        secs = max([int(m.get("duration_seconds") or 0) for m in ms] or [int(h.get("duration_seconds") or 0)])
        t["seconds"] += secs
        if not ms:  # 0.36.4: sem Hunt Analyser de ninguém da conta, as horas são estimadas (a tela marca com *)
            t["estimated_seconds"] += secs
        if ms:
            t["session_seconds"] += max(int(m.get("duration_seconds") or 0) for m in ms)
            t["xp"] += sum(int(m.get("xp") or 0) for m in ms)
            t["raw_xp"] += sum(int(m.get("raw_xp") or 0) for m in ms)
    per_h = lambda v, s: round(v * 3600 / s) if s else None  # noqa: E731
    return {**t, "hours": round(t["seconds"] / 3600, 2), "gp_h": per_h(t["gross"], t["seconds"]),
            "xp_h": per_h(t["xp"], t["session_seconds"]), "raw_h": per_h(t["raw_xp"], t["session_seconds"])}


@app.get("/api/mysubs")
def my_subs(days: int = 0, access: dict = Depends(require_session)):
    """🔁 Meus substitutos: os personagens da conta (fora o main), quais são substitutos e o dashboard deles."""
    days = days if days in (1, 7, 15, 30, 45, 90, 180, 360) else 0  # 0.38.1: 1 = hoje
    since = (datetime.now(BRT).date() - timedelta(days=days - 1)).isoformat() if days else None
    main = store.main_char(access["key"]) or ""
    subs = {name_key(s["name"]) for s in store.my_subs(access["key"])}
    chars = [{"name": c["name"], "main": name_key(c["name"]) == name_key(main), "sub": name_key(c["name"]) in subs}
             for c in store.key_chars(access["key"])]
    hardcore = store.player_type(access["key"]) in _hardcore_types()
    out = []
    for c in chars:
        if not c["sub"]:
            continue
        st = _sub_stats(c["name"], since)
        st["name"] = c["name"]
        st["sets"] = [{"id": s["id"], "name": s["name"]} for s in store.set_list(c["name"])] if hardcore else []
        out.append(st)
    keys = ("hunts", "seconds", "estimated_seconds", "xp", "raw_xp", "gross", "net", "cost", "missing_set")
    total = {k: sum(s[k] for s in out) for k in keys}
    eff = [s for s in out if s["xp_effective"] is not None]
    total["xp_effective"] = sum(s["xp_effective"] for s in eff) if eff else None
    raws = [s["raw_effective"] for s in out if s["raw_effective"] is not None]
    total["raw_effective"] = sum(raws) if raws else None
    total["hours"] = round(total["seconds"] / 3600, 2)
    # 0.36.1: ⚖️ Main × substitutos — o mesmo cálculo para o main, no mesmo período (só lootsplits em party)
    compare, main_stats, account = [], None, None
    if out and main:
        m = _sub_stats(main, since)
        compare = [{"name": main, "main": True, **{k: m[k] for k in ("hunts", "hours", "gp_h", "xp_h")}}]
        compare += [{"name": s["name"], "main": False, **{k: s[k] for k in ("hunts", "hours", "gp_h", "xp_h")}} for s in out]
        # 0.36.3: o main com os mesmos números dos substitutos e a conta somada (cada personagem separado na tela)
        main_stats = {"name": main, **{k: m[k] for k in ("hunts", "seconds", "estimated_seconds", "with_session", "xp",
                                                          "raw_xp", "gross", "shared", "hours", "gp_h", "xp_h", "raw_h",
                                                          "xp_effective", "raw_effective", "places")}}
        # 0.38.1: o que os substitutos jogaram NO LUGAR do main (separado do main; a vaga dele soma os dois sem repetir)
        by_subs = []
        for s in out:
            r = next((x for x in s["replaced"] if x["name"] and name_key(x["name"]) == name_key(main)), None)
            if r:
                by_subs.append({"name": s["name"], **{k: r[k] for k in ("hunts", "seconds", "gross", "xp", "raw_xp", "shared",
                                                                        "alone_hunts", "alone_seconds", "alone_gross")}})
        main_stats["by_subs"] = by_subs
        slot_secs = m["seconds"] + sum(b["alone_seconds"] for b in by_subs)
        slot_gross = m["gross"] + sum(b["alone_gross"] for b in by_subs)
        main_stats["slot"] = {"hunts": m["hunts"] + sum(b["alone_hunts"] for b in by_subs), "seconds": slot_secs,
                              "gross": slot_gross,  # o XP fica com cada personagem (não se mistura)
                              "gp_h": round(slot_gross * 3600 / slot_secs) if slot_secs else None}
        account = _account_total([main, *(s["name"] for s in out)], since)
    return {"main": main, "chars": chars, "subs": out, "total": total, "days": days, "hardcore": hardcore,
            "compare": compare, "main_stats": main_stats, "account": account}


@app.post("/api/mysubs")
def my_subs_set(body: MySubIn, access: dict = Depends(require_session)):
    if not store.is_linked(access["key"], body.name):
        raise HTTPException(403, "Esse personagem não é desta conta.")
    if body.on and name_key(body.name) == name_key(store.main_char(access["key"]) or ""):
        raise HTTPException(422, "O main não pode ser substituto. Escolha outro personagem da conta.")
    real = next(c["name"] for c in store.key_chars(access["key"]) if name_key(c["name"]) == name_key(body.name))
    store.set_my_sub(access["key"], real, body.on)
    return my_subs(0, access)


@app.post("/api/mysubs/{name}/set")
def my_sub_apply_set(name: str, body: SubSetIn, access: dict = Depends(require_session)):
    """Aplica o set nas hunts do substituto que ainda não têm set: o líquido estimado sai na hora."""
    _gear_guard(name, access)
    if name_key(name) not in {name_key(s["name"]) for s in store.my_subs(access["key"])}:
        raise HTTPException(404, "Esse personagem não está nos seus substitutos.")
    done = 0
    for h in store.hunts_for_player(name, -1):
        if store.session_gear_one(name, "hunt", h["id"]) is None:
            _apply_gear(name, "hunt", h["id"], body.set_id, 0)
            done += 1
    return {"applied": done}


@app.get("/api/subs")
def subs_overview(access: dict = Depends(require_session)):
    """🤝 Substituições: meus links, por quem eu posso enviar (jogador autorizado) e o que joguei por outra pessoa."""
    chars = [c["name"] for c in store.key_chars(access["key"])]
    grants = [{"id": g["id"], "character": g["name"], "as": g["operator"], "scopes": g["scopes"],
               "expires_at": g["expires_at"], "uses_left": g["max_uses"] - g["uses"]}
              for g in store.grants_for(chars) if g["owner_key"] != access["key"]]
    return {"links": [_link_out(x) for x in store.links_of(access["key"])], "grants": grants,
            "played": store.played_for(chars), "hours": list(LINK_HOURS), "max_active": store.MAX_ACTIVE_LINKS}


# ------------------------------------------------------------------ 0.23.0: 🤝 página do link de envio (sem conta)
class LinkTokenIn(BaseModel):
    token: Annotated[str, Field(min_length=10, max_length=100)]


class LinkSendIn(LinkTokenIn):
    raw_text: Annotated[str, Field(min_length=1, max_length=RAW_MAX)]
    kind: Literal["hunt", "boss"] = "hunt"
    captcha: dict = Field(default_factory=dict)


def _open_link(token: str, request: Request) -> dict:
    ip = client_ip(request)
    _check_blocked(ip)
    link = store.link_by_token(token)
    if link is None:
        _record_fail(ip)  # adivinhar link conta como tentativa errada (bloqueia o IP)
        raise HTTPException(404, {"message": LINK_NOT_FOUND, "reason": "link"})
    if not link["active"]:
        raise HTTPException(410, {"message": LINK_CLOSED, "reason": "link"})
    return link


def _link_info(link: dict) -> dict:
    return {"character": link["name"], "operator": link["operator"], "scopes": link["scopes"],
            "expires_at": link["expires_at"], "uses_left": link["max_uses"] - link["uses"]}


@app.post("/api/link/info")
def link_info(body: LinkTokenIn, request: Request):
    return _link_info(_open_link(body.token, request))


@app.post("/api/link/send")
def link_send(body: LinkSendIn, request: Request):
    """Quem recebeu o link cola o analyser: fica salvo para o dono, marcado como jogado por outra pessoa."""
    link = _open_link(body.token, request)
    try:
        captcha.verify(CAPTCHA_SECRET, body.captcha, _captcha_used)
    except captcha.CaptchaError:
        raise HTTPException(400, {"message": CAPTCHA_FAILED, "reason": "captcha"})
    char, owner, text = link["name"], link["owner_key"], body.raw_text
    who = _who("link", link["operator"])
    scope_err = "Esse link não aceita esse tipo de envio. Peça um link que aceite"

    def need(scope: str, label: str) -> None:
        if scope not in link["scopes"]:
            raise HTTPException(403, f"{scope_err} {label}.")

    if "loot type" in text.lower():  # Party Hunt Analyser
        report = _parse_party(text)
        if name_key(char) not in {name_key(p["name"]) for p in report["players"]}:
            raise HTTPException(422, f"{char} não está nesse Party Hunt Analyser.")
        _in_link_window(link, report["started_at"])
        if body.kind == "boss":
            need("boss", "o lootsplit de bosses")
            _spend_link(link)
            hunt, created = store.add_boss_hunt(report, char, owner, via="link")
            _link_party_sessions(report, hunt)
            saved = "boss_lootsplit"
        else:
            need("party", "o lootsplit da PT")
            _spend_link(link)
            hunt, created, _same = _save_party_hunt(report, text, char, owner, via="link")
            saved = "lootsplit"
        tagged = store.set_tag("boss" if body.kind == "boss" else "hunt", hunt["id"], char, "other", True,
                               link["operator"], None)
        created = created or tagged
        summary = {"players": len(report["players"]), "profit_each": report["profit_each"],
                   "duration_seconds": report.get("duration_seconds")}
    else:  # Hunt Analyser
        try:
            session = parse_solo_session(text)
        except ParseError as e:
            raise HTTPException(422, str(e))
        _in_link_window(link, session.started_at)
        data = session.to_dict()
        if body.kind == "boss":
            need("boss", "as sessões de boss")
            _check_duplicate("boss_sessions", data, char, owner)
            party = _hunts_at([char], session.started_at, session.ended_at, boss=True)
            _spend_link(link)
            row, created = store.add_boss_session(char, "boss|" + session.fingerprint(char), data,
                                                  "party" if party else "solo", owner, who)
            if not row["boss_hunt_id"]:
                _link_session_to_party(row)
            saved = "boss_session"
        else:
            hunt = None
            if "party" in link["scopes"] and store.player_type(owner) in _sharing_types():
                found = _hunts_at([char], session.started_at, session.ended_at)
                hunt = found[0][1] if found else None
            if hunt:
                _spend_link(link)
                _, created = store.add_party_session(hunt["id"], char, data, owner, who)
                saved = "party_session"
            else:
                need("solo", "as sessões do Hunt Session Stacker")
                _check_duplicate("solo_sessions", data, char, owner)
                _spend_link(link)
                _, created = store.add_solo(char, session.fingerprint(char), data, owner, text, None, None, who)
                saved = "stacker"
        summary = {"xp": session.xp, "balance": session.balance, "duration_seconds": session.duration_seconds}
    if not created:
        store.refund_link(link["id"])
    fresh = store.link(link["id"])
    return {"ok": True, "created": created, "saved": saved, "character": char, "summary": summary,
            "uses_left": fresh["max_uses"] - fresh["uses"]}


# ------------------------------------------------------------------ administração (só o criador)
ADMIN_REMOTE_BLOCKED = "O painel de administração só funciona no próprio PC do servidor (http://localhost:8000/admin)."
_PROXY_HEADERS = ("x-forwarded-for", "x-forwarded-host", "x-real-ip", "forwarded", "ngrok-trace-id")


def require_admin(request: Request, x_admin_token: str = Header(default="")) -> None:
    # Tudo que chega pelo túnel (ngrok) traz cabeçalhos de proxy: o painel não aceita acesso pela internet.
    if any(h in request.headers for h in _PROXY_HEADERS):
        raise HTTPException(403, ADMIN_REMOTE_BLOCKED)
    ip = "admin:" + client_ip(request)
    _check_blocked(ip)
    if not secrets.compare_digest(x_admin_token, CONFIG["admin_token"]):
        _record_fail(ip)
        raise HTTPException(401, "Senha de administrador inválida.")


class NewKeyIn(BaseModel):
    label: str = ""
    days: int = 7   # 0.15.0: ignorado; toda chave nasce com NEW_KEY_DAYS


NEW_KEY_DAYS = 7   # 0.15.0: toda chave nova (painel ou loja) começa com 7 dias


class DaysIn(BaseModel):
    days: int


def _admin_key(key: str) -> dict:
    k = store.get_key(key)  # 0.17.0: inclui chave vencida de conta (o adm pode renovar)
    if k is None:
        raise HTTPException(404, "Código não encontrado (ou já vencido e apagado).")
    return k


class AchBanIn(BaseModel):
    name: Name
    ban: bool
    reason: Annotated[str, Field(max_length=200)] = ""


@app.get("/api/admin/ach-banned", dependencies=[Depends(require_admin)])
def admin_ach_banned():
    """0.38.0: personagens barrados do ranking das conquistas (trapaça)."""
    return {"banned": store.ach_banned_list()}


@app.post("/api/admin/ach-ban", dependencies=[Depends(require_admin)])
def admin_ach_ban(body: AchBanIn):
    store.ach_ban(body.name, body.ban, body.reason)
    return {"banned": store.ach_banned_list()}


@app.get("/api/admin/keys", dependencies=[Depends(require_admin)])
def admin_keys():
    store.purge_expired()
    keys = store.keys_overview()
    for k in keys:  # 0.20.0: tipo de player de cada conta
        k["player_type"] = store.player_type(k["key"]) if store.player_type_chosen(k["key"]) else None
    return keys


# ------------------------------------------------------------------ 0.20.0: hunts de um personagem (local e trocas)
class AdminPlaceIn(BaseModel):
    kind: Literal["solo", "hunt"]
    id: int = Field(ge=1)
    place_id: int | None = Field(default=None, ge=1)
    reset_edits: bool = False


@app.get("/api/admin/chars/{name}/hunts", dependencies=[Depends(require_admin)])
def admin_char_hunts(name: str):
    """Sessões do Stacker e lootsplits do personagem, com o local e quantas trocas já foram usadas."""
    places: dict = {}
    sessions = [{"id": s["id"], "started_at": s["started_at"], "duration_seconds": s["duration_seconds"], "xp": s["xp"],
                 "balance": s["balance"], "place": _place_ref(s.get("place_id"), places), "place_edits": s.get("place_edits", 0)}
                for s in store.solo_for_player(name)]
    hunts = [{"id": h["id"], "started_at": h["started_at"], "duration_seconds": h["duration_seconds"],
              "players": [p["name"] for p in h["players"]], "place": _place_ref(h.get("place_id"), places),
              "place_edits": h.get("place_edits", 0)}
             for h in store.hunts_for_player(name)]
    return {"name": name, "sessions": sessions, "hunts": hunts, "edit_limit": PLACE_EDIT_LIMIT}


# 0.22.1: 📅 calendário — o administrador cola o HTML do Event Schedule do tibia.com; o servidor guarda só os dados
class CalendarIn(BaseModel):
    raw_html: Annotated[str, Field(min_length=20, max_length=400_000)]


@app.get("/api/admin/calendar", dependencies=[Depends(require_admin)])
def admin_calendar():
    return store.calendar_months()


@app.post("/api/admin/calendar", dependencies=[Depends(require_admin)])
def admin_calendar_save(body: CalendarIn):
    try:
        data = tibiacal.parse_calendar(body.raw_html)
    except tibiacal.CalendarError as e:
        raise HTTPException(422, str(e))
    store.save_calendar(data["month"], data, body.raw_html)
    busy = sum(1 for k, v in data["days"].items() if v and k.startswith(data["month"]))
    return {"month": data["month"], "events": sorted(data["events"]), "days_with_events": busy}


@app.delete("/api/admin/calendar/{month}", dependencies=[Depends(require_admin)])
def admin_calendar_undo(month: str):
    if not re.fullmatch(r"\d{4}-\d{2}", month) or not store.delete_calendar_latest(month):
        raise HTTPException(404, "Nenhum calendário desse mês.")
    return {"ok": True}


# 0.36.6: 💬 posts dos CMs — o administrador cola a página do CM Post Archive ou de um tópico (Ctrl+U, Ctrl+A, Ctrl+C)
class CmPostsIn(BaseModel):
    raw_html: Annotated[str, Field(min_length=20, max_length=480_000)]


def _cm_admin_view() -> dict:
    return {**store.cm_stats(), "missing": [{**m, "url": cmposts.POST_URL.format(id=m["post_id"])} for m in store.cm_missing()]}


@app.get("/api/admin/cmposts", dependencies=[Depends(require_admin)])
def admin_cmposts():
    return _cm_admin_view()


@app.post("/api/admin/cmposts", dependencies=[Depends(require_admin)])
def admin_cmposts_save(body: CmPostsIn):
    try:
        data = cmposts.parse(body.raw_html)
    except cmposts.CmPostsError as e:
        raise HTTPException(422, str(e))
    if data["kind"] == "list":
        added, updated = store.save_cm_list(data["rows"], cmposts.thread_key)
        found = len(data["rows"])
    else:
        if not data["posts"]:
            raise HTTPException(422, f"Este tópico não tem post de CM nesta página ({data['all_posts']} posts de jogadores). "
                                     "Abra o tópico pelo link View do CM Post Archive.")
        added, updated = store.save_cm_thread(data["thread"], data["board"], data["thread_id"], data["posts"], cmposts.thread_key)
        found = len(data["posts"])
    return {"kind": data["kind"], "thread": data.get("thread"), "found": found, "added": added, "updated": updated, **_cm_admin_view()}


@app.delete("/api/admin/cmposts/{post_id}", dependencies=[Depends(require_admin)])
def admin_cmposts_delete(post_id: int):
    if not store.delete_cm_post(post_id):
        raise HTTPException(404, "Esse post não está guardado.")
    return _cm_admin_view()


@app.get("/api/admin/places", dependencies=[Depends(require_admin)])
def admin_places():
    return [{"id": p["id"], "name": p["name"], "city": p.get("city")} for p in store.places()]


@app.post("/api/admin/place", dependencies=[Depends(require_admin)])
def admin_place(body: AdminPlaceIn):
    """O administrador troca o local (sem gastar as trocas da pessoa) e/ou libera de novo as 2 trocas."""
    table = "solo_sessions" if body.kind == "solo" else "hunts"
    if store.place_state(table, body.id) is None:
        raise HTTPException(404, "Não encontrado (talvez tenha sido apagado).")
    if body.place_id is not None:
        if store.place(body.place_id) is None:
            raise HTTPException(404, "Hunt não encontrada.")
        store.update_place(table, body.id, body.place_id, False)
    if body.reset_edits:
        store.reset_place_edits(table, body.id)
    st = store.place_state(table, body.id)
    return {"place": _place_ref(st["place_id"], {}), "place_edits": st["place_edits"], "edit_limit": PLACE_EDIT_LIMIT}


class AdminRawIn(BaseModel):
    raw_text: Annotated[str, Field(min_length=1, max_length=RAW_MAX)]


class AdminInputIn(AdminRawIn):
    kind: Literal["solo", "hunt"]
    ref_id: int = Field(ge=1)
    name: Name


@app.post("/api/admin/input", dependencies=[Depends(require_admin)])
def admin_input(body: AdminInputIn):
    """0.31.2: o administrador corrige os valores de um Input Analyser já salvo (o jogador não edita)."""
    got = store.set_input(body.kind, body.ref_id, body.name, _parse_input(body.raw_text))
    if got is None:
        raise HTTPException(404, "Esse personagem não tem Input Analyser salvo nessa hunt.")
    return {"input": _input_view(got)}


@app.delete("/api/admin/input/{kind}/{ref_id}/{name}", dependencies=[Depends(require_admin)])
def admin_input_delete(kind: Literal["solo", "hunt"], ref_id: int, name: Name):
    """Apaga o Input Analyser para o jogador poder enviar de novo."""
    if not store.delete_input(kind, ref_id, name):
        raise HTTPException(404, "Esse personagem não tem Input Analyser salvo nessa hunt.")
    return {"ok": True}


@app.post("/api/admin/hunt/{hunt_id}/party", dependencies=[Depends(require_admin)])
def admin_party_session(hunt_id: int, body: AdminRawIn):
    """0.31.2: troca o Party Hunt Analyser de um lootsplit pelo texto colado (mesmo id, local e Input Analysers)."""
    _load_hunt("hunt", hunt_id)
    report = _parse_party(body.raw_text)
    got = store.update_hunt_report(hunt_id, report, body.raw_text)
    if got is None:
        raise HTTPException(409, "Já existe outro lootsplit igual a esse texto.")
    return {"hunt": got}


@app.post("/api/admin/solo/{session_id}/session", dependencies=[Depends(require_admin)])
def admin_hunt_session(session_id: int, body: AdminRawIn):
    """0.31.2: troca o Hunt Analyser de uma sessão pelo texto colado (mesmo id, local e Input Analyser)."""
    row = store.solo_session(session_id)
    if row is None:
        raise HTTPException(404, "Sessão não encontrada.")
    try:
        session = parse_solo_session(body.raw_text)
    except ParseError as e:
        raise HTTPException(422, str(e))
    got = store.replace_solo(session_id, session.fingerprint(row["name"]), session.to_dict(), body.raw_text)
    if got == {}:
        raise HTTPException(409, "Já existe outra sessão igual a esse texto.")
    got.pop("raw_text", None)
    return {"session": got}


VIGIA_FILE = DATA_DIR / "vigia.json"  # escrito pelo tools/vigia.ps1 (Agendador do Windows)


@app.get("/api/admin/status", dependencies=[Depends(require_admin)])
def admin_status():
    """Backups automáticos e o último resultado do vigia do site (painel do criador)."""
    backups = sorted((p.name for p in BACKUP_DIR.glob("artemis-*.db")), reverse=True) if BACKUP_DIR.exists() else []
    try:
        vigia = json.loads(VIGIA_FILE.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        vigia = None
    return {"last_backup": store.meta("last_backup"), "backups": backups, "keep": BACKUP_KEEP, "vigia": vigia,
            "store_free": _store_free_on()}


@app.post("/api/admin/keys", dependencies=[Depends(require_admin)])
def admin_create(body: NewKeyIn):
    try:
        return store.create_key(NEW_KEY_DAYS, body.label.strip())
    except ValueError as e:
        raise HTTPException(422, str(e))


@app.post("/api/admin/keys/renew-all", dependencies=[Depends(require_admin)])
def admin_renew_all(body: DaysIn):
    try:
        return {"renewed": store.renew_all(body.days)}
    except ValueError as e:
        raise HTTPException(422, str(e))


@app.post("/api/admin/keys/{key}/renew", dependencies=[Depends(require_admin)])
def admin_renew(key: str, body: DaysIn):
    _admin_key(key)
    try:
        return store.renew_key(key, body.days)
    except ValueError as e:
        raise HTTPException(422, str(e))


class OnIn(BaseModel):
    on: bool


@app.post("/api/admin/keys/{key}/lifetime", dependencies=[Depends(require_admin)])
def admin_lifetime(key: str, body: OnIn):
    """"Amigo do adm": o código nunca vence (o vencimento some para a pessoa)."""
    _admin_key(key)
    return store.set_lifetime(key, body.on)


@app.get("/api/admin/keys/{key}/logins", dependencies=[Depends(require_admin)])
def admin_logins(key: str):
    return store.logins(key)


@app.get("/api/admin/screens", dependencies=[Depends(require_admin)])
def admin_screens(days: int = 7):
    days = 30 if days == 30 else 7
    since = ach.local_day(datetime.now(timezone.utc).isoformat()) - timedelta(days=days - 1)
    return {"days": days, "screens": store.screen_report(since.isoformat())}


_MONTH_RE = re.compile(r"\d{4}-(0[1-9]|1[0-2])")


@app.get("/api/admin/report", dependencies=[Depends(require_admin)])
def admin_report(month: str = ""):
    """0.21.0: números do mês para o relatório de visitas (fansites@tibia.com, até o dia 3)."""
    if not month:  # padrão: o mês que acabou (é ele que vai no relatório do começo do mês)
        today = ach.local_day(datetime.now(timezone.utc).isoformat())
        month = (today.replace(day=1) - timedelta(days=1)).strftime("%Y-%m")
    if not _MONTH_RE.fullmatch(month):
        raise HTTPException(422, "Mês no formato AAAA-MM.")
    return store.month_report(month)


@app.get("/api/admin/contacts", dependencies=[Depends(require_admin)])
def admin_contacts():
    """0.21.0: mensagens da tela de contato (e quantos robôs caíram no campo escondido)."""
    return {**store.contacts(), "email_on": mailer.configured(), "to": CONTACT_EMAIL}


@app.post("/api/admin/contacts/{contact_id}/read", dependencies=[Depends(require_admin)])
def admin_contact_read(contact_id: int, body: OnIn):
    if not store.mark_contact(contact_id, read=body.on):
        raise HTTPException(404, "Mensagem não encontrada.")
    return {"read": body.on}


RECOVERY_LABEL = {"lost_code":"Código de acesso: perdeu o código", "char_taken": "Código de acesso: personagem já tem código",
                  "key_taken": "Código de acesso: código já está em outra conta",
                  "lost_login": "Conta/senha: esqueceu a conta ou a senha"}


@app.get("/api/admin/recovery", dependencies=[Depends(require_admin)])
def admin_recovery():
    """0.16.0: quem pediu ajuda para recuperar o código (o painel abre o WhatsApp).
    0.17.0: também "esqueceu conta/senha", com as contas que batem com o que a pessoa lembra."""
    out = []
    for r in store.open_recoveries():
        acc = store.account(r["account_id"]) if r["account_id"] else None
        owner = store.char_owner(r["character"]) if r["character"] else None
        candidates = {}
        if r["reason"] == "lost_login":
            for a in (store.account_by_name(r["username"]), store.account_for_key(owner) if owner else None):
                if a:
                    candidates[a["id"]] = {"id": a["id"], "username": a["username"], "key": a["access_key"]}
        out.append({**r, "kind": "login" if r["reason"] == "lost_login" else "code",
                    "reason_label": RECOVERY_LABEL.get(r["reason"], r["reason"]),
                    "account_key": acc["access_key"] if acc else None, "char_key": owner,
                    "candidates": list(candidates.values())})
    return out


@app.post("/api/admin/accounts/{account_id}/reset-code", dependencies=[Depends(require_admin)])
def admin_reset_code(account_id: int):
    """0.17.0: código de uso único (24 h) para a pessoa criar nova senha. O adm nunca vê nem define a senha."""
    acc = store.account(account_id)
    if acc is None:
        raise HTTPException(404, "Conta não encontrada.")
    return {"username": acc["username"], "code": store.new_reset_code(account_id), "hours": store.RESET_HOURS}


@app.post("/api/admin/recovery/{request_id}/done", dependencies=[Depends(require_admin)])
def admin_recovery_done(request_id: int):
    if not store.finish_recovery(request_id):
        raise HTTPException(404, "Pedido não encontrado (ou já resolvido).")
    return {"done": True}


@app.post("/api/admin/store", dependencies=[Depends(require_admin)])
def admin_store(body: OnIn):
    store.set_meta("store_free", "on" if body.on else "off")
    return {"free": body.on}


@app.post("/api/admin/keys/{key}/trust", dependencies=[Depends(require_admin)])
def admin_force_main(key: str, body: CharIn):
    _admin_key(key)
    ch = char_or_404(body.character, fresh=True)
    _admin_char_free(key, ch.name)
    store.force_main(key, ch.name)
    return {"key": normalize_key(key), "main_char": ch.name, "trusted": True}


def _admin_char_free(key: str, name: str) -> None:
    owner = store.char_owner(name)
    if owner and owner != normalize_key(key):
        raise HTTPException(409, f"{name} já está na chave {owner}. Tire de lá (Resetar dono) antes.")
    if not owner and store.char_count(key) >= store.MAX_CHARS_PER_KEY:
        raise HTTPException(400, f"Essa chave já tem {store.MAX_CHARS_PER_KEY} personagens.")


@app.post("/api/admin/keys/{key}/chars", dependencies=[Depends(require_admin)])
def admin_add_char(key: str, body: CharIn):
    """0.15.0: validação manual — o criador vincula um personagem sem código de verificação."""
    _admin_key(key)
    ch = char_or_404(body.character, fresh=True)
    _admin_char_free(key, ch.name)
    store.add_char_manual(key, ch.name)
    return {"key": normalize_key(key), "character": ch.name, "chars": store.key_chars(normalize_key(key))}


@app.post("/api/admin/keys/{key}/untrust", dependencies=[Depends(require_admin)])
def admin_untrust(key: str):
    _admin_key(key)
    store.set_trusted(key, False)
    return {"trusted": False}


@app.post("/api/admin/keys/{key}/reset", dependencies=[Depends(require_admin)])
def admin_reset(key: str):
    _admin_key(key)
    store.reset_key(key)
    return {"reset": True}


@app.delete("/api/admin/keys/{key}", dependencies=[Depends(require_admin)])
def admin_revoke(key: str):
    if not store.revoke_key(key):
        raise HTTPException(404, "Código não encontrado.")
    return {"deleted": True}


@app.get("/admin", include_in_schema=False)
def admin_page(request: Request):
    if any(h in request.headers for h in _PROXY_HEADERS):
        raise HTTPException(404)
    return FileResponse(WEB_DIR / "admin.html", headers={"Cache-Control": "no-cache"})


@app.get("/admin.js", include_in_schema=False)
def admin_script(request: Request):
    """0.17.0: script do painel fora do HTML (CSP sem 'unsafe-inline'); só no PC do criador, como o painel."""
    if any(h in request.headers for h in _PROXY_HEADERS):
        raise HTTPException(404)
    return FileResponse(WEB_DIR / "admin.js", media_type="text/javascript", headers={"Cache-Control": "no-cache"})


@app.get("/app.js", include_in_schema=False)
def app_script():
    """0.17.0: script do site fora do HTML (CSP sem 'unsafe-inline')."""
    return FileResponse(WEB_DIR / "app.js", media_type="text/javascript", headers={"Cache-Control": "no-cache"})


@app.get("/wiki-pages.js", include_in_schema=False)
def wiki_pages_script():
    """0.33.1: títulos de página conferidos; o site só cria link para nome que está nessa lista."""
    return FileResponse(WEB_DIR / "wiki-pages.js", media_type="text/javascript", headers={"Cache-Control": "no-cache"})


@app.get("/fandom-pages.js", include_in_schema=False)
def fandom_pages_script():
    """0.34.0: títulos conferidos na TibiaWiki em inglês."""
    return FileResponse(WEB_DIR / "fandom-pages.js", media_type="text/javascript", headers={"Cache-Control": "no-cache"})


# ------------------------------------------------------------------ site
@app.get("/", include_in_schema=False)
def index():
    return FileResponse(WEB_DIR / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/envio", include_in_schema=False)
def link_page():
    """0.23.0: página do link de envio (o código do link fica depois do #, que nunca chega ao servidor)."""
    return FileResponse(WEB_DIR / "envio.html", headers={"Cache-Control": "no-cache"})


@app.get("/envio.js", include_in_schema=False)
def link_script():
    return FileResponse(WEB_DIR / "envio.js", media_type="text/javascript", headers={"Cache-Control": "no-cache"})


@app.get("/sw.js", include_in_schema=False)
def service_worker():
    return FileResponse(WEB_DIR / "sw.js", media_type="text/javascript", headers={"Cache-Control": "no-cache"})


# Ícone do app na tela inicial (só é instalado se a pessoa tocar em "Sim" no aviso do site).
_STATIC = {"manifest.webmanifest": "application/manifest+json", "icon-192.png": "image/png",
           "icon-512.png": "image/png", "icon-maskable.png": "image/png",
           # 0.21.0: Fankit oficial da CipSoft (logo do Tibia no rodapé e arte das vocações)
           **{f"fk-{n}.png": "image/png" for n in ("tibia-logo", "voc-knight", "voc-paladin", "voc-druid", "voc-sorcerer")}}
# 0.19.0: idiomas (motor + dicionários). Sem cache longo: tradução nova chega na hora.
I18N_LANGS = ("en", "es", "ja", "de", "pl", "fr", "ru")  # 0.20.0: + alemão, polonês, francês e russo
_I18N = {"i18n.js": "text/javascript", **{f"i18n-{c}.json": "application/json" for c in I18N_LANGS}}


@app.get("/{filename}", include_in_schema=False)
def static_file(filename: str):
    if filename in _I18N:
        return FileResponse(WEB_DIR / filename, media_type=_I18N[filename], headers={"Cache-Control": "no-cache"})
    if filename not in _STATIC:  # lista fechada: nenhum outro arquivo da pasta sai por aqui
        raise HTTPException(404)
    return FileResponse(WEB_DIR / filename, media_type=_STATIC[filename], headers={"Cache-Control": "max-age=86400"})
