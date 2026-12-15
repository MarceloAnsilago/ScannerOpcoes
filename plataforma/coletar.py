"""Executa o prototipo de ponta a ponta com destino SIMULADO em memoria. Nada sai do computador.

python -m plataforma.coletar --fonte simulador --segundos 20
python -m plataforma.coletar --fonte mt5 --segundos 60
"""
from __future__ import annotations

import argparse
import json
import time

from .coletor import Coletor, Despachante
from .fila import Fila
from .fontes import FonteMT5
from .selecao import formar_pares, selecionar, simbolos
from .simulador import FonteSimulada, ServidorSimulado

ATIVOS = ["PETR4", "VALE3", "BOVA11"]


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--fonte", choices=("mt5", "simulador"), required=True)
    p.add_argument("--segundos", type=float, default=20)
    p.add_argument("--opcoes", type=int, default=100)
    a = p.parse_args()
    fonte = FonteMT5() if a.fonte == "mt5" else FonteSimulada()
    try:
        fonte.assinar(ATIVOS)
        time.sleep(1 if fonte.real else 0)
        precos = {q.simbolo: q.ultimo or q.bid for q in fonte.ler(ATIVOS)}
        pares = selecionar(formar_pares(fonte.catalogo(ATIVOS), precos, int(fonte.agora_servidor()), 1, 60),
                           ATIVOS, a.opcoes // 3, 10)
        nomes = simbolos(pares)
        fonte.assinar(nomes)
        destino = ServidorSimulado()
        coletor = Coletor(fonte, Fila(), ATIVOS + nomes, agora_ms=None if fonte.real else lambda: fonte.relogio)
        d = Despachante(coletor, destino)
        d.iniciar()
        fim = time.time() + a.segundos
        while time.time() < fim:
            coletor.ciclo()
            time.sleep(1)
            if not fonte.real:
                fonte.avancar(1000)
        d.parar()
        while coletor.fila.situacao()["atual"] or coletor.fila.situacao()["historico"]:
            d.despachar()
        print(json.dumps({"fonte": fonte.nome, "destino": "SIMULADO", "simbolos": len(nomes) + 3, "coleta": coletor.contagem,
                          "publicacao": d.contagem, "no_destino": len(destino.atual), "historico": len(destino.historico)}, indent=2))
    finally:
        fonte.fechar()


if __name__ == "__main__":
    main()
