import { buildScorecard, type CentreForecast } from '../domain/scorecardReport';
import { datedYardStock, shiftDeliveryDate } from '../domain/deliveryReceipts';
import { parseBusinessDay, parseQuintals } from '../domain/operatingData';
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


type ScorecardView = 'improved' | 'asran' | 'replay';
const scorecardView = (value: unknown): ScorecardView =>
  value === 'improved' || value === 'replay' ? value : 'asran';

function forecastSource(orgId: number, view: ScorecardView) {
  const base = 'org_id, delivery_date, centre_id, centre_name, is_gate, requirement, app_indent, actual_arrival';
  if (view === 'asran') return { sql: 'indent_ledger AS src', params: [] };
  const replay = `SELECT ${base}, NULL AS run_id FROM rerun_ledger r WHERE r.org_id=? AND r.method='nowcast'`;
  if (view === 'replay') return { sql: `(${replay}) AS src`, params: [orgId] };
  return {
    sql: `(SELECT ${base}, run_id FROM indent_ledger WHERE org_id=? AND method='nowcast'
           UNION ALL
           ${replay}
             AND NOT EXISTS (SELECT 1 FROM indent_ledger l
               WHERE l.org_id=r.org_id AND l.delivery_date=r.delivery_date AND l.method='nowcast' AND l.app_indent IS NOT NULL)
           UNION ALL
           SELECT ${base}, run_id FROM indent_ledger h WHERE h.org_id=? AND (h.method IS NULL OR h.method<>'nowcast')
             AND NOT EXISTS (SELECT 1 FROM rerun_ledger r
               WHERE r.org_id=h.org_id AND r.delivery_date=h.delivery_date AND r.method='nowcast' AND r.app_indent IS NOT NULL)
             AND NOT EXISTS (SELECT 1 FROM indent_ledger l
               WHERE l.org_id=h.org_id AND l.delivery_date=h.delivery_date AND l.method='nowcast' AND l.app_indent IS NOT NULL)
           ) AS src`,
    params: [orgId, orgId, orgId],
  };
}

function savedCentreMapping(value: unknown): CentreForecast['mapping'] {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

async function readScorecard(orgId: number, from: string, to: string, view: ScorecardView) {
  const source = forecastSource(orgId, view);
  const [[forecastRows], [files]]: any = await Promise.all([
    pool.query(
      `SELECT DATE_FORMAT(src.delivery_date, '%Y-%m-%d') AS day, src.centre_id, src.centre_name, src.is_gate,
              src.requirement, src.app_indent, src.actual_arrival,
              JSON_EXTRACT(runs.inputs_json, '$.centerMapping') AS centre_mapping,
              COALESCE(JSON_UNQUOTE(JSON_EXTRACT(runs.inputs_json, '$.deliveryLagDays')), settings.delivery_lag_days, 3) AS delivery_lag_days,
              JSON_UNQUOTE(JSON_EXTRACT(runs.inputs_json, '$.currentDate')) AS decision_day,
              JSON_UNQUOTE(JSON_EXTRACT(runs.inputs_json, '$.availableStockGate')) AS stock_gate,
              JSON_UNQUOTE(JSON_EXTRACT(runs.inputs_json, '$.availableStockCentre')) AS stock_centre,
              runs.decision_snapshot IS NOT NULL AS archived
         FROM ${source.sql}
         LEFT JOIN calculation_runs runs ON runs.id=src.run_id AND runs.org_id=src.org_id
         LEFT JOIN org_settings settings ON settings.org_id=src.org_id
        WHERE src.org_id=? AND src.delivery_date BETWEEN ? AND ? AND src.app_indent IS NOT NULL`,
      [...source.params, orgId, from, to],
    ),
    pool.query(
      `SELECT data_type, data_json FROM org_data_files WHERE org_id=? AND data_type IN ('INDENT','PURCHASE','YARD_BALANCE')`,
      [orgId],
    ),
  ]);
  const filesByType = new Map<string, object[]>(files.map((row: any) => [
    row.data_type, typeof row.data_json === 'string' ? JSON.parse(row.data_json) : row.data_json,
  ]));
  const stockDates = datedYardStock(filesByType.get('YARD_BALANCE') ?? []);
  const eligible = view === 'asran' ? forecastRows : forecastRows.filter((row: any) => {
    const lag = Number(row.delivery_lag_days);
    if (!Number.isInteger(lag) || lag < 0 || lag > 14) return false;
    const decision = shiftDeliveryDate(row.day, -lag);
    return stockDates.has(decision) || (Boolean(Number(row.archived))
      && parseBusinessDay(row.decision_day) === decision
      && parseQuintals(row.stock_gate) !== null && parseQuintals(row.stock_centre) !== null);
  });
  const forecasts: CentreForecast[] = eligible.map((row: any) => ({
    date: row.day,
    centre: row.centre_id,
    name: row.centre_name,
    isGate: row.is_gate === 1,
    requirement: num(row.requirement) === null ? null : Math.max(0, Number(row.requirement)),
    indent: Number(row.app_indent),
    recordedReceipt: num(row.actual_arrival),
    mapping: savedCentreMapping(row.centre_mapping),
  }));
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  return buildScorecard(forecasts, filesByType.get('INDENT') ?? [], filesByType.get('PURCHASE') ?? [], today);
}

router.get('/scorecard', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { from, to } = req.query;
    if (!isIsoDate(from) || !isIsoDate(to)) {
      return res.status(400).json({ ok: false, error: 'from and to must be YYYY-MM-DD' });
    }
    const view = scorecardView(req.query.view);
    const { rows, ...report } = await readScorecard(req.user!.orgId, from, to, view);
    res.json({ ok: true, view, ...report, byDay: report.historyByDay, ...(req.query.detail === '1' ? { rows } : {}) });
  } catch (err) {
    console.error('GET /api/feedback/scorecard:', err);
    res.status(500).json({ ok: false, error: 'Failed to build scorecard' });
  }
});

router.get('/scorecard/rows', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { from, to } = req.query;
    if (!isIsoDate(from) || !isIsoDate(to)) {
      return res.status(400).json({ ok: false, error: 'from and to must be YYYY-MM-DD' });
    }
    const view = scorecardView(req.query.view);
    const { rows } = await readScorecard(req.user!.orgId, from, to, view);
    res.json({ ok: true, view, rows });
  } catch (err) {
    console.error('GET /api/feedback/scorecard/rows:', err);
    res.status(500).json({ ok: false, error: 'Failed to load scorecard rows' });
  }
});

export default router;
