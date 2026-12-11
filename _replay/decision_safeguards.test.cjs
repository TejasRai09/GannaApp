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
