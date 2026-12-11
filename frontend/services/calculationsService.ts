import { apiFetch } from './apiClient';
import type { CalculationInputs, CalculationResults, CalculationRun } from '../types';

export async function saveCalculation(
  token: string,
  name: string,
  inputs: CalculationRun['inputs'],
  results: CalculationResults,
  decisionInputs: CalculationInputs,
) {
  const snapshot = new Blob([JSON.stringify({ policy: 'decision-cutoff-v1', inputs: decisionInputs })]);
  const compressed = snapshot.stream().pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(compressed).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return apiFetch<{ ok: boolean; run?: any }>(`/api/calculations`, {
    method: 'POST',
    token,
    body: JSON.stringify({ name, inputs, results, decisionSnapshot: btoa(binary) })
  });
}

export async function downloadDecisionSnapshot(token: string, runId: string) {
  const response = await fetch(`/api/calculations/${encodeURIComponent(runId)}/decision-snapshot`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error('Could not download the decision inputs.');
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = `ganna-decision-${runId}.json.gz`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export async function fetchCalculations(token: string) {
  return apiFetch<{ ok: boolean; runs: any[] }>(`/api/calculations/my-org`, { token });
}

/**
 * One saved run.
 *
 * `summary` drops the three arrays that only the detailed analysis tabs read
 * and that grow with the season (every linked purchase, every season indent).
 * They are most of the payload — by season end they would be tens of megabytes
 * — and the dashboard needs none of them.
 */
export async function fetchCalculation(token: string, runId: string, summary = false) {
  const qs = summary ? '?summary=1' : '';
  return apiFetch<{ ok: boolean; run: any }>(
    `/api/calculations/${encodeURIComponent(runId)}${qs}`, { token });
}

export async function deleteCalculation(token: string, runId: string) {
  return apiFetch(`/api/calculations/${encodeURIComponent(runId)}`, {
    method: 'DELETE',
    token,
  });
}
