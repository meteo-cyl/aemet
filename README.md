# AEMET para el visor meteorológico

Descarga cada 10 minutos los últimos datos de las estaciones automáticas de AEMET y los deja en la rama
[`datos`](../../tree/datos):

- `datos/redes/aemet.json`: el último dato de cada estación (temperatura, máxima y mínima del día, lluvia
  de la última hora, del día, de 24 h y de 7 días, viento y racha).
- `datos/series/aemet.json`: las últimas 48 h de cada estación.
- `datos/rayos.json`: los rayos de las últimas 24 h, por horas (AEMET publica una imagen georreferenciada por
  hora, con un punto por descarga; aquí se convierten en coordenadas, con una precisión de unos 2 km).

**Fuente: © AEMET** (Agencia Estatal de Meteorología), «Hoy y últimos días» →
[descarga de datos georreferenciados](https://www.aemet.es/es/eltiempo/observacion/ultimosdatos).
Rayos: [AEMET](https://www.aemet.es/es/eltiempo/observacion/rayos).
Su [nota legal](https://www.aemet.es/es/nota_legal) permite reutilizar la información citando a AEMET.
Los datos son los de AEMET sin validar, tal como los publica; aquí solo se reordenan.

## Ensemble de AROME (PE-AROME)

Cada hora mira si Météo-France ha sacado una pasada nueva del ensemble de AROME (25 miembros, 2,5 km, unas
48 h; pasadas de las 03, 09, 15 y 21 UTC) y, si la hay, la deja en la rama [`pearome`](../../tree/pearome):
temperatura a 2 m, precipitación y nieve de cada hora y cada miembro, en una rejilla de 0,1° sobre Castilla
y León (`datos/pearome/`, ver `scripts/descargar_pearome.py`).

**Fuente: Météo-France**, API «Modèle AROME Prévision d'Ensemble» del
[portal de APIs de Météo-France](https://portail-api.meteofrance.fr), con
[Licence Ouverte Etalab 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf).
Aquí solo se recortan, se pasan a °C, mm y cm y se reordenan; los valores son los del modelo.

Proyecto personal sin ánimo de lucro.
