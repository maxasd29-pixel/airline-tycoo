# Data: airports, aircraft, and what is real vs simulated

## Airports

### Inputs

| File | Rows | Role |
|---|---|---|
| `data/raw/airports.csv` (File A) | 86,502 | Geography and facility classification for every facility (OurAirports-style columns) |
| `data/raw/airports (1).csv` (File B) | 4,031 | Commercial enrichment: served city, size, metro city code, Wikidata, scheduled flights |

Rebuild with `python3 scripts/airports/build_airports.py`. The script uses only the Python standard library, and the same inputs always produce the same outputs. It writes `data/processed/import_report.md`, which records the input checksums.

### Pipeline

1. **Normalize identifiers:** upper-case codes. ICAO must be 4 alphanumeric characters and IATA 3; anything else is discarded as a code but kept in `ident`, `gps_code` and `local_code`.
2. **Normalize country and region:** ISO 3166 alpha-2 country (`iso_country`), ISO region code from File A (`iso_region`), human region name from File B (`region_name`). Continent `NA` is read as text (North America), not as a missing value.
3. **Units:** File A elevation (ft) is preferred. If it's missing, File B's metres are converted (× 3.28084). Both `elevation_ft` and `elevation_m` are stored.
4. **Matching File B to File A:** ICAO against `icao_code`, then `ident`, then a unique `gps_code`. Next, a *unique* IATA. Last, proximity within 3 km **and** an identical normalized name.
5. **Ambiguity detection:** coordinate disagreements over 5 km, IATA or ICAO conflicts, B rows pointing at closed facilities, and two B rows hitting the same A row are all written to `ambiguous_matches.csv`. A conflicting second match is kept as a separate airport rather than silently merged.
6. **Original identifiers preserved:** `ourairports_id`, `ident`, `gps_code`, `local_code`, `wikidata`, plus `data_sources` (`A`, `B`, `A+B`), `match_method` and `match_flags` on every row.
7. **Duplicates:** two non-excluded records are collapsed only if they have the same normalized name, lie within 2 km, and have no conflicting IATA or ICAO codes. Seaplane bases are never collapsed into land airports. **Municipality is never used for merging**, so JFK, LGA and EWR stay three airports. Every removal is listed in `duplicates_removed.csv` with its reason.
8. **Coordinate validation:** latitude must be in [−90, 90] and longitude in [−180, 180], and (0, 0) is rejected.
9. **Exclusions:** closed facilities, heliports and balloonports are not imported. Seaplane bases are imported but marked non-operable (compatibility class 0), because the launch fleet has no amphibians.

### Results (current data)

- 4,031 / 4,031 File B rows matched to File A: 3,946 by ICAO = `icao_code`, 70 by IATA, 11 by `gps_code`, 4 by `ident`.
- 2 flagged for review: HET/ZBHH (positions differ by 46 km) and PUR/SLPR (positions differ by 869 km). File A's position is kept for both.
- 12 duplicate records collapsed (all small private fields with two records).
- Excluded: 23,324 heliports, 13,742 closed facilities, 62 balloonports.
- **Imported: 49,362 airports.** 4,139 of them have scheduled service, generate jobs, and appear on the map at world zoom.

### Tiers (simulated commercial importance)

Neither file contains passenger traffic statistics, and the game doesn't pretend otherwise.

| Tier | Meaning | How assigned | Count (all / scheduled) |
|---|---|---|---|
| 6 Global megahub | | Curated list, `scripts/airports/hub_overrides.csv` (23) | 23 / 23 |
| 5 International hub | | Curated list (90) | 90 / 90 |
| 4 Major metropolitan | | Large airport, scheduled, with an *International* designation or a File B metro city code | 790 / 790 |
| 3 Domestic commercial | | Other scheduled large airports; scheduled medium airports with an international or metro designation | 542 / 542 |
| 2 Regional | | Other scheduled medium airports; small scheduled airports with an international designation | 1,856 / 1,835 |
| 1 Local airfield | | Everything else (small airports, unscheduled fields, seaplane bases) | 46,061 / 859 |

The curated list reflects general public knowledge of which airports are the world's largest hubs. It's a gameplay classification, not a statistic, and you can edit the CSV and re-run the script.

### Aircraft compatibility (runway lengths not available)

Your files contain no runway lengths, so the game uses **conservative gameplay compatibility classes** and never invents runway lengths:

| Class | Aircraft | Airports allowed (fallback rule) |
|---|---|---|
| 1 | Light GA and STOL commuters | every operable airport |
| 2 | Regional turboprops | small or medium airports of tier ≥ 2, all large airports |
| 3 | Regional jets, A220/A319/A320, 737-700/800 | medium airports of tier ≥ 3, all large airports |
| 4 | A321, 757, 767, A330, 787-8/9 | large airports |
| 5 | 777, A350-1000, 747, A380, MD-11F | large airports of tier ≥ 5 |

If you later add OurAirports' `runways.csv` as `data/raw/runways.csv` and re-run the script, classes are derived from each airport's longest open runway instead (thresholds 3,800 / 5,500 / 7,500 / 9,500 ft; unpaved strips capped at class 2). Each row records which basis was used in `runway_basis`.

### Delivery to the game

- Database: `public.airports`, imported once with `scripts/import-airports.mjs`, `psql \copy`, or the dashboard CSV import (see SETUP step 6).
- Browser: `public/data/airports-network.json` (4,139 scheduled airports, about 380 KB, cached) and `public/data/ga/<lat>_<lon>.json` (317 tiles of small airfields, loaded by viewport).

## Aircraft

`scripts/aircraft/aircraft_catalog.py` is the single source of truth. It generates `src/data/aircraft.json` and the idempotent SQL seed `supabase/migrations/20261209000600_aircraft_seed.sql`.

**82 variants:** 10 GA and commuter, 8 regional turboprops, 12 regional jets, 21 narrowbodies, 21 widebodies, 10 freighters, from Cessna, Pilatus, Beechcraft, Britten-Norman, De Havilland Canada, Dornier, Let, ATR, Saab, Fokker, Bombardier, Embraer, Airbus, Boeing and McDonnell Douglas.

### Real-world reference fields

`seats` (in the labelled `reference_config`), `seats_max`, `cargo_kg` (belly cargo alongside a full passenger load; structural payload for freighters), `range_km` (practical, at reference payload, with reserves), `cruise_kmh`, `fuel_kg_h` (typical block fuel flow), `mtow_kg`, crew, `intro_year`, `production_status`.

**Source and confidence:** these were compiled from manufacturers' commonly published brochure, airport-planning and type-certificate figures, then rounded. They are credible reference values, but they were not re-verified line by line against primary documents in this build. Real numbers vary with configuration, engine option and weights. Only aircraft that have entered service are included (the A321XLR entered service in 2024), and no unflown future types appear.

### Simulated gameplay fields

Each aircraft lists these in `simulated_fields`:

- `runway_class`, `turnaround_min`, `mx_interval_h`, `mx_downtime_h`, `mx_cost_bh_usd`, `reliability`, `unlock_level`
- Prices: `ref_value_musd` is an approximate market value (new for in-production types, mid-life used for out-of-production types). In-game prices are `ref_value × world price_scale (default 0.10)`, adjusted for age and condition. Lease ≈ 1.2 % of price per game month.

Out-of-production types (for example the MD-80, 757, A380 and 747-400) can only be bought used, so they appear in the used market but not in "New from manufacturer".

## Everything else that is simulated

Fares, cargo rates, fuel price, crew pay, landing and handling fees, airport access fees, demand (job generation and the gravity model), reputation, XP and levels, depreciation, loan terms. All of it lives in `world_settings` (per world) and in `game.tier_const` / `src/engine/constants.ts`, never scattered through the code. The UI labels these values "simulated".
