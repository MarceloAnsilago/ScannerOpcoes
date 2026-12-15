"""Fila local em SQLite. Guarda so a versao mais nova de cada simbolo: e limitada por construcao."""
from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path


class Fila:
    def __init__(self, caminho: str | Path = ":memory:"):
        if str(caminho) != ":memory:":
            Path(caminho).parent.mkdir(parents=True, exist_ok=True)
        self.trava = threading.Lock()
        self.db = sqlite3.connect(str(caminho), check_same_thread=False, isolation_level=None)
        self.db.executescript("""
            pragma journal_mode=wal; pragma synchronous=normal;
            create table if not exists atual(simbolo text primary key, sessao integer, seq integer, dados text) without rowid;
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
        if itens:
            linhas = [(q["simbolo"], q["sessao"], q["seq"], json.dumps(q, separators=(",", ":"))) for q in itens]
            with self.trava:
                self.db.execute("begin")
                self.db.executemany("insert or replace into atual values(?,?,?,?)", linhas)
                self.db.execute("commit")

    def lote(self, maximo: int) -> list[dict]:
        with self.trava:
            linhas = self.db.execute("select dados from atual order by sessao,seq,simbolo limit ?", (maximo,)).fetchall()
        return [json.loads(x[0]) for x in linhas]

    def confirmar(self, enviadas: list[dict]) -> None:
        """So remove a versao enviada; uma cotacao mais nova continua na fila."""
        with self.trava:
            self.db.execute("begin")
            self.db.executemany("delete from atual where simbolo=? and sessao=? and seq=?",
                                [(q["simbolo"], q["sessao"], q["seq"]) for q in enviadas])
            self.db.execute("commit")

    def pendentes(self) -> int:
        with self.trava:
            return self.db.execute("select count(*) from atual").fetchone()[0]

    def fechar(self) -> None:
        self.db.close()
