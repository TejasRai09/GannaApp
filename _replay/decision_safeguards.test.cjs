const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const frontend = path.join(__dirname, '..', 'frontend');
const { buildSync } = require(require.resolve('esbuild', { paths: [frontend] }));
const { outputFiles } = buildSync({
    entryPoints: [path.join(frontend, 'services', 'calculationService.ts')],
    bundle: true, platform: 'node', format: 'cjs', write: false,
});
const engine = { exports: {} };
new Function('module', 'exports', outputFiles[0].text)(engine, engine.exports);
const { calculateIndentRun, calculateRecommendedIndents } = engine.exports;
const { datedYardStock, summarizeDeliveryReceipts, yardStockForDecision } = require('../dist/domain/deliveryReceipts');

test('a decision uses yard stock from exactly one day earlier', () => {
    const yard = [
        { Date: '10.12.26', Gate: '6,442', Centre: '12,561' },
        { Date: '2026-12-11', Gate: 500, Centre: 500 },
    ];
    assert.deepEqual(yardStockForDecision(yard, '2026-12-11'), { date: '2026-12-10', gate: 6442, centre: 12561 });
    assert.equal(yardStockForDecision(yard, '2026-12-13'), null);
});

test('yard stock needs both dated readings, including a valid recorded zero', () => {
    assert.deepEqual([...datedYardStock([
        { Date: '10.12.26', Gate: 0, 'Center': '12,561' },
        { Date: '11.12.26', Gate: '', Centre: '', Total: 0 },
        { Date: '12.12.26', Gate: 0, Centre: null },
        { Date: '13.12.26', Gate: 0, Centre: 0 },
    ])], ['2026-12-10', '2026-12-13']);
});

test('purchase-date totals and D1–D4 receipts use their own dates and exclude incomplete purchase days', () => {
    const received = (day, delivery, quantity) => ({
        Code: '1', 'Purchase Date': `2026-12-${day}`, 'Indent Date': delivery, 'Qty in Qtls': quantity,
    });
    const closedDate = '2026-12-04';
    const openDate = '2026-12-07';
    const purchases = [
        received('03', closedDate, 10),
        received('04', closedDate, 20),
        received('05', closedDate, 20),
        received('06', closedDate, 30),
        received('07', closedDate, 40),
        received('09', closedDate, 5),
        received('09', null, 6),
        received('11', closedDate, 900),
    ];
    const indents = [
        { 'Indent Date': closedDate, 'Qty in Qtls': 120 },
        { 'Indent Date': openDate, 'Qty in Qtls': 60 },
    ];
    const report = summarizeDeliveryReceipts(
        [...purchases, purchases[0]], indents, '2026-12-03', '2026-12-11',
    );
    assert.deepEqual(report.purchases, { total: 131, from: '2026-12-03', through: '2026-12-09' });
    const [open, closed] = report.rows;
    assert.equal(closed.date, closedDate);
    assert.equal(closed.closed, true);
    assert.equal(closed.received, 125);
    assert.deepEqual(closed.days.map(day => day.received), [30, 20, 30, 45]);
    assert.equal(open.date, openDate);
    assert.equal(open.closed, false);
    assert.deepEqual(open.days[1], { received: 0, expected: null, recorded: false });
    assert.deepEqual(open.days[3], { received: 0, expected: 22.5, recorded: false });
});

const scorecard = { exports: {} };
const historyBundle = buildSync({
    entryPoints: [path.join(frontend, '..', 'src', 'domain', 'scorecardReport.ts')],
    bundle: true, platform: 'node', format: 'cjs', write: false,
});
new Function('module', 'exports', historyBundle.outputFiles[0].text)(scorecard, scorecard.exports);

test('whole-mill receipts reconcile by centre, day and period without extrapolating an unknown rate', () => {
    const delivery = '2026-12-04';
    const forecasts = [
        { date: delivery, centre: '1', name: 'Gate', isGate: true, requirement: 98905.32, indent: 96087, recordedReceipt: 99917.68 },
        { date: delivery, centre: '2', name: 'Centre 2', isGate: false, requirement: 1094.67, indent: 1500, recordedReceipt: 97.52 },
    ];
    const indents = [{ Code: '36', 'Indent Date': delivery, 'Qty in Qtls': '100800' }];
    const purchases = [
        { Code: '36', 'Purchase Date': delivery, 'Indent Date': delivery, 'Qty in Qtls': '99917.68' },
        { Code: '2', 'Purchase Date': delivery, 'Indent Date': delivery, 'Qty in Qtls': '97.52' },
        ...['05', '06', '07'].map(d => ({
            Code: '1', 'Purchase Date': `2026-12-${d}`, 'Indent Date': '2026-12-05', 'Qty in Qtls': '2000',
        })),
    ];
    const report = scorecard.exports.buildScorecard(forecasts, indents, purchases, '2026-12-11');
    const [day] = report.historyByDay;
    assert.equal(day.deliveryDate, delivery);
    assert.equal(Math.round(day.arrived * 100), 10001520);
    assert.equal(day.ordered, 100800);
    assert.equal(day.appOrdered, 97587);
    assert.equal(Math.round(day.requirement * 100), 9999999);
    assert.equal(day.appArrived, 96087 * (99917.68 / 100800) + 97.52);
    assert.equal(report.rows.find(row => row.centre_id === '2').model_receipt, 97.52);
    assert.equal(report.rows.reduce((sum, row) => sum + row.actual_arrival, 0), day.arrived);
    assert.equal(report.overall.arrived, day.arrived);
    assert.equal(report.overall.appArrived, day.appArrived);
    assert.equal(report.historyByDay.length, 1);
    assert.equal(scorecard.exports.buildScorecard(forecasts, indents, purchases.slice(0, -1), '2026-12-11').historyByDay.length, 0);
});

const DAY = 86400000;
const dateAt = (day, offset) => new Date(Date.parse(day) + offset * DAY).toISOString().slice(0, 10);
const indent = (delivery, code = '1', qty = 100000) => ({
    Code: code, 'Indent Date': delivery, 'Qty in Qtls': String(qty),
});
const receipt = (received, delivery, code = '1', qty = 80000) => ({
    Code: code, 'Purchase Date': received, 'Indent Date': delivery, 'Qty in Qtls': String(qty),
});

function fixture(day = '2026-12-11') {
    return {
        bondingData: [{ Code: '1', Center: 'GATE', Bonding: '100000' }],
        indentData: Array.from({ length: 21 }, (_, i) => indent(dateAt(day, i - 18))),
        purchaseData: Array.from({ length: 18 }, (_, i) => {
            const date = dateAt(day, i - 18);
            return receipt(date, date);
        }),
        currentDate: new Date(day),
        plantStartDate: '2026-10-30',
        maturityMethod: 'nowcast',
        plantCapacity: 100,
        totalDailyRequirement: 100000,
        centerMapping: {},
        standardStockCentre: 0, standardStockGate: 0,
        availableStockCentre: 0, availableStockGate: 0,
        seasonTotalDays: 180, seasonalCrushingCapacity: 18000000,
        constraints: [],
    };
}

const millConstraint = (date, impactFactor) => ({ id: String(impactFactor), type: 'mill', date, impactFactor });
const total = result => result.tableData.reduce((sum, row) => sum + row.indentToRaise, 0);

test('a full shutdown wins over a plan, earlier constraints and a yard-stock shortage', () => {
    const inputs = fixture('2027-02-12');
    inputs.plannedDailyIndent = 80000;
    inputs.standardStockGate = 12000;
    inputs.constraints = [millConstraint('2027-02-15', 0.4), millConstraint('2027-02-15', 1)];
    inputs.purchaseData = [];
    const result = calculateRecommendedIndents(inputs);
    assert.equal(result.effectiveRequirement, 0);
    assert.equal(total(result), 0);
    assert.equal(result.tableData[0].dWeightIndent, 0);
    assert.equal(result.tableData[0].mlAdjusted, 0);
    assert.equal(result.windDownTarget, undefined);
});

test('calendar week never enables wind-down and an explicit plan can be used earlier', () => {
    assert.equal(Math.round(total(calculateRecommendedIndents(fixture('2027-02-12')))), 125000);
    const inputs = fixture();
    inputs.plannedDailyIndent = 80000;
    inputs.constraints = [millConstraint('2026-12-14', 0.5)];
    const result = calculateRecommendedIndents(inputs);
    assert.equal(total(result), 40000);
    assert.equal(result.windDownTarget, 40000);
});

test('the approved plan follows the latest eligible split at a configurable delivery lag', () => {
    const inputs = fixture();
    inputs.deliveryLagDays = 5;
    inputs.plannedDailyIndent = 80000;
    inputs.bondingData.push({ Code: '2', Center: 'Rural centre', Bonding: '50000' });
    for (let offset = -18; offset < 0; offset++) {
        const date = dateAt('2026-12-11', offset);
        inputs.indentData.push(indent(date, '2', 50000));
        inputs.purchaseData.push(receipt(date, date, '2', 40000));
    }
    inputs.indentData.push(indent('2026-12-15', '1', 25000), indent('2026-12-15', '2', 75000));
    inputs.indentData.push(indent('2026-12-16', '1', 500000));
    const result = calculateRecommendedIndents(inputs);
    assert.deepEqual(result.tableData.map(row => row.indentToRaise), [20000, 60000]);
});

test('a recent but unlinked receipt is never treated as evidence of a low arrival rate', () => {
    for (const method of ['nowcast', 'model']) {
        const inputs = fixture();
        inputs.maturityMethod = method;
        inputs.purchaseData = [receipt('2026-12-10', '2026-11-17')];
        assert.throws(() => calculateRecommendedIndents(inputs), /only 0%.*mill gate/);
    }
});

test('matching gate orders cannot hide missing purchase-centre matches', () => {
    const inputs = fixture();
    inputs.bondingData.push({ Code: '2', Center: 'Rural centre', Bonding: '50000' });
    for (let offset = -14; offset < 0; offset++) {
        inputs.indentData.push(indent(dateAt('2026-12-11', offset), '2', 50000));
    }
    assert.throws(() => calculateRecommendedIndents(inputs), /only 0%.*purchase centres/);
});

test('a group at the nowcast rate floor requires review even if every receipt is linked', () => {
    const inputs = fixture();
    inputs.purchaseData = inputs.purchaseData.map(row => ({ ...row, 'Qty in Qtls': '1000' }));
    assert.throws(() => calculateRecommendedIndents(inputs), /30% lower limit/);
});

test('an approved wind-down plan keeps its fixed volume without inventing an arrival forecast', () => {
    const inputs = fixture();
    inputs.plannedDailyIndent = 80000;
    inputs.purchaseData = [receipt('2026-12-10', '2026-11-17')];
    const result = calculateRecommendedIndents(inputs);
    assert.equal(total(result), 80000);
    assert.equal(result.windDownTarget, 80000);
    assert.equal(result.tableData[0].mlMaturity, undefined);
});

test('neither model can see new orders or receipts at or after its decision cutoffs', () => {
    for (const method of ['nowcast', 'model']) {
        const inputs = fixture();
        inputs.maturityMethod = method;
        const before = calculateIndentRun(inputs);
        const later = calculateIndentRun({
            ...inputs,
            currentDate: new Date('2026-12-11T14:00:00Z'),
            indentData: [...inputs.indentData, indent('2026-12-14'), indent('2026-12-15')],
            purchaseData: [...inputs.purchaseData, receipt('2026-12-11', '2026-12-07'), receipt('2026-12-12', '2026-12-07')],
        });
        assert.deepEqual(later.inputs, before.inputs);
        assert.deepEqual(later.results, before.results);
    }
});

test('comma-grouped quantities and repeated receipts produce the same recommendation', () => {
    const inputs = fixture();
    const expected = total(calculateRecommendedIndents(inputs));
    inputs.indentData = inputs.indentData.map(row => ({ ...row, 'Qty in Qtls': '1,00,000' }));
    inputs.purchaseData = inputs.purchaseData.flatMap(row => {
        const formatted = { ...row, 'Qty in Qtls': '80,000', 'Indent Date': row['Indent Date'].split('-').reverse().join('-') + ' 00:00' };
        return [formatted, { ...formatted }];
    });
    assert.equal(total(calculateRecommendedIndents(inputs)), expected);
});

test('a token receipt on yesterday’s file requires review', () => {
    const inputs = fixture();
    inputs.purchaseData.at(-1)['Qty in Qtls'] = '1';
    assert.throws(() => calculateRecommendedIndents(inputs), /receipts for the mill gate are unusually low/);
});

test('exceptionally low fulfilment cannot create an order above twice the requirement', () => {
    const inputs = fixture();
    inputs.purchaseData = inputs.purchaseData.map(row => ({ ...row, 'Qty in Qtls': '31000' }));
    assert.throws(() => calculateRecommendedIndents(inputs), /exceeds twice the stock-adjusted requirement/);
});

test('an approved mill-wide limit is enforced', () => {
    const inputs = fixture();
    inputs.operatingLimits = { maxDailyIndent: 120000 };
    assert.throws(() => calculateRecommendedIndents(inputs), /above the approved 1,20,000 qtl limit/);
});

test('orders stop for review when committed receipts already cover future demand', () => {
    const inputs = fixture();
    inputs.indentData = inputs.indentData.map(row => row['Indent Date'] >= '2026-12-11'
        ? { ...row, 'Qty in Qtls': '1000000' } : row);
    // Spread settled receipts through the fourth day to create a real carryover.
    inputs.purchaseData = inputs.purchaseData.flatMap(row => {
        const day = row['Indent Date'];
        const late = dateAt(day, 3);
        return [receipt(day, day, '1', 60000), receipt(late, day, '1', 20000)];
    });
    assert.throws(() => calculateRecommendedIndents(inputs), /committed deliveries already meet/i);
});
