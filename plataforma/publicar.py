"""Coleta e publica no Supabase ate Ctrl+C. Somente leitura de mercado.

python -m plataforma.publicar --fonte simulador
python -m plataforma.publicar --fonte mt5        (exige PERMITIR_DADOS_REAIS=sim no .env)
"""
from __future__ import annotations

import argparse
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from .coletor import Coletor, Despachante
from .fila import Fila
from .fontes import FonteIndisponivel, FonteMT5
from .publicador import FalhaPermanente
from .publicador_supabase import PublicadorSupabase, carregar_env
from .selecao import formar_pares, selecionar_grade, simbolos
from .simulador_mercado import MercadoSimulado
from .sonda import RAIZ

BASE = Path(__file__).resolve().parent.parent
ATIVOS = ["PETR4", "VALE3", "BOVA11"]


def limite_real(raiz: Path = RAIZ) -> int:
    """Opcoes reais permitidas: acompanha os niveis aprovados na homologacao."""
    return 1000 if (raiz / "aprovacao_500.json").exists() else 500 if (raiz / "aprovacao_100.json").exists() else 100


def dia_servidor(fonte):
    return datetime.fromtimestamp(fonte.agora_servidor(), timezone.utc).date()


def preparar(fonte, vencimentos: int, strikes: int) -> tuple[list[str], list[dict]]:
    fonte.assinar(ATIVOS)
    precos, fim = {}, time.time() + 30
    while len(precos) < len(ATIVOS) and time.time() < fim:
        for q in fonte.ler(ATIVOS):
            if q.ultimo or q.bid:
                precos[q.simbolo] = q.ultimo or q.bid
        time.sleep(0.2)
    contratos = {c.simbolo: c for c in fonte.catalogo(ATIVOS)}
    pares = selecionar_grade(formar_pares(list(contratos.values()), precos, int(fonte.agora_servidor()), 0, 120),
                             ATIVOS, vencimentos, strikes)
    nomes = simbolos(pares)
    if not nomes:
        raise FonteIndisponivel("sem preco de referencia ou catalogo")
    if fonte.real and len(nomes) > limite_real():
        raise FonteIndisponivel(f"{len(nomes)} opcoes reais; limite homologado atual: {limite_real()}")
    fonte.assinar(nomes)
    itens = [{"simbolo": a, "ativo": a, "tipo": "ATIVO"} for a in ATIVOS]
    for s in nomes:
        c = contratos[s]
        itens.append({"simbolo": s, "ativo": c.ativo, "tipo": c.direito, "strike": round(c.strike, 4), "estilo": c.estilo,
                      "vencimento": f"{datetime.fromtimestamp(c.vencimento, timezone.utc):%Y-%m-%d}"})
    return ATIVOS + nomes, itens


def main(argv=None) -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--fonte", choices=("mt5", "simulador"), required=True)
    p.add_argument("--vencimentos", type=int)
    p.add_argument("--strikes", type=int)
    p.add_argument("--segundos", type=float, default=float("inf"))
    p.add_argument("--intervalo-envio", type=float, default=3)
    a = p.parse_args(argv)
    carregar_env(BASE / ".env")
    real = a.fonte == "mt5"
    local = os.environ.get("SUPABASE_URL", "").startswith("http://127.0.0.1:")     # ambiente de teste: nada sai do computador
    if real and not local and os.environ.get("PERMITIR_DADOS_REAIS", "").lower() != "sim":
        sys.exit("Dados reais bloqueados: confirme os termos da corretora e defina PERMITIR_DADOS_REAIS=sim no .env.")
    fonte = d = None
    try:
        destino = PublicadorSupabase.do_ambiente()
        fonte = FonteMT5() if real else MercadoSimulado()
        fila, fim = Fila(BASE / "dados" / f"fila_{a.fonte}.db"), time.time() + a.segundos
        while time.time() < fim:
            # A cada novo dia refaz a selecao com precos e vencimentos atuais.
            dia = dia_servidor(fonte)
            nomes, itens = preparar(fonte, a.vencimentos or (2 if real else 4), a.strikes or (8 if real else 15))
            coletor = Coletor(fonte, fila, nomes, a.fonte, agora_ms=fonte.relogio.agora_ms if real else None)
            d = Despachante(coletor, destino, itens, intervalo=a.intervalo_envio)
            coletor.ciclo()
            d.iniciar()
            print(f"Publicando {len(nomes)} simbolos de {fonte.nome}. Ctrl+C encerra.", flush=True)
            proximo = time.time() + 60
            while time.time() < fim and dia_servidor(fonte) == dia:
                time.sleep(1)
                coletor.ciclo()
                if d.erro:
                    raise FalhaPermanente(d.erro)
                if time.time() >= proximo:
                    proximo += 60
                    print(datetime.now().strftime("%H:%M"), dict(d.contagem), "pendentes", fila.pendentes(), flush=True)
            d.parar()
            print("Encerrado:", dict(coletor.contagem), dict(d.contagem), "pendentes", fila.pendentes(), flush=True)
    except KeyboardInterrupt:
        print("Encerrado pelo usuario.")
    except (FalhaPermanente, FonteIndisponivel) as e:
        sys.exit(f"Erro: {e}")
    finally:
        if d:
            d.parar()
        if fonte:
            fonte.fechar()


if __name__ == "__main__":
    main()
