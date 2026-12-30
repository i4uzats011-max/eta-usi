import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Bill from '@/models/Bill';
import EwayCredential from '@/models/EwayCredential';
import Seller from '@/models/Seller';
import { isAnyAuthenticated, getAuthenticatedUser, resolveUserEwayRights } from '@/lib/auth';
import {
  getGstinCreditStats,
  validateEwayBillPayload,
  generateEwayBill,
  updateEwayBillVehicle,
  cancelEwayBill,
  updateEwayBillTransporter,
  extendEwayBillValidity,
  testEwayCredentials,
  sanitizeVehicleNumber,
  resolveEwayCredentials,
  fetchEwayBillPdf,
} from '@/lib/ewayBillService';
import { ensureAutomationTimerRunning } from '@/lib/ewayBillAutomationAgent';
import {
  evaluateEwayCancelPolicy,
  evaluateEwayExtendPolicy,
  evaluateEwayGeneratePolicy,
  isHumanEwayOperator,
} from '@/lib/ewayBillPolicy';
import { recordEditLog } from '@/lib/auditLog';
import { getStateCode } from '@/lib/states';
import { normalizeNicUqcUnit, normalizeSingleEwayJsonEntry } from '@/lib/ewayBillJson';
import { resolvePincodeFromAddressAsync } from '@/lib/pincodeUtils';
import { generateEWayBillPDF } from '@/lib/ewayBillPdf';

export const dynamic = 'force-dynamic';

function eHasExplicitToState(rawPayload: any): boolean {
  if (!rawPayload || typeof rawPayload !== 'object') return false;
  const toG = String(rawPayload.toGstin || '').trim();
  if (/^\d{2}[A-Z0-9]{13}$/i.test(toG)) return true;
  return Boolean(rawPayload.toStateCode && Number(rawPayload.toStateCode) !== 7);
}

export async function GET(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    ensureAutomationTimerRunning();
    await connectToDatabase();

    // 1. Fetch Sellers with their E-Way credentials (Primary source)
    const sellers = await Seller.find().sort({ isDefault: -1, createdAt: -1 }).lean();

    const sellerCredentials = sellers.map((s: any) => ({
      id: s._id.toString(),
      sellerId: s._id.toString(),
      label: s.name,
      name: s.name,
      gstin: s.gstin || '',
      gstin_username: s.ewayApiUsername || '',
      hasPassword: Boolean(s.ewayApiPassword),
      hasEwayCredentials: Boolean(s.ewayApiUsername && s.ewayApiPassword),
      fromPlace: s.dispatchCity || s.city || 'Delhi',
      fromPincode: s.dispatchPincode || s.pincode || '',
      fromStateCode: s.dispatchStateCode || s.stateCode || '07',
      fromAddr1: s.dispatchAddress || s.address || '',
      isDefault: Boolean(s.isDefault),
    }));

    // Legacy EwayCredential fallback
    const credentials = await EwayCredential.find().sort({ isDefault: -1, createdAt: -1 }).lean();
    const mappedLegacy = credentials.map((c: any) => ({
      id: c._id.toString(),
      label: c.label,
      name: c.label,
      gstin: c.gstin,
      gstin_username: c.gstin_username,
      hasPassword: Boolean(c.password),
      hasEwayCredentials: Boolean(c.gstin_username && c.password),
      fromPlace: c.fromPlace,
      fromPincode: c.fromPincode,
      fromStateCode: c.fromStateCode,
      fromAddr1: c.fromAddr1,
      isDefault: c.isDefault,
    }));

    // Merge: Sellers first, then any legacy credentials not matching an existing GSTIN
    const mergedProfiles = [
      ...sellerCredentials,
      ...mappedLegacy.filter((l) => !sellerCredentials.some((s) => s.gstin && s.gstin === l.gstin)),
    ];

    // 2. Fetch live credit balance & recent active/saved E-Way bills for Mobile & Web
    const [stats, rights, recentBillsRaw] = await Promise.all([
      getGstinCreditStats(),
      resolveUserEwayRights(req),
      Bill.find({ eWayBillNo: { $exists: true, $nin: ['', null] } })
        .select(
          '_id billNumber receipt sellerName sellerGstin customerName destination totalAmount distance vehicleNumber eWayBillNo eWayBillDate eWayBillValidUpto eWayBillStatus eWayBillPdfBase64 updatedAt'
        )
        .sort({ updatedAt: -1 })
        .limit(40)
        .lean()
        .catch(() => []),
    ]);

    const recentBills = (recentBillsRaw as any[]).map((b) => ({
      _id: String(b._id),
      billNumber: b.billNumber,
      receipt: b.receipt,
      sellerName: b.sellerName,
      sellerGstin: b.sellerGstin,
      customerName: b.customerName,
      destination: b.destination,
      totalAmount: b.totalAmount,
      distance: b.distance,
      vehicleNumber: b.vehicleNumber,
      eWayBillNo: b.eWayBillNo,
      eWayBillDate: b.eWayBillDate,
      eWayBillValidUpto: b.eWayBillValidUpto,
      eWayBillStatus: b.eWayBillStatus || 'ACTIVE',
      hasPdf: Boolean(b.eWayBillPdfBase64 && String(b.eWayBillPdfBase64).length > 200),
      updatedAt: b.updatedAt,
    }));

    return NextResponse.json({
      success: true,
      stats,
      permissions: rights,
      credentials: mergedProfiles,
      sellers: sellerCredentials,
      recentBills,
    });
  } catch (error: any) {
    console.error('Error fetching E-Way bill settings/stats:', error);
    return NextResponse.json({ error: error?.message || 'Failed to fetch E-Way bill data' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const rights = await resolveUserEwayRights(req);
  if (!rights.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const authUser = getAuthenticatedUser(req);

  try {
    ensureAutomationTimerRunning();
    await connectToDatabase();
    const body = await req.json();
    const { action = 'generate' } = body;

    if (!rights.granted) {
      return NextResponse.json(
        { error: 'Permission denied: Developer has not granted E-Way Bill rights to your account.' },
        { status: 403 }
      );
    }

    const wantsTestMode = Boolean(body?.test_mode);
    if (action === 'generate') {
      if (wantsTestMode && !rights.canTest && !rights.canGenerate) {
        return NextResponse.json({ error: 'Permission denied: E-Way Test right not granted.' }, { status: 403 });
      }
      if (!wantsTestMode && !rights.canGenerate) {
        return NextResponse.json({ error: 'Permission denied: Live E-Way Generation right not granted.' }, { status: 403 });
      }
    } else if (action === 'extend_validity' && !rights.canExtend) {
      return NextResponse.json({ error: 'Permission denied: Extend Validity right not granted.' }, { status: 403 });
    } else if (action === 'cancel' && !rights.canCancel) {
      return NextResponse.json({ error: 'Permission denied: Cancel E-Way right not granted.' }, { status: 403 });
    } else if ((action === 'update_vehicle' || action === 'update_transporter') && !rights.canManage && !rights.canGenerate) {
      return NextResponse.json({ error: 'Permission denied: Update Vehicle/Transporter right not granted.' }, { status: 403 });
    } else if ((action === 'validate' || action === 'test_credentials') && !rights.canTest && !rights.canGenerate) {
      return NextResponse.json({ error: 'Permission denied: E-Way Test/Validation right not granted.' }, { status: 403 });
    }

    // ----------------------------------------------------
    // Action 1: Save / Update E-Way Credentials Profile
    // ----------------------------------------------------
    if (action === 'save_credential') {
      const { id, label, gstin, gstin_username, password, fromPlace, fromPincode, fromStateCode, fromAddress, isDefault } = body;

      if (!gstin || !gstin_username || !label) {
        return NextResponse.json(
          { error: 'Profile label, GSTIN, and E-Way Bill username are required.' },
          { status: 400 }
        );
      }

      const cleanGstin = String(gstin).trim().toUpperCase();
      const cleanUsername = String(gstin_username).trim();

      if (isDefault) {
        await EwayCredential.updateMany({}, { $set: { isDefault: false } });
      }

      let profile: any;
      if (id) {
        profile = await EwayCredential.findById(id);
        if (profile) {
          profile.label = label.trim();
          profile.gstin = cleanGstin;
          profile.gstin_username = cleanUsername;
          if (password) profile.password = String(password).trim();
          if (fromPlace) profile.fromPlace = String(fromPlace).trim();
          if (fromPincode) profile.fromPincode = String(fromPincode).trim();
          if (fromStateCode) profile.fromStateCode = Number(fromStateCode);
          if (fromAddress) profile.fromAddress = String(fromAddress).trim();
          profile.isDefault = Boolean(isDefault);
          await profile.save();
        }
      }

      if (!profile) {
        profile = await EwayCredential.create({
          label: label.trim(),
          gstin: cleanGstin,
          gstin_username: cleanUsername,
          password: password ? String(password).trim() : '',
          fromPlace: fromPlace ? String(fromPlace).trim() : 'Delhi',
          fromPincode: fromPincode ? String(fromPincode).trim() : '110006',
          fromStateCode: fromStateCode ? Number(fromStateCode) : 7,
          fromAddress: fromAddress ? String(fromAddress).trim() : '',
          isDefault: Boolean(isDefault),
        });
      }

      return NextResponse.json({
        success: true,
        message: 'E-Way Bill credentials profile saved successfully.',
        profile: {
          id: profile._id.toString(),
          label: profile.label,
          gstin: profile.gstin,
          gstin_username: profile.gstin_username,
          hasPassword: Boolean(profile.password),
          fromPlace: profile.fromPlace,
          fromPincode: profile.fromPincode,
          fromStateCode: profile.fromStateCode,
          isDefault: profile.isDefault,
        },
      });
    }

    // ----------------------------------------------------
    // Action 1b: Free Credentials Verification (Zero credits)
    // ----------------------------------------------------
    if (action === 'test_credentials') {
      const { sellerId, credentialId, gstin: rawGstin, gstin_username: rawUsername, password: rawPassword } = body;
      const creds = await resolveEwayCredentials({
        sellerId,
        credentialId,
        gstin: rawGstin,
        gstin_username: rawUsername,
        password: rawPassword,
      });

      const testRes = await testEwayCredentials({
        gstin: creds.gstin,
        gstin_username: creds.gstin_username,
        password: creds.password,
      });
      return NextResponse.json(testRes, { status: testRes.success ? 200 : 400 });
    }

    // ----------------------------------------------------
    // Action 2: Free Pre-Validation (Zero credits consumed)
    // ----------------------------------------------------
    if (action === 'validate') {
      const { payload } = body;
      if (!payload) {
        return NextResponse.json({ error: 'Payload is required for validation' }, { status: 400 });
      }

      const normalized = normalizeSingleEwayJsonEntry(payload);
      const result = await validateEwayBillPayload(normalized);
      return NextResponse.json(result);
    }

    // ----------------------------------------------------
    // Action 3: Generate E-Way Bill (NIC Government Filing)
    // ----------------------------------------------------
    if (action === 'generate') {
      const {
        billId,
        sellerId,
        credentialId,
        gstin: rawGstin,
        gstin_username: rawUsername,
        password: rawPassword,
        test_mode,
        forceRegenerate,
        vehicleNumber: customVehicle,
        transDistance,
      } = body;

      // 1. Resolve Bill
      let billDoc: any = null;
      if (billId) {
        billDoc = await Bill.findById(billId);
        if (!billDoc) {
          return NextResponse.json({ error: 'Bill record not found.' }, { status: 404 });
        }

        // Credit-Saving Check: If E-Way Bill is already generated for this bill, return it!
        if (billDoc.eWayBillNo && !forceRegenerate) {
          return NextResponse.json({
            success: true,
            already_existed: true,
            ewaybill_no: billDoc.eWayBillNo,
            message: `E-Way Bill ${billDoc.eWayBillNo} already generated for this bill. Reusing existing number (0 credits used).`,
            credits_remaining: undefined,
          });
        }
      }

      // 2. Resolve Credentials from Seller (or Profile)
      const creds = await resolveEwayCredentials({
        sellerId,
        credentialId,
        gstin: rawGstin || billDoc?.sellerGstin,
        gstin_username: rawUsername,
        password: rawPassword,
      });

      let gstin = creds.gstin;
      let gstin_username = creds.gstin_username;
      let password = creds.password;
      let fromPlace = creds.fromPlace || 'Delhi';
      let fromPincode = creds.fromPincode || '110006';
      let fromStateCode = Number(creds.fromStateCode) || 7;

      if (!gstin || !gstin_username) {
        return NextResponse.json(
          {
            error:
              'E-Way Bill credentials missing. Please provide your E-Way Bill Portal API Username and GSTIN, or select a saved profile.',
          },
          { status: 400 }
        );
      }

      // 3. Construct or Normalize Payload (handles ALL uploaded/pasted NIC E-Way types: O/I, INV/BOE/CHL, 1..4)
      let payload = body.payload ? normalizeSingleEwayJsonEntry(body.payload) : null;
      if (payload) {
        payload.userGstin = gstin;
        if (payload.supplyType === 'O' && (!payload.fromGstin || payload.fromGstin === 'URP')) {
          payload.fromGstin = gstin;
        }
        if (payload.supplyType === 'I' && (!payload.toGstin || payload.toGstin === 'URP')) {
          payload.toGstin = gstin;
        }
        // Auto-resolve From/To Pincodes from address whenever missing or left at generic default while address specifies another area/PIN
        if (payload.fromStateCode !== 99 && (!payload.fromPincode || Number(payload.fromPincode) === 110006)) {
          const fromAddrStr = `${payload.fromAddr1 || ''} ${payload.fromAddr2 || ''} ${payload.fromPlace || ''}`.trim();
          if (fromAddrStr && !/sadar\s+bazar|chandni\s+chowk|110006/i.test(fromAddrStr)) {
            const resolvedFrom = await resolvePincodeFromAddressAsync(fromAddrStr, String(payload.fromPincode || fromPincode || '110006'));
            if (resolvedFrom.pincode) payload.fromPincode = Number(resolvedFrom.pincode) || payload.fromPincode;
          }
        }
        if (payload.toStateCode !== 99 && (!payload.toPincode || Number(payload.toPincode) === 110006)) {
          const toAddrStr = `${payload.toAddr1 || ''} ${payload.toAddr2 || ''} ${payload.toPlace || ''}`.trim();
          if (toAddrStr && !/sadar\s+bazar|chandni\s+chowk|110006/i.test(toAddrStr)) {
            const resolvedTo = await resolvePincodeFromAddressAsync(toAddrStr, String(payload.toPincode || '110006'));
            if (resolvedTo.pincode) payload.toPincode = Number(resolvedTo.pincode) || payload.toPincode;
            if (resolvedTo.entry?.state) {
              const stCode = Number(getStateCode(resolvedTo.entry.stateCode || resolvedTo.entry.state) || 0);
              if (stCode > 0 && (!eHasExplicitToState(body.payload) || payload.toStateCode === 7)) {
                payload.toStateCode = stCode;
                payload.actualToStateCode = stCode;
                payload.actToStateCode = stCode;
              }
            }
          }
        }
        if (!payload.vehicleNo && customVehicle) {
          payload.vehicleNo = sanitizeVehicleNumber(customVehicle);
        }
        if (transDistance && (!payload.transDistance || Number(payload.transDistance) <= 0)) {
          payload.transDistance = Number(transDistance) || 0;
        }
        if (!payload.transDistance || Number(payload.transDistance) <= 0) {
          const { calculatePinToPinDistance } = await import('@/lib/pincodeDistanceAgent');
          const calcDist = await calculatePinToPinDistance({
            fromPincode: payload.fromPincode || fromPincode,
            toPincode: payload.toPincode || '110006',
          });
          payload.transDistance = calcDist.distanceKm || 50;
        }
      }
      if (!payload && billDoc) {
        const docNo = String(billDoc.billNumber || billDoc.receipt || 'INV-001').replace(/[^a-zA-Z0-9\-_/]/g, '').slice(0, 16);
        const todayDate = new Date();
        const formattedDate = `${String(todayDate.getDate()).padStart(2, '0')}/${String(todayDate.getMonth() + 1).padStart(2, '0')}/${todayDate.getFullYear()}`;

        const sellerStateCodeNum = Number(billDoc.sellerStateCode || fromStateCode || 7);
        const buyerStateCodeNum = Number(billDoc.consigneeStateCode || billDoc.buyerStateCode || getStateCode(billDoc.consigneeState || billDoc.buyerState || '07') || 7);

        const isIntraState = sellerStateCodeNum === buyerStateCodeNum;
        const taxableVal = Number(billDoc.taxableValue || 0);
        const cgstVal = isIntraState ? Number(billDoc.cgstAmount || 0) : 0;
        const sgstVal = isIntraState ? Number(billDoc.sgstAmount || 0) : 0;
        const igstVal = !isIntraState ? Number(billDoc.igstAmount || 0) : 0;
        const totalInvVal = Number(billDoc.totalAmount || (taxableVal + cgstVal + sgstVal + igstVal));

        const vehicleToUse = sanitizeVehicleNumber(customVehicle || billDoc.vehicleNumber || 'DL01AB1234');

        const itemsList = Array.isArray(billDoc.items) && billDoc.items.length > 0
          ? billDoc.items.map((it: any) => ({
              productName: it.description || 'Commercial Goods',
              productDesc: it.description || 'Commercial Goods',
              hsnCode: Number(String(it.hsnCode || billDoc.hsnCode || '9997').replace(/\D/g, '')) || 9997,
              quantity: Number(it.quantity || billDoc.quantityPcs || 1),
              qtyUnit: normalizeNicUqcUnit(it.unit || billDoc.billingUnit, it.ewayUnit || billDoc.ewayUnit),
              taxableAmount: Number(it.amount || taxableVal),
              cgstRate: isIntraState ? Number(billDoc.cgst || 9) : 0,
              sgstRate: isIntraState ? Number(billDoc.sgst || 9) : 0,
              igstRate: !isIntraState ? Number(billDoc.igst || 18) : 0,
              cessRate: 0,
            }))
          : [
              {
                productName: billDoc.commodity || 'Commercial Cargo',
                productDesc: billDoc.commodity || 'Commercial Cargo',
                hsnCode: Number(String(billDoc.hsnCode || '9997').replace(/\D/g, '')) || 9997,
                quantity: Number(billDoc.quantityPcs || billDoc.totalCartons || 1),
                qtyUnit: normalizeNicUqcUnit(billDoc.billingUnit, billDoc.ewayUnit),
                taxableAmount: taxableVal,
                cgstRate: isIntraState ? Number(billDoc.cgst || 9) : 0,
                sgstRate: isIntraState ? Number(billDoc.sgst || 9) : 0,
                igstRate: !isIntraState ? Number(billDoc.igst || 18) : 0,
                cessRate: 0,
              },
            ];

        // Format Origin & Destination Pincode accurately from full addresses (local dictionary + India Post fallback) & compute Pin-to-Pin Distance
        const rawSellerPinClean = String(billDoc.sellerPincode || '').replace(/\D/g, '').slice(0, 6);
        const resolvedSellerPin =
          rawSellerPinClean.length === 6
            ? rawSellerPinClean
            : (await resolvePincodeFromAddressAsync(String(billDoc.sellerAddress || billDoc.sellerCity || ''), String(fromPincode || '110006'))).pincode;
        const fromPinNum = Number(resolvedSellerPin) || 110006;

        const rawDestPinClean = String(
          billDoc.deliveryPincode || billDoc.consigneePincode || ''
        )
          .replace(/\D/g, '')
          .slice(0, 6);
        const rawBuyerPinClean = String(
          billDoc.purchaserPincode || billDoc.buyerPincode || ''
        )
          .replace(/\D/g, '')
          .slice(0, 6);
        const deliveryAddrOnly = String(billDoc.deliveryAddress || '').trim();
        const consigneeAddrOnly = String(billDoc.consigneeAddress || '').trim();
        const fallbackDestAddr = [
          billDoc.purchaserAddress,
          billDoc.buyerAddress,
          billDoc.destination,
          billDoc.consigneeState || billDoc.purchaserState || billDoc.buyerState,
        ]
          .filter(Boolean)
          .join(', ');

        let resolvedDestPinObj: { pincode: string; entry: any } = { pincode: '', entry: null };
        if (rawDestPinClean.length === 6) {
          resolvedDestPinObj = { pincode: rawDestPinClean, entry: null };
        } else if (deliveryAddrOnly) {
          resolvedDestPinObj = await resolvePincodeFromAddressAsync(deliveryAddrOnly, '');
        }
        if (!resolvedDestPinObj.pincode && consigneeAddrOnly) {
          resolvedDestPinObj = await resolvePincodeFromAddressAsync(consigneeAddrOnly, '');
        }
        if (!resolvedDestPinObj.pincode && rawBuyerPinClean.length === 6) {
          resolvedDestPinObj = { pincode: rawBuyerPinClean, entry: null };
        }
        if (!resolvedDestPinObj.pincode) {
          resolvedDestPinObj = await resolvePincodeFromAddressAsync(fallbackDestAddr, '110006');
        }
        const toPincodeRaw = resolvedDestPinObj.pincode || '110006';
        let resolvedDistance = Number(transDistance || billDoc.distance || 0);
        if (!resolvedDistance || resolvedDistance <= 0) {
          const { calculatePinToPinDistance } = await import('@/lib/pincodeDistanceAgent');
          const distInfo = await calculatePinToPinDistance({
            fromPincode: String(fromPinNum),
            toPincode: toPincodeRaw,
          });
          resolvedDistance = distInfo.distanceKm || 50;
        }

        payload = {
          supplyType: 'O', // Outward
          subSupplyType: 1, // Supply
          docType: 'INV', // Invoice
          docNo,
          docDate: formattedDate,
          fromGstin: gstin,
          fromTrdName: billDoc.sellerName || 'Consignor Company',
          fromAddr1: billDoc.sellerAddress || 'Warehouse Address',
          fromPlace: billDoc.sellerCity || fromPlace,
          fromPincode: fromPinNum,
          fromStateCode: sellerStateCodeNum,
          actFromStateCode: sellerStateCodeNum,
          toGstin: (billDoc.consigneeGstin || billDoc.buyerGstin || 'URP').toUpperCase(),
          toTrdName: billDoc.consigneeName || billDoc.buyerName || billDoc.party || 'Consignee Party',
          toAddr1: billDoc.deliveryAddress || billDoc.consigneeAddress || billDoc.buyerAddress || 'Destination Address',
          toPlace: billDoc.destination || billDoc.consigneeState || 'Delhi',
          toPincode: Number(toPincodeRaw) || 110001,
          toStateCode: buyerStateCodeNum,
          actToStateCode: buyerStateCodeNum,
          transactionType: 1, // Regular
          transDistance: resolvedDistance,
          totalValue: taxableVal,
          cgstValue: cgstVal,
          sgstValue: sgstVal,
          igstValue: igstVal,
          totInvValue: totalInvVal,
          vehicleNo: vehicleToUse,
          vehicleType: 'R',
          transMode: vehicleToUse ? '1' : undefined,
          itemList: itemsList,
        };
      }

      if (!payload) {
        return NextResponse.json({ error: 'E-Way Bill payload is missing.' }, { status: 400 });
      }

      // 3b. Pre-validate NIC Jan 1, 2025 180-day base document rule BEFORE calling external API!
      const generatePolicy = evaluateEwayGeneratePolicy(payload.docDate || billDoc?.billDate || billDoc?.date, new Date());
      if (!test_mode && !generatePolicy.allowed) {
        return NextResponse.json(
          {
            success: false,
            blockedByPolicy: true,
            error: generatePolicy.reason,
            policy: generatePolicy,
          },
          { status: 400 }
        );
      }

      // 4. Generate on NIC Network via gstinapi.in
      const genResult = await generateEwayBill({
        gstin,
        gstin_username,
        password,
        payload,
        test_mode: Boolean(test_mode),
      });

      if (!genResult.success) {
        return NextResponse.json(
          {
            success: false,
            error: genResult.error || 'Failed to generate E-Way Bill',
            validationErrors: genResult.validationErrors,
          },
          { status: 400 }
        );
      }

      // 5. Update or Create Bill Document in Database (Save ALL E-Way Bill data in DB)
      let targetBill = billDoc;
      if (!targetBill && payload?.docNo) {
        targetBill = await Bill.findOne({
          $or: [{ billNumber: payload.docNo }, { receipt: payload.docNo }],
        });
      }

      if (!targetBill && genResult.ewaybill_no) {
        // Create valid Bill entry in DB so ALL generated E-Way bills (live or test) are saved cleanly
        const desiredBillNo = String(payload?.docNo || genResult.doc_no || `EWB-${genResult.ewaybill_no}`).trim();
        const conflict = await Bill.findOne({ billNumber: desiredBillNo }).select('_id').lean().catch(() => null);
        const safeBillNumber = test_mode
          ? `${desiredBillNo}-TEST-${String(genResult.ewaybill_no).slice(-4)}`
          : conflict
          ? `${desiredBillNo}-${String(genResult.ewaybill_no).slice(-5)}`
          : desiredBillNo;

        targetBill = new Bill({
          billNumber: safeBillNumber,
          receipt: String(payload?.docNo || genResult.doc_no || `EWB-${genResult.ewaybill_no}`).trim(),
          hsnCode: String(payload?.mainHsnCode || payload?.itemList?.[0]?.hsnCode || '9997'),
          igst: Number(payload?.itemList?.[0]?.igstRate ?? 18),
          sellerName: payload?.fromTrdName || (creds as any).sellerName || (creds as any).fromTrdName || 'NORDEX INTERNATIONAL',
          sellerGstin: payload?.fromGstin || creds.gstin || '',
          sellerAddress: payload?.fromAddr1 || '',
          sellerPincode: String(payload?.fromPincode || 110006),
          sellerCity: payload?.fromPlace || 'Delhi',
          sellerStateCode: String(payload?.fromStateCode || '07'),
          customerName: payload?.toTrdName || 'Consignee',
          customerGst: payload?.toGstin || 'URP',
          consigneeName: payload?.toTrdName || 'Consignee',
          consigneeGstin: payload?.toGstin || 'URP',
          consigneeAddress: payload?.toAddr1 || '',
          destination: payload?.toPlace || payload?.toAddr1 || 'Delhi',
          taxableValue: Number(payload?.totalValue || 0),
          cgstAmount: Number(payload?.cgstValue || 0),
          sgstAmount: Number(payload?.sgstValue || 0),
          igstAmount: Number(payload?.igstValue || 0),
          totalAmount: Number(payload?.totInvValue || 0),
          distance: Number(payload?.transDistance || 50),
          vehicleNumber: payload?.vehicleNo || '',
          isDispatched: false,
          dispatchStatus: 'Pending Dispatch',
        });
      }

      let savedPdfBase64 = '';
      if (targetBill && genResult.ewaybill_no) {
        targetBill.eWayBillNo = genResult.ewaybill_no;
        if (genResult.ewaybill_date) targetBill.eWayBillDate = genResult.ewaybill_date;
        if (genResult.valid_upto) targetBill.eWayBillValidUpto = genResult.valid_upto;
        targetBill.eWayBillStatus = 'ACTIVE';
        if (payload?.transDistance) targetBill.distance = Number(payload.transDistance);
        if (payload?.vehicleNo && !targetBill.vehicleNumber) {
          targetBill.vehicleNumber = payload.vehicleNo;
        }
        targetBill.lastModifiedBy = authUser.username;
        targetBill.lastModifiedByRole = authUser.role;
        targetBill.eWayBillDetails = {
          ...genResult,
          payload,
        };

        // 1) Try official NIC PDF; 2) Always guarantee local NIC-compliant PDF fallback so download NEVER fails!
        try {
          const pdfFetch = await fetchEwayBillPdf({
            gstin,
            gstin_username,
            password,
            ewaybill_no: genResult.ewaybill_no,
            test_mode: Boolean(test_mode),
          });
          if (pdfFetch.success && pdfFetch.pdf_base64) {
            savedPdfBase64 = pdfFetch.pdf_base64;
          }
        } catch {
          // fallback below
        }

        if (!savedPdfBase64) {
          try {
            const doc = generateEWayBillPDF(targetBill.toObject(), false);
            const dataUri = doc.output('datauristring');
            savedPdfBase64 = dataUri.split(',')[1] || '';
          } catch {
            // quiet fallback
          }
        }

        if (savedPdfBase64) {
          targetBill.eWayBillPdfBase64 = savedPdfBase64;
        }

        // Auto-cancellation agent is permanently removed. Never auto-schedule cancellation.
        // Only an authorized human may cancel manually within 24 hours of generation (GST Rule 138(9)).
        targetBill.autoCancelScheduledAt = undefined;
        targetBill.autoCancelExecuted = false;
        targetBill.autoCancelRemarks = 'Manual human cancellation only (GST Rule 138(9): within 24 hours of generation)';

        await targetBill.save();

        await recordEditLog(req, {
          action: 'UPDATE',
          entityType: 'Bill',
          entityId: String(targetBill._id),
          description: `Generated ${test_mode ? 'TEST ' : ''}E-Way Bill ${genResult.ewaybill_no} (Doc: ${payload?.docNo})`,
          details: {
            ewaybill_no: genResult.ewaybill_no,
            billNumber: targetBill.billNumber,
            test_mode: genResult.test_mode,
            credits_remaining: genResult.credits_remaining,
          },
        });
      }

      return NextResponse.json({
        success: true,
        ewaybill_no: genResult.ewaybill_no,
        ewaybill_date: genResult.ewaybill_date,
        valid_upto: genResult.valid_upto,
        doc_no: genResult.doc_no,
        distance_km: genResult.distance_km,
        already_existed: genResult.already_existed,
        credits_remaining: genResult.credits_remaining,
        test_mode: genResult.test_mode,
        savedToDb: Boolean(targetBill?._id),
        savedBillId: targetBill?._id ? String(targetBill._id) : undefined,
        pdf_base64: savedPdfBase64 || undefined,
        message: genResult.message || `E-Way Bill ${genResult.ewaybill_no} generated & saved successfully!`,
      });
    }

    // ----------------------------------------------------
    // Action 4: Delete Credential Profile
    // ----------------------------------------------------
    if (action === 'delete_credential') {
      const { id } = body;
      if (!id) return NextResponse.json({ error: 'Credential ID is required' }, { status: 400 });
      await EwayCredential.findByIdAndDelete(id);
      return NextResponse.json({ success: true, message: 'Profile deleted successfully.' });
    }

    // ----------------------------------------------------
    // Action 5: Update Vehicle Number (Part-B)
    // ----------------------------------------------------
    if (action === 'update_vehicle') {
      const {
        sellerId,
        credentialId,
        gstin: rawGstin,
        gstin_username: rawUsername,
        password: rawPassword,
        ewaybill_no,
        vehicle_no,
        from_place,
        from_state,
        reason_code,
        trans_mode,
        trans_doc_no,
        trans_doc_date,
        remarks,
        test_mode,
      } = body;

      const creds = await resolveEwayCredentials({
        sellerId,
        credentialId,
        gstin: rawGstin,
        gstin_username: rawUsername,
        password: rawPassword,
        fromPlace: from_place,
        fromStateCode: from_state,
      });

      const updateResult = await updateEwayBillVehicle({
        gstin: creds.gstin,
        gstin_username: creds.gstin_username,
        password: creds.password,
        ewaybill_no,
        vehicle_no,
        from_place: from_place || creds.fromPlace || 'Delhi',
        from_state: from_state || Number(creds.fromStateCode) || 7,
        reason_code: reason_code || '2',
        trans_mode: String(trans_mode || '1'),
        trans_doc_no,
        trans_doc_date,
        remarks,
        test_mode: Boolean(test_mode),
      });

      if (!updateResult.success) {
        return NextResponse.json({ success: false, error: updateResult.error }, { status: 400 });
      }

      // If tied to a Bill document, update bill vehicle & record in history
      if (ewaybill_no) {
        const cleanVeh = sanitizeVehicleNumber(vehicle_no);
        await Bill.updateMany(
          { eWayBillNo: ewaybill_no },
          {
            $set: { vehicleNumber: cleanVeh },
            $push: {
              vehicleHistory: {
                vehicleNo: cleanVeh,
                fromPlace: from_place || creds.fromPlace || 'Delhi',
                fromState: Number(from_state || creds.fromStateCode || 7),
                reasonCode: String(reason_code || '2'),
                transMode: String(trans_mode || '1'),
                updatedAt: new Date(),
              },
            },
          }
        );
      }

      return NextResponse.json(updateResult);
    }

    // ----------------------------------------------------
    // Action 6: Cancel E-Way Bill (Human-Only, Pre-Validated GST Rule 138(9))
    // ----------------------------------------------------
    if (action === 'cancel') {
      if (!isHumanEwayOperator(authUser)) {
        return NextResponse.json(
          {
            success: false,
            error: 'Agent cancellation is disabled. Only an authenticated human operator can cancel an E-Way Bill.',
          },
          { status: 403 }
        );
      }

      const {
        billId,
        sellerId,
        credentialId,
        gstin: rawGstin,
        gstin_username: rawUsername,
        password: rawPassword,
        ewaybill_no,
        cancel_reason_code,
        cancel_remarks,
        test_mode,
      } = body;

      const cleanEwbNo = String(ewaybill_no || '').trim();
      if (!cleanEwbNo) {
        return NextResponse.json({ success: false, error: 'E-Way Bill Number is required for cancellation.' }, { status: 400 });
      }

      // Check stored generation timestamp & GST Rule 138(9) BEFORE calling external API!
      let targetBillForPolicy: any = null;
      if (billId) {
        targetBillForPolicy = await Bill.findById(billId).lean();
      }
      if (!targetBillForPolicy && cleanEwbNo) {
        targetBillForPolicy = await Bill.findOne({ eWayBillNo: cleanEwbNo }).lean();
      }

      const cancelPolicy = evaluateEwayCancelPolicy(targetBillForPolicy, new Date());
      const shouldBlockByPolicy =
        !cancelPolicy.allowed && !(Boolean(test_mode) && cancelPolicy.status === 'NOT_FOUND');
      if (shouldBlockByPolicy) {
        return NextResponse.json(
          {
            success: false,
            blockedByPolicy: true,
            error: cancelPolicy.reason,
            policy: cancelPolicy,
          },
          { status: 400 }
        );
      }

      const creds = await resolveEwayCredentials({
        sellerId,
        credentialId,
        gstin: rawGstin,
        gstin_username: rawUsername,
        password: rawPassword,
      });

      const cancelResult = await cancelEwayBill({
        gstin: creds.gstin,
        gstin_username: creds.gstin_username,
        password: creds.password,
        ewaybill_no: cleanEwbNo,
        cancel_reason_code: cancel_reason_code || 2,
        cancel_remarks: cancel_remarks || 'Order cancelled by customer',
        test_mode: Boolean(test_mode),
      });

      if (!cancelResult.success) {
        return NextResponse.json({ success: false, error: cancelResult.error, policy: cancelPolicy }, { status: 400 });
      }

      // Flag cancelled E-Way Bill in bills collection (skip mutating live bill during test_mode)
      if (!test_mode) {
        const cancelFilter = targetBillForPolicy?._id
          ? { $or: [{ _id: targetBillForPolicy._id }, { eWayBillNo: cleanEwbNo }] }
          : { eWayBillNo: cleanEwbNo };
        await Bill.updateMany(cancelFilter, {
          $unset: { autoCancelScheduledAt: '', autoExtendScheduledAt: '' },
          $set: {
            eWayBillStatus: 'CANCELLED',
            eWayBillCancelDate: cancelResult.cancel_date || new Date().toISOString(),
            isCancelled: true,
            cancelledAt: new Date(),
            cancelReason: cancel_remarks || 'Cancelled manually by human operator',
            autoCancelExecuted: false,
            autoExtendExecuted: false,
            lastModifiedBy: authUser.username,
            lastModifiedByRole: authUser.role,
          },
        });
        await recordEditLog(req, {
          action: 'UPDATE',
          entityType: 'Bill',
          entityId: String(targetBillForPolicy?._id || cleanEwbNo),
          description: `Manually cancelled E-Way Bill ${cleanEwbNo} (within 24h GST Rule 138(9) window)`,
          details: {
            ewaybill_no: cleanEwbNo,
            cancel_reason_code: cancel_reason_code || 2,
            cancel_remarks: cancel_remarks || '',
            generatedAt: cancelPolicy.generatedAt,
            deadlineAt: cancelPolicy.deadlineAt,
          },
        });
      }

      return NextResponse.json({ ...cancelResult, policy: cancelPolicy });
    }

    // ----------------------------------------------------
    // Action 7: Update Transporter ID
    // ----------------------------------------------------
    if (action === 'update_transporter') {
      const {
        sellerId,
        credentialId,
        gstin: rawGstin,
        gstin_username: rawUsername,
        password: rawPassword,
        ewaybill_no,
        transporter_id,
        test_mode,
      } = body;

      const creds = await resolveEwayCredentials({
        sellerId,
        credentialId,
        gstin: rawGstin,
        gstin_username: rawUsername,
        password: rawPassword,
      });

      const transResult = await updateEwayBillTransporter({
        gstin: creds.gstin,
        gstin_username: creds.gstin_username,
        password: creds.password,
        ewaybill_no,
        transporter_id,
        test_mode: Boolean(test_mode),
      });

      if (!transResult.success) {
        return NextResponse.json({ success: false, error: transResult.error }, { status: 400 });
      }

      return NextResponse.json(transResult);
    }

    // ----------------------------------------------------
    // Action 8: Extend Validity Period (Human-Only, Pre-Validated GST Rule 138(10))
    // ----------------------------------------------------
    if (action === 'extend_validity') {
      if (!isHumanEwayOperator(authUser)) {
        return NextResponse.json(
          {
            success: false,
            error: 'Only an authenticated human operator can manually extend an E-Way Bill.',
          },
          { status: 403 }
        );
      }

      const {
        billId,
        sellerId,
        credentialId,
        gstin: rawGstin,
        gstin_username: rawUsername,
        password: rawPassword,
        ewaybill_no,
        from_place,
        from_state,
        from_pincode,
        remaining_distance,
        extension_reason_code,
        extension_remark,
        consignment_status,
        vehicle_no,
        transit_type,
        test_mode,
      } = body;

      const cleanEwbNo = String(ewaybill_no || '').trim();
      if (!cleanEwbNo) {
        return NextResponse.json({ success: false, error: 'E-Way Bill Number is required to extend validity.' }, { status: 400 });
      }

      // Check stored expiry timestamp & GST Rule 138(10) BEFORE calling external API!
      let targetBillForPolicy: any = null;
      if (billId) {
        targetBillForPolicy = await Bill.findById(billId).lean();
      }
      if (!targetBillForPolicy && cleanEwbNo) {
        targetBillForPolicy = await Bill.findOne({ eWayBillNo: cleanEwbNo }).lean();
      }

      const extendPolicy = evaluateEwayExtendPolicy(targetBillForPolicy, new Date());
      const shouldBlockByPolicy =
        !extendPolicy.allowed && !(Boolean(test_mode) && extendPolicy.status === 'NOT_FOUND');
      if (shouldBlockByPolicy) {
        return NextResponse.json(
          {
            success: false,
            blockedByPolicy: true,
            error: extendPolicy.reason,
            policy: extendPolicy,
          },
          { status: 400 }
        );
      }

      const creds = await resolveEwayCredentials({
        sellerId,
        credentialId,
        gstin: rawGstin,
        gstin_username: rawUsername,
        password: rawPassword,
      });

      const extendResult = await extendEwayBillValidity({
        gstin: creds.gstin,
        gstin_username: creds.gstin_username,
        password: creds.password,
        ewaybill_no: cleanEwbNo,
        from_place: from_place || creds.fromPlace || 'Delhi',
        from_state: from_state || Number(creds.fromStateCode) || 7,
        from_pincode: from_pincode || creds.fromPincode || '110006',
        remaining_distance: Number(remaining_distance) || 100,
        extension_reason_code: Number(extension_reason_code) || 4,
        extension_remark: extension_remark || 'Extended validity due to transit progress',
        consignment_status: consignment_status || 'M',
        vehicle_no: vehicle_no || 'DL01AB1234',
        transit_type: transit_type || 'R',
        test_mode: Boolean(test_mode),
      });

      if (!extendResult.success) {
        return NextResponse.json({ success: false, error: extendResult.error, policy: extendPolicy }, { status: 400 });
      }

      if (!test_mode && extendResult.valid_upto) {
        await Bill.updateMany(
          { eWayBillNo: cleanEwbNo },
          {
            $unset: { autoExtendScheduledAt: '' },
            $set: {
              eWayBillValidUpto: extendResult.valid_upto,
              autoExtendExecuted: false,
              lastModifiedBy: authUser.username,
              lastModifiedByRole: authUser.role,
            },
          }
        );
        await recordEditLog(req, {
          action: 'UPDATE',
          entityType: 'Bill',
          entityId: String(targetBillForPolicy?._id || cleanEwbNo),
          description: `Manually extended E-Way Bill ${cleanEwbNo} validity to ${extendResult.valid_upto}`,
          details: {
            ewaybill_no: cleanEwbNo,
            valid_upto: extendResult.valid_upto,
            remaining_distance: Number(remaining_distance) || 100,
          },
        });
      }

      return NextResponse.json({ ...extendResult, policy: extendPolicy });
    }

    // ----------------------------------------------------
    // Action 9: Explicitly Disable Auto-Cancel (Keep E-Way Active)
    // ----------------------------------------------------
    if (action === 'disable_auto_cancel' || action === 'keep_active') {
      const { billId, ewaybill_no } = body;
      const filter: any = billId ? { _id: billId } : ewaybill_no ? { eWayBillNo: ewaybill_no } : null;
      if (!filter) {
        return NextResponse.json({ error: 'billId or ewaybill_no required' }, { status: 400 });
      }
      await Bill.updateMany(filter, {
        $unset: { autoCancelScheduledAt: '' },
        $set: {
          autoCancelExecuted: false,
          autoCancelRemarks: 'Explicitly retained active by operator (auto-cancel disabled)',
          lastModifiedBy: authUser.username,
          lastModifiedByRole: authUser.role,
        },
      });
      return NextResponse.json({
        success: true,
        message: 'Default 20-hour auto-cancel disabled for this E-Way Bill — it will remain active.',
      });
    }

    return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 });
  } catch (error: any) {
    console.error('E-Way Bill error:', error);
    return NextResponse.json({ error: error?.message || 'E-Way bill request failed' }, { status: 500 });
  }
}
