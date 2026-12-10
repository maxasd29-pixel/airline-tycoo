#!/usr/bin/env python3
"""
Aircraft catalog - single source of truth.

Generates:
  src/data/aircraft.json                         (frontend + engine tests)
  supabase/migrations/0006_aircraft_seed.sql     (idempotent UPSERT, never deletes)

REAL-WORLD REFERENCE FIELDS (approximate, rounded, reference configuration):
  seats          typical seating in the labelled reference configuration
  seats_max      certified/high-density maximum (cabin reconfiguration ceiling)
  cargo_kg       belly cargo available alongside a full passenger load (passenger types),
                 or maximum structural payload (freighters)
  range_km       practical range at the reference payload, with reserves
  cruise_kmh     typical cruise speed
  fuel_kg_h      typical block fuel flow (averaged over a representative sector)
  mtow_kg        maximum take-off weight
  intro_year     entry into service
  ref_value_musd approximate market value of a new (or, for out-of-production types, a
                 mid-life used) aircraft. Used ONLY to derive simulated prices.

SIMULATED GAMEPLAY FIELDS (balanced for the game, not real data):
  runway_class, turnaround_min, mx_interval_h, mx_cost_h_usd, reliability, unlock_level,
  and every price/lease value derived from ref_value_musd x world price scale.

Sources: manufacturer brochures, airport-planning documents and type-certificate data
sheets as commonly published (Airbus, Boeing, Embraer, Bombardier/De Havilland, ATR, Saab,
Textron, Pilatus, Viking, Dornier/RUAG, Let/Aircraft Industries, BN). Values were compiled
from general published figures and rounded; they have not been independently re-verified
line by line in this build. See docs/DATA.md.
"""
import json
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))

# id, manufacturer, family, model, category, silhouette,
# seats, seats_max, cfg, cargo_kg, range_km, cruise_kmh, fuel_kg_h, mtow_kg,
# runway_class, cockpit, cabin, turnaround_min, intro, status, ref_value_musd, unlock_level
T = [
 # ---------------- General aviation & commuter (runway class 1)
 ("c172", "Cessna", "Cessna 172", "172S Skyhawk", "ga", "single_highwing", 3, 3, "1 pilot + 3 passengers", 50, 1180, 226, 23, 1157, 1, 1, 0, 10, 1956, "in_production", 0.45, 1),
 ("c208", "Cessna", "Cessna 208", "208 Caravan 675", "commuter", "utility_single", 9, 9, "9 commuter seats", 350, 1200, 344, 165, 3629, 1, 1, 0, 15, 1985, "in_production", 2.3, 1),
 ("c208b", "Cessna", "Cessna 208", "208B Grand Caravan EX", "commuter", "utility_single", 12, 13, "12 commuter seats", 450, 1100, 344, 180, 3985, 1, 1, 0, 15, 1986, "in_production", 2.8, 1),
 ("pc12", "Pilatus", "PC-12", "PC-12 NGX", "commuter", "utility_single", 9, 9, "9 commuter seats", 200, 2400, 528, 180, 4740, 1, 1, 0, 15, 1994, "in_production", 5.5, 1),
 ("be200", "Beechcraft", "King Air", "King Air 200", "commuter", "twin_turboprop_small", 8, 9, "8 seats, 2 crew", 150, 1800, 500, 270, 5670, 1, 2, 0, 15, 1974, "out_of_production", 3.0, 1),
 ("be350", "Beechcraft", "King Air", "King Air 350i", "commuter", "twin_turboprop_small", 9, 11, "9 seats, 2 crew", 200, 2300, 556, 300, 6804, 1, 2, 0, 15, 1990, "in_production", 8.0, 1),
 ("bn2", "Britten-Norman", "Islander", "BN-2B Islander", "commuter", "twin_piston_highwing", 9, 9, "9 seats", 150, 1100, 274, 75, 2994, 1, 1, 0, 12, 1967, "in_production", 1.8, 1),
 ("dhc6", "De Havilland Canada", "DHC-6", "DHC-6 Twin Otter Series 400", "commuter", "twin_turboprop_highwing", 19, 20, "19 commuter seats", 300, 900, 337, 300, 5670, 1, 2, 0, 15, 1966, "in_production", 7.0, 1),
 ("do228", "Dornier", "Do 228", "Do 228NG", "commuter", "twin_turboprop_highwing", 19, 19, "19 commuter seats", 300, 1100, 413, 330, 6575, 1, 2, 0, 15, 1982, "in_production", 8.0, 1),
 ("l410", "Let", "L-410", "L-410 UVP-E20 Turbolet", "commuter", "twin_turboprop_highwing", 19, 19, "19 commuter seats", 300, 1300, 311, 300, 6600, 1, 2, 0, 15, 1970, "in_production", 6.0, 1),
 # ---------------- Regional turboprops (class 2)
 ("at46", "ATR", "ATR 42", "ATR 42-600", "turboprop", "regional_turboprop", 48, 50, "48 seats single class", 600, 1320, 535, 560, 18600, 2, 2, 1, 20, 2012, "in_production", 19.0, 2),
 ("at76", "ATR", "ATR 72", "ATR 72-600", "turboprop", "regional_turboprop", 70, 78, "70 seats single class", 800, 1520, 510, 750, 23000, 2, 2, 2, 25, 2011, "in_production", 26.0, 3),
 ("dh8a", "De Havilland Canada", "Dash 8", "Dash 8-100", "turboprop", "regional_turboprop", 37, 39, "37 seats single class", 450, 1550, 491, 580, 15650, 2, 2, 1, 20, 1984, "out_of_production", 4.0, 2),
 ("dh8c", "De Havilland Canada", "Dash 8", "Dash 8-300", "turboprop", "regional_turboprop", 50, 56, "50 seats single class", 550, 1550, 528, 700, 19505, 2, 2, 1, 20, 1989, "out_of_production", 7.0, 2),
 ("dh8d", "De Havilland Canada", "Dash 8", "Dash 8-400 (Q400)", "turboprop", "regional_turboprop", 78, 90, "78 seats single class", 900, 2040, 667, 1050, 29257, 2, 2, 2, 25, 2000, "out_of_production", 22.0, 3),
 ("sf34", "Saab", "Saab 340", "Saab 340B", "turboprop", "regional_turboprop", 34, 36, "34 seats single class", 400, 1500, 467, 480, 13155, 2, 2, 1, 20, 1984, "out_of_production", 3.0, 2),
 ("sb20", "Saab", "Saab 2000", "Saab 2000", "turboprop", "regional_turboprop", 50, 58, "50 seats single class", 600, 2200, 665, 900, 22800, 2, 2, 1, 20, 1994, "out_of_production", 5.0, 3),
 ("f50", "Fokker", "Fokker 50", "Fokker 50", "turboprop", "regional_turboprop", 50, 58, "50 seats single class", 600, 2000, 500, 650, 20820, 2, 2, 1, 20, 1987, "out_of_production", 4.0, 2),
 # ---------------- Regional jets (class 3)
 ("crj2", "Bombardier", "CRJ", "CRJ-200", "regional_jet", "regional_jet", 50, 50, "50 seats single class", 500, 2800, 786, 1350, 24040, 3, 2, 1, 25, 1996, "out_of_production", 6.0, 2),
 ("crj7", "Bombardier", "CRJ", "CRJ-700", "regional_jet", "regional_jet", 70, 78, "70 seats two class", 900, 2650, 829, 1600, 34019, 3, 2, 2, 30, 2001, "out_of_production", 18.0, 3),
 ("crj9", "Bombardier", "CRJ", "CRJ-900", "regional_jet", "regional_jet", 76, 90, "76 seats two class", 1000, 2950, 829, 1750, 38330, 3, 2, 2, 30, 2003, "out_of_production", 22.0, 3),
 ("crjx", "Bombardier", "CRJ", "CRJ-1000", "regional_jet", "regional_jet", 97, 104, "97 seats two class", 1100, 3000, 829, 1950, 41640, 3, 2, 2, 30, 2010, "out_of_production", 24.0, 4),
 ("e135", "Embraer", "ERJ", "ERJ-135", "regional_jet", "regional_jet", 37, 37, "37 seats single class", 400, 3100, 833, 1150, 20000, 3, 2, 1, 25, 1999, "out_of_production", 4.0, 2),
 ("e145", "Embraer", "ERJ", "ERJ-145", "regional_jet", "regional_jet", 50, 50, "50 seats single class", 500, 2870, 833, 1300, 22000, 3, 2, 1, 25, 1996, "out_of_production", 6.0, 2),
 ("e170", "Embraer", "E-Jet", "E170", "regional_jet", "regional_jet_wing", 72, 78, "72 seats two class", 1200, 3700, 830, 1900, 37200, 3, 2, 2, 30, 2004, "in_production", 28.0, 3),
 ("e175", "Embraer", "E-Jet", "E175", "regional_jet", "regional_jet_wing", 76, 88, "76 seats two class", 1300, 3700, 830, 2000, 38790, 3, 2, 2, 30, 2005, "in_production", 32.0, 3),
 ("e190", "Embraer", "E-Jet", "E190", "regional_jet", "regional_jet_wing", 100, 114, "100 seats two class", 1500, 4300, 830, 2350, 51800, 3, 2, 2, 35, 2005, "out_of_production", 30.0, 4),
 ("e195", "Embraer", "E-Jet", "E195", "regional_jet", "regional_jet_wing", 116, 124, "116 seats two class", 1600, 4000, 830, 2500, 52290, 3, 2, 3, 35, 2006, "out_of_production", 32.0, 4),
 ("e290", "Embraer", "E-Jet E2", "E190-E2", "regional_jet", "regional_jet_wing", 104, 114, "104 seats two class", 1500, 5250, 833, 2050, 56400, 3, 2, 3, 35, 2018, "in_production", 55.0, 4),
 ("e295", "Embraer", "E-Jet E2", "E195-E2", "regional_jet", "regional_jet_wing", 132, 146, "132 seats two class", 1800, 4800, 833, 2200, 61500, 3, 2, 3, 35, 2019, "in_production", 60.0, 4),
 # ---------------- Narrowbody
 ("bcs1", "Airbus", "A220", "A220-100", "narrowbody", "narrowbody", 115, 135, "115 seats two class", 1800, 6390, 829, 1950, 63100, 3, 2, 3, 35, 2016, "in_production", 38.0, 4),
 ("bcs3", "Airbus", "A220", "A220-300", "narrowbody", "narrowbody", 140, 160, "140 seats two class", 2200, 6300, 829, 2150, 70900, 3, 2, 3, 35, 2016, "in_production", 45.0, 4),
 ("a318", "Airbus", "A320ceo family", "A318", "narrowbody", "narrowbody", 107, 132, "107 seats two class", 1500, 5750, 829, 2300, 68000, 3, 2, 3, 35, 2003, "out_of_production", 12.0, 4),
 ("a319", "Airbus", "A320ceo family", "A319", "narrowbody", "narrowbody", 124, 156, "124 seats two class", 2000, 6950, 829, 2400, 75500, 3, 2, 3, 35, 1996, "out_of_production", 18.0, 4),
 ("a320", "Airbus", "A320ceo family", "A320", "narrowbody", "narrowbody", 150, 180, "150 seats two class", 2500, 6150, 829, 2500, 78000, 3, 2, 4, 40, 1988, "out_of_production", 25.0, 5),
 ("a321", "Airbus", "A320ceo family", "A321", "narrowbody", "narrowbody", 185, 220, "185 seats two class", 3500, 5950, 829, 3000, 93500, 4, 2, 4, 45, 1994, "out_of_production", 32.0, 6),
 ("a19n", "Airbus", "A320neo family", "A319neo", "narrowbody", "narrowbody", 126, 160, "126 seats two class", 2000, 6850, 829, 2100, 75500, 3, 2, 3, 35, 2019, "in_production", 48.0, 4),
 ("a20n", "Airbus", "A320neo family", "A320neo", "narrowbody", "narrowbody", 165, 194, "165 seats two class", 2500, 6300, 829, 2200, 79000, 3, 2, 4, 40, 2016, "in_production", 52.0, 5),
 ("a21n", "Airbus", "A320neo family", "A321neo", "narrowbody", "narrowbody", 194, 244, "194 seats two class", 3500, 6500, 829, 2600, 97000, 4, 2, 4, 45, 2017, "in_production", 60.0, 6),
 ("a21l", "Airbus", "A320neo family", "A321LR", "narrowbody", "narrowbody", 180, 220, "180 seats two class (long-range cabin)", 2500, 7400, 829, 2650, 97000, 4, 2, 4, 45, 2018, "in_production", 64.0, 6),
 ("a21x", "Airbus", "A320neo family", "A321XLR", "narrowbody", "narrowbody", 180, 220, "180 seats two class (long-range cabin)", 2000, 8700, 829, 2700, 101000, 4, 2, 4, 45, 2024, "in_production", 70.0, 7),
 ("b712", "Boeing", "717", "717-200", "narrowbody", "narrowbody_ttail", 106, 117, "106 seats two class", 1400, 3000, 811, 2300, 54885, 3, 2, 3, 35, 1999, "out_of_production", 8.0, 4),
 ("b737", "Boeing", "737 Next Generation", "737-700", "narrowbody", "narrowbody", 128, 149, "128 seats two class", 2000, 6370, 828, 2300, 70080, 3, 2, 3, 35, 1998, "out_of_production", 18.0, 4),
 ("b738", "Boeing", "737 Next Generation", "737-800", "narrowbody", "narrowbody", 162, 189, "162 seats two class", 2500, 5436, 828, 2500, 79010, 3, 2, 4, 40, 1998, "out_of_production", 24.0, 5),
 ("b739", "Boeing", "737 Next Generation", "737-900ER", "narrowbody", "narrowbody", 178, 220, "178 seats two class", 3000, 5460, 828, 2650, 85139, 4, 2, 4, 45, 2007, "out_of_production", 28.0, 5),
 ("b38m", "Boeing", "737 MAX", "737 MAX 8", "narrowbody", "narrowbody", 162, 210, "162 seats two class", 2500, 6570, 839, 2150, 82191, 3, 2, 4, 40, 2017, "in_production", 55.0, 5),
 ("b39m", "Boeing", "737 MAX", "737 MAX 9", "narrowbody", "narrowbody", 178, 220, "178 seats two class", 3000, 6570, 839, 2300, 88314, 4, 2, 4, 45, 2018, "in_production", 58.0, 5),
 ("b752", "Boeing", "757", "757-200", "narrowbody", "narrowbody", 200, 239, "200 seats two class", 4000, 7250, 850, 3250, 115680, 4, 2, 5, 50, 1983, "out_of_production", 10.0, 6),
 ("b753", "Boeing", "757", "757-300", "narrowbody", "narrowbody", 243, 295, "243 seats two class", 4500, 6295, 850, 3600, 123600, 4, 2, 5, 55, 1999, "out_of_production", 12.0, 6),
 ("md82", "McDonnell Douglas", "MD-80", "MD-82", "narrowbody", "narrowbody_ttail", 155, 172, "155 seats two class", 2000, 3800, 811, 3300, 67812, 3, 2, 4, 40, 1981, "out_of_production", 3.0, 4),
 ("md90", "McDonnell Douglas", "MD-90", "MD-90-30", "narrowbody", "narrowbody_ttail", 153, 172, "153 seats two class", 2000, 3860, 811, 3000, 70760, 3, 2, 4, 40, 1995, "out_of_production", 5.0, 4),
 # ---------------- Widebody
 ("a306", "Airbus", "A300", "A300-600R", "widebody", "widebody_twin", 266, 361, "266 seats two class", 12000, 7500, 830, 5800, 171700, 4, 2, 7, 75, 1988, "out_of_production", 8.0, 6),
 ("a310", "Airbus", "A310", "A310-300", "widebody", "widebody_twin", 220, 280, "220 seats two class", 9000, 9600, 830, 5000, 164000, 4, 2, 6, 70, 1985, "out_of_production", 6.0, 6),
 ("a332", "Airbus", "A330ceo", "A330-200", "widebody", "widebody_twin", 247, 406, "247 seats two class", 14000, 13450, 871, 5700, 242000, 4, 2, 8, 80, 1998, "out_of_production", 45.0, 7),
 ("a333", "Airbus", "A330ceo", "A330-300", "widebody", "widebody_twin", 277, 440, "277 seats two class", 16000, 11750, 871, 6000, 242000, 4, 2, 9, 85, 1994, "out_of_production", 50.0, 7),
 ("a338", "Airbus", "A330neo", "A330-800", "widebody", "widebody_twin", 257, 406, "257 seats three class", 14000, 15094, 871, 5200, 251000, 4, 2, 8, 80, 2020, "in_production", 110.0, 7),
 ("a339", "Airbus", "A330neo", "A330-900", "widebody", "widebody_twin", 287, 460, "287 seats three class", 16000, 13334, 871, 5600, 251000, 4, 2, 9, 85, 2018, "in_production", 120.0, 7),
 ("a343", "Airbus", "A340", "A340-300", "widebody", "widebody_quad", 277, 440, "277 seats three class", 15000, 13700, 871, 6700, 276500, 4, 2, 9, 85, 1993, "out_of_production", 10.0, 7),
 ("a346", "Airbus", "A340", "A340-600", "widebody", "widebody_quad", 326, 475, "326 seats three class", 18000, 14450, 871, 8000, 380000, 5, 2, 10, 95, 2002, "out_of_production", 18.0, 8),
 ("a359", "Airbus", "A350", "A350-900", "widebody", "widebody_twin", 315, 440, "315 seats three class", 20000, 15000, 903, 6000, 283000, 4, 2, 10, 90, 2015, "in_production", 150.0, 8),
 ("a35k", "Airbus", "A350", "A350-1000", "widebody", "widebody_twin", 369, 480, "369 seats three class", 23000, 16100, 903, 7000, 322000, 5, 2, 12, 100, 2018, "in_production", 170.0, 8),
 ("a388", "Airbus", "A380", "A380-800", "widebody", "a380", 525, 853, "525 seats three class", 15000, 15000, 903, 11500, 575000, 5, 2, 20, 120, 2007, "out_of_production", 90.0, 9),
 ("b763", "Boeing", "767", "767-300ER", "widebody", "widebody_twin", 240, 351, "240 seats two class", 12000, 11070, 851, 5000, 186880, 4, 2, 7, 75, 1988, "out_of_production", 20.0, 6),
 ("b764", "Boeing", "767", "767-400ER", "widebody", "widebody_twin", 245, 375, "245 seats two class", 13000, 10415, 851, 5400, 204000, 4, 2, 7, 75, 2000, "out_of_production", 22.0, 6),
 ("b772", "Boeing", "777", "777-200ER", "widebody", "widebody_twin", 301, 440, "301 seats three class", 20000, 13080, 892, 7500, 297560, 5, 2, 10, 95, 1997, "out_of_production", 35.0, 8),
 ("b77l", "Boeing", "777", "777-200LR", "widebody", "widebody_twin", 301, 440, "301 seats three class", 17000, 15843, 892, 7800, 347815, 5, 2, 10, 95, 2006, "out_of_production", 55.0, 8),
 ("b77w", "Boeing", "777", "777-300ER", "widebody", "widebody_twin", 365, 550, "365 seats three class", 24000, 13650, 892, 8800, 351500, 5, 2, 12, 105, 2004, "out_of_production", 80.0, 8),
 ("b788", "Boeing", "787", "787-8", "widebody", "widebody_twin", 242, 359, "242 seats two class", 14000, 13530, 903, 5400, 227930, 4, 2, 8, 80, 2011, "in_production", 120.0, 7),
 ("b789", "Boeing", "787", "787-9", "widebody", "widebody_twin", 290, 406, "290 seats two class", 17000, 14010, 903, 5800, 254011, 4, 2, 9, 85, 2014, "in_production", 145.0, 7),
 ("b78x", "Boeing", "787", "787-10", "widebody", "widebody_twin", 330, 440, "330 seats two class", 19000, 11750, 903, 6300, 254011, 4, 2, 10, 90, 2018, "in_production", 160.0, 8),
 ("b744", "Boeing", "747", "747-400", "widebody", "jumbo", 416, 660, "416 seats three class", 18000, 13450, 913, 11000, 396890, 5, 2, 14, 110, 1989, "out_of_production", 15.0, 8),
 ("b748", "Boeing", "747", "747-8 Intercontinental", "widebody", "jumbo", 410, 605, "410 seats three class", 20000, 14320, 917, 10500, 447700, 5, 2, 14, 110, 2012, "out_of_production", 110.0, 9),
 # ---------------- Freighters (cargo_kg = structural payload)
 ("c408f", "Cessna", "SkyCourier", "408 SkyCourier Freighter", "freighter", "twin_turboprop_highwing", 0, 0, "freighter", 2700, 1100, 395, 300, 8618, 1, 1, 0, 20, 2022, "in_production", 6.5, 1),
 ("at76f", "ATR", "ATR 72", "ATR 72-600F", "freighter", "regional_turboprop", 0, 0, "freighter", 9000, 1300, 510, 760, 23000, 2, 2, 0, 35, 2021, "in_production", 28.0, 3),
 ("b738f", "Boeing", "737 Next Generation", "737-800BCF", "freighter", "narrowbody", 0, 0, "freighter (converted)", 23900, 3700, 828, 2600, 79010, 3, 2, 0, 50, 2018, "in_production", 20.0, 5),
 ("b752f", "Boeing", "757", "757-200F", "freighter", "narrowbody", 0, 0, "freighter", 39000, 4800, 850, 3300, 115680, 4, 2, 0, 60, 1987, "out_of_production", 14.0, 6),
 ("b763f", "Boeing", "767", "767-300F", "freighter", "widebody_twin", 0, 0, "freighter", 52700, 6000, 851, 5000, 186880, 4, 2, 0, 75, 1995, "in_production", 100.0, 7),
 ("b77f", "Boeing", "777", "777F", "freighter", "widebody_twin", 0, 0, "freighter", 102000, 9070, 892, 7800, 347815, 5, 2, 0, 100, 2009, "in_production", 175.0, 8),
 ("b744f", "Boeing", "747", "747-400F", "freighter", "jumbo", 0, 0, "freighter", 112600, 8230, 913, 11000, 396890, 5, 2, 0, 110, 1993, "out_of_production", 30.0, 8),
 ("b748f", "Boeing", "747", "747-8F", "freighter", "jumbo", 0, 0, "freighter", 132600, 7630, 908, 10800, 447700, 5, 2, 0, 110, 2011, "out_of_production", 150.0, 9),
 ("a332f", "Airbus", "A330ceo", "A330-200F", "freighter", "widebody_twin", 0, 0, "freighter", 70000, 7400, 871, 5700, 233000, 4, 2, 0, 80, 2010, "out_of_production", 60.0, 7),
 ("md11f", "McDonnell Douglas", "MD-11", "MD-11F", "freighter", "trijet", 0, 0, "freighter", 91600, 6700, 876, 8000, 286000, 5, 3, 0, 100, 1991, "out_of_production", 12.0, 7),
]

# Simulated maintenance/reliability profile by category: (interval_h, downtime_h, base_cost_per_bh_usd, reliability)
MX = {
    "ga": (100, 4, 60, 0.985), "commuter": (200, 6, 140, 0.98), "turboprop": (400, 8, 380, 0.975),
    "regional_jet": (500, 10, 560, 0.975), "narrowbody": (600, 12, 800, 0.98), "widebody": (800, 18, 1800, 0.98),
    "freighter": (600, 14, 1400, 0.975),
}


def build():
    out = []
    for t in T:
        (aid, mfr, family, model, cat, sil, seats, seats_max, cfg, cargo, rng, spd, fuel, mtow,
         rcls, cockpit, cabin, tat, intro, status, value, lvl) = t
        interval, downtime, mxc, rel = MX[cat]
        # Older out-of-production types: cheaper to buy, costlier to keep flying (simulated).
        age_factor = 1.0 + max(0, 2005 - intro) * 0.015 if status == "out_of_production" else 1.0
        size_factor = max(0.25, (mtow / 79000) ** 0.6)
        mx_cost = round(mxc * (size_factor if cat not in ("ga", "commuter") else 1.0) * age_factor)
        if cat == "ga":
            mx_cost = 45
        reliability = round(rel - (0.01 if status == "out_of_production" and intro < 1995 else 0), 3)
        out.append({
            "id": aid, "manufacturer": mfr, "family": family, "model": model, "category": cat,
            "silhouette": sil, "seats": seats, "seats_max": seats_max, "reference_config": cfg,
            "cargo_kg": cargo, "range_km": rng, "cruise_kmh": spd, "fuel_kg_h": fuel, "mtow_kg": mtow,
            "runway_class": rcls, "crew_cockpit": cockpit, "crew_cabin": cabin,
            "turnaround_min": tat, "intro_year": intro, "production_status": status,
            "availability": "new_and_used" if status == "in_production" else "used_only",
            "ref_value_musd": value, "unlock_level": lvl,
            "mx_interval_h": interval, "mx_downtime_h": downtime, "mx_cost_bh_usd": mx_cost,
            "reliability": reliability,
            "spec_source": "Manufacturer published data (brochures / airport planning / TCDS), rounded; reference configuration as labelled",
            "simulated_fields": ["runway_class", "turnaround_min", "mx_interval_h", "mx_downtime_h", "mx_cost_bh_usd", "reliability", "unlock_level", "ref_value_musd->prices"],
        })
    return out


def sql_literal(v):
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return repr(v)
    if isinstance(v, list):
        return "array[" + ",".join(sql_literal(x) for x in v) + "]::text[]"
    return "'" + str(v).replace("'", "''") + "'"


def main():
    data = build()
    ids = [d["id"] for d in data]
    assert len(ids) == len(set(ids)), "duplicate aircraft id"
    os.makedirs(os.path.join(ROOT, "src", "data"), exist_ok=True)
    with open(os.path.join(ROOT, "src", "data", "aircraft.json"), "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=1)
    cols = ["id", "manufacturer", "family", "model", "category", "silhouette", "seats", "seats_max",
            "reference_config", "cargo_kg", "range_km", "cruise_kmh", "fuel_kg_h", "mtow_kg", "runway_class",
            "crew_cockpit", "crew_cabin", "turnaround_min", "intro_year", "production_status", "availability",
            "ref_value_musd", "unlock_level", "mx_interval_h", "mx_downtime_h", "mx_cost_bh_usd", "reliability",
            "spec_source", "simulated_fields"]
    lines = ["-- GENERATED by scripts/aircraft/aircraft_catalog.py - do not edit by hand.",
             "-- Idempotent: inserts new models and updates existing ones; never deletes (owned aircraft reference models).",
             f"insert into public.aircraft_models ({', '.join(cols)}) values"]
    rows = []
    for d in data:
        rows.append("  (" + ", ".join(sql_literal(d[c]) for c in cols) + ")")
    lines.append(",\n".join(rows))
    lines.append("on conflict (id) do update set " + ", ".join(f"{c} = excluded.{c}" for c in cols if c != "id") + ";")
    with open(os.path.join(ROOT, "supabase", "migrations", "20261209000600_aircraft_seed.sql"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    cats = {}
    for d in data:
        cats[d["category"]] = cats.get(d["category"], 0) + 1
    print(len(data), "aircraft", cats)


if __name__ == "__main__":
    main()
