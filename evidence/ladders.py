# Find Polymarket numeric ladder events (mutually exclusive brackets) and fetch every trade per bracket.
# Usage: python -I ladders.py <outdir>
import json, re, sys, time, gzip, urllib.request, os
OUT = sys.argv[1]
def get(url, tries=4):
    for k in range(tries):
        try:
            req = urllib.request.Request(url, headers={'Accept-Encoding': 'gzip', 'User-Agent': 'research-client'})
            with urllib.request.urlopen(req, timeout=40) as r:
                b = r.read()
                if r.headers.get('Content-Encoding') == 'gzip': b = gzip.decompress(b)
                return json.loads(b)
        except Exception as e:
            time.sleep(1.5 * (k + 1)); err = e
    raise err
NUM = re.compile(r'[-+]?\$?\d[\d,]*\.?\d*')
def lo_of(t):
    t = t.replace(',', '').replace('$', '').replace('\u2212', '-')
    m = re.findall(r'\d+\.?\d*', t)
    if not m: return None
    v = float(m[0])
    if re.match(r'^\s*(<|less|under|below|fewer)', t, re.I): v -= 1e-6
    return v
def is_ladder(e):
    ms = e.get('markets') or []
    if len(ms) < 6 or not e.get('negRisk'): return False
    titles = [m.get('groupItemTitle') or '' for m in ms]
    numeric = sum(1 for t in titles if re.search(r'\d', t))
    rangey = sum(1 for t in titles if re.search(r'\d\s*[-\u2013]\s*\$?\d|<|>|\+|or more|or less|or above|or below|under|over', t, re.I))
    if numeric < 0.8 * len(ms) or rangey < 2: return False
    bad = re.search(r'\b(win|winner|champion|nominee|election|seats?|mvp|who will)\b', e.get('title', ''), re.I)
    return not bad
events = []
seen = set()
for closed in ('true', 'false'):
    for off in range(0, 1500, 100):
        try:
            page = get(f'https://gamma-api.polymarket.com/events?closed={closed}&order=volume&ascending=false&limit=100&offset={off}&start_date_min=2026-01-01T00:00:00Z')
        except Exception as ex:
            print('page fail', closed, off, ex); break
        if not page: break
        for e in page:
            if e['id'] in seen: continue
            seen.add(e['id'])
            if is_ladder(e): events.append(e)
    print('scanned closed=', closed, 'ladders so far', len(events), flush=True)
json.dump([{'id': e['id'], 'title': e['title'], 'slug': e['slug'], 'closed': e.get('closed'), 'volume': e.get('volume'), 'n': len(e['markets']),
            'markets': [{'cid': m['conditionId'], 'gt': m.get('groupItemTitle'), 'lo': lo_of(m.get('groupItemTitle') or ''), 'vol': m.get('volumeNum'),
                         'outcomePrices': m.get('outcomePrices'), 'tokens': m.get('clobTokenIds'), 'id': m.get('id')} for m in e['markets']]}
           for e in events], open(os.path.join(OUT, 'ladder_events.json'), 'w'))
print('ladder events:', len(events))
