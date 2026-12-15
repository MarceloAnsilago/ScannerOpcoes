"""Publica no Supabase pela API HTTPS, como usuario comum do Auth. Nunca usa chave secreta."""
from __future__ import annotations

import base64
import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path

from .publicador import FalhaPermanente, FalhaPublicacao


class _TokenRecusado(Exception):
    pass


def carregar_env(caminho: Path) -> None:
    """Le um .env simples. Variaveis ja definidas no sistema tem prioridade."""
    if caminho.exists():
        for linha in caminho.read_text("utf-8-sig").splitlines():
            if "=" in linha and not linha.lstrip().startswith("#"):
                k, v = linha.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"'))


def _papel(chave: str) -> str | None:
    try:
        p = chave.split(".")[1]
        return json.loads(base64.urlsafe_b64decode(p + "=" * (-len(p) % 4))).get("role")
    except (IndexError, ValueError):
        return None


class PublicadorSupabase:
    def __init__(self, url: str, chave: str, email: str, senha: str, timeout: float = 15):
        if chave.startswith("sb_" + "secret_") or _papel(chave) == "service_role":
            raise FalhaPermanente("Use a chave publicavel (sb_publishable_), nunca a secreta.")
        if not url.startswith(("https://", "http://127.0.0.1:")):
            raise FalhaPermanente("O endereco do Supabase precisa ser https.")
        self.url, self.chave, self.email, self.senha, self.timeout = url.rstrip("/"), chave, email, senha, timeout
        self.token, self.expira = "", 0.0

    @classmethod
    def do_ambiente(cls) -> "PublicadorSupabase":
        nomes = ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "COLETOR_EMAIL", "COLETOR_SENHA"]
        faltam = [n for n in nomes if not os.environ.get(n)]
        if faltam:
            raise FalhaPermanente("Configure no .env: " + ", ".join(faltam))
        return cls(*(os.environ[n] for n in nomes))

    def _post(self, caminho: str, corpo: dict, token: str | None):
        cab = {"Content-Type": "application/json", "apikey": self.chave, "User-Agent": "coletor-opcoes"}
        if token:
            cab["Authorization"] = "Bearer " + token
        req = urllib.request.Request(self.url + caminho, json.dumps(corpo, separators=(",", ":")).encode(), cab, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                return json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            texto = e.read()[:300].decode("utf-8", "replace")
            if e.code in (408, 425, 429) or e.code >= 500:
                raise FalhaPublicacao(f"HTTP {e.code}") from None
            if e.code == 401 and token:
                raise _TokenRecusado from None
            raise FalhaPermanente(f"HTTP {e.code}: {texto}") from None
        except (OSError, ValueError) as e:
            raise FalhaPublicacao(type(e).__name__) from None

    def _entrar(self) -> None:
        r = self._post("/auth/v1/token?grant_type=password", {"email": self.email, "password": self.senha}, None)
        self.token, self.expira = r["access_token"], time.time() + r.get("expires_in", 3600) - 60

    def _rpc(self, funcao: str, corpo: dict):
        for _ in range(2):
            if time.time() >= self.expira:
                self._entrar()
            try:
                return self._post("/rest/v1/rpc/" + funcao, corpo, self.token)
            except _TokenRecusado:
                self.expira = 0.0
        raise FalhaPermanente("Sessao recusada mesmo apos novo login")

    def publicar(self, lote: dict) -> dict:
        return self._rpc("publicar_lote", {"p_lote": lote})

    def publicar_catalogo(self, coletor: str, itens: list[dict]) -> int:
        return self._rpc("publicar_catalogo", {"p_coletor": coletor, "p_itens": itens})
