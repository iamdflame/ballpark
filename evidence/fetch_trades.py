# Fetch all trades for every bracket of selected ladder events (data-api v2, cursor pages of 500).
# Usage: python -I fetch_trades.py <events.json> <outdir> <maxpages>
import json, sys, os, time, gzip, urllib.request, concurrent.futures as cf
EV, OUT, MAXP = sys.argv[1], sys.argv[2], int(sys.argv[3])
def get(url):
    for k in range(5):
        try:
            req = urllib.request.Request(url, headers={'Accept-Encoding': 'gzip', 'User-Agent': 'research-client'})
            with urllib.request.urlopen(req, timeout=40) as r:
                b = r.read()
                if r.headers.get('Content-Encoding') == 'gzip': b = gzip.decompress(b)
                return json.loads(b)
        except Exception as e:
            err = e; time.sleep(2 * (k + 1))
    raise err
def market_trades(cid):
    rows, cur, pages = [], None, 0
    while pages < MAXP:
        url = f'https://data-api.polymarket.com/v2/trades?condition={cid}&limit=500' + (f'&cursor={cur}' if cur else '')
        d = get(url); pages += 1
        data = d.get('data') or []
        rows += [{'w': t['proxy_wallet'], 's': t['side'], 'o': t['outcome'], 'q': t['size'], 'p': t['price'], 't': t['timestamp']} for t in data]
        cur = (d.get('pagination') or {}).get('next_cursor')
        if not data or not cur: return rows, False
    return rows, True
evs = json.load(open(EV))
for e in evs:
    fn = os.path.join(OUT, f"t_{e['id']}.json")
    if os.path.exists(fn): continue
    res = {}
    with cf.ThreadPoolExecutor(6) as ex:
        futs = {ex.submit(market_trades, m['cid']): m for m in e['markets']}
        for f in cf.as_completed(futs):
            m = futs[f]
            try: rows, capped = f.result()
            except Exception as ex2: rows, capped = None, str(ex2)
            res[m['cid']] = {'gt': m['gt'], 'lo': m['lo'], 'capped': capped, 'rows': rows}
    json.dump({'id': e['id'], 'title': e['title'], 'markets': res}, open(fn, 'w'))
    n = sum(len(v['rows'] or []) for v in res.values()); c = sum(1 for v in res.values() if v['capped'])
    print(e['id'], e['title'][:60].encode('ascii', 'replace').decode(), 'trades', n, 'capped', c, flush=True)
