import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { getAuthenticatedUser, isClearanceUserAuthenticated } from '@/lib/auth';
import ClearanceTemplate from '@/models/ClearanceTemplate';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import {
  BUILTIN_CLEARANCE_PRESETS,
  generateClearanceWorkbookBuffer,
  IClearanceDocInput,
} from '@/lib/clearanceDocGenerator';
import {
  loadClearancePartyPresets,
  lookupCustomsRenameSuggestion,
  lookupPackingExpansionAndImage,
  resolveRowCostTag,
} from '@/lib/costTagLookup';
import { parseMetricNumber } from '@/lib/metricUtils';
import { parseAndEnrichUnstructuredClearanceInputs } from '@/lib/clearanceUnstructuredParser';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  if (!isClearanceUserAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized. Clearance User access required.' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const containerParam = searchParams.get('container')?.trim();
    const receiptSearch = searchParams.get('search')?.trim();

    if (containerParam) {
      const escaped = containerParam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`^${escaped}$`, 'i');
      const [cDoc, shList] = await Promise.all([
        Container.findOne({ $or: [{ container: regex }, { containerNumber: regex }] })
          .select('container containerNumber blNumber shippingLine vesselName loadingDate shippedFrom shippedTo eta')
          .lean() as Promise<any>,
        Shipment.find({ $or: [{ container: regex }, { containerNumber: regex }] })
          .select('receipt mainMarka subMarka english commodity quantity weight volume clearanceRiskPct bisRequired costTag costTagDetails partyProfileTag partyProfileDetails aiClearanceDetails')
          .sort({ receipt: 1 })
          .lean() as Promise<any[]>,
      ]);

      const items = shList.map((s, idx) => {
        const ctn = parseInt(String(s.quantity || '1'), 10) || 1;
        const gw = parseMetricNumber(s.weight) || ctn * 16;
        const nw = Number((gw * 0.91).toFixed(2));
        const cbm = parseMetricNumber(s.volume) || Number((ctn * 0.08).toFixed(3));
        const tags = resolveRowCostTag({
          receipt: s.receipt,
          commodity: s.english || s.commodity || '',
          existingCostTag: s.costTag,
          existingCostTagDetails: s.costTagDetails,
          existingPartyProfileTag: s.partyProfileTag,
          existingPartyProfileDetails: s.partyProfileDetails,
          hsnCode: s.aiClearanceDetails?.hsnCode,
        });
        const rawOrig = s.english || s.commodity || 'GENERAL MERCHANDISE';
        const mlSug = lookupCustomsRenameSuggestion(rawOrig);
        const expImg = lookupPackingExpansionAndImage(rawOrig);
        return {
          sno: idx + 1,
          receipt: s.receipt || '',
          mark: s.mainMarka || s.subMarka || '',
          originalDescription: rawOrig,
          description: rawOrig,
          chineseName: s.chinese || '',
          material: expImg.rule?.typicalMaterial || '',
          modelNo: expImg.rule?.subItems?.[0]?.modelNo || '',
          useFor: expImg.rule?.typicalUseFor || '',
          cargoType: s.type || 'normal',
          suggestedCustomsName: mlSug?.suggestedCustomsName || '',
          suggestedSplitParts: mlSug?.splitParts || [],
          suggestedSubItems: expImg.rule?.subItems || [],
          splitLabel: '',
          hsnCode: tags.costTagDetails?.hsnCode || mlSug?.hsnCode || s.aiClearanceDetails?.hsnCode || '',
          uqc: mlSug?.uqc || expImg.rule?.commonUnit || 'PCS',
          ctn,
          qtyPerCtn: expImg.rule?.subItems?.[0]?.qtyPerCtn || 1,
          qty: ctn,
          netWtKg: nw,
          grossWtKg: gw,
          cbm,
          unitPriceUsd: Number(expImg.rule?.medianUnitPriceUsd || 1.25),
          bisRNumber: mlSug?.bisRNumber || '',
          imageDataUrl: expImg.imageDataUrl || '',
          costTag: tags.costTag,
          costTagDetails: tags.costTagDetails,
          partyProfileTag: tags.partyProfileTag,
          partyProfileDetails: tags.partyProfileDetails,
        };
      });

      return NextResponse.json({
        success: true,
        container: cDoc || { container: containerParam },
        items,
      });
    }

    if (receiptSearch) {
      const escaped = receiptSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      const whDocs = await WarehouseReceipt.find({
        $or: [{ receipt: regex }, { mainMarka: regex }, { subMarka: regex }, { english: regex }, { commodity: regex }],
      })
        .select('receipt mainMarka subMarka english commodity quantity weight volume remainingQuantity status costTag costTagDetails partyProfileTag partyProfileDetails')
        .limit(40)
        .lean() as any[];

      const items = whDocs.map((w, idx) => {
        const ctn = Number(w.remainingQuantity || w.quantity || 1);
        const gw = parseMetricNumber(w.weight) || ctn * 16;
        const tags = resolveRowCostTag({
          receipt: w.receipt,
          commodity: w.english || w.commodity || '',
          existingCostTag: w.costTag,
          existingCostTagDetails: w.costTagDetails,
          existingPartyProfileTag: w.partyProfileTag,
          existingPartyProfileDetails: w.partyProfileDetails,
        });
        const rawOrig = w.english || w.commodity || 'GENERAL MERCHANDISE';
        const mlSug = lookupCustomsRenameSuggestion(rawOrig);
        const expImg = lookupPackingExpansionAndImage(rawOrig);
        return {
          sno: idx + 1,
          receipt: w.receipt,
          mark: w.mainMarka || w.subMarka || '',
          originalDescription: rawOrig,
          description: rawOrig,
          chineseName: w.chinese || '',
          material: expImg.rule?.typicalMaterial || '',
          modelNo: expImg.rule?.subItems?.[0]?.modelNo || '',
          useFor: expImg.rule?.typicalUseFor || '',
          cargoType: w.type || 'normal',
          suggestedCustomsName: mlSug?.suggestedCustomsName || '',
          suggestedSplitParts: mlSug?.splitParts || [],
          suggestedSubItems: expImg.rule?.subItems || [],
          splitLabel: '',
          hsnCode: tags.costTagDetails?.hsnCode || mlSug?.hsnCode || '',
          uqc: mlSug?.uqc || expImg.rule?.commonUnit || 'PCS',
          ctn,
          qtyPerCtn: expImg.rule?.subItems?.[0]?.qtyPerCtn || 1,
          qty: ctn,
          netWtKg: Number((gw * 0.91).toFixed(2)),
          grossWtKg: gw,
          cbm: parseMetricNumber(w.volume) || Number((ctn * 0.08).toFixed(3)),
          unitPriceUsd: Number(expImg.rule?.medianUnitPriceUsd || 1.25),
          bisRNumber: mlSug?.bisRNumber || '',
          imageDataUrl: expImg.imageDataUrl || '',
          costTag: tags.costTag,
          costTagDetails: tags.costTagDetails,
          partyProfileTag: tags.partyProfileTag,
          partyProfileDetails: tags.partyProfileDetails,
        };
      });

      return NextResponse.json({ success: true, items });
    }

    const [savedTemplates, recentContainers] = await Promise.all([
      ClearanceTemplate.find({}).sort({ updatedAt: -1 }).lean(),
      Container.find({})
        .sort({ loadingDate: -1, createdAt: -1 })
        .limit(40)
        .select('container containerNumber blNumber shippingLine vesselName loadingDate shipmentCount status')
        .lean(),
    ]);

    const partyPresets = loadClearancePartyPresets();

    return NextResponse.json({
      success: true,
      builtinPresets: BUILTIN_CLEARANCE_PRESETS,
      shipperOptions: partyPresets.shippers,
      consigneeOptions: partyPresets.consignees,
      portsOfDischarge: partyPresets.portsOfDischarge,
      finalDestinations: partyPresets.finalDestinations,
      savedTemplates,
      recentContainers,
    });
  } catch (err: any) {
    console.error('[Clearance GET Error]:', err);
    return NextResponse.json({ error: err?.message || 'Failed to load clearance workspace' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!isClearanceUserAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized. Clearance User access required.' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const user = getAuthenticatedUser(req);
    const contentType = req.headers.get('content-type') || '';

    // Multipart upload: Unstructured China Supplier PL/Images/PDF/Excel + Container # (ZERO Blocking)
    if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      const action = String(formData.get('action') || 'process_unstructured');
      if (action === 'process_unstructured') {
        const containerNoInput = String(formData.get('containerNo') || '').trim();
        const pastedText = String(formData.get('pastedText') || '');
        const uploadedFiles: Array<{ name: string; buffer: Buffer; mime: string }> = [];
        for (const entry of formData.getAll('files')) {
          if (entry && typeof (entry as any).arrayBuffer === 'function') {
            const f = entry as File;
            const ab = await f.arrayBuffer();
            uploadedFiles.push({
              name: f.name || 'upload.bin',
              buffer: Buffer.from(ab),
              mime: f.type || 'application/octet-stream',
            });
          }
        }
        const parsedRes = await parseAndEnrichUnstructuredClearanceInputs({
          files: uploadedFiles,
          pastedText,
          containerNo: containerNoInput,
        });
        return NextResponse.json({
          success: true,
          containerNo: containerNoInput,
          ...parsedRes,
        });
      }
    }

    const body = await req.json();
    const action = body?.action;

    if (action === 'save_template') {
      const key = String(body.templateKey || '').trim().toUpperCase() || `TPL_${Date.now()}`;
      const doc = await ClearanceTemplate.findOneAndUpdate(
        { templateKey: key },
        {
          $set: {
            templateKey: key,
            label: String(body.label || key).trim(),
            formatId: body.formatId || 'STANDARD_3SHEET_PL_CI',
            exporterText: String(body.exporterText || ''),
            consigneeText: String(body.consigneeText || ''),
            portOfDischarge: String(body.portOfDischarge || 'MUNDRA, INDIA'),
            finalDestination: String(body.finalDestination || 'KATHUWAS, RJ (CIF)'),
            paymentTerms: String(body.paymentTerms || 'AT SIGHT'),
            preCarriageBy: String(body.preCarriageBy || 'BY SEA'),
            currencyLabel: String(body.currencyLabel || 'IN $ (USD)'),
            stampTitle: String(body.stampTitle || 'AUTHORIZED EXPORT STAMP'),
            stampSubtitle: String(body.stampSubtitle || 'SIGNED & SEALED'),
            stampColorHex: String(body.stampColorHex || '#C81E1E'),
            createdBy: user.username,
          },
        },
        { upsert: true, new: true }
      ).lean();

      return NextResponse.json({ success: true, template: doc });
    }

    if (action === 'generate_xlsx') {
      const payload: IClearanceDocInput = {
        formatId: body.formatId || 'STANDARD_3SHEET_PL_CI',
        invoiceNo: String(body.invoiceNo || `USI-${Date.now().toString().slice(-6)}`),
        invoiceDate: String(body.invoiceDate || new Date().toISOString().slice(0, 10)),
        containerNo: String(body.containerNo || ''),
        blNo: String(body.blNo || ''),
        vessel: String(body.vessel || ''),
        exporterText: String(body.exporterText || BUILTIN_CLEARANCE_PRESETS[0].exporterText),
        consigneeText: String(body.consigneeText || BUILTIN_CLEARANCE_PRESETS[0].consigneeText),
        portOfDischarge: String(body.portOfDischarge || 'MUNDRA, INDIA'),
        finalDestination: String(body.finalDestination || 'KATHUWAS, RJ (CIF)'),
        paymentTerms: String(body.paymentTerms || 'AT SIGHT'),
        preCarriageBy: String(body.preCarriageBy || 'BY SEA'),
        currencyLabel: String(body.currencyLabel || 'IN $ (USD)'),
        exchangeRate: Number(body.exchangeRate || 95.9),
        autoStamp: body.autoStamp !== false,
        withImages: Boolean(body.withImages),
        includeReceiptMappingSheet: body.includeReceiptMappingSheet !== false,
        stampTitle: String(body.stampTitle || 'AUTHORIZED EXPORT STAMP'),
        stampSubtitle: String(body.stampSubtitle || 'SIGNED & SEALED'),
        stampColorHex: String(body.stampColorHex || '#C81E1E'),
        items: Array.isArray(body.items) ? body.items : [],
      };

      if (payload.items.length === 0) {
        return NextResponse.json({ error: 'At least 1 item is required to generate Packing List & Invoice.' }, { status: 400 });
      }

      const buf = await generateClearanceWorkbookBuffer(payload);
      const safeInv = payload.invoiceNo.replace(/[^a-zA-Z0-9._-]/g, '_');
      const imgSuffix = payload.withImages ? '_WITH_IMAGE' : '_NORMAL';
      return new NextResponse(buf as any, {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="PL_CI_${safeInv}${imgSuffix}.xlsx"`,
        },
      });
    }

    return NextResponse.json({ error: 'Unsupported clearance action' }, { status: 400 });
  } catch (err: any) {
    console.error('[Clearance POST Error]:', err);
    return NextResponse.json({ error: err?.message || 'Failed clearance operation' }, { status: 500 });
  }
}
