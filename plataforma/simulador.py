"""Fonte e servidor simulados. Servem para testar software; nao sao evidencia de mercado."""
from __future__ import annotations

import random
from dataclasses import replace

from .modelo import CALL, PUT, Contrato, Cotacao
from .publicador import FalhaPublicacao

PRECOS = {"PETR4": 39.0, "VALE3": 57.0, "BOVA11": 160.0}


class FonteSimulada:
    nome, real = "SIMULADOR", False

    def __init__(self, semente: int = 1, prob_mudanca: float = 0.2, inicio_ms: int = 1_800_000_000_000):
        self.rng, self.prob, self.relogio = random.Random(semente), prob_mudanca, inicio_ms
        self._conectado, self.falhas_leitura = True, 0
        self.estado: dict[str, Cotacao] = {}
        self.roteiro: dict[str, Cotacao] = {}   # substitui a proxima leitura do simbolo

    def agora_servidor(self) -> float:
        return self.relogio / 1000

    def avancar(self, ms: int) -> None:
        self.relogio += ms

    def derrubar(self) -> None:
        self._conectado = False

    def restaurar(self) -> None:
        self._conectado = True

    def conectado(self) -> bool:
        return self._conectado

    def catalogo(self, ativos: list[str]) -> list[Contrato]:
        base, saida = self.relogio // 1000, []
        for a in ativos:
            passo = PRECOS[a] * 0.005
            for v in range(1, 9):
                for k in range(-30, 31):
                    for d in (CALL, PUT):
                        saida.append(Contrato(f"{a[:4]}{d[0]}{v}{k + 30:02d}", a, d, round(PRECOS[a] + k * passo, 2),
                                              base + v * 7 * 86400, "EUROPEIA"))
        return saida

    def assinar(self, simbolos: list[str]) -> list[str]:
        for s in simbolos:
            if s not in self.estado:
                p = PRECOS.get(s, round(self.rng.uniform(0.2, 5), 2))
                self.estado[s] = Cotacao(s, p, round(p + 0.02, 2), p, 100.0, self.relogio, self.relogio)
        return []

    def ler(self, simbolos: list[str]) -> list[Cotacao]:
        saida = []
        for s in simbolos:
            q = self.roteiro.pop(s, None)
            if q is None:
                q = self.estado[s]
                if q.bid and self.rng.random() < self.prob:
                    p = max(0.01, round(q.bid + self.rng.choice((-0.01, 0.01)), 2))
                    q = replace(q, bid=p, ask=round(p + 0.02, 2), tick_ms=self.relogio)
                self.estado[s] = q
            saida.append(replace(q, lida_ms=self.relogio))
        return saida

    def fechar(self) -> None:
        pass


class ServidorSimulado:
    """Aplica as mesmas regras da funcao SQL publicar_lote."""

    def __init__(self):
        self.atual: dict[str, dict] = {}
        self.catalogo: dict[str, dict] = {}
        self.fonte: dict | None = None
        self.chamadas, self.falhar_antes, self.perder_resposta = 0, 0, 0

    def publicar_catalogo(self, coletor: str, itens: list[dict]) -> int:
        self.catalogo |= {i["simbolo"]: i for i in itens}
        return len(itens)

    def publicar(self, lote: dict) -> dict:
        self.chamadas += 1
        if self.falhar_antes:
            self.falhar_antes -= 1
            raise FalhaPublicacao("rede indisponivel")
        aceitas = 0
        for q in lote["cotacoes"]:
            a = self.atual.get(q["simbolo"])
            if a is None or (q["sessao"], q["seq"]) > (a["sessao"], a["seq"]):
                self.atual[q["simbolo"]] = q
                aceitas += 1
        f = lote["fonte"]
        if self.fonte is None or (f["sessao"], f["pulso"]) > (self.fonte["sessao"], self.fonte["pulso"]):
            self.fonte = f
        if self.perder_resposta:
            self.perder_resposta -= 1
            raise FalhaPublicacao("resposta perdida depois de gravar")
        return {"aceitas": aceitas, "ignoradas": len(lote["cotacoes"]) - aceitas, "desconhecidas": []}
