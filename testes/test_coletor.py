"""Coleta, fila e publicacao com dados SIMULADOS. Nao sao evidencia de mercado."""
import time
from dataclasses import replace

import pytest

from plataforma.coletor import Coletor, Despachante
from plataforma.fila import Fila
from plataforma.modelo import Cotacao, classificar
from plataforma.publicador import FalhaPermanente
from plataforma.simulador import FonteSimulada, ServidorSimulado

NOMES = ["A", "B", "C"]


def montar(prob=0.0, nomes=NOMES, catalogo=(), **fila):
    fonte = FonteSimulada(prob_mudanca=prob)
    fonte.assinar(nomes)
    col = Coletor(fonte, Fila(**fila), nomes, agora_ms=lambda: fonte.relogio)
    srv = ServidorSimulado()
    return fonte, col, srv, Despachante(col, srv, catalogo)


def mexer(fonte, nome, **campos):
    fonte.estado[nome] = replace(fonte.estado[nome], tick_ms=fonte.relogio, **campos)


def test_so_mudancas_sao_enfileiradas():
    fonte, col, srv, d = montar()
    assert col.ciclo() == 3
    fonte.avancar(1000)
    assert col.ciclo() == 0
    mexer(fonte, "B", bid=9.0, ask=9.1)
    assert col.ciclo() == 1
    d.despachar()
    assert srv.atual["B"]["bid"] == 9.0 and srv.atual["B"]["seq"] == 2 and srv.atual["A"]["seq"] == 1
    assert col.contagem["identicas"] == 5


def test_tick_sem_mudanca_de_preco_so_confirma_a_cada_30s():
    fonte, col, *_ = montar()
    col.ciclo()
    enviados = 0
    for _ in range(60):
        fonte.avancar(1000)
        mexer(fonte, "A")
        enviados += col.ciclo()
    assert enviados == 2


def test_cotacao_fora_de_ordem_e_descartada():
    fonte, col, srv, d = montar()
    col.ciclo()
    velha = fonte.estado["A"]
    fonte.avancar(5000)
    mexer(fonte, "A", bid=3.0, ask=3.1)
    col.ciclo()
    fonte.roteiro["A"] = velha
    assert col.ciclo() == 0 and col.contagem["fora_de_ordem"] == 1
    d.despachar()
    assert srv.atual["A"]["bid"] == 3.0


def test_retirada_de_oferta_e_publicada_como_ausencia():
    fonte, col, srv, d = montar()
    col.ciclo()
    fonte.avancar(1000)
    mexer(fonte, "A", bid=None, ask=None)
    col.ciclo()
    d.despachar()
    assert srv.atual["A"]["bid"] is None and srv.atual["A"]["oferta"] == "SEM_OFERTA" and srv.atual["A"]["ultimo"]


def test_desconexao_nao_publica_preco_guardado_e_reconexao_retoma():
    fonte, col, srv, d = montar()
    col.ciclo(); d.despachar()
    lida = srv.fonte["ultima_leitura_em"]
    fonte.derrubar()
    fonte.avancar(60_000)
    mexer(fonte, "A", bid=7.0, ask=7.1)
    assert col.ciclo() == 0
    d.despachar()
    assert srv.fonte["conectado"] is False and srv.fonte["ultima_leitura_em"] == lida
    fonte.restaurar()
    assert col.ciclo() == 1
    d.despachar()
    assert srv.atual["A"]["bid"] == 7.0 and srv.fonte["conectado"] is True
    assert (col.contagem["desconexoes"], col.contagem["reconexoes"]) == (1, 1)


def test_reenvio_apos_resposta_perdida_e_idempotente():
    fonte, col, srv, d = montar()
    col.ciclo()
    srv.perder_resposta = 1
    assert not d.despachar()
    gravado = dict(srv.atual)
    assert len(gravado) == col.fila.pendentes() == 3
    assert d.despachar()
    assert srv.atual == gravado and col.fila.pendentes() == 0


def test_queda_longa_da_rede_mantem_so_o_mais_novo():
    fonte, col, srv, d = montar()
    srv.falhar_antes = 5
    for i in range(100):
        fonte.avancar(1000)
        mexer(fonte, "A", bid=1.0 + i, ask=2.0 + i)
        col.ciclo()
        if i % 20 == 0:
            assert not d.despachar()
    assert col.fila.pendentes() == 3
    assert d.despachar() and srv.atual["A"]["bid"] == 100.0


def test_catalogo_vai_antes_das_cotacoes_e_so_uma_vez():
    _, col, srv, d = montar(catalogo=[{"simbolo": "A"}])
    col.ciclo()
    srv.falhar_antes = 1
    assert not d.despachar() and list(srv.catalogo) == ["A"]
    srv.catalogo.clear()
    assert d.despachar() and not srv.catalogo


def test_falha_permanente_para_o_envio_e_preserva_a_fila():
    _, col, _, _ = montar()
    col.ciclo()

    class Recusa:
        def publicar(self, lote):
            raise FalhaPermanente("HTTP 403")
    d = Despachante(col, Recusa(), intervalo=0.01)
    d.iniciar()
    d.parar()
    assert d.erro == "HTTP 403" and col.fila.pendentes() == 3


def test_espera_exponencial_com_teto():
    _, _, srv, d = montar()
    srv.falhar_antes = 12
    esperas = [(d.despachar(), d.espera())[1] for _ in range(12)]
    assert esperas[:4] == [6, 12, 24, 48] and esperas[-1] == 60
    assert d.despachar() and d.espera() == 3


def test_confirmacao_nao_apaga_cotacao_mais_nova():
    fonte, col, srv, d = montar()
    col.ciclo()
    enviadas = col.fila.lote(100)
    fonte.avancar(1000)
    mexer(fonte, "A", bid=8.0, ask=8.1)
    col.ciclo()
    col.fila.confirmar(enviadas)
    assert [(q["simbolo"], q["bid"]) for q in col.fila.lote(100)] == [("A", 8.0)]


def test_lotes_respeitam_o_maximo():
    nomes = [f"S{i}" for i in range(1200)]
    fonte, col, srv, d = montar(nomes=nomes)
    col.ciclo()
    tamanhos = []
    while col.fila.pendentes():
        tamanhos.append(len(col.fila.lote(500)))
        d.despachar()
    assert tamanhos == [500, 500, 200] and len(srv.atual) == 1200


def test_reinicio_preserva_fila_e_sessao_cresce(tmp_path):
    fonte, col, srv, d = montar(caminho=tmp_path / "f.db")
    col.ciclo()
    col.fila.fechar()
    fonte.relogio -= 3_600_000     # relogio do PC recuou
    col2 = Coletor(fonte, Fila(tmp_path / "f.db"), NOMES, agora_ms=lambda: fonte.relogio)
    assert col2.sessao > col.sessao and col2.fila.pendentes() == 3
    srv.atual["A"] = {"simbolo": "A", "sessao": col.sessao, "seq": 999, "bid": 1}
    col2.ciclo()
    Despachante(col2, srv).despachar()
    assert srv.atual["A"]["sessao"] == col2.sessao


def test_publicador_lento_nao_bloqueia_a_coleta():
    fonte, col, srv, _ = montar(prob=1.0)

    class Lento:
        def publicar(self, lote):
            time.sleep(0.5)
            return srv.publicar(lote)
    d = Despachante(col, Lento(), intervalo=0.01)
    d.iniciar()
    t, n = time.perf_counter(), 0
    while time.perf_counter() - t < 0.4:
        fonte.avancar(1000); col.ciclo(); n += 1
    d.parar()
    assert n > 20
    Despachante(col, srv).despachar()
    assert all(srv.atual[s]["bid"] == fonte.estado[s].bid for s in NOMES)


def test_carga_simulada_converge():
    nomes = [f"S{i}" for i in range(300)]
    fonte, col, srv, d = montar(prob=0.3, nomes=nomes)
    for i in range(200):
        fonte.avancar(1000); col.ciclo()
        if i % 7 == 0:
            srv.falhar_antes = i % 3 == 0
            srv.perder_resposta = i % 4 == 0
        d.despachar()
    while col.fila.pendentes():
        d.despachar()
    assert all(srv.atual[s]["bid"] == fonte.estado[s].bid for s in nomes)


@pytest.mark.parametrize("bid,ask,ultimo,tick,conectado,esperado", [
    (1, 2, 1.5, 0, True, ("COMPRA_E_VENDA", "COM_NEGOCIO", "SEM_TICK_NOVO")),   # velha, mas oferta preservada
    (1, 2, None, 99_000, True, ("COMPRA_E_VENDA", "SEM_NEGOCIO_INFORMADO", "RECENTE")),
    (None, 2, 1.5, 99_000, True, ("SO_VENDA", "COM_NEGOCIO", "RECENTE")),
    (None, None, 1.5, 99_000, True, ("SEM_OFERTA", "COM_NEGOCIO", "RECENTE")),
    (3, 2, 1.5, 99_000, False, ("CRUZADA", "COM_NEGOCIO", "FONTE_DESCONECTADA")),
    (None, None, None, None, True, ("SEM_TICK", "SEM_NEGOCIO_INFORMADO", "SEM_TICK")),
])
def test_classificacao_separa_oferta_negocio_e_idade(bid, ask, ultimo, tick, conectado, esperado):
    assert tuple(classificar(Cotacao("X", bid, ask, ultimo, None, tick, 100_000), conectado).values()) == esperado
