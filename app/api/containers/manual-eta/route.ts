import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import { isSuperAdminAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import {
  addFilingBufferDays,
  isRailOutDestination,
  calculateRailTransitInfo,
  calculateContainerEtaDates,
  DRY_PORT_CLEARANCE_FORMULA_DAYS,
  SEA_PORT_CLEARANCE_FORMULA_DAYS,
} from '@/lib/dateUtils';
import { computeContainerStatus } from '@/lib/containerStatus';
import { calculateDaysBetween, formatReceiptDate } from '@/lib/dateUtils';
import { invalidateContainerCache } from '@/lib/redis';
import { recordEditLog } from '@/lib/auditLog';
import { detectCarrierWithGemini, ensureShippingLineExists } from '@/lib/carrierDetector';
import { learnFromUserVerifiedContainerInputs } from '@/lib/etaPredictionModel';
import { tuneMultiSiteEtaTrackingMlModel } from '@/lib/multiSiteEtaTrackingMl';
import { notifyWebPushOfContainerUpdate, notifyWebPushOfDelivery } from '@/lib/webPushNotifier';
import { notifySubscribersOfContainerUpdate, notifyTelegramOfDelivery } from '@/lib/telegramNotifier';
import { buildEtaAuditRemark, buildHumanEtaLockFields, buildStatusAuditRemark, checkDeliveredDateChangeLock } from '@/lib/etaAuditAndLock';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json(
      { error: 'Forbidden: Any change in data can only be made by Super Admin.' },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    const {
      container,
      newContainerAlias,
      containerNumber,
      blNumber,
      loadingDate,
      startDate,
      rawEta,
      manualEta,
      destinationDate,
      etaBufferDays = 7,
      status,
      applyFilingBuffer,
      shippedFrom,
      shippedTo,
      shippingLine,
      isNewContainer = false,
      deliveryDate,
      isDelivered,
      newRemark,
      remarkDate,
      remarkText,
    } = body;

    const queryInput = (container || '').trim();
    const finalAlias = (newContainerAlias || container || '').trim();
    const finalContainerNo = (containerNumber || '').trim();

    if (!queryInput && !finalAlias && !finalContainerNo) {
      return NextResponse.json(
        { error: 'Please specify a Container Alias or Actual Container Number' },
        { status: 400 }
      );
    }

    const effectiveTargetAlias = finalAlias || queryInput || finalContainerNo;
    const inputActualEta = (rawEta || '').trim();
    let inputManualEta = (manualEta || '').trim();
    let inputDestDate = (destinationDate || '').trim();
    const inputLoading = (loadingDate || startDate || '').trim();

    await connectToDatabase();

    // Build search condition for existing container / shipments
    const escapedQuery = queryInput.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const fuzzyPattern = escapedQuery.replace(/[-_\s]+/g, '[-_\\s]*');
    const regex = new RegExp(`^${fuzzyPattern}$`, 'i');

    // 1. Identify target containers and any linked siblings (by Container Number or B/L Number)
    const targetAliases = new Set<string>();
    if (queryInput) targetAliases.add(queryInput);
    if (finalAlias) targetAliases.add(finalAlias);

    const existingDocs: any[] = await Container.find({
      $or: [
        { container: regex },
        { container: effectiveTargetAlias },
        ...(finalContainerNo ? [{ containerNumber: finalContainerNo }] : []),
      ],
    }).lean();

    const matchedExistingDoc =
      (finalContainerNo
        ? existingDocs.find(
            (d) => String(d?.containerNumber || '').trim().toUpperCase() === finalContainerNo.toUpperCase()
          )
        : null) || existingDocs[0] || null;

    const effectiveShippedTo = shippedTo || matchedExistingDoc?.shippedTo || '';
    const existingRemarks = matchedExistingDoc?.remarks || matchedExistingDoc?.containerRemarks || [];
    const isRail = isRailOutDestination(effectiveShippedTo, existingRemarks);
    const railInfo = calculateRailTransitInfo(effectiveShippedTo, existingRemarks);

    // Calculate dates according to logistics rule:
    // 1. Sea Port Final Destination (rail out not required) => Sea Port Date + 15 days
    // 2. Rail Out Destination (Dry Port / ICD) =>
    //    Dry Port Date = Port Date + ceil(distanceKm / 250 km/day), ETA = Dry Port Date + 10d
    let targetDestDate = inputDestDate;
    let targetEta = inputManualEta;

    if (isRail) {
      if (inputDestDate && !inputManualEta) {
        targetDestDate = inputDestDate;
        targetEta = addFilingBufferDays(inputDestDate, DRY_PORT_CLEARANCE_FORMULA_DAYS);
      } else if (inputActualEta) {
        const calc = calculateContainerEtaDates(
          inputActualEta,
          true,
          targetDestDate && targetDestDate !== targetEta ? targetDestDate : undefined,
          effectiveShippedTo,
          []
        );
        if (!targetDestDate || targetDestDate === targetEta) {
          targetDestDate = calc.destinationDate !== 'Pending' ? calc.destinationDate : addFilingBufferDays(inputActualEta, railInfo.shipUnloadToRailDays + railInfo.railTransitDays);
        }
        if (!targetEta) {
          targetEta = calc.eta !== 'Pending' ? calc.eta : addFilingBufferDays(targetDestDate, DRY_PORT_CLEARANCE_FORMULA_DAYS);
        }
      } else if (targetEta && (!targetDestDate || targetDestDate === targetEta)) {
        targetDestDate = addFilingBufferDays(targetEta, -DRY_PORT_CLEARANCE_FORMULA_DAYS);
      }
    } else {
      if (inputActualEta) {
        if (!targetDestDate) targetDestDate = inputActualEta;
        if (!targetEta) targetEta = addFilingBufferDays(inputActualEta, SEA_PORT_CLEARANCE_FORMULA_DAYS);
      } else if (targetEta && !targetDestDate) {
        targetDestDate = targetEta;
      }
    }

    const now = new Date();
    const user = getAuthenticatedUser(req);
    const modifiedBy = user?.username || 'admin';
    const modifiedByRole = user?.role || 'admin';

    const updateFields: any = {
      lastApiSync: null,
      etaUpdatedAt: now,
      lastModifiedBy: modifiedBy,
      lastModifiedByRole: modifiedByRole,
    };

    const hasHumanEtaOrDateEdit = Boolean(targetEta || targetDestDate || inputActualEta);
    if (hasHumanEtaOrDateEdit) {
      Object.assign(
        updateFields,
        buildHumanEtaLockFields({
          username: modifiedBy,
          role: modifiedByRole,
          source: 'Manual ETA Portal',
          now,
        })
      );
    }

    if (finalAlias) {
      updateFields.container = finalAlias;
    }
    if (finalContainerNo !== undefined) {
      updateFields.containerNumber = finalContainerNo;
    }
    if (blNumber !== undefined) {
      updateFields.blNumber = String(blNumber || '').trim().toUpperCase();
    }
    if (inputLoading) {
      updateFields.loadingDate = inputLoading;
      updateFields.startDate = inputLoading;
    }
    if (inputActualEta) {
      updateFields.rawEta = inputActualEta;
      updateFields.portDate = inputActualEta;
      const todayIstStr = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
      const prevRail = String(existingDocs[0]?.railOutDate || '').slice(0, 10);
      if (inputActualEta > todayIstStr || (prevRail && prevRail < inputActualEta)) {
        updateFields.railOutDate = '';
      }
    }
    if (targetDestDate) {
      updateFields.destinationDate = targetDestDate;
    }
    if (targetEta) {
      updateFields.eta = targetEta;
    }
    if (etaBufferDays !== undefined) {
      updateFields.etaBufferDays = Number(etaBufferDays) || (isRail ? 20 : 15);
    }
    if (status && status.trim()) {
      updateFields.status = status.trim();
    }
    if (shippedFrom && shippedFrom.trim()) {
      updateFields.shippedFrom = shippedFrom.trim();
    }
    if (shippedTo && shippedTo.trim()) {
      updateFields.shippedTo = shippedTo.trim();
    }
    if (shippingLine && shippingLine.trim()) {
      updateFields.shippingLine = shippingLine.trim();
    }

    const wasAlreadyDelivered = Boolean(
      matchedExistingDoc?.isDelivered ||
        /^delivered$/i.test(String(matchedExistingDoc?.status || '')) ||
        (matchedExistingDoc?.deliveryDate && String(matchedExistingDoc.deliveryDate).trim())
    );
    const existingDelivDate = String(matchedExistingDoc?.deliveryDate || '').trim();
    const wantsToRevertDelivered =
      wasAlreadyDelivered &&
      (isDelivered === false || Boolean(status && status.trim() && !/deliver/i.test(status.trim())));

    if (wantsToRevertDelivered) {
      const undoWord = String(body?.confirmUndeliverText || '').trim();
      if (!/^undeliver(?:ed)?$/i.test(undoWord)) {
        return NextResponse.json(
          {
            error: `Container '${effectiveTargetAlias}' is already Delivered. To revert it to Undelivered / In Transit, type the word "UNDELIVERED" in the prompt.`,
            requiresUndeliverWord: true,
          },
          { status: 400 }
        );
      }
    }

    const preserveExistingDelivered = wasAlreadyDelivered && !wantsToRevertDelivered;
    const isMarkedDelivered = Boolean(
      preserveExistingDelivered ||
      isDelivered === true ||
      (status && status.toLowerCase().includes('deliver')) ||
      (deliveryDate && String(deliveryDate).trim())
    );

    const requestedDelivFormatted =
      deliveryDate && String(deliveryDate).trim() ? formatReceiptDate(deliveryDate) : '';

    if (preserveExistingDelivered && existingDelivDate && requestedDelivFormatted) {
      const lockCheck = checkDeliveredDateChangeLock({
        isAlreadyDelivered: true,
        existingDeliveryDate: existingDelivDate,
        requestedDeliveryDate: requestedDelivFormatted,
        confirmStep1: body?.confirmDeliveryDateChange1 === true,
        confirmStep2Date: body?.confirmDeliveryDateChange2,
      });
      if (!lockCheck.allowed) {
        return NextResponse.json(
          {
            error: lockCheck.reason,
            requiresDoubleDeliveryDateConfirm: true,
            existingDeliveryDate: lockCheck.existingDate,
            requestedDeliveryDate: lockCheck.requestedDate,
          },
          { status: 400 }
        );
      }
    }

    if (isMarkedDelivered) {
      updateFields.isDelivered = true;
      updateFields.status = 'Delivered';
      updateFields.planStatus = 'Delivered';
      updateFields.manualDeliveryConfirmed = true;
      const cleanDelivDate = requestedDelivFormatted
        ? requestedDelivFormatted
        : (existingDelivDate || formatReceiptDate(new Date().toISOString().slice(0, 10)));
      updateFields.deliveryDate = cleanDelivDate;

      // Calculate days to deliver if loading / start date is available
      const baseStart = inputLoading || updateFields.startDate || matchedExistingDoc?.loadingDate || matchedExistingDoc?.startDate || '';
      if (baseStart && cleanDelivDate) {
        const days = calculateDaysBetween(baseStart, cleanDelivDate);
        if (days !== null && days >= 0) {
          updateFields.daysToDeliver = days;
        }
      }
    } else if (isDelivered === false || wantsToRevertDelivered) {
      updateFields.isDelivered = false;
      updateFields.deliveryDate = '';
      updateFields.daysToDeliver = null;
      updateFields.manualDeliveryConfirmed = false;
      if (!updateFields.status || /deliver/i.test(updateFields.status)) {
        updateFields.status = computeContainerStatus({
          container: effectiveTargetAlias,
          containerNumber: finalContainerNo || matchedExistingDoc?.containerNumber,
          isDelivered: false,
          deliveryDate: '',
          destinationDate: targetDestDate || matchedExistingDoc?.destinationDate,
          eta: targetEta || matchedExistingDoc?.eta,
          rawEta: inputActualEta || matchedExistingDoc?.rawEta,
          portDate: inputActualEta || matchedExistingDoc?.portDate,
          shippedTo: effectiveShippedTo,
          remarks: existingRemarks,
        }).status;
      }
    }

    let resolvedActual = finalContainerNo;
    let resolvedBL = updateFields.blNumber;
    existingDocs.forEach((d) => {
      if (d.container) targetAliases.add(d.container);
      if (!resolvedActual && d.containerNumber) resolvedActual = d.containerNumber;
      if (!resolvedBL && d.blNumber) resolvedBL = d.blNumber;
    });

    if (!isMarkedDelivered && !updateFields.status) {
      const existingFirst = existingDocs[0];
      updateFields.status = computeContainerStatus({
        container: effectiveTargetAlias,
        containerNumber: resolvedActual,
        isDelivered: false,
        deliveryDate: '',
        status: existingFirst?.status,
        destinationDate: targetDestDate || existingFirst?.destinationDate,
        eta: targetEta || existingFirst?.eta,
        rawEta: inputActualEta || existingFirst?.rawEta,
        portDate: inputActualEta || existingFirst?.portDate,
        shippedTo: effectiveShippedTo,
        remarks: existingRemarks,
      }).status;
    }

    const oldEta = existingDocs[0]?.eta || existingDocs[0]?.destinationDate || '';
    const cleanOldEta = (oldEta || '').trim();
    const cleanNewEta = (targetEta || targetDestDate || '').trim();
    const isEtaChanged = Boolean(
      cleanNewEta &&
      cleanNewEta.toLowerCase() !== cleanOldEta.toLowerCase()
    );

    if (isEtaChanged) {
      updateFields.previousEta = cleanOldEta || 'Pending';
      updateFields.etaChangeMessage = cleanOldEta && !/pending|n\/a|-/i.test(cleanOldEta)
        ? `ETA updated from ${cleanOldEta} to ${cleanNewEta}`
        : `ETA scheduled for ${cleanNewEta}`;
    }

    // Auto-detect carrier using Gemini AI if container number or BL number available
    if (resolvedActual || resolvedBL) {
      if (!updateFields.shippingLine || updateFields.shippingLine === 'MSC') {
        try {
          const detected = await detectCarrierWithGemini(resolvedActual || '', updateFields.shippingLine, resolvedBL);
          if (detected.canonicalCode) {
            updateFields.shippingLine = detected.canonicalCode;
          }
          await ensureShippingLineExists(detected);
        } catch {}
      }
    }

    // Find all sibling containers linked by same Actual Container No. or same B/L No.
    const siblingQuery: any[] = [];
    if (resolvedActual) siblingQuery.push({ containerNumber: resolvedActual });
    if (resolvedBL) siblingQuery.push({ blNumber: resolvedBL });

    if (siblingQuery.length > 0) {
      const siblings: any[] = await Container.find({ $or: siblingQuery }).lean();
      siblings.forEach((s) => {
        if (s.container) targetAliases.add(s.container);
      });
    }

    const linkedContainerOrQuery: any[] = [
      { container: { $in: Array.from(targetAliases) } },
      { container: regex },
    ];
    if (resolvedActual) linkedContainerOrQuery.push({ containerNumber: resolvedActual });
    if (resolvedBL) linkedContainerOrQuery.push({ blNumber: resolvedBL });

    let updateResult = { matchedCount: 0, modifiedCount: 0 };

    if (!isNewContainer && queryInput) {
      // Execute updateMany for all shipment records associated with this container and linked siblings
      updateResult = await Shipment.updateMany(
        { $or: linkedContainerOrQuery },
        { $set: updateFields }
      );
    }

    // Also update or create the Container fleet document
    const containerSetFields: any = {
      ...updateFields,
      container: effectiveTargetAlias,
      containerNumber: finalContainerNo || resolvedActual || '',
      blNumber: updateFields.blNumber || resolvedBL || '',
    };

    if (updateResult.matchedCount > 0) {
      containerSetFields.shipmentCount = updateResult.matchedCount;
    }

    let remarkToPush: any = null;
    if (newRemark && newRemark.date && newRemark.remarks) {
      remarkToPush = {
        date: String(newRemark.date).trim(),
        remarks: String(newRemark.remarks).trim(),
        createdAt: now,
        createdBy: modifiedBy,
      };
    } else if (remarkDate && remarkText && String(remarkText).trim()) {
      remarkToPush = {
        date: String(remarkDate).trim(),
        remarks: String(remarkText).trim(),
        createdAt: now,
        createdBy: modifiedBy,
      };
    }

    const autoEtaAuditRemark = isEtaChanged
      ? buildEtaAuditRemark({
          prevEta: cleanOldEta || 'Pending',
          newEta: cleanNewEta,
          changedBy: modifiedBy,
          changedByRole: modifiedByRole,
          through: 'Manual ETA Portal',
          at: now,
          extraNote: remarkToPush?.remarks || '',
        })
      : null;

    const prevStatusForAudit = matchedExistingDoc?.status || (matchedExistingDoc?.isDelivered ? 'Delivered' : '');
    const nextStatusForAudit = updateFields.status || prevStatusForAudit;
    const autoStatusAuditRemark = buildStatusAuditRemark({
      prevStatus: prevStatusForAudit,
      newStatus: nextStatusForAudit,
      changedBy: modifiedBy,
      changedByRole: modifiedByRole,
      through: 'Manual ETA Portal',
      at: now,
      extraNote:
        isMarkedDelivered && updateFields.deliveryDate
          ? `Delivery Date: ${updateFields.deliveryDate}`
          : remarkToPush?.remarks || '',
    });

    const deliveryDateAuditRemark =
      preserveExistingDelivered &&
      existingDelivDate &&
      requestedDelivFormatted &&
      existingDelivDate !== requestedDelivFormatted
        ? {
            date: now.toISOString().slice(0, 10),
            remarks: `[Delivery Date Changed (2x Confirmed)] Was: ${existingDelivDate} ➔ New: ${requestedDelivFormatted} | User: ${modifiedBy} (${modifiedByRole}) | Through: Manual ETA Portal`,
            createdAt: now,
            createdBy: `${modifiedBy} via Manual ETA Portal`,
          }
        : null;

    const remarksToPush: any[] = [];
    if (autoEtaAuditRemark) remarksToPush.push(autoEtaAuditRemark);
    if (autoStatusAuditRemark) remarksToPush.push(autoStatusAuditRemark);
    if (deliveryDateAuditRemark) remarksToPush.push(deliveryDateAuditRemark);
    if (remarkToPush) remarksToPush.push(remarkToPush);

    const containerUpdateOps: any = {
      $set: containerSetFields,
      $setOnInsert: {
        warehouse: 'China Warehouse',
        planStatus: 'Planning',
        isFinalized: Boolean(finalContainerNo || resolvedActual),
        allottedActualAt: (finalContainerNo || resolvedActual) ? new Date() : null,
      },
    };

    if (remarksToPush.length > 0) {
      containerUpdateOps.$push = { remarks: { $each: remarksToPush } };
    }

    const primaryContainerFilter = matchedExistingDoc?._id
      ? { _id: matchedExistingDoc._id }
      : {
          $or: [
            { container: regex },
            { container: effectiveTargetAlias },
            ...(finalContainerNo ? [{ containerNumber: finalContainerNo }] : []),
          ],
        };

    const savedContainer = await Container.findOneAndUpdate(
      primaryContainerFilter,
      containerUpdateOps,
      { upsert: true, new: true }
    );

    // Also link and update active non-archived sibling containers sharing the same Actual Container No. or B/L No.
    // Never overwrite historical delivered containers belonging to a different carrier containerNumber.
    const siblingMatchOr: any[] = [];
    if (resolvedActual) siblingMatchOr.push({ containerNumber: resolvedActual });
    if (resolvedBL) siblingMatchOr.push({ blNumber: resolvedBL });

    if (siblingMatchOr.length > 0) {
      const siblingUpdateFields: any = { ...updateFields };
      delete siblingUpdateFields.container; // Preserve each sibling's own unique plan alias

      await Container.updateMany(
        {
          _id: { $ne: savedContainer?._id },
          $or: siblingMatchOr,
        },
        remarksToPush.length > 0
          ? { $set: siblingUpdateFields, $push: { remarks: { $each: remarksToPush } } }
          : { $set: siblingUpdateFields }
      ).catch(() => {});
    }

    if (remarksToPush.length > 0) {
      await Shipment.updateMany(
        { $or: linkedContainerOrQuery },
        { $push: { containerRemarks: { $each: remarksToPush } } }
      ).catch(() => {});
    }

    // Invalidate container cache memory upon status/ETA change
    await invalidateContainerCache(effectiveTargetAlias);
    if (finalContainerNo) {
      await invalidateContainerCache(finalContainerNo);
    }
    if (updateFields.blNumber) {
      await invalidateContainerCache(updateFields.blNumber);
    }

    // Record Edit Log for CUD operation
    await recordEditLog(req, {
      action: isNewContainer ? 'CREATE' : 'UPDATE',
      entityType: 'Container',
      entityId: effectiveTargetAlias,
      description: isNewContainer
        ? `Created container ${effectiveTargetAlias}`
        : `Updated container ${effectiveTargetAlias}`,
      details: {
        container: effectiveTargetAlias,
        containerNumber: finalContainerNo,
        blNumber: updateFields.blNumber || '',
        loadingDate: inputLoading,
        rawEta: inputActualEta,
        destinationDate: targetDestDate || updateFields.destinationDate || '',
        eta: targetEta || updateFields.eta || '',
        status: updateFields.status,
      },
      username: modifiedBy,
      role: modifiedByRole,
    });

    const message = isNewContainer
      ? `Successfully registered new container '${effectiveTargetAlias}' (${finalContainerNo || 'No Carrier Number'}) in fleet.`
      : updateResult.matchedCount > 0
      ? `Successfully updated details and dates for container '${effectiveTargetAlias}' across ${updateResult.modifiedCount} shipment receipt(s)!`
      : `Successfully saved details for container '${effectiveTargetAlias}' in fleet master directory.`;

    // Dispatch notifications if container marked delivered or ETA changed
    if (isMarkedDelivered) {
      notifyWebPushOfDelivery({
        container: effectiveTargetAlias,
        containerNumber: finalContainerNo || resolvedActual,
        deliveryDate: updateFields.deliveryDate || '',
      }).catch((err) => console.error('[ManualETA] Web push delivery error:', err));

      notifyTelegramOfDelivery({
        container: effectiveTargetAlias,
        containerNumber: finalContainerNo || resolvedActual,
        deliveryDate: updateFields.deliveryDate || '',
      }).catch((err) => console.error('[ManualETA] Telegram delivery error:', err));
    } else if (isEtaChanged) {
      notifyWebPushOfContainerUpdate({
        container: effectiveTargetAlias,
        containerNumber: finalContainerNo || resolvedActual,
        blNumber: updateFields.blNumber || resolvedBL,
        shippingLine: updateFields.shippingLine,
        portName: updateFields.shippedTo,
        loadingDate: inputLoading,
        oldEta,
        newEta: targetEta || targetDestDate,
        remarks: newRemark?.remarks || remarkText || '',
      }).catch((err) => console.error('[ManualETA] Web push ETA error:', err));

      notifySubscribersOfContainerUpdate({
        container: effectiveTargetAlias,
        containerNumber: finalContainerNo || resolvedActual,
        blNumber: updateFields.blNumber || resolvedBL,
        shippingLine: updateFields.shippingLine,
        portName: updateFields.shippedTo,
        loadingDate: inputLoading,
        oldEta,
        newEta: targetEta || targetDestDate,
        remarks: newRemark?.remarks || remarkText || '',
      }).catch((err) => console.error('[ManualETA] Telegram ETA error:', err));
    }

    // Continuous ML learning from user-verified manual Port Date / ETA inputs
    const learnedAliases = Array.from(targetAliases).filter(Boolean);
    if (learnedAliases.length > 0 && (inputActualEta || targetEta || inputLoading || targetDestDate)) {
      Promise.all([
        learnFromUserVerifiedContainerInputs({
          updatedContainerAliases: learnedAliases,
          source: `admin_manual_eta_by_${modifiedBy}`,
        }),
        tuneMultiSiteEtaTrackingMlModel({
          iterations: 10,
          trainedSource: `admin_manual_eta_by_${modifiedBy}`,
        }),
      ]).catch((err) => console.error('[ManualETA] ML learning hook error:', err));
    }

    // If carrier container was assigned without an explicit manual ETA, trigger immediate background tracking agent
    if (!hasHumanEtaOrDateEdit && (finalContainerNo || resolvedActual) && !isMarkedDelivered) {
      void import('@/lib/containerTrackingAgent')
        .then(({ runContainerTrackingAgent }) =>
          runContainerTrackingAgent({
            forceRun: true,
            containerAliases: [effectiveTargetAlias],
            source: 'manual_container_assign',
          })
        )
        .catch((err) => console.warn('[ManualETA] Background tracking agent error:', err?.message));
    }

    return NextResponse.json({
      success: true,
      message,
      container: effectiveTargetAlias,
      containerNumber: finalContainerNo,
      actualEta: inputActualEta || savedContainer?.rawEta || undefined,
      portDate: inputActualEta || savedContainer?.portDate || savedContainer?.rawEta || undefined,
      graceDate: targetEta || savedContainer?.eta || undefined,
      eta: targetEta || savedContainer?.eta || undefined,
      destinationDate: targetDestDate || savedContainer?.destinationDate || undefined,
      startDate: inputLoading || savedContainer?.startDate || undefined,
      shippedTo: updateFields.shippedTo || savedContainer?.shippedTo || undefined,
      status: updateFields.status || savedContainer?.status || 'In Transit',
      isDelivered: Boolean(savedContainer?.isDelivered ?? updateFields.isDelivered),
      deliveryDate: savedContainer?.deliveryDate ?? updateFields.deliveryDate ?? '',
      etaUpdatedAt: now.toISOString(),
      updatedCount: updateResult.modifiedCount,
      remarks: savedContainer?.remarks || [],
    });
  } catch (error: any) {
    console.error('Error updating manual container ETA:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to update manual ETA' },
      { status: 500 }
    );
  }
}

