const test = require('node:test');
const assert = require('node:assert/strict');
const {
  findUnruledItemListTable,
  buildListNumberCropTargets,
  applyListNumberCropResults
} = require('../unruled-list-table-engine');

function makeScheduleRows() {
  const row = (y, items, size = 9) => ({ y, size, items });
  const word = (x, width, text, confidence = 96) => ({ x, width, text, confidence });
  return [
    row(512.8, [word(75.8, 54, 'SCHEDULE'), word(138.7, 14, 'OF'), word(156.4, 58, 'FITTINGS')]),
    row(489.1, [word(79.7, 23, 'Item'), word(353.2, 38, 'Number')]),
    row(470.8, [word(79.7, 36, 'Ceiling'), word(116.6, 26, 'fans')]),
    row(452.7, [word(79.2, 27, 'Tube'), word(106.7, 31, 'lights')]),
    row(437.3, [word(152, 4, '.')]),
    row(434.4, [word(79.7, 47, 'Geyser')]),
    row(417.5, [word(79.7, 68, 'Wardrobes')]),
    row(403.8, [word(0, 14, '—', 20)]),
    row(399.5, [word(79.7, 41, 'Kitchen'), word(120.5, 43, 'chimney')]),
    row(355.3, [word(75.8, 38, 'Signed'), word(113.1, 15, 'by'), word(128.9, 18, 'the'), word(146.1, 52, 'Licensor:'), word(329.6, 38, 'Signed'), word(367, 15, 'by'), word(382.7, 18, 'the'), word(401.9, 57, 'Licensee:')]),
    row(287.7, [word(75.8, 21, 'Sam'), word(98.9, 53, 'Specimen'), word(329.6, 25, 'Alex'), word(353.7, 48, 'Example')])
  ];
}

function makeResults(targets) {
  const expected = ['3', '6', '1', '2', '1'];
  return targets.map(target => {
    const value = expected[target.rowIndex];
    if (target.priority === 'center') {
      if (target.rowIndex === 4) return { text: '', confidence: 0 };
      return { text: value, confidence: 96 };
    }
    if (target.rowIndex === 0 && target.shift === 3) return { text: '2', confidence: 95 };
    if (target.rowIndex === 4 && target.shift === -3) return { text: '1', confidence: 84 };
    return { text: '', confidence: 0 };
  });
}

test('detects Schedule of Fittings as a separate unruled list and stops before signatures', () => {
  const rows = makeScheduleRows();
  const table = findUnruledItemListTable(rows, { pageWidthPoints: 595.4, pageHeightPoints: 842 });
  assert.ok(table);
  assert.equal(table.dataRows.length, 5);
  assert.deepEqual(table.block.rows, [
    ['Item', 'Number'],
    ['Ceiling fans', ''],
    ['Tube lights', ''],
    ['Geyser', ''],
    ['Wardrobes', ''],
    ['Kitchen chimney', '']
  ]);
  assert.ok(table.consumedRowIndexes.includes(7), 'the low-confidence dash is a table-rule artefact');
  assert.ok(!table.consumedRowIndexes.includes(9));
  assert.ok(!table.consumedRowIndexes.includes(10));
});

test('number crop targets include two central reads and shifted fallbacks per row', () => {
  const table = findUnruledItemListTable(makeScheduleRows(), { pageWidthPoints: 595.4, pageHeightPoints: 842 });
  const targets = buildListNumberCropTargets(table, { width: 1211, height: 1697 });
  assert.equal(targets.length, 30);
  assert.equal(targets.filter(target => target.priority === 'center').length, 10);
  assert.equal(targets.filter(target => target.priority === 'fallback').length, 20);
  assert.ok(targets.every(target => target.rectangle.width > 0 && target.rectangle.height > 0));
});

test('accepts five list numbers only with two agreeing crop reads, using shifted reads as fallback', () => {
  const table = findUnruledItemListTable(makeScheduleRows(), { pageWidthPoints: 595.4, pageHeightPoints: 842 });
  const targets = buildListNumberCropTargets(table, { width: 1211, height: 1697 });
  const diagnostics = applyListNumberCropResults(table, targets, makeResults(targets));
  assert.equal(diagnostics.acceptedCount, 5);
  assert.equal(diagnostics.reviewRequiredCount, 0);
  assert.deepEqual(table.block.rows, [
    ['Item', 'Number'],
    ['Ceiling fans', '3'],
    ['Tube lights', '6'],
    ['Geyser', '1'],
    ['Wardrobes', '2'],
    ['Kitchen chimney', '1']
  ]);
  assert.equal(diagnostics.rows[4].source, 'shifted-fallback');
});

test('ambiguous high-confidence center reads leave the number blank instead of choosing a guess', () => {
  const table = findUnruledItemListTable(makeScheduleRows(), { pageWidthPoints: 595.4, pageHeightPoints: 842 });
  const targets = buildListNumberCropTargets(table, { width: 1211, height: 1697 });
  const results = makeResults(targets);
  results[0] = { text: '3', confidence: 96 };
  results[1] = { text: '2', confidence: 96 };
  const diagnostics = applyListNumberCropResults(table, targets, results);
  assert.equal(table.block.rows[1][1], '');
  assert.equal(diagnostics.rows[0].accepted, false);
  assert.equal(diagnostics.reviewRequiredCount, 1);
});

test('does not infer an unruled list without both Schedule of Fittings heading and Item/Number header', () => {
  const rows = makeScheduleRows().slice(1);
  assert.equal(findUnruledItemListTable(rows, { pageWidthPoints: 595.4, pageHeightPoints: 842 }), null);
});
