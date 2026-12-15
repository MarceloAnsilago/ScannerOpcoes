import pytest

from plataforma.publicador import FalhaPermanente
from plataforma.publicador_supabase import PublicadorSupabase
from plataforma.publicar import limite_real, main, preparar
from plataforma.simulador_mercado import MercadoSimulado


def test_recusa_chave_privilegiada_e_http():
    for url, chave in (("https://x.supabase.co", "sb_" + "secret_abc"), ("http://x.supabase.co", "sb_publishable_abc"),
                       ("https://x.supabase.co", "e30.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.x")):
        with pytest.raises(FalhaPermanente):
            PublicadorSupabase(url, chave, "a", "b")


def test_dados_reais_exigem_permissao_explicita(monkeypatch):
    monkeypatch.setenv("PERMITIR_DADOS_REAIS", "nao")
    monkeypatch.setenv("SUPABASE_URL", "https://x.supabase.co")
    with pytest.raises(SystemExit, match="bloqueados"):
        main(["--fonte", "mt5"])


def test_limite_real_segue_a_homologacao(tmp_path):
    assert limite_real(tmp_path) == 100
    (tmp_path / "aprovacao_100.json").touch()
    assert limite_real(tmp_path) == 500


def test_simulador_marca_codigos_e_gera_grade_coerente():
    m = MercadoSimulado(semente=3)
    nomes, itens = preparar(m, 4, 15)
    assert len(nomes) == 363 and all(i["simbolo"].startswith("SIM") for i in itens if i["tipo"] != "ATIVO")
    q = {x.simbolo: x for x in m.ler(nomes)}
    assert all(x.bid is None or x.ask is None or x.bid < x.ask for x in q.values())
    calls = sorted((i for i in itens if i["tipo"] == "CALL" and i["ativo"] == "PETR4" and i["vencimento"] == itens[3]["vencimento"]),
                   key=lambda i: i["strike"])
    assert (q[calls[0]["simbolo"]].bid or 0) > (q[calls[-1]["simbolo"]].bid or 0)
