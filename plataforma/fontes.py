"""Contrato de fonte de dados e implementacao MetaTrader 5 (somente leitura)."""
from __future__ import annotations

import time
from typing import Protocol

from .modelo import CALL, PUT, Contrato, Cotacao
from .relogio import Relogio

TERMINAL_PADRAO = r"C:\Program Files\Rico - MetaTrader 5\terminal64.exe"
LIMITE_OBSERVACAO = 2500   # metade do teto do MT5, que ja travou em 5.000


class FonteIndisponivel(RuntimeError):
    pass


class Fonte(Protocol):
    nome: str
    real: bool
    def conectado(self) -> bool: ...
    def catalogo(self, ativos: list[str]) -> list[Contrato]: ...
    def assinar(self, simbolos: list[str]) -> list[str]: ...   # devolve os que falharam
    def ler(self, simbolos: list[str]) -> list[Cotacao]: ...
    def fechar(self) -> None: ...


class FonteMT5:
    """Anexa-se a um terminal ja aberto. Nunca faz login nem inicia o terminal.

    O MT5 codifica a hora do servidor como epoch; fuso_servidor converte para UTC.
    A biblioteca nao e segura entre threads: usar sempre na thread do coletor.
    """
    nome, real = "MT5", True

    def __init__(self, terminal: str = TERMINAL_PADRAO, fuso_servidor: int = -3, assinaturas_por_seg: int = 10):
        import psutil
        if not any((p.info["exe"] or "").lower() == terminal.lower() for p in psutil.process_iter(["exe"])):
            raise FonteIndisponivel("MT5 nao esta aberto: " + terminal)
        import MetaTrader5 as mt5
        self.mt5, self.fuso, self.ritmo = mt5, fuso_servidor, assinaturas_por_seg
        self.relogio = Relogio()
        self.adicionados: list[str] = []
        self.falhas_leitura = 0
        if not mt5.initialize(path=terminal, timeout=15000):
            raise FonteIndisponivel(f"initialize falhou: {mt5.last_error()[0]}")

    def agora_servidor(self) -> float:
        return self.relogio.agora() + self.fuso * 3600

    def conectado(self) -> bool:
        info = self.mt5.terminal_info()
        return bool(info and info.connected)

    def catalogo(self, ativos: list[str]) -> list[Contrato]:
        alvo = set(ativos)
        return [Contrato(s.name, s.basis, PUT if s.option_right == 1 else CALL, s.option_strike, s.expiration_time,
                         "AMERICANA" if s.option_mode == 1 else "EUROPEIA")
                for s in self.mt5.symbols_get() or ()
                if s.basis in alvo and s.option_strike > 0 and s.expiration_time > 0 and s.option_right in (0, 1)]

    def assinar(self, simbolos: list[str]) -> list[str]:
        infos = {s: self.mt5.symbol_info(s) for s in simbolos}
        novos = [s for s, i in infos.items() if i and not i.select]
        atuais = sum(1 for s in self.mt5.symbols_get() or () if s.select)
        if atuais + len(novos) > LIMITE_OBSERVACAO:
            raise FonteIndisponivel(f"Observacao do Mercado ficaria com {atuais + len(novos)} simbolos")
        falhas = [s for s, i in infos.items() if not i]
        for s in novos:
            if self.mt5.symbol_select(s, True):
                self.adicionados.append(s)
            else:
                falhas.append(s)
            time.sleep(1 / self.ritmo)
        return falhas

    def ler(self, simbolos: list[str]) -> list[Cotacao]:
        saida = []
        for s in simbolos:
            t = self.mt5.symbol_info_tick(s)
            lida = self.relogio.agora_ms()
            if t is None:
                self.falhas_leitura += 1
                continue       # falha de leitura nao e ausencia de oferta
            saida.append(Cotacao(s, t.bid or None, t.ask or None, t.last or None, t.volume_real or None,
                                 t.time_msc - self.fuso * 3_600_000 if t.time_msc > 0 else None, lida))
        return saida

    def fechar(self) -> None:
        self.mt5.shutdown()
