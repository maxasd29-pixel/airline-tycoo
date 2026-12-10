# How to play (and the rules underneath)

## Your first hour

1. **Found an airline:** pick a tier 1–4 headquarters with scheduled service. You get $2,000,000 (simulated), two small commuter aircraft (or a Twin Otter plus a Cessna 172), your HQ, and up to four nearby stations.
2. **Dispatch Center:** pick an aircraft on the ground and you'll see passengers and cargo waiting at that airport. They are shared with every other airline in the world, so first come, first served. Tick jobs, choose a destination in your network, check the forecast profit, and dispatch.
3. **Connections:** a passenger bound for an airport you can't reach yet can be flown part of the way. They wait at the connecting airport, held for you, with their original destination unchanged, and pay out when you deliver them. Example: Charlotte → Atlanta → Miami.
4. **Consolidation bonus (+25 %):** fill every seat (or ≥ 95 % of a freighter's payload) with jobs that all end at this flight's destination.
5. **Grow:** open more stations (Airports page), buy or lease aircraft (Marketplace), and at company level 3 automate pairs with **scheduled routes**.

## Time

The default world runs at 12 game minutes per real minute, so a game day is 2 real hours. A 300 km Grand Caravan hop takes about 6–7 real minutes, plus a 15-game-minute (about 75 s) turnaround. Every player shares the same clock.

## Offline play

Flights in the air always land and pay out, even if nobody opens the game for weeks. Scheduled routes keep flying, and daily costs and loan or lease payments keep being charged, for **the world's offline limit** (default 48 real hours) after your last visit. Then your airline pauses until you come back. That keeps a long absence from draining your cash, and keeps an idle account from farming money forever.

## Economy rules (default values; all configurable per world)

- **Fares:** economy = $50 + $0.14/km up to 2,000 km, plus $0.09/km beyond. Premium economy ×1.6, business ×3, first ×5.
- **Cargo:** ($0.40 + $0.0006/km) per kg. Express ×1.6, perishable ×1.4, high-value ×2.2, mail ×1.2, industrial ×0.8.
- **Flight time:** distance ÷ cruise speed, plus climb/descent (6–28 game min by class), plus taxi.
- **Costs per flight** (charged at departure):
  - Fuel: burn × time × (0.9 + 0.1 × load) at $0.85/kg.
  - Crew: cockpit pay scales by aircraft class; long flights over 8 hours need an augmented crew.
  - Maintenance reserve: per block hour, higher for older airframes and poor condition.
  - Landing: per tonne MTOW, with a minimum by airport tier.
  - Handling: per passenger and per tonne, by tier.
- **Overheads:** $500 per day plus $150 per aircraft per day, and insurance at 0.5 % of fleet value per year.
- **Range:** the quoted range applies at the reference payload. Lighter loads gain up to +10 %. Aircraft can't fly beyond it.
- **Compatibility:** aircraft class must be ≤ the airport's class (see DATA.md).
- **Maintenance:** a warning appears at 80 % of the check interval, and the aircraft is **grounded** at 120 %. A check costs money and downtime and restores condition. Routes can auto-schedule checks.
- **Airport access:** opening a station costs $5k (tier 1) up to $3M (tier 6). It requires a company level and reputation, and the airport must be within your network reach (the larger of 1,500 km and your longest-range aircraft) of an existing station.
- **Loans:** your borrowing capacity is 60 % of owned fleet value, plus 3× trailing 30-day operating profit, plus $500k, minus existing debt. Interest is 6 % plus a risk premium based on reputation and leverage. Payments are monthly (every 30 game days). You can repay early.
- **Reputation (0–100):** rises slowly with on-time deliveries, and falls with late deliveries and scheduled cancellations. It affects scheduled demand share and airport access.
- **Levels:** XP = 10 per flight + passengers + cargo kg ÷ 200. Thresholds 300 / 1,500 / 6,000 / 20,000 / 60,000 / 160,000 / 400,000 / 1M / 2.5M. Levels gate aircraft (turboprops at L2–3, regional jets at L2–4, mainline narrowbodies at L4–6, widebodies at L6–9), airport tiers, and scheduled routes (L3).

## Jobs

Jobs only go to airports that at least one airline in the world has unlocked, and the Dispatch Center shows you only the ones heading to *your* airports (plus your own connecting passengers). New jobs appear every 30 game minutes (about 2.5 real minutes at 12×). Economy passengers wait 12–36 game hours, premium passengers 8–20, express cargo 6–12.

## Cabins, interiors and ACMI (Phase 3)

- **Cabin configuration** (Fleet → aircraft): split seats into economy, premium economy, business and first. Seats use space "units": 1, 1.3, 2.5 and 4.5 respectively, up to the type's maximum (`seats_max`). Business is available on regional jets and up, and first on widebodies only. Commuter aircraft and turboprops are economy-only. Changing the layout costs money (capital expenditure) and takes the aircraft out of service for 12–72 game hours.
- **Premium passengers** fill a seat in their class or better. If none is free they fly in a lower cabin and pay only the economy fare. On scheduled routes, premium cabins capture premium demand (up to about 16 % of travellers between major airports) at 1.6×, 3× and 5× the economy fare.
- **Interior upgrades:** Standard → Comfort → Premium. Each level adds +4 % passenger revenue, +8 % attractiveness against competitors on scheduled routes, and a little reputation per flight.
- **ACMI wet lease:** rent a crewed aircraft for 3, 7, 14 or 30 game days, paid up front. Crew and maintenance are included, so flights only pay fuel, landing and handling. You can wet-lease types up to one company level above yours, and the aircraft is returned automatically at the end of the term (a route it flew is suspended so you can reassign it).

## Scheduled routes

One aircraft flies A ↔ B continuously (optionally with a minimum interval between departures), selling tickets at your fare. Each departure's sales come from the pair's finite daily demand, split between every airline flying that pair by capacity, fare and reputation. If a departure would fall below your minimum load factor it's cancelled (with a small reputation hit). Six cancellations in a row suspend the route with a notification.

## Why bigger isn't automatically better

Big aircraft have the lowest cost per seat but the highest cost per trip. On thin markets they fly mostly empty: a 737-800 carrying 30 passengers on a 500 km sector loses money, while an ATR 42 on the same pair makes money. Use **Routes → Route analysis** to compare every compatible aircraft on a pair. It shows expected load factor, break-even load factor and daily profit, and explains the winner.

## Not built yet

Hubs and maintenance bases, gates, cabin-class configuration, codeshares and alliances, trading aircraft between players, AI airlines, world events and weather, cargo contracts, the full livery designer. They are marked in the UI and listed in the README.
