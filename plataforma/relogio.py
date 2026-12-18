"""Hora certa sem depender do relogio do Windows, que pode estar errado ou ser ajustado no meio da coleta."""
from __future__ import annotations

import socket
import struct
import threading
import time

SERVIDORES = ("a.st1.ntp.br", "time.windows.com")     # ntp.br e a hora legal brasileira
EPOCA_NTP = 2_208_988_800


def _hora(b: bytes) -> float:
    s, f = struct.unpack("!II", b)
    return s - EPOCA_NTP + f / 2**32


def consultar(servidor: str, timeout: float = 2) -> tuple[float, float]:
    """Uma consulta SNTP. Devolve (atraso do relogio local em s, tempo de ida e volta em s)."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.settimeout(timeout)
        s.connect((socket.gethostbyname(servidor), 123))
        t0, p0 = time.time(), time.perf_counter()
        s.send(b"\x23" + 47 * b"\0")
        r = s.recv(512)
        volta = time.perf_counter() - p0
    if len(r) < 48 or r[0] & 7 != 4 or r[0] >> 6 == 3 or not 1 <= r[1] <= 15:
        raise OSError("resposta NTP invalida")
    return (_hora(r[32:40]) + _hora(r[40:48])) / 2 - (t0 + volta / 2), volta


def medir(consulta=consultar, amostras: int = 3) -> float | None:
    """Atraso do relogio local pela amostra de menor ida e volta; None se ninguem responder."""
    for servidor in SERVIDORES:
        boas = []
        for _ in range(amostras):
            try:
                boas.append(consulta(servidor))
            except OSError:
                break
        if boas:
            return min(boas, key=lambda x: x[1])[0]
    return None


class Relogio:
    """Ancora a hora medida no contador do processador: ajustes do Windows nao causam saltos."""

    def __init__(self, medir=medir, renovar_s: float = 600):
        self._medir, self.renovar_s = medir, renovar_s
        self.atraso_windows_s: float | None = None
        self._trava = threading.Lock()
        self._base = time.time() - time.perf_counter()
        self._renovar()

    def _renovar(self) -> None:
        try:
            d = self._medir()
            if d is not None:
                self.atraso_windows_s = round(d, 3)
                self._base = time.time() + d - time.perf_counter()
        finally:
            self._medido_em = time.perf_counter()

    def _renovar_e_soltar(self) -> None:
        try:
            self._renovar()
        finally:
            self._trava.release()

    @property
    def medido(self) -> bool:
        return self.atraso_windows_s is not None

    def agora(self) -> float:
        if time.perf_counter() - self._medido_em > self.renovar_s and self._trava.acquire(blocking=False):
            threading.Thread(target=self._renovar_e_soltar, name="relogio", daemon=True).start()
        return self._base + time.perf_counter()

    def agora_ms(self) -> int:
        return int(self.agora() * 1000)
