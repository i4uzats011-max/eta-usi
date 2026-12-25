import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import { isSuperAdminAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import { recordEditLog } from '@/lib/auditLog';
import { detectCarrierWithGemini, ensureShippingLineExists } from '@/lib/carrierDetector';
import { computeContainerStatus } from '@/lib/containerStatus';
import { buildStatusAuditRemark } from '@/lib/etaAuditAndLock';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Forbidden: Read-only employee accounts cannot modify containers' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { container, actualContainerNo, shippingLine, loadingDate, blNumber } = body;

    if (body.action === 'demap') {
      const targetAlias = (container || '').trim();
      if (!targetAlias) {
        return NextResponse.json({ error: 'Container alias is required to de-map actual container' }, { status: 400 });
      }

      const user = getAuthenticatedUser(req);
      const modifiedBy = user?.username || 'admin';
      const modifiedByRole = user?.role || 'admin';
      const prevDemapCont: any = await Container.findOne({ container: targetAlias }).select('status').lean();
      const demapStatusRemark = buildStatusAuditRemark({
        prevStatus: prevDemapCont?.status || '',
        newStatus: 'Pending',
        changedBy: modifiedBy,
        changedByRole: modifiedByRole,
        through: 'Container Demap API',
      });

      const demapShipOp: any = {
        $set: {
          containerNumber: '',
          status: 'Pending',
        },
      };
      if (demapStatusRemark) demapShipOp.$push = { containerRemarks: demapStatusRemark };

      await Shipment.updateMany({ container: targetAlias }, demapShipOp);

      const demapContOp: any = {
        $set: {
          containerNumber: '',
          allottedActualAt: null,
          planStatus: 'Planning',
          status: 'Pending',
          isFinalized: false,
        },
      };
      if (demapStatusRemark) demapContOp.$push = { remarks: demapStatusRemark };

      const updatedContainer = await Container.findOneAndUpdate(
        { container: targetAlias },
        demapContOp,
        { new: true }
      );

      return NextResponse.json({
        success: true,
        message: `Successfully de-mapped actual container from '${targetAlias}'. The container is now unallotted.`,
        container: updatedContainer,
      });
    }

    if (!container || !actualContainerNo || !shippingLine) {
      return NextResponse.json(
        { error: 'Missing required parameters: container, actualContainerNo, and shippingLine are required' },
        { status: 400 }
      );
    }

    await connectToDatabase();

    let cleanLoadingDate = (loadingDate || '').trim();
    const existingContainer: any = await Container.findOne({ container: container.trim() }).lean();
    if (!cleanLoadingDate && (existingContainer?.loadingDate || existingContainer?.startDate)) {
      cleanLoadingDate = existingContainer.loadingDate || existingContainer.startDate;
    }

    // API tracking is permanently stopped - No API queries or automatic date changes
    const now = new Date();
    const user = getAuthenticatedUser(req);
    const modifiedBy = user?.username || 'admin';
    const modifiedByRole = user?.role || 'admin';

    let finalShippingLine = shippingLine.trim();
    if (actualContainerNo) {
      try {
        const detected = await detectCarrierWithGemini(actualContainerNo.trim(), finalShippingLine);
        if (detected.canonicalCode && (finalShippingLine === 'MSC' || !finalShippingLine)) {
          finalShippingLine = detected.canonicalCode;
        }
        await ensureShippingLineExists(detected);
      } catch {}
    }

    const computedStatus = computeContainerStatus({
      container: container.trim(),
      containerNumber: actualContainerNo.trim(),
      isDelivered: existingContainer?.isDelivered,
      deliveryDate: existingContainer?.deliveryDate,
      status: existingContainer?.status,
      destinationDate: existingContainer?.destinationDate,
      eta: existingContainer?.eta,
      rawEta: existingContainer?.rawEta,
      portDate: existingContainer?.portDate,
      shippedTo: existingContainer?.shippedTo,
      remarks: existingContainer?.remarks,
    }).status;

    const updateFields: Record<string, any> = {
      containerNumber: actualContainerNo.trim(),
      shippingLine: finalShippingLine,
      status: computedStatus,
      lastModifiedBy: modifiedBy,
      lastModifiedByRole: modifiedByRole,
    };

    if (blNumber !== undefined) {
      updateFields.blNumber = String(blNumber || '').trim().toUpperCase();
    }

    if (cleanLoadingDate) {
      updateFields.loadingDate = cleanLoadingDate;
      updateFields.startDate = cleanLoadingDate;
    }

    const mapStatusRemark = buildStatusAuditRemark({
      prevStatus: existingContainer?.status || '',
      newStatus: computedStatus,
      changedBy: modifiedBy,
      changedByRole: modifiedByRole,
      through: 'Container Mapping API',
      at: now,
      extraNote: `Actual Container: ${actualContainerNo.trim()}`,
    });

    // 2. Execute updateMany for all matching records with the target container alias
    const shipMapOp: any = { $set: updateFields };
    if (mapStatusRemark) shipMapOp.$push = { containerRemarks: mapStatusRemark };
    const updateResult = await Shipment.updateMany(
      { container: container.trim() },
      shipMapOp
    );

    if (updateResult.matchedCount === 0) {
      return NextResponse.json(
        { error: `No shipments found for container alias '${container}'` },
        { status: 404 }
      );
    }

    // 3. Update or insert into Container fleet collection
    const contMapOp: any = {
      $set: {
        container: container.trim(),
        ...updateFields,
        shipmentCount: updateResult.matchedCount,
        planStatus: 'Finalized',
        isFinalized: true,
      },
    };
    if (mapStatusRemark) contMapOp.$push = { remarks: mapStatusRemark };
    await Container.findOneAndUpdate(
      { container: container.trim() },
      contMapOp,
      { upsert: true, new: true }
    );

    // Record Edit Log for CUD operation
    await recordEditLog(req, {
      action: 'UPDATE',
      entityType: 'Container',
      entityId: container.trim(),
      description: `Mapped container alias '${container.trim()}' to actual container number '${actualContainerNo.trim()}' (${shippingLine.trim()})`,
      details: {
        container: container.trim(),
        containerNumber: actualContainerNo.trim(),
        blNumber: updateFields.blNumber || '',
        shippingLine: shippingLine.trim(),
        loadingDate: cleanLoadingDate,
      },
      username: modifiedBy,
      role: modifiedByRole,
    });

    return NextResponse.json({
      success: true,
      message: `Updated ${updateResult.modifiedCount} shipment(s) container number mapping successfully`,
      matchedCount: updateResult.matchedCount,
      modifiedCount: updateResult.modifiedCount,
      loadingDate: cleanLoadingDate,
      syncedTracking: null,
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || 'Failed to update container' },
      { status: 500 }
    );
  }
}
