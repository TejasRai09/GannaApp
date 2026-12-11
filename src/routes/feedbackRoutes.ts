import { deliveryHistory, type SavedDay, type UploadedDay } from '../domain/scorecardHistory';
import { Router } from 'express';
import { pool } from '../db';
import { auditFromReq } from '../services/auditLog';
import { requireAuth, AuthRequest, requireRole } from '../middleware/authMiddleware';

const router = Router();

/**
 * Canonical reason list. Each entry is something the model genuinely cannot see
 * from the cane data, which is the whole point of collecting it: a reason that
 * repeatedly predicts a real change in delivery becomes a model input later.
 *
 * The frontend fetches this rather than keeping its own copy, so the two cannot
 * drift apart.
 */
export const REASON_CODES = [
  { code: 'ROAD_ACCESS',    label: 'Road or access problem' },
  { code: 'CENTRE_DOWN',    label: 'Centre or weighbridge down' },
  { code: 'COMPETING_MILL', label: 'Competing mill paying more' },
  { code: 'LOCAL_EVENT',    label: 'Local festival or event' },
  { code: 'LOCAL_RAIN',     label: 'Rain in this catchment' },
  { code: 'LABOUR',         label: 'Harvesting labour shortage' },
  { code: 'TRANSPORT',      label: 'Transport or vehicle shortage' },
  { code: 'FARMER_ISSUE',   label: 'Farmer payment or dispute issue' },
  { code: 'CANE_QUALITY',   label: 'Cane maturity or quality' },
  { code: 'LARGE_SUPPLIER', label: 'Known large supplier delivering' },
  { code: 'OTHER',          label: 'Other' },
] as const;

const VALID_CODES = new Set(REASON_CODES.map((r) => r.code));

/** YYYY-MM-DD, as MySQL DATE wants it. Rejects anything else. */
const isIsoDate = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// ---------------------------------------------------------------------------
// GET /api/feedback/reason-codes
// ---------------------------------------------------------------------------
router.get('/reason-codes', requireAuth, (_req, res) => {
  res.json({ ok: true, reasonCodes: REASON_CODES });
});

// ---------------------------------------------------------------------------
// POST /api/feedback/predictions
// Publish the forecast from a persisted run. Viewing or replaying it has no side effect.
router.post('/predictions', requireAuth, requireRole('auditor'), async (req: AuthRequest, res) => {
  const user = req.user!;
  const runId = Number(req.body.runId);
  if (!Number.isSafeInteger(runId) || runId <= 0) {
    return res.status(400).json({ ok: false, error: 'A saved calculation is required.' });
  }
  try {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.query('SELECT id FROM organizations WHERE id=? FOR UPDATE', [user.orgId]);
      const [[run]]: any = await connection.query(
        `SELECT inputs_json, results_json, decision_snapshot IS NOT NULL AS archived
           FROM calculation_runs WHERE id=? AND org_id=? FOR UPDATE`,
        [runId, user.orgId],
      );
      if (!run || !run.archived) {
        return res.status(404).json({ ok: false, error: 'Saved calculation and its archived inputs are required.' });
      }
      const inputs = JSON.parse(run.inputs_json);
      const results = JSON.parse(run.results_json);
      const lag = Number(inputs.deliveryLagDays ?? 3);
      const decisionDay = new Date(inputs.currentDate);
      if (inputs.isScenario || !Number.isInteger(lag) || lag < 0 || lag > 14 || !Number.isFinite(decisionDay.getTime())) {
        return res.status(400).json({ ok: false, error: 'Only a dated operating run can be published.' });
      }
      const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
      if (decisionDay.toISOString().slice(0, 10) !== today) {
        return res.status(400).json({ ok: false, error: 'Only the current decision day can be published as an issued forecast.' });
      }
      decisionDay.setUTCDate(decisionDay.getUTCDate() + lag);
      const deliveryDate = decisionDay.toISOString().slice(0, 10);
      const [existing]: any = await connection.query(
        'SELECT DISTINCT run_id FROM indent_ledger WHERE org_id=? AND delivery_date=? AND app_indent IS NOT NULL',
        [user.orgId, deliveryDate],
      );
      if (existing.length) {
        if (existing.length === 1 && Number(existing[0].run_id) === runId) {
          return res.json({ ok: true, deliveryDate });
        }
        return res.status(409).json({ ok: false, error: 'A forecast is already published for this delivery date.' });
      }
      const rows = results.tableData;
      if (!Array.isArray(rows) || !rows.length || rows.length > 500) {
        return res.status(400).json({ ok: false, error: 'The saved calculation has no valid centre rows.' });
      }
      const codes = new Set<string>();
      const values = rows.map((row: any) => {
        const centre = String(row.centreId ?? '').trim();
        const indent = num(row.indentToRaise);
        const rate = num(row.mlMaturity);
        const requirement = num(row.mlAdjusted ?? row.adjusted);
        if (!centre || centre.length > 32 || codes.has(centre) || indent === null || indent < 0 || requirement === null) return null;
        codes.add(centre);
        return [user.orgId, deliveryDate, centre, String(row.centreName ?? '').slice(0, 255), row.isGate ? 1 : 0,
          indent, indent === 0 ? 0 : rate !== null && rate > 0 ? indent * rate : null,
          num(row.dWeightIndent), Math.max(0, requirement), num(row.forecastT3), num(row.d1Weight),
          rate, num(row.weekOfSeason), runId, results.maturityMethod === 'nowcast' ? 'nowcast' : 'model'];
      });
      if (values.some(v => v === null)) {
        return res.status(400).json({ ok: false, error: 'The saved calculation has invalid or duplicate centres.' });
      }
      const [[settings]]: any = await connection.query(
        'SELECT max_daily_indent, max_gate_indent, max_centre_indent, max_yard_stock FROM org_settings WHERE org_id=?',
        [user.orgId],
      );
      const gate = rows.filter((r: any) => r.isGate).reduce((sum: number, r: any) => sum + Number(r.indentToRaise), 0);
      const centre = rows.filter((r: any) => !r.isGate).reduce((sum: number, r: any) => sum + Number(r.indentToRaise), 0);
      const yard = Number(inputs.availableStockGate) + Number(inputs.availableStockCentre) + Number(results.totalForecastT3)
        + rows.reduce((sum: number, r: any) => sum + Number(r.indentToRaise) * (num(r.mlMaturity) ?? 0), 0)
        - Number(results.effectiveRequirement);
      const checks = [[gate + centre, settings?.max_daily_indent], [gate, settings?.max_gate_indent],
        [centre, settings?.max_centre_indent], [yard, settings?.max_yard_stock]];
      if (checks.some(([actual, limit]) => Number(limit) > 0 && (!Number.isFinite(actual) || actual > Number(limit)))) {
        return res.status(409).json({ ok: false, error: 'This forecast exceeds a current operating limit. Recalculate with the approved settings.' });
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
      void auditFromReq(req, 'forecast_published', { entity: 'calculation', entityId: runId, detail: { deliveryDate } });
      return res.json({ ok: true, deliveryDate });
    } finally {
      await connection.rollback().catch(() => {});
      connection.release();
    }
  } catch (err) {
    console.error('POST /api/feedback/predictions:', err);
    return res.status(500).json({ ok: false, error: 'Failed to publish forecast.' });
  }
});

// ---------------------------------------------------------------------------
// PUT /api/feedback/plant
// The plant team's forecast for one centre on one delivery day: how much cane
// they expect to actually receive, and the order that expectation assumes.
//
// basisIndent is stored rather than defaulted at read time on purpose. It is
// frozen at the moment the number is typed, so a later re-run that moves the
// app's recommendation cannot silently rewrite the yield the plant team meant.
//
// Sending plantExpectedArrival: null clears the whole entry.
// ---------------------------------------------------------------------------
router.put('/plant', requireAuth, requireRole('auditor'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const {
      deliveryDate, centreId, plantExpectedArrival, basisIndent, plantIndent,
      reasonCode, reasonNote, sawRecommendation,
    } = req.body;

    if (!isIsoDate(deliveryDate)) {
      return res.status(400).json({ ok: false, error: 'deliveryDate must be YYYY-MM-DD' });
    }
    if (!centreId) {
      return res.status(400).json({ ok: false, error: 'centreId is required' });
    }

    const expected = num(plantExpectedArrival);
    const basis = num(basisIndent);
    const ordering = num(plantIndent);

    if (expected !== null && expected < 0) {
      return res.status(400).json({ ok: false, error: 'plantExpectedArrival cannot be negative' });
    }
    if (ordering !== null && ordering < 0) {
      return res.status(400).json({ ok: false, error: 'plantIndent cannot be negative' });
    }
    // Without a positive basis the expectation cannot be turned into a yield,
    // and yield is the only unit in which the two forecasts are comparable.
    if (expected !== null && (basis === null || basis <= 0)) {
      return res.status(400).json({
        ok: false,
        error: 'basisIndent must be a positive number when plantExpectedArrival is given',
      });
    }
    if (reasonCode && !VALID_CODES.has(reasonCode)) {
      return res.status(400).json({ ok: false, error: `unknown reasonCode: ${reasonCode}` });
    }

    // Clearing the forecast clears everything attached to it, so a stale reason
    // or basis cannot outlive the disagreement it explained.
    const clearing = expected === null;

    const [result]: any = await pool.query(
      `UPDATE indent_ledger
          SET plant_expected_arrival = ?,
              plant_basis_indent     = ?,
              plant_indent           = ?,
              reason_code            = ?,
              reason_note            = ?,
              plant_user_id          = ?,
              saw_recommendation     = ?,
              plant_entered_at       = ?,
              expectation_entered_at = ?
        WHERE org_id = ? AND delivery_date = ? AND centre_id = ?`,
      [
        expected,
        clearing ? null : basis,
        clearing ? null : ordering,
        clearing ? null : (reasonCode || null),
        clearing ? null : (reasonNote ? String(reasonNote).slice(0, 500) : null),
        clearing ? null : user.id,
        clearing ? null : (sawRecommendation ? 1 : 0),
        clearing ? null : new Date(),
        clearing ? null : new Date(),
        user.orgId, deliveryDate, centreId,
      ]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        ok: false,
        error: 'No prediction row for that centre and date. Run the calculation first.',
      });
    }

    res.json({ ok: true, deliveryDate, centreId, plantExpectedArrival: expected });
  } catch (err) {
    console.error('PUT /api/feedback/plant:', err);
    res.status(500).json({ ok: false, error: 'Failed to save plant team input' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/feedback/outcomes
// What was actually indented, and what actually arrived. Arrivals are known
// three days after the delivery date, so this is normally called twice per day:
// once with the indent placed, once later with the arrival.
// Only non-null fields are written, so the arrival pass cannot erase the indent.
// ---------------------------------------------------------------------------
router.post('/outcomes', requireAuth, requireRole('auditor'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { deliveryDate, rows, source } = req.body;

    if (!isIsoDate(deliveryDate)) {
      return res.status(400).json({ ok: false, error: 'deliveryDate must be YYYY-MM-DD' });
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ ok: false, error: 'rows must be a non-empty array' });
    }
    if (rows.length > 500) {
      return res.status(400).json({ ok: false, error: 'too many rows (max 500)' });
    }

    const src = source === 'manual' ? 'manual' : 'import';
    const updates: { centreId: string; indent: number | null; arrival: number | null }[] = rows.map((r: any) => ({
      centreId: String(r.centreId ?? '').trim(),
      indent: num(r.actualIndent),
      arrival: num(r.actualArrival),
    }));
    if (new Set(updates.map(r => r.centreId)).size !== updates.length || updates.some(
      r => !r.centreId || r.centreId.length > 32 || (r.indent ?? 0) < 0 || (r.arrival ?? 0) < 0,
    )) return res.status(400).json({ ok: false, error: 'Outcome rows contain invalid or duplicate centres.' });

    let updated = 0;
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      for (const { centreId, indent, arrival } of updates) {
        if (indent === null && arrival === null) continue;
        const [result]: any = await connection.query(
          `UPDATE indent_ledger
              SET actual_indent = CASE WHEN ? IS NULL THEN actual_indent
                                       WHEN ? THEN ?
                                       ELSE GREATEST(COALESCE(actual_indent, 0), ?) END,
                  actual_arrival = COALESCE(?, actual_arrival),
                  outcome_source = ?
            WHERE org_id=? AND delivery_date=? AND centre_id=?
              AND (? OR outcome_source IS NULL OR outcome_source <> 'manual')`,
          [indent, src === 'manual' || req.body.decidedIndent === true, indent, indent,
            arrival, src, user.orgId, deliveryDate, centreId, src === 'manual'],
        );
        updated += result.affectedRows;
      }
      await connection.commit();
    } finally {
      await connection.rollback().catch(() => {});
      connection.release();
    }

    res.json({ ok: true, updated, deliveryDate });
  } catch (err) {
    console.error('POST /api/feedback/outcomes:', err);
    res.status(500).json({ ok: false, error: 'Failed to save outcomes' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/feedback/ledger?from=&to=&centreId=
// The raw per-centre view for the variance screen.
// ---------------------------------------------------------------------------
router.get('/ledger', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { from, to, centreId } = req.query;

    if (!isIsoDate(from) || !isIsoDate(to)) {
      return res.status(400).json({ ok: false, error: 'from and to must be YYYY-MM-DD' });
    }

    const params: any[] = [user.orgId, from, to];
    let where = 'org_id = ? AND delivery_date BETWEEN ? AND ?';
    if (centreId && centreId !== 'all') {
      where += ' AND centre_id = ?';
      params.push(centreId);
    }

    const [rows]: any = await pool.query(
      `SELECT delivery_date, centre_id, centre_name, is_gate,
              app_indent, app_expected_arrival, excel_indent,
              plant_indent, plant_expected_arrival, plant_basis_indent,
              reason_code, reason_note, saw_recommendation,
              actual_indent, actual_arrival,
              requirement, d1_weight, ml_maturity, week_of_season
         FROM indent_ledger
        WHERE ${where}
        ORDER BY delivery_date DESC, is_gate DESC, centre_name ASC`,
      params
    );

    res.json({ ok: true, rows });
  } catch (err) {
    console.error('GET /api/feedback/ledger:', err);
    res.status(500).json({ ok: false, error: 'Failed to load ledger' });
  }
});


/**
 * What the scorecard reads, shared by the page and its Excel export so the two
 * can never disagree.
 *
 * cutoffDate: the last delivery day whose cane has finished arriving, from the
 *   uploaded purchase file's last purchase date minus three days.
 * source: 'asran' is what the app actually said each morning; 'improved' is
 *   runs made with the method live since 8 Dec 2026 plus, for days before it,
 *   its re-run from rerun_ledger. Both carry ml_maturity, the share of an
 *   indent the app expected to arrive; for re-run rows it follows from
 *   indent = requirement / rate.
 */
type ScorecardView = 'improved' | 'asran' | 'replay';
const scorecardView = (value: unknown): ScorecardView =>
  value === 'improved' || value === 'replay' ? value : 'asran';

const sqlDeliveryDay = (column: string) => `CASE
  WHEN TRIM(${column}) REGEXP '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN STR_TO_DATE(LEFT(TRIM(${column}),10),'%Y-%m-%d')
  WHEN TRIM(${column}) LIKE '%/%' THEN STR_TO_DATE(TRIM(${column}),'%d/%m/%Y')
  WHEN TRIM(${column}) REGEXP '^[0-9]{1,2}-[A-Za-z]' THEN STR_TO_DATE(TRIM(${column}),'%d-%b-%Y')
  ELSE STR_TO_DATE(REPLACE(TRIM(${column}),'.','-'),'%d-%m-%Y') END`;

async function scorecardSource(orgId: number, view: ScorecardView) {
  const [[cut]]: any = await pool.query(
    `SELECT DATE_FORMAT(DATE_SUB(MAX(receipt_day), INTERVAL 3 DAY), '%Y-%m-%d') AS cutoff
       FROM (SELECT ${sqlDeliveryDay('jt.pd')} AS receipt_day
               FROM org_data_files f,
                    JSON_TABLE(f.data_json,'$[*]' COLUMNS (pd VARCHAR(32) PATH '$."Purchase Date"')) jt
              WHERE f.org_id=? AND f.data_type='PURCHASE') AS valid_days
      WHERE receipt_day < DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 330 MINUTE))`,
    [orgId]
  );
  const cutoffDate: string = cut?.cutoff ?? '1900-01-01';
  const base = 'org_id, delivery_date, centre_id, centre_name, is_gate, requirement, app_indent, actual_indent, actual_arrival';
  const replay = { sql: `(SELECT ${base}, requirement / NULLIF(app_indent, 0) AS ml_maturity FROM rerun_ledger WHERE org_id=? AND method='nowcast') AS src`, params: [orgId] };
  const source = view === 'replay' ? replay : view === 'improved'
    ? {
        sql: `(SELECT ${base}, ml_maturity FROM indent_ledger WHERE org_id = ? AND method = 'nowcast'
                UNION ALL
               SELECT ${base}, requirement / NULLIF(app_indent, 0) AS ml_maturity FROM rerun_ledger r
                WHERE r.org_id = ? AND r.method = 'nowcast'
                  AND NOT EXISTS (SELECT 1 FROM indent_ledger l
                                   WHERE l.org_id = r.org_id AND l.delivery_date = r.delivery_date
                                     AND l.method = 'nowcast' AND l.app_indent IS NOT NULL)
                UNION ALL
               SELECT ${base}, ml_maturity FROM indent_ledger h
                WHERE h.org_id = ? AND (h.method IS NULL OR h.method <> 'nowcast')
                  AND NOT EXISTS (SELECT 1 FROM rerun_ledger r
                                   WHERE r.org_id = h.org_id AND r.delivery_date = h.delivery_date
                                     AND r.method = 'nowcast' AND r.app_indent IS NOT NULL)
                  AND NOT EXISTS (SELECT 1 FROM indent_ledger l
                                   WHERE l.org_id = h.org_id AND l.delivery_date = h.delivery_date
                                     AND l.method = 'nowcast' AND l.app_indent IS NOT NULL)) AS src`,
        params: [orgId, orgId, orgId],
      }
    : { sql: 'indent_ledger', params: [] as any[] };
  return { source, cutoffDate };
}

// ---------------------------------------------------------------------------
// GET /api/feedback/scorecard?from=&to=
// Whose indent would have met the requirement more closely?
//
// The requirement is an INPUT, not a prediction: the plant team says how much
// cane the mill needs, and the app turns that into an order by dividing by the
// yield it predicts. The plant team places their own order from their own
// judgement. The next day's files tell us what they actually ordered and what
// actually arrived.
//
// So for each centre-day, with
//   R = requirement        what was needed
//   A = app_indent         what the app said to order
//   P = actual_indent      what the plant team actually ordered
//   V = actual_arrival     what actually turned up
//
//   observed yield   y = V / P
//   plant's result       V          miss = V - R
//   app's result         A * y      miss = A * y - R
//
// Both are measured against the same target, the requirement, and both use the
// SAME observed yield — so this compares the two ordering decisions and nothing
// else. The day's weather, road and labour conditions are baked into y and
// therefore cancel out.
//
// The honest unit is the DAY, not the centre. The mill needs a total tonnage;
// splitting it between centres is the app's own choice, and grading the plant
// team against an allocation they never agreed to would not be fair. Day totals
// drive the verdict; the per-centre table is diagnostic only.
//
// Caveat, surfaced in the UI: this assumes the yield a centre achieved does not
// depend on how much was ordered. Over a modest range that holds. If an order
// were several times larger, it very likely would not.
// ---------------------------------------------------------------------------
router.get('/scorecard', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { from, to } = req.query;
    // 'asran'    what the app actually said each morning, whatever the method.
    // 'improved' the method live since 8 Dec 2026: live runs made with it, and
    //            for days before it went live its re-run from rerun_ledger.
    const view = scorecardView(req.query.view);

    if (!isIsoDate(from) || !isIsoDate(to)) {
      return res.status(400).json({ ok: false, error: 'from and to must be YYYY-MM-DD' });
    }

    // Every denominator is forced positive, so no row can contribute a NULL or
    // a division by zero to the sums.
    // A delivery day is only comparable once its cane has FINISHED arriving.
    // Cane lands over four days (D1 to D4), so a day is settled three days
    // after the delivery date. Including an unsettled day compares a complete
    // order against partial arrivals and makes both sides look catastrophic:
    // 17 November showed 532 qtl arrived against 47,682 ordered, purely
    // because the purchase file stopped at the 16th.
    //
    // The cut-off is derived from the data rather than from today's date,
    // because the files usually lag. It is the last PURCHASE date in the
    // uploaded purchase file, minus three days.
    //
    // It used to be "the newest delivery day with any arrivals, minus three",
    // but cane sometimes arrives a day early against the next day's order. On
    // 23 November 426 qtl had already landed against the 23rd's orders while
    // the purchase file stopped at the 22nd, so that rule called the 20th
    // settled when its fourth day of cane had not been recorded yet, and
    // scored it against partial arrivals.
    const { source, cutoffDate } = await scorecardSource(user.orgId, view);
    const settledCutoff = '?';

    const scope = `
      FROM ${source.sql}
     WHERE org_id = ? AND delivery_date BETWEEN ? AND ?
       AND requirement    > 0
       AND app_indent     IS NOT NULL
       AND actual_indent  > 0
       AND actual_arrival IS NOT NULL
       AND delivery_date <= ${settledCutoff}`;

    // The app's counterfactual arrival, at the yield actually observed.
    const appArrived = '(app_indent * (actual_arrival / actual_indent))';

    const sums = `
      SUM(requirement)      AS requirement,
      SUM(actual_arrival)   AS arrived,
      SUM(actual_indent)    AS ordered,
      SUM(app_indent)       AS app_ordered,
      SUM(${appArrived})    AS app_arrived,
      SUM(actual_indent * COALESCE(ml_maturity, requirement / NULLIF(app_indent, 0))) AS ml_predicted,
      COUNT(*)              AS centres`;

    // ── Day totals: the unit the verdict rests on ──
    const [byDayRaw]: any = await pool.query(
      `SELECT DATE_FORMAT(delivery_date, '%Y-%m-%d') AS delivery_date, ${sums} ${scope}
        GROUP BY delivery_date ORDER BY delivery_date DESC`,
      [...source.params, user.orgId, from, to, cutoffDate]
    );

    const [forecastDays]: any = await pool.query(
      `SELECT DATE_FORMAT(delivery_date, '%Y-%m-%d') AS day,
              SUM(GREATEST(requirement, 0)) AS required, SUM(app_indent) AS app_ordered
         FROM ${source.sql}
        WHERE org_id=? AND delivery_date BETWEEN ? AND ? AND app_indent IS NOT NULL
        GROUP BY delivery_date`,
      [...source.params, user.orgId, from, to],
    );
    const forecasts = new Map<string, SavedDay>(forecastDays.map((r: any) =>
      [r.day, { requirement: num(r.required), appOrdered: num(r.app_ordered) }]));
    const n = (v: any): number => (v === null || v === undefined ? 0 : Number(v));

    const byDay = byDayRaw.map((d: any) => {
      const requirement = n(d.requirement);
      const arrived = n(d.arrived);
      const appArrivedV = n(d.app_arrived);
      const plantMiss = arrived - requirement;
      const appMiss = appArrivedV - requirement;
      return {
        mlPredicted: n(d.ml_predicted),
        deliveryDate: d.delivery_date,
        centres: n(d.centres),
        requirement,
        ordered: n(d.ordered),
        appOrdered: n(d.app_ordered),
        arrived,
        appArrived: appArrivedV,
        plantMiss,
        appMiss,
        // Strictly closer, so an exact tie counts for neither side.
        winner:
          Math.abs(appMiss) < Math.abs(plantMiss)
            ? 'app'
            : Math.abs(plantMiss) < Math.abs(appMiss)
              ? 'plant'
              : 'tie',
      };
    });

    // ── Overall: volume-weighted across the period ──
    // Summing the absolute DAY misses, not the centre-day misses, so a day that
    // is short at one centre and long at another is judged on the net position
    // the mill actually faced.
    const totals = byDay.reduce(
      (a: any, d: any) => ({
        days: a.days + 1,
        centres: a.centres + d.centres,
        requirement: a.requirement + d.requirement,
        ordered: a.ordered + d.ordered,
        appOrdered: a.appOrdered + d.appOrdered,
        arrived: a.arrived + d.arrived,
        appArrived: a.appArrived + d.appArrived,
        plantAbsError: a.plantAbsError + Math.abs(d.plantMiss),
        appAbsError: a.appAbsError + Math.abs(d.appMiss),
        plantBias: a.plantBias + d.plantMiss,
        appBias: a.appBias + d.appMiss,
        plantWins: a.plantWins + (d.winner === 'plant' ? 1 : 0),
        appWins: a.appWins + (d.winner === 'app' ? 1 : 0),
        mlPredicted: a.mlPredicted + d.mlPredicted,
        mlAbsError: a.mlAbsError + Math.abs(d.arrived - d.mlPredicted),
      }),
      {
        days: 0, centres: 0, requirement: 0, ordered: 0, appOrdered: 0, arrived: 0,
        appArrived: 0, plantAbsError: 0, appAbsError: 0, plantBias: 0, appBias: 0,
        plantWins: 0, appWins: 0, mlPredicted: 0, mlAbsError: 0,
      }
    );

    // ── Per centre: diagnostic, with the allocation caveat attached in the UI ──
    const [byCentreRaw]: any = await pool.query(
      `SELECT centre_id, centre_name, is_gate, ${sums} ${scope}
        GROUP BY centre_id, centre_name, is_gate
        ORDER BY SUM(requirement) DESC`,
      [...source.params, user.orgId, from, to, cutoffDate]
    );

    const byCentre = byCentreRaw.map((c: any) => {
      const requirement = n(c.requirement);
      const arrived = n(c.arrived);
      const appArrivedV = n(c.app_arrived);
      return {
        centreId: c.centre_id,
        centreName: c.centre_name,
        isGate: c.is_gate === 1,
        centres: n(c.centres),
        requirement,
        ordered: n(c.ordered),
        appOrdered: n(c.app_ordered),
        arrived,
        appArrived: appArrivedV,
        plantMiss: arrived - requirement,
        appMiss: appArrivedV - requirement,
        mlPredicted: n(c.ml_predicted),
      };
    });

    // Coverage: how much of the period can be scored at all. A verdict built on
    // a handful of days is not evidence, so the screen shows this beside it.
    const [coverage]: any = await pool.query(
      `SELECT COUNT(DISTINCT delivery_date)                        AS total_days,
              COUNT(*)                                             AS total_rows,
              SUM(actual_indent IS NOT NULL AND actual_indent > 0) AS with_ordered,
              SUM(actual_arrival IS NOT NULL)                      AS with_arrived,
              COUNT(DISTINCT CASE WHEN delivery_date > ${settledCutoff}
                                  THEN delivery_date END)          AS days_still_arriving
         FROM ${source.sql}
        WHERE org_id = ? AND delivery_date BETWEEN ? AND ?`,
      [cutoffDate, ...source.params, user.orgId, from, to]
    );

    // The dashboard compares the forecast made before arrivals with the full
    // mill totals. This sum includes every forecast centre, even when it had
    // no plant order and was excluded from the accuracy calculation above.
    const [forecastByDay]: any = await pool.query(
      `SELECT DATE_FORMAT(delivery_date, '%Y-%m-%d') AS deliveryDate,
              SUM(app_expected_arrival) AS expected, 'saved' AS source
         FROM indent_ledger
        WHERE org_id = ? AND delivery_date BETWEEN ? AND ? AND app_indent IS NOT NULL
        GROUP BY delivery_date
       HAVING COUNT(app_expected_arrival) > 0
          AND SUM(CASE WHEN app_indent > 0 AND app_expected_arrival IS NULL THEN 1 ELSE 0 END) = 0
        UNION ALL
       SELECT DATE_FORMAT(delivery_date, '%Y-%m-%d'), SUM(requirement), 'recalculated'
         FROM rerun_ledger
        WHERE org_id = ? AND delivery_date BETWEEN ? AND ? AND method = 'nowcast' AND app_indent > 0
        GROUP BY delivery_date
       HAVING COUNT(requirement) = COUNT(*)`,
      [user.orgId, from, to, user.orgId, from, to],
    );

    const [uploadedRows]: any = await pool.query(
      `SELECT data_type, DATE_FORMAT(${sqlDeliveryDay('jt.delivery')}, '%Y-%m-%d') AS day,
              SUM(CAST(REPLACE(COALESCE(jt.qty, jt.qty_short), ',', '') AS DECIMAL(16,4))) AS volume
         FROM org_data_files f, JSON_TABLE(f.data_json, '$[*]' COLUMNS (
              delivery VARCHAR(48) PATH '$."Indent Date"',
              purchase VARCHAR(48) PATH '$."Purchase Date"',
              qty VARCHAR(48) PATH '$."Qty in Qtls"',
              qty_short VARCHAR(48) PATH '$."Qty"'
         )) jt
        WHERE f.org_id = ? AND (f.data_type = 'INDENT' OR
              (f.data_type = 'PURCHASE' AND ${sqlDeliveryDay('jt.purchase')} < DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 330 MINUTE))))
        GROUP BY data_type, day HAVING day BETWEEN ? AND ?
        ORDER BY day`,
      [user.orgId, from, to],
    );
    const uploads = new Map<string, UploadedDay>();
    for (const row of uploadedRows) {
      const entry = uploads.get(row.day) ?? { ordered: null, arrived: null };
      if (row.data_type === 'INDENT') entry.ordered = num(row.volume);
      else entry.arrived = num(row.volume);
      uploads.set(row.day, entry);
    }
    const expected = new Map<string, number>();
    for (const row of forecastByDay) {
      if (row.source === 'saved' || !expected.has(row.deliveryDate)) expected.set(row.deliveryDate, Number(row.expected));
    }
    const historyByDay = deliveryHistory(byDay, forecasts, uploads, expected, cutoffDate);
    const closed = historyByDay.filter(d => d.closed);
    res.json({ ok: true, view, overall: totals, byDay, byCentre, forecastByDay, historyByDay,
      coverage: { ...coverage[0], closed_days: closed.length, unscored_closed_days: closed.filter(d => d.winner === null).length,
        days_still_arriving: historyByDay.filter(d => !d.closed && d.ordered !== null).length } });
  } catch (err) {
    console.error('GET /api/feedback/scorecard:', err);
    res.status(500).json({ ok: false, error: 'Failed to build scorecard' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/feedback/scorecard/rows?from=&to=&view=
// One row per centre and delivery day, exactly the rows the scorecard sums,
// for the downloadable Excel file.
// ---------------------------------------------------------------------------
router.get('/scorecard/rows', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { from, to } = req.query;
    const view = scorecardView(req.query.view);
    if (!isIsoDate(from) || !isIsoDate(to)) {
      return res.status(400).json({ ok: false, error: 'from and to must be YYYY-MM-DD' });
    }
    const { source, cutoffDate } = await scorecardSource(user.orgId, view);
    const [rows]: any = await pool.query(
      `SELECT DATE_FORMAT(delivery_date, '%Y-%m-%d') AS delivery_date, centre_id, centre_name, is_gate,
              requirement, actual_indent, actual_arrival, app_indent,
              COALESCE(ml_maturity, requirement / NULLIF(app_indent, 0)) AS ml_rate
         FROM ${source.sql}
        WHERE org_id = ? AND delivery_date BETWEEN ? AND ?
          AND requirement > 0 AND app_indent IS NOT NULL
          AND actual_indent > 0 AND actual_arrival IS NOT NULL
          AND delivery_date <= ?
        ORDER BY delivery_date DESC, is_gate DESC, centre_name ASC`,
      [...source.params, user.orgId, from, to, cutoffDate]
    );
    res.json({ ok: true, view, rows });
  } catch (err) {
    console.error('GET /api/feedback/scorecard/rows:', err);
    res.status(500).json({ ok: false, error: 'Failed to load scorecard rows' });
  }
});

export default router;
