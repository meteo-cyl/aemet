"""Funciones compartidas por las descargas de este repositorio (AEMET y carreteras de la Junta; copia recortada
de las del visor).

Cada descarga deja datos/redes/<red>.json:

{
  "red": "aemet",
  "nombre": "AEMET",
  "fuente": "AEMET",
  "generado": "2026-12-07T11:00:00Z",
  "campos": ["id", "nombre", ...],
  "estaciones": [[...], [...]]        # una lista por estación, en el orden de "campos"
}

Las horas van siempre en UTC (ISO 8601 con Z). Temperaturas en °C, lluvia en mm,
viento en km/h, dirección en grados (de donde viene el viento).
"""
import http.client
import json
import math
import os
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

RAIZ = Path(__file__).resolve().parent.parent
DATOS = RAIZ / "datos"
HORA_LOCAL = ZoneInfo("Europe/Madrid")

CAMPOS = [
    "id", "nombre", "lat", "lon", "alt", "prov", "hora",
    "t", "tmax", "tmin",
    "p1h", "p24h", "p7d", "p7d_h",  # p7d_h = horas con dato en los últimos 7 días
    "phoy",                         # lluvia de hoy: desde las 00:00 hora peninsular
    "vv", "dv", "racha",
    "hr", "td",                     # humedad relativa (%) y punto de rocío (°C); al final: la web lee por nombre
    "tc",                           # temperatura de la calzada (°C): solo las estaciones de carreteras
]

USER_AGENT = "visor-meteo-cyl (proyecto personal sin animo de lucro)"


# ---------------------------------------------------------------- descargas

def descargar(url, cabeceras=None, intentos=3, tiempo=60):
    """Devuelve los bytes de una URL; si falla, espera un poco (3 s, 6 s…) y lo vuelve a intentar."""
    ultimo = None
    for i in range(intentos):
        if i:
            time.sleep(3 * i)
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(cabeceras or {})})
            with urllib.request.urlopen(req, timeout=tiempo) as r:
                return r.read()
        except (OSError, http.client.HTTPException) as e:   # también los cortes a medias
            ultimo = e
    raise RuntimeError(f"No se pudo descargar {url.split('?')[0]}: {ultimo}")


def descargar_fresca(url):
    """Una página de AEMET recién hecha, sin las copias que guarda su red de servidores (CloudFront).

    El 22/12/2026 esas copias llevaban horas sin renovarse: la de los rayos era de ocho horas antes y la de las
    estaciones daba un enlace que ya no servía. Con «?v=» y la hora, la página sale siempre del origen.
    """
    return descargar(f"{url}?v={int(time.time())}")


def texto(datos):
    """AEMET y otros sirven a veces en ISO-8859-1: probamos UTF-8 y si no, latin-1."""
    try:
        return datos.decode("utf-8")
    except UnicodeDecodeError:
        return datos.decode("latin-1")


# ---------------------------------------------------------------- provincias

def _distancia_segmento(x, y, a, b):
    (x1, y1), (x2, y2) = a, b
    dx, dy = x2 - x1, y2 - y1
    t = 0 if dx == dy == 0 else max(0, min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)))
    return ((x - x1 - t * dx) ** 2 + (y - y1 - t * dy) ** 2) ** 0.5


class Provincias:
    """Asigna a cada punto su provincia (o None si cae fuera de España)."""

    def __init__(self):
        geo = json.loads((DATOS / "provincias.geojson").read_text(encoding="utf-8"))
        self.zonas = []
        for f in geo["features"]:
            polis = f["geometry"]["coordinates"]
            xs = [x for pol in polis for x, _ in pol[0]]
            ys = [y for pol in polis for _, y in pol[0]]
            caja = (min(xs), min(ys), max(xs), max(ys))
            self.zonas.append((f["properties"]["codigo"], caja, polis))

    @staticmethod
    def _dentro(x, y, anillo):
        dentro = False
        j = len(anillo) - 1
        for i in range(len(anillo)):
            xi, yi = anillo[i]
            xj, yj = anillo[j]
            if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
                dentro = not dentro
            j = i
        return dentro

    def de(self, lat, lon, margen=0.15):
        """Provincia del punto. Si cae justo fuera (costa o frontera dibujadas con poco
        detalle), se asigna la provincia más cercana a menos de «margen» grados (~15 km)."""
        for codigo, (x0, y0, x1, y1), polis in self.zonas:
            if not (x0 <= lon <= x1 and y0 <= lat <= y1):
                continue
            for pol in polis:
                if self._dentro(lon, lat, pol[0]) and not any(self._dentro(lon, lat, h) for h in pol[1:]):
                    return codigo
        mejor, dmin = None, margen
        for codigo, (x0, y0, x1, y1), polis in self.zonas:
            if not (x0 - margen <= lon <= x1 + margen and y0 - margen <= lat <= y1 + margen):
                continue
            for pol in polis:
                anillo = pol[0]
                for i in range(len(anillo) - 1):
                    d = _distancia_segmento(lon, lat, anillo[i], anillo[i + 1])
                    if d < dmin:
                        mejor, dmin = codigo, d
        return mejor


# ---------------------------------------------------------------- series horarias

def ahora_utc():
    return datetime.now(timezone.utc).replace(microsecond=0)


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def leer_iso(s):
    s = s.strip().replace("Z", "+00:00")
    dt = datetime.fromisoformat(s)
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def redondear(v, dec=1):
    return None if v is None else round(v, dec)


def punto_rocio(t, hr):
    """Punto de rocío (°C) con la fórmula de Magnus (coeficientes de la OMM: 17,62 y 243,12 °C)."""
    if t is None or hr is None or not 0 < hr <= 100:
        return None
    a, b = 17.62, 243.12
    g = math.log(hr / 100) + a * t / (b + t)
    return round(b * g / (a - g), 1)


def humedad(hr, td=None, t=None):
    """hr y td para el mapa: la humedad, si es creíble; el rocío, el de la estación o calculado.

    Menos de un 3 % es un sensor roto (algunas de carreteras dan siempre un 1 %): entonces tampoco vale
    el rocío que da la estación, que sale de esa humedad. El rocío no puede pasar de la temperatura."""
    if hr is not None and not 3 <= hr <= 100:
        return {"hr": None, "td": None}
    if td is None or not -60 < td < 40:
        td = punto_rocio(t, hr)
    if td is not None and t is not None:
        td = min(td, t)
    return {"hr": redondear(hr, 0), "td": redondear(td)}


# ---------------------------------------------------------------- escritura

def leer_json(ruta, defecto):
    try:
        return json.loads(Path(ruta).read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return defecto


def escribir_json(ruta, datos):
    ruta = Path(ruta)
    ruta.parent.mkdir(parents=True, exist_ok=True)
    tmp = ruta.with_suffix(f".{os.getpid()}.tmp")   # con el número de proceso: puede haber dos scripts a la vez
    tmp.write_text(json.dumps(datos, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, ruta)


def humedad_atascada(lecturas):
    """¿Sensor de humedad parado? lecturas: [(t, hr)] de las últimas 24 h. Lo está si la humedad casi no
    se mueve (3 puntos o menos) mientras la temperatura cambia 6 °C o más: con niebla cerrada la humedad
    sí se queda quieta, pero entonces tampoco cambia la temperatura."""
    hr = [h for _, h in lecturas if h is not None]
    t = [x for x, _ in lecturas if x is not None]
    return len(hr) >= 12 and len(t) >= 12 and max(hr) - min(hr) <= 3 and max(t) - min(t) >= 6


def podar(obs, ahora, dias=8):
    limite = ahora - timedelta(days=dias)
    return {h: v for h, v in obs.items() if leer_iso(h) > limite}


def escribir_red(red, nombre, fuente, estaciones):
    """estaciones: lista de dicts con las claves de CAMPOS."""
    datos = {
        "red": red,
        "nombre": nombre,
        "fuente": fuente,
        "generado": iso(ahora_utc()),
        "campos": CAMPOS,
        "estaciones": [[e.get(c) for c in CAMPOS] for e in estaciones],
    }
    escribir_json(DATOS / "redes" / f"{red}.json", datos)
    return len(estaciones)


# ---------------------------------------------------------------- series para las gráficas

SERIES_HORAS = 48
SERIES_CAMPOS = ["t", "p", "vv", "racha", "dv", "tc"]   # p = lluvia caída desde la lectura anterior; dv = de dónde viene el
# viento (°); tc = temperatura de la calzada (solo carreteras: en las demás redes la fila acaba en dv)


def escribir_series(red, series):
    """Guarda las últimas 48 h de cada estación para las gráficas del visor.

    series: {id: {hora ISO UTC: {"t", "p", "vv", "racha", "dv", "tc"}}}. Se une con lo que ya había en
    datos/series/<red>.json (así una red que solo da 24 h llega a 48), se recorta a 48 h y se
    escribe compacto: por estación, filas [minutos desde «base», t, p, vv, racha, dv] y, si la hay, tc
    al final. Un fichero anterior con menos campos (sin «dv», hasta el 8/12/2026) se aprovecha igual.
    """
    ruta = DATOS / "series" / f"{red}.json"
    ahora = ahora_utc()
    limite = ahora - timedelta(hours=SERIES_HORAS)

    todas = {}
    previo = leer_json(ruta, None)
    campos_previos = previo.get("campos") if previo else None
    if isinstance(campos_previos, list) and set(campos_previos) <= set(SERIES_CAMPOS):
        base = leer_iso(previo["base"])
        for sid, filas in previo["estaciones"].items():
            todas[sid] = {iso(base + timedelta(minutes=f[0])): dict(zip(campos_previos, f[1:])) for f in filas}
    for sid, obs in series.items():
        destino = todas.setdefault(sid, {})
        for h, v in obs.items():
            destino[iso(leer_iso(h))] = {c: v.get(c) for c in SERIES_CAMPOS}

    base = limite.replace(second=0, microsecond=0)
    salida = {}
    for sid, obs in todas.items():
        filas = []
        for h in sorted(obs):
            momento = leer_iso(h)
            if momento <= limite or momento > ahora + timedelta(minutes=30):
                continue
            v = obs[h]
            fila = [redondear(v.get("t")), redondear(v.get("p"), 2), redondear(v.get("vv"), 0), redondear(v.get("racha"), 0),
                    redondear(v.get("dv"), 0)]
            if v.get("tc") is not None:   # solo carreteras: en el resto la fila no crece
                fila.append(redondear(v.get("tc")))
            if any(x is not None for x in fila):
                filas.append([int((momento - base).total_seconds() // 60)] + fila)
        if filas:
            salida[sid] = filas
    escribir_json(ruta, {"red": red, "generado": iso(ahora), "base": iso(base),
                         "campos": SERIES_CAMPOS, "estaciones": salida})
    return len(salida)
