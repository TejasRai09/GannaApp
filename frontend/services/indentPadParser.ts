/**
 * Reads the plant team's Daily Indent Pad, saved from Excel as CSV, into the
 * same rows the indent export produces: one row per centre and date.
 *
 * The pad is laid out for people, not machines: a title, a header row of dates
 * (30.10.26, 31.10.26, ...), one row per centre with its code, zone subtotal
 * rows without a code, grand totals, and below them a second, society-wise
 * summary table with its own row of dates. This keeps only centre rows of the
 * first table: a row whose code cell is a whole number, read until the summary
 * table's date row begins.
 *
 * Rows carry Source: 'pad', which is how the engine knows the indent is the
 * decided figure and not the slip export.
 */

export interface PadRow {
    Code: string;
    'Center Name': string;
    'Indent Date': string;   // dd/mm/yyyy, as the indent export writes it
    'Qty in Qtls': string;
    Source: 'pad';
}

export interface PadParseResult {
    rows: PadRow[];
    centres: number;
    firstDate: string | null;
    lastDate: string | null;
}

const splitCsvLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
            if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted;
        } else if (ch === ',' && !quoted) { out.push(cur); cur = ''; }
        else cur += ch;
    }
    out.push(cur);
    return out.map(c => c.trim());
};

/** "30.10.26", "30-10-2026", "30/10/2026", "12.04.024" -> "2026-10-30"; anything else -> null. */
const headerDate = (cell: string): string | null => {
    const m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/.exec(cell.trim());
    if (!m) return null;
    const d = Number(m[1]), mo = Number(m[2]);
    const y = 2000 + Number(m[3].slice(-2));
    if (d < 1 || d > 31 || mo < 1 || mo > 12) return null;
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

const isDateRow = (cells: string[]): boolean => cells.filter(c => headerDate(c) !== null).length >= 5;
const isCode = (cell: string): boolean => /^\d{1,4}$/.test(cell.trim()) && Number(cell) > 0;
const qty = (cell: string): number => {
    const v = parseFloat(cell.replace(/,/g, ''));
    return Number.isFinite(v) ? v : 0;
};

/** Returns null when the text is not a recognisable indent pad. */
export const parseIndentPad = (text: string): PadParseResult | null => {
    const lines = text.replace(/^﻿/, '').split(/\r\n|\n|\r/).map(splitCsvLine);
    const h = lines.findIndex(isDateRow);
    if (h < 0) return null;
    const header = lines[h];
    const dateCols: { col: number; iso: string }[] = [];
    header.forEach((c, i) => { const iso = headerDate(c); if (iso) dateCols.push({ col: i, iso }); });
    const firstDateCol = dateCols[0].col;

    // The block of centre rows ends where the next table's date row starts.
    let end = lines.length;
    for (let i = h + 1; i < lines.length; i++) if (isDateRow(lines[i])) { end = i; break; }
    const body = lines.slice(h + 1, end);

    // The code column: left of the dates, whole numbers with a name beside them.
    // Counting whole numbers alone picks the Standard column, which has more of
    // them (its zone subtotals too) but has the first date column beside it.
    const isName = (cell: string | undefined) => !!cell && !/^[\d.,\s-]+$/.test(cell);
    let codeCol = -1, best = 0;
    for (let c = 0; c < firstDateCol - 1; c++) {
        const n = body.filter(r => r[c] !== undefined && isCode(r[c]) && isName(r[c + 1])).length;
        if (n > best) { best = n; codeCol = c; }
    }
    if (codeCol < 0 || best < 10) return null;
    const nameCol = codeCol + 1 < firstDateCol ? codeCol + 1 : -1;

    const rows: PadRow[] = [];
    const centres = new Set<string>();
    let firstDate: string | null = null, lastDate: string | null = null;
    for (const r of body) {
        const code = r[codeCol];
        if (!code || !isCode(code)) continue;          // zone subtotals and grand totals carry no code
        const c = String(Number(code));
        for (const { col, iso } of dateCols) {
            const q = qty(r[col] ?? '');
            if (q <= 0) continue;
            rows.push({
                Code: c,
                'Center Name': (nameCol >= 0 && r[nameCol]) ? r[nameCol] : c,
                'Indent Date': `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`,
                'Qty in Qtls': String(q),
                Source: 'pad',
            });
            centres.add(c);
            if (!firstDate || iso < firstDate) firstDate = iso;
            if (!lastDate || iso > lastDate) lastDate = iso;
        }
    }
    if (rows.length === 0) return null;
    return { rows, centres: centres.size, firstDate, lastDate };
};

/** True when indent rows came from the Daily Indent Pad. */
export const isPadIndent = (rows: any[] | null | undefined): boolean =>
    Array.isArray(rows) && rows.length > 0 && rows.some(r => r && r.Source === 'pad');
