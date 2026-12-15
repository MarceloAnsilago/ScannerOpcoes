import json

import pytest

from plataforma import sonda


def test_nivel_depende_de_aprovacao_anterior(tmp_path):
    sonda.exigir_nivel_anterior(100, tmp_path)
    with pytest.raises(SystemExit):
        sonda.exigir_nivel_anterior(500, tmp_path)
    (tmp_path / "aprovacao_100.json").write_text("{}")
    sonda.exigir_nivel_anterior(500, tmp_path)
    with pytest.raises(SystemExit):
        sonda.exigir_nivel_anterior(1000, tmp_path)


@pytest.mark.parametrize("evidencia,veredito,ok", [
    ("REAL_PREGAO", "APROVADO", True), ("REAL_PREGAO", "INVESTIGAR", False),
    ("REAL_FORA_OU_PARCIAL", "APROVADO", False), ("SIMULADO", "APROVADO", False)])
def test_so_aprova_ensaio_real_em_pregao(tmp_path, evidencia, veredito, ok):
    p = tmp_path / "20261216_100000_nivel100"
    p.mkdir()
    (p / "resumo.json").write_text(json.dumps({"evidencia": evidencia, "veredito": veredito}))
    if ok:
        assert sonda.aprovar(100, tmp_path).exists()
    else:
        with pytest.raises(SystemExit):
            sonda.aprovar(100, tmp_path)


def _r(**k):
    return {"ofertas_pct": {"COMPRA_E_VENDA": 80}, "atraso_aparente_ativos_s_p50": 1, "leitura_ms": {"p95": 50},
            "tempo_conectado_pct": 100, "falhas_leitura_pct": 0, "amostras_interface_travada": 0} | k


@pytest.mark.parametrize("dados,esperado", [
    (_r(), "APROVADO"), (_r(ofertas_pct={"COMPRA_E_VENDA": 50}), "INVESTIGAR"), (_r(ofertas_pct={}), "REPROVADO"),
    (_r(atraso_aparente_ativos_s_p50=900), "REPROVADO"), (_r(atraso_aparente_ativos_s_p50=None), "REPROVADO"),
    (_r(tempo_conectado_pct=97), "INVESTIGAR")])
def test_criterios(dados, esperado):
    assert sonda.avaliar(dados)[0] == esperado


def test_horario_de_servidor():
    assert sonda.minuto_servidor(1797359110) == 18 * 60 + 25       # terca, 15/12/2026 18:25
    assert sonda.minuto_servidor(1797359110 + 4 * 86400) == -1     # sabado
