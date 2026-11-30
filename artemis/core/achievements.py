"""Conquistas e sequência de dias (funções puras, sem banco).

- Conquistas são por personagem e calculadas a partir das sessões solo e party hunts dele.
- A sequência é do código de acesso: dias seguidos em que o código enviou alguma hunt ou sessão.
  Cada 30 dias seguidos rendem +7 dias de validade do código (uma vez por bloco de 30 dias).
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

# Brasil sem horário de verão desde 2019: o "dia" do app é o dia em Brasília, mesmo com o
# servidor (Docker) em UTC.
LOCAL_TZ = timezone(timedelta(hours=-3))

STREAK_TARGET = 30      # dias seguidos...
STREAK_REWARD_DAYS = 7  # ...rendem +7 dias de validade do código de acesso
MIN_RATE_SECONDS = 600  # conquistas "por hora" ignoram sessões com menos de 10 minutos


def local_day(iso: str) -> date:
    """Data local (Brasília) de um horário salvo em ISO (com ou sem fuso; sem fuso = UTC)."""
    dt = datetime.fromisoformat(iso)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(LOCAL_TZ).date()


def today() -> date:
    return datetime.now(LOCAL_TZ).date()


def runs(days: set[date], frozen: set[date] = frozenset()) -> list[tuple[date, int]]:
    """Sequências de dias consecutivos: [(primeiro_dia, tamanho)], em ordem.
    0.17.0: dias `frozen` (chave vencida) não contam nem quebram a sequência — ela fica congelada."""
    out: list[list] = []  # [primeiro, tamanho, último]
    for d in sorted(days):
        if out:
            last = out[-1][2]
            gap = (last + timedelta(days=i) for i in range(1, (d - last).days))
            if all(g in frozen for g in gap):
                out[-1][1] += 1
                out[-1][2] = d
                continue
        out.append([d, 1, d])
    return [(first, size) for first, size, _ in out]


def current_streak(days: set[date], ref: date | None = None, frozen: set[date] = frozenset()) -> int:
    """Dias seguidos até hoje. Se hoje ainda não teve envio, a sequência de ontem continua valendo.
    Dia sem envio quebra a sequência; dia com a chave vencida (`frozen`) só é pulado."""
    ref = ref or today()
    d = ref if ref in days else ref - timedelta(days=1)
    n = 0
    while True:
        if d in days:
            n += 1
        elif d not in frozen:
            break
        d -= timedelta(days=1)
    return n


def streak_rewards(days: set[date], frozen: set[date] = frozenset()) -> list[str]:
    """Ids das recompensas merecidas: um por bloco completo de 30 dias em cada sequência."""
    return [f"streak{STREAK_TARGET}:{first.isoformat()}:{n}"
            for first, size in runs(days, frozen) for n in range(1, size // STREAK_TARGET + 1)]


def streak_info(days: set[date], ref: date | None = None, frozen: set[date] = frozenset()) -> dict:
    ref = ref or today()
    cur = current_streak(days, ref, frozen)
    return {
        "current": cur,
        "target": STREAK_TARGET,
        "reward_days": STREAK_REWARD_DAYS,
        "progress": cur % STREAK_TARGET,
        "next_reward_in": STREAK_TARGET - cur % STREAK_TARGET,
        "active_today": ref in days,
        # últimos 30 dias, do mais antigo para hoje
        "calendar": [(ref - timedelta(days=i)) in days for i in range(STREAK_TARGET - 1, -1, -1)],
        # 0.17.0: dias congelados (chave vencida), na mesma ordem do calendário
        "calendar_frozen": [(ref - timedelta(days=i)) in frozen and (ref - timedelta(days=i)) not in days
                            for i in range(STREAK_TARGET - 1, -1, -1)],
    }


def _per_hour(value: int, seconds: int) -> int:
    return round(value * 3600 / seconds) if seconds else 0


def _top_in_party(hunts: list[dict], name_key: str, metric: str) -> int:
    """Em quantas party hunts o personagem teve o maior valor da métrica (dano ou cura)."""
    n = 0
    for h in hunts:
        players = h.get("players") or []
        if len(players) < 2:
            continue
        best = max(players, key=lambda p: p.get(metric) or 0)
        if (best.get(metric) or 0) > 0 and " ".join(best["name"].split()).lower() == name_key:
            n += 1
    return n


# 0.35.4: conquistas em grupos e em níveis (🥉 bronze, 🥈 prata, 🥇 ouro). Os ids antigos continuam sendo o 1º nível,
# assim ninguém perde o que já tinha. `chain` junta os níveis da mesma conquista; `metric` diz de onde vem o número;
# `fmt` diz como a tela mostra o progresso (num, kk ou time).
# (id, emoji, título, descrição, meta, metric, chain, tier, grupo, fmt)
GROUPS = [("hunt", "🏹 Caçadas"), ("party", "👥 Party"), ("boss", "👑 Bosses"), ("progress", "📈 Progresso"), ("special", "🎉 Especiais")]
TIBIA_30 = date(2027, 1, 7)  # aniversário de 30 anos do Tibia (anunciado no Winter Update 2026)

DEFINITIONS = [
    ("first_solo", "🗡️", "Primeira caçada", "Envie sua primeira sessão no Hunt Session Stacker.", 1, "solo", None, None, "hunt", "num"),
    ("solo_50", "📚", "Veterano", "Envie 50 sessões no Stacker.", 50, "solo", "solo", "bronze", "hunt", "num"),
    ("solo_150", "📚", "Veterano", "Envie 150 sessões no Stacker.", 150, "solo", "solo", "prata", "hunt", "num"),
    ("solo_500", "📚", "Veterano", "Envie 500 sessões no Stacker.", 500, "solo", "solo", "ouro", "hunt", "num"),
    ("marathon", "⏱️", "Maratona", "Faça uma sessão de 3 horas ou mais.", 3 * 3600, "longest", "marathon", "bronze", "hunt", "time"),
    ("marathon_5", "⏱️", "Maratona", "Faça uma sessão de 5 horas ou mais.", 5 * 3600, "longest", "marathon", "prata", "hunt", "time"),
    ("marathon_8", "⏱️", "Maratona", "Faça uma sessão de 8 horas ou mais.", 8 * 3600, "longest", "marathon", "ouro", "hunt", "time"),
    ("loot_kk", "💰", "Primeiro kk", "Junte 1kk de loot numa única sessão.", 1_000_000, "best_loot", "loot", "bronze", "hunt", "kk"),
    ("loot_5kk", "💰", "Bolsa cheia", "Junte 5kk de loot numa única sessão.", 5_000_000, "best_loot", "loot", "prata", "hunt", "kk"),
    ("loot_20kk", "💰", "Tesouro", "Junte 20kk de loot numa única sessão.", 20_000_000, "best_loot", "loot", "ouro", "hunt", "kk"),
    ("xp_kk", "⚡", "Máquina de XP", "Passe de 1kk de XP/h numa sessão (10 min ou mais).", 1_000_000, "best_xph", "xph", "bronze", "hunt", "kk"),
    ("xp_3kk", "⚡", "Máquina de XP", "Passe de 3kk de XP/h numa sessão (10 min ou mais).", 3_000_000, "best_xph", "xph", "prata", "hunt", "kk"),
    ("xp_6kk", "⚡", "Máquina de XP", "Passe de 6kk de XP/h numa sessão (10 min ou mais).", 6_000_000, "best_xph", "xph", "ouro", "hunt", "kk"),
    ("explorer", "🗺️", "Explorador", "Cace em 10 hunts diferentes.", 10, "places", "explorer", "bronze", "hunt", "num"),
    ("explorer_25", "🗺️", "Explorador", "Cace em 25 hunts diferentes.", 25, "places", "explorer", "prata", "hunt", "num"),
    ("explorer_50", "🗺️", "Explorador", "Cace em 50 hunts diferentes.", 50, "places", "explorer", "ouro", "hunt", "num"),
    ("slayer", "🐉", "Exterminador", "Mate 10.000 criaturas somando todas as sessões.", 10_000, "kills", "slayer", "bronze", "hunt", "kk"),
    ("slayer_100k", "🐉", "Exterminador", "Mate 100.000 criaturas somando todas as sessões.", 100_000, "kills", "slayer", "prata", "hunt", "kk"),
    ("slayer_1m", "🐉", "Exterminador", "Mate 1.000.000 de criaturas somando todas as sessões.", 1_000_000, "kills", "slayer", "ouro", "hunt", "kk"),
    ("profit_10", "💹", "Sempre no lucro", "Faça 10 sessões seguidas com balance positivo.", 10, "profit_run", None, None, "hunt", "num"),
    ("week", "🔥", "Semana perfeita", "Cace 7 dias seguidos (sessões ou party hunts).", 7, "days", "days", "bronze", "hunt", "num"),
    ("month", "🔥", "Mês perfeito", "Cace 30 dias seguidos (sessões ou party hunts).", 30, "days", "days", "prata", "hunt", "num"),
    ("days_100", "🔥", "Cem dias", "Cace 100 dias seguidos (sessões ou party hunts).", 100, "days", "days", "ouro", "hunt", "num"),
    ("merchant", "🧺", "Mercador", "Marque um item como vendido na lista de venda.", 1, "sold", None, None, "hunt", "num"),
    ("first_party", "🤝", "Primeira PT", "Participe de uma party hunt enviada pelo Lootsplit.", 1, "parties", None, None, "party", "num"),
    ("party_25", "🛡️", "Parceiro fiel", "Participe de 25 party hunts.", 25, "parties", "partner", "bronze", "party", "num"),
    ("party_100", "🛡️", "Parceiro fiel", "Participe de 100 party hunts.", 100, "parties", "partner", "prata", "party", "num"),
    ("party_300", "🛡️", "Parceiro fiel", "Participe de 300 party hunts.", 300, "parties", "partner", "ouro", "party", "num"),
    ("frontline", "⚔️", "Linha de frente", "Seja quem mais causou dano da PT em 10 party hunts.", 10, "top_damage", None, None, "party", "num"),
    ("guardian", "✨", "Anjo da guarda", "Seja quem mais curou na PT em 10 party hunts.", 10, "top_healing", None, None, "party", "num"),
    ("payer_10", "✅", "Bom pagador", "Marque “Já paguei” em 10 transferências.", 10, "paid", "payer", "bronze", "party", "num"),
    ("payer_50", "✅", "Bom pagador", "Marque “Já paguei” em 50 transferências.", 50, "paid", "payer", "prata", "party", "num"),
    ("fast_payer", "⏩", "Acerto rápido", "Pague 10 transferências em até 24 horas depois do lootsplit.", 10, "paid_fast", None, None, "party", "num"),
    ("leader", "📋", "Líder da PT", "Envie 10 lootsplits você mesmo.", 10, "sent_splits", None, None, "party", "num"),
    ("team", "👥", "Time formado", "Faça parte de uma party registrada em Minhas parties.", 1, "teams", None, None, "party", "num"),
    ("first_boss", "👑", "Primeiro boss", "Registre a sua primeira sessão ou lootsplit de boss.", 1, "boss_entries", None, None, "boss", "num"),
    ("boss_10", "🏹", "Caçador de bosses", "Mate 10 bosses.", 10, "boss_kills", "boss_kills", "bronze", "boss", "num"),
    ("boss_50", "🏹", "Caçador de bosses", "Mate 50 bosses.", 50, "boss_kills", "boss_kills", "prata", "boss", "num"),
    ("boss_200", "🏹", "Caçador de bosses", "Mate 200 bosses.", 200, "boss_kills", "boss_kills", "ouro", "boss", "num"),
    ("bestiary_10", "📖", "Bestiário", "Mate 10 bosses diferentes.", 10, "boss_kinds", "bestiary", "bronze", "boss", "num"),
    ("bestiary_25", "📖", "Bestiário", "Mate 25 bosses diferentes.", 25, "boss_kinds", "bestiary", "prata", "boss", "num"),
    ("rare_drop", "💎", "Sorte grande", "Consiga o seu primeiro drop raro de boss.", 1, "rare", None, None, "boss", "num"),
    ("set_done", "🧩", "Coleção completa", "Use um conjunto completo do cofre (ex.: as 5 Crypt Runes).", 1, "crafts", None, None, "boss", "num"),
    ("vault_sold", "🏦", "Cofre cheio", "Venda 5 drops que você guardou no cofre da rotação.", 5, "vault_sold", None, None, "boss", "num"),
    ("rotation_4", "🔁", "Rotação em dia", "Faça a mesma rotação de bosses em 4 semanas seguidas.", 4, "rotation_weeks", None, None, "boss", "num"),
    ("levels_10", "⬆️", "Subindo", "Ganhe 10 levels desde que o 4rt3mi5 começou a acompanhar o seu XP.", 10, "levels", "levels", "bronze", "progress", "num"),
    ("levels_50", "⬆️", "Subindo", "Ganhe 50 levels desde que o 4rt3mi5 começou a acompanhar o seu XP.", 50, "levels", "levels", "prata", "progress", "num"),
    ("levels_100", "⬆️", "Subindo", "Ganhe 100 levels desde que o 4rt3mi5 começou a acompanhar o seu XP.", 100, "levels", "levels", "ouro", "progress", "num"),
    ("goal_met", "🎯", "Meta cumprida", "Alcance uma das suas metas do Stacker (XP ou loot do dia ou da semana).", 1, "goals_met", None, None, "progress", "num"),
    ("vip_5", "⭐", "Rede de amigos", "Tenha 5 pessoas na sua VIP List.", 5, "vips", None, None, "progress", "num"),
    ("tibia_30", "🎂", "30 anos de Tibia", "Cace no dia 07/01/2027, aniversário de 30 anos do Tibia.", 1, "tibia30", None, None, "special", "num"),
]


def _longest_week_run(days: list[date]) -> int:
    """Maior número de semanas seguidas (segunda a domingo) que aparecem em `days`."""
    weeks = {d - timedelta(days=d.weekday()) for d in days}
    best = cur = 0
    prev = None
    for w in sorted(weeks):
        cur = cur + 1 if prev and (w - prev).days == 7 else 1
        best, prev = max(best, cur), w
    return best


def rotation_weeks(rotations: list[tuple[date, str]]) -> int:
    """Rotação em dia: a mesma rotação (pelo nome) no maior número de semanas seguidas."""
    by_name: dict[str, list[date]] = {}
    for day, name in rotations:
        by_name.setdefault(name, []).append(day)
    return max((_longest_week_run(ds) for ds in by_name.values()), default=0)


def profit_run(solo: list[dict]) -> int:
    """Maior sequência de sessões seguidas (em ordem de horário) com balance positivo."""
    best = cur = 0
    for s in sorted(solo, key=lambda s: s["started_at"]):
        cur = cur + 1 if (s.get("balance") or 0) > 0 else 0
        best = max(best, cur)
    return best


def goals_met(solo: list[dict], goals: list[dict]) -> int:
    """Quantas metas (dia/semana × XP/loot) já foram alcançadas em algum dia ou semana."""
    n = 0
    for g in goals:
        sums: dict[date, int] = {}
        for s in solo:
            d = local_day(s["started_at"])
            if g["period"] == "week":
                d -= timedelta(days=d.weekday())
            sums[d] = sums.get(d, 0) + int((s.get("xp") if g["metric"] == "xp" else s.get("loot_value")) or 0)
        if g["target"] > 0 and any(v >= g["target"] for v in sums.values()):
            n += 1
    return n


def evaluate(name: str, solo: list[dict], hunts: list[dict], sold_items: int = 0,
             frozen: set[date] = frozenset(), extra: dict | None = None) -> list[dict]:
    """Conquistas de um personagem.

    solo: sessões do Stacker com `xp`, `duration_seconds`, `loot_value`, `place_id`, `kills`, `balance` e `started_at`.
    hunts: party hunts (relatórios) em que o personagem aparece, com `players` e `started_at`.
    extra (0.35.4): números que vêm de outras partes do site (bosses, pagamentos, VIP...). O que faltar conta como 0.
    """
    extra = extra or {}
    key = " ".join(name.split()).lower()
    longs = [s for s in solo if s["duration_seconds"] >= MIN_RATE_SECONDS]
    hunt_days = {date.fromisoformat(s["started_at"][:10]) for s in solo}
    hunt_days |= {date.fromisoformat(h["started_at"][:10]) for h in hunts if h.get("started_at")}
    best_run = max((size for _, size in runs(hunt_days, frozen)), default=0)
    played = {local_day(s["started_at"]) for s in solo} | {local_day(h["started_at"]) for h in hunts if h.get("started_at")}
    played |= set(extra.get("boss_days") or [])
    values = {
        "solo": len(solo),
        "parties": len(hunts),
        "longest": max((s["duration_seconds"] for s in solo), default=0),
        "best_loot": max((s.get("loot_value") or 0 for s in solo), default=0),
        "best_xph": max((_per_hour(s["xp"], s["duration_seconds"]) for s in longs), default=0),
        "places": len({s["place_id"] for s in solo if s.get("place_id")}),
        "kills": sum(k["count"] for s in solo for k in s.get("kills", [])),
        "top_damage": _top_in_party(hunts, key, "damage"),
        "top_healing": _top_in_party(hunts, key, "healing"),
        "days": best_run,
        "sold": sold_items,
        "profit_run": profit_run(solo),
        "tibia30": 1 if TIBIA_30 in played else 0,
    }
    for k, v in extra.items():
        if k not in values and isinstance(v, (int, float)):
            values[k] = v
    out = []
    for aid, emoji, title, desc, target, metric, chain, tier, group, fmt in DEFINITIONS:
        v = max(0, int(values.get(metric, 0)))
        out.append({"id": aid, "emoji": emoji, "title": title, "description": desc, "value": min(v, target),
                    "target": target, "unlocked": v >= target, "pct": min(100, round(v * 100 / target)),
                    "chain": chain or aid, "tier": tier, "group": group, "fmt": fmt})
    return out
