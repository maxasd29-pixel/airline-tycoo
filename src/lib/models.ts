import catalog from '../data/aircraft.json';
import type { AircraftModel } from '../engine/flight';

export const MODELS: AircraftModel[] = catalog as AircraftModel[];
const map = new Map(MODELS.map((m) => [m.id, m]));

export function model(id: string | null | undefined): AircraftModel | undefined {
  return id ? map.get(id) : undefined;
}

export function modelName(id: string): string {
  const m = map.get(id);
  return m ? `${m.manufacturer} ${m.model}` : id;
}

export const CATEGORY_LABEL: Record<string, string> = {
  ga: 'General aviation',
  commuter: 'Commuter',
  turboprop: 'Regional turboprop',
  regional_jet: 'Regional jet',
  narrowbody: 'Narrowbody',
  widebody: 'Widebody',
  freighter: 'Freighter',
};

/** Fuel efficiency, litres... expressed as kg of fuel per seat (or per tonne) per 100 km. */
export function fuelEfficiency(m: AircraftModel): string {
  const perKm = m.fuel_kg_h / m.cruise_kmh;
  if (m.seats > 0) return `${((perKm * 100) / m.seats).toFixed(2)} kg/seat/100 km`;
  return `${((perKm * 100) / (m.cargo_kg / 1000)).toFixed(2)} kg/t/100 km`;
}
