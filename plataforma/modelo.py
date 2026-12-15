"""Tipos e classificacao de cotacoes, sem dependencia da fonte."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone

CALL, PUT = "CALL", "PUT"


@dataclass(frozen=True)
class Contrato:
    simbolo: str
    ativo: str
    direito: str           # CALL ou PUT
    strike: float
    vencimento: int        # epoch no relogio do servidor
    estilo: str            # EUROPEIA ou AMERICANA


@dataclass(frozen=True)
class Cotacao:
    """Fotografia de um simbolo. None significa ausente, nunca preco zero."""
    simbolo: str
    bid: float | None
    ask: float | None
    ultimo: float | None
    volume_ultimo: float | None
    tick_ms: int | None    # UTC; hora do ultimo tick de qualquer tipo
    lida_ms: int           # UTC; hora da leitura local

    def precos(self):
        return self.bid, self.ask, self.ultimo, self.volume_ultimo


def iso(ms: int | None) -> str | None:
    if ms is None:
        return None
    return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def classificar(q: Cotacao, conectado: bool, parada_ms: int = 30_000) -> dict[str, str]:
    """Tres eixos independentes. A idade nunca altera o eixo da oferta:
    sem tick novo, a oferta pode continuar valida no livro."""
    if q.tick_ms is None:
        oferta = "SEM_TICK"
    elif q.bid and q.ask:
        oferta = "CRUZADA" if q.bid > q.ask else "COMPRA_E_VENDA"
    elif q.bid:
        oferta = "SO_COMPRA"
    elif q.ask:
        oferta = "SO_VENDA"
    else:
        oferta = "SEM_OFERTA"
    negocio = "COM_NEGOCIO" if q.ultimo else "SEM_NEGOCIO_INFORMADO"
    if not conectado:
        recencia = "FONTE_DESCONECTADA"
    elif q.tick_ms is None:
        recencia = "SEM_TICK"
    elif q.lida_ms - q.tick_ms <= parada_ms:
        recencia = "RECENTE"
    else:
        recencia = "SEM_TICK_NOVO"
    return {"oferta": oferta, "negocio": negocio, "recencia": recencia}
