"""Analisa ticks de um pregao passado guardados no servidor. Somente leitura.

python -m plataforma.analise_ticks --data 2026-12-15
Mede frequencia e efeito dos filtros de idade; nao mede atraso nem estabilidade ao vivo.
"""
from __future__ import annotations

import argparse
import json
import time
from datetime import datetime, timezone

import numpy as np

from .fontes import FonteMT5
from .selecao import formar_pares, selecionar, simbolos
from .sonda import ABERTURA, ATIVOS, FECHAMENTO, RAIZ


def mudancas(t) -> np.ndarray:
    """Instantes (ms) em que bid, ask, ultimo ou volume mudaram."""
    if len(t) == 0:
        return np.array([], dtype="int64")
    p = np.stack([t["bid"], t["ask"], t["last"], t["volume_real"]])
    return t["time_msc"][np.r_[True, (p[:, 1:] != p[:, :-1]).any(axis=0)]]


def no_instante(t, grade):
    """Indice do ultimo tick ate cada instante; -1 se ainda nao havia."""
    return np.searchsorted(t["time_msc"], grade, side="right") - 1


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--data", required=True)
    a.add_argument("--opcoes", type=int, default=100)
    a = a.parse_args()
    dia = int(datetime.fromisoformat(a.data).replace(tzinfo=timezone.utc).timestamp())
    ini, fim = dia + ABERTURA * 60, dia + FECHAMENTO * 60      # relogio do servidor
    f = FonteMT5()
    try:
        ler = lambda s: f.mt5.copy_ticks_range(s, ini, fim, f.mt5.COPY_TICKS_ALL)
        base, precos = {}, {}
        for s in ATIVOS:
            base[s] = ler(s)
            q = base[s]["last"][base[s]["last"] > 0]
            precos[s] = float(q[len(q) // 2])
        pares = selecionar(formar_pares(f.catalogo(ATIVOS), precos, ini, 1, 60), ATIVOS, a.opcoes // 3, 10)
        nomes, ticks, t0 = simbolos(pares), {}, time.time()
        for s in nomes:
            t = ler(s)
            ticks[s] = t if t is not None else np.array([])
        carga = time.time() - t0
    finally:
        f.fechar()
    grade = np.arange((ini + 600) * 1000, fim * 1000, 15_000)   # mesmo ritmo do scanner
    com = [s for s in nomes if len(ticks[s])]
    r = {"data": a.data, "evidencia": "TICKS_HISTORICOS_DO_SERVIDOR", "precos_no_meio_do_pregao": precos, "opcoes": len(nomes),
         "opcoes_com_ticks": len(com), "carga_s": round(carga, 1), "ticks_ativos": {s: len(base[s]) for s in ATIVOS}}
    if com:
        n = np.array([len(mudancas(ticks[s])) for s in nomes])
        inter = np.concatenate([np.diff(mudancas(ticks[s])) for s in com]) / 1000
        r["mudancas_por_opcao"] = dict(zip(("p10", "p50", "p90", "max"), np.percentile(n, (10, 50, 90, 100)).round().astype(int).tolist()))
        r["mudancas_total"], r["intervalo_s_p50_p90"] = int(n.sum()), np.percentile(inter, (50, 90)).round(2).tolist()
        dois = []
        for s in com:
            i = no_instante(ticks[s], grade)
            dois.append((i >= 0) & (ticks[s]["bid"][i] > 0) & (ticks[s]["ask"][i] > 0))
        r["compra_e_venda_pct_do_tempo"] = round(float(np.mean(dois)) * 100 * len(com) / len(nomes), 1)
        ava = ok = velha = dessinc = aprovadas = 0
        sp = []
        for p in pares:
            u, pt, ct = base[p.ativo], ticks[p.put], ticks[p.call]
            ava += len(grade)
            if not len(pt) or not len(ct):
                continue
            iu, ip, ic = (no_instante(x, grade) for x in (u, pt, ct))
            oferta = (iu >= 0) & (ip >= 0) & (ic >= 0) & (u["ask"][iu] > 0) & (pt["ask"][ip] > 0) & (ct["bid"][ic] > 0)
            h = np.stack([u["time_msc"][iu], pt["time_msc"][ip], ct["time_msc"][ic]])
            v = oferta & (grade - h.min(axis=0) > 30_000)
            d = oferta & ~v & (h.max(axis=0) - h.min(axis=0) > 5_000)
            ok += oferta.sum(); velha += v.sum(); dessinc += d.sum(); aprovadas += (oferta & ~v & ~d).sum()
            m = (ct["bid"][ic] > 0) & (ct["ask"][ic] > 0) & (ic >= 0)
            sp.append(((ct["ask"][ic] - ct["bid"][ic]) / ((ct["ask"][ic] + ct["bid"][ic]) / 2) * 100)[m])
        pc = lambda x, y: round(float(x) * 100 / max(1, float(y)), 1)
        r["filtros_do_scanner"] = {"avaliacoes": int(ava), "com_as_tres_ofertas_pct": pc(ok, ava), "dessas_rejeitadas_idade_30s_pct": pc(velha, ok),
                                   "dessas_rejeitadas_diferenca_5s_pct": pc(dessinc, ok), "dessas_aceitas_pct": pc(aprovadas, ok)}
        if sp:
            r["spread_calls_pct_p50_p90"] = np.percentile(np.concatenate(sp), (50, 90)).round(1).tolist()
        for seg in (2, 5):
            b = [len(np.unique(mudancas(ticks[s]) // (seg * 1000))) for s in com]
            r[f"atualizacoes_coalescidas_{seg}s"] = int(sum(b))
    RAIZ.mkdir(parents=True, exist_ok=True)
    (RAIZ / f"ticks_{a.data}.json").write_text(json.dumps(r, indent=2), "utf-8")
    print(json.dumps(r, indent=2))


if __name__ == "__main__":
    main()
