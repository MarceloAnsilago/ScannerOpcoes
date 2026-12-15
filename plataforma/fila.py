"""Fila local limitada em SQLite: estado atual coalescido e historico com teto."""
from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path


class Fila:
    def __init__(self, caminho: str | Path = ":memory:", limite_historico: int = 200_000):
        if str(caminho) != ":memory:":
            Path(caminho).parent.mkdir(parents=True, exist_ok=True)
        self.trava, self.limite = threading.Lock(), limite_historico
        self.db = sqlite3.connect(str(caminho), check_same_thread=False, isolation_level=None)
        self.db.executescript("""
            pragma journal_mode=wal; pragma synchronous=normal;
            create table if not exists atual(simbolo text primary key, sessao integer, seq integer, dados text) without rowid;
            create table if not exists historico(id integer primary key autoincrement, dados text);
            create table if not exists meta(chave text primary key, valor integer) without rowid;
        """)

    def nova_sessao(self, agora_ms: int) -> int:
        """Sempre maior que a anterior, mesmo se o relogio do PC recuar."""
        with self.trava:
            r = self.db.execute("select valor from meta where chave='sessao'").fetchone()
            sessao = max(agora_ms, (r[0] if r else 0) + 1)
            self.db.execute("insert or replace into meta values('sessao',?)", (sessao,))
            return sessao

    def incluir(self, itens: list[dict]) -> None:
        if not itens:
            return
        linhas = [(q["simbolo"], q["sessao"], q["seq"], json.dumps(q, separators=(",", ":"))) for q in itens]
        with self.trava:
            self.db.execute("begin")
            self.db.executemany("insert or replace into atual values(?,?,?,?)", linhas)
            self.db.executemany("insert into historico(dados) values(?)", [(x[3],) for x in linhas])
            excesso = self.db.execute("select count(*) from historico").fetchone()[0] - self.limite
            if excesso > 0:
                self.db.execute("delete from historico where id in (select id from historico order by id limit ?)", (excesso,))
                self.db.execute("insert into meta values('descartadas',?) on conflict(chave) do update set valor=valor+excluded.valor",
                                (excesso,))
            self.db.execute("commit")

    def lote(self, maximo: int) -> tuple[list[dict], list[tuple[int, dict]]]:
        with self.trava:
            a = self.db.execute("select dados from atual order by sessao,seq,simbolo limit ?", (maximo,)).fetchall()
            h = self.db.execute("select id,dados from historico order by id limit ?", (maximo,)).fetchall()
        return [json.loads(x[0]) for x in a], [(i, json.loads(d)) for i, d in h]

    def confirmar(self, atuais: list[dict], ids: list[int]) -> None:
        """So remove a versao enviada; uma cotacao mais nova continua na fila."""
        with self.trava:
            self.db.execute("begin")
            self.db.executemany("delete from atual where simbolo=? and sessao=? and seq=?",
                                [(q["simbolo"], q["sessao"], q["seq"]) for q in atuais])
            self.db.executemany("delete from historico where id=?", [(i,) for i in ids])
            self.db.execute("commit")

    def situacao(self) -> dict[str, int]:
        with self.trava:
            um = lambda s: (self.db.execute(s).fetchone() or (0,))[0]
            return {"atual": um("select count(*) from atual"), "historico": um("select count(*) from historico"),
                    "descartadas": um("select valor from meta where chave='descartadas'")}

    def fechar(self) -> None:
        self.db.close()
