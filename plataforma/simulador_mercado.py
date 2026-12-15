"""Mercado ficticio coerente para demonstrar a plataforma. Todo codigo de opcao comeca com SIM."""
from __future__ import annotations

import math
import random
import time
from datetime import datetime, timedelta, timezone

from .modelo import CALL, PUT, Contrato, Cotacao
from .simulador import PRECOS

PASSO = {"PETR4": 0.5, "VALE3": 1.0, "BOVA11": 2.0}


def _n(x: float) -> float:
    return (1 + math.erf(x / math.sqrt(2))) / 2


def premio(direito: str, s: float, k: float, t: float, vol: float = 0.32, r: float = 0.1) -> float:
    d1 = (math.log(s / k) + (r + vol * vol / 2) * t) / (vol * math.sqrt(t))
    d2 = d1 - vol * math.sqrt(t)
    call = s * _n(d1) - k * math.exp(-r * t) * _n(d2)
    return max(0.0, call if direito == CALL else call - s + k * math.exp(-r * t))


class MercadoSimulado:
    nome, real = "SIMULADOR", False

    def __init__(self, semente: int | None = None, agora=time.time, atividade: float = 0.12):
        self.rng, self.agora, self.atividade, self.falhas_leitura = random.Random(semente), agora, atividade, 0
        self.precos = dict(PRECOS)
        self.contratos: dict[str, Contrato] = {}
        self.ultimas: dict[str, Cotacao] = {}
        self.ligado = True

    def agora_servidor(self) -> float:
        return self.agora() - 3 * 3600

    def conectado(self) -> bool:
        return self.ligado

    def catalogo(self, ativos: list[str]) -> list[Contrato]:
        self.contratos = {}
        hoje = datetime.fromtimestamp(self.agora_servidor(), timezone.utc).replace(hour=23, minute=59, second=59, microsecond=0)
        sexta = hoje + timedelta(days=(4 - hoje.weekday()) % 7 or 7)
        for a in ativos:
            centro = round(PRECOS[a] / PASSO[a])
            for v in range(6):
                venc = sexta + timedelta(days=7 * v)
                for i in range(-12, 13):
                    k = round((centro + i) * PASSO[a], 2)
                    for d in (CALL, PUT):
                        nome = f"SIM{a[:4]}{d[0]}{venc:%d%m}K{k:g}".replace(".", "_")
                        estilo = "AMERICANA" if d == CALL and i % 2 else "EUROPEIA"
                        self.contratos[nome] = Contrato(nome, a, d, k, int(venc.timestamp()), estilo)
        return list(self.contratos.values())

    def assinar(self, simbolos: list[str]) -> list[str]:
        return []

    def _cotar(self, s: str, ms: int) -> Cotacao:
        c = self.contratos.get(s)
        if c is None:
            p = round(self.precos[s], 2)
            return Cotacao(s, p, round(p + 0.02, 2), p, 100.0 * self.rng.randint(1, 50), ms, ms)
        dias = max(0.5, (c.vencimento - self.agora_servidor()) / 86400)
        justo = premio(c.direito, self.precos[c.ativo], c.strike, dias / 365)
        meio = max(0.01, justo * 0.02)
        bid, ask, sorte = round(justo - meio, 2), round(max(justo + meio, 0.02), 2), self.rng.random()
        return Cotacao(s, bid if bid > 0 else None, None if sorte < 0.02 else ask,
                       round(max(0.01, justo), 2) if sorte > 0.08 else None, 100.0 * self.rng.randint(1, 80), ms, ms)

    def ler(self, simbolos: list[str]) -> list[Cotacao]:
        ms, saida = int(self.agora() * 1000), []
        for a in self.precos:
            self.precos[a] = max(1.0, self.precos[a] * (1 + self.rng.gauss(0, 0.0002)))
        for s in simbolos:
            q = self.ultimas.get(s)
            if q is None or self.rng.random() < (0.6 if s in self.precos else self.atividade):
                q = self.ultimas[s] = self._cotar(s, ms)
            saida.append(Cotacao(q.simbolo, q.bid, q.ask, q.ultimo, q.volume_ultimo, q.tick_ms, ms))
        return saida

    def fechar(self) -> None:
        pass
