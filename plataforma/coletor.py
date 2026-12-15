"""Detecta mudancas, numera e enfileira. A publicacao ocorre em outra thread."""
from __future__ import annotations

import threading
import time
from collections import Counter

from .fila import Fila
from .fontes import Fonte
from .modelo import Cotacao, classificar, iso
from .publicador import VERSAO_CONTRATO, FalhaPermanente, FalhaPublicacao, Publicador


class Coletor:
    def __init__(self, fonte: Fonte, fila: Fila, simbolos: list[str], coletor_id: str = "local",
                 agora_ms=None, confirmar_ms: int = 30_000):
        self.fonte, self.fila, self.simbolos, self.id = fonte, fila, simbolos, coletor_id
        self.agora_ms = agora_ms or (lambda: time.time_ns() // 1_000_000)
        self.confirmar_ms = confirmar_ms
        self.sessao = fila.nova_sessao(self.agora_ms())
        self.ultimas: dict[str, Cotacao] = {}
        self.seqs, self.contagem = Counter(), Counter()
        self.enviada_em: dict[str, int] = {}
        self.conectado: bool | None = None
        self.ultima_leitura_ms: int | None = None

    def ciclo(self) -> int:
        """Uma leitura completa. Devolve quantas cotacoes foram enfileiradas."""
        self.contagem["ciclos"] += 1
        conectado = self.fonte.conectado()
        if self.conectado is not None and conectado != self.conectado:
            self.contagem["reconexoes" if conectado else "desconexoes"] += 1
        self.conectado = conectado
        if not conectado:
            return 0           # o terminal devolveria valores guardados como se fossem novos
        novas = []
        for q in self.fonte.ler(self.simbolos):
            antes, agora = self.ultimas.get(q.simbolo), q.lida_ms
            if antes:
                if antes.tick_ms and (q.tick_ms or 0) < antes.tick_ms:
                    self.contagem["fora_de_ordem"] += 1
                    continue
                if q.precos() == antes.precos():
                    so_hora = q.tick_ms != antes.tick_ms
                    if not so_hora or agora - self.enviada_em[q.simbolo] < self.confirmar_ms:
                        self.contagem["tick_sem_mudanca" if so_hora else "identicas"] += 1
                        continue
            self.ultimas[q.simbolo] = q
            self.enviada_em[q.simbolo] = agora
            self.seqs[q.simbolo] += 1
            novas.append(self._mensagem(q))
        self.ultima_leitura_ms = self.agora_ms()
        self.fila.incluir(novas)
        self.contagem["enfileiradas"] += len(novas)
        return len(novas)

    def _mensagem(self, q: Cotacao) -> dict:
        c = classificar(q, True)
        return {"simbolo": q.simbolo, "sessao": self.sessao, "seq": self.seqs[q.simbolo], "bid": q.bid, "ask": q.ask,
                "ultimo": q.ultimo, "volume_ultimo": q.volume_ultimo, "tick_em": iso(q.tick_ms), "lida_em": iso(q.lida_ms),
                "oferta": c["oferta"]}

    def estado_fonte(self, pulso: int) -> dict:
        return {"coletor": self.id, "fonte": self.fonte.nome, "sessao": self.sessao, "pulso": pulso,
                "conectado": bool(self.conectado), "ultima_leitura_em": iso(self.ultima_leitura_ms),
                "simbolos": len(self.simbolos)}


class Despachante:
    """Envia lotes com espera exponencial. Reenvio e seguro: o destino e idempotente."""

    def __init__(self, coletor: Coletor, publicador: Publicador, catalogo=(), maximo: int = 500,
                 intervalo: float = 3.0, espera_max: float = 60.0):
        self.coletor, self.publicador, self.catalogo, self.maximo = coletor, publicador, list(catalogo), maximo
        self.intervalo, self.espera_max = intervalo, espera_max
        self.pulso, self.falhas_seguidas, self.contagem = 0, 0, Counter()
        self.catalogo_enviado, self.erro = not self.catalogo, None
        self._parar, self._thread = threading.Event(), None

    def despachar(self) -> bool:
        try:
            if not self.catalogo_enviado:
                for i in range(0, len(self.catalogo), 1000):
                    self.publicador.publicar_catalogo(self.coletor.id, self.catalogo[i:i + 1000])
                self.catalogo_enviado = True
            itens = self.coletor.fila.lote(self.maximo)
            self.pulso += 1
            r = self.publicador.publicar({"versao": VERSAO_CONTRATO, "fonte": self.coletor.estado_fonte(self.pulso),
                                          "cotacoes": itens})
        except FalhaPublicacao:
            self.falhas_seguidas += 1
            self.contagem["falhas"] += 1
            return False
        self.coletor.fila.confirmar(itens)
        self.falhas_seguidas = 0
        self.contagem.update(lotes=1, cotacoes=len(itens), desconhecidas=len(r["desconhecidas"]))
        return True

    def espera(self) -> float:
        return min(self.espera_max, self.intervalo * 2 ** min(self.falhas_seguidas, 10))

    def iniciar(self) -> None:
        def rodar():
            while not self._parar.is_set():
                try:
                    self.despachar()
                except FalhaPermanente as e:
                    self.erro = str(e)      # quem chamou decide; insistir nao resolve
                    return
                self._parar.wait(self.espera())
        self._thread = threading.Thread(target=rodar, name="despachante", daemon=True)
        self._thread.start()

    def parar(self) -> None:
        self._parar.set()
        if self._thread:
            self._thread.join(timeout=20)
