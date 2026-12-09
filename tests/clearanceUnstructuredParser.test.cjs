const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const typescript = require('typescript');

let aiResponse = '';

function loadSheetParser() {
  const filename = path.resolve(__dirname, '../lib/clearanceUnstructuredParser.ts');
  const source =
    fs.readFileSync(filename, 'utf8') +
    '\nexports.__parseRowsForTest = parseRowsMatrixToRawItems;' +
    '\nexports.__inferSheetColumnMappingsForTest = inferSheetColumnMappings;';
  const compiled = typescript.transpileModule(source, {
    compilerOptions: {
      module: typescript.ModuleKind.CommonJS,
      target: typescript.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  const mocks = {
    '@/lib/costTagLookup': {
      lookupCustomsRenameSuggestion: () => null,
      lookupPackingExpansionAndImage: () => ({ rule: null, imageDataUrl: '' }),
      resolveRowCostTag: () => ({}),
    },
    '@/lib/dualAiService': {
      executeDualAiCompletion: async () => ({ text: aiResponse, provider: 'groq' }),
    },
  };
  const loadDependency = (id) => Object.prototype.hasOwnProperty.call(mocks, id) ? mocks[id] : require(id);
  const wrapped = vm.runInThisContext(
    `(function(exports, require, module, __filename, __dirname) { ${compiled}\n})`,
    { filename }
  );
  wrapped(module.exports, loadDependency, module, filename, path.dirname(filename));
  return {
    parseRows: module.exports.__parseRowsForTest,
    inferSheetColumnMappings: module.exports.__inferSheetColumnMappingsForTest,
  };
}

const { parseRows, inferSheetColumnMappings } = loadSheetParser();

test('parses bilingual packing-list headers and excludes the repeated header and totals', () => {
  const rows = [
    ['Item No.', 'Description', 'QTY.（PCS)', 'PKS', 'N.W.（KGS)', 'G.W.(KGS)', 'Meas (CBM)'],
    ['序号', '品名描述', '数量', '件数', '净重', '毛重', '体积'],
    [1, 'Aluminum Plate', 5, 1, 2153, 2207, '1.25CBM'],
    ['', '', 6, 1, 2585, 2638, '1.36CBM'],
    ['', '合计', 11, 2, 4738, 4845, '2.61CBM'],
  ];

  const result = parseRows(rows, undefined, undefined, undefined, 'supplier.xlsx', 'MADHU 2');

  assert.equal(result.detailRows.length, 2);
  assert.deepEqual(
    {
      description: result.detailRows[0].description,
      cartons: result.detailRows[0].ctn,
      quantity: result.detailRows[0].qty,
      netKg: result.detailRows[0].netWtKg,
      grossKg: result.detailRows[0].grossWtKg,
      cbm: result.detailRows[0].cbm,
    },
    {
      description: 'Aluminum Plate',
      cartons: 1,
      quantity: 5,
      netKg: 2153,
      grossKg: 2207,
      cbm: 1.25,
    }
  );
  assert.equal(result.detailRows[1].description, 'Aluminum Plate');
  assert.equal(result.detailRows[1].qty, 6);
});

test('uses total cartons rather than carton dimensions in wide supplier sheets', () => {
  const rows = [
    [
      'Item',
      'Picture',
      'Description',
      'Qty/Ctn',
      'Unit (PCS)',
      'Carton size(cm)',
      '',
      '',
      'GW/Ctn (kg)',
      'Total Ctn',
      'Total QTY',
      'Total CBM',
      'Total GW',
      'Shipping mark',
    ],
    ['HK-606', 15000, 'Camera housing', 100, 'pcs', 50.5, 43, 45, 12.8, 150, 15000, 14.657625, 1920, 'RS-21 XES'],
  ];

  const result = parseRows(rows, undefined, undefined, undefined, 'supplier.xlsx', 'XES 300');

  assert.equal(result.detailRows.length, 1);
  assert.deepEqual(
    {
      cartons: result.detailRows[0].ctn,
      quantity: result.detailRows[0].qty,
      grossKg: result.detailRows[0].grossWtKg,
      cbm: result.detailRows[0].cbm,
    },
    { cartons: 150, quantity: 15000, grossKg: 1920, cbm: 14.658 }
  );
});

test('uses a validated AI column map for a supplier sheet with unfamiliar headers', async () => {
  const rows = [
    ['Packing list', 'Batch 17'],
    ['商品明细', '包装总数', '装箱产品数量', '净重(kg)', '毛重(kg)', '总体积(CBM)'],
    ['Stainless steel pot', 12, 144, 120, 125, 4.08],
  ];
  aiResponse = JSON.stringify({
    mappings: [
      {
        sheetName: 'DETAIL',
        headerRowIndex: 1,
        columns: {
          description: 0,
          ctn: 1,
          qty: 2,
          netWtKg: 3,
          grossWtKg: 4,
          cbm: 5,
        },
        confidence: 0.94,
      },
    ],
  });

  const inference = await inferSheetColumnMappings('supplier.xlsx', [{ sheetName: 'DETAIL', rows }]);
  const mapping = inference.mappings.get('DETAIL');
  assert.ok(mapping);

  const result = parseRows(rows, undefined, undefined, undefined, 'supplier.xlsx', 'DETAIL', mapping);
  assert.equal(result.detailRows.length, 1);
  assert.deepEqual(
    {
      description: result.detailRows[0].description,
      cartons: result.detailRows[0].ctn,
      quantity: result.detailRows[0].qty,
      netKg: result.detailRows[0].netWtKg,
      grossKg: result.detailRows[0].grossWtKg,
      cbm: result.detailRows[0].cbm,
    },
    {
      description: 'Stainless steel pot',
      cartons: 12,
      quantity: 144,
      netKg: 120,
      grossKg: 125,
      cbm: 4.08,
    }
  );
});

test('rejects AI mappings that point outside the sheet or have low confidence', async () => {
  aiResponse = JSON.stringify({
    mappings: [
      {
        sheetName: 'DETAIL',
        headerRowIndex: 80,
        columns: { description: 0, ctn: 1 },
        confidence: 0.99,
      },
      {
        sheetName: 'DETAIL',
        headerRowIndex: 0,
        columns: { description: 0, ctn: 1 },
        confidence: 0.2,
      },
    ],
  });

  const inference = await inferSheetColumnMappings('supplier.xlsx', [
    { sheetName: 'DETAIL', rows: [['Item', 'Cartons'], ['Bolts', 2]] },
  ]);
  assert.equal(inference.mappings.size, 0);
  assert.match(inference.warning, /could not confidently map/i);
});
