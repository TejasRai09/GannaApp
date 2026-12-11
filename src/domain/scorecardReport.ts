import { DEFAULT_CENTER_MAPPING, parseBusinessDay, parseQuintals, recordField, uniqueReceiptRows } from './operatingData';
import type { CompleteDeliveryDay, DeliveryFigures } from './scorecardHistory';

export interface CentreForecast {
  date: string;
  centre: string;
  name: string | null;
  isGate: boolean;
  requirement: number | null;
  indent: number;
  recordedReceipt: number | null;
  mapping?: Readonly<Record<string, string>>;
}

export interface ScorecardRow {
  delivery_date: string;
  centre_id: string;
  centre_name: string;
  is_gate: number;
  requirement: number | null;
  actual_indent: number;
  actual_arrival: number;
  app_indent: number | null;
  model_receipt: number;
}

interface DayInputs {
  forecasts: Map<string, CentreForecast>;
  mapping: Readonly<Record<string, string>>;
  plant: Map<string, { name: string; quantity: number }>;
  receipts: Map<string, { name: string; quantity: number }>;
}

const dayAfter = (date: string, days: number) =>
  new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);

const winner = (plantMiss: number, modelMiss: number): NonNullable<DeliveryFigures['winner']> => {
  const gap = Math.abs(plantMiss) - Math.abs(modelMiss);
  return Math.abs(gap) < 0.005 ? 'tie' : gap > 0 ? 'app' : 'plant';
};

function addQuantity(target: DayInputs['plant'], row: object, mapping: DayInputs['mapping']) {
  const code = String(recordField(row, 'Code', 'c_Code') ?? '').trim();
  const qty = parseQuintals(recordField(row, 'Qty in Qtls', 'Qty'));
  if (!code || qty === null) return;
  const centre = mapping[code] || code;
  const previous = target.get(centre);
  const name = String(recordField(row, 'Center Name', 'Centre Name', 'Center', 'Centre') ?? centre);
  target.set(centre, { name: previous?.name ?? name, quantity: (previous?.quantity ?? 0) + qty });
}

export function buildScorecard(
  forecastRows: CentreForecast[],
  indents: object[],
  purchases: object[],
  today: string,
) {
  const days = new Map<string, DayInputs>();
  for (const forecast of forecastRows) {
    let entry = days.get(forecast.date);
    if (!entry) {
      entry = { forecasts: new Map(), mapping: forecast.mapping ?? DEFAULT_CENTER_MAPPING, plant: new Map(), receipts: new Map() };
      days.set(forecast.date, entry);
    }
    entry.forecasts.set(forecast.centre, forecast);
  }

  for (const row of indents) {
    const date = parseBusinessDay(recordField(row, 'Indent Date'));
    const input = date ? days.get(date) : undefined;
    if (input) addQuantity(input.plant, row, input.mapping);
  }

  const purchaseDays = new Set<string>();
  for (const row of uniqueReceiptRows(purchases)) {
    const purchased = parseBusinessDay(recordField(row, 'Purchase Date'));
    if (!purchased || purchased >= today) continue;
    purchaseDays.add(purchased);
    const date = parseBusinessDay(recordField(row, 'Indent Date'));
    const input = date ? days.get(date) : undefined;
    if (input) addQuantity(input.receipts, row, input.mapping);
  }

  const rows: ScorecardRow[] = [];
  const historyByDay: CompleteDeliveryDay[] = [];
  for (const [date, input] of [...days].sort(([a], [b]) => b.localeCompare(a))) {
    if (!input.plant.size || ![0, 1, 2, 3].every(offset => purchaseDays.has(dayAfter(date, offset)))) continue;
    const centres = new Set([...input.forecasts.keys(), ...input.plant.keys(), ...input.receipts.keys()]);
    const dayRows: ScorecardRow[] = [];
    let coveredRequirement = 0;
    let requirement = 0, ordered = 0, appOrdered = 0, arrived = 0, appArrived = 0;
    for (const centre of centres) {
      const forecast = input.forecasts.get(centre);
      const plant = input.plant.get(centre);
      const receipt = input.receipts.get(centre);
      const actualIndent = plant?.quantity ?? 0;
      const actualReceipt = receipt?.quantity ?? 0;
      const needed = forecast?.requirement ?? null;
      const modelIndent = forecast?.indent ?? null;
      const canCompare = needed !== null && needed > 0 && modelIndent !== null
        && actualIndent > 0 && (receipt !== undefined || forecast?.recordedReceipt === 0);
      // Where no delivery rate can be measured, retain the actual receipt in
      // both totals. Those centres contribute no estimated change.
      const modelReceipt = canCompare ? modelIndent * (actualReceipt / actualIndent) : actualReceipt;
      if (canCompare) coveredRequirement += needed;
      requirement += needed ?? 0;
      ordered += actualIndent;
      appOrdered += modelIndent ?? 0;
      arrived += actualReceipt;
      appArrived += modelReceipt;
      dayRows.push({
        delivery_date: date,
        centre_id: centre,
        centre_name: forecast?.name ?? plant?.name ?? receipt?.name ?? centre,
        is_gate: (forecast?.isGate ?? (centre === '1')) ? 1 : 0,
        requirement: needed,
        actual_indent: actualIndent,
        actual_arrival: actualReceipt,
        app_indent: modelIndent,
        model_receipt: modelReceipt,
      });
    }

    if (requirement <= 0 || coveredRequirement <= 0) continue;
    const plantMiss = arrived - requirement;
    const appMiss = appArrived - requirement;
    historyByDay.push({
      deliveryDate: date, closed: true, requirement, ordered, appOrdered, arrived, appArrived,
      plantMiss, appMiss, winner: winner(plantMiss, appMiss), coveragePct: Math.min(100, 100 * coveredRequirement / requirement),
    });
    rows.push(...dayRows.sort((a, b) => b.is_gate - a.is_gate || a.centre_name.localeCompare(b.centre_name)));
  }

  const overall = historyByDay.reduce((sum, day) => ({
    days: sum.days + 1,
    requirement: sum.requirement + day.requirement,
    ordered: sum.ordered + day.ordered,
    appOrdered: sum.appOrdered + day.appOrdered,
    arrived: sum.arrived + day.arrived,
    appArrived: sum.appArrived + day.appArrived,
    plantAbsError: sum.plantAbsError + Math.abs(day.plantMiss),
    appAbsError: sum.appAbsError + Math.abs(day.appMiss),
  }), { days: 0, requirement: 0, ordered: 0, appOrdered: 0, arrived: 0, appArrived: 0, plantAbsError: 0, appAbsError: 0 });

  return { overall, historyByDay, rows };
}
