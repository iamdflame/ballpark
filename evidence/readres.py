import json, sys, base64, urllib.request
keys = sys.argv[1:]
body = {"jsonrpc": "2.0", "id": 1, "method": "getMultipleAccounts", "params": [keys, {"encoding": "base64"}]}
req = urllib.request.Request('https://api.mainnet-beta.solana.com', data=json.dumps(body).encode(), headers={'Content-Type': 'application/json'})
d = json.loads(urllib.request.urlopen(req, timeout=40).read())
for k, v in zip(keys, d['result']['value']):
    b = base64.b64decode(v['data'][0])
    n = int.from_bytes(b[8:12], 'little'); s = b[12:12 + n].decode(); o = 12 + n
    print(k[:10], v['owner'][:10], len(b), 'id', s, 'byte_after_id', b[o], 'ts1', int.from_bytes(b[o+1:o+9], 'little'), 'opt', b[o+9], 'ts2', int.from_bytes(b[o+10:o+18], 'little'), 'bump', b[o+18])
