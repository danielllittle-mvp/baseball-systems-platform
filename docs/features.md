# Application features

Analyst-facing features of the web application, with the conventions each one follows and the tests that cover it.  Each was built on its own branch (`feature/bsp-<id>-...`) and merged to `main`.

## BSP-102: Year-over-year performance indicators

A **Performance changes** card near the top of every player profile compares the player's two most recent seasons with playing time, so improvements and declines are visible without reading the season table row by row.

* **Seasons compared.**  The card's title names them ("Performance changes, 2024 to 2025").  Seasons without playing time are skipped and named in a note (an injury year, a season in the minors), so a gap is never presented as consecutive years.
* **Metrics.**  Hitters: PA (workload), AVG, OBP, SLG, OPS, HR, SB, BB% and K%.  Pitchers: IP (workload), ERA, WHIP, K/9, SO, W and SV.  A two-way player can switch between the two.
* **Signed changes at displayed precision.**  Changes are computed from the values as shown, rounded the same way, so the change always agrees with the two numbers beside it; a change that rounds away reads "No change".  Rates change in points (−.007), percentages in percentage points (−1.1 pp), innings in baseball notation (+21.1).
* **Direction and meaning.**  Lower is better for ERA, WHIP and a hitter's strikeout rate.  Workload (PA, IP) is context: it shows more or less, never better or worse.
* **Accessibility.**  Color is never the only signal: each change carries an arrow for its direction (▲ ▼) and a word for its meaning (better, worse, more, fewer), and each metric's definition is a tooltip.
* **Missing history.**  A statistic the source did not record (common before the modern era) shows a dash and "not recorded"; no change is computed against it, and nothing is treated as zero.  A season below 100 PA or 20 innings is flagged as a small sample.

The calculation is in `app/web/src/lib/changes.ts` and uses only the season data the profile already loads; no API or database change was needed.  Tests: `app/web/src/__tests__/changes.test.tsx` (the brief's illustrative 2024 to 2025 figures, lower-is-better metrics, workload, missing values, rounding, skipped seasons, small samples, and the rendered card's arrows and words).
