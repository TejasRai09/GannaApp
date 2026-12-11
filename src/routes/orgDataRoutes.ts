// backend/src/routes/orgDataRoutes.ts
import { Router, json } from 'express';
import { pool } from '../db';
import { requireAuth, AuthRequest, requireRole } from '../middleware/authMiddleware';
import { auditFromReq } from '../services/auditLog';
import { canonicalOperatingRows, validateOperatingRows } from '../domain/operatingData';

const router = Router();
const revisionSql = "SHA2(CONCAT(file_name, CHAR(0), data_json), 256)";

// Utility – validate type param
const ALLOWED_TYPES = ['BONDING', 'INDENT', 'PURCHASE', 'YARD_BALANCE'] as const;
type DataType = (typeof ALLOWED_TYPES)[number];

const normalizeType = (raw: string): DataType | null => {
  const upper = raw.toUpperCase();
  return ALLOWED_TYPES.includes(upper as DataType) ? (upper as DataType) : null;
};

/**
 * GET /api/org-data/my-org
 * Returns all saved files for current user's organization
 */
router.get('/my-org', requireAuth, async (req: AuthRequest, res) => {
  try {
    const orgId = req.user!.orgId;

    const [rows]: any = await pool.query(
      `SELECT id, org_id, data_type, file_name, data_json, last_updated, ${revisionSql} AS revision
       FROM org_data_files
       WHERE org_id = ?`,
      [orgId]
    );

    res.json({ ok: true, files: rows });
  } catch (err) {
    console.error('GET /api/org-data/my-org error:', err);
    res.status(500).json({ ok: false, error: 'Failed to load org data files' });
  }
});

/**
 * POST /api/org-data/:type
 * Body: { fileName: string, data: any[] }
 * Saves / overwrites the file for this org + type
 */
// Uploading or replacing source data is an auditor action.
router.post('/:type', requireAuth, requireRole('auditor'), json({ limit: '32mb' }), async (req: AuthRequest, res) => {
  try {
    const orgId = req.user!.orgId;
    const rawType = req.params.type;
    const dataType = normalizeType(rawType);

    if (!dataType) {
      return res.status(400).json({ ok: false, error: 'Invalid data type' });
    }

    const { fileName, data, revision } = req.body;

    if (typeof fileName !== 'string' || !fileName || fileName.length > 255 || !Array.isArray(data)) {
      return res
        .status(400)
        .json({ ok: false, error: 'fileName and data[] are required' });
    }
    if (revision !== null && (typeof revision !== 'string' || !/^[a-f\d]{64}$/.test(revision))) {
      return res.status(400).json({ ok: false, error: 'Reload the data before saving so the current revision can be checked.' });
    }
    try {
      validateOperatingRows(dataType, data);
    } catch (err) {
      return res.status(400).json({ ok: false, error: (err as Error).message });
    }

    const dataJson = JSON.stringify(canonicalOperatingRows(data));

    const connection = await pool.getConnection();
    let saved: { revision: string; last_updated: Date };
    try {
      await connection.beginTransaction();
      await connection.query('SELECT id FROM organizations WHERE id=? FOR UPDATE', [orgId]);
      const [[current]]: any = await connection.query(
        `SELECT ${revisionSql} AS revision FROM org_data_files WHERE org_id=? AND data_type=? FOR UPDATE`, [orgId, dataType]);
      if ((current?.revision ?? null) !== revision) {
        return res.status(409).json({ ok: false, error: 'This file was updated in another session. Refresh the data and try again.' });
      }
      await connection.query(
        `INSERT INTO org_data_files (org_id, data_type, file_name, data_json) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE file_name=VALUES(file_name), data_json=VALUES(data_json)`,
        [orgId, dataType, fileName, dataJson]);
      const [[stored]]: any = await connection.query(
        `SELECT ${revisionSql} AS revision, last_updated FROM org_data_files WHERE org_id=? AND data_type=?`, [orgId, dataType]);
      saved = stored;
      await connection.commit();
    } finally {
      await connection.rollback().catch(() => {});
      connection.release();
    }

    // Uploading or clearing source data is destructive and was previously
    // invisible: bonding and the yard file were both wiped with nothing in the
    // log to say who did it or when.
    const rowCount = Array.isArray(data) ? data.length : 0;
    await auditFromReq(req, rowCount === 0 ? 'data_cleared' : 'data_uploaded', {
      entity: dataType,
      detail: { fileName, rows: rowCount },
    });

    res.json({ ok: true, ...saved });
  } catch (err) {
    console.error('POST /api/org-data/:type error:', err);
    res.status(500).json({ ok: false, error: 'Failed to save org data file' });
  }
});

export default router;
