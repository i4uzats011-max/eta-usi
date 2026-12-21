import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';

import {
  DEFAULT_VIP_FULL_ACCESS_NUMBERS,
  addWhatsappFullAccessNumber,
  getWhatsappFullAccessNumbers,
  invalidateWhatsappAccessCache,
  isWhatsappFullAccessPhone,
  normalizeWhatsappAccessPhone,
  removeWhatsappFullAccessNumber,
} from '@/lib/whatsappAccessRegistry';
import {
  analyzeAndRespondWhatsappQuery,
  containsWhatsappCustomerPrivateData,
  detectExtraCustomerLanguageName,
} from '@/lib/whatsappVectorMlModel';
import {
  clearVipMarkaSessionMemory,
  executeVipMarkaSelectionReport,
} from '@/lib/vipMarkaSelectionWorkflow';
import {
  decideStaffVipApproval,
  getStaffApprovalQueue,
  getVerifiedCustomerReceiptsFromGroupIntelligence,
  isParticipantClassifiedStaff,
  saveGroupIntelligenceState,
  syncWhatsappGroupIntelligence,
} from '@/lib/whatsappGroupIntelligence';
import {
  didUserExplicitlyRequestExactLocation,
  stripPrivateLocationFromText,
} from '@/lib/whatsappUserPreferenceMl';
import { scoreWhatsappImageFeatures } from '@/lib/whatsappImageMlModel';
import { bumpAppCacheVersion } from '@/lib/redis';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Container from '@/models/Container';
import ReceiptTracking from '@/models/ReceiptTracking';
import WhatsappQaVector from '@/models/WhatsappQaVector';
import MarkaAddress from '@/models/MarkaAddress';
import AccountingLedger from '@/models/AccountingLedger';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import ApiUsageLog from '@/models/ApiUsageLog';

function makeChainQuery<T>(result: T) {
  const q: any = {
    sort() {
      return q;
    },
    select() {
      return q;
    },
    limit() {
      return q;
    },
    lean() {
      return Promise.resolve(result);
    },
    then(onFulfilled: any, onRejected: any) {
      return Promise.resolve(result).then(onFulfilled, onRejected);
    },
    catch(onRejected: any) {
      return Promise.resolve(result).catch(onRejected);
    },
  };
  return q;
}

const REGISTRY_MIRROR_PATH = path.join(process.cwd(), 'ml_customs', 'data', 'whatsapp_full_access_numbers.json');

function withPreservedRegistryFile(fn: () => Promise<void>) {
  return async () => {
    const hadFile = fs.existsSync(REGISTRY_MIRROR_PATH);
    const prevRaw = hadFile ? fs.readFileSync(REGISTRY_MIRROR_PATH, 'utf-8') : '';
    invalidateWhatsappAccessCache();
    try {
      await fn();
    } finally {
      invalidateWhatsappAccessCache();
      if (hadFile) {
        fs.writeFileSync(REGISTRY_MIRROR_PATH, prevRaw, 'utf-8');
      } else if (fs.existsSync(REGISTRY_MIRROR_PATH)) {
        fs.unlinkSync(REGISTRY_MIRROR_PATH);
      }
    }
  };
}

test(
  'VIP full-access registry seeds all 4 designated numbers and supports dynamic Add/Remove across all logins',
  withPreservedRegistryFile(async () => {
    assert.deepEqual(
      DEFAULT_VIP_FULL_ACCESS_NUMBERS.map((n) => n.phone),
      ['8383897299', '8882396146', '9266120876', '8168351462'],
    );

    const normA = normalizeWhatsappAccessPhone('+91 83838-97299');
    assert.equal(normA.valid, true);
    assert.equal(normA.phone10, '8383897299');
    assert.equal(normalizeWhatsappAccessPhone('08882396146').phone10, '8882396146');
    assert.equal(normalizeWhatsappAccessPhone('12345').valid, false);

    const initial = await getWhatsappFullAccessNumbers(true);
    assert.equal(initial.length, 4);
    for (const num of ['8383897299', '8882396146', '9266120876', '8168351462']) {
      const hit = await isWhatsappFullAccessPhone(num);
      assert.equal(hit.isVip, true, `Expected ${num} to be VIP`);
    }

    assert.equal((await isWhatsappFullAccessPhone('Boss (+91 83838 97299)', 'Boss')).isVip, true);
    assert.equal((await isWhatsappFullAccessPhone('918882396146@c.us')).isVip, true);
    assert.equal((await isWhatsappFullAccessPhone('9811122233')).isVip, false);

    const added = await addWhatsappFullAccessNumber({
      phone: '+91 98765 43210',
      label: 'Director Backup',
      addedBy: 'developer_test',
    });
    assert.equal(added.ok, true);
    assert.equal((await isWhatsappFullAccessPhone('9876543210')).isVip, true);

    const removed = await removeWhatsappFullAccessNumber('9876543210');
    assert.equal(removed.ok, true);
    assert.equal(removed.removed, true);
    assert.equal((await isWhatsappFullAccessPhone('9876543210')).isVip, false);
  }),
);

test(
  'Differential WhatsApp access & existing tracking links behave strictly per policy',
  withPreservedRegistryFile(async () => {
    // Stub Mongoose models in-memory with zero network/DB dependency
    const patches: Array<[any, string, any]> = [];
    const stub = (obj: any, key: string, impl: any) => {
      patches.push([obj, key, obj[key]]);
      obj[key] = impl;
    };
    const stubModel = (modelWrapper: any, modelName: string, method: string, impl: any) => {
      const target = (mongoose.models as any)?.[modelName] || modelWrapper;
      stub(target, method, impl);
    };

    let receiptTrackingCreateCalls = 0;

    const sampleShipments = [
      {
        _id: 'sh_1',
        receipt: '261215042',
        warehouse: 'YIWU',
        party: 'KKS TRADING',
        mainMarka: 'KKS',
        subMarka: 'KKS-DEL',
        partyPhone: '9900000001',
        phone: '9900000001',
        english: 'LED Ceiling Lights',
        commodity: 'LED Lights',
        quantity: 120,
        weight: 850,
        volume: 6.4,
        cbm: 6.4,
        container: 'USSI-380',
        containerNumber: 'MSCU1234567',
        blNumber: 'MBL-SECRET-9988',
        shippingLine: 'MSC',
        vesselName: 'MSC TESTER',
        shippedFrom: 'NINGBO',
        shippedTo: 'KHATUWAS',
        currentLocation: 'KHATUWAS ICD',
        eta: '2026-12-30',
        deliveryDate: '2026-12-30',
        isDelivered: false,
        status: 'In Transit',
        salesRate: '68/kg',
        totalCost: 185000,
      },
      {
        _id: 'sh_3',
        receipt: '261215777',
        warehouse: 'YIWU',
        party: 'ECC IMPORTS',
        mainMarka: 'ECC-DEL',
        subMarka: 'ECC/MUM',
        partyPhone: '9900000777',
        phone: '9900000777',
        english: 'Automotive Sensors',
        commodity: 'Sensors',
        quantity: 60,
        weight: 420,
        volume: 3.1,
        cbm: 3.1,
        container: 'USSI-380',
        containerNumber: 'MSCU1234567',
        blNumber: 'MBL-ECC-777',
        shippingLine: 'MSC',
        shippedFrom: 'NINGBO',
        shippedTo: 'KHATUWAS',
        eta: '2026-12-30',
        isDelivered: false,
        status: 'In Transit',
      },
      {
        _id: 'sh_2',
        receipt: '261215099',
        warehouse: 'GUANGZHOU',
        party: 'UNLINKED PARTY',
        mainMarka: 'ULP',
        partyPhone: '9900000099',
        english: 'Shoes Cartons',
        quantity: 45,
        cbm: 3.2,
        container: 'USSI-380',
        eta: '2026-12-31',
        isDelivered: false,
        status: 'In Transit',
      },
      {
        _id: 'sh_h2a_1',
        receipt: '261216001',
        warehouse: 'YIWU',
        party: 'H2A IMPEX',
        mainMarka: 'H2A',
        partyPhone: '9900000801',
        english: 'Power Tools',
        quantity: 30,
        weight: 300,
        volume: 2.1,
        cbm: 2.1,
        container: 'USSI-380',
        containerNumber: 'MSCU1234567',
        shippedFrom: 'NINGBO',
        shippedTo: 'KHATUWAS',
        currentLocation: 'KHATUWAS ICD',
        eta: '2027-01-12',
        isDelivered: false,
        status: 'In Transit',
        salesRate: '72/kg',
      },
      {
        _id: 'sh_h2a_2',
        receipt: '261216002',
        warehouse: 'GUANGZHOU',
        party: 'H2A DELHI',
        mainMarka: 'H2A-01',
        partyPhone: '9900000802',
        english: 'Hardware Hinges',
        quantity: 50,
        weight: 410,
        volume: 3.4,
        cbm: 3.4,
        container: 'USSI-383',
        containerNumber: 'MSCU9876543',
        shippedFrom: 'NANSHA',
        shippedTo: 'MUNDRA',
        currentLocation: 'MUNDRA PORT',
        eta: '2027-01-18',
        isDelivered: false,
        status: 'In Transit',
      },
      {
        _id: 'sh_h2a_3',
        receipt: '261216003',
        warehouse: 'YIWU',
        party: 'H2A OLD',
        mainMarka: 'H2A-DEL',
        partyPhone: '9900000803',
        english: 'Kitchen Ware',
        quantity: 25,
        weight: 190,
        volume: 1.8,
        cbm: 1.8,
        container: 'USSI-350',
        shippedTo: 'TKD',
        currentLocation: 'DELIVERED',
        eta: '2026-11-20',
        deliveryDate: '2026-11-22',
        isDelivered: true,
        status: 'Delivered',
      },
      {
        _id: 'sh_h2a_4',
        receipt: '261216004',
        warehouse: 'SHENZHEN',
        party: 'ABC H2A',
        mainMarka: 'ABC-H2A',
        partyPhone: '9900000804',
        english: 'Solar Lamps',
        quantity: 40,
        weight: 320,
        volume: 2.5,
        cbm: 2.5,
        container: 'USSI-383',
        shippedTo: 'KHATUWAS',
        currentLocation: 'NHAVA SHEVA',
        eta: '2027-01-20',
        isDelivered: false,
        status: 'In Transit',
      },
      {
        _id: 'sh_siraj_1',
        receipt: '261217001',
        warehouse: 'YIWU',
        party: 'SIRAJ TRADERS',
        mainMarka: 'SIRAJ',
        partyPhone: '9900000901',
        english: 'Glass Bottles',
        quantity: 60,
        weight: 450,
        volume: 3.1,
        cbm: 3.1,
        container: 'USSI-380',
        eta: '2027-01-25',
        isDelivered: false,
        status: 'In Transit',
      },
      {
        _id: 'sh_siraj_2',
        receipt: '261217002',
        warehouse: 'GUANGZHOU',
        party: 'SIRAJ DELHI',
        mainMarka: 'SIRAJ-DEL',
        partyPhone: '9900000902',
        english: 'Ceramic Mugs',
        quantity: 45,
        weight: 360,
        volume: 2.4,
        cbm: 2.4,
        container: 'USSI-383',
        eta: '2027-01-28',
        isDelivered: false,
        status: 'In Transit',
      },
      {
        _id: 'sh_ecg_1',
        receipt: '261218001',
        warehouse: 'YIWU',
        party: 'ECG TRADERS',
        mainMarka: 'ECG',
        partyPhone: '9900000951',
        english: 'Switches',
        quantity: 20,
        weight: 180,
        volume: 1.5,
        cbm: 1.5,
        container: 'USSI-380',
        eta: '2027-01-22',
        isDelivered: false,
        status: 'In Transit',
      },
      {
        _id: 'sh_ecg_2',
        receipt: '261218002',
        warehouse: 'GUANGZHOU',
        party: 'ECG CP IMPEX',
        mainMarka: 'ECG/CP',
        partyPhone: '9900000952',
        english: 'Sensors',
        quantity: 15,
        weight: 110,
        volume: 1.1,
        cbm: 1.1,
        container: 'USSI-383',
        eta: '2027-01-24',
        isDelivered: false,
        status: 'In Transit',
      },
    ];

    const sampleWarehouseReceipts = [
      {
        _id: 'wh_h2a_1',
        receipt: '261216901',
        warehouse: 'RS-21',
        date: '2026-12-19',
        party: 'H2A IMPEX',
        mainMarka: 'H2A',
        english: 'LED Drivers',
        quantity: 20,
        loadedQuantity: 0,
        remainingQuantity: 20,
        weight: 160,
        volume: 1.2,
        status: 'In Stock',
      },
    ];

    const sampleContainers = [
      {
        _id: 'c_1',
        container: 'USSI-380',
        containerNumber: 'MSCU1234567',
        eta: '2026-12-30',
        deliveryDate: '2026-12-30',
        status: 'In Transit',
        isDelivered: false,
        shippingLine: 'MSC',
      },
      {
        _id: 'c_2',
        container: 'USSI-383',
        containerNumber: 'MSCU9876543',
        eta: '2027-01-05',
        deliveryDate: '2027-01-05',
        status: 'In Transit',
        isDelivered: false,
        shippingLine: 'COSCO',
      },
    ];

    const sampleTrackDocs = [
      {
        token: 'tok_kks_existing',
        name: 'KKS',
        receipts: [{ receiptNo: '261215042', marka: 'KKS', totalCtn: 120 }],
      },
    ];

    const verifiedQaDocs = [
      {
        chatKey: 'verified_img_chat',
        phoneNumber: '9822233344',
        messageType: 'image',
        matchedReceipt: '261215042',
        extractedReceipts: ['261215042'],
        extractedMarkas: ['KKS'],
        partyVerifiedMatch: true,
        replyText: '',
      },
    ];

    const matchSimpleFilter = (doc: any, filter: any): boolean => {
      if (!filter || typeof filter !== 'object') return true;
      for (const [k, v] of Object.entries(filter)) {
        if (k === '$or' && Array.isArray(v)) {
          if (!v.some((sub) => matchSimpleFilter(doc, sub))) return false;
          continue;
        }
        if (k === '$and' && Array.isArray(v)) {
          if (!v.every((sub) => matchSimpleFilter(doc, sub))) return false;
          continue;
        }
        const docVal = doc?.[k];
        if (v instanceof RegExp) {
          if (!v.test(String(docVal || ''))) return false;
        } else if (v && typeof v === 'object' && '$in' in (v as any)) {
          const arr = (v as any).$in as any[];
          const matched = arr.some((item) =>
            item instanceof RegExp
              ? item.test(String(docVal || ''))
              : String(item).toUpperCase() === String(docVal || '').toUpperCase(),
          );
          if (!matched) return false;
        } else if (v && typeof v === 'object' && '$ne' in (v as any)) {
          if (docVal === (v as any).$ne) return false;
        } else if (docVal !== v) {
          return false;
        }
      }
      return true;
    };

    try {
      stubModel(Shipment, 'Shipment', 'find', (filter: any) =>
        makeChainQuery(sampleShipments.filter((d) => matchSimpleFilter(d, filter))),
      );
      stubModel(Shipment, 'Shipment', 'findOne', (filter: any) =>
        makeChainQuery(sampleShipments.find((d) => matchSimpleFilter(d, filter)) || null),
      );
      stubModel(WarehouseReceipt, 'WarehouseReceipt', 'find', (filter: any) =>
        makeChainQuery(sampleWarehouseReceipts.filter((d) => matchSimpleFilter(d, filter))),
      );
      stubModel(WarehouseReceipt, 'WarehouseReceipt', 'findOne', (filter: any) =>
        makeChainQuery(sampleWarehouseReceipts.find((d) => matchSimpleFilter(d, filter)) || null),
      );
      stubModel(Container, 'Container', 'find', (filter: any) =>
        makeChainQuery(sampleContainers.filter((d) => matchSimpleFilter(d, filter))),
      );
      stubModel(Container, 'Container', 'findOne', (filter: any) =>
        makeChainQuery(sampleContainers.find((d) => matchSimpleFilter(d, filter)) || null),
      );
      stubModel(ReceiptTracking, 'ReceiptTracking', 'find', () => makeChainQuery(sampleTrackDocs));
      stubModel(ReceiptTracking, 'ReceiptTracking', 'create', async () => {
        receiptTrackingCreateCalls++;
        return null;
      });
      stubModel(MarkaAddress, 'MarkaAddress', 'find', () => makeChainQuery([]));
      stubModel(MarkaAddress, 'MarkaAddress', 'findOne', () => makeChainQuery(null));
      stubModel(AccountingLedger, 'AccountingLedger', 'find', () => makeChainQuery([]));
      stubModel(LoadingPlanModelState, 'LoadingPlanModelState', 'findOne', () => makeChainQuery(null));
      stubModel(ApiUsageLog, 'ApiUsageLog', 'findOne', () => makeChainQuery(null));
      stubModel(WhatsappQaVector, 'WhatsappQaVector', 'find', (filter: any) =>
        makeChainQuery(verifiedQaDocs.filter((d) => matchSimpleFilter(d, filter))),
      );
      stubModel(WhatsappQaVector, 'WhatsappQaVector', 'findOne', () => makeChainQuery(null));
      stubModel(WhatsappQaVector, 'WhatsappQaVector', 'countDocuments', () => Promise.resolve(0));
      stubModel(WhatsappQaVector, 'WhatsappQaVector', 'create', () => Promise.resolve(null));

      await bumpAppCacheVersion('whatsapp').catch(() => {});

      // 1. All 4 VIP numbers get full unrestricted access across any WhatsApp login
      for (const [idx, vipNum] of ['8383897299', '8882396146', '9266120876', '8168351462'].entries()) {
        const vipRes = await analyzeAndRespondWhatsappQuery({
          chatKey: `VIP Contact ${idx + 1}`,
          senderName: `VIP Contact ${idx + 1}`,
          senderPhone: vipNum,
          accountOwnerPhone: `91999990000${idx}`,
          messageText: 'Marka KKS ka B/L number, Khatuwas port aur cost kya hai?',
          dryRun: true,
          noCopy: true,
        });
        assert.equal(vipRes.shouldReply, true, `VIP ${vipNum} must always reply`);
        assert.equal(vipRes.replySource, 'VIP_FULL_ACCESS');
        assert.equal(vipRes.isVipFullAccess, true);
        assert.equal(vipRes.detectedLang, 'english');
        assert.doesNotMatch(vipRes.replyText, /[\u4E00-\u9FFF\u0900-\u097F]|Aapka Public Tracking Link|\bJi sir\b/i);
        assert.match(vipRes.replyText, /MBL[-‑]SECRET[-‑]9988|KHATUWAS|185000|261215042/i);
        assert.match(vipRes.replyText, /\/track\/tok_kks_existing/);
      }

      // 1b. VIP replies stay strictly English even on Hindi/Chinese/Hinglish prompts, Chinese Me: history, or greetings
      const vipGreeting = await analyzeAndRespondWhatsappQuery({
        chatKey: 'shahabuddin Bhaiya',
        senderName: 'shahabuddin Bhaiya',
        senderPhone: '9266120876',
        messageText: 'नमस्ते',
        recentChatContext: 'Me: *Party:* 优斯国际贸易',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(vipGreeting.shouldReply, true);
      assert.equal(vipGreeting.isVipFullAccess, true);
      assert.equal(vipGreeting.detectedLang, 'english');
      assert.equal(vipGreeting.replyText, 'Hi! Welcome to US International Logistic. How can I help you today?');

      const vipNotFoundZhHist = await analyzeAndRespondWhatsappQuery({
        chatKey: 'shahabuddin Bhaiya',
        senderName: 'shahabuddin Bhaiya',
        senderPhone: '9266120876',
        messageText: 'ZZZZNONEXISTENT999',
        recentChatContext: 'shahabuddin Bhaiya: 给我发一下\nMe: *USSI-380 装货概览* 优斯国际贸易',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(vipNotFoundZhHist.shouldReply, true);
      assert.equal(vipNotFoundZhHist.isVipFullAccess, true);
      assert.equal(vipNotFoundZhHist.detectedLang, 'english');
      assert.doesNotMatch(vipNotFoundZhHist.replyText, /[\u4E00-\u9FFF\u0900-\u097F]|Aapka Public Tracking Link|\bJi sir\b/i);

      // 2a. Non-VIP user querying Receipt #261215042 -> NO profile check required, Item/Marka/WH/Container/Rate + existing link + Add Receipt guide returned
      const recRes = await analyzeAndRespondWhatsappQuery({
        chatKey: 'unknown_user_rec',
        senderPhone: '9811122233',
        accountOwnerPhone: '919999900001',
        messageText: 'Receipt 261215042 ETA please',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(recRes.shouldReply, true);
      assert.equal(recRes.isVipFullAccess, false);
      assert.match(recRes.replyText, /261215042/);
      assert.match(recRes.replyText, /LED Ceiling Lights/i);
      assert.match(recRes.replyText, /120 CTN/);
      assert.match(recRes.replyText, /850 KG/);
      assert.match(recRes.replyText, /6\.4 CBM/);
      assert.match(recRes.replyText, /Marka:\s*KKS/i);
      assert.match(recRes.replyText, /WH:\s*YIWU/i);
      assert.match(recRes.replyText, /Container:\s*USSI-380/i);
      // STRICT PUBLIC POLICY: person-to-person rates must NEVER be disclosed on public WhatsApp replies
      assert.doesNotMatch(recRes.replyText, /Rate:\s*68\/kg/i);
      assert.match(recRes.replyText, /\/track\/tok_kks_existing/);
      assert.match(recRes.replyText, /Add Receipt/i);
      assert.match(recRes.replyText, /Total Received CTN/i);
      assert.match(recRes.replyText, /Verify & Add/i);
      assert.equal(containsWhatsappCustomerPrivateData(recRes.replyText, { allowedShipmentCodes: ['USSI-380'] }).isPrivate, false);
      assert.doesNotMatch(recRes.replyText, /MBL-SECRET-9988|MSCU1234567|KHATUWAS|185000/i);

      // 2b. Non-VIP user querying Receipt #261215099 with NO existing link -> replies ETA without creating any link
      const recNoLink = await analyzeAndRespondWhatsappQuery({
        chatKey: 'unknown_user_rec_nolink',
        senderPhone: '9811122233',
        messageText: '261215099 status batao',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(recNoLink.shouldReply, true);
      assert.match(recNoLink.replyText, /261215099/);
      assert.doesNotMatch(recNoLink.replyText, /\/track\//);
      assert.equal(receiptTrackingCreateCalls, 0);

      // 3. Non-VIP Container Number query -> ETA only using user's exact token (USSI 380 or code MORNING); NEVER actual ISO container
      const contRes = await analyzeAndRespondWhatsappQuery({
        chatKey: 'unknown_user_cont',
        senderPhone: '9811122233',
        messageText: 'Container number USSI 380 kab aayega?',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(contRes.shouldReply, true);
      assert.equal(contRes.replySource, 'ML_DB_MATCH');
      assert.match(contRes.replyText, /USSI[- ]380/);
      assert.doesNotMatch(contRes.replyText, /\/track\//);
      assert.doesNotMatch(contRes.replyText, /261215042|261215099|KKS TRADING|MBL-SECRET|MSCU1234567/i);

      const codeContRes = await analyzeAndRespondWhatsappQuery({
        chatKey: 'unknown_user_code_cont',
        senderPhone: '9811122233',
        messageText: 'MORNING kab deliver hoga?',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(codeContRes.shouldReply, true);
      assert.match(codeContRes.replyText, /MORNING/);
      assert.doesNotMatch(codeContRes.replyText, /USSI-383|MSCU9876543|COSCO/i);

      // 3b. "ETA USI 380" (1 S) inside a chat whose history had receipt 261215042 must reply with USI 380 ETA (NEVER hijack to old receipt!)
      const usiWithHistRes = await analyzeAndRespondWhatsappQuery({
        chatKey: 'unknown_user_cont_hist',
        senderPhone: '9811122233',
        messageText: 'ETA USI 380',
        recentChatContext: 'Client: Receipt 261215042 status?\nMe: Receipt #261215042 transit mein hai',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(usiWithHistRes.shouldReply, true);
      assert.match(usiWithHistRes.replyText, /USS?I[- ]380/);
      assert.doesNotMatch(usiWithHistRes.replyText, /261215042|\/track\/|MSCU1234567/i);

      // 4a. Non-VIP Marka query WITHOUT profile/phone/document match -> blocked cleanly, asks for receipt/container/slip
      const deniedMarka = await analyzeAndRespondWhatsappQuery({
        chatKey: 'stranger_marka',
        senderPhone: '9811122233',
        messageText: 'Marka KKS status batao',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(deniedMarka.shouldReply, true);
      assert.equal(deniedMarka.suppressAutoAck, true);
      assert.doesNotMatch(deniedMarka.replyText, /261215042|LED Ceiling|120 CTN|tok_kks_existing/);
      assert.match(deniedMarka.replyText, /Receipt Number|Container Code|profile/i);

      // 4b. Non-VIP Marka query WITH registered phone (9900000001) -> STILL BLOCKED (Marka search is strictly VIP-only!)
      const blockedPhoneMarka = await analyzeAndRespondWhatsappQuery({
        chatKey: '919900000001@c.us',
        senderPhone: '9900000001',
        messageText: 'Marka KKS कब आएगा?',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(blockedPhoneMarka.shouldReply, true);
      assert.equal(blockedPhoneMarka.suppressAutoAck, true);
      assert.doesNotMatch(blockedPhoneMarka.replyText, /261215042|LED Ceiling|120 CTN|tok_kks_existing/);
      assert.match(blockedPhoneMarka.replyText, /VIP|रसीद नंबर|Receipt Number/i);

      // 4c. Non-VIP Marka query even with prior authentic image in history (9822233344) -> STILL BLOCKED (VIP-only Marka policy!)
      const blockedDocMarka = await analyzeAndRespondWhatsappQuery({
        chatKey: 'verified_img_chat',
        senderPhone: '9822233344',
        messageText: 'Marka KKS shipment status?',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(blockedDocMarka.shouldReply, true);
      assert.equal(blockedDocMarka.suppressAutoAck, true);
      assert.doesNotMatch(blockedDocMarka.replyText, /261215042|LED Ceiling|tok_kks_existing/);

      // 4d. Group messaging is strictly DISABLED for ALL chats (including VIP numbers!)
      const grpVipBlocked = await analyzeAndRespondWhatsappQuery({
        chatKey: 'Dispatch Team Group',
        senderName: 'Boss',
        senderPhone: '9266120876',
        isGroupChat: true,
        messageText: 'USSI-380 eta',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(grpVipBlocked.shouldReply, false);
      assert.equal(grpVipBlocked.replyText, '');

      // 4e. Public Bare "ETA" requires >=95% phone-linked verification & outputs ONLY Container + Arrival Date (zero Marka/Receipt/Item/Link)
      const phoneBareEta = await analyzeAndRespondWhatsappQuery({
        chatKey: '919900000001@c.us',
        senderPhone: '9900000001',
        messageText: 'ETA',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(phoneBareEta.shouldReply, true);
      assert.ok(phoneBareEta.confidenceScore >= 0.95, `Expected >=0.95 confidence, got ${phoneBareEta.confidenceScore}`);
      assert.match(phoneBareEta.replyText, /USSI-380/);
      assert.doesNotMatch(phoneBareEta.replyText, /KKS|261215042|LED|tok_kks_existing|MSCU1234567|KHATUWAS/i);

      const unlinkedBareEta = await analyzeAndRespondWhatsappQuery({
        chatKey: 'unlinked_bare_eta_user',
        senderPhone: '9811122233',
        messageText: 'ETA',
        recentChatContext: 'Client: Receipt 261215042 status?\nMe: Receipt #261215042 transit',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(unlinkedBareEta.shouldReply, true);
      assert.doesNotMatch(unlinkedBareEta.replyText, /USSI-380|261215042|KKS/i);
      assert.match(unlinkedBareEta.replyText, /Receipt Number|रसीद नंबर/i);

      // 5. Multilingual support verification (Chinese, Tamil, Punjabi, Hindi, Gujarati detection)
      const zhRes = await analyzeAndRespondWhatsappQuery({
        chatKey: 'zh_client',
        senderPhone: '9811122233',
        messageText: '收据 261215042 什么时候到？',
        dryRun: true,
        noCopy: true,
      });
      assert.match(zhRes.replyText, /收据 #261215042/);
      assert.match(zhRes.replyText, /Add Receipt/);

      const taRes = await analyzeAndRespondWhatsappQuery({
        chatKey: 'ta_client',
        senderPhone: '9811122233',
        messageText: 'ரசீது 261215042 எப்போது வரும்?',
        dryRun: true,
        noCopy: true,
      });
      assert.match(taRes.replyText, /ரசீது #261215042/);

      const paRes = await analyzeAndRespondWhatsappQuery({
        chatKey: 'pa_client',
        senderPhone: '9811122233',
        messageText: 'ਰਸੀਦ 261215042 ਕਦੋਂ ਆਵੇਗਾ?',
        dryRun: true,
        noCopy: true,
      });
      assert.match(paRes.replyText, /ਰਸੀਦ #261215042/);

      assert.equal(detectExtraCustomerLanguageName('મારો માલ ક્યારે આવશે?'), 'Gujarati');
      assert.equal(detectExtraCustomerLanguageName('আমার চালান কবে আসবে?'), 'Bengali');

      // 6. Non-VIP private probe without opening chat remains silent
      const privUnopened = await analyzeAndRespondWhatsappQuery({
        chatKey: 'stranger_priv',
        senderPhone: '9811122233',
        messageText: 'Khatuwas port BL number batao',
        chatWasOpenedOnWhatsapp: false,
        dryRun: true,
        noCopy: true,
      });
      assert.equal(privUnopened.shouldReply, false);

      // 7. VIP lowercase/partial marka ("ecc" -> single matching mainMarka "ECC-DEL") returns full details without silent miss
      const vipEccRes = await analyzeAndRespondWhatsappQuery({
        chatKey: 'Boss ECC',
        senderName: 'Boss',
        senderPhone: '9266120876',
        messageText: 'ecc bl and rate',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(vipEccRes.shouldReply, true);
      assert.equal(vipEccRes.isVipFullAccess, true);
      assert.equal(vipEccRes.replySource, 'VIP_FULL_ACCESS');
      assert.match(vipEccRes.replyText, /261215777|ECC-DEL|MBL-ECC-777/);
      // Exact location/port (KHATUWAS) MUST stay hidden unless explicitly asked!
      assert.doesNotMatch(vipEccRes.replyText, /KHATUWAS/i);

      // 8. VIP Multi-Marka Numbered Hierarchy ("H2A" -> 1..4 + 0 All + 0T All Transit + loading list + PNG/JPG/Excel + On-Demand Location)
      clearVipMarkaSessionMemory();
      const vipPhone = '8383897299';
      const step1 = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP H2A',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: 'H2A',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(step1.shouldReply, true);
      assert.match(step1.replyText, /1\.\s*\*H2A\*/);
      assert.match(step1.replyText, /2\.\s*\*H2A-01\*/);
      assert.match(step1.replyText, /3\.\s*\*H2A-DEL\*/);
      assert.match(step1.replyText, /4\.\s*\*ABC-H2A\*/);
      assert.match(step1.replyText, /\*0\*/);
      assert.match(step1.replyText, /\*0T\*/);

      // Select "1 2 3" (without transit -> shows both In Transit & Delivered for #1, #2, #3; hides exact port location!)
      const step2 = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP H2A',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: '1 2 3',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(step2.shouldReply, true);
      assert.match(step2.replyText, /261216001/);
      assert.match(step2.replyText, /261216002/);
      assert.match(step2.replyText, /261216003/);
      assert.doesNotMatch(step2.replyText, /261216004/);
      assert.doesNotMatch(step2.replyText, /KHATUWAS|MUNDRA|NHAVA SHEVA|TKD/i);

      // Follow-up: "transit wale hi goods dene do" -> narrows active selection (1,2,3) to In Transit only (drops #3 Delivered)
      const step3 = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP H2A',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: 'transit wale hi goods dene do',
        dryRun: true,
        noCopy: true,
      });
      assert.match(step3.replyText, /261216001/);
      assert.match(step3.replyText, /261216002/);
      assert.doesNotMatch(step3.replyText, /261216003/);

      // Select "0" -> ALL 4 Markas (All Statuses)
      const step4All = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP H2A',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: '0',
        dryRun: true,
        noCopy: true,
      });
      assert.match(step4All.replyText, /261216001/);
      assert.match(step4All.replyText, /261216003/);
      assert.match(step4All.replyText, /261216004/);

      // Select "0T" -> ALL Markas, In Transit Only (excludes #3 Delivered)
      const step5ZeroT = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP H2A',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: '0T',
        dryRun: true,
        noCopy: true,
      });
      assert.match(step5ZeroT.replyText, /261216001/);
      assert.match(step5ZeroT.replyText, /261216002/);
      assert.match(step5ZeroT.replyText, /261216004/);
      assert.doesNotMatch(step5ZeroT.replyText, /261216003/);

      // Select "1 4 loading list" -> Loading List mode
      const step6Loading = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP H2A',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: '1 4 loading list',
        dryRun: true,
        noCopy: true,
      });
      assert.match(step6Loading.replyText, /Loading List/i);
      assert.match(step6Loading.replyText, /261216001/);
      assert.match(step6Loading.replyText, /261216004/);
      assert.doesNotMatch(step6Loading.replyText, /261216002|261216003/);

      // Explicit exact location follow-up ("1 exactly kahan hai?") -> reveals KHATUWAS ICD on demand!
      const step7ExactLoc = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP H2A',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: '1 exactly kahan hai?',
        dryRun: true,
        noCopy: true,
      });
      assert.match(step7ExactLoc.replyText, /KHATUWAS/i);

      // Export PNG + JPG + Excel + PDF spec & On-Demand Location stripping check
      assert.equal(didUserExplicitlyRequestExactLocation('H2A 1 2 4'), false);
      assert.equal(didUserExplicitlyRequestExactLocation('USSI-380 exactly kahan hai?'), true);
      assert.equal(stripPrivateLocationFromText('Container USSI-380 at Khatuwas ICD', true).includes('Khatuwas'), false);

      const exportSpec = await executeVipMarkaSelectionReport({
        selectedMarkas: ['H2A', 'ABC-H2A'],
        transitOnly: true,
        mode: 'loading_list',
        wantsJpg: true,
        wantsPng: true,
        wantsExcel: true,
        wantsPdf: true,
        wantsAllFormats: false,
        userPrefs: {
          userKey: vipPhone,
          excludedColumns: [],
          includedColumns: [],
          hideActualContainer: false,
          preferredFormat: '',
          customInstructions: [],
          updatedAt: '',
        },
        allowActualContainerOnDemand: false,
        allowExactLocationOnDemand: false,
        dryRun: false,
      });
      assert.ok(exportSpec.attachmentsToSend.some((a) => a.mimeType === 'image/png' && a.renderPngHtml));
      assert.ok(exportSpec.attachmentsToSend.some((a) => a.mimeType === 'image/jpeg' && a.renderJpgHtml));
      assert.ok(exportSpec.attachmentsToSend.some((a) => a.originalName.endsWith('.xlsx')));
      assert.ok(exportSpec.attachmentsToSend.some((a) => a.originalName.endsWith('.pdf')));
      assert.equal('Location' in exportSpec.reportRows[0], false);
      assert.equal('ISO' in exportSpec.reportRows[0], false);
      // 9. Warehouse details mode + Devanagari ("मार्का सिराज") + incomplete spelling ("SRJ") + Hindi "H2A मार्का। डिटेल्स"
      const step8Wh = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP H2A',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: '1 warehouse details',
        dryRun: true,
        noCopy: true,
      });
      assert.match(step8Wh.replyText, /Warehouse Details/i);
      assert.match(step8Wh.replyText, /261216901/);
      assert.match(step8Wh.replyText, /RS-21/);

      const hindiMarkaPrompt = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP H2A Hindi',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: 'H2A मार्का। डिटेल्स',
        dryRun: true,
        noCopy: true,
      });
      assert.match(hindiMarkaPrompt.replyText, /1\.\s*\*H2A\*/);
      assert.match(hindiMarkaPrompt.replyText, /4\.\s*\*ABC-H2A\*/);

      const devanagariSiraj = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP Siraj Hindi',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: 'मार्का सिराज',
        dryRun: true,
        noCopy: true,
      });
      assert.match(devanagariSiraj.replyText, /1\.\s*\*SIRAJ\*/);
      assert.match(devanagariSiraj.replyText, /2\.\s*\*SIRAJ-DEL\*/);

      const fuzzySrj = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP Siraj Fuzzy',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: 'marka SRJ',
        dryRun: true,
        noCopy: true,
      });
      assert.match(fuzzySrj.replyText, /1\.\s*\*SIRAJ\*/);
      assert.match(fuzzySrj.replyText, /2\.\s*\*SIRAJ-DEL\*/);

      // Common typo "makra ecg" + selecting "0" + re-typing bare "ECG" later all open numbered hierarchy cleanly
      const makraEcgPrompt = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP ECG Typo',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: 'makra ecg',
        dryRun: true,
        noCopy: true,
      });
      assert.match(makraEcgPrompt.replyText, /1\.\s*\*ECG\*/);
      assert.match(makraEcgPrompt.replyText, /2\.\s*\*ECG\/CP\*/);

      const ecgSelectOne = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP ECG Typo',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: '1',
        dryRun: true,
        noCopy: true,
      });
      assert.match(ecgSelectOne.replyText, /261218001/);
      assert.match(ecgSelectOne.replyText, /Total:\s*1\s*entries\s*\|\s*20\s*CTN/i);

      const ecgReopenBare = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP ECG Typo',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: 'ECG',
        dryRun: true,
        noCopy: true,
      });
      assert.match(ecgReopenBare.replyText, /1\.\s*\*ECG\*/);
      assert.match(ecgReopenBare.replyText, /2\.\s*\*ECG\/CP\*/);

      // 10. Customer-Share-Safe ("to share" / "share karne ke liye") hides Rate, Cost, B/L, ISO, Location, Party
      const shareExport = await executeVipMarkaSelectionReport({
        selectedMarkas: ['H2A'],
        transitOnly: false,
        mode: 'loading_list',
        wantsJpg: false,
        wantsPng: false,
        wantsExcel: false,
        wantsPdf: true,
        wantsAllFormats: false,
        userPrefs: {
          userKey: vipPhone,
          excludedColumns: [],
          includedColumns: [],
          hideActualContainer: false,
          preferredFormat: '',
          customInstructions: [],
          updatedAt: '',
        },
        allowActualContainerOnDemand: true,
        allowExactLocationOnDemand: true,
        customerShareSafe: true,
        dryRun: false,
      });
      assert.ok(shareExport.reportRows.length > 0);
      assert.equal('Party' in shareExport.reportRows[0], false);
      assert.equal('ISO' in shareExport.reportRows[0], false);
      assert.equal('Location' in shareExport.reportRows[0], false);
      assert.equal('Rate' in shareExport.reportRows[0], false);
      for (const att of shareExport.attachmentsToSend) {
        if (fs.existsSync(att.filePath)) fs.unlinkSync(att.filePath);
      }

      // 11. VIP Problem Feedback ("H2A marka problem not showing" / screenshot caption) auto-logs & diagnoses
      const probRes = await analyzeAndRespondWhatsappQuery({
        chatKey: 'VIP Problem Chat',
        senderName: 'VIP Director',
        senderPhone: vipPhone,
        messageText: 'H2A marka problem not showing',
        dryRun: true,
        noCopy: true,
      });
      assert.equal(probRes.shouldReply, true);
      assert.match(probRes.replyText, /Problem Logged & Learned/i);
      assert.match(probRes.replyText, /H2A/);

      for (const att of exportSpec.attachmentsToSend) {
        if (fs.existsSync(att.filePath)) fs.unlinkSync(att.filePath);
      }
    } finally {
      for (const [obj, key, orig] of patches.reverse()) {
        obj[key] = orig;
      }
      await bumpAppCacheVersion('whatsapp').catch(() => {});
    }
  }),
);

test('All-Image ML classifier categorizes receipt slips, carton marka marks, and product rate photos', () => {
  const slipFeat = scoreWhatsappImageFeatures({
    ocrText: 'YIWU WAREHOUSE RECEIPT #261215042 MARKA: KKS TOTAL 120 CTN 6.4 CBM',
  });
  assert.equal(slipFeat.category, 'RECEIPT_SLIP');
  assert.equal(slipFeat.isAuthenticLogisticsDoc, true);
  assert.ok(slipFeat.receiptNumbers.includes('261215042'));
  assert.ok(slipFeat.markas.includes('KKS'));

  const markaFeat = scoreWhatsappImageFeatures({
    ocrText: 'SHIPPING MARK: ECC CARTONS: 40 CHALLAN PACKING LIST',
  });
  assert.equal(markaFeat.category, 'MARKA_SHIPPING_MARK');
  assert.equal(markaFeat.isAuthenticLogisticsDoc, true);
  assert.ok(markaFeat.markas.includes('ECC'));
  assert.equal(markaFeat.cartons, 40);

  const productFeat = scoreWhatsappImageFeatures({
    parsedJson: {
      category: 'PRODUCT_RATE_PHOTO',
      itemName: 'Men Running Shoes',
      visibleQuestion: 'Rate for shipping shoes from China?',
    },
  });
  assert.equal(productFeat.category, 'PRODUCT_RATE_PHOTO');
  assert.equal(productFeat.itemName, 'Men Running Shoes');
});

test(
  'Group intelligence stays read-only, flags >4-group staff for manual VIP approval (never >10 auto-VIP), and isolates customer receipts',
  withPreservedRegistryFile(async () => {
    const intelPath = path.join(process.cwd(), 'ml_customs', 'data', 'whatsapp_group_intelligence.json');
    const hadIntel = fs.existsSync(intelPath);
    const prevIntelRaw = hadIntel ? fs.readFileSync(intelPath, 'utf-8') : '';
    try {
      await saveGroupIntelligenceState({
        version: 1,
        updatedAt: new Date().toISOString(),
        groups: {},
        participants: {},
        customerProfiles: {},
      });

      const fourGroups = Array.from({ length: 4 }, (_, i) => ({
        groupJid: `12036300000000000${i + 1}@g.us`,
        groupName: `Customer Group ${i + 1}`,
        participants: [
          { phone: '+91 98111 00004', name: 'Customer FourGroups' },
          { phone: '+91 98222 00005', name: 'Staff FiveGroups' },
        ],
      }));
      const fifthGroup = {
        groupJid: '120363000000000005@g.us',
        groupName: 'Internal Staff Group 5',
        participants: [{ phone: '+91 98222 00005', name: 'Staff FiveGroups' }],
      };

      const res = await syncWhatsappGroupIntelligence({
        groups: [...fourGroups, fifthGroup],
        observedMessages: [
          {
            chatKey: 'Customer Group 1',
            chatJid: '120363000000000001@g.us',
            isGroup: true,
            senderPhone: '9811100004',
            senderName: 'Customer FourGroups',
            text: 'Receipt 261216001 S2A status?',
          },
          {
            chatKey: 'Customer FourGroups',
            chatJid: '919811100004@c.us',
            isGroup: false,
            senderPhone: '9811100004',
            senderName: 'Customer FourGroups',
            text: 'ETA 261216001',
          },
          {
            chatKey: 'Customer Group 1',
            chatJid: '120363000000000001@g.us',
            isGroup: true,
            senderPhone: '9822200005',
            senderName: 'Staff FiveGroups',
            text: 'Check 261216099',
          },
        ],
      });

      assert.equal(res.totalGroups, 5);
      assert.equal(res.totalStaffDetected, 1);

      const custStaff = await isParticipantClassifiedStaff('9811100004');
      assert.equal(custStaff.isStaff, false);
      assert.equal(custStaff.groupCount, 4);

      const custReceipts = await getVerifiedCustomerReceiptsFromGroupIntelligence('9811100004');
      assert.equal(custReceipts.isStaffExcluded, false);
      assert.ok(custReceipts.receipts.includes('261216001'));
      assert.ok(custReceipts.confidence >= 0.95);

      const staffCheck = await isParticipantClassifiedStaff('9822200005');
      assert.equal(staffCheck.isStaff, true);
      assert.equal(staffCheck.groupCount, 5);
      assert.equal(staffCheck.approvalStatus, 'pending_approval');

      // Staff >4 groups (or even >10 groups) MUST NOT receive auto-VIP without manual Approve click
      assert.equal((await isWhatsappFullAccessPhone('9822200005')).isVip, false);
      const staffReceipts = await getVerifiedCustomerReceiptsFromGroupIntelligence('9822200005');
      assert.equal(staffReceipts.isStaffExcluded, true);
      assert.deepEqual(staffReceipts.receipts, []);

      const queueBefore = await getStaffApprovalQueue();
      assert.equal(queueBefore.thresholdGroups, 4);
      assert.equal(queueBefore.pendingCount, 1);
      assert.equal(queueBefore.candidates[0]?.phone10, '9822200005');

      const approved = await decideStaffVipApproval({
        participantKey: '9822200005',
        decision: 'approve',
        decidedBy: 'test_admin',
      });
      assert.equal(approved.ok, true);
      assert.equal(approved.entry?.approvalStatus, 'approved');
      assert.equal((await isWhatsappFullAccessPhone('9822200005')).isVip, true);
    } finally {
      await saveGroupIntelligenceState({
        version: 1,
        updatedAt: new Date().toISOString(),
        groups: {},
        participants: {},
        customerProfiles: {},
      });
      if (hadIntel) {
        fs.writeFileSync(intelPath, prevIntelRaw, 'utf-8');
      } else if (fs.existsSync(intelPath)) {
        fs.unlinkSync(intelPath);
      }
    }
  }),
);
