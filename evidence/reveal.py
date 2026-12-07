# Revealed preference: do traders in numeric ladder events build ranges by hand (YES buys in 2+ brackets, adjacent)?
# Usage: python -I reveal.py <datadir>
import json, glob, sys, collections, os
D = sys.argv[1]
out = []
tot = collections.Counter()
for fn in sorted(glob.glob(os.path.join(D, 't_*.json'))):
    ev = json.load(open(fn))
    ms = [(v['lo'] if v['lo'] is not None else 1e18, cid, v) for cid, v in ev['markets'].items()]
    ms.sort(key=lambda x: x[0])
    idx = {cid: i for i, (_, cid, _) in enumerate(ms)}
    capped = sum(1 for _, _, v in ms if v['capped'])
    W = collections.defaultdict(set); Wn = collections.Counter(); allw = set()
    yes_notional = 0.0
    trades_n = 0
    for _, cid, v in ms:
        for t in (v['rows'] or []):
            trades_n += 1
            allw.add(t['w'])
            if t['s'] == 'BUY' and t['o'] == 'Yes':
                W[t['w']].add(idx[cid]); n = t['q'] * t['p']; Wn[t['w']] += n; yes_notional += n
    buyers = list(W)
    multi = [w for w in buyers if len(W[w]) >= 2]
    def has_adj(s):
        s = sorted(s); return any(b - a == 1 for a, b in zip(s, s[1:]))
    def longest_run(s):
        s = sorted(s); best = cur = 1
        for a, b in zip(s, s[1:]):
            cur = cur + 1 if b - a == 1 else 1; best = max(best, cur)
        return best
    adj = [w for w in buyers if len(W[w]) >= 2 and has_adj(W[w])]
    run3 = [w for w in buyers if longest_run(W[w]) >= 3]
    nb = [len(W[w]) for w in multi]
    r = {'event': ev['title'], 'brackets': len(ms), 'capped_brackets': capped, 'trades': trades_n, 'wallets': len(allw),
         'yes_buyers': len(buyers), 'multi_bracket_buyers': len(multi), 'adjacent_range_buyers': len(adj), 'run3plus_buyers': len(run3),
         'pct_multi': round(100 * len(multi) / max(1, len(buyers)), 1), 'pct_adjacent': round(100 * len(adj) / max(1, len(buyers)), 1),
         'pct_run3': round(100 * len(run3) / max(1, len(buyers)), 1),
         'yes_notional': round(yes_notional), 'pct_notional_from_multi': round(100 * sum(Wn[w] for w in multi) / max(1e-9, yes_notional), 1),
         'pct_notional_from_adjacent': round(100 * sum(Wn[w] for w in adj) / max(1e-9, yes_notional), 1),
         'median_brackets_of_multi': sorted(nb)[len(nb) // 2] if nb else 0}
    out.append(r)
    for k in ('yes_buyers', 'multi_bracket_buyers', 'adjacent_range_buyers', 'run3plus_buyers'): tot[k] += r[k]
    tot['yes_notional'] += yes_notional; tot['multi_notional'] += sum(Wn[w] for w in multi); tot['adj_notional'] += sum(Wn[w] for w in adj)
for r in out:
    print(f"{r['event'][:52]:52s} br={r['brackets']:2d} cap={r['capped_brackets']:2d} trades={r['trades']:6d} buyers={r['yes_buyers']:5d} multi={r['pct_multi']:5.1f}% adj={r['pct_adjacent']:5.1f}% run3={r['pct_run3']:5.1f}% notional_multi={r['pct_notional_from_multi']:5.1f}% notional_adj={r['pct_notional_from_adjacent']:5.1f}% med_br={r['median_brackets_of_multi']}".encode('ascii', 'replace').decode())
print('ALL: buyers', tot['yes_buyers'], 'multi %.1f%%' % (100 * tot['multi_bracket_buyers'] / tot['yes_buyers']), 'adjacent %.1f%%' % (100 * tot['adjacent_range_buyers'] / tot['yes_buyers']),
      'run3 %.1f%%' % (100 * tot['run3plus_buyers'] / tot['yes_buyers']), 'notional from multi %.1f%%' % (100 * tot['multi_notional'] / tot['yes_notional']), 'from adjacent %.1f%%' % (100 * tot['adj_notional'] / tot['yes_notional']),
      'yes notional $%.0f' % tot['yes_notional'])
json.dump(out, open(os.path.join(D, '..', 'reveal.json'), 'w'), indent=1)
