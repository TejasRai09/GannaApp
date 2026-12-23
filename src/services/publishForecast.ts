/**
 * Publish a saved calculation's forecast to the indent ledger, which feeds the
 * Scorecard and the dashboard's Date-wise Status.
 *
 * The rule that keeps the scorecard honest: only a forecast made on its own
 * decision day, before any of its cane could arrive, may be published.
 *  - Normally that means the run's decision day is today (IST).
 *  - `savedOnDecisionDay` (one-time back-fill) instead accepts a past run if it
 *    was SAVED on its decision day; the save time is set by the database, so it
 *    cannot be backdated from the browser.
 */
import { pool } from '../db';

const IST_OFFSET_MS = 330 * 60_000;
const istDay = (epochMs: number) => new Date(epochMs + IST_OFFSET_MS).toISOString().slice(0, 10);

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export interface PublishOptions {
  /** Accept a past run that was saved on its own decision day (back-fill). */
  savedOnDecisionDay?: boolean;
  /** Let a newer run from the same decision day replace an earlier published one. */
  replaceSameDay?: boolean;
}

export type PublishOutcome =
  | { ok: true; deliveryDate: string; status: 'published' | 'replaced' | 'unchanged' }
  | { ok: false; httpStatus: number; error: string };

const fail = (httpStatus: number, error: string): PublishOutcome => ({ ok: false, httpStatus, error });

export async function publishRunForecast(orgId: number, runId: number, options: PublishOptions = {}): Promise<PublishOutcome> {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query('SELECT id FROM organizations WHERE id=? FOR UPDATE', [orgId]);
    const [[run]]: any = await connection.query(
      `SELECT inputs_json, results_json, decision_snapshot IS NOT NULL AS archived, UNIX_TIMESTAMP(created_at) AS saved_at
         FROM calculation_runs WHERE id=? AND org_id=? FOR UPDATE`,
      [runId, orgId],
    );
    if (!run || !Number(run.archived)) return fail(404, 'Saved calculation and its archived inputs are required.');
    const inputs = JSON.parse(run.inputs_json);
    const results = JSON.parse(run.results_json);
    const lag = Number(inputs.deliveryLagDays ?? 3);
    const decisionDay = new Date(inputs.currentDate);
    if (inputs.isScenario || !Number.isInteger(lag) || lag < 0 || lag > 14 || !Number.isFinite(decisionDay.getTime())) {
      return fail(400, 'Only a dated operating run can be published.');
    }
    const decision = decisionDay.toISOString().slice(0, 10);
    const allowedDay = options.savedOnDecisionDay ? istDay(Number(run.saved_at) * 1000) : istDay(Date.now());
    if (decision !== allowedDay) {
      return fail(400, options.savedOnDecisionDay
        ? 'Only a calculation saved on its own decision day can be published.'
        : 'Only the current decision day can be published as an issued forecast.');
    }
    decisionDay.setUTCDate(decisionDay.getUTCDate() + lag);
    const deliveryDate = decisionDay.toISOString().slice(0, 10);

    const [existing]: any = await connection.query(
      'SELECT DISTINCT run_id FROM indent_ledger WHERE org_id=? AND delivery_date=? AND app_indent IS NOT NULL',
      [orgId, deliveryDate],
    );
    let replacing = false;
    if (existing.length) {
      const ids: (number | null)[] = existing.map((row: any) => row.run_id === null ? null : Number(row.run_id));
      if (ids.length === 1 && ids[0] === runId) return { ok: true, deliveryDate, status: 'unchanged' };
      // A re-run on the same decision day is still a forecast made before any
      // cane arrived, so the newer one may replace the older one.
      let sameDay = false;
      if (options.replaceSameDay && ids.every(id => id !== null && id < runId)) {
        const [earlier]: any = await connection.query(
          `SELECT JSON_UNQUOTE(JSON_EXTRACT(inputs_json, '$.currentDate')) AS decision_day
             FROM calculation_runs WHERE org_id=? AND id IN (?)`,
          [orgId, ids],
        );
        sameDay = earlier.length === ids.length && earlier.every((row: any) => {
          const day = new Date(row.decision_day);
          return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === decision;
        });
      }
      if (!sameDay) return fail(409, 'A forecast is already published for this delivery date.');
      replacing = true;
    }

    const rows = results.tableData;
    if (!Array.isArray(rows) || !rows.length || rows.length > 500) {
      return fail(400, 'The saved calculation has no valid centre rows.');
    }
    const codes = new Set<string>();
    const values = rows.map((row: any) => {
      const centre = String(row.centreId ?? '').trim();
      const indent = num(row.indentToRaise);
      const rate = num(row.mlMaturity);
      const requirement = num(row.mlAdjusted ?? row.adjusted);
      if (!centre || centre.length > 32 || codes.has(centre) || indent === null || indent < 0 || requirement === null) return null;
      codes.add(centre);
      return [orgId, deliveryDate, centre, String(row.centreName ?? '').slice(0, 255), row.isGate ? 1 : 0,
        indent, indent === 0 ? 0 : rate !== null && rate > 0 ? indent * rate : null,
        num(row.dWeightIndent), Math.max(0, requirement), num(row.forecastT3), num(row.d1Weight),
        rate, num(row.weekOfSeason), runId, results.maturityMethod === 'nowcast' ? 'nowcast' : 'model'];
    });
    if (values.some((v: unknown) => v === null)) {
      return fail(400, 'The saved calculation has invalid or duplicate centres.');
    }
    const [[settings]]: any = await connection.query(
      'SELECT max_daily_indent, max_gate_indent, max_centre_indent, max_yard_stock FROM org_settings WHERE org_id=?',
      [orgId],
    );
    const gate = rows.filter((r: any) => r.isGate).reduce((sum: number, r: any) => sum + Number(r.indentToRaise), 0);
    const centre = rows.filter((r: any) => !r.isGate).reduce((sum: number, r: any) => sum + Number(r.indentToRaise), 0);
    const yard = Number(inputs.availableStockGate) + Number(inputs.availableStockCentre) + Number(results.totalForecastT3)
      + rows.reduce((sum: number, r: any) => sum + Number(r.indentToRaise) * (num(r.mlMaturity) ?? 0), 0)
      - Number(results.effectiveRequirement);
    const checks = [[gate + centre, settings?.max_daily_indent], [gate, settings?.max_gate_indent],
      [centre, settings?.max_centre_indent], [yard, settings?.max_yard_stock]];
    if (checks.some(([actual, limit]) => Number(limit) > 0 && (!Number.isFinite(actual) || actual > Number(limit)))) {
      return fail(409, 'This forecast exceeds a current operating limit. Recalculate with the approved settings.');
    }

    if (replacing) {
      // Clear only the app's columns: the plant team's entries on these rows stay.
      await connection.query(
        `UPDATE indent_ledger SET app_indent=NULL, app_expected_arrival=NULL, excel_indent=NULL, requirement=NULL,
                forecast_t3=NULL, d1_weight=NULL, ml_maturity=NULL, week_of_season=NULL, run_id=NULL, method=NULL
          WHERE org_id=? AND delivery_date=?`,
        [orgId, deliveryDate],
      );
    }
    await connection.query(
      `INSERT INTO indent_ledger
         (org_id, delivery_date, centre_id, centre_name, is_gate, app_indent, app_expected_arrival,
          excel_indent, requirement, forecast_t3, d1_weight, ml_maturity, week_of_season, run_id, method)
       VALUES ?
       ON DUPLICATE KEY UPDATE centre_name=VALUES(centre_name), is_gate=VALUES(is_gate),
          app_indent=VALUES(app_indent), app_expected_arrival=VALUES(app_expected_arrival),
          excel_indent=VALUES(excel_indent), requirement=VALUES(requirement), forecast_t3=VALUES(forecast_t3),
          d1_weight=VALUES(d1_weight), ml_maturity=VALUES(ml_maturity), week_of_season=VALUES(week_of_season),
          run_id=VALUES(run_id), method=VALUES(method)`,
      [values],
    );
    await connection.commit();
    return { ok: true, deliveryDate, status: replacing ? 'replaced' : 'published' };
  } finally {
    await connection.rollback().catch(() => {});
    connection.release();
  }
}
