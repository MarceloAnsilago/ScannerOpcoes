"""Selecao numerica de pares PUT/CALL. Espelha SelecaoStrikes.mqh."""
from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import dataclass
from functools import cmp_to_key

from .modelo import CALL, PUT, Contrato


@dataclass(frozen=True)
class Par:
    ativo: str
    vencimento: int
    strike: float
    distancia: float       # % absoluto ate o preco; -1 sem preco valido
    put: str
    call: str


def distancia_pct(strike: float, preco: float | None) -> float:
    if not preco or not math.isfinite(preco) or not math.isfinite(strike) or strike <= 0 or preco <= 0:
        return -1.0
    return abs(strike - preco) / preco * 100


def formar_pares(contratos: list[Contrato], precos: dict[str, float], agora: int,
                 dias_min: float = 1, dias_max: float = 14) -> list[Par]:
    grupos = defaultdict(lambda: {CALL: [], PUT: []})
    for c in contratos:
        if c.vencimento > agora and dias_min <= (c.vencimento - agora) / 86400 <= dias_max:
            grupos[c.ativo, c.vencimento, f"{c.strike:.10f}"][c.direito].append(c)
    return [Par(p.ativo, p.vencimento, p.strike, distancia_pct(p.strike, precos.get(p.ativo)), p.simbolo, c.simbolo)
            for g in grupos.values() for p in g[PUT] for c in g[CALL]]


def selecionar(pares: list[Par], ativos: list[str], por_ativo: int, faixa_pct: float = 10) -> list[Par]:
    """Ordem: ativo, vencimento, distancia, strike, codigos. Somente pares completos."""
    posicao = {a: i for i, a in enumerate(ativos)}

    def comparar(a: Par, b: Par) -> int:
        for x, y, eps in ((posicao[a.ativo], posicao[b.ativo], 0), (a.vencimento, b.vencimento, 0),
                          (a.distancia, b.distancia, 1e-9), (a.strike, b.strike, 1e-9)):
            if abs(x - y) > eps:
                return -1 if x < y else 1
        x, y = (a.put, a.call), (b.put, b.call)
        return (x > y) - (x < y)

    validos = [p for p in pares if p.ativo in posicao and p.distancia >= 0
               and (faixa_pct <= 0 or p.distancia <= faixa_pct + 1e-9)]
    nomes: dict[str, set[str]] = {a: set() for a in ativos}
    escolhidos = []
    for p in sorted(validos, key=cmp_to_key(comparar)):
        novos = {p.put, p.call} - nomes[p.ativo]
        if len(nomes[p.ativo]) + len(novos) <= por_ativo:
            nomes[p.ativo] |= novos
            escolhidos.append(p)
    return escolhidos


def selecionar_grade(pares: list[Par], ativos: list[str], vencimentos: int, strikes: int) -> list[Par]:
    """Para exibicao: os strikes mais proximos em cada um dos primeiros vencimentos."""
    saida = []
    for a in ativos:
        do_ativo = [p for p in pares if p.ativo == a and p.distancia >= 0]
        for v in sorted({p.vencimento for p in do_ativo})[:vencimentos]:
            saida += selecionar([p for p in do_ativo if p.vencimento == v], [a], strikes * 2, 0)
    return saida


def simbolos(pares: list[Par]) -> list[str]:
    return list(dict.fromkeys(s for p in pares for s in (p.put, p.call)))
