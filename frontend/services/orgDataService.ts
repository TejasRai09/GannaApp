import { apiFetch } from './apiClient';

export type OrgDataKind = 'bonding' | 'indent' | 'purchase' | 'yard_balance';

export interface OrgDataFile<T> {
  id?: number;
  org_id?: number;
  data_type?: string;
  file_name: string;
  data_json?: string;
  data: T[];
  last_updated?: string;
  revision?: string;
}

export async function fetchOrgData<T = any>(token: string) {
  return apiFetch<{ ok: boolean; files: OrgDataFile<T>[] }>(`/api/org-data/my-org`, { token });
}

export async function saveOrgData<T>(token: string, kind: OrgDataKind, fileName: string, data: T[], revision: string | null) {
  const json = JSON.stringify({ fileName, data, revision });
  const gzip = json.length > 1_000_000 && typeof CompressionStream !== 'undefined';
  const body = gzip
    ? await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).blob()
    : json;
  return apiFetch<{ ok: boolean; revision: string; last_updated: string }>(`/api/org-data/${kind}`, {
    method: 'POST',
    token,
    headers: gzip ? { 'Content-Encoding': 'gzip' } : undefined,
    body,
  });
}
