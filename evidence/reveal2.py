# Stricter: wallets that bought YES in 2+ adjacent brackets within W seconds of each other (one view, bought as a range by hand),
# and the extra cost they paid: number of separate fills per range.
import json, glob, sys, collections, os
D, WIN = sys.argv[1], int(sys.argv[2])
tot = collections.Counter(); rows = []
for fn in sorted(glob.glob(os.path.join(D, 't_*.json'))):
    ev = json.load(open(fn))
    ms = sorted(((v['lo'] if v['lo'] is not None else 1e18), cid) for cid, v in ev['markets'].items())
    idx = {cid: i for i, (_, cid) in enumerate(ms)}
    buys = collections.defaultdict(list)
    for cid, v in ev['markets'].items():
        for t in (v['rows'] or []):
            if t['s'] == 'BUY' and t['o'] == 'Yes': buys[t['w']].append((t['t'], idx[cid], t['q'] * t['p']))
    simul = 0; simul_notional = 0.0; alln = 0.0; episodes = 0; legs = []
    for w, b in buys.items():
        b.sort(); alln += sum(x[2] for x in b)
        hit = False; i = 0
        while i < len(b):
            j = i
            while j + 1 < len(b) and b[j + 1][0] - b[i][0] <= WIN: j += 1
            br = sorted(set(x[1] for x in b[i:j + 1]))
            if any(y - x == 1 for x, y in zip(br, br[1:])):
                hit = True; episodes += 1; legs.append(len(br)); simul_notional += sum(x[2] for x in b[i:j + 1])
            i = j + 1
        simul += hit
    n = len(buys)
    rows.append((ev['title'][:50], n, simul, 100 * simul / max(1, n), episodes, 100 * simul_notional / max(1e-9, alln)))
    tot['n'] += n; tot['simul'] += simul; tot['ep'] += episodes; tot['sn'] += simul_notional; tot['an'] += alln
    tot['legs'] += sum(legs); tot['legsn'] += len(legs)
for r in rows: print(('%-50s buyers=%5d range_by_hand=%5d (%5.1f%%) episodes=%5d notional_in_episodes=%5.1f%%' % r).encode('ascii', 'replace').decode())
print('ALL window %ds: buyers %d; bought adjacent brackets within the window: %d (%.1f%%); episodes %d; mean brackets per episode %.2f; notional in those episodes %.1f%% of YES buys' % (
    WIN, tot['n'], tot['simul'], 100 * tot['simul'] / tot['n'], tot['ep'], tot['legs'] / max(1, tot['legsn']), 100 * tot['sn'] / tot['an']))
