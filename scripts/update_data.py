#!/usr/bin/env python3
"""Fetch bond-market data from public primary sources into data/*.json.

Every source here permits redistribution (see README "Data & licensing"):
  * U.S. Treasury: daily par nominal + real yield curves (US government work, public domain)
  * Federal Reserve Bank of New York: EFFR and SOFR (NY Fed Terms of Use; attribution required)
  * Federal Reserve Board: Kim–Wright 10Y term premium (Board staff research data; citation)
  * NBER business-cycle dates (historical facts; cited)

Stdlib only so it runs anywhere (GitHub Actions, local).

Usage:
    python3 scripts/update_data.py          # incremental: refresh recent years
    python3 scripts/update_data.py --full   # rebuild treasury history from 1990
"""
from __future__ import annotations

import csv
import datetime as dt
import io
import json
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
UA = "Mozilla/5.0 (compatible; bondelier-data-bot/1.0)"
FIRST_YEAR = 1990

# Canonical tenor order. Treasury column header -> our key.
TENORS = ["1M", "1.5M", "2M", "3M", "4M", "6M", "1Y", "2Y", "3Y", "5Y", "7Y", "10Y", "20Y", "30Y"]
REAL_TENORS = ["5Y", "7Y", "10Y", "20Y", "30Y"]
HEADER_MAP = {
    "1 Mo": "1M", "1.5 Month": "1.5M", "1.5 Mo": "1.5M", "2 Mo": "2M", "3 Mo": "3M",
    "4 Mo": "4M", "6 Mo": "6M", "1 Yr": "1Y", "2 Yr": "2Y", "3 Yr": "3Y", "5 Yr": "5Y",
    "7 Yr": "7Y", "10 Yr": "10Y", "20 Yr": "20Y", "30 Yr": "30Y",
    "5 YR": "5Y", "7 YR": "7Y", "10 YR": "10Y", "20 YR": "20Y", "30 YR": "30Y",
}

TREASURY_URL = (
    "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/"
    "daily-treasury-rates.csv/{y}/all?type={kind}"
    "&field_tdr_date_value={y}&page&_format=csv"
)
NYFED_URL = "https://markets.newyorkfed.org/api/rates/{path}/search.json?startDate={start}&endDate={end}"
KW_URL = "https://www.federalreserve.gov/data/yield-curve-tables/feds200533.csv"

NYFED_NOTICE = "Subject to the Terms of Use posted at newyorkfed.org."

# NBER US business-cycle peaks and troughs since 1990 (https://www.nber.org/research/business-cycle-dating).
# Shaded from the month after the peak through the trough month, matching NBER convention.
NBER_RECESSIONS = [
    ["1990-08-01", "1991-03-31"],
    ["2001-04-01", "2001-11-30"],
    ["2008-01-01", "2009-06-30"],
    ["2020-03-01", "2020-04-30"],
]


def get(url: str, tries: int = 4) -> str:
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=90) as r:
                return r.read().decode("utf-8-sig")
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(2 * (i + 1))
    raise RuntimeError(f"GET failed after {tries} tries: {url}: {last}")


def num(s):
    if s is None:
        return None
    if isinstance(s, (int, float)):
        return round(float(s), 4)
    s = s.strip()
    if s in ("", ".", "N/A", "NA"):
        return None
    try:
        return round(float(s), 4)
    except ValueError:
        return None


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, separators=(",", ":")))


# ---------------------------------------------------------------- Treasury curves

def fetch_treasury_year(kind: str, year: int, tenors: list[str]) -> dict[str, list]:
    text = get(TREASURY_URL.format(kind=kind, y=year))
    rows = {}
    for rec in csv.DictReader(io.StringIO(text)):
        d = rec.get("Date")
        if not d:
            continue
        iso = dt.datetime.strptime(d.strip(), "%m/%d/%Y").date().isoformat()
        vals = [None] * len(tenors)
        for h, v in rec.items():
            key = HEADER_MAP.get((h or "").strip())
            if key in tenors:
                vals[tenors.index(key)] = num(v)
        if any(v is not None for v in vals):
            rows[iso] = vals
    return rows


def update_curve(file: str, kind: str, tenors: list[str], first_year: int, source: str, full: bool) -> dict:
    path = DATA / file
    existing: dict[str, list] = {}
    if path.exists() and not full:
        j = json.loads(path.read_text())
        if j.get("tenors") == tenors:
            existing = dict(zip(j["dates"], j["values"]))
    this_year = dt.date.today().year
    # Full history when rebuilding, else the current year plus the previous one (covers January + revisions).
    years = range(first_year, this_year + 1) if (full or not existing) else range(this_year - 1, this_year + 1)
    rebuilding = full or not existing
    for y in years:
        try:
            rows = fetch_treasury_year(kind, y, tenors)
            existing.update(rows)
            print(f"{file} {y}: {len(rows)} rows", file=sys.stderr)
        except Exception as e:  # noqa: BLE001
            print(f"WARN {file} {y}: {e}", file=sys.stderr)
            if rebuilding:
                raise
    dates = sorted(existing)
    out = {
        "source": source,
        "updated": now_iso(),
        "tenors": tenors,
        "dates": dates,
        "values": [existing[d] for d in dates],
    }
    write_json(path, out)
    return out


# ---------------------------------------------------------------- Indicators

def nyfed_series(path: str, start: str) -> tuple[list, list]:
    end = dt.date.today().isoformat()
    j = json.loads(get(NYFED_URL.format(path=path, start=start, end=end)))
    pts = sorted((r["effectiveDate"], num(r.get("percentRate"))) for r in j.get("refRates", []))
    pts = [(d, v) for d, v in pts if v is not None]
    return [d for d, _ in pts], [v for _, v in pts]


def kim_wright_tp10() -> tuple[list, list]:
    rows = list(csv.reader(io.StringIO(get(KW_URL))))
    hdr_i = next(i for i, r in enumerate(rows) if r and r[0] == "Date")
    col = rows[hdr_i].index("THREEFYTP1000.B")
    dates, vals = [], []
    for r in rows[hdr_i + 1:]:
        if len(r) > col and r[0] >= f"{FIRST_YEAR}-01-01":
            v = num(r[col])
            if v is not None:
                dates.append(r[0])
                vals.append(round(v, 3))
    return dates, vals


def derived_from_curves(nom: dict, real: dict) -> dict:
    """10Y real yield, 10Y breakeven and 5y5y forward breakeven from Treasury curves."""
    n_idx = {t: i for i, t in enumerate(nom["tenors"])}
    r_idx = {t: i for i, t in enumerate(real["tenors"])}
    nom_by_date = dict(zip(nom["dates"], nom["values"]))
    out = {"REAL10": ([], []), "BE10": ([], []), "BE5Y5Y": ([], [])}
    for d, rv in zip(real["dates"], real["values"]):
        nv = nom_by_date.get(d)
        r10, r5 = rv[r_idx["10Y"]], rv[r_idx["5Y"]]
        if r10 is not None:
            out["REAL10"][0].append(d)
            out["REAL10"][1].append(r10)
        if nv is None:
            continue
        n10, n5 = nv[n_idx["10Y"]], nv[n_idx["5Y"]]
        if n10 is not None and r10 is not None:
            be10 = n10 - r10
            out["BE10"][0].append(d)
            out["BE10"][1].append(round(be10, 3))
            if n5 is not None and r5 is not None:
                be5 = n5 - r5
                # Compounded forward: ((1+be10)^10 / (1+be5)^5)^(1/5) - 1, in percent.
                fwd = (((1 + be10 / 100) ** 10 / (1 + be5 / 100) ** 5) ** (1 / 5) - 1) * 100
                out["BE5Y5Y"][0].append(d)
                out["BE5Y5Y"][1].append(round(fwd, 3))
    return out


TREASURY_SRC = {"name": "U.S. Treasury", "url": "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_real_yield_curve"}
NYFED_SRC = {"name": "Federal Reserve Bank of New York", "url": "https://www.newyorkfed.org/markets/reference-rates", "notice": NYFED_NOTICE}
KW_SRC = {"name": "Federal Reserve Board (Kim & Wright, 2005)", "url": "https://www.federalreserve.gov/data/three-factor-nominal-term-structure-model.htm"}

INDICATORS = {
    "EFFR": ("Effective Fed Funds Rate", "Overnight rate banks actually pay each other; the Fed's policy rate.", NYFED_SRC),
    "SOFR": ("SOFR", "Secured Overnight Financing Rate, the repo-based benchmark that replaced LIBOR.", NYFED_SRC),
    "REAL10": ("10Y Real Yield (TIPS)", "Treasury par real yield on 10-year inflation-protected securities.", TREASURY_SRC),
    "BE10": ("10Y Breakeven Inflation", "Market-implied average inflation over the next 10 years (10Y nominal − 10Y real).", TREASURY_SRC),
    "BE5Y5Y": ("5Y5Y Forward Breakeven", "Implied average inflation for the 5 years starting 5 years from now.", TREASURY_SRC),
    "TP10": ("10Y Term Premium", "Kim–Wright estimate of the extra yield for holding a 10Y bond vs rolling short bills.", KW_SRC),
}


def update_indicators(nom: dict, real: dict) -> None:
    path = DATA / "indicators.json"
    old = json.loads(path.read_text()) if path.exists() else {}
    series = old.get("series", {})

    fetched: dict[str, tuple[list, list]] = {}
    fetched.update(derived_from_curves(nom, real))
    for sid, fn in {
        "EFFR": lambda: nyfed_series("unsecured/effr", "2000-01-01"),
        "SOFR": lambda: nyfed_series("secured/sofr", "2018-01-01"),
        "TP10": kim_wright_tp10,
    }.items():
        try:
            fetched[sid] = fn()
        except Exception as e:  # noqa: BLE001
            print(f"WARN {sid}: {e} (keeping previous data)", file=sys.stderr)

    for sid, (label, desc, src) in INDICATORS.items():
        if sid in fetched and fetched[sid][0]:
            dates, vals = fetched[sid]
            series[sid] = {"label": label, "unit": "%", "desc": desc, "source": src, "dates": dates, "values": vals}
            print(f"indicator {sid}: {len(dates)} obs", file=sys.stderr)

    write_json(path, {
        "updated": now_iso(),
        "recessions": {
            "source": {"name": "NBER Business Cycle Dating Committee", "url": "https://www.nber.org/research/business-cycle-dating"},
            "periods": NBER_RECESSIONS,
        },
        "series": series,
    })


if __name__ == "__main__":
    full = "--full" in sys.argv
    nom = update_curve("treasury.json", "daily_treasury_yield_curve", TENORS, FIRST_YEAR,
                       "U.S. Department of the Treasury — Daily Treasury Par Yield Curve Rates", full)
    real = update_curve("treasury_real.json", "daily_treasury_real_yield_curve", REAL_TENORS, 2003,
                        "U.S. Department of the Treasury — Daily Treasury Par Real Yield Curve Rates", full)
    update_indicators(nom, real)
