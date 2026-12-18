"""Sonda de homologacao do feed. Somente leitura; nao envia ordens.

python -m plataforma.sonda executar --nivel 100 --aguardar
python -m plataforma.sonda aprovar --nivel 100
python -m plataforma.sonda limpar
"""
from __future__ import annotations

import argparse
import csv
import ctypes
import json
import statistics
import sys
import time
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

from .fontes import FonteIndisponivel, FonteMT5
from .modelo import classificar, iso
from .selecao import formar_pares, selecionar, simbolos
from .simulador import PRECOS, FonteSimulada

RAIZ = Path(__file__).resolve().parent.parent / "dados" / "homologacao"
ATIVOS = ["PETR4", "VALE3", "BOVA11"]
# nivel: (faixa % em torno do preco, prazo maximo em dias)
NIVEIS = {100: (10, 60), 500: (10, 60), 1000: (15, 120)}
ABERTURA, FECHAMENTO = 10 * 60, 17 * 60 + 55     # minutos, relogio do servidor
GREGAS = ["price_volatility", "price_theoretical", "price_greeks_delta", "price_greeks_gamma",
          "price_greeks_theta", "price_greeks_vega", "price_greeks_rho"]


def percentil(v, p):
    v = sorted(v)
    return v[min(len(v) - 1, int(len(v) * p))] if v else None


def minuto_servidor(epoch: float) -> int:
    d = datetime.fromtimestamp(epoch, timezone.utc)
    return d.hour * 60 + d.minute if d.weekday() < 5 else -1


class Recursos:
    """CPU e memoria do terminal e da sonda; interface do terminal travada ou nao."""

    def __init__(self, real: bool):
        import psutil
        self.procs = {"sonda": psutil.Process()}
        if real:
            for p in psutil.process_iter(["name"]):
                if p.info["name"] == "terminal64.exe":
                    self.procs["terminal"] = p
        for p in self.procs.values():
            p.cpu_percent()

    def amostra(self) -> dict:
        r = {}
        for n, p in self.procs.items():
            r[f"cpu_{n}_pct_nucleo"], r[f"mem_{n}_mb"] = p.cpu_percent(), round(p.memory_info().rss / 2**20, 1)
        if "terminal" in self.procs:
            r["interface_travada"] = self._travada(self.procs["terminal"].pid)
        return r

    @staticmethod
    def _travada(pid: int) -> bool:
        u, achado = ctypes.windll.user32, []
        tipo = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

        def ver(h, _):
            dono = ctypes.c_ulong()
            u.GetWindowThreadProcessId(ctypes.c_void_p(h), ctypes.byref(dono))
            if dono.value == pid and u.IsWindowVisible(ctypes.c_void_p(h)):
                achado.append(bool(u.IsHungAppWindow(ctypes.c_void_p(h))))
            return True
        u.EnumWindows(tipo(ver), None)
        return any(achado)


class Livro:
    """Amostra de book para saber se uma oferta sem tick novo continua no livro."""

    def __init__(self, fonte, nomes):
        self.m, self.contagem, self.nomes = fonte.mt5, Counter(), []
        for s in nomes:
            if self.m.market_book_add(s):
                self.nomes.append(s)
            else:
                self.contagem["assinatura_recusada"] += 1

    def comparar(self, ultimas, conectado):
        for s in self.nomes:
            q, b = ultimas.get(s), self.m.market_book_get(s)
            if q is None:
                continue
            idade = "sem_tick_novo" if classificar(q, conectado)["recencia"] != "RECENTE" else "recente"
            if not b:
                self.contagem[f"{idade}:livro_vazio"] += 1
                continue
            venda = min((x.price for x in b if x.type == self.m.BOOK_TYPE_SELL), default=None)
            compra = max((x.price for x in b if x.type == self.m.BOOK_TYPE_BUY), default=None)
            igual = all((x is None and y is None) or (x and y and abs(x - y) < 1e-6)
                        for x, y in ((q.bid, compra), (q.ask, venda)))
            self.contagem[f"{idade}:{'igual_ao_livro' if igual else 'diferente_do_livro'}"] += 1

    def fechar(self):
        for s in self.nomes:
            self.m.market_book_release(s)


def gregas(fonte, nomes) -> dict:
    infos = [i for i in (fonte.mt5.symbol_info(s) for s in nomes) if i]
    r = {c: sum(1 for i in infos if getattr(i, c, 0)) for c in GREGAS}
    r |= {"com_negocios_na_sessao": sum(1 for i in infos if i.session_deals), "consultados": len(infos)}
    return r


def avaliar(r: dict) -> tuple[str, list[dict]]:
    """Criterios propostos na auditoria. (valor, aprova, reprova)"""
    regras = [
        ("opcoes_com_compra_e_venda_pct", r["ofertas_pct"].get("COMPRA_E_VENDA", 0), lambda v: v >= 70, lambda v: v < 40),
        ("atraso_aparente_ativos_s_p50", r["atraso_aparente_ativos_s_p50"], lambda v: v is not None and v <= 5,
         lambda v: v is None or v >= 60),
        ("leitura_ms_p95", r["leitura_ms"]["p95"], lambda v: v <= 2000, lambda v: v > 10000),
        ("tempo_conectado_pct", r["tempo_conectado_pct"], lambda v: v >= 99, lambda v: v < 95),
        ("falhas_leitura_pct", r["falhas_leitura_pct"], lambda v: v <= 1, lambda v: v > 5),
        ("amostras_interface_travada", r["amostras_interface_travada"], lambda v: v == 0, lambda v: v > 2),
        ("relogio_medido", r.get("relogio_medido", True), lambda v: v, lambda v: False),
    ]
    itens = [{"criterio": n, "valor": v, "resultado": "APROVA" if ok(v) else "REPROVA" if ruim(v) else "INVESTIGAR"}
             for n, v, ok, ruim in regras]
    resultados = {i["resultado"] for i in itens}
    return ("REPROVADO" if "REPROVA" in resultados else "INVESTIGAR" if "INVESTIGAR" in resultados else "APROVADO"), itens


def exigir_nivel_anterior(nivel: int, raiz: Path = RAIZ) -> None:
    anteriores = [n for n in NIVEIS if n < nivel]
    if anteriores and not (raiz / f"aprovacao_{max(anteriores)}.json").exists():
        raise SystemExit(f"Nivel {nivel} bloqueado: falta aprovar o nivel {max(anteriores)}.")


def aguardar_pregao(fonte, limite_h: float, aquecimento_min: float) -> None:
    fim = time.time() + limite_h * 3600
    print("Aguardando ticks recentes dos ativos dentro do horario de pregao...", flush=True)
    while time.time() < fim:
        if ABERTURA <= minuto_servidor(fonte.agora_servidor()) < FECHAMENTO and fonte.conectado():
            if any(classificar(q, True)["recencia"] == "RECENTE" for q in fonte.ler(ATIVOS)):
                print(f"Mercado ativo. Aquecimento de {aquecimento_min} min.", flush=True)
                return time.sleep(aquecimento_min * 60)
        time.sleep(15)
    raise SystemExit("Tempo de espera esgotado sem mercado ativo.")


def executar(a) -> dict:
    real = a.fonte == "mt5"
    raiz = RAIZ if real else RAIZ.parent / "simulacao"
    if real:
        exigir_nivel_anterior(a.nivel)
    fonte = FonteMT5() if real else FonteSimulada()
    livro = None
    try:
        falhas_ativos = fonte.assinar(ATIVOS)
        if falhas_ativos:
            raise SystemExit(f"Ativos indisponiveis: {falhas_ativos}")
        if a.aguardar and real:
            aguardar_pregao(fonte, a.espera_horas, a.aquecimento)
        precos, limite = {}, time.time() + 30
        while len(precos) < len(ATIVOS) and time.time() < limite:
            for q in fonte.ler(ATIVOS):
                p = q.ultimo or ((q.bid + q.ask) / 2 if q.bid and q.ask else None)
                if p:
                    precos[q.simbolo] = p
            time.sleep(0.2)
        faixa, dias = NIVEIS[a.nivel]
        contratos = fonte.catalogo(ATIVOS)
        pares = selecionar(formar_pares(contratos, precos, int(fonte.agora_servidor()), 1, dias), ATIVOS,
                           a.nivel // len(ATIVOS), faixa)
        opcoes = simbolos(pares)
        if not opcoes:
            raise SystemExit("Nenhuma opcao selecionada; sem preco de referencia ou catalogo.")
        pasta = raiz / f"{datetime.now():%Y%m%d_%H%M%S}_nivel{a.nivel}"
        pasta.mkdir(parents=True)
        t = time.perf_counter()
        falhas = fonte.assinar(opcoes)
        preparo_s = time.perf_counter() - t
        if real:
            time.sleep(10)     # sincronizacao dos simbolos recem-assinados
        if real:
            (pasta / "adicionados.json").write_text(json.dumps(fonte.adicionados), "utf-8")
            livro = Livro(fonte, [s for i in range(3) for s in opcoes[i * len(opcoes) // 3:][:3]])
        meta = {c.simbolo: c for c in contratos}
        print(f"{len(opcoes)} opcoes preparadas em {preparo_s:.1f}s. Coletando {a.minutos} min em {pasta}", flush=True)
        r = coletar(a, fonte, real, opcoes, meta, livro, pasta)
        r |= {"nivel": a.nivel, "opcoes": len(opcoes), "falhas_assinatura": falhas, "preparo_s": round(preparo_s, 1),
              "precos_referencia": precos, "faixa_pct": faixa, "prazo_max_dias": dias,
              "maior_distancia_pct": round(max(p.distancia for p in pares), 2),
              "vencimentos": dict(Counter(f"{datetime.fromtimestamp(meta[s].vencimento, timezone.utc):%Y-%m-%d}" for s in opcoes))}
        if real:
            r["relogio_medido"], r["atraso_relogio_windows_s"] = fonte.relogio.medido, fonte.relogio.atraso_windows_s
            ti, ac = fonte.mt5.terminal_info(), fonte.mt5.account_info()
            r["terminal"] = {"build": ti.build, "ping_ms": round(ti.ping_last / 1000, 1), "servidor": ac.server if ac else None,
                             "conta_permite_negociar": bool(ac and ac.trade_allowed)}
            r["gregas_da_corretora"], r["livro"] = gregas(fonte, opcoes), dict(livro.contagem)
            r["captura_de_ticks"] = captura(fonte, opcoes, r.pop("_inicio"), r.pop("_fim"), r["mudancas_por_simbolo"])
        r.pop("_inicio", None), r.pop("_fim", None)
        veredito, itens = avaliar(r)
        r["criterios"] = itens
        r["veredito"] = veredito if r["evidencia"] == "REAL_PREGAO" else "SEM_VALOR_DE_HOMOLOGACAO"
        (pasta / "resumo.json").write_text(json.dumps(r, indent=2, ensure_ascii=False), "utf-8")
        mostra = {k: v for k, v in r.items() if k != "mudancas_por_simbolo"}
        print(json.dumps(mostra, indent=2, ensure_ascii=False))
        return r | {"pasta": str(pasta)}
    finally:
        if livro:
            livro.fechar()
        fonte.fechar()


def coletar(a, fonte, real, opcoes, meta, livro, pasta) -> dict:
    rec, todos = Recursos(real), ATIVOS + opcoes
    ultimas, mudancas, so_hora, total = {}, Counter(), Counter(), Counter()
    intervalos, leituras, atrasos, recursos = defaultdict(list), [], [], []
    ofertas, recencias, spreads, ultima_mudanca = Counter(), Counter(), [], {}
    minutos_ativos, minutos, ticks_ativos = set(), set(), {}
    quedas, conectado_antes, ciclos, ciclos_ok = 0, None, 0, 0
    prox_rec = prox_livro = 0.0
    inicio_srv, inicio = fonte.agora_servidor(), time.perf_counter()
    n_ciclos = int(a.minutos * 60 / a.intervalo)
    with open(pasta / "mudancas.csv", "w", newline="", encoding="utf-8") as f, \
         open(pasta / "recursos.csv", "w", newline="", encoding="utf-8") as g:
        w, x = csv.writer(f, delimiter=";"), None
        w.writerow("lida_em;simbolo;tick_em;bid;ask;ultimo;volume_ultimo;spread;oferta;negocio;recencia;tipo".split(";"))
        while True:
            passado = time.perf_counter() - inicio
            if (real and passado >= a.minutos * 60) or (not real and ciclos >= n_ciclos):
                break
            alvo = passado + a.intervalo
            ciclos += 1
            conectado = fonte.conectado()
            quedas += bool(conectado_antes and not conectado)
            conectado_antes = conectado
            agora_srv = fonte.agora_servidor()
            minutos.add(int(agora_srv // 60))
            if conectado:
                ciclos_ok += 1
                t = time.perf_counter()
                lidas = fonte.ler(todos)
                leituras.append((time.perf_counter() - t) * 1000)
                total["pedidas"] += len(todos)
                total["lidas"] += len(lidas)
                for q in lidas:
                    c, antes = classificar(q, True), ultimas.get(q.simbolo)
                    ultimas[q.simbolo] = q
                    if q.simbolo in meta:
                        ofertas[c["oferta"]] += 1
                        recencias[c["recencia"]] += 1
                        if c["oferta"] == "COMPRA_E_VENDA":
                            spreads.append((q.ask - q.bid) / ((q.ask + q.bid) / 2) * 100)
                    elif q.tick_ms and ticks_ativos.get(q.simbolo) != q.tick_ms:
                        # so conta tick que chegou durante a coleta, nao o ultimo do dia anterior
                        if q.simbolo in ticks_ativos:
                            atrasos.append((q.lida_ms - q.tick_ms) / 1000)
                            if ABERTURA <= minuto_servidor(agora_srv) < FECHAMENTO:
                                minutos_ativos.add(int(agora_srv // 60))
                        ticks_ativos[q.simbolo] = q.tick_ms
                    if antes and q.precos() == antes.precos():
                        so_hora[q.simbolo] += q.tick_ms != antes.tick_ms
                        continue
                    tipo = "INICIAL" if antes is None else "MUDANCA"
                    if antes:
                        mudancas[q.simbolo] += 1
                        if q.simbolo in ultima_mudanca:
                            intervalos[q.simbolo].append((q.lida_ms - ultima_mudanca[q.simbolo]) / 1000)
                        ultima_mudanca[q.simbolo] = q.lida_ms
                    sp = round(q.ask - q.bid, 4) if q.bid and q.ask else None
                    w.writerow([iso(q.lida_ms), q.simbolo, iso(q.tick_ms), q.bid, q.ask, q.ultimo, q.volume_ultimo, sp, *c.values(), tipo])
            if passado >= prox_rec:
                prox_rec = passado + 5
                d = {"t_s": round(passado, 1), "conectado": conectado, "leitura_ms": round(leituras[-1], 2) if leituras else None} | rec.amostra()
                if x is None:
                    x = csv.DictWriter(g, d.keys(), delimiter=";"); x.writeheader()
                x.writerow(d); recursos.append(d); f.flush(); g.flush()
            if livro and conectado and passado >= prox_livro:
                prox_livro = passado + 10
                livro.comparar(ultimas, conectado)
            if real:
                time.sleep(max(0, alvo - (time.perf_counter() - inicio)))
            else:
                fonte.avancar(int(a.intervalo * 1000))
    pct = lambda c: {k: round(v * 100 / max(1, sum(c.values())), 2) for k, v in c.most_common()}
    col = lambda n: [d[n] for d in recursos if n in d]
    cobertura = len(minutos_ativos) * 100 / max(1, len(minutos))
    evidencia = "SIMULADO" if not real else "REAL_PREGAO" if cobertura >= 90 and a.minutos >= 20 else "REAL_FORA_OU_PARCIAL"
    mud_op = [mudancas[s] for s in opcoes]
    final = [ultimas[s] for s in opcoes if s in ultimas]
    arred = lambda v, n=2: None if v is None else round(v, n)
    return {
        "evidencia": evidencia, "minutos_com_mercado_ativo_pct": round(cobertura, 1), "ciclos": ciclos,
        "ofertas_pct": pct(ofertas), "recencia_pct": pct(recencias),
        "simbolos_ao_final": {"com_compra_e_venda": sum(1 for q in final if q.bid and q.ask),
                              "com_ultimo_negocio": sum(1 for q in final if q.ultimo),
                              "sem_tick": sum(1 for q in final if q.tick_ms is None)},
        "spread_pct": {"p50": arred(percentil(spreads, .5)), "p90": arred(percentil(spreads, .9))},
        "mudancas": {"total_opcoes": sum(mud_op), "opcoes_sem_mudanca": mud_op.count(0),
                     "por_minuto_total": round(sum(mud_op) / max(a.minutos, .01), 2),
                     "intervalo_s_p50": arred(percentil([i for s in opcoes for i in intervalos[s]], .5)),
                     "ticks_sem_mudanca_de_preco": sum(so_hora[s] for s in opcoes)},
        "leitura_ms": {"p50": arred(percentil(leituras, .5)), "p95": arred(percentil(leituras, .95)) or 0,
                       "max": arred(max(leituras, default=0))},
        "atraso_aparente_ativos_s_p50": arred(statistics.median(atrasos)) if atrasos else None,
        "tempo_conectado_pct": round(ciclos_ok * 100 / max(1, ciclos), 2), "desconexoes": quedas,
        "falhas_leitura_pct": round((total["pedidas"] - total["lidas"]) * 100 / max(1, total["pedidas"]), 3),
        "amostras_interface_travada": sum(map(bool, col("interface_travada"))),
        "recursos": {n: {"media": round(statistics.mean(col(n)), 1), "max": max(col(n))}
                     for n in recursos[0] if n.startswith(("cpu", "mem"))} if recursos else {},
        "mudancas_por_simbolo": {s: mudancas[s] for s in opcoes},
        "_inicio": inicio_srv, "_fim": fonte.agora_servidor(),
    }


def captura(fonte, opcoes, inicio, fim, mudancas) -> list[dict]:
    """Compara mudancas vistas pelo polling com os ticks guardados no terminal."""
    ativos = sorted(opcoes, key=lambda s: -mudancas[s])[:5]
    saida = []
    for s in ativos:
        t = fonte.mt5.copy_ticks_range(s, int(inicio), int(fim) + 1, fonte.mt5.COPY_TICKS_ALL)
        if t is None:
            saida.append({"simbolo": s, "erro": fonte.mt5.last_error()[0]})
            continue
        precos = [(float(i["bid"]), float(i["ask"]), float(i["last"]), float(i["volume_real"])) for i in t]
        saida.append({"simbolo": s, "ticks_no_terminal": len(t), "mudancas_no_terminal": sum(p != q for p, q in zip(precos, precos[1:])),
                      "mudancas_vistas": mudancas[s]})
    return saida


def aprovar(nivel: int, raiz: Path = RAIZ) -> Path:
    exigir_nivel_anterior(nivel, raiz)
    for p in sorted(raiz.glob(f"*_nivel{nivel}/resumo.json"), reverse=True):
        r = json.loads(p.read_text("utf-8"))
        if r["evidencia"] != "REAL_PREGAO":
            continue
        if r["veredito"] != "APROVADO":
            raise SystemExit(f"Ultimo ensaio em pregao: {r['veredito']}. Nivel {nivel} nao pode ser aprovado.")
        destino = raiz / f"aprovacao_{nivel}.json"
        destino.write_text(json.dumps({"nivel": nivel, "ensaio": p.parent.name, "aprovado_em": datetime.now().isoformat()}), "utf-8")
        print(f"Nivel {nivel} aprovado com base em {p.parent.name}")
        return destino
    raise SystemExit(f"Nenhum ensaio do nivel {nivel} feito em pregao.")


def limpar() -> None:
    """Retira da Observacao do Mercado so o que a sonda incluiu. Usar apos o pregao, sem o scanner no grafico."""
    fonte = FonteMT5()
    try:
        for p in RAIZ.glob("*/adicionados.json"):
            resto = [s for s in json.loads(p.read_text("utf-8")) if s not in ATIVOS and not fonte.mt5.symbol_select(s, False)]
            print(p.parent.name, "nao removidos:", len(resto))
            p.rename(p.with_name("adicionados_limpos.json"))
    finally:
        fonte.fechar()


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="comando", required=True)
    e = sub.add_parser("executar")
    e.add_argument("--nivel", type=int, choices=NIVEIS, required=True)
    e.add_argument("--fonte", choices=("mt5", "simulador"), default="mt5")
    e.add_argument("--minutos", type=float, default=30)
    e.add_argument("--intervalo", type=float, default=1.0)
    e.add_argument("--aguardar", action="store_true", help="espera o mercado abrir")
    e.add_argument("--espera-horas", type=float, default=18)
    e.add_argument("--aquecimento", type=float, default=5)
    sub.add_parser("aprovar").add_argument("--nivel", type=int, choices=NIVEIS, required=True)
    sub.add_parser("limpar")
    a = p.parse_args(argv)
    try:
        return executar(a) if a.comando == "executar" else aprovar(a.nivel) if a.comando == "aprovar" else limpar()
    except FonteIndisponivel as erro:
        sys.exit(f"Fonte indisponivel: {erro}")


if __name__ == "__main__":
    main()
