"""Contrato de publicacao. Nenhuma implementacao de rede existe nesta etapa."""
from __future__ import annotations

from typing import Protocol

VERSAO_CONTRATO = 1


class FalhaPublicacao(RuntimeError):
    """Falha transitoria ou resposta perdida: o mesmo lote pode ser reenviado."""


class Publicador(Protocol):
    def publicar(self, lote: dict) -> dict: ...
