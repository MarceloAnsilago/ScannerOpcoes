import time

from plataforma.relogio import Relogio, medir
from plataforma.sonda import avaliar


def test_corrige_o_atraso_e_ignora_ajuste_do_windows(monkeypatch):
    real = time.time
    r = Relogio(medir=lambda: 20.3)
    assert abs(r.agora() - real() - 20.3) < 0.1
    monkeypatch.setattr(time, "time", lambda: real() + 20.3)     # Windows sincroniza no meio da coleta
    assert abs(r.agora() - real() - 20.3) < 0.1


def test_sem_rede_usa_a_hora_local_e_avisa():
    r = Relogio(medir=lambda: None)
    assert not r.medido and abs(r.agora() - time.time()) < 0.1


def test_medir_usa_a_amostra_mais_rapida_e_troca_de_servidor():
    amostras = iter([(5.0, 0.9), (1.0, 0.1), (4.0, 0.8)])
    assert medir(lambda s: next(amostras)) == 1.0

    def so_o_segundo(s):
        if s == "a.st1.ntp.br":
            raise OSError
        return 2.0, 0.1
    assert medir(so_o_segundo) == 2.0

    def nenhum(s):
        raise OSError
    assert medir(nenhum) is None


def test_renova_em_segundo_plano():
    valores = iter([1.0, 2.0])
    r = Relogio(medir=lambda: next(valores, 2.0), renovar_s=0)
    fim = time.time() + 2
    while r.atraso_windows_s != 2.0 and time.time() < fim:
        r.agora()
        time.sleep(0.01)
    assert r.atraso_windows_s == 2.0


def test_sonda_nao_aprova_sem_hora_confiavel():
    r = {"ofertas_pct": {"COMPRA_E_VENDA": 95}, "atraso_aparente_ativos_s_p50": 0.2, "leitura_ms": {"p95": 2},
         "tempo_conectado_pct": 100, "falhas_leitura_pct": 0, "amostras_interface_travada": 0}
    assert avaliar(r | {"relogio_medido": True})[0] == "APROVADO"
    assert avaliar(r | {"relogio_medido": False})[0] == "INVESTIGAR"
