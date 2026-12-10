#!/usr/bin/env python3
"""
Global Airline Tycoon - unified airport database builder.

Reproducible, standard-library-only pipeline that merges:
  File A  data/raw/airports.csv        (OurAirports-style, ~86.5k facilities)
  File B  data/raw/airports (1).csv    (commercial airports, ~4k, served city/size)
  Optional: data/raw/runways.csv       (OurAirports runways.csv; if present, runway
                                         lengths drive aircraft compatibility instead of
                                         the conservative fallback rules)

Outputs (all deterministic for the same inputs):
  data/processed/airports.csv              rows to import into the `airports` table
  data/processed/ambiguous_matches.csv     every match that needs human review
  data/processed/duplicates_removed.csv    records collapsed as duplicates (with reason)
  data/processed/import_report.md / .json  counts, rules and warnings
  public/data/airports-network.json        compact list for the map (commercial network)
  public/data/ga/<lat>_<lon>.json          10x10 degree tiles of small airfields (viewport loading)

Usage:  python3 scripts/airports/build_airports.py [--root .]
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import os
import re
import sys
import unicodedata
from collections import Counter, defaultdict

FT_PER_M = 3.28084

# Facility types from File A that never enter the game database.
EXCLUDED_TYPES = {"closed", "heliport", "balloonport"}

# ---------------------------------------------------------------------------
# Gameplay compatibility classes (NOT runway lengths). See docs/DATA.md.
#   1 = light GA / STOL utility (C172, Caravan, Twin Otter, King Air, L-410...)
#   2 = regional turboprops (ATR, Dash 8, Saab, Fokker 50)
#   3 = regional jets and short narrowbodies (CRJ, E-Jets, A220, A319/320, 737-700/800)
#   4 = long narrowbodies and mid widebodies (A321, 757, 767, A330, 787-8/9)
#   5 = heavy widebodies (777, A350-1000, 747, A380, MD-11)
# ---------------------------------------------------------------------------
RUNWAY_FT_FOR_CLASS = [(9500, 5), (7500, 4), (5500, 3), (3800, 2), (0, 1)]


def haversine_km(lat1, lon1, lat2, lon2):
    r = 6371.0088
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(h)))


def norm_code(v, length=None):
    v = (v or "").strip().upper()
    if not v:
        return ""
    if not re.fullmatch(r"[A-Z0-9]+", v):
        return ""
    if length and len(v) != length:
        return ""
    return v


def norm_text(v):
    return re.sub(r"\s+", " ", (v or "").strip())


def name_key(v):
    s = unicodedata.normalize("NFKD", v or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\b(international|intl|airport|airfield|aerodrome|airstrip|regional|municipal|field|apt)\b", " ", s)
    return re.sub(r"[^a-z0-9]+", "", s)


def to_float(v):
    try:
        f = float(v)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def valid_coord(lat, lon):
    if lat is None or lon is None:
        return False
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return False
    if abs(lat) < 1e-9 and abs(lon) < 1e-9:
        return False  # null island is almost always a data error
    return True


def read_csv(path):
    with open(path, newline="", encoding="utf-8-sig") as fh:
        return list(csv.DictReader(fh))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))
    args = ap.parse_args()
    root = args.root
    raw = os.path.join(root, "data", "raw")
    out = os.path.join(root, "data", "processed")
    pub = os.path.join(root, "public", "data")
    os.makedirs(out, exist_ok=True)
    os.makedirs(os.path.join(pub, "ga"), exist_ok=True)

    path_a = os.path.join(raw, "airports.csv")
    path_b = os.path.join(raw, "airports (1).csv")
    path_rw = os.path.join(raw, "runways.csv")
    path_hubs = os.path.join(os.path.dirname(os.path.abspath(__file__)), "hub_overrides.csv")

    rows_a = read_csv(path_a)
    rows_b = read_csv(path_b)
    hubs = {r["iata"].strip().upper(): int(r["tier"]) for r in read_csv(path_hubs)}

    report = {
        "inputs": {
            "file_a": {"path": "data/raw/airports.csv", "rows": len(rows_a), "sha256": sha256(path_a)},
            "file_b": {"path": "data/raw/airports (1).csv", "rows": len(rows_b), "sha256": sha256(path_b)},
            "runways": None,
        },
        "file_a_types": dict(Counter(r["type"] for r in rows_a)),
        "excluded": Counter(),
        "invalid_coordinates": [],
        "match_methods": Counter(),
        "warnings": [],
    }

    # ------------------------------------------------------------------ File A
    a_by_id = {}
    for r in rows_a:
        lat, lon = to_float(r["latitude_deg"]), to_float(r["longitude_deg"])
        rec = {
            "ourairports_id": int(r["id"]),
            "ident": norm_text(r["ident"]).upper(),
            "facility_type": r["type"].strip(),
            "name": norm_text(r["name"]),
            "lat": lat,
            "lon": lon,
            "elevation_ft": to_float(r["elevation_ft"]),
            "continent": r["continent"].strip().upper(),  # NB: "NA" = North America, read as text
            "iso_country": norm_code(r["iso_country"]) or r["iso_country"].strip().upper(),
            "iso_region": r["iso_region"].strip().upper(),
            "municipality": norm_text(r["municipality"]),
            "scheduled_service": r["scheduled_service"].strip().lower() == "yes",
            "icao": norm_code(r["icao_code"], 4),
            "iata": norm_code(r["iata_code"], 3),
            "gps_code": norm_code(r["gps_code"]),
            "local_code": norm_text(r["local_code"]).upper(),
            "wikipedia_link": r["wikipedia_link"].strip(),
            "home_link": r["home_link"].strip(),
            "keywords": norm_text(r["keywords"]),
        }
        a_by_id[rec["ourairports_id"]] = rec

    idx_icao, idx_ident, idx_gps, idx_iata = {}, {}, defaultdict(list), defaultdict(list)
    for rec in a_by_id.values():
        if rec["icao"]:
            idx_icao[rec["icao"]] = rec["ourairports_id"]
        idx_ident[rec["ident"]] = rec["ourairports_id"]
        if rec["gps_code"]:
            idx_gps[rec["gps_code"]].append(rec["ourairports_id"])
        if rec["iata"]:
            idx_iata[rec["iata"]].append(rec["ourairports_id"])

    # Spatial grid of non-excluded A records for proximity matching (0.5 deg cells)
    grid = defaultdict(list)
    for rec in a_by_id.values():
        if rec["facility_type"] in EXCLUDED_TYPES or not valid_coord(rec["lat"], rec["lon"]):
            continue
        grid[(int(math.floor(rec["lat"] * 2)), int(math.floor(rec["lon"] * 2)))].append(rec["ourairports_id"])

    def nearby(lat, lon, km):
        res = []
        ci, cj = int(math.floor(lat * 2)), int(math.floor(lon * 2))
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                for oid in grid.get((ci + di, cj + dj), []):
                    o = a_by_id[oid]
                    d = haversine_km(lat, lon, o["lat"], o["lon"])
                    if d <= km:
                        res.append((d, oid))
        return sorted(res)

    # ------------------------------------------------------------------ Match File B
    ambiguous = []
    b_match = {}           # ourairports_id -> B record
    b_only = []
    for i, r in enumerate(rows_b):
        b = {
            "row": i + 2,
            "iata": norm_code(r["iata"], 3),
            "icao": norm_code(r["icao"], 4),
            "name": norm_text(r["name"]),
            "municipality": norm_text(r["municipality"]),
            "served_city": norm_text(r["served_city"]),
            "country": norm_code(r["country"]) or r["country"].strip().upper(),
            "region": norm_text(r["region"]),
            "lat": to_float(r["latitude"]),
            "lon": to_float(r["longitude"]),
            "elevation_m": to_float(r["elevation_m"]),
            "size": r["size"].strip().lower(),
            "city_code": norm_code(r["city_code"], 3),
            "wikidata": r["wikidata"].strip(),
            "scheduled_flights": r["scheduled_flights"].strip().lower() == "yes",
        }
        if not valid_coord(b["lat"], b["lon"]):
            report["invalid_coordinates"].append({"source": "B", "row": b["row"], "iata": b["iata"]})

        cand, method = None, None
        if b["icao"]:
            if b["icao"] in idx_icao:
                cand, method = idx_icao[b["icao"]], "icao=icao_code"
            elif b["icao"] in idx_ident:
                cand, method = idx_ident[b["icao"]], "icao=ident"
            elif len(idx_gps.get(b["icao"], [])) == 1:
                cand, method = idx_gps[b["icao"]][0], "icao=gps_code"
        if cand is None and b["iata"]:
            opts = idx_iata.get(b["iata"], [])
            if len(opts) == 1:
                cand, method = opts[0], "iata"
            elif len(opts) > 1:
                ambiguous.append({**flag_row(b), "issue": "multiple File A rows share IATA", "candidates": ";".join(map(str, opts))})
        if cand is None and valid_coord(b["lat"], b["lon"]):
            near = [(d, oid) for d, oid in nearby(b["lat"], b["lon"], 3.0)
                    if name_key(a_by_id[oid]["name"]) and name_key(a_by_id[oid]["name"]) == name_key(b["name"])]
            if len(near) == 1:
                cand, method = near[0][1], "proximity+name"
            elif len(near) > 1:
                ambiguous.append({**flag_row(b), "issue": "several nearby File A airports with same name", "candidates": ";".join(str(o) for _, o in near)})

        if cand is None:
            b_only.append(b)
            report["match_methods"]["unmatched (kept as File B only)"] += 1
            continue

        a = a_by_id[cand]
        flags = []
        if valid_coord(b["lat"], b["lon"]) and valid_coord(a["lat"], a["lon"]):
            d = haversine_km(a["lat"], a["lon"], b["lat"], b["lon"])
            if d > 25:
                flags.append(f"coordinates differ by {d:.0f} km (File A position kept)")
            elif d > 5:
                flags.append(f"coordinates differ by {d:.1f} km")
        if b["iata"] and a["iata"] and b["iata"] != a["iata"]:
            flags.append(f"IATA conflict A={a['iata']} B={b['iata']}")
        if b["icao"] and a["icao"] and b["icao"] != a["icao"]:
            flags.append(f"ICAO conflict A={a['icao']} B={b['icao']}")
        if a["facility_type"] in EXCLUDED_TYPES:
            flags.append(f"File A marks facility as '{a['facility_type']}'")
        if cand in b_match:
            flags.append(f"File A row already matched by B row {b_match[cand]['row']}")
            ambiguous.append({**flag_row(b), "issue": "; ".join(flags), "candidates": str(cand)})
            b_only.append(b)  # keep it distinct rather than silently merge
            continue
        if flags:
            ambiguous.append({**flag_row(b), "issue": "; ".join(flags), "candidates": str(cand), "matched_via": method})
        report["match_methods"][method] += 1
        b["flags"] = flags
        b["method"] = method
        b_match[cand] = b

    # ------------------------------------------------------------------ Optional runways
    runway_ft = {}
    if os.path.exists(path_rw):
        rw = read_csv(path_rw)
        report["inputs"]["runways"] = {"path": "data/raw/runways.csv", "rows": len(rw), "sha256": sha256(path_rw)}
        for r in rw:
            if r.get("closed", "0").strip() == "1":
                continue
            try:
                ref = int(r["airport_ref"])
            except (KeyError, ValueError):
                continue
            ln = to_float(r.get("length_ft"))
            if ln is None:
                continue
            surf = (r.get("surface") or "").upper()
            paved = any(k in surf for k in ("ASP", "CON", "PEM", "BIT", "PAV", "TAR"))
            if not paved:
                ln = min(ln, 5499)  # unpaved strips capped at class 2 for jets
            runway_ft[ref] = max(runway_ft.get(ref, 0), ln)

    # ------------------------------------------------------------------ Build unified records
    out_rows = []
    excluded_by_type = Counter()
    for oid, a in a_by_id.items():
        if a["facility_type"] in EXCLUDED_TYPES:
            excluded_by_type[a["facility_type"]] += 1
            if oid in b_match:
                report["warnings"].append(f"File B airport {b_match[oid]['iata']} maps to File A facility typed '{a['facility_type']}'; excluded per File A classification.")
            continue
        if not valid_coord(a["lat"], a["lon"]):
            report["invalid_coordinates"].append({"source": "A", "id": oid, "ident": a["ident"]})
            excluded_by_type["invalid_coordinates"] += 1
            continue
        b = b_match.get(oid)
        out_rows.append(unify(a, b))
    for b in b_only:
        if not valid_coord(b["lat"], b["lon"]):
            continue
        out_rows.append(unify(None, b))

    # ------------------------------------------------------------------ Duplicate removal (never by municipality)
    dup_removed = []
    by_cell = defaultdict(list)
    for i, r in enumerate(out_rows):
        by_cell[(round(r["lat"], 1), round(r["lon"], 1))].append(i)
    drop = set()
    rank = {"large_airport": 4, "medium_airport": 3, "small_airport": 2, "seaplane_base": 1}
    for idxs in by_cell.values():
        for x in range(len(idxs)):
            for y in range(x + 1, len(idxs)):
                i, j = idxs[x], idxs[y]
                if i in drop or j in drop:
                    continue
                ri, rj = out_rows[i], out_rows[j]
                # Distinct real codes => distinct airports, always.
                if ri["iata"] and rj["iata"] and ri["iata"] != rj["iata"]:
                    continue
                if ri["icao"] and rj["icao"] and ri["icao"] != rj["icao"]:
                    continue
                if not name_key(ri["name"]) or name_key(ri["name"]) != name_key(rj["name"]):
                    continue
                if haversine_km(ri["lat"], ri["lon"], rj["lat"], rj["lon"]) > 2.0:
                    continue
                if ri["facility_type"] == "seaplane_base" or rj["facility_type"] == "seaplane_base":
                    continue  # a seaplane base next to a land airport is a distinct facility
                keep, lose = (i, j) if score_keep(ri, rank) >= score_keep(rj, rank) else (j, i)
                drop.add(lose)
                dup_removed.append({"kept_id": out_rows[keep]["id"], "kept_ident": out_rows[keep]["ident"],
                                    "removed_id": out_rows[lose]["id"], "removed_ident": out_rows[lose]["ident"],
                                    "name": out_rows[lose]["name"], "reason": "same normalized name within 2 km, no conflicting codes"})
    out_rows = [r for i, r in enumerate(out_rows) if i not in drop]

    # Uniqueness checks on codes that the game relies on
    for code in ("iata", "icao"):
        seen = Counter(r[code] for r in out_rows if r[code])
        for k, v in seen.items():
            if v > 1:
                report["warnings"].append(f"{code.upper()} {k} appears {v} times after merge; game uses airport id, codes are informational.")

    # ------------------------------------------------------------------ Tiers & compatibility
    for r in out_rows:
        assign_tier(r, hubs)
        assign_runway_class(r, runway_ft.get(r["ourairports_id"]) if r["ourairports_id"] else None)

    out_rows.sort(key=lambda r: r["id"])

    # ------------------------------------------------------------------ Write outputs
    cols = ["id", "ourairports_id", "ident", "icao", "iata", "gps_code", "local_code", "name", "municipality",
            "served_city", "iso_country", "iso_region", "region_name", "continent", "lat", "lon", "elevation_ft",
            "elevation_m", "facility_type", "scheduled_service", "b_size", "city_code", "wikidata",
            "wikipedia_link", "tier", "tier_basis", "network", "max_runway_class", "runway_basis", "longest_runway_ft",
            "data_sources", "match_method", "match_flags"]
    with open(os.path.join(out, "airports.csv"), "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        for r in out_rows:
            w.writerow({k: fmt(r.get(k)) for k in cols})

    with open(os.path.join(out, "ambiguous_matches.csv"), "w", newline="", encoding="utf-8") as fh:
        keys = ["b_row", "b_iata", "b_icao", "b_name", "issue", "candidates", "matched_via"]
        w = csv.DictWriter(fh, fieldnames=keys, extrasaction="ignore")
        w.writeheader()
        for a_ in ambiguous:
            w.writerow({k: a_.get(k, "") for k in keys})

    with open(os.path.join(out, "duplicates_removed.csv"), "w", newline="", encoding="utf-8") as fh:
        keys = ["kept_id", "kept_ident", "removed_id", "removed_ident", "name", "reason"]
        w = csv.DictWriter(fh, fieldnames=keys)
        w.writeheader()
        w.writerows(dup_removed)

    # Map payloads: network airports in one compact file, small fields in 10-degree tiles.
    network = [r for r in out_rows if r["network"]]
    with open(os.path.join(pub, "airports-network.json"), "w", encoding="utf-8") as fh:
        json.dump({"v": 1, "fields": ["id", "iata", "icao", "name", "city", "country", "lat", "lon", "tier", "cls", "continent"],
                   "rows": [compact(r) for r in network]}, fh, separators=(",", ":"), ensure_ascii=False)
    for f in os.listdir(os.path.join(pub, "ga")):
        os.remove(os.path.join(pub, "ga", f))
    tiles = defaultdict(list)
    for r in out_rows:
        if r["network"]:
            continue
        tiles[tile_key(r["lat"], r["lon"])].append(compact(r))
    for k, rows in tiles.items():
        with open(os.path.join(pub, "ga", f"{k}.json"), "w", encoding="utf-8") as fh:
            json.dump({"v": 1, "rows": rows}, fh, separators=(",", ":"), ensure_ascii=False)

    tiers = Counter(r["tier"] for r in out_rows)
    net_tiers = Counter(r["tier"] for r in network)
    summary = {
        "inputs": report["inputs"],
        "file_a_types": report["file_a_types"],
        "excluded_from_game": dict(excluded_by_type),
        "file_b_match_methods": dict(report["match_methods"]),
        "file_b_matched": len(b_match),
        "file_b_only_records": len(b_only),
        "ambiguous_or_flagged_matches": len(ambiguous),
        "duplicates_removed": len(dup_removed),
        "invalid_coordinates": report["invalid_coordinates"],
        "airports_imported": len(out_rows),
        "network_airports": len(network),
        "ga_tiles": len(tiles),
        "tiers_all": {str(k): tiers[k] for k in sorted(tiers)},
        "tiers_network": {str(k): net_tiers[k] for k in sorted(net_tiers)},
        "runway_class_counts": dict(Counter(r["max_runway_class"] for r in out_rows)),
        "runway_basis": dict(Counter(r["runway_basis"] for r in out_rows)),
        "warnings": report["warnings"],
    }
    with open(os.path.join(out, "import_report.json"), "w", encoding="utf-8") as fh:
        json.dump(summary, fh, indent=2, default=str)
    write_markdown_report(os.path.join(out, "import_report.md"), summary, ambiguous)
    print(json.dumps({k: summary[k] for k in ("airports_imported", "network_airports", "file_b_matched",
                                               "file_b_only_records", "ambiguous_or_flagged_matches",
                                               "duplicates_removed", "tiers_all", "tiers_network")}, indent=1))


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def flag_row(b):
    return {"b_row": b["row"], "b_iata": b["iata"], "b_icao": b["icao"], "b_name": b["name"]}


def unify(a, b):
    """Merge one File A record with its (optional) File B enrichment."""
    if a:
        elev_ft = a["elevation_ft"]
        if elev_ft is None and b and b["elevation_m"] is not None:
            elev_ft = b["elevation_m"] * FT_PER_M
        rec = {
            "id": a["ourairports_id"],
            "ourairports_id": a["ourairports_id"],
            "ident": a["ident"],
            "icao": a["icao"] or (b["icao"] if b else ""),
            "iata": a["iata"] or (b["iata"] if b else ""),
            "gps_code": a["gps_code"],
            "local_code": a["local_code"],
            "name": a["name"],
            "municipality": a["municipality"] or (b["municipality"] if b else ""),
            "served_city": (b["served_city"] if b and b["served_city"] else "") or a["municipality"],
            "iso_country": a["iso_country"],
            "iso_region": a["iso_region"],
            "region_name": b["region"] if b else "",
            "continent": a["continent"],
            "lat": round(a["lat"], 6),
            "lon": round(a["lon"], 6),
            "elevation_ft": None if elev_ft is None else int(round(elev_ft)),
            "facility_type": a["facility_type"],
            "scheduled_service": a["scheduled_service"] or bool(b and b["scheduled_flights"]),
            "b_size": b["size"] if b else "",
            "city_code": b["city_code"] if b else "",
            "wikidata": b["wikidata"] if b else "",
            "wikipedia_link": a["wikipedia_link"],
            "data_sources": "A+B" if b else "A",
            "match_method": b["method"] if b else "",
            "match_flags": " | ".join(b.get("flags", [])) if b else "",
        }
    else:
        # File B airport with no File A counterpart: keep it, id in a reserved range.
        rec = {
            "id": 9_000_000 + b["row"],
            "ourairports_id": None,
            "ident": b["icao"] or b["iata"],
            "icao": b["icao"], "iata": b["iata"], "gps_code": "", "local_code": "",
            "name": b["name"], "municipality": b["municipality"], "served_city": b["served_city"] or b["municipality"],
            "iso_country": b["country"], "iso_region": "", "region_name": b["region"], "continent": "",
            "lat": round(b["lat"], 6), "lon": round(b["lon"], 6),
            "elevation_ft": None if b["elevation_m"] is None else int(round(b["elevation_m"] * FT_PER_M)),
            "facility_type": {"large": "large_airport", "medium": "medium_airport"}.get(b["size"], "small_airport"),
            "scheduled_service": b["scheduled_flights"], "b_size": b["size"], "city_code": b["city_code"],
            "wikidata": b["wikidata"], "wikipedia_link": "", "data_sources": "B",
            "match_method": "", "match_flags": "no File A match",
        }
    rec["elevation_m"] = None if rec["elevation_ft"] is None else int(round(rec["elevation_ft"] / FT_PER_M))
    return rec


def score_keep(r, rank):
    return (rank.get(r["facility_type"], 0), r["data_sources"] != "A", bool(r["iata"]), bool(r["icao"]), -r["id"])


def assign_tier(r, hubs):
    """Simulated commercial importance (gameplay value, NOT traffic statistics)."""
    t, basis = 1, "default: local airfield"
    ft, sched, size = r["facility_type"], r["scheduled_service"], r["b_size"]
    if ft == "seaplane_base":
        t, basis = 1, "seaplane base"
    # File B 'size' mirrors File A's type almost 1:1, so it is recorded but not used to split tiers.
    # Extra signals: an 'International' designation and a File B metropolitan city code (multi-airport city).
    intl = bool(re.search(r"\b(international|internacional|international|intl|internationale|internazionale)\b",
                          r["name"], re.I))
    metro = bool(r["city_code"])
    if ft == "seaplane_base":
        pass
    elif ft == "large_airport":
        if sched and (intl or metro):
            t, basis = 4, "large airport, scheduled, international/metro designation"
        elif sched:
            t, basis = 3, "large airport, scheduled"
        else:
            t, basis = 2, "large airport, no scheduled service"
    elif ft == "medium_airport":
        if sched and (intl or metro):
            t, basis = 3, "medium airport, scheduled, international/metro designation"
        elif sched:
            t, basis = 2, "medium airport, scheduled"
        else:
            t, basis = 1, "medium airport, no scheduled service"
    elif ft == "small_airport":
        if sched and (intl or size in ("medium", "large")):
            t, basis = 2, "small airport, scheduled, international designation"
        else:
            t, basis = 1, "small airport" + (", scheduled" if sched else "")
    if r["iata"] in hubs and r["facility_type"] != "seaplane_base":
        t, basis = hubs[r["iata"]], "curated hub list (scripts/airports/hub_overrides.csv)"
    r["tier"] = t
    r["tier_basis"] = basis
    # Network airports generate passenger/cargo jobs and are shown at world zoom.
    r["network"] = bool(sched) and ft != "seaplane_base"


def assign_runway_class(r, longest_ft):
    if longest_ft:
        cls = next(c for ft_, c in RUNWAY_FT_FOR_CLASS if longest_ft >= ft_)
        r["longest_runway_ft"] = int(longest_ft)
        r["runway_basis"] = "runways.csv longest open runway"
    else:
        ft, t = r["facility_type"], r["tier"]
        if ft == "large_airport":
            cls = 5 if t >= 5 else 4
        elif ft == "medium_airport":
            cls = 3 if t >= 3 else 2
        elif ft == "small_airport":
            cls = 2 if t >= 2 else 1
        else:
            cls = 1
        r["longest_runway_ft"] = None
        r["runway_basis"] = "conservative gameplay rule (no runway data)"
    if r["facility_type"] == "seaplane_base":
        cls = 0  # no amphibious aircraft in the launch fleet
    # A380 / 747-8 style operations stay restricted to tier 5+ regardless of runway length
    if cls == 5 and r["tier"] < 5:
        cls = 4 if r.get("runway_basis", "").startswith("conservative") else cls
    r["max_runway_class"] = cls


def tile_key(lat, lon):
    return f"{int(math.floor(lat / 10)) * 10}_{int(math.floor(lon / 10)) * 10}"


def compact(r):
    return [r["id"], r["iata"] or None, r["icao"] or None, r["name"], r["served_city"] or r["municipality"],
            r["iso_country"], r["lat"], r["lon"], r["tier"], r["max_runway_class"], r["continent"] or None]


def fmt(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    return v


def write_markdown_report(path, s, ambiguous):
    L = ["# Airport import report", "",
         "Generated by `scripts/airports/build_airports.py`. Re-running with the same inputs reproduces this file.", "",
         "## Inputs", ""]
    for k, v in s["inputs"].items():
        if v:
            L.append(f"- **{k}**: `{v['path']}` - {v['rows']:,} rows - sha256 `{v['sha256'][:16]}...`")
        else:
            L.append(f"- **{k}**: not supplied (aircraft compatibility uses conservative gameplay rules)")
    L += ["", "## File A facility types", "", "| type | rows |", "|---|---|"]
    L += [f"| {k} | {v:,} |" for k, v in sorted(s["file_a_types"].items(), key=lambda x: -x[1])]
    L += ["", "## Excluded from the game database", "", "| reason | rows |", "|---|---|"]
    L += [f"| {k} | {v:,} |" for k, v in s["excluded_from_game"].items()]
    L += ["", "## File B matching", "", "| method | rows |", "|---|---|"]
    L += [f"| {k} | {v:,} |" for k, v in s["file_b_match_methods"].items()]
    L += ["", f"- Matched to File A: **{s['file_b_matched']:,}**",
          f"- Kept as File B-only airports: **{s['file_b_only_records']:,}**",
          f"- Flagged for review: **{s['ambiguous_or_flagged_matches']:,}** (see `ambiguous_matches.csv`)",
          f"- Duplicates collapsed: **{s['duplicates_removed']:,}** (see `duplicates_removed.csv`; never merged on municipality alone)",
          f"- Invalid coordinates: **{len(s['invalid_coordinates'])}**", "",
          "## Result", "",
          f"- Airports imported: **{s['airports_imported']:,}**",
          f"- Network airports (scheduled service, generate jobs, shown at world zoom): **{s['network_airports']:,}**",
          f"- Small-airfield map tiles: **{s['ga_tiles']:,}**", "",
          "| tier | all imported | network |", "|---|---|---|"]
    for t in sorted(set(s["tiers_all"]) | set(s["tiers_network"])):
        L.append(f"| {t} | {s['tiers_all'].get(t, 0):,} | {s['tiers_network'].get(t, 0):,} |")
    L += ["", "Tiers are **simulated commercial importance** for gameplay. Neither input file contains passenger "
          "traffic statistics. Tiers 5-6 come from a small curated list (`hub_overrides.csv`), the rest from "
          "facility type, scheduled-service flags and File B size.", "",
          "## Flagged matches (first 40)", "", "| B row | IATA | ICAO | name | issue |", "|---|---|---|---|---|"]
    for a in ambiguous[:40]:
        L.append(f"| {a['b_row']} | {a['b_iata']} | {a['b_icao']} | {a['b_name']} | {a['issue']} |")
    if s["warnings"]:
        L += ["", "## Warnings", ""] + [f"- {w}" for w in s["warnings"][:100]]
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(L) + "\n")


if __name__ == "__main__":
    sys.exit(main())
