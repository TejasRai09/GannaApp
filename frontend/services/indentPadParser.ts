/**
 * Reads the plant team's Daily Indent Pad (Excel or CSV) into the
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

type PadCell = string | number | boolean | Date | null | undefined;
const cellText = (cell: PadCell): string => typeof cell === 'string' || typeof cell === 'number' ? String(cell).trim() : '';

const headerDate = (cell: PadCell): string | null => {
    if (cell instanceof Date) return Number.isFinite(cell.getTime()) ? cell.toISOString().slice(0, 10) : null;
    const m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/.exec(cellText(cell));
    if (!m) return null;
    const [, day, month, year] = m;
    const iso = `${year.length === 2 ? '20' + year : year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const d = new Date(`${iso}T00:00:00Z`);
    return Number.isFinite(d.getTime()) && d.toISOString().startsWith(iso) ? iso : null;
};

const isDateRow = (cells: readonly PadCell[]): boolean => cells.filter(c => headerDate(c) !== null).length >= 5;
const isCode = (cell: string): boolean => /^\d{1,4}$/.test(cell.trim()) && Number(cell) > 0;

/** Returns null when the text is not a recognisable indent pad. */
export const parseIndentPad = (text: string): PadParseResult | null =>
    parseIndentPadGrid(text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/).map(splitCsvLine));

/** Import only the coded centre rows, excluding both subtotal tables and future blank days. */
export const parseIndentPadGrid = (lines: readonly (readonly PadCell[])[]): PadParseResult | null => {
    const h = lines.findIndex(isDateRow);
    if (h < 0) return null;
    const header = lines[h];
    const dateCols: { col: number; iso: string }[] = [];
    const dateKeys = new Set<string>();
    header.forEach((c, i) => {
        const iso = headerDate(c);
        if (!iso) return;
        if (dateKeys.has(iso)) throw new Error(`The Daily Indent Pad has two columns for ${iso}.`);
        dateKeys.add(iso);
        dateCols.push({ col: i, iso });
    });
    const firstDateCol = dateCols[0].col;

    // The block of centre rows ends where the next table's date row starts.
    let end = lines.length;
    for (let i = h + 1; i < lines.length; i++) if (isDateRow(lines[i])) { end = i; break; }
    const body = lines.slice(h + 1, end);

    // The code column: left of the dates, whole numbers with a name beside them.
    // Counting whole numbers alone picks the Standard column, which has more of
    // them (its zone subtotals too) but has the first date column beside it.
    const isName = (cell: PadCell) => /[^\d.,\s-]/.test(cellText(cell));
    let codeCol = -1, best = 0;
    for (let c = 0; c < firstDateCol - 1; c++) {
        const n = body.filter(r => isCode(cellText(r[c])) && isName(r[c + 1])).length;
        if (n > best) { best = n; codeCol = c; }
    }
    if (codeCol < 0 || best < 10) return null;
    const englishNameCol = header.findIndex(c => /^(?:centre|center) name$/i.test(cellText(c)));
    const nameCol = englishNameCol >= 0 && englishNameCol < firstDateCol ? englishNameCol : codeCol + 1;

    const rows: PadRow[] = [];
    const centres = new Set<string>();
    let firstDate: string | null = null, lastDate: string | null = null;
    const seenCodes = new Set<string>();
    for (const [index, r] of body.entries()) {
        const code = cellText(r[codeCol]);
        if (!isCode(code)) continue;
        const c = String(Number(code));
        if (seenCodes.has(c)) throw new Error(`Centre ${c} appears twice in the Daily Indent Pad.`);
        seenCodes.add(c);
        for (const { col, iso } of dateCols) {
            const value = cellText(r[col]);
            if (!value || value === '-' || value === '–') continue;
            const q = Number(value.replace(/,/g, ''));
            if (!/^(?:\d+|\d{1,3}(?:,\d{2,3})+)(?:\.\d+)?$/.test(value) || !Number.isFinite(q)) {
                throw new Error(`Invalid indent quantity for centre ${c} on ${iso} (row ${h + index + 2}).`);
            }
            if (q <= 0) continue;
            rows.push({
                Code: c,
                'Center Name': cellText(r[nameCol]) || cellText(r[codeCol + 1]) || c,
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
