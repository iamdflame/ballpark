# Cost of buying a range by hand on Polymarket's live order books: for each open numeric ladder event,
# walk the YES asks of 2-4 adjacent brackets around the mode for a $100 range, versus the same range at mid.
import json, sys, time, gzip, urllib.request
def get(url):
    for k in range(4):
        try:
            req = urllib.request.Request(url, headers={'Accept-Encoding': 'gzip', 'User-Agent': 'research-client'})
            with urllib.request.urlopen(req, timeout=30) as r:
                b = r.read()
                if r.headers.get('Content-Encoding') == 'gzip': b = gzip.decompress(b)
                return json.loads(b)
        except Exception as e:
            err = e; time.sleep(1.5 * (k + 1))
    raise err
E = [e for e in json.load(open('data/ladder_events.json')) if not e['closed']]
E.sort(key=lambda e: -float(e['volume'] or 0))
out = []
for e in E[:12]:
    ms = sorted([m for m in e['markets'] if m['lo'] is not None], key=lambda m: m['lo'])
    bk = []
    for m in ms:
        toks = json.loads(m['tokens']) if isinstance(m['tokens'], str) else m['tokens']
        try: b = get(f'https://clob.polymarket.com/book?token_id={toks[0]}')
        except Exception: b = {}
        asks = sorted((float(a['price']), float(a['size'])) for a in b.get('asks', []))
        bids = sorted(((float(a['price']), float(a['size'])) for a in b.get('bids', [])), reverse=True)
        mid = (asks[0][0] + bids[0][0]) / 2 if asks and bids else None
        bk.append((m['gt'], mid, asks))
    mids = [x[1] or 0 for x in bk]
    if not any(mids): continue
    mode = max(range(len(mids)), key=lambda i: mids[i])
    for width in (2, 3, 4):
        lo = max(0, min(mode - width // 2, len(bk) - width)); rng = bk[lo:lo + width]
        if any(r[1] is None or not r[2] for r in rng): continue
        pm = sum(r[1] for r in rng)
        # buy $100 split across brackets in proportion to mid (same payout whichever bracket wins), walking asks
        spent = 0.0; shares_target = 100.0 / pm; ok = True
        for gt, mid, asks in rng:
            need = shares_target
            for p, s in asks:
                take = min(need, s); spent += take * p; need -= take
                if need <= 1e-9: break
            if need > 1e-9: ok = False
        if ok:
            out.append({'event': e['title'], 'width': width, 'range': [r[0] for r in rng], 'mid_cost': 100.0, 'book_cost': round(spent, 2), 'extra_pct': round(spent - 100.0, 2)})
            print(f"{e['title'][:48]:48s} w={width} {'/'.join(r[0] for r in rng)[:40]:40s} $100 at mid costs ${spent:7.2f} on the books (+{spent-100:.2f}%)".encode('ascii', 'replace').decode())
json.dump(out, open('books.json', 'w'), indent=1)
ex = [o['extra_pct'] for o in out]
if ex: print('ranges', len(ex), 'median extra cost %.2f%%' % sorted(ex)[len(ex) // 2], 'mean %.2f%%' % (sum(ex) / len(ex)))
