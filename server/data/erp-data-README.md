# Singapore ERP data — SG Delivery driver app

Static reference data for ERP (Electronic Road Pricing) gantry positions and
rates. Data files only — no app code, no deployment, no database changes.

## Files

| File | Contents |
| --- | --- |
| `erp-gantries.json` | 71 of the 78 ERP gantries, each with LTA gantry number, name, rate group, and WGS84 lat/lng. 7 gantries have no published position (listed in the file under `meta.missing_coordinates`). |
| `erp-rates.json` | The LTA rate table effective **23 Nov 2026**: 15 charging groups with weekday bands (car rates in SGD cents), 20 non-charging groups, vehicle multipliers, charging rules, and Singapore public holidays for 2026 and 2027. |
| `erp-data-README.md` | This file. |

## Sources

- **Gantry positions** — Land Transport Authority, "LTA Gantry (GEOJSON)",
  data.gov.sg, dataset `d_753090823cc9920ac41efaa6530c5893`,
  https://data.gov.sg/datasets/d_753090823cc9920ac41efaa6530c5893/view
  (dataset last updated 2024-06-06; fetched 2026-12-09 via data.gov.sg's
  public download API). Singapore Open Data Licence v1.0.
  Cross-checked against LTA DataMall's "ERP Gantry" shapefile
  (`ERPGantry_Sep2026.zip`, Sep 2026, SVY21): the same 106 ERP-type
  records, coordinates agreeing to < 1 m after SVY21→WGS84 conversion.
  Each gantry is a line across the carriageway in the source; lat/lng is
  the midpoint of that line.
- **Rates** — LTA, "BASE ERP RATE TABLE — FOR PASSENGER CARS, TAXIS AND
  LIGHT GOODS VEHICLES (With Effect From 23 Nov 2026)", LTA DataMall static
  dataset "ERP Rates" (`ERP Rates.zip` / `1PCU_ERP_Rates_Report.pdf`,
  Nov 2026). Every band was cross-checked against
  https://carma.sg/tools/erp (which reads the same LTA table); the two
  agree exactly.
- **Gantry names** — the same LTA rate table (gantry-number → location
  lists) and LTA DataMall API User Guide Annex D (zone ID → gantry location).
- **Public holidays** — Ministry of Manpower,
  https://www.mom.gov.sg/employment-practices/public-holidays
  (gazetted 2026 and 2027 dates, including observed Mondays in lieu, which
  MOM lists as public holidays).

## How to use the data

- Look up a gantry by `gantry_number` in `erp-gantries.json`, take its
  `group`, then look up that group in `erp-rates.json` → `groups`.
- A group's `weekday` array is a list of `{start, end, car_cents}` bands.
  A band `[start, end)` applies from and including `start` until but
  excluding `end` (LTA's own definition). Times are Singapore local time
  (`HH:MM`, 24-hour). No charge outside the listed bands.
- `saturday` is empty for every group in this table — no gantry charges on
  Saturdays — and `sunday` is always empty. No charge on public holidays
  either: check `public_holidays` (both gazetted dates and the flagged
  observed Mondays in lieu).
- `car_cents` is the charge for a passenger car / taxi / light goods
  vehicle. Multiply by `vehicle_multipliers` for other vehicle types:
  motorcycle 0.5×, heavy goods / small bus 1.5×, very heavy goods / big
  bus 2×. (The delivery fleet is cars/vans/lorries, so use the matching
  multiplier for the vehicle used.)
- Groups in `non_charging_groups` charge $0 at all times in this table.
  Gantries whose group is non-charging still exist physically — they just
  don't charge until LTA's next review.
- 7 gantries have rates but no coordinates in these files
  (41, 50, 52, 53, 68, 71, 74 — see `meta.missing_coordinates` in
  `erp-gantries.json`). The app must not guess their positions; treat them
  as "position unknown" until LTA publishes a geometry for them.

## Data quirks worth knowing

- The LTA geometry file contains 106 gantry structures, not 78: 26 have a
  blank/`UNK` gantry number and 16 carry numbers outside the ERP set
  (81–89, 801–809). Those are other road structures and are excluded here.
- 13 gantries carry no number in the source geometry. Their positions were
  matched from unnumbered LTA geometries, verified by reverse-geocoding the
  point to the road LTA names for that gantry, and — where the road alone
  could not separate two gantries (ECP 30/73, CTE 31/46/51/67) — by the
  carriageway and direction of travel from OpenStreetMap way data. Each
  such entry documents its evidence in its `source` field. Nothing was
  invented: every coordinate is an LTA-published geometry.
- Source gantry 28 is listed twice in LTA's file. The Central Boulevard
  position is kept; the second record (Republic Avenue) contradicts LTA's
  own location list for gantry 28 and is excluded as a source data error.
- LTA began removing physical ERP gantries from end-2025 under ERP 2.0
  (satellite-based charging). Positions here are as published by LTA;
  charging locations remain as in the rate table.

## Updating the rates (LTA revises quarterly)

1. Open LTA DataMall → Static Datasets
   (https://datamall.lta.gov.sg/content/datamall/en/static-data.html)
   → "ERP Rates" and download the new `ERP Rates.zip` (PDF).
   The PDF is titled "BASE ERP RATE TABLE ... (With Effect From \<date\>)".
2. Replace the `weekday` bands in `erp-rates.json` → `groups` with the new
   table's values (car rates, in cents), and move any group between
   `groups` and `non_charging_groups` if its charging status changed.
   Keep the same group ids and the `{start, end, car_cents}` shape; merge
   adjacent 5-minute periods that share a rate, as done here.
3. Update `meta.effective_date` to the new "With Effect From" date and
   `meta.fetched` to the download date. Re-check the vehicle multipliers
   in the PDF (they are printed on the last page) and the public-holiday
   list against MOM if a new year is involved.
4. Sanity-check before shipping: every band's `car_cents` is a positive
   integer; bands within a group don't overlap and are in time order;
   every gantry number in `erp-gantries.json` belongs to a group that
   exists in `erp-rates.json` (charging or non-charging).
5. Known pending change (announced by LTA 16 Nov 2026, **not** in this
   file): from 4 Jan 2027 the PIE Kallang Bahru / Bendemeer group rises
   from $4 to $5 between 08:30–09:00, and the northbound CTE before the
   PIE goes from $0 to $1 between 17:00–17:30, as the December
   school-holiday $1 cuts end. Re-fetch the table in January 2027.

## Verification performed (2026-12-09)

- 71 gantries with coordinates, all inside Singapore
  (lat 1.2–1.5, lng 103.6–104.1); 7 without coordinates, explicitly listed.
- Spot-checks against the source GeoJSON: gantry 13 (Orchard Road),
  gantry 1 (Victoria Street) and gantry 65 (PIE before Eunos Link) match
  the published coordinates exactly; every numbered gantry was checked
  against its officially named road (OpenStreetMap reverse-geocode).
- All 15 charging groups' bands verified against two independent readings
  of the LTA table (the LTA PDF and carma.sg); all rates are positive
  integer cents; Saturday and Sunday bands are empty throughout.
- Group membership cross-checked: the 35 groups cover all 78 gantry
  numbers exactly once (15 charging + 20 non-charging).
