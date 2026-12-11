const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export const DEFAULT_CENTER_MAPPING: Readonly<Record<string, string>> = Object.freeze({
  '26': '1', '27': '1', '36': '1', '37': '1', '38': '1', '135': '1',
});

export function parseBusinessDay(value: unknown): string | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : null;
  const text = typeof value === 'string' ? value.trim() : '';
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.exec(text);
  const local = /^(\d{1,2})[-/.\s]([A-Za-z]{3,9}|\d{1,2})[-/.\s](\d{2}|\d{4})(?: (?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?$/.exec(text);
  if (!iso && !local) return null;
  const [y, m, d] = iso ? iso.slice(1) : [local![3], local![2], local![1]];
  const month = /^\d+$/.test(m) ? Number(m) : MONTHS.indexOf(m.slice(0, 3).toLowerCase()) + 1;
  const date = `${y.length === 2 ? '20' + y : y}-${String(month).padStart(2, '0')}-${d.padStart(2, '0')}`;
  const time = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === date ? date : null;
}

export function parseQuintals(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.\d+)?$/.test(text)) return null;
  const number = Number(text.replace(/,/g, ''));
  return Number.isFinite(number) && number <= 1_000_000_000 ? number : null;
}

export function recordField(row: object, ...names: string[]): unknown {
  const normalized = names.map(name => name.toLowerCase().replace(/\s/g, ''));
  for (const [key, value] of Object.entries(row)) {
    if (value != null && value !== '' && normalized.includes(key.toLowerCase().replace(/\s/g, ''))) return value;
  }
  return undefined;
}

function receiptValues(row: object): string {
  const code = String(recordField(row, 'Code', 'c_Code') ?? '').trim();
  // Aggregate exports can legitimately carry several quantities for a centre
  // on one date. Compare exact aggregates rather than discarding the others.
  return JSON.stringify([code, parseBusinessDay(recordField(row, 'Purchase Date')),
    parseBusinessDay(recordField(row, 'Indent Date')), parseQuintals(recordField(row, 'Qty in Qtls', 'Qty')),
    String(recordField(row, 'No of Purchy') ?? '').trim()]);
}

export function receiptIdentity(row: object): string {
  const slip = recordField(row, 'Receipt ID', 'Purchase ID', 'Slip No', 'Weighment ID');
  if (slip == null) return receiptValues(row);
  return JSON.stringify([String(recordField(row, 'Code', 'c_Code') ?? '').trim(), 'transaction', String(slip).trim()]);
}

export function uniqueReceiptRows<T extends object>(rows: T[]): T[] {
  const seen = new Map<string, string>();
  return rows.filter(row => {
    const identity = receiptIdentity(row);
    const values = receiptValues(row);
    const previous = seen.get(identity);
    if (previous !== undefined) {
      if (previous !== values) throw new Error('Two receipts share a transaction ID but have different quantities or dates. Review the export.');
      return false;
    }
    seen.set(identity, values);
    return true;
  });
}

export function canonicalOperatingRows(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const dateFields = new Map([['date', 'Date'], ['indentdate', 'Indent Date'], ['purchasedate', 'Purchase Date']]);
  return rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => {
    const dateField = dateFields.get(key.toLowerCase().replace(/\s/g, ''));
    return dateField ? [dateField, parseBusinessDay(value) ?? value] : [key, value];
  })));
}

export function validateOperatingRows(type: string, rows: unknown[]): void {
  if (rows.length > 250_000) throw new Error('The file has more than 250,000 rows.');
  const receipts = new Set<string>();
  rows.forEach((value, index) => {
    const fail = (message: string): never => { throw new Error(`Row ${index + 1} ${message}`); };
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('must contain a data record.');
    const row = value as Record<string, unknown>;
    if (type === 'YARD_BALANCE') {
      if (!parseBusinessDay(recordField(row, 'Date')) || parseQuintals(recordField(row, 'Gate')) === null
          || parseQuintals(recordField(row, 'Centre', 'Center')) === null) fail('requires a valid Date and both yard balances.');
      return;
    }
    if (!String(recordField(row, 'Code', 'c_Code') ?? '').trim()) fail('is missing a centre code.');
    if (type === 'BONDING') {
      if (!String(recordField(row, 'Center', 'Center Name') ?? '').trim() || parseQuintals(recordField(row, 'Bonding')) === null) {
        fail('requires a centre name and a valid bonding quantity.');
      }
      return;
    }
    if (parseQuintals(recordField(row, 'Qty in Qtls', 'Qty')) === null) fail('has an invalid quantity.');
    const indentDay = recordField(row, 'Indent Date');
    if ((type === 'INDENT' || indentDay != null) && !parseBusinessDay(indentDay)) fail('has an invalid indent date.');
    if (type !== 'PURCHASE') return;
    if (!parseBusinessDay(recordField(row, 'Purchase Date'))) fail('has an invalid purchase date.');
    const identity = receiptIdentity(row);
    if (receipts.has(identity)) fail('duplicates a receipt or an identical receipt total in this file.');
    receipts.add(identity);
  });
}
