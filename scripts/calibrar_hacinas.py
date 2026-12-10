"""Tablas de corrección de mínimas y máximas de Hacinas por tipo de noche / de día, para el AROME HD y el europeo (ECMWF IFS).
Nubes y viento: del europeo determinista (el AROME HD no los archiva). Mínima: nubes y viento de 0 a 8 h; máxima: de 11 a 17 h.
Corrección = mediana de (real − previsto) en esa época y tipo. Noches cubiertas: 0 (el dato del modelo). Máximas: siempre.
Comprueba (aprende con 2024-25 y mira 2026) y luego hace la tabla con todos los días.
Uso: python3 -I scripts/calibrar_hacinas.py <carpeta> config/correccion_hacinas.json
En <carpeta>:
  obs.tsv     mínimas y máximas reales de la estación (fecha, tmin, tmax), sacadas de la base de datos de Meteohacinas
              (datos_diarios_s); no están en este repositorio
  hdAAAA.json previous-runs-api.open-meteo.com, modelo meteofrance_arome_france_hd, hourly=temperature_2m_previous_day1,
              timezone=Europe/Madrid, un fichero por año
  aAAAA.json  lo mismo con models=ecmwf_ifs025 y hourly=temperature_2m_previous_day1,cloud_cover_previous_day1,
              wind_speed_10m_previous_day1 (también vale una petición con más modelos: se coge la columna de ecmwf_ifs025)
Conviene rehacerla de vez en cuando (cada invierno, por ejemplo): con más días, las casillas con pocos casos mejoran."""
import json, csv, sys, statistics as st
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
for a in ('a2024', 'a2025', 'a2026'):
    h = json.load(open(f'{S}/{a}.json'))['hourly']
    for i, t in enumerate(h['time']):
        f, hr = t[:10], int(t[11:13])
        v = col(h, 'temperature_2m_previous_day1')[i]
        if v is not None: temp['ecmwf'][f].append(v)
        per = 'noche' if hr <= 8 else ('dia' if 11 <= hr <= 17 else None)
        if not per: continue
        c, w = col(h, 'cloud_cover_previous_day1')[i], col(h, 'wind_speed_10m_previous_day1')[i]
        if c is not None: nub[f][per].append(c)
        if w is not None: vto[f][per].append(w)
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
                          pre=min(v) if var == 'min' else max(v), obs=obs[f][0 if var == 'min' else 1]))
    return D
def tabla(D):
    T = {}
    for var in ('min', 'max'):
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
    return T
def corr(T, d): return d['pre'] + T[d['var']][d['ep']][f"{d['ci']}|{d['ai']}"]
def est(xs, g):
    e = [g(d) - d['obs'] for d in xs]
    return f"sesgo {st.mean(e):+4.1f} error {st.mean(map(abs, e)):3.1f} fallos≥3 {100*sum(abs(x) >= 3 for x in e)/len(e):3.0f}%"
out = {'nota': 'Corrección (°C) que se suma a la mínima/máxima del modelo según época, cielo y viento previstos (nubes y viento del ECMWF IFS). '
               'Mínima: nubes y viento de 0 a 8 h, calma < 7 km/h. Máxima: de 11 a 17 h, calma < 12 km/h. Despejado < 25 % de nubes, cubierto ≥ 70 %. '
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
