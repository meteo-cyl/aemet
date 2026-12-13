"""Rayos previstos por el HARMONIE-AROME de AEMET (Península y Baleares) para el visor: el meteograma de cada
sitio y la variable «Rayos previstos» del mapa de modelos.

Fuente: AEMET, «Modelos numéricos» → HARMONIE-AROME → descarga de datos georreferenciados
(https://www.aemet.es/es/eltiempo/prediccion/modelosnumericos/harmonie_arome). Es el conjunto «Datos del modelo
HARMONIE-AROME» del catálogo de datos abiertos (datos.gob.es, CC BY 4.0): se cita «© AEMET». No hace falta clave.
Cada pasada (00, 06, 12 y 18 UTC, unas 2,5 h después) es un .tar.gz de unos 22 MB con un GeoTIFF por campo y hora.

El de los rayos es el campo 207, «descargas eléctricas»: AEMET lo calcula con el granizo menudo (graupel) de las
nubes de tormenta, ajustado a los rayos que suelen caer en España, y en cada punto pone el máximo de un cuadrado de
13 × 13 puntos (32,5 km) a su alrededor. Viene en rayos/km², en la hora (…_207.tif, 48 h) o en las 3 horas
previas (…_207_3HH.tif, cada 3 h). Rejilla de 0,025° (2,5 km), de -11 a 5° de longitud y de 34,5 a 44,5° de
latitud.

Los GeoTIFF son imágenes en color (RGBA, comprimidas en JPEG): el valor no viene como número, sino como uno de
los 11 colores de su escala (en la etiqueta «ESCALA» de cada fichero: de 0,001-0,02 a más de 0,2 rayos/km²). Aquí
cada píxel se pasa a su tramo (1 a 11; 0 = nada) por el color más parecido (el JPEG los altera un poco) y la
rejilla se aclara a 0,05° (cada dos puntos, con el máximo de los 3 × 3 de alrededor, que no se pierda nada).

Sale (los dos los sube scripts/subir_aemet.py datos/hrayos, cifrados, a la carpeta del visor):

  datos/hrayos/indice.json   pasada, horas, rejilla y la escala (tramos y colores)
  datos/hrayos/rayos.bin     JSON comprimido con gzip (.bin y no .gz, como el PE-AROME):
                             {"h1": {"t": [horas], "r": [tramos de cada hora]}, "h3": {...}}
                             «t»: la hora en que acaba el periodo (segundos UNIX, UTC). Los tramos de cada hora,
                             en tramos seguidos de puntos con el mismo valor: [inicio, largo, tramo, inicio, …],
                             con los puntos numerados fila a fila desde el suroeste (fila 0 = la más al sur).

Del mismo paquete salen además la nubosidad (campo 71, en %) y la temperatura (campo 11) en la estación de Hacinas, hora a hora, para su previsión
(scripts/prevision_hacinas.mjs): va en indice.json, «nubes_hacinas», con la pasada de antes en «antes».

Si la pasada ya está descargada (la de --anterior), no se hace nada: antes de bajar los 22 MB se mira el nombre
del fichero que da AEMET (cambia con cada pasada).

Uso:  python3 scripts/descargar_harmonie_rayos.py [--anterior <indice.json de la vez anterior>]
"""
import ast
import gzip
import io
import json
import re
import sys
import tarfile
import urllib.request
from datetime import datetime, timedelta, timezone

import numpy as np
from PIL import Image

import comun

URL = "https://www.aemet.es/es/api-eltiempo/modelos/download/harmonie/PB"
SALIDA = comun.DATOS / "hrayos"
CAMPO = re.compile(r"down_(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)[^_]*_207(_3HH)?\.tif$")
NUBES = re.compile(r"down_(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)[^_]*_71\.tif$")
TEMPERATURA = re.compile(r"down_(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)[^_]*_11\.tif$")
HACINAS = (41.98514, -3.28709)
HORAS_MIN = 36       # con menos horas, la pasada se da por incompleta
DISTANCIA_MAX = 90   # un color más lejos que esto de todos los de la escala no es de la escala (se ignora)
# Etiquetas de los GeoTIFF
GDAL_METADATA, ESCALA_PIXEL, PUNTO_ATADO = 42112, 33550, 33922


def nombre_remoto():
    """El nombre del fichero que da AEMET ahora (cambia con cada pasada), sin descargarlo. None si no se sabe."""
    try:
        req = urllib.request.Request(URL, method="HEAD", headers={"User-Agent": comun.USER_AGENT})
        with urllib.request.urlopen(req, timeout=30) as r:
            m = re.search(r'filename="?([^";]+)', r.headers.get("Content-Disposition", ""))
            return m.group(1) if m else None
    except Exception as e:   # noqa: BLE001 — si falla, se descarga sin mirar
        print(f"No se ha podido mirar el nombre del fichero: {e}")
        return None


def escala(meta):
    """Los tramos (de menor a mayor) y sus colores, de la etiqueta ESCALA del GeoTIFF."""
    m = re.search(r'name="ESCALA">(.*?)</Item>', meta, re.S)
    if not m:
        raise RuntimeError("el GeoTIFF no trae la escala de colores")
    lista = ast.literal_eval(m.group(1).strip())["Lista RGBA"]
    tramos = sorted(((float(e["Valores"][0]), float(e["Valores"][1]) if e["Valores"][1] != "" else None,
                      tuple(int(x) for x in e["RGBA"][:3])) for e in lista), key=lambda x: x[0])
    return [[lo, hi] for lo, hi, _ in tramos], [c for _, _, c in tramos]


def clasificar(rgba, colores):
    """Imagen RGBA (filas de norte a sur) -> tramo de cada píxel (0 = nada; 1 = el más bajo)."""
    pal = np.array(colores, dtype=np.int32)
    rgb = rgba[..., :3].astype(np.int32)
    d2 = ((rgb[..., None, :] - pal[None, None]) ** 2).sum(-1)
    cerca = d2.argmin(-1)
    lejos = d2.min(-1) > DISTANCIA_MAX ** 2
    hay = (rgba[..., 3] >= 128) & ~lejos
    return np.where(hay, cerca + 1, 0).astype(np.uint8), int(((rgba[..., 3] >= 128) & lejos).sum())


def aclarar(tramos):
    """Cada dos puntos (de la fila de más al sur y la columna de más al oeste), con el máximo de los 3 × 3 de
    alrededor; las filas, de sur a norte."""
    sur_norte = tramos[::-1]
    p = np.pad(sur_norte, 1)
    h, w = sur_norte.shape
    m = np.zeros_like(sur_norte)
    for di in range(3):
        for dj in range(3):
            np.maximum(m, p[di:di + h, dj:dj + w], out=m)
    return m[::2, ::2]


def tramos_seguidos(rejilla):
    """[inicio, largo, tramo, …] de los tramos seguidos de puntos con el mismo valor distinto de 0."""
    plano = rejilla.ravel().astype(np.int16)
    cambia = np.flatnonzero(np.diff(np.concatenate(([0], plano, [0]))))
    salida = []
    for a, b in zip(cambia[:-1], cambia[1:]):
        if plano[a]:
            salida += [int(a), int(b - a), int(plano[a])]
    return salida


def nubosidad(im, punto):
    """Nubosidad (%) en un punto: la media de los 3 × 3 píxeles de alrededor, cada uno a la mitad de su tramo de la
    escala (0 si es transparente, menos del 10 %; 100 en el último, del 90 % o más)."""
    tramos, colores = escala(im.tag_v2.get(GDAL_METADATA, ""))
    dx, dy = im.tag_v2[ESCALA_PIXEL][:2]
    oeste, norte = im.tag_v2[PUNTO_ATADO][3:5]
    x, y = int((punto[1] - oeste) / dx), int((norte - punto[0]) / dy)
    valor = [0] + [100 if hi is None else (lo + hi) / 2 for lo, hi in tramos]
    t, _ = clasificar(np.asarray(im)[y - 1:y + 2, x - 1:x + 2], colores)
    return round(float(np.mean([valor[k] for k in t.ravel()])))


def temperatura(im, punto):
    """Temperatura a 2 m (°C) en un punto: la media de los 3 × 3 píxeles, cada uno a la mitad de su tramo (AEMET la
    da de 2 en 2 °C). None si algún píxel no está en la escala o cae en un tramo abierto."""
    tramos, colores = escala(im.tag_v2.get(GDAL_METADATA, ""))
    dx, dy = im.tag_v2[ESCALA_PIXEL][:2]
    oeste, norte = im.tag_v2[PUNTO_ATADO][3:5]
    x, y = int((punto[1] - oeste) / dx), int((norte - punto[0]) / dy)
    t, _ = clasificar(np.asarray(im)[y - 1:y + 2, x - 1:x + 2], colores)
    v = [None if k == 0 or tramos[k - 1][1] is None else (tramos[k - 1][0] + tramos[k - 1][1]) / 2 for k in t.ravel()]
    return None if None in v else round(float(np.mean(v)), 1)


def main():
    anterior = {}
    if "--anterior" in sys.argv:
        anterior = comun.leer_json(sys.argv[sys.argv.index("--anterior") + 1], {})
    nombre = nombre_remoto()
    if nombre and nombre == anterior.get("fichero") and "nubes_hacinas" in anterior and "temp_hacinas" in anterior:
        print(f"La pasada de {anterior.get('pasada')} ({nombre}) ya estaba descargada: nada que hacer.")
        return
    datos = comun.descargar(URL, intentos=3, tiempo=180)
    print(f"Descargado {nombre or 'el paquete'}: {len(datos) / 1e6:.1f} MB")

    marcos = {"h1": {}, "h3": {}}
    tramos = colores = rejilla = None
    ignorados = 0
    nubes, temp = {}, {}
    with tarfile.open(fileobj=io.BytesIO(datos), mode="r:gz") as tar:
        for miembro in tar:
            if (n := NUBES.search(miembro.name)) and miembro.isfile():
                try:   # si falla, que no se queden sin actualizar los rayos
                    im = Image.open(io.BytesIO(tar.extractfile(miembro).read()))
                    im.load()
                    fecha = datetime.strptime(n.group(1), "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
                    nubes[int(fecha.timestamp())] = nubosidad(im, HACINAS)
                except Exception as e:   # noqa: BLE001
                    print(f"{miembro.name}: no se ha podido leer la nubosidad: {e}")
                continue
            if (n := TEMPERATURA.search(miembro.name)) and miembro.isfile():
                try:
                    im = Image.open(io.BytesIO(tar.extractfile(miembro).read()))
                    im.load()
                    fecha = datetime.strptime(n.group(1), "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
                    if (v := temperatura(im, HACINAS)) is not None:
                        temp[int(fecha.timestamp())] = v
                except Exception as e:   # noqa: BLE001
                    print(f"{miembro.name}: no se ha podido leer la temperatura: {e}")
                continue
            m = CAMPO.search(miembro.name)
            if not m or not miembro.isfile():
                continue
            fecha = datetime.strptime(m.group(1), "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
            im = Image.open(io.BytesIO(tar.extractfile(miembro).read()))
            im.load()
            if im.mode != "RGBA":
                raise RuntimeError(f"{miembro.name}: imagen {im.mode}, se esperaba RGBA")
            if tramos is None:
                tramos, colores = escala(im.tag_v2.get(GDAL_METADATA, ""))
                dx, dy = im.tag_v2[ESCALA_PIXEL][:2]
                oeste, norte = im.tag_v2[PUNTO_ATADO][3:5]
                w, h = im.size
                # Centro del píxel de más al suroeste; la rejilla aclarada va cada dos píxeles desde él.
                rejilla = {"lat0": round(norte - (h - 0.5) * dy, 4), "lon0": round(oeste + 0.5 * dx, 4),
                           "paso": round(2 * dx, 4), "filas": (h + 1) // 2, "cols": (w + 1) // 2}
                if abs(dx - dy) > 1e-6:
                    raise RuntimeError(f"píxeles no cuadrados ({dx} × {dy})")
            t, n = clasificar(np.asarray(im), colores)
            ignorados += n
            marcos["h3" if m.group(2) else "h1"][int(fecha.timestamp())] = tramos_seguidos(aclarar(t))

    if len(marcos["h1"]) < HORAS_MIN:
        sys.exit(f"Solo {len(marcos['h1'])} horas de rayos en el paquete: pasada incompleta, no se guarda.")
    horas = sorted(marcos["h1"])
    pasada = datetime.fromtimestamp(horas[0], timezone.utc) - timedelta(hours=1)   # la primera es la +1 h
    salida = {k: {"t": sorted(v), "r": [v[t] for t in sorted(v)]} for k, v in marcos.items()}
    SALIDA.mkdir(parents=True, exist_ok=True)
    cuerpo = {"pasada": comun.iso(pasada), "rejilla": rejilla, **salida}
    (SALIDA / "rayos.bin").write_bytes(gzip.compress(json.dumps(cuerpo, separators=(",", ":")).encode(), 9, mtime=0))
    con = {k: sum(1 for r in v["r"] if r) for k, v in salida.items()}
    maximo = max((max(r[2::3]) for v in salida.values() for r in v["r"] if r), default=0)
    indice = {
        "fuente": "© AEMET, HARMONIE-AROME (descargas eléctricas)",
        "generado": comun.iso(comun.ahora_utc()),
        "pasada": comun.iso(pasada), "inicio": int(pasada.timestamp()), "fichero": nombre,
        "horas": len(horas), "h3": len(salida["h3"]["t"]), "con_rayos": con, "tramo_max": maximo,
        "unidad": "rayos/km²", "tramos": tramos, "colores": ["#%02x%02x%02x" % c for c in colores],
        "rejilla": rejilla,
        "nubes_hacinas": {"t": sorted(nubes), "v": [nubes[t] for t in sorted(nubes)]},
        "temp_hacinas": {"t": sorted(temp), "v": [temp[t] for t in sorted(temp)]},
    }
    # La pasada de antes (si de verdad es otra), para comparar las dos
    otra = anterior if anterior.get("pasada") != indice["pasada"] else (anterior.get("nubes_hacinas") or {}).get("antes")
    previa = otra.get("nubes_hacinas", otra) if otra else None
    if previa and previa.get("t"):
        indice["nubes_hacinas"]["antes"] = {"t": previa["t"], "v": previa["v"]}
    comun.escribir_json(SALIDA / "indice.json", indice)
    print(f"HARMONIE-AROME {comun.iso(pasada)}: {len(horas)} h y {len(salida['h3']['t'])} periodos de 3 h; con rayos "
          f"{con['h1']} h y {con['h3']} periodos (tramo máximo {maximo}); "
          f"{(SALIDA / 'rayos.bin').stat().st_size / 1e3:.0f} kB" + (f"; {ignorados} píxeles de color raro" if ignorados else ""))


if __name__ == "__main__":
    main()
