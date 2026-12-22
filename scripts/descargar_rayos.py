"""Descarga los rayos de las últimas 24 horas de AEMET y los convierte en puntos.

Fuente: aemet.es, «Rayos» → «Descarga de datos georreferenciados»
(https://www.aemet.es/es/eltiempo/observacion/rayos). Nota legal de AEMET: reutilización permitida
citando a AEMET. Los propios ficheros dicen: «Autorizado el uso de la información y su reproducción
citando a AEMET como autora de la misma».

AEMET da una imagen GeoTIFF por hora (proyección lat/lon) con un punto por descarga: rojo las
positivas y azul las negativas. Aquí se leen esos puntos y se guardan sus coordenadas
(precisión de unos 2 km, la de la imagen). Cuando hay muchos rayos juntos, los puntos se solapan
y se guarda una muestra de la mancha.

Necesita Pillow (pip install pillow).
Uso:  python3 scripts/descargar_rayos.py
"""
import io
import re
import tarfile
from datetime import datetime, timezone

from PIL import Image, ImageChops

import comun

PAGINA = "https://www.aemet.es/es/eltiempo/observacion/rayos"
BASE = "https://www.aemet.es"
# Capas con toda la zona: Península y Baleares (PNBL) y Canarias (CANR).
CAPAS = {"PB": "PNBL", "CN": "CANR"}
MALLA = 5  # en manchas grandes, un punto cada 5 píxeles (~10 km)


def georreferencia(img):
    """Origen y tamaño de píxel desde las etiquetas GeoTIFF (ModelPixelScale y ModelTiepoint)."""
    escala = img.tag_v2.get(33550)
    punto = img.tag_v2.get(33922)
    if not escala or not punto:
        raise ValueError("La imagen no trae georreferencia")
    return punto[3], punto[4], escala[0], escala[1]  # lon0, lat0, dx, dy


def umbral(banda, condicion):
    """Banda en blanco (255) donde se cumple la condición y en negro (0) donde no."""
    return banda.point([255 if condicion(v) else 0 for v in range(256)])


def marcas(img):
    """{(x, y): polaridad} de los píxeles pintados: rojo, positiva (1); azul, negativa (-1).
    Se hace con operaciones de Pillow sobre la imagen entera, no píxel a píxel en Python (que en la
    máquina de GitHub tardaba más de 10 s con las 48 imágenes)."""
    r, g, b, a = img.convert("RGBA").split()
    base = ImageChops.multiply(umbral(a, lambda v: v >= 128), umbral(g, lambda v: v < 110))
    marca = {}
    for pol, alto, bajo in ((1, r, b), (-1, b, r)):
        m = ImageChops.multiply(base, ImageChops.multiply(umbral(alto, lambda v: v > 150), umbral(bajo, lambda v: v < 110)))
        if not m.getbbox():   # ningún rayo de esta polaridad
            continue
        datos, ancho = m.tobytes(), m.size[0]
        i = datos.find(255)
        while i >= 0:
            marca[(i % ancho, i // ancho)] = pol
            i = datos.find(255, i + 1)
    return marca


def puntos_de(img):
    lon0, lat0, dx, dy = georreferencia(img)
    marca = marcas(img)

    salida = []
    vistos = set()
    for inicio, pol in marca.items():
        if inicio in vistos:
            continue
        # Mancha de píxeles contiguos de la misma polaridad.
        pila, mancha = [inicio], []
        vistos.add(inicio)
        while pila:
            x, y = pila.pop()
            mancha.append((x, y))
            for v in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                if v not in vistos and marca.get(v) == pol:
                    vistos.add(v)
                    pila.append(v)
        if len(mancha) <= 40:   # un punto aislado (o dos pegados)
            cx = sum(p[0] for p in mancha) / len(mancha)
            cy = sum(p[1] for p in mancha) / len(mancha)
            elegidos = [(cx, cy)]
        else:
            elegidos = [(x, y) for x, y in mancha if x % MALLA == 0 and y % MALLA == 0]
        for x, y in elegidos:
            salida.append([round(lat0 - (y + 0.5) * dy, 3), round(lon0 + (x + 0.5) * dx, 3), pol])
    return salida


def main():
    pagina = comun.texto(comun.descargar_fresca(PAGINA))
    enlace = re.search(r'/es/geojson/download/rayos/descargar_rayos_\d+\.tar\.gz', pagina)
    if not enlace:
        raise SystemExit("No se encontró el enlace de descarga de rayos en la página de AEMET.")
    datos = comun.descargar(BASE + enlace.group(0))

    horas = {}  # inicio de la hora (UTC) -> lista de puntos
    with tarfile.open(fileobj=io.BytesIO(datos), mode="r:gz") as tar:
        for m in tar.getmembers():
            nombre = m.name.rsplit("/", 1)[-1]
            # down_rayos_PB_PNBL_2026120712+0100_1796644872.geotiff
            r = re.match(r"down_rayos_(PB|CN)_([A-Z]+)_(\d{10})([+-]\d{4})_\d+\.geotiff$", nombre)
            if not m.isfile() or not r or CAPAS[r.group(1)] != r.group(2):
                continue
            # La fecha del nombre es el comienzo de la hora, en la hora del ámbito (+0100 o +0000).
            inicio = datetime.strptime(r.group(3) + r.group(4), "%Y%m%d%H%z").astimezone(timezone.utc)
            img = Image.open(io.BytesIO(tar.extractfile(m).read()))
            horas.setdefault(comun.iso(inicio), []).extend(puntos_de(img))

    lista = [{"inicio": h, "rayos": horas[h]} for h in sorted(horas)]
    comun.escribir_json(comun.DATOS / "rayos.json", {
        "fuente": "AEMET", "generado": comun.iso(comun.ahora_utc()), "paso_min": 60,
        "nota": "Cada punto es una descarga (o una muestra de una zona con muchas). Polaridad: 1 positiva, -1 negativa.",
        "bloques": lista,
    })
    total = sum(len(h["rayos"]) for h in lista)
    print(f"Rayos: {len(lista)} horas, {total} puntos")


if __name__ == "__main__":
    main()
