import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { detectVipAdminQueryDomains } from '@/lib/vipRedisKnowledgeCache';
import {
  autoTagPhoneFromSinglePublicTrackingLink,
  extractPublicTrackingTokensFromText,
  extractWhatsappStructuredEntities,
} from '@/lib/whatsappVectorMlModel';
import {
  generateVipExcelReport,
  generateVipJpgReportSpec,
  generateVipPdfReport,
} from '@/lib/vipWhatsappReportExporter';

test('VIP Redis domain router covers all 9 app tabs in Hindi, Hinglish, and English', () => {
  assert.ok(detectVipAdminQueryDomains('aaj ka pending dispatch aur gaadi detail do').includes('dispatch'));
  assert.ok(detectVipAdminQueryDomains('GST bill invoice summary bhejo').includes('billing'));
  assert.ok(detectVipAdminQueryDomains('khata aur party ledger outstanding balance kitna lena hai').includes('accounting'));
  assert.ok(detectVipAdminQueryDomains('exception report aur delayed containers dikhao').includes('exceptions'));
  assert.ok(detectVipAdminQueryDomains('khatuwas aur nhava sheva port clearance status').includes('clearance'));
  assert.ok(detectVipAdminQueryDomains('frozen loading plan list do').includes('loading_plans'));
  assert.ok(detectVipAdminQueryDomains('kitne active containers transit mein hain').includes('containers'));
  assert.ok(detectVipAdminQueryDomains('china warehouse total stock summary').includes('warehouses'));
  assert.ok(detectVipAdminQueryDomains('open pending tasks list').includes('tasks'));
  assert.ok(detectVipAdminQueryDomains('aaj ka full dashboard summary batao').includes('executive'));
});

test('Entity extractor parses USSI-380, ISO container codes, and excludes format words from markas', () => {
  const e1 = extractWhatsappStructuredEntities('USSI-380 loading list in JPG and PDF');
  assert.ok(e1.containers.includes('USSI-380'));
  assert.ok(!e1.markas.includes('JPG'));
  assert.ok(!e1.markas.includes('PDF'));
  assert.ok(!e1.markas.includes('LIST'));

  const e2 = extractWhatsappStructuredEntities('Check MSKU 1234567 and TCLU7654321 status');
  assert.ok(e2.containers.includes('MSKU1234567'));
  assert.ok(e2.containers.includes('TCLU7654321'));
});

test('Single Public Tracking Link 1-on-1 phone tagger strictly skips groups, VIPs, and multi-link chats', async () => {
  const toks = extractPublicTrackingTokensFromText(
    'Check https://eta-usi.vercel.app/track/trk_alpha123 and https://easyaccountindia.tech/track/trk_beta456',
  );
  assert.deepEqual(toks, ['trk_alpha123', 'trk_beta456']);

  const grp = await autoTagPhoneFromSinglePublicTrackingLink({
    chatKey: 'grp_1',
    senderPhone10: '9876543210',
    combinedText: 'https://eta-usi.vercel.app/track/trk_alpha123',
    recentCtx: '',
    isGroupChat: true,
    isVip: false,
    skipPersist: true,
  });
  assert.equal(grp.status, 'skipped_group');

  const vip = await autoTagPhoneFromSinglePublicTrackingLink({
    chatKey: 'vip_1',
    senderPhone10: '9266120876',
    combinedText: 'https://eta-usi.vercel.app/track/trk_alpha123',
    recentCtx: '',
    isGroupChat: false,
    isVip: true,
    skipPersist: true,
  });
  assert.equal(vip.status, 'skipped_vip');

  const staff = await autoTagPhoneFromSinglePublicTrackingLink({
    chatKey: 'John Sir',
    senderName: 'Office Dispatch Staff',
    senderPhone10: '9876543211',
    combinedText: 'https://eta-usi.vercel.app/track/trk_alpha123',
    recentCtx: '',
    isGroupChat: false,
    isVip: false,
    skipPersist: true,
  });
  assert.equal(staff.status, 'skipped_staff');

  const multi = await autoTagPhoneFromSinglePublicTrackingLink({
    chatKey: 'cust_multi',
    senderPhone10: '9876543210',
    combinedText: 'https://eta-usi.vercel.app/track/trk_alpha123',
    recentCtx: 'earlier: https://easyaccountindia.tech/track/trk_beta456',
    isGroupChat: false,
    isVip: false,
    skipPersist: true,
  });
  assert.equal(multi.status, 'skipped_multi_link');

  const single = await autoTagPhoneFromSinglePublicTrackingLink({
    chatKey: 'cust_single_unit_test_xyz',
    senderPhone10: '9811122233',
    combinedText: 'https://eta-usi.vercel.app/track/trk_onlyone99',
    recentCtx: 'https://easyaccountindia.tech/track/trk_onlyone99',
    isGroupChat: false,
    isVip: false,
    skipPersist: true,
  });
  assert.equal(single.status, 'linked');
  assert.equal(single.token, 'trk_onlyone99');
});

test('VIP Report Exporters generate valid Excel (.xlsx), PDF (.pdf + HTML), and JPG HTML spec', () => {
  const sampleRows = [
    { Receipt: '261205060', Warehouse: 'YW', Marka: 'TESTM', Party: 'Demo Party', Item: 'Shoes', CTN: 14, WeightKG: 218.9, CBM: 0.92, Status: 'In Transit' },
    { Receipt: '261205061', Warehouse: 'GZ', Marka: 'TESTM2', Party: 'Demo 2', Item: 'Bags', CTN: 10, WeightKG: 120.5, CBM: 0.65, Status: 'In Transit' },
  ];

  const xl = generateVipExcelReport({ title: 'USSI-380 Loading Sheet', filePrefix: 'test_ussi380', rows: sampleRows });
  assert.ok(xl && fs.existsSync(xl.filePath));
  const xlHead = fs.readFileSync(xl.filePath).subarray(0, 4).toString('hex');
  assert.equal(xlHead, '504b0304'); // Valid XLSX ZIP header
  fs.unlinkSync(xl.filePath);

  const pdf = generateVipPdfReport({ title: 'USSI-380 Loading Sheet', filePrefix: 'test_ussi380', rows: sampleRows, summaryLines: ['[CONTAINER USSI-380] ISO=MSKU123, TotalReceipts=2', 'Route: China -> India  •  ETA: 2026-12-28'] });
  assert.ok(pdf && fs.existsSync(pdf.filePath));
  assert.ok(fs.readFileSync(pdf.filePath).subarray(0, 5).toString('utf8') === '%PDF-');
  assert.ok(pdf.renderPdfHtml && pdf.renderPdfHtml.includes('TOTAL (2)') && pdf.renderPdfHtml.includes('@page{size:A4 landscape'));
  assert.ok(!pdf.renderPdfHtml.includes('ISO=MSKU123') && !pdf.renderPdfHtml.includes('[CONTAINER'));
  fs.unlinkSync(pdf.filePath);

  const jpg = generateVipJpgReportSpec({ title: 'USSI-380 Loading Sheet', filePrefix: 'test_ussi380', rows: sampleRows, summaryLines: ['[CONTAINER USSI-380] ISO=MSKU123, TotalReceipts=2', 'Route: China -> India  •  ETA: 2026-12-28'] });
  assert.ok(jpg && jpg.renderJpgHtml && jpg.renderJpgHtml.includes('TOTAL (2)') && jpg.renderJpgHtml.includes('#ffffff'));
  assert.ok(!jpg.renderJpgHtml.includes('ISO=MSKU123') && !jpg.renderJpgHtml.includes('[CONTAINER'));
});
