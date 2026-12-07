# Outside check of Ballpark's settlement source. For every closed numeric ladder in evidence/out/ladder_events_summary.json:
#   1. Polymarket (gamma API): which bracket won (outcomePrices "1" on YES).
#   2. Jupiter Prediction (lite-api): is the event mirrored, and does the winning bracket have a result account?
#   3. Solana mainnet: does that account exist, owned by Jupiter's program, with outcome YES (1) and claims enabled?
# Usage: python -I settle_check.py <ladder_events_summary.json> <out.json>
import json, sys, time, base64, struct, urllib.request, gzip

UA = {'User-Agent': 'research-client', 'Accept-Encoding': 'gzip'}
JUP = '3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp'
DISC = bytes.fromhex('e474c0ea7d36458e')

def get(url, data=None, tries=5):
    err = None
    for k in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers={**UA, **({'Content-Type': 'application/json'} if data else {})})
            with urllib.request.urlopen(req, timeout=40) as r:
                raw = r.read()
                if r.headers.get('Content-Encoding') == 'gzip':
                    raw = gzip.decompress(raw)
                return json.loads(raw)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            err = e
        except Exception as e:
            err = e
        time.sleep(1.5 * (k + 1))
    raise err

def rpc_accounts(keys):
    out = {}
    for i in range(0, len(keys), 100):
        chunk = keys[i:i + 100]
        body = json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': 'getMultipleAccounts', 'params': [chunk, {'encoding': 'base64'}]}).encode()
        r = get('https://api.mainnet-beta.solana.com', data=body)
        for k, acc in zip(chunk, r['result']['value']):
            out[k] = acc
        time.sleep(0.5)
    return out

def parse_result(acc):
    if not acc:
        return None
    data = base64.b64decode(acc['data'][0])
    if acc['owner'] != JUP or data[:8] != DISC:
        return {'owner': acc['owner'], 'valid': False}
    n = struct.unpack_from('<I', data, 8)[0]
    o = 12 + n
    outcome = data[o]
    settlement_time = struct.unpack_from('<q', data, o + 1)[0]
    claims = data[o + 9] == 1
    created_at = struct.unpack_from('<q', data, o + 10)[0]
    return {'owner': acc['owner'], 'valid': True, 'outcome': outcome, 'settlement_time': settlement_time, 'claims_enabled': claims, 'created_at': created_at}

events = [e for e in json.load(open(sys.argv[1], encoding='utf-8')) if e.get('closed')]
rows = []
for e in events:
    pid = e['id']
    row = {'id': pid, 'title': e['title'], 'brackets': e.get('brackets'), 'volume': e.get('volume')}
    g = get(f'https://gamma-api.polymarket.com/events/{pid}')
    winners = []
    for m in (g or {}).get('markets', []) or []:
        try:
            prices = json.loads(m.get('outcomePrices') or '[]')
        except Exception:
            prices = []
        if prices and str(prices[0]) in ('1', '1.0'):
            winners.append({'id': str(m.get('id')), 'question': m.get('groupItemTitle') or m.get('question')})
    row['polymarket_winners'] = winners
    j = get(f'https://lite-api.jup.ag/prediction/v1/events/POLY-{pid}')
    if not j or not j.get('markets'):
        row['jupiter'] = 'not mirrored'
        rows.append(row)
        time.sleep(0.3)
        continue
    jm = j['markets']
    row['jupiter_brackets'] = len(jm)
    row['jupiter_with_result_account'] = sum(1 for m in jm if m.get('marketResultPubkey'))
    yes = [m for m in jm if (m.get('result') or '').lower() == 'yes']
    row['jupiter_yes'] = [{'marketId': m['marketId'], 'title': m.get('title'), 'result_account': m.get('marketResultPubkey')} for m in yes]
    win_ids = {'POLY-' + w['id'] for w in winners}
    row['jupiter_yes_matches_polymarket'] = bool(yes) and all(m['marketId'] in win_ids for m in yes) and len(yes) == len(winners)
    row['winner_has_result_account'] = bool(yes) and all(m.get('marketResultPubkey') for m in yes)
    rows.append(row)
    time.sleep(0.3)

keys = sorted({y['result_account'] for r in rows for y in r.get('jupiter_yes', []) if y.get('result_account')})
accs = rpc_accounts(keys) if keys else {}
for r in rows:
    for y in r.get('jupiter_yes', []):
        y['onchain'] = parse_result(accs.get(y['result_account'])) if y.get('result_account') else None
    ys = r.get('jupiter_yes', [])
    r['settles_on_chain'] = bool(ys) and all(y.get('onchain') and y['onchain'].get('valid') and y['onchain']['outcome'] == 1 and y['onchain']['claims_enabled'] for y in ys)

json.dump({'checked_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'events': rows}, open(sys.argv[2], 'w', encoding='utf-8'), indent=1)
mirrored = [r for r in rows if r.get('jupiter') != 'not mirrored']
print('closed ladder events', len(rows), '| mirrored on Jupiter', len(mirrored))
print('Polymarket winner found', sum(1 for r in mirrored if r['polymarket_winners']))
print('Jupiter YES matches Polymarket winner', sum(1 for r in mirrored if r.get('jupiter_yes_matches_polymarket')))
print('winner has a result account', sum(1 for r in mirrored if r.get('winner_has_result_account')))
print('settles on chain (account exists, Jupiter-owned, YES, claims enabled)', sum(1 for r in mirrored if r.get('settles_on_chain')))
for r in mirrored:
    if not r.get('settles_on_chain'):
        print('  MISS', r['id'], r['title'][:60], '| yes:', [y['title'] for y in r.get('jupiter_yes', [])], '| pm winners:', [w['question'] for w in r['polymarket_winners']][:3], '| acct:', [y.get('result_account') for y in r.get('jupiter_yes', [])])
