"""Regressao da ordenacao textual de strikes, com catalogo real da corretora."""
import json
import re
from collections import Counter, defaultdict
from pathlib import Path

import pytest

from plataforma.modelo import CALL, PUT, Contrato
from plataforma.selecao import formar_pares, selecionar, selecionar_grade, simbolos

DADOS = json.loads((Path(__file__).parent / "dados" / "catalogo_20261215.json").read_text("utf-8"))
CONTRATOS = [Contrato(*c) for c in DADOS["contratos"]]
PRECOS, AGORA = DADOS["precos"], DADOS["agora"]
ATIVOS = ["PETR4", "VALE3", "BOVA11"]


def selecao_v111(contratos, ativos, limite, dias_max=14):
    """Replica do BuildPairs 1.11: percorre chaves em ordem de texto e corta no limite."""
    grupos, por_ativo = defaultdict(lambda: {CALL: [], PUT: []}), (limite - len(ativos)) // len(ativos)
    for c in contratos:
        if c.ativo in ativos and 1 <= (c.vencimento - AGORA) / 86400 <= dias_max:
            grupos[f"{c.vencimento}|{c.ativo}|{c.strike:.10f}"][c.direito].append(c)
    nomes = defaultdict(set)
    for _, g in sorted(grupos.items()):
        for p in g[PUT]:
            for c in g[CALL]:
                if len(nomes[p.ativo]) + 2 <= por_ativo:
                    nomes[p.ativo] |= {p.simbolo, c.simbolo}
    return nomes


def distancia(c):
    return abs(c.strike / PRECOS[c.ativo] - 1) * 100


POR_NOME = {c.simbolo: c for c in CONTRATOS}


def test_replica_reproduz_o_que_a_v111_monitorou():
    nomes = selecao_v111(CONTRATOS, ["PETR4", "BOVA11"], 100)
    assert sorted(nomes["PETR4"] | nomes["BOVA11"]) == DADOS["monitorados_v111"]


@pytest.mark.parametrize("ativo", ATIVOS)
def test_defeito_antigo_e_correcao(ativo):
    antes = [POR_NOME[s] for s in selecao_v111(CONTRATOS, [ativo], 49)[ativo]]
    pares = selecionar(formar_pares(CONTRATOS, PRECOS, AGORA), [ativo], 48)
    depois = [POR_NOME[s] for s in simbolos(pares)]
    assert len(antes) == len(depois) == 48
    assert min(map(distancia, antes)) > 10 > max(map(distancia, depois))


def test_escolhe_os_mais_proximos_do_primeiro_vencimento():
    for ativo in ATIVOS:
        todos = formar_pares([c for c in CONTRATOS if c.ativo == ativo], PRECOS, AGORA)
        venc = min(p.vencimento for p in todos)
        esperado = sorted(p.distancia for p in todos if p.vencimento == venc)[:24]
        esperado = [d for d in esperado if d <= 10]
        obtido = selecionar(todos, [ativo], 48)
        assert [p.distancia for p in obtido if p.vencimento == venc] == pytest.approx(esperado)
        # so avanca de vencimento quando a faixa do primeiro se esgota
        assert len(esperado) == 24 or len(obtido) == 24


def test_pares_completos_e_compativeis():
    for p in selecionar(formar_pares(CONTRATOS, PRECOS, AGORA), ATIVOS, 33):
        a, b = POR_NOME[p.put], POR_NOME[p.call]
        assert (a.direito, b.direito) == (PUT, CALL)
        assert (a.ativo, a.strike, a.vencimento) == (b.ativo, b.strike, b.vencimento)


def test_deterministico_e_dentro_do_limite():
    pares = formar_pares(CONTRATOS, PRECOS, AGORA)
    base = selecionar(pares, ATIVOS, 33)
    assert base == selecionar(pares[::-1], ATIVOS, 33)
    assert max(Counter(POR_NOME[s].ativo for s in simbolos(base)).values()) <= 33


def test_grade_traz_os_strikes_proximos_de_cada_vencimento():
    pares = selecionar_grade(formar_pares(CONTRATOS, PRECOS, AGORA, 0), ATIVOS, 2, 8)
    assert len(simbolos(pares)) == 96
    assert set(Counter((p.ativo, p.vencimento) for p in pares).values()) == {8}
    assert max(p.distancia for p in pares) < 10


def _par(strike, venc, nome, preco=100.0):
    cs = [Contrato(d[0] + nome, "PETR4", d, strike, venc, "EUROPEIA") for d in (PUT, CALL)]
    return formar_pares(cs, {"PETR4": preco}, 0, 0, 1e9)


def test_desempate_e_vencimento_numerico():
    s = lambda pares, n=2: [p.put for p in selecionar(pares, ["PETR4"], n)]
    assert s(_par(100, 1000, "B") + _par(105, 999, "A")) == ["PA"]
    assert s(_par(101, 1000, "H") + _par(99, 1000, "Z") + _par(99, 1000, "Z2")) [0] == "PZ"
    assert len(s(_par(101, 1000, "H") + _par(99, 1000, "Z"), 3)) == 1


def test_sem_preco_nao_seleciona():
    assert selecionar(_par(100, 1000, "N", 0), ["PETR4"], 10) == []


def test_motor_matematico_intacto_e_codigo_sem_ordens():
    import hashlib
    raiz = Path(__file__).parent.parent
    assert hashlib.sha256((raiz / "CapitalProtegidoMath.mqh").read_bytes()).hexdigest().upper() == \
        "A219DC292210179F5FBC0059E2D6B27DDE132975FA7F7080A24DC5892CBC57DB"
    proibido = re.compile(r"order_send|order_check|OrderSend|CTrade|WebRequest|\.login\(|sb_secret_[A-Za-z0-9]")
    for p in [*raiz.glob("plataforma/*.py"), *raiz.glob("*.mq5"), *raiz.glob("*.mqh")]:
        assert not proibido.search(p.read_text("utf-8")), p.name
