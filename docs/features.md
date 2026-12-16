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

## BSP-103: Enhanced statistical leaderboards

The leaderboards show every statistic the leaderboard query already returned, instead of the ranking statistic alone.

* **Expanded view** (the default): hitters with PA, AVG, OBP, SLG, OPS, H, HR, RBI and SB; pitchers with IP, W, ERA, WHIP, K/9, SO and SV.  **Compact view** keeps the original rank, player, team, workload and ranking statistic.  The choice is kept in the URL (`view=compact`), so a view can be shared.
* **Ranking statistic highlighted.**  The "Rank by" statistic's column is shaded, set in bold and marked with a star; its tooltip says it is the ranking statistic.
* **League rank versus sorting.**  The `#` column is the league rank by the chosen statistic, computed from the API's league-wide order, with ties sharing a rank (1, 2, 2, 4).  Sorting any column reorders the players shown, and each keeps their league rank; only choosing another statistic reranks the league.  A note under the table says so, and names the qualification and how many leaders are shown.
* **Qualification filters** are unchanged: rate statistics require the minimum PA or IP selected; counting statistics rank all players.
* **Small screens.**  The table scrolls horizontally, with the rank and player columns fixed in view.
* Innings are shown in baseball notation (194.2 is 194 innings and 2 outs).

Frontend only (`app/web/src/pages/LeadersPage.tsx`, `app/web/src/lib/leaders.ts`, and column emphasis and sticky columns in `DataTable`); no API or database change.  Tests: `app/web/src/__tests__/LeadersPage.test.tsx`.

## BSP-104: Personal player watchlist

Analysts keep a personal list of the players they are researching and return to them from a **Watchlist** item in the navigation, which shows how many players are on the list.

* **Adding and removing.**  A star beside a player's name, on the player's page, in player search and on the leaderboards: ☆ adds the player, ★ removes them.  The buttons say what they do to screen readers ("Add … to watchlist") and report their state.  A player is on the list at most once; the list holds up to 50 players.
* **The list.**  Each player links to their profile and shows team, position and the latest season with playing time: OPS for hitters, ERA for pitchers.  A player who is no longer in the published data is shown by id and can be removed.  Clearing the whole list asks for confirmation on the page.
* **Comparing.**  Tick two players and choose "Compare selected" to open the BSP-101 comparison with both, or choose "Compare" beside one player and pick the other there.
* **Browser-local, per user.**  The list is kept in the browser's local storage, under a key that carries the signed-in user's name, so two people sharing a browser profile keep separate lists.  The page says plainly that the list is saved in this browser only and is not shared with other devices or colleagues.  If the browser refuses storage, the list works for the visit and the page says so.
* **Identifiers only.**  The stored value is a list of player ids, validated as the API validates them; names, statistics and scouting information are never stored.  The list page reads its players in one GraphQL request that asks only for the fields it shows, so it never reads a scouting report.

A production version could keep lists in a database, share them across a research group, and add analyst notes; this PoC needs no new service.  Code: `app/web/src/lib/watchlist.ts`, `app/web/src/components/WatchStar.tsx`, `app/web/src/pages/WatchlistPage.tsx`.  Tests: `app/web/src/__tests__/watchlist.test.tsx`.

## BSP-105: Player age and derived statistics

The player page shows how old a player was in the selected season and adds the common rate statistics analysts would otherwise work out by hand.

* **Season age.**  Age is the player's age on June 30 of the season, the usual baseball convention and the one the BSP-101 comparison already uses.  The header reads, for example, "Age 24 in the 2025 season" (the most recent season), and both season tables gain an Age column.  When the birth date is not on record the header says "Age unknown (no birth date on record)" and the column shows a dash; no age is estimated.
* **Hitter rates.**  ISO (isolated power, SLG − AVG), BB% (BB ÷ PA), K% (SO ÷ PA) and HR% (HR ÷ PA).
* **Pitcher rates.**  BB/9 (27 × BB ÷ outs recorded) and K/BB (SO ÷ BB).  BB/9 is computed from outs, never from the baseball-notation innings decimal.
* **Missing and zero values.**  A derived value is shown as a dash when an input was not recorded or its denominator is zero (no plate appearances, no outs, no walks for K/BB).  An unrecorded statistic is never treated as zero, so a season without recorded strikeouts shows no K%, not 0.0%.
* **Definitions and rounding.**  Every rate column, existing and new, has its definition as a tooltip on the column heading.  Rounding follows the rest of the application: rates such as ISO to three decimals (.164), percentages to one decimal (9.5%), per-nine rates to one decimal, and K/BB to two decimals.

Frontend only: the season payload already carries the counting statistics.  Code: `app/web/src/lib/derived.ts` and the season tables in `app/web/src/pages/PlayerPage.tsx`.  Tests: `app/web/src/__tests__/derived.test.tsx`.

## BSP-106: CSV export

Analysts can take the statistics they are reviewing into Excel or another analytical tool.  An **Export CSV** button appears on:

| Page | File name (example) | Rows |
|---|---|---|
| Leaderboards | `batting_leaders_2025_ops_top25.csv` | The players shown, with their league rank |
| Player season statistics | `player_<playerId>_batting.csv`, `..._pitching.csv` | One row per season |
| Team roster for a season | `team_<teamId>_2025_batting.csv`, `..._pitching.csv` | One row per player |
| Franchise season log | `franchise_<franchiseId>_seasons.csv` | One row per season |
| Player comparison | `player_comparison_2025_batting.csv` | One row per player, for the season and view shown |
| Watchlist | `player_watchlist.csv` | One row per player, in list order |

* **The view on screen.**  A file holds the rows the page is showing, in the order shown (after any column sort), for the filters chosen: season, statistic, qualification, batting or pitching.  Column headings are those on the page, with symbols removed (the leaderboard's "#" becomes "League rank" and "OPS ★" becomes "OPS").
* **Identifiers.**  Every file that lists players carries a Player ID column, and the franchise log a Team ID column, so rows can be joined to other data.  These columns are in the file only.
* **Values.**  Numbers are written as numbers, as displayed: .274 as 0.274, 9.5% as 9.5 (the heading keeps the %), innings in baseball notation (194.2) with an Outs column beside them, and W–L as separate W and L columns.  A statistic that was not recorded is an empty field, never zero.
* **Safe files.**  Files follow RFC 4180: fields holding commas, quotation marks or line breaks are quoted, with quotation marks doubled.  Text that begins with =, +, -, @, a tab or a carriage return is prefixed with a single quotation mark so a spreadsheet does not run it as a formula.  Files are UTF-8 with a byte order mark so Excel reads accented names correctly.
* **Top-ranked players only.**  A leaderboard file holds only the top players shown, not every qualified player.  The page says so beside the button, and the file name ends in `_top25` (or however many are shown).
* **No scouting information.**  Restricted scouting data is not exported.  The roster's FV column, shown to users with the scouting role, is left out of the file, and the export refuses any column whose heading names scouting or future value.

Frontend only: files are built in the browser from data already on the page.  Code: `app/web/src/lib/csv.ts`, `app/web/src/components/ExportCsvButton.tsx`, the `exportCsv` option of `DataTable`, `comparisonCsv` in `app/web/src/lib/compare.ts` and `watchlistCsv` in `app/web/src/pages/WatchlistPage.tsx`.  Tests: `app/web/src/__tests__/csv.test.tsx`.

## Season-aware watchlist

The watchlist shows every listed player for the same season, with the same comparable metrics, so a shortlist compares like with like.  It previously showed each player's latest season, so two players could be represented by different years.

* **Season and view.**  A season selector offers the seasons in which at least one listed player batted (or pitched), newest first, and opens on the newest.  A Batting/Pitching choice switches the metrics; the list opens on pitching when most listed players are pitchers.  Both live in the address (`/watchlist?season=2024&view=batting`), so a view can be shared or bookmarked.
* **Metrics.**  Batting: PA, AVG, OBP, SLG, OPS and HR.  Pitching: IP, ERA, WHIP, SO and K/9.  Each heading carries its definition as a tooltip, and values follow the application's rounding.
* **Players who did not play.**  A player with no plate appearance (or no out recorded) in the chosen season keeps his row, with dashes and a note such as "did not bat in 2024"; no statistic is shown as zero.
* **Comparison.**  Compare selected, and each row's Compare link, open the comparison on the season and view shown.
* **Export.**  The CSV file holds the season and view shown (`player_watchlist_2024_batting.csv`), one row per listed player, with a note for a player who did not play, is no longer published, or could not be loaded.

No new query: the watchlist's single GraphQL request asks for the additional season fields.  Code: `app/web/src/lib/watchlistSeasons.ts` and `app/web/src/pages/WatchlistPage.tsx`.  Tests: `app/web/src/__tests__/watchlist.test.tsx` and `csv.test.tsx`.

## Watchlist workload indicators

The watchlist shows the playing time behind each line and flags small samples, so a short hot streak is not mistaken for sustained performance.

* PA (batting) or IP (pitching) sits beside the rate statistics for the season shown.
* **⚠ Small sample** appears beside a player's name when the season line has fewer than 100 plate appearances, or fewer than 20 innings (60 outs recorded).  Its tooltip explains why: rate statistics can swing widely on so little playing time.  These are the thresholds the player profile already uses to flag season-over-season changes (`SMALL_SAMPLE` in `app/web/src/lib/changes.ts`).
* The CSV file has a **Small sample** column (Yes or No; empty when the player did not play that season).

Code: `isSmallSample` in `app/web/src/lib/watchlistSeasons.ts` and `app/web/src/pages/WatchlistPage.tsx`.  Tests: `app/web/src/__tests__/watchlist.test.tsx` and `csv.test.tsx`.

## Compare from leaderboards

Analysts can compare two players straight from a leaderboard, without searching for them again.

* A checkbox beside each player's name, next to the watchlist star, selects him for comparison.  Two players can be selected; ticking a third replaces the earliest choice.
* **Compare selected (2/2)**, above the table, opens the existing comparison for the leaderboard's season and side (batting or pitching): `/players/compare?a=<id>&b=<id>&season=2024&view=batting`.
* The selection clears when the season, side or statistic changes, so a comparison always matches the board it was chosen from.
* The checkbox sits inside the player cell, so the sticky rank and player columns keep their places on a phone.

Code: `app/web/src/pages/LeadersPage.tsx`.  Tests: `app/web/src/__tests__/LeadersPage.test.tsx`.

## Performance movers

A Movers page (`/movers`) lists the players whose performance changed most from one season to the next, to surface emerging and declining players.

* **Metrics.**  Batting: OPS, OBP, SLG and AVG.  Pitching: ERA, WHIP and K/9.  Direction is Improving or Declining; for ERA and WHIP, where lower is better, an improvement is a fall, and the page says so.
* **Minimum playing time in both seasons**, so small samples do not dominate: 100, 200, 300 (default), 400 or 502 plate appearances, or 20, 50 (default), 100 or 162 innings.
* **Consecutive seasons only.**  A season is compared with the one before it; a player who missed the previous season has no change for the later one, and the earliest published season is not offered.
* **Table.**  Rank, player (with watchlist star and profile link), team (last season's team in brackets if he moved), playing time and the metric in each season, and the signed change with a true minus.  The change is computed from the rounded season values, so it equals the difference of the values displayed.
* Every choice lives in the address (`/movers?side=pitching&season=2025&stat=era&direction=improving&min=50`), and the table exports to CSV (`batting_movers_2025_ops_improving_top25.csv`).

Data: GOLD tables `PLAYER_BATTING_CHANGES` and `PLAYER_PITCHING_CHANGES` (`snowflake/transform/gold/050_player_season_changes.sql`), built from the season tables with each player's previous season beside the current one, and checked by `gold_changes_one_row_per_player_season` and `gold_changes_consecutive_seasons`.  The tables exist in a published release after the next pipeline run; until then the API answers 503 with the code `not_published` (Snowflake reports the tables as missing), and the page says "Movers will appear after the next data refresh" instead of showing an error.  Any other failure is reported as before.  API: `GET /api/movers/batting?season&stat&direction&minPa&limit` and `GET /api/movers/pitching?season&stat&direction&minIp&limit` (role `viewer`, cached like the leaderboards).  Code: `app/api/src/repository.ts` (`battingMovers`, `pitchingMovers`), `app/web/src/lib/movers.ts` and `app/web/src/pages/MoversPage.tsx`.

## Saved research views

Analysts can save a leaderboard or movers configuration under a name and reopen it in one step, instead of setting the season, side, statistic and minimum again each time.

* **Save this view**, beside the page title, saves the settings on screen (for Leaders: season, side, statistic, minimum and columns; for Movers: side, season, metric, direction and minimum) under a name such as "2025 OPS, 300 PA".  Saving under a name already used on that page replaces it.
* **Saved views** lists the page's views; choosing one opens it.  When the settings on screen match a saved view, its name is selected and **Delete** removes it.
* A saved view keeps the season it was saved with.  Leaderboard and movers views are listed separately, up to 30 views in all.

Like the watchlist, views are kept in this browser's local storage, per signed-in user (`bsp.views.v1:<user>`), and are not shared across devices or with colleagues.  Only names and settings are stored, never statistics or player data, and stored entries are validated on every read: unknown settings and malformed values are dropped, so a damaged entry cannot inject anything into the address.  When the browser refuses storage, views last for the visit and the page says so.  Code: `app/web/src/lib/savedViews.ts` and `app/web/src/components/SavedViewsBar.tsx`.  Tests: `app/web/src/__tests__/savedViews.test.tsx`.

## Printable player summary

**Print / save summary**, on each player's profile, produces a clean one- or two-page summary for meetings and offline review.  It uses the browser's print dialog, where **Save as PDF** gives a file.

* **Contents.**  Player name; generation date and time; reporting season (the latest season with playing time); data release; data source.  Profile: position, age, bats and throws, height and weight, birth date and place, debut and last team, and identifiers across providers.  Batting and/or pitching lines for the current and previous season, the performance change between them (with the small-sample and missed-season notes), and the career summary.
* **Scouting is excluded.**  The summary is built from the profile, career totals and season lines only; scouting information is never passed to it, so it cannot appear on paper even for a user with the scouting role.  The page says so.
* **Print layout.**  Navigation, buttons, charts, the scouting card and CSV controls are hidden; the summary is black on white with 15 mm margins, and sections are not split across pages where avoidable.  The summary is also produced when the browser's own Print command is used on a player page.

Frontend only: no new query.  Code: `app/web/src/components/PlayerBriefing.tsx`, `app/web/src/pages/PlayerPage.tsx` and the `print:` classes in `app/web/src/components/Layout.tsx`.  Tests: `app/web/src/__tests__/briefing.test.tsx`.
