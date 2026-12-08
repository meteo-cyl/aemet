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

Proyecto personal sin ánimo de lucro.
