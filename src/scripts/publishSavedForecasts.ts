/**
 * One-time back-fill: publish forecasts the plant team saved but never pressed
 * "Publish forecast" on.
 *
 * For each decision day in the range it takes the LAST calculation saved on
 * that same day (IST) — a forecast made before any of its cane could arrive —
 * and publishes it. Days that already have a published forecast are skipped,
 * and so are backdated runs (saved after their decision day).
 *
 * Run on the server from the app folder (it reads .env from there):
 *   node dist/scripts/publishSavedForecasts.js --org=1 --from=2026-12-11 --to=2026-12-23           # dry run
 *   node dist/scripts/publishSavedForecasts.js --org=1 --from=2026-12-11 --to=2026-12-23 --apply   # write
 */
import { pool } from '../db';
import { audit } from '../services/auditLog';
import { publishRunForecast } from '../services/publishForecast';

const arg = (name: string) => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1];
const isIso = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const istDay = (epochSeconds: number) => new Date(epochSeconds * 1000 + 330 * 60_000).toISOString().slice(0, 10);

async function main() {
  const orgId = Number(arg('org'));
  const from = arg('from');
  const to = arg('to');
  const apply = process.argv.includes('--apply');
  if (!Number.isSafeInteger(orgId) || orgId <= 0 || !isIso(from) || !isIso(to) || from > to) {
    throw new Error('Usage: --org=<id> --from=YYYY-MM-DD --to=YYYY-MM-DD [--apply]');
  }

  const [runs]: any = await pool.query(
    `SELECT id, name, JSON_UNQUOTE(JSON_EXTRACT(inputs_json, '$.currentDate')) AS decision_day,
            JSON_EXTRACT(inputs_json, '$.isScenario') AS scenario, UNIX_TIMESTAMP(created_at) AS saved_at,
            JSON_EXTRACT(inputs_json, '$.deliveryLagDays') AS lag_days
       FROM calculation_runs
      WHERE org_id=? AND decision_snapshot IS NOT NULL
      ORDER BY created_at, id`,
    [orgId],
  );
  // Last same-day save per decision day.
  const chosen = new Map<string, { id: number; name: string; delivery: string }>();
  for (const run of runs) {
    const day = new Date(run.decision_day);
    if (!Number.isFinite(day.getTime()) || String(run.scenario) === 'true') continue;
    const decision = day.toISOString().slice(0, 10);
    if (decision < from || decision > to || istDay(Number(run.saved_at)) !== decision) continue;
    const lag = run.lag_days === null || run.lag_days === undefined ? 3 : Number(run.lag_days);
    if (!Number.isInteger(lag) || lag < 0 || lag > 14) continue;
    day.setUTCDate(day.getUTCDate() + lag);
    chosen.set(decision, { id: Number(run.id), name: String(run.name), delivery: day.toISOString().slice(0, 10) });
  }

  console.log(`${apply ? 'APPLY' : 'DRY RUN'} org ${orgId}, decision days ${from}..${to}`);
  for (const [decision, run] of [...chosen].sort(([a], [b]) => a.localeCompare(b))) {
    const [published]: any = await pool.query(
      'SELECT DISTINCT run_id FROM indent_ledger WHERE org_id=? AND delivery_date=? AND app_indent IS NOT NULL',
      [orgId, run.delivery],
    );
    if (published.length) {
      console.log(`  ${decision}  run ${run.id}  skip: already published (run ${published.map((p: any) => p.run_id).join(', ')})`);
      continue;
    }
    if (!apply) {
      console.log(`  ${decision}  run ${run.id}  would publish for delivery ${run.delivery}  (${run.name})`);
      continue;
    }
    const outcome = await publishRunForecast(orgId, run.id, { savedOnDecisionDay: true });
    if (outcome.ok) {
      await audit({ orgId, action: 'forecast_published', entity: 'calculation', entityId: run.id,
        detail: { deliveryDate: outcome.deliveryDate, backfill: true } });
      console.log(`  ${decision}  run ${run.id}  ${outcome.status} for delivery ${outcome.deliveryDate}`);
    } else {
      console.log(`  ${decision}  run ${run.id}  FAILED: ${outcome.error}`);
    }
  }
}

main()
  .catch(err => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; })
  .finally(() => pool.end());
