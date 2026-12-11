import { parseBusinessDay, parseQuintals, recordField, uniqueReceiptRows } from './operatingData';

const DAY_MS = 86_400_000;
const offsets = [0, 1, 2, 3];
const dayTime = (date: string) => Date.parse(`${date}T00:00:00Z`);
export const shiftDeliveryDate = (date: string, days: number) =>
  new Date(dayTime(date) + days * DAY_MS).toISOString().slice(0, 10);

export function decisionYardStockDate(decision: unknown): string | null {
  const date = parseBusinessDay(decision);
  return date ? shiftDeliveryDate(date, -1) : null;
}

export function yardStockForDecision(rows: object[], decision: unknown) {
  const date = decisionYardStockDate(decision);
  const row = date ? rows.find(item => parseBusinessDay(recordField(item, 'Date')) === date) : undefined;
  if (!row || !date) return null;
  return {
    date,
    gate: parseQuintals(recordField(row, 'Gate')),
    centre: parseQuintals(recordField(row, 'Centre', 'Center')),
  };
}

export function datedYardStock(rows: object[]) {
  const dates = new Set<string>();
  for (const row of rows) {
    const date = parseBusinessDay(recordField(row, 'Date'));
    if (date && parseQuintals(recordField(row, 'Gate')) !== null
        && parseQuintals(recordField(row, 'Centre', 'Center')) !== null) dates.add(date);
  }
  return dates;
}

interface ArrivalDay {
  received: number;
  expected: number | null;
  recorded: boolean;
}

export function summarizeDeliveryReceipts(purchases: object[], indents: object[], seasonStart: string | null, today: string) {
  const purchaseDays = new Set<string>();
  const arrivals = new Map<string, number[]>();
  let total = 0;
  let from = '';
  let through = '';
  for (const row of uniqueReceiptRows(purchases)) {
    const purchased = parseBusinessDay(recordField(row, 'Purchase Date'));
    const quantity = parseQuintals(recordField(row, 'Qty in Qtls', 'Qty'));
    if (!purchased || purchased >= today || quantity === null) continue;
    purchaseDays.add(purchased);
    if (!seasonStart || purchased >= seasonStart) {
      total += quantity;
      if (!from || purchased < from) from = purchased;
      if (purchased > through) through = purchased;
    }
    const delivery = parseBusinessDay(recordField(row, 'Indent Date'));
    if (!delivery || (seasonStart && delivery < seasonStart)) continue;
    const offset = Math.max(0, Math.min(3, (dayTime(purchased) - dayTime(delivery)) / DAY_MS));
    const days = arrivals.get(delivery) ?? [0, 0, 0, 0];
    days[offset] += quantity;
    arrivals.set(delivery, days);
  }

  const orders = new Map<string, number>();
  for (const row of indents) {
    const delivery = parseBusinessDay(recordField(row, 'Indent Date'));
    const quantity = parseQuintals(recordField(row, 'Qty in Qtls', 'Qty'));
    if (delivery && (!seasonStart || delivery >= seasonStart) && quantity !== null) {
      orders.set(delivery, (orders.get(delivery) ?? 0) + quantity);
    }
  }

  const dates = [...new Set([...orders.keys(), ...arrivals.keys()])].sort().reverse();
  const isClosed = (date: string) => offsets.every(offset => purchaseDays.has(shiftDeliveryDate(date, offset)));
  const recent = dates.filter(date => (orders.get(date) ?? 0) > 0 && arrivals.has(date) && isClosed(date)).slice(0, 7);
  const indented = recent.reduce((sum, date) => sum + orders.get(date)!, 0);
  const rates = indented > 0 ? offsets.map(offset =>
    recent.reduce((sum, date) => sum + (arrivals.get(date)?.[offset] ?? 0), 0) / indented) : null;
  const lastClosed = dates.find(isClosed);
  const firstOpen = through ? shiftDeliveryDate(through, -3) : seasonStart;
  const rows = dates.filter(date => date === lastClosed || (!firstOpen || date > firstOpen) && !isClosed(date)).map(date => {
    const seen = arrivals.get(date) ?? [0, 0, 0, 0];
    const order = orders.get(date) ?? null;
    const days = offsets.map((offset): ArrivalDay => {
      const arrivalDate = shiftDeliveryDate(date, offset);
      const recorded = purchaseDays.has(arrivalDate);
      const expected = !recorded && (!through || arrivalDate > through) && rates && order !== null && order > 0
        ? Math.max(0, order * rates[offset] - seen[offset]) : null;
      return { received: seen[offset], expected, recorded };
    });
    return { date, order, days, received: seen.reduce((sum, quantity) => sum + quantity, 0), closed: isClosed(date) };
  });

  return { purchases: through ? { total, from, through } : null, rows };
}
