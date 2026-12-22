# AEMET para el visor meteorológico

Descarga cada 10 minutos los últimos datos de las estaciones automáticas de AEMET y los deja en la rama
[`datos`](../../tree/datos):

- `datos/redes/aemet.json`: el último dato de cada estación (temperatura, máxima y mínima del día, lluvia
  de la última hora, del día, de 24 h y de 7 días, viento y racha).
- `datos/series/aemet.json`: las últimas 48 h de cada estación.
- `datos/rayos.json` (en la rama [`rayos`](../../tree/rayos), con los del satélite): los rayos de las últimas 24 h, por horas (AEMET publica una imagen georreferenciada por
  hora, con un punto por descarga; aquí se convierten en coordenadas, con una precisión de unos 2 km).

**Fuente: © AEMET** (Agencia Estatal de Meteorología), «Hoy y últimos días» →
[descarga de datos georreferenciados](https://www.aemet.es/es/eltiempo/observacion/ultimosdatos).
Rayos: [AEMET](https://www.aemet.es/es/eltiempo/observacion/rayos).
Su [nota legal](https://www.aemet.es/es/nota_legal) permite reutilizar la información citando a AEMET.
Los datos son los de AEMET sin validar, tal como los publica; aquí solo se reordenan.

## Carreteras de la Junta de Castilla y León

En la misma descarga de cada 10 minutos, las estaciones meteorológicas de carreteras de la Junta (silos de sal
y sensores de hielo a pie de carretera, un registro cada 10 minutos): `datos/redes/carreteras.json`,
`datos/series/carreteras.json` y las lecturas de los últimos 8 días en `datos/historial/carreteras_jcyl.json`
(ver `scripts/descargar_carreteras_jcyl.py`). Las coordenadas salen del listado oficial de estaciones
(`config/carreteras_jcyl_estaciones.csv`).

**Fuente: © Junta de Castilla y León**, Datos Abiertos —
[API de consulta de estaciones meteorológicas en carreteras](https://datosabiertos.jcyl.es/web/jcyl/set/es/ciencia-tecnologia/cosultas-estaciones-meteorologicas-carreteras/1285325194636),
con licencia [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.es). Datos sin validar, tal como los
publica la Junta; aquí solo se reordenan y se calculan la máxima, la mínima y las lluvias acumuladas.

## Ensemble de AROME (PE-AROME)

Dos veces al día baja una pasada del ensemble de AROME de Météo-France (25 miembros, 2,5 km, unas 48 h): la de
las 21 UTC (en el visor hacia las 8 de la mañana) y la de las 09 UTC (hacia las 8 de la tarde). Météo-France saca
también las de 03 y 15 UTC, pero ahora deja pasar tan pocas peticiones que cada pasada tarda unas 5 h y no caben
las cuatro. La deja en la rama [`pearome`](../../tree/pearome): temperatura a 2 m, precipitación y nieve cada
6 h y de cada miembro, en una rejilla de 0,1° sobre Castilla y León (`datos/pearome/`, ver
`scripts/descargar_pearome.py`).

**Fuente: Météo-France**, API «Modèle AROME Prévision d'Ensemble» del
[portal de APIs de Météo-France](https://portail-api.meteofrance.fr), con
[Licence Ouverte Etalab 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf).
Aquí solo se recortan, se pasan a °C, mm y cm y se reordenan; los valores son los del modelo.

## Rayos previstos (HARMONIE-AROME de AEMET)

Cada hora mira si AEMET ha sacado una pasada nueva de su HARMONIE-AROME (Península y Baleares, 2,5 km, 48 h;
pasadas de las 00, 06, 12 y 18 UTC) y, si la hay, deja en la rama [`hrayos`](../../tree/hrayos) los rayos
previstos (rayos/km² en cada hora y en cada periodo de 3 h, en los 11 tramos de color de AEMET) en una rejilla
de 0,05° (`datos/hrayos/`, ver `scripts/descargar_harmonie_rayos.py`).

**Fuente: © AEMET**, [modelo HARMONIE-AROME](https://www.aemet.es/es/eltiempo/prediccion/modelosnumericos/harmonie_arome)
→ descarga de datos georreferenciados (conjunto «Datos del modelo HARMONIE-AROME» de
[datos.gob.es](https://datos.gob.es/es/catalogo/e05068001-datos-del-modelo-harmonie-arome), CC BY 4.0).
Aquí solo se pasan los colores a su tramo y se aclara la rejilla; los valores son los del modelo.

Proyecto personal sin ánimo de lucro.
