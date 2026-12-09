const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const typescript = require('typescript');

function loadTypeScript(filename, mocks = {}, extraSource = '') {
  const source = fs.readFileSync(filename, 'utf8') + extraSource;
  const compiled = typescript.transpileModule(source, {
    compilerOptions: {
      module: typescript.ModuleKind.CommonJS,
      target: typescript.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  const localRequire = createRequire(filename);
  const loadDependency = (id) => Object.prototype.hasOwnProperty.call(mocks, id) ? mocks[id] : localRequire(id);
  const wrapped = vm.runInThisContext(
    `(function(exports, require, module, __filename, __dirname) { ${compiled}\n})`,
    { filename }
  );
  wrapped(module.exports, loadDependency, module, filename, path.dirname(filename));
  return module.exports;
}

const clearanceDocGenerator = loadTypeScript(path.resolve(__dirname, '../lib/clearanceDocGenerator.ts'));
const clearancePdfGenerator = loadTypeScript(
  path.resolve(__dirname, '../lib/clearancePdfGenerator.ts'),
  { '@/lib/clearanceDocGenerator': clearanceDocGenerator }
);
const generatePdf = clearancePdfGenerator.generateClearancePdf;
const documentInput = {
  formatId: 'STANDARD_3SHEET_PL_CI',
  invoiceNo: 'USI-375401',
  invoiceDate: '2026-04-13',
  containerNo: 'TRHU5834026',
  blNo: '7268115401',
  vessel: 'XIN BEIJING 159W',
  exporterText: 'EXPORTER: EAST WEST TRADING COMPANY\nHONG KONG',
  consigneeText: 'CONSIGNEE: INFINITY LINES OVERSEAS\nNEW DELHI, INDIA',
  portOfDischarge: 'MUNDRA, INDIA',
  finalDestination: 'KATHUWAS, INDIA',
  paymentTerms: 'AT SIGHT',
  preCarriageBy: 'BY SEA',
  currencyLabel: 'IN $ (USD)',
  exchangeRate: 95.9,
  autoStamp: true,
  stampTitle: 'EAST WEST TRADING CO.',
  stampSubtitle: 'AUTHORIZED SEAL',
  stampColorHex: '#C81E1E',
  items: [
    {
      sno: 1,
      mark: 'KG/ARKGLO',
      description: 'CAR DECORATION LIGHT',
      hsnCode: '94054290',
      uqc: 'KGS',
      ctn: 385,
      qty: 5407.5,
      netWtKg: 5407.5,
      grossWtKg: 5800,
      cbm: 32.2,
      unitPriceUsd: 0.67,
    },
  ],
};

test('creates valid packing-list and commercial-invoice PDF documents', () => {
  for (const kind of ['packing_list', 'commercial_invoice']) {
    const pdf = generatePdf(documentInput, kind);
    const bytes = Buffer.from(pdf.output('arraybuffer'));

    assert.ok(bytes.length > 1000);
    assert.equal(bytes.subarray(0, 5).toString('ascii'), '%PDF-');
  }
});
