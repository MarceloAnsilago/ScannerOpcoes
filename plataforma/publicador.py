"""Contrato de publicacao entre coletor e destino."""
from __future__ import annotations

from typing import Protocol

VERSAO_CONTRATO = 2


class FalhaPublicacao(RuntimeError):
    """Falha transitoria ou resposta perdida: o mesmo lote pode ser reenviado."""


class FalhaPermanente(RuntimeError):
    """Reenviar nao resolve (permissao, contrato, dados). O envio deve parar e alertar."""


class Publicador(Protocol):
    def publicar(self, lote: dict) -> dict: ...
    def publicar_catalogo(self, coletor: str, itens: list[dict]) -> int: ...
