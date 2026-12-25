import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import { isStaffOrAdminAuthenticated, isBillerAuthenticated, isDispatcherAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import { recordEditLog } from '@/lib/auditLog';
import { calculateDaysBetween, formatReceiptDate } from '@/lib/dateUtils';
import { getTodayIstYmd } from '@/lib/containerStatus';
import { invalidateContainerCache } from '@/lib/redis';
import { notifyWebPushOfDelivery } from '@/lib/webPushNotifier';
import { notifyTelegramOfDelivery } from '@/lib/telegramNotifier';
import { enqueueContainerDeliveredNotifications } from '@/lib/whatsappVectorMlModel';
import { buildStatusAuditRemark, checkDeliveredDateChangeLock, getIstYmdFromDate } from '@/lib/etaAuditAndLock';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req) && !isBillerAuthenticated(req) && !isDispatcherAuthenticated(req)) {
    return NextResponse.json(
      { error: 'Unauthorized: Please log in to mark container delivered or undelivered.' },
      { status: 401 }
    );
  }

  try {
    await connectToDatabase();
    const body = await req.json();
    const { container, deliveryDate: rawDeliveryDate, isDelivered = true, excludedReceipts } = body;
    const user = getAuthenticatedUser(req);

    if (!container) {
      return NextResponse.json(
        { error: 'Container identifier is required' },
        { status: 400 }
      );
    }

    const cleanAlias = String(container).trim();

    // 1. If explicitly unmarking / reverting delivery status
    if (isDelivered === false) {
      const user = getAuthenticatedUser(req);
      const modifiedBy = user?.username || 'admin';
      const modifiedByRole = user?.role || 'admin';
      const escapedUndo = cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const existingUndo: any = await Container.findOne({ container: new RegExp(`^${escapedUndo}$`, 'i') }).lean();
      const currentlyDelivered = Boolean(
        existingUndo?.isDelivered ||
          /deliver/i.test(String(existingUndo?.status || '')) ||
          (existingUndo?.deliveryDate && String(existingUndo.deliveryDate).trim())
      );
      const undoWord = String(body?.confirmUndeliverText || '').trim();
      if (currentlyDelivered && !/^undeliver(?:ed)?$/i.test(undoWord)) {
        return NextResponse.json(
          {
            error: `Confirmation word required: type "UNDELIVERED" in the prompt to revert delivered container '${cleanAlias}' back to In Transit.`,
            requiresUndeliverWord: true,
          },
          { status: 400 }
        );
      }

      const undeliverNow = new Date();
      const undeliverRemark = buildStatusAuditRemark({
        prevStatus: existingUndo?.status || (currentlyDelivered ? 'Delivered' : ''),
        newStatus: 'In Transit',
        changedBy: modifiedBy,
        changedByRole: modifiedByRole,
        through: 'Delivery Modal (Revert)',
        at: undeliverNow,
        extraNote: existingUndo?.deliveryDate ? `Previous Delivery Date: ${existingUndo.deliveryDate}` : '',
      });

      const undoContainerOp: any = {
        $set: {
          status: 'In Transit',
          planStatus: existingUndo?.containerNumber ? 'Finalized' : 'In Transit',
          deliveryDate: '',
          daysToDeliver: null,
          isDelivered: false,
          manualDeliveryConfirmed: false,
          lastModifiedBy: modifiedBy,
          lastModifiedByRole: modifiedByRole,
        },
      };
      if (undeliverRemark) {
        undoContainerOp.$push = { remarks: undeliverRemark };
      }

      const updated = await Container.findOneAndUpdate(
        { container: new RegExp(`^${escapedUndo}$`, 'i') },
        undoContainerOp,
        { new: true }
      );

      const affectedShipments = await Shipment.find({ container: cleanAlias });
      const undoShipOp: any = {
        $set: {
          status: 'In Transit',
          deliveryDate: '',
          daysToDeliver: null,
          isDelivered: false,
          lastModifiedBy: modifiedBy,
          lastModifiedByRole: modifiedByRole,
        },
      };
      if (undeliverRemark) {
        undoShipOp.$push = { containerRemarks: undeliverRemark };
      }
      const shipUpdate = await Shipment.updateMany(
        { container: cleanAlias },
        undoShipOp
      );

      // Revert WarehouseReceipt status for receipts in this container (Scoped by receiptId and warehouse)
      const WarehouseReceipt = (await import('@/models/WarehouseReceipt')).default;
      for (const s of affectedShipments) {
        let wh: any = null;
        if (s.receiptId) {
          wh = await WarehouseReceipt.findById(s.receiptId);
        }
        if (!wh && s.receipt) {
          const filter: any = {
            receipt: new RegExp(`^${s.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
          };
          if (s.warehouse) {
            filter.warehouse = new RegExp(`^${s.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
          }
          wh = await WarehouseReceipt.findOne(filter);
        }
        if (wh) {
          const remainingShipments = await Shipment.find({
            $or: [
              ...(wh._id ? [{ receiptId: wh._id }] : []),
              {
                receipt: new RegExp(`^${wh.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
                warehouse: new RegExp(`^${(wh.warehouse || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
              },
            ],
          }).lean();
          const deliveredShipments = remainingShipments.filter((it: any) => Boolean(it.isDelivered));
          const anyStillDelivered = deliveredShipments.length > 0;

          wh.deliveryDate = anyStillDelivered ? (deliveredShipments[0]?.deliveryDate || '') : '';
          wh.isDelivered = false;
          if (anyStillDelivered) {
            wh.status = 'Partially Delivered';
            wh.stockstatus = 'Partially Delivered';
          } else if (wh.loadedQuantity >= wh.quantity) {
            wh.status = 'Fully Loaded';
            wh.stockstatus = 'Dispatched';
          } else if (wh.loadedQuantity > 0) {
            wh.status = 'Partially Loaded';
            wh.stockstatus = 'Partially Dispatched';
          } else {
            wh.status = 'Received in Warehouse';
            wh.stockstatus = 'In Stock';
          }
          await wh.save();
        }
      }

      // Evict container from cache memory upon status change
      await invalidateContainerCache(cleanAlias);
      if (updated?.containerNumber) {
        await invalidateContainerCache(updated.containerNumber);
      }

      await recordEditLog(req, {
        action: 'UPDATE',
        entityType: 'Container',
        entityId: cleanAlias,
        description: `Reverted delivery status for container '${cleanAlias}' to In Transit`,
        details: { container: cleanAlias, isDelivered: false },
        username: modifiedBy,
        role: modifiedByRole,
      });

      return NextResponse.json({
        success: true,
        message: `Delivery status removed for container ${cleanAlias}. Reverted to In Transit.`,
        container: updated,
        updatedShipmentsCount: shipUpdate.modifiedCount,
      });
    }

    // Strict Rule: Delivery Date is strictly mandatory
    if (!rawDeliveryDate || !String(rawDeliveryDate).trim()) {
      return NextResponse.json(
        { error: 'Delivery Date is mandatory when marking container as delivered.' },
        { status: 400 }
      );
    }

    // 2. Format delivery date
    const formattedDelivery = formatReceiptDate(rawDeliveryDate);

    // 3. Look up container to calculate days to deliver & honor ML ETA while always allowing manual delivery
    const escapedAlias = cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let existing = await Container.findOne({ container: new RegExp(`^${escapedAlias}$`, 'i') });
    const existingAlreadyDelivered = Boolean(
      existing?.isDelivered ||
        /deliver/i.test(String(existing?.status || '')) ||
        (existing?.deliveryDate && String(existing.deliveryDate).trim())
    );
    const prevDeliveryDate = String(existing?.deliveryDate || '').trim();
    const dateLockCheck = checkDeliveredDateChangeLock({
      isAlreadyDelivered: existingAlreadyDelivered,
      existingDeliveryDate: prevDeliveryDate,
      requestedDeliveryDate: formattedDelivery,
      confirmStep1: body?.confirmDeliveryDateChange1 === true,
      confirmStep2Date: body?.confirmDeliveryDateChange2,
    });
    if (!dateLockCheck.allowed) {
      return NextResponse.json(
        {
          error: dateLockCheck.reason,
          requiresDoubleDeliveryDateConfirm: true,
          existingDeliveryDate: dateLockCheck.existingDate,
          requestedDeliveryDate: dateLockCheck.requestedDate,
        },
        { status: 400 }
      );
    }

    const todayIst = getTodayIstYmd();
    const etaYmd = String(existing?.eta || '').trim().slice(0, 10);
    const destYmd = String(existing?.destinationDate || '').trim().slice(0, 10);
    const effectiveEtaYmd = etaYmd > destYmd ? etaYmd : (etaYmd || destYmd);

    if (body?.confirmedContainer !== undefined) {
      const typed = String(body.confirmedContainer || '').trim().toLowerCase();
      const expectedAlias = String(existing?.container || cleanAlias).trim().toLowerCase();
      const expectedActual = String(existing?.containerNumber || '').trim().toLowerCase();
      if (!typed || (typed !== expectedAlias && (!expectedActual || typed !== expectedActual))) {
        return NextResponse.json(
          {
            error: `Container verification mismatch: entered "${body.confirmedContainer}" does not match container "${existing?.container || cleanAlias}".`,
          },
          { status: 400 }
        );
      }
    }

    const manualConfirmAllowed = Boolean(body?.confirmBeforeEta || body?.confirmedContainer);
    if (effectiveEtaYmd && /^\d{4}-\d{2}-\d{2}$/.test(effectiveEtaYmd) && effectiveEtaYmd > todayIst && !manualConfirmAllowed) {
      return NextResponse.json(
        {
          error: `Container ${cleanAlias} ETA (${effectiveEtaYmd}) has not arrived yet (Today IST: ${todayIst}). Confirm twice and enter the container number to mark Delivered manually.`,
          blockedByFutureEtaGuard: true,
          eta: effectiveEtaYmd,
        },
        { status: 400 }
      );
    }

    let baseStartDate = existing?.startDate || existing?.loadingDate || '';

    // If container doesn't have departure date, lookup earliest receipt date from shipments
    if (!baseStartDate) {
      const earliestShipment = await Shipment.findOne({
        container: cleanAlias,
        date: { $exists: true, $nin: ['', null, 'N/A'] },
      }).sort({ date: 1 });

      if (earliestShipment?.date) {
        baseStartDate = earliestShipment.date;
      }
    }

    // Calculate turnaround days from loading/start date to delivery date
    let daysToDeliver: number | null = null;
    if (baseStartDate && formattedDelivery) {
      daysToDeliver = calculateDaysBetween(baseStartDate, formattedDelivery);
      if (daysToDeliver !== null && daysToDeliver < 0) {
        daysToDeliver = 0;
      }
    }

    // 4. Fetch all shipments under this container to evaluate partial exclusions
    const allShipments = await Shipment.find({ container: cleanAlias });
    const excludedReceiptsSet = new Set<string>(
      Array.isArray(excludedReceipts)
        ? excludedReceipts.map((r: any) => String(r).trim().toLowerCase()).filter(Boolean)
        : []
    );

    const toDeliverShipments = allShipments.filter(
      (s) => !excludedReceiptsSet.has(String(s.receipt || '').trim().toLowerCase())
    );
    const toExcludeShipments = allShipments.filter(
      (s) => excludedReceiptsSet.has(String(s.receipt || '').trim().toLowerCase())
    );

    if (allShipments.length > 0 && toDeliverShipments.length === 0) {
      return NextResponse.json(
        { error: 'All receipts in container were excluded. At least one receipt must be selected for delivery.' },
        { status: 400 }
      );
    }

    const isAllDelivered = toExcludeShipments.length === 0;

    const modifiedBy = user?.username || 'admin';
    const modifiedByRole = user?.role || 'admin';

    // 5. Update Container record in PostgreSQL/DB (keep ML/carrier ETA fields untouched)
    const canonicalContainer = existing?.container || cleanAlias;
    const delivNow = new Date();
    const nextDelivStatus = isAllDelivered ? 'Delivered' : 'Partially Delivered';
    const delivRemarksToPush: any[] = [];
    const statusChangeRemark = buildStatusAuditRemark({
      prevStatus: existing?.status || (existingAlreadyDelivered ? 'Delivered' : 'In Transit'),
      newStatus: nextDelivStatus,
      changedBy: modifiedBy,
      changedByRole: modifiedByRole,
      through: 'Mark Delivered Endpoint',
      at: delivNow,
      extraNote: `Delivery Date: ${formattedDelivery}`,
    });
    if (statusChangeRemark) delivRemarksToPush.push(statusChangeRemark);
    if (
      existingAlreadyDelivered &&
      prevDeliveryDate &&
      prevDeliveryDate !== formattedDelivery
    ) {
      delivRemarksToPush.push({
        date: getIstYmdFromDate(delivNow),
        remarks: `[Delivery Date Changed (2x Confirmed)] Was: ${prevDeliveryDate} ➔ New: ${formattedDelivery} | User: ${modifiedBy} (${modifiedByRole}) | Through: Mark Delivered Endpoint`,
        createdAt: delivNow,
        createdBy: `${modifiedBy} via Mark Delivered Endpoint`,
      });
    }

    const containerUpdateOp: any = {
      $set: {
        container: canonicalContainer,
        status: nextDelivStatus,
        planStatus: isAllDelivered ? 'Delivered' : (existing?.planStatus || 'Finalized'),
        deliveryDate: formattedDelivery,
        daysToDeliver: daysToDeliver,
        isDelivered: isAllDelivered,
        manualDeliveryConfirmed: true,
        manualDeliveredAt: delivNow,
        manualDeliveredBy: modifiedBy,
        lastModifiedBy: modifiedBy,
        lastModifiedByRole: modifiedByRole,
      },
    };
    if (delivRemarksToPush.length > 0) {
      containerUpdateOp.$push = { remarks: { $each: delivRemarksToPush } };
    }

    const updatedContainer = await Container.findOneAndUpdate(
      { container: new RegExp(`^${escapedAlias}$`, 'i') },
      containerUpdateOp,
      { new: true, upsert: true }
    );

    // 6. Update shipments in MongoDB
    if (toDeliverShipments.length > 0) {
      const deliverIds = toDeliverShipments.map((s) => s._id);
      const shipDeliverOp: any = {
        $set: {
          status: 'Delivered',
          deliveryDate: formattedDelivery,
          daysToDeliver: daysToDeliver,
          isDelivered: true,
          lastModifiedBy: modifiedBy,
          lastModifiedByRole: modifiedByRole,
        },
      };
      if (delivRemarksToPush.length > 0) {
        shipDeliverOp.$push = { containerRemarks: { $each: delivRemarksToPush } };
      }
      await Shipment.updateMany(
        { _id: { $in: deliverIds } },
        shipDeliverOp
      );
    }

    if (toExcludeShipments.length > 0) {
      const excludeIds = toExcludeShipments.map((s) => s._id);
      await Shipment.updateMany(
        { _id: { $in: excludeIds } },
        {
          $set: {
            status: 'In Transit (Undelivered / Excluded)',
            deliveryDate: '',
            isDelivered: false,
          },
        }
      );
    }

    // 7. Update WarehouseReceipt collection (Scoped by receiptId and warehouse)
    const WarehouseReceipt = (await import('@/models/WarehouseReceipt')).default;
    for (const s of toDeliverShipments) {
      let whQuery: any = null;
      if (s.receiptId) {
        whQuery = { _id: s.receiptId };
      } else if (s.receipt) {
        whQuery = {
          receipt: new RegExp(`^${s.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        };
        if (s.warehouse) {
          whQuery.warehouse = new RegExp(`^${s.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        }
      }
      if (!whQuery) continue;

      const whDoc: any = await WarehouseReceipt.findOne(whQuery);

      const allShipmentsForReceipt = await Shipment.find({
        $or: [
          ...(s.receiptId ? [{ receiptId: s.receiptId }] : []),
          {
            receipt: new RegExp(`^${(s.receipt || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            warehouse: new RegExp(`^${(s.warehouse || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
          },
        ],
      }).lean();

      const deliveredShipments = allShipmentsForReceipt.filter((ship: any) => Boolean(ship.isDelivered));
      const undeliveredShipments = allShipmentsForReceipt.filter((ship: any) => !ship.isDelivered);
      const deliveredCartons = deliveredShipments.reduce((sum: number, ship: any) => sum + (parseInt(String(ship.quantity || 0), 10) || 0), 0);

      const totalReceiptQty = whDoc ? Number(whDoc.quantity || 0) : deliveredCartons;
      const remainingWarehouseStock = whDoc ? Math.max(0, totalReceiptQty - (whDoc.loadedQuantity || 0)) : 0;

      const isFullyDelivered = undeliveredShipments.length === 0 && remainingWarehouseStock === 0 && deliveredCartons >= totalReceiptQty && totalReceiptQty > 0;

      if (isFullyDelivered) {
        await WarehouseReceipt.findOneAndUpdate(
          whQuery,
          {
            $set: {
              deliveryDate: formattedDelivery,
              isDelivered: true,
              status: 'Delivered',
              stockstatus: 'Delivered',
            },
          }
        );
      } else {
        await WarehouseReceipt.findOneAndUpdate(
          whQuery,
          {
            $set: {
              deliveryDate: formattedDelivery,
              isDelivered: false,
              status: 'Partially Delivered',
              stockstatus: 'Partially Delivered',
            },
          }
        );
      }
    }

    // Evict container from cache memory upon being marked delivered
    await invalidateContainerCache(cleanAlias);
    if (updatedContainer?.containerNumber) {
      await invalidateContainerCache(updatedContainer.containerNumber);
    }

    // Record Edit Log
    await recordEditLog(req, {
      action: 'UPDATE',
      entityType: 'Container',
      entityId: cleanAlias,
      description: `Marked container '${cleanAlias}' as ${isAllDelivered ? 'Delivered' : 'Partially Delivered'} on ${formattedDelivery}`,
      details: {
        container: cleanAlias,
        deliveryDate: formattedDelivery,
        isDelivered: isAllDelivered,
        deliveredShipmentsCount: toDeliverShipments.length,
        excludedShipmentsCount: toExcludeShipments.length,
      },
      username: modifiedBy,
      role: modifiedByRole,
    });

    // Notify party of delivered container & shipments via Web Push & Telegram
    const deliveredReceiptNos = toDeliverShipments.map((s) => s.receipt).filter(Boolean);
    notifyWebPushOfDelivery({
      container: cleanAlias,
      containerNumber: updatedContainer?.containerNumber,
      deliveryDate: formattedDelivery,
      receiptNos: deliveredReceiptNos,
    }).catch((err) => console.error('[Deliver] Web push error:', err));

    notifyTelegramOfDelivery({
      container: cleanAlias,
      containerNumber: updatedContainer?.containerNumber,
      deliveryDate: formattedDelivery,
      receiptNos: deliveredReceiptNos,
    }).catch((err) => console.error('[Deliver] Telegram error:', err));

    // Queue anti-ban WhatsApp delivery updates ONLY to 100%-verified 1-on-1 personal/receipt-linked parties (never groups!)
    enqueueContainerDeliveredNotifications({
      container: cleanAlias,
      deliveryDate: formattedDelivery,
      receiptNos: deliveredReceiptNos,
    }).catch((err) => console.error('[Deliver] WhatsApp queue error:', err));

    return NextResponse.json({
      success: true,
      message: isAllDelivered
        ? `Container '${cleanAlias}' marked as Delivered on ${formattedDelivery} (${
            daysToDeliver !== null ? `${daysToDeliver} days turnaround` : 'Delivery recorded'
          })`
        : `Container '${cleanAlias}' marked as Partially Delivered on ${formattedDelivery}. (${toDeliverShipments.length} delivered, ${toExcludeShipments.length} receipt items excluded).`,
      container: updatedContainer,
      updatedShipmentsCount: toDeliverShipments.length,
      excludedShipmentsCount: toExcludeShipments.length,
    });
  } catch (error: any) {
    console.error('Error in /api/containers/deliver:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to update container delivery status' },
      { status: 500 }
    );
  }
}
