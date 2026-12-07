# Can a range pool live on real range demand?  Replays every range traders actually built by hand
# (YES buys of 2+ adjacent brackets within WIN seconds, closed events only) against a pool that sells the
# same range at the ladder's fair price (last trade prices normalised to sum 1, as of the episode start,
# optionally LAG seconds stale) plus a fee.  Pool P&L = premium - payout.  Also: the same for single-bracket buys.
import json, glob, sys, os, bisect, collections
D, WIN, FEE, LAG = sys.argv[1], int(sys.argv[2]), float(sys.argv[3]), int(sys.argv[4])
LE = {e['id']: e for e in json.load(open(os.path.join(D, 'ladder_events.json')))}
res = collections.Counter(); per = []
for fn in sorted(glob.glob(os.path.join(D, 't_*.json'))):
    ev = json.load(open(fn)); le = LE.get(ev['id'])
    if not le or not le['closed']: continue
    ms = sorted(((v['lo'] if v['lo'] is not None else 1e18), cid) for cid, v in ev['markets'].items())
    idx = {cid: i for i, (_, cid) in enumerate(ms)}
    win = None
    for m in le['markets']:
        op = json.loads(m['outcomePrices']) if isinstance(m['outcomePrices'], str) else m['outcomePrices']
        if op and float(op[0]) > 0.99: win = idx.get(m['cid'])
    if win is None: continue
    # price paths: per bracket sorted (t, yes_price) from every trade (NO trades give 1-p)
    paths = []
    for _, cid in ms:
        pts = sorted((t['t'], t['p'] if t['o'] == 'Yes' else 1 - t['p']) for t in (ev['markets'][cid]['rows'] or []))
        paths.append(([p[0] for p in pts], [p[1] for p in pts]))
    def fair(ts):
        px = []
        for T, P in paths:
            k = bisect.bisect_right(T, ts) - 1
            px.append(P[k] if k >= 0 else 0.0)
        s = sum(px)
        return [x / s for x in px] if s > 0 else None
    buys = collections.defaultdict(list)
    for cid, v in ev['markets'].items():
        for t in (v['rows'] or []):
            if t['s'] == 'BUY' and t['o'] == 'Yes': buys[t['w']].append((t['t'], idx[cid], t['q'] * t['p']))
    ev_prem = ev_pay = 0.0; n_ep = 0; s_prem = s_pay = 0.0; n_single = 0
    for w, b in buys.items():
        b.sort(); i = 0
        while i < len(b):
            j = i
            while j + 1 < len(b) and b[j + 1][0] - b[i][0] <= WIN: j += 1
            br = sorted(set(x[1] for x in b[i:j + 1])); stake = sum(x[2] for x in b[i:j + 1])
            f = fair(b[i][0] - LAG)
            if f and stake > 0:
                if len(br) >= 2 and all(y - x == 1 for x, y in zip(br, br[1:])):
                    p = sum(f[k] for k in br)
                    if 0.005 < p < 0.995:
                        shares = stake / (p * (1 + FEE)); ev_prem += stake; ev_pay += shares * (1 if br[0] <= win <= br[-1] else 0); n_ep += 1
                elif len(br) == 1:
                    p = f[br[0]]
                    if 0.005 < p < 0.995:
                        shares = stake / (p * (1 + FEE)); s_prem += stake; s_pay += shares * (1 if br[0] == win else 0); n_single += 1
            i = j + 1
    per.append((ev['title'][:46], n_ep, ev_prem, ev_pay, n_single, s_prem, s_pay))
    res['ep'] += n_ep; res['prem'] += ev_prem; res['pay'] += ev_pay; res['sn'] += n_single; res['sprem'] += s_prem; res['spay'] += s_pay
for t, n, pr, pa, sn, sp, spa in per:
    print(('%-46s ranges=%5d premium=$%9.0f payout=$%9.0f pool=%+6.1f%% | singles=%5d pool=%+6.1f%%' % (t, n, pr, pa, 100 * (pr - pa) / max(1, pr), sn, 100 * (sp - spa) / max(1, sp))).encode('ascii', 'replace').decode())
print('ALL fee=%.3f lag=%ds window=%ds: ranges %d, premium $%.0f, payout $%.0f, pool P&L %+.1f%% of premium | single-bracket buys %d, pool %+.1f%%' % (
    FEE, LAG, WIN, res['ep'], res['prem'], res['pay'], 100 * (res['prem'] - res['pay']) / res['prem'], res['sn'], 100 * (res['sprem'] - res['spay']) / res['sprem']))
