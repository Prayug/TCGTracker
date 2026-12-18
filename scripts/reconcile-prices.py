"""Price reconciliation on the synthetic seed: for every Browse result, the list
price and its trace reference must equal the research headline (GET
/api/quotes/card/:id) for the same print and finish. Prints a markdown report.

Usage: python3 -I scripts/reconcile-prices.py http://127.0.0.1:4190 [limit]

Loopback URLs only: point it at an isolated API (scripts/isolated-api.sh),
never at the live site.
"""
import json
import sys
import urllib.parse
import urllib.request

base = sys.argv[1].rstrip("/")
host = urllib.parse.urlparse(base).hostname
if host not in ("127.0.0.1", "localhost", "::1"):
    sys.exit("reconcile-prices: loopback URLs only (an isolated API), not " + base)
limit = int(sys.argv[2]) if len(sys.argv) > 2 else 60


def get(path):
    with urllib.request.urlopen(base + path, timeout=60) as r:
        return json.load(r)


def money(minor):
    return "—" if minor is None else f"${minor / 100:,.2f}"


rows = []
browse = get(f"/api/cards/browse?limit={limit}&sort=price_desc")
for card in browse["data"]:
    mark = card.get("marketQuote")
    if not mark:
        rows.append((card["id"], card.get("name"), None, None, None, None, "no list price"))
        continue
    q = urllib.parse.urlencode(
        {"game": "pokemon", "purpose": "market_mark", "finish": mark["variantKey"]}
    )
    data = get(f"/api/quotes/card/{urllib.parse.quote(card['id'])}?{q}")["data"]
    quote = data["quote"]
    head = (quote.get("amount") or {}).get("minor")
    list_minor = round(mark["price"] * 100)
    same_price = head == list_minor
    same_trace = quote.get("traceRef") == mark.get("traceRef")
    rows.append(
        (
            card["id"],
            card.get("name"),
            mark["variantKey"],
            list_minor,
            head,
            mark.get("observedDay"),
            "match" if same_price and same_trace else
            ("price differs" if not same_price else "trace differs"),
        )
    )

matched = sum(1 for r in rows if r[6] == "match")
priced = sum(1 for r in rows if r[3] is not None)
print(f"Compared {priced} priced Browse results (of {len(rows)} returned). "
      f"{matched} match the research headline in price and trace reference.\n")
print("| Card | Name | Finish | Browse list price | Research headline | Observed | Result |")
print("| --- | --- | --- | --- | --- | --- | --- |")
for cid, name, finish, lp, hp, day, res in rows[:25]:
    print(f"| `{cid}` | {name} | {finish or '—'} | {money(lp)} | {money(hp)} | {day or '—'} | {res} |")
if len(rows) > 25:
    print(f"\n{len(rows) - 25} more rows not shown; mismatches among them: "
          f"{sum(1 for r in rows[25:] if r[6] not in ('match', 'no list price'))}.")

# One Piece: search results carry the same mark; the research page asks the
# quote endpoint with game=onepiece and no finish.
op_rows = []
for term in ("luffy", "zoro", "nami", "shanks"):
    for card in get(f"/api/cards/onepiece?query={term}&limit=6")["data"]:
        mark = card.get("marketQuote")
        if not mark:
            op_rows.append((card["id"], card.get("name"), None, None, "no list price"))
            continue
        q = urllib.parse.urlencode({"game": "onepiece", "purpose": "market_mark"})
        quote = get(f"/api/quotes/card/{urllib.parse.quote(card['id'], safe='')}?{q}")["data"]["quote"]
        head = (quote.get("amount") or {}).get("minor")
        lp = round(mark["price"] * 100)
        ok = head == lp and quote.get("traceRef") == mark.get("traceRef")
        op_rows.append((card["id"], card.get("name"), lp, head,
                        "match" if ok else ("price differs" if head != lp else "trace differs")))
op_priced = sum(1 for r in op_rows if r[2] is not None)
op_match = sum(1 for r in op_rows if r[4] == "match")
print(f"\nOne Piece: compared {op_priced} priced search results (of {len(op_rows)}). "
      f"{op_match} match the research headline in price and trace reference.\n")
print("| Catalog id | Name | Search list price | Research headline | Result |")
print("| --- | --- | --- | --- | --- |")
for cid, name, lp, hp, res in op_rows[:12]:
    print(f"| `{cid}` | {name} | {money(lp)} | {money(hp)} | {res} |")
