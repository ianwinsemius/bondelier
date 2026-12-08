# Bondelier

A clean, fast, static site for watching the US Treasury yield curve.

- **Rates & spreads over time.** Plot any Treasury yield, or any spread between two tenors (defaults to **2s10s: 10Y − 2Y**). Range buttons (1M → Max, back to 1990), a zoom slider, NBER recession shading, and a link that keeps your view (state lives in the URL hash). Click any date to load that day's curve.
- **Yield curve on a date.** The full 1M → 30Y curve, with optional 1-week, 1-month, 1-year or custom-date comparison curves. Maturity spacing can be even, log or linear. A table shows bp changes per tenor (1D / 1W / 1M / YTD / 1Y).
- **Playback.** Animate the curve between any two dates, stepping daily, weekly or monthly, with a fading trail. Presets include last month, the 2022 hiking cycle and 2007–09. Space bar plays/pauses; arrow keys step. Playback links are shareable, e.g. `#pf=2022-01-01&pt=2023-06-30&ps=week&play=1`.
- **Other indicators.** Effective Fed Funds Rate, SOFR, 10Y real yield (TIPS), 10Y breakeven inflation, 5Y5Y forward breakeven, and 10Y term premium (Kim–Wright).

## Data & licensing

All data comes straight from primary public sources, so it can be republished in this repo and on the site:

| Data | Source | Reuse terms |
|---|---|---|
| Nominal par yield curve, 1M–30Y, 1990– (`data/treasury.json`) | [U.S. Treasury](https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve) | U.S. government work, public domain (17 U.S.C. § 105) |
| Real (TIPS) par yield curve, 2003– (`data/treasury_real.json`) | [U.S. Treasury](https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_real_yield_curve) | Public domain |
| 10Y breakeven, 5Y5Y forward breakeven | Computed here from the two Treasury curves | Derived from public-domain data |
| EFFR (2000–), SOFR (2018–) | [Federal Reserve Bank of New York](https://www.newyorkfed.org/markets/reference-rates) | Free to use and redistribute under the [NY Fed Terms of Use](https://www.newyorkfed.org/privacy/termsofuse), with attribution. EFFR and SOFR are subject to the Terms of Use posted at newyorkfed.org. |
| 10Y term premium, 1990– | [Federal Reserve Board, Kim & Wright (2005)](https://www.federalreserve.gov/data/three-factor-nominal-term-structure-model.htm) | Board staff research data, cited |
| Recession dates | [NBER Business Cycle Dating Committee](https://www.nber.org/research/business-cycle-dating) | Historical dates, cited (hard-coded in `scripts/update_data.py`) |

Data is deliberately **not** taken from FRED. FRED's terms bar storing its content in a database or compilation for others, and several of its series (ICE BofA credit spreads, Freddie Mac mortgage rates) are copyrighted by third parties. None of the sources needs an API key.

The breakevens here use Treasury *par* yields, so they can differ slightly from FRED's T10YIE / T5YIFR, which use constant-maturity yields.

## Daily updates

`.github/workflows/update-and-deploy.yml` runs on weekday evenings (after Treasury publishes) and early mornings (after the NY Fed publishes EFFR/SOFR). It fetches the data, commits `data/` if anything changed, and deploys to GitHub Pages. It can also be run by hand from the Actions tab.

**One-time setup:** in the repo go to *Settings → Pages → Build and deployment → Source* and choose **GitHub Actions**.

## Local development

```sh
python3 scripts/update_data.py          # refresh this and last year
python3 scripts/update_data.py --full   # rebuild history from 1990
python3 -m http.server 8000             # open http://localhost:8000
```

There's no build step: plain HTML/CSS/JS, with [Apache ECharts](https://echarts.apache.org/) loaded from a CDN.
