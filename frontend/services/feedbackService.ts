import { parseBusinessDay, parseQuintals, recordField, receiptIdentity } from '../../src/domain/operatingData';
import { isPadIndent } from './indentPadParser';
/**
 * Version 2 feedback loop — client for /api/feedback.
 *
 * What gets compared is the FORECAST, not the order. The indent is the plant
 * team's own decision, so recording their indent number measured nothing; the
 * prediction hidden inside an indent is "if we order this much, how much cane
 * will actually come in?". That is what the model predicts, and the one thing
 * both sides can be judged on.
 *
 * Recorded per centre per delivery day:
 *   1. the app's recommendation, and the arrival it expects against it
 *      (saved automatically after each run)
 *   2. the cane the plant team expects to arrive, the order their expectation
 *      assumes, and why they differ  (entered by hand, only where they differ)
 *   3. what was actually indented
 *   4. what actually arrived         (known three days later)
 *
 * Both forecasts are scored against (4), never against each other, and never
 * against (3) — the order is a decision, only the arrival is a fact.
 */
import { apiFetch } from './apiClient';
import type { IndentResultRow } from '../types';

export interface ReasonCode {
  code: string;
  label: string;
}

export interface LedgerRow {
  delivery_date: string;
  centre_id: string;
  centre_name: string | null;
  is_gate: 0 | 1;
  app_indent: string | null;
  app_expected_arrival: string | null;
  excel_indent: string | null;
  plant_indent: string | null;
  plant_expected_arrival: string | null;
  plant_basis_indent: string | null;
  reason_code: string | null;
  reason_note: string | null;
  saw_recommendation: 0 | 1 | null;
  actual_indent: string | null;
  actual_arrival: string | null;
  requirement: string | null;
  d1_weight: string | null;
  ml_maturity: string | null;
  week_of_season: number | null;
}

/**
 * One delivery day, both ordering decisions measured against the requirement.
 *
 *   requirement  what the mill needed
 *   ordered      what the plant team actually indented
 *   arrived      what actually turned up against that order
 *   appOrdered   what the app said to order
 *   appArrived   what the app's order WOULD have brought, at the yield
 *                actually observed that day
 */
export interface ScorecardDay {
  deliveryDate: string;
  centres: number;
  requirement: number;
  ordered: number;
  appOrdered: number;
  arrived: number;
  appArrived: number;
  /** Signed: positive means more cane than needed, negative means short. */
  plantMiss: number;
  appMiss: number;
  winner: 'app' | 'plant' | 'tie';
  /** What the app expected the plant team's own indent to bring: indent x the app's arrival rate. */
  mlPredicted: number;
}

export interface ScorecardCentre {
  centreId: string;
  centreName: string | null;
  isGate: boolean;
  centres: number;
  requirement: number;
  ordered: number;
  appOrdered: number;
  arrived: number;
  appArrived: number;
  plantMiss: number;
  appMiss: number;
  mlPredicted: number;
}

/** One centre on one delivery day, as the scorecard sums it. */
export interface ScorecardRow {
  delivery_date: string;
  centre_id: string;
  centre_name: string | null;
  is_gate: number;
  requirement: string | number;
  actual_indent: string | number;
  actual_arrival: string | number;
  app_indent: string | number;
  ml_rate: string | number | null;
}

export interface ScorecardTotals {
  days: number;
  centres: number;
  requirement: number;
  ordered: number;
  appOrdered: number;
  arrived: number;
  appArrived: number;
  plantAbsError: number;
  appAbsError: number;
  /** Signed, summed over days: the direction the mill was wrong in. */
  plantBias: number;
  appBias: number;
  plantWins: number;
  appWins: number;
  mlPredicted: number;
  /** Summed over days: |actual receipt - ML predicted arrival|. */
  mlAbsError: number;
}

export interface Scorecard {
  overall: ScorecardTotals;
  byDay: ScorecardDay[];
  historyByDay: DeliveryHistoryDay[];
  byCentre: ScorecardCentre[];
  forecastByDay?: { deliveryDate: string; expected: string | number; source: 'saved' | 'recalculated' }[];
  coverage: {
    total_days: number;
    total_rows: number;
    with_ordered: number;
    with_arrived: number;
    /** Delivery days held back because their cane is still arriving. */
    days_still_arriving: number;
    closed_days?: number;
    unscored_closed_days?: number;
  };
}

/** MySQL DATE wants YYYY-MM-DD, and it must be the local date, not UTC. */
export const toIsoDate = (d: Date): string => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** Numeric columns come back from MySQL as strings. */
export const n = (v: string | null | undefined): number | null =>
  v === null || v === undefined ? null : Number(v);

/**
 * The cane the app expects to actually receive against its own recommendation.
 *
 * mlMaturity is TOTAL maturity — every purchase linked back to the indent, over
 * all the days the cane trickles in on — which is exactly how actual_arrival is
 * measured, so the two are directly comparable.
 *
 * In normal mode this equals the requirement, because the recommendation is
 * requirement / maturity. It is still computed from the recommendation rather
 * than read off the requirement, because late-season wind-down mode sets the
 * indent to the mill's own latest placement and breaks that identity.
 */
export const appExpectedArrival = (row: IndentResultRow): number | null =>
  row.mlMaturity && row.mlMaturity > 0 ? row.indentToRaise * row.mlMaturity : null;

export const getReasonCodes = (token: string) =>
  apiFetch<{ ok: boolean; reasonCodes: ReasonCode[] }>('/api/feedback/reason-codes', { token });

export const publishPrediction = (token: string, runId: string) =>
  apiFetch<{ ok: boolean; deliveryDate: string }>('/api/feedback/predictions', {
    method: 'POST',
    token,
    body: JSON.stringify({ runId }),
  });

/**
 * The plant team's forecast for one centre: the cane they expect to receive,
 * and the order that expectation assumes.
 *
 * basisIndent must be the order the number was typed against — the app's
 * recommendation unless they said they will order something else. It is sent
 * and stored rather than inferred later, so a re-run that moves the
 * recommendation cannot silently rewrite the yield they implied.
 *
 * Pass plantExpectedArrival: null to clear the entry.
 */
export const savePlantExpectation = (
  token: string,
  deliveryDate: Date,
  centreId: string,
  plantExpectedArrival: number | null,
  basisIndent: number | null,
  plantIndent: number | null = null,
  reasonCode?: string | null,
  reasonNote?: string | null,
  sawRecommendation = true,
) =>
  apiFetch<{ ok: boolean }>('/api/feedback/plant', {
    method: 'PUT',
    token,
    body: JSON.stringify({
      deliveryDate: toIsoDate(deliveryDate),
      centreId,
      plantExpectedArrival,
      basisIndent,
      plantIndent,
      reasonCode,
      reasonNote,
      sawRecommendation,
    }),
  });

export const saveOutcomes = (
  token: string,
  deliveryDate: Date,
  rows: { centreId: string; actualIndent?: number | null; actualArrival?: number | null }[],
  source: 'manual' | 'import' = 'import',
  decidedIndent = false,
) =>
  apiFetch<{ ok: boolean; updated: number }>('/api/feedback/outcomes', {
    method: 'POST',
    token,
    body: JSON.stringify({ deliveryDate: deliveryDate.toISOString().slice(0, 10), rows, source, decidedIndent }),
  });

/**
 * Backfill outcomes (3) and (4) from the uploaded files, so the plant team
 * never has to type them in.
 *
 *   actual_indent  = indent rows whose Indent Date is that delivery day
 *   actual_arrival = purchase rows linked back to that same Indent Date
 *
 * The purchase file carries the Indent Date it fulfils, which is what makes
 * the arrival attributable to the order that caused it. Arrivals keep landing
 * for about three days after the delivery date, so recent days are swept
 * repeatedly and simply firm up as the late deliveries come in.
 */
export const syncOutcomes = async (
  token: string,
  indentRows: any[],
  purchaseRows: any[],
  dates: Date[],
  centerMapping: { [k: string]: string } = {},
): Promise<{ days: number; rowsWritten: number; failed: string[] }> => {
  const today = toIsoDate(new Date());
  const purchaseDays = new Set<string>();
  const seen = new Set<string>();
  const purchases = purchaseRows.filter(row => {
    const day = parseBusinessDay(recordField(row, 'Purchase Date'));
    if (!day || day >= today) return false;
    const identity = receiptIdentity(row);
    if (seen.has(identity)) return false;
    seen.add(identity);
    purchaseDays.add(day);
    return true;
  });
  const byDelivery = (rows: any[]) => {
    const totals = new Map<string, Map<string, number>>();
    for (const row of rows) {
      const day = parseBusinessDay(recordField(row, 'Indent Date'));
      const code = String(recordField(row, 'Code', 'c_Code') ?? '').trim();
      const qty = parseQuintals(recordField(row, 'Qty in Qtls', 'Qty'));
      if (!day || !code || qty === null) continue;
      const centre = centerMapping[code] || code;
      const centres = totals.get(day) ?? new Map<string, number>();
      centres.set(centre, (centres.get(centre) ?? 0) + qty);
      totals.set(day, centres);
    }
    return totals;
  };

  const indents = byDelivery(indentRows);
  const arrivals = byDelivery(purchases);
  const decidedIndent = isPadIndent(indentRows);
  let days = 0;
  let rowsWritten = 0;
  const failed: string[] = [];
  for (const date of dates) {
    const day = date.toISOString().slice(0, 10);
    const ind = indents.get(day);
    const settled = [0, 1, 2, 3].every(offset => {
      const at = new Date(day + 'T00:00:00Z');
      at.setUTCDate(at.getUTCDate() + offset);
      return purchaseDays.has(at.toISOString().slice(0, 10));
    });
    const arr = settled ? arrivals.get(day) : undefined;
    const centres = new Set([...(ind?.keys() ?? []), ...(arr?.keys() ?? [])]);
    const rows = [...centres].map(centreId => ({
      centreId,
      actualIndent: ind?.get(centreId) ?? null,
      actualArrival: arr?.get(centreId) ?? null,
    }));
    if (!rows.length) continue;
    try {
      const result = await saveOutcomes(token, date, rows, 'import', decidedIndent);
      if (result.updated > 0) {
        rowsWritten += result.updated;
        days++;
      }
    } catch {
      failed.push(day);
    }
  }
  return { days, rowsWritten, failed };
};

export const getLedger = (token: string, from: Date, to: Date, centreId = 'all') =>
  apiFetch<{ ok: boolean; rows: LedgerRow[] }>(
    `/api/feedback/ledger?from=${toIsoDate(from)}&to=${toIsoDate(to)}&centreId=${encodeURIComponent(centreId)}`,
    { token },
  );

export const getScorecardRows = (token: string, from: Date, to: Date, view: 'improved' | 'asran' | 'replay' = 'asran') =>
  apiFetch<{ ok: boolean; rows: ScorecardRow[] }>(
    `/api/feedback/scorecard/rows?from=${toIsoDate(from)}&to=${toIsoDate(to)}&view=${view}`,
    { token },
  );

export const getScorecard = (token: string, from: Date, to: Date, view: 'improved' | 'asran' | 'replay' = 'asran') =>
  apiFetch<{ ok: boolean } & Scorecard>(
    `/api/feedback/scorecard?from=${toIsoDate(from)}&to=${toIsoDate(to)}&view=${view}`,
    { token },
  );

/**
 * Volume-weighted accuracy: total absolute miss as a share of total
 * requirement, subtracted from 100. The same measure used to validate v1.
 * Averaging daily percentages would let a near-zero day dominate.
 */
export const fulfilmentPct = (absError: number, requirement: number): number | null =>
  requirement > 0 ? 100 - (absError / requirement) * 100 : null;

/**
 * Signed miss as a share of requirement. Positive means more cane arrived than
 * was needed — the yard builds up. Negative means the mill ran short. The two
 * cost very different things, so the direction is reported, not just the size.
 */
export const biasPct = (bias: number, requirement: number): number | null =>
  requirement > 0 ? (bias / requirement) * 100 : null;

/** Delivered share of what was ordered. */
export const yieldPct = (arrived: number, ordered: number): number | null =>
  ordered > 0 ? (arrived / ordered) * 100 : null;
import type { DeliveryHistoryDay } from '../../src/domain/scorecardHistory';
