"""Corrección de mínimas y máximas de Hacinas, para el AROME HD y el europeo (ECMWF IFS).
Nubes y viento: del europeo determinista (el AROME HD no los archiva). Mínima: nubes y viento de 0 a 8 h; máxima: de 11 a 17 h.
Mínima: tabla por tipo de noche, la mediana de (real − previsto) en esa época y tipo. Noches cubiertas: 0 (el dato del modelo).
Máxima: gradual (12/12/2026; antes, también una tabla, con un solo escalón de viento en 12 km/h y sin dirección). Recta por
mínimos cuadrados: lo de la época, menos cuantas más nubes y cuanto más viento (hasta 25 km/h), y algo menos si es del sur.
En invierno, nubes y viento llevan además su propio peso (invierno_nubes, invierno_viento): con sol y en calma se dispara más.
Nunca baja de 0. Con mucho viento no se anula: del norte y del oeste el modelo se sigue quedando corto 1 °C o más.
Comprueba (aprende con 2024-25 y mira 2026) y luego hace la tabla con todos los días.
Uso: python3 -I scripts/calibrar_hacinas.py <carpeta> config/correccion_hacinas.json
En <carpeta>:
  obs.tsv     mínimas y máximas reales de la estación (fecha, tmin, tmax), sacadas de la base de datos de Meteohacinas
              (datos_diarios_s); no están en este repositorio
  hdAAAA.json previous-runs-api.open-meteo.com, modelo meteofrance_arome_france_hd, hourly=temperature_2m_previous_day1,
              timezone=Europe/Madrid, un fichero por año
  aAAAA.json  lo mismo con models=ecmwf_ifs025 y hourly=temperature_2m_previous_day1,cloud_cover_previous_day1,
              wind_speed_10m_previous_day1 (también vale una petición con más modelos: se coge la columna de ecmwf_ifs025)
  capAAAA.json  historical-forecast-api.open-meteo.com, models=ecmwf_ifs025, hourly=cloud_cover_low,cloud_cover_mid (las capas no
              están en la previsión de la víspera): de noche, las nubes son solo las bajas y las medias (14/12/2026)
  dirAAAA.json  lo mismo con hourly=wind_direction_10m_previous_day1,wind_speed_10m_previous_day1 (para la dirección del viento)
Conviene rehacerla de vez en cuando (cada invierno, por ejemplo): con más días, las casillas con pocos casos mejoran."""
import json, csv, math, sys, statistics as st
from collections import defaultdict
S, SAL = sys.argv[1], sys.argv[2]
obs = {}
for r in csv.DictReader(open(f'{S}/obs.tsv'), delimiter='\t'):
    try: obs[r['fecha']] = (float(r['tmin']), float(r['tmax']))
    except: pass
def col(h, k):   # con un solo modelo, Open-Meteo no añade el sufijo del modelo
    return h.get(k + '_ecmwf_ifs025') or h[k]
temp = {'arome_hd': defaultdict(list), 'ecmwf': defaultdict(list)}
nub = defaultdict(lambda: defaultdict(list)); vto = defaultdict(lambda: defaultdict(list))
for a in ('hd2024', 'hd2025', 'hd2026'):
    h = json.load(open(f'{S}/{a}.json'))['hourly']
    for i, t in enumerate(h['time']):
        if h['temperature_2m_previous_day1'][i] is not None: temp['arome_hd'][t[:10]].append(h['temperature_2m_previous_day1'][i])
cap = {}   # nubes bajas y medias juntas (capas que se solapan al azar), para la noche: las altas no abrigan
for a in ('cap2024', 'cap2025', 'cap2026'):
    h = json.load(open(f'{S}/{a}.json'))['hourly']
    for t, b, m in zip(h['time'], h['cloud_cover_low'], h['cloud_cover_mid']):
        if b is not None and m is not None: cap[t] = 100 - (100 - b) * (100 - m) / 100
for a in ('a2024', 'a2025', 'a2026'):
    h = json.load(open(f'{S}/{a}.json'))['hourly']
    for i, t in enumerate(h['time']):
        f, hr = t[:10], int(t[11:13])
        v = col(h, 'temperature_2m_previous_day1')[i]
        if v is not None: temp['ecmwf'][f].append(v)
        per = 'noche' if hr <= 8 else ('dia' if 11 <= hr <= 17 else None)
        if not per: continue
        c, w = col(h, 'cloud_cover_previous_day1')[i], col(h, 'wind_speed_10m_previous_day1')[i]
        if per == 'noche': c = cap.get(t, c)
        if c is not None: nub[f][per].append(c)
        if w is not None: vto[f][per].append(w)
uv = defaultdict(list)   # viento previsto de 11 a 17 h, en componentes, para la dirección media
for a in ('dir2024', 'dir2025', 'dir2026'):
    h = json.load(open(f'{S}/{a}.json'))['hourly']
    for i, t in enumerate(h['time']):
        g, w = col(h, 'wind_direction_10m_previous_day1')[i], col(h, 'wind_speed_10m_previous_day1')[i]
        if 11 <= int(t[11:13]) <= 17 and g is not None and w is not None:
            uv[t[:10]].append((w * math.sin(math.radians(g)), w * math.cos(math.radians(g))))
def sur(f):   # 1 del sur, 0 del este o del oeste (y del norte)
    if not uv[f]: return 0
    x, y = st.mean(a for a, b in uv[f]), st.mean(b for a, b in uv[f])
    return max(0, -y / math.hypot(x, y)) if x or y else 0
EPOCA = {12: 'invierno', 1: 'invierno', 2: 'invierno', 3: 'primavera', 4: 'primavera', 5: 'primavera', 6: 'verano', 7: 'verano', 8: 'verano'}
def cielo(c): return 'despejado' if c < 25 else ('cubierto' if c >= 70 else 'nubes')
def aire(w, var): return 'calma' if w < (7 if var == 'min' else 12) else 'viento'
EP = ['invierno', 'primavera', 'verano', 'otoño']; CI = ['despejado', 'nubes', 'cubierto']; AI = ['calma', 'viento']
def filas(mod):
    D = []
    for f, v in temp[mod].items():
        if len(v) != 24 or f not in obs: continue
        for var, p in (('min', 'noche'), ('max', 'dia')):
            if not (nub[f][p] and vto[f][p]): continue
            D.append(dict(f=f, var=var, ep=EPOCA.get(int(f[5:7]), 'otoño'), ci=cielo(st.mean(nub[f][p])), ai=aire(st.mean(vto[f][p]), var),
                          nub=st.mean(nub[f][p]), vto=st.mean(vto[f][p]), sur=sur(f),
                          pre=min(v) if var == 'min' else max(v), obs=obs[f][0 if var == 'min' else 1]))
    return D
def tabla(D):
    T = {}
    for var in ('min',):
        T[var] = {}
        for e in EP:
            T[var][e] = {}
            for c in CI:
                for a in AI:
                    x = [d['obs'] - d['pre'] for d in D if d['var'] == var and d['ep'] == e and d['ci'] == c and d['ai'] == a]
                    T[var][e][f'{c}|{a}'] = 0.0 if (var == 'min' and c == 'cubierto') else (round(st.median(x), 1) if len(x) >= 6 else None)
                    T[var][e][f'{c}|{a}|n'] = len(x)
            for c in CI:   # huecos (pocos días): el otro viento del mismo cielo; si tampoco, 0
                for a in AI:
                    if T[var][e][f'{c}|{a}'] is None:
                        o = T[var][e][f"{c}|{'viento' if a == 'calma' else 'calma'}"]
                        T[var][e][f'{c}|{a}'] = o if o is not None else 0.0
    T['max'] = recta([d for d in D if d['var'] == 'max'])
    return T
CLAVES = EP + ['nubes', 'viento', 'viento_sur', 'invierno_nubes', 'invierno_viento']
def rasgos(d):   # nubes: de 0 a 1; viento: por cada 10 km/h, hasta 25
    w, inv = min(d['vto'], 25) / 10, float(d['ep'] == 'invierno')
    return [float(d['ep'] == e) for e in EP] + [d['nub'] / 100, w, w * d['sur'], inv * d['nub'] / 100, inv * w]
def recta(D):   # mínimos cuadrados (Gauss-Jordan)
    X, Y, n = [rasgos(d) for d in D], [d['obs'] - d['pre'] for d in D], len(CLAVES)
    A = [[sum(r[i] * r[j] for r in X) for j in range(n)] + [sum(r[i] * y for r, y in zip(X, Y))] for i in range(n)]
    for i in range(n):
        p = max(range(i, n), key=lambda k: abs(A[k][i])); A[i], A[p] = A[p], A[i]
        for k in range(n):
            if k != i:
                q = A[k][i] / A[i][i]; A[k] = [a - q * b for a, b in zip(A[k], A[i])]
    return {c: round(A[i][n] / A[i][i], 3) for i, c in enumerate(CLAVES)}
def corr(T, d):
    if d['var'] == 'max': return d['pre'] + max(0, sum(T['max'][c] * x for c, x in zip(CLAVES, rasgos(d))))
    return d['pre'] + T['min'][d['ep']][f"{d['ci']}|{d['ai']}"]
def est(xs, g):
    e = [g(d) - d['obs'] for d in xs]
    return f"sesgo {st.mean(e):+4.1f} error {st.mean(map(abs, e)):3.1f} fallos≥3 {100*sum(abs(x) >= 3 for x in e)/len(e):3.0f}%"
out = {'nota': 'Corrección (°C) que se suma a la mínima/máxima del modelo según época, cielo y viento previstos (nubes y viento del ECMWF IFS). '
               'Mínima: nubes (solo bajas y medias) y viento de 0 a 8 h, calma < 7 km/h; despejado < 25 % de nubes, cubierto ≥ 70 %. '
               'Máxima, de 11 a 17 h: lo de la época + nubes × (0 a 1) + viento × (km/h ÷ 10, hasta 2,5) + viento_sur × lo mismo × (1 del sur, 0 del este o el oeste); en invierno se suman invierno_nubes a nubes e invierno_viento a viento; nunca menos de 0. '
               'Hecha con los datos de la estación de Hacinas y las previsiones del día antes archivadas en Open-Meteo.'}
for mod in ('arome_hd', 'ecmwf'):
    D = filas(mod)
    ent = [d for d in D if d['f'] < '2026-01-01']; pru = [d for d in D if d['f'] >= '2026-01-01']
    T = tabla(ent)
    for var in ('min', 'max'):
        xs = [d for d in pru if d['var'] == var]
        print(f"{mod:9s} {var}  2026 tal cual: {est(xs, lambda d: d['pre'])}   corregido: {est(xs, lambda d: corr(T, d))}")
    Tt = tabla(D)
    out[mod] = Tt
    out[mod + '_dias'] = len({d['f'] for d in D})
out['desde'] = min(min(temp[m]) for m in temp); out['hasta'] = max(obs)
json.dump(out, open(SAL, 'w'), ensure_ascii=False, indent=1)
print('Tabla guardada:', SAL)
