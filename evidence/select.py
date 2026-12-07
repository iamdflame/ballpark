# Picks the 17 sample events used by fetch_trades.py from data/ladder_events.json (written by ladders.py):
# the six largest closed weekly tweet ladders between $1M and $6M of volume, every other closed non-tweet,
# non-score ladder with at least $50K, and the eight open city home-value ladders.
# Usage: python -I select.py data
import json, sys, os
D = sys.argv[1]
E = json.load(open(os.path.join(D, 'ladder_events.json')))
sel = []
el = [e for e in E if 'tweets' in e['title'].lower() and e['closed'] and 1.0e6 <= float(e['volume'] or 0) <= 6e6]
el.sort(key=lambda e: -float(e['volume']))
sel += el[:6]
sel += [e for e in E if e['closed'] and 'tweets' not in e['title'].lower() and 'exact score' not in e['title'].lower() and float(e['volume'] or 0) >= 0.05e6]
for h in [e for e in E if 'median home value' in e['title'].lower()]:
    if h not in sel: sel.append(h)
json.dump(sel, open(os.path.join(D, 'sel.json'), 'w'))
for e in sel: print(('closed' if e['closed'] else 'open  '), '%6.2fM' % (float(e['volume'] or 0) / 1e6), e['n'], e['title'].encode('ascii', 'replace').decode())
print(len(sel), 'events')
