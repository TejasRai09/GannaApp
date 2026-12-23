import { gunzipSync } from 'node:zlib';
import { parseBusinessDay } from '../domain/operatingData';
import { Router } from 'express';
import { pool } from '../db';
import { requireAuth, AuthRequest, requireRole } from '../middleware/authMiddleware';
import { publishRunForecast } from '../services/publishForecast';
import { auditFromReq } from '../services/auditLog';

const router = Router();

/**
 * POST /api/calculations
 * Body: { name, inputs, results, decisionSnapshot?: base64 gzip }
 */
// Running and saving a calculation is an auditor action; a viewer reads only.
router.post('/', requireAuth, requireRole('auditor'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { name, inputs, results, decisionSnapshot } = req.body;

    if (typeof name !== 'string' || !name.trim() || name.length > 255 || !parseBusinessDay(inputs?.currentDate)) {
      return res.status(400).json({ ok: false, error: 'A named calculation with a valid decision date is required.' });
    }
    const snapshot = typeof decisionSnapshot === 'string' ? Buffer.from(decisionSnapshot, 'base64') : null;
    try {
      if (!snapshot) throw new Error('Missing archive');
      const archive = JSON.parse(gunzipSync(snapshot, { maxOutputLength: 45 * 1024 * 1024 }).toString('utf8'));
      if (archive.policy !== 'decision-cutoff-v1' || parseBusinessDay(archive.inputs?.currentDate) !== parseBusinessDay(inputs.currentDate)
          || !Array.isArray(archive.inputs?.bondingData) || !Array.isArray(archive.inputs?.indentData) || !Array.isArray(archive.inputs?.purchaseData)) {
        throw new Error('Invalid archive');
      }
    } catch {
      return res.status(400).json({ ok: false, error: 'A valid archive of the inputs for this decision is required.' });
    }

    const table = results?.tableData;
    if (!Array.isArray(table) || !table.length || table.length > 500 || table.some(
      (r: any) => !r?.centreId || typeof r.indentToRaise !== 'number' || !Number.isFinite(r.indentToRaise)
          || r.indentToRaise < 0 || r.indentToRaise > 10_000_000,
    ) || new Set(table.map((r: any) => String(r.centreId))).size !== table.length) {
      return res.status(400).json({ ok: false, error: 'The decision contains invalid or duplicate centre recommendations.' });
    }
    const totalIndent = table.reduce((sum: number, r: any) => sum + r.indentToRaise, 0);

    const [result]: any = await pool.query(
      `INSERT INTO calculation_runs
         (org_id, user_id, name, inputs_json, results_json, total_indent, centre_count, decision_snapshot)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [user.orgId, user.id, name, JSON.stringify(inputs), JSON.stringify(results),
       totalIndent, table.length, snapshot]
    );

    const insertedId = result.insertId;

    const [rows]: any = await pool.query(
      `SELECT id, org_id, user_id, name, inputs_json, total_indent, centre_count, created_at,
              decision_snapshot IS NOT NULL AS has_decision_snapshot
       FROM calculation_runs WHERE id = ? LIMIT 1`,
      [insertedId]
    );

    // Publish today's forecast to the Scorecard as part of saving it, so a
    // missed click cannot leave a gap. A backdated or scenario run is not
    // published (see publishRunForecast); the save itself never fails on this.
    let published: string | null = null;
    if (!inputs?.isScenario) {
      try {
        const outcome = await publishRunForecast(user.orgId, Number(insertedId), { replaceSameDay: true });
        if (outcome.ok) {
          published = outcome.deliveryDate;
          if (outcome.status !== 'unchanged') {
            void auditFromReq(req, 'forecast_published', {
              entity: 'calculation', entityId: insertedId, detail: { deliveryDate: outcome.deliveryDate, automatic: true, status: outcome.status },
            });
          }
        }
      } catch (err) {
        console.error('Automatic forecast publish failed:', err);
      }
    }

    res.json({ ok: true, run: rows[0], published });
  } catch (err) {
    console.error('Error saving calculation run:', err);
    res.status(500).json({ ok: false, error: 'Failed to save calculation run' });
  }
});

/**
 * DELETE /api/calculations/:id
 */
router.delete('/:id', requireAuth, requireRole('auditor'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { id } = req.params;

    if (!id) {
      return res.status(400).json({ ok: false, error: 'Missing calculation id' });
    }

    const [rows]: any = await pool.query(
      `SELECT id FROM calculation_runs WHERE id = ? AND org_id = ? LIMIT 1`,
      [id, user.orgId]
    );

    if (!rows || rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Calculation not found' });
    }

    const [delResult]: any = await pool.query(
      `DELETE FROM calculation_runs WHERE id=? AND org_id=? AND NOT EXISTS (
         SELECT 1 FROM indent_ledger WHERE org_id=? AND run_id=? AND app_indent IS NOT NULL
       )`,
      [id, user.orgId, user.orgId, id]
    );

    if (!delResult || delResult.affectedRows === 0) {
      return res.status(409).json({ ok: false, error: 'Published calculations are kept in the audit history.' });
    }

    res.json({ ok: true, id });
  } catch (err) {
    console.error('Error deleting calculation run:', err);
    res.status(500).json({ ok: false, error: 'Failed to delete calculation run' });
  }
});

/**
 * GET /api/calculations/my-org
 * Returns all runs without results_json for fast loading
 */
router.get('/my-org', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.user!;

    const [rows]: any = await pool.query(
      `SELECT id, org_id, user_id, name,
              JSON_REMOVE(inputs_json, ${BULK_INPUTS.map(() => '?').join(', ')}) AS inputs_json,
              total_indent, centre_count, created_at, decision_snapshot IS NOT NULL AS has_decision_snapshot
       FROM calculation_runs
       WHERE org_id = ?
       ORDER BY created_at DESC`,
      [...BULK_INPUTS, user.orgId]
    );

    res.json({ ok: true, runs: rows });
  } catch (err) {
    console.error('Error loading calculation runs:', err);
    res.status(500).json({ ok: false, error: 'Failed to load calculation runs' });
  }
});

/**
 * GET /api/calculations/:id
 * Returns a single run with full results_json
 */
/**
 * Three arrays inside results_json are only read by the detailed analysis
 * tabs, and all three grow with the season because they copy source rows:
 * maturityAnalysisPurchases holds every linked purchase, fullSeasonAnalysis
 * and closedIndentAnalysis every indent. Together they are most of the
 * payload, and by season end they would be tens of megabytes per run.
 *
 * The dashboard needs none of them, so ?summary=1 drops them in SQL — the
 * server never loads them into memory, which matters on a 2 GB instance with
 * several viewers refreshing at once.
 */
/**
 * Older runs stored the entire source dataset inside inputs_json — every
 * bonding, indent and purchase row. Twenty of them made the history list a
 * 100 MB, 22-second response on every login. New runs no longer save it, but
 * these are stripped on read so existing rows stop hurting too.
 */
const BULK_INPUTS = ['$.bondingData', '$.indentData', '$.purchaseData'];

const HEAVY_FIELDS = [
  '$.maturityAnalysisPurchases',
  '$.fullSeasonAnalysis',
  '$.closedIndentAnalysis',
];

router.get('/:id/decision-snapshot', requireAuth, requireRole('auditor'), async (req: AuthRequest, res) => {
  try {
    const [rows]: any = await pool.query(
      'SELECT id, decision_snapshot FROM calculation_runs WHERE id = ? AND org_id = ? LIMIT 1',
      [req.params.id, req.user!.orgId]
    );
    const row = rows[0];
    if (!row?.decision_snapshot) {
      return res.status(404).json({ ok: false, error: 'No decision inputs were saved for this calculation' });
    }
    res.set('Cache-Control', 'private, no-store');
    res.attachment(`ganna-decision-${row.id}.json.gz`).send(row.decision_snapshot);
  } catch (err) {
    console.error('Error loading decision inputs:', err);
    res.status(500).json({ ok: false, error: 'Failed to load decision inputs' });
  }
});

router.get('/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { id } = req.params;
    const summary = req.query.summary === '1';

    const resultsExpr = summary
      ? `JSON_REMOVE(results_json, ${HEAVY_FIELDS.map(() => '?').join(', ')}) AS results_json`
      : 'results_json';
    const inputsExpr = `JSON_REMOVE(inputs_json, ${BULK_INPUTS.map(() => '?').join(', ')}) AS inputs_json`;
    // Order matters: inputsExpr appears before resultsExpr in the SELECT, so
    // its placeholders must be bound first. Getting this backwards silently
    // removes nothing from either column rather than failing.
    const params = summary
      ? [...BULK_INPUTS, ...HEAVY_FIELDS, id, user.orgId]
      : [...BULK_INPUTS, id, user.orgId];

    const [rows]: any = await pool.query(
      `SELECT id, org_id, user_id, name, ${inputsExpr}, ${resultsExpr}, total_indent, centre_count, created_at,
              decision_snapshot IS NOT NULL AS has_decision_snapshot
       FROM calculation_runs
       WHERE id = ? AND org_id = ? LIMIT 1`,
      params
    );

    if (!rows || rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Calculation not found' });
    }

    res.json({ ok: true, run: rows[0] });
  } catch (err) {
    console.error('Error loading calculation run:', err);
    res.status(500).json({ ok: false, error: 'Failed to load calculation run' });
  }
});

export default router;
