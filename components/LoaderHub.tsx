'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { useAppDispatch, useAppSelector } from '@/store/hooks';
import {
  fetchWarehouseReceipts,
  fetchLoadingPlans,
  createLoadingPlan,
  allocateReceiptSplit,
  deallocateItem,
  finalizeAndAllotContainer,
  markContainerDelivered,
  deleteWarehouseReceipt,
  bulkDeleteWarehouseReceipts,
  bulkEditWarehouseReceipts,
  editSingleWarehouseReceipt,
  setSelectedWarehouse,
  setStatusFilter,
  setSearchTerm,
  setActivePlan,
  openSplitModal,
  closeSplitModal,
  openAllotModal,
  closeAllotModal,
  clearActionMessage,
  demapActualContainer,
  alterContainer,
  deleteLoadingPlan,
  deleteWarehouse,
  updateWarehouse,
  transferWarehouseGoods,
  unloadContainer,
  fetchUploadHistory,
  deleteUploadBatch,
  saveRateOfGoods,
  WarehouseReceiptItem,
  LoadingPlanItem,
  UploadHistoryItem,
} from '@/store/loadingPlanSlice';
import {
  Warehouse,
  Boxes,
  Truck,
  Plus,
  Split,
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  AlertCircle,
  Info,
  Search,
  RefreshCw,
  X,
  Package,
  ArrowRight,
  ArrowDownLeft,
  ShieldCheck,
  ChevronRight,
  Trash2,
  Layers,
  MapPin,
  Calendar,
  Anchor,
  FileSpreadsheet,
  Upload,
  Pencil,
  CheckSquare,
  Square,
  Check,
  SlidersHorizontal,
  History,
  FileText,
  Download,
  RotateCcw,
  Zap,
  MessageSquare,
  Calculator,
  Tag,
  Coins,
  Cpu,
  BarChart3,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import PartyArrivalNotifications from '@/components/PartyArrivalNotifications';
import MlLoadingPlanPredictor from '@/components/MlLoadingPlanPredictor';
import LoadingAnalyticsDashboard from '@/components/LoadingAnalyticsDashboard';
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getPaginationRowModel,
  flexRender,
  ColumnDef,
  SortingState,
} from '@tanstack/react-table';
import { formatGlobalDate } from '@/lib/dateUtils';
import { translateCommodity, translatePackaging, translateWarehouse, translateMark } from '@/lib/translate';

const SHIPPING_CARRIERS = [
  'MSC',
  'MAERSK',
  'CMA_CGM',
  'HAPAG_LLOYD',
  'COSCO',
  'ONE',
  'EVERGREEN',
  'YANG_MING',
  'HMM',
  'ZIM',
  'PIL',
];

// No hardcoded warehouses; user creates and manages China warehouses dynamically
const DEFAULT_CHINA_WAREHOUSES: string[] = ['ALL'];

interface LoaderHubProps {
  readOnly?: boolean;
}

export default function LoaderHub({ readOnly = false }: LoaderHubProps = {}) {
  const dispatch = useAppDispatch();
  const {
    warehouseReceipts,
    loadingPlans,
    loading,
    error,
    selectedWarehouse,
    statusFilter,
    searchTerm,
    activePlan,
    isSplitModalOpen,
    activeReceiptForSplit,
    targetContainerForSplit,
    isAllotModalOpen,
    activePlanForAllot,
    actionLoading,
    actionMessage,
    uploadHistory,
    uploadHistoryLoading,
  } = useAppSelector((state) => state.loadingPlan);

  const [activeSubTab, setActiveSubTab] = useState<'stock' | 'plans' | 'uploads' | 'notifications' | 'ml-predictor' | 'analytics-charts'>('stock');
  const [analyticsFocusSection, setAnalyticsFocusSection] = useState<
    'risk-analysis' | 'warehouse-stock' | 'if-loaded' | 'fifo-time' | 'model-learning' | 'scenarios' | null
  >(null);
  const [notificationReceiptDate, setNotificationReceiptDate] = useState<string>('');

  // Dynamic Shipping Carriers state
  const [dynamicCarriers, setDynamicCarriers] = useState<string[]>(SHIPPING_CARRIERS);
  useEffect(() => {
    fetch('/api/admin/shipping-lines')
      .then((r) => r.json())
      .then((d) => {
        if (d && d.success && Array.isArray(d.shippingLines)) {
          const names = d.shippingLines.filter((l: any) => l.active !== false).map((l: any) => l.name);
          if (names.length > 0) setDynamicCarriers(names);
        }
      })
      .catch(() => {});
  }, []);

  // Local state for Create Plan modal
  const [isCreatePlanOpen, setIsCreatePlanOpen] = useState(false);
  const [newPlanAlias, setNewPlanAlias] = useState('');
  const [newPlanWarehouse, setNewPlanWarehouse] = useState('');

  // Local state for Split modal inputs
  const [selectedPlanForAllocation, setSelectedPlanForAllocation] = useState('');
  const [splitQuantityInput, setSplitQuantityInput] = useState<number | ''>('');
  const [splitWeightInput, setSplitWeightInput] = useState('');
  const [splitVolumeInput, setSplitVolumeInput] = useState('');
  const [splitItemNameInput, setSplitItemNameInput] = useState('');

  // Local state for Allot modal inputs
  const [allotSelectedContainer, setAllotSelectedContainer] = useState('');
  const [actualContainerNoInput, setActualContainerNoInput] = useState('');
  const [allotCarrierInput, setAllotCarrierInput] = useState('MSC');
  const [loadingDateInput, setLoadingDateInput] = useState('');
  const [destinationInput, setDestinationInput] = useState('Nhava Sheva / Mundra, India');
  const [autoSyncEtaChecked, setAutoSyncEtaChecked] = useState(false);

  // Local state for Inward Goods Receipt (Direct Entry from Party)
  const [isReceiveModalOpen, setIsReceiveModalOpen] = useState(false);
  const [receiveReceipt, setReceiveReceipt] = useState('');
  const [receiveParty, setReceiveParty] = useState('');
  const [receiveWarehouse, setReceiveWarehouse] = useState('');
  const [receiveDate, setReceiveDate] = useState(new Date().toISOString().split('T')[0]);
  const [receiveQuantity, setReceiveQuantity] = useState<number | ''>('');
  const [receiveCommodity, setReceiveCommodity] = useState('');
  const [receiveWeight, setReceiveWeight] = useState('');
  const [receiveVolume, setReceiveVolume] = useState('');
  const [receiveMainMark, setReceiveMainMark] = useState('');
  const [receiveSubMark, setReceiveSubMark] = useState('');
  const [receivePackaging, setReceivePackaging] = useState('Carton');
  const [receiveWarehouseEntry, setReceiveWarehouseEntry] = useState('');
  const [receiveNotes, setReceiveNotes] = useState('');
  const [receiveAssignToPlan, setReceiveAssignToPlan] = useState(false);
  const [receiveLoadingPlan, setReceiveLoadingPlan] = useState('');
  const [isReceivingGoods, setIsReceivingGoods] = useState(false);

  // Dedicated state for Quick Add/Adjust Godown Stock modal (adding or reducing pieces, KG, CBM)
  const [addStockReceipt, setAddStockReceipt] = useState<WarehouseReceiptItem | null>(null);
  const [addStockQuantityInput, setAddStockQuantityInput] = useState<string>('');
  const [addStockWeightInput, setAddStockWeightInput] = useState<string>('');
  const [addStockVolumeInput, setAddStockVolumeInput] = useState<string>('');
  const [isSubmittingAddStock, setIsSubmittingAddStock] = useState(false);

  const handleOpenAddStock = (r: WarehouseReceiptItem) => {
    setAddStockReceipt(r);
    setAddStockQuantityInput('');
    setAddStockWeightInput('');
    setAddStockVolumeInput('');
  };

  const handleConfirmAddStock = async () => {
    if (!addStockReceipt) return;

    const deltaQty = addStockQuantityInput.trim() !== '' ? parseInt(addStockQuantityInput.trim(), 10) : 0;
    const deltaWt = addStockWeightInput.trim() !== '' ? parseFloat(addStockWeightInput.trim()) : 0;
    const deltaVol = addStockVolumeInput.trim() !== '' ? parseFloat(addStockVolumeInput.trim()) : 0;

    if (isNaN(deltaQty)) {
      alert('Please enter a valid integer for Cartons (e.g. 2 to add, -2 to reduce).');
      return;
    }
    if (isNaN(deltaWt)) {
      alert('Please enter a valid number for Weight (e.g. 10 to add, -5 to reduce).');
      return;
    }
    if (isNaN(deltaVol)) {
      alert('Please enter a valid number for Volume (e.g. 0.5 to add, -0.2 to reduce).');
      return;
    }

    if (deltaQty === 0 && deltaWt === 0 && deltaVol === 0) {
      alert('Please enter at least one adjustment value (CTN, KG, or CBM) to add (+) or reduce (-).');
      return;
    }

    const curTotalQty = addStockReceipt.quantity || 0;
    const curLoaded = addStockReceipt.loadedQuantity || 0;
    const newTotalQty = curTotalQty + deltaQty;

    if (newTotalQty < curLoaded) {
      alert(
        `Cannot reduce total quantity below already loaded/delivered amount (${curLoaded} CTN).\n` +
        `Currently recorded: ${curTotalQty} CTN\n` +
        `Already loaded: ${curLoaded} CTN\n` +
        `Maximum you can reduce: ${curTotalQty - curLoaded} CTN.`
      );
      return;
    }
    if (newTotalQty < 0) {
      alert('Total quantity cannot be less than 0.');
      return;
    }

    const curWt = parseFloat(String(addStockReceipt.weight || 0)) || 0;
    const newWt = Math.round((curWt + deltaWt) * 1000) / 1000;
    if (newWt < 0) {
      alert(`Total weight cannot be negative. Current weight is ${curWt} KG.`);
      return;
    }

    const curVol = parseFloat(String(addStockReceipt.volume || 0)) || 0;
    const newVol = Math.round((curVol + deltaVol) * 1000) / 1000;
    if (newVol < 0) {
      alert(`Total volume cannot be negative. Current volume is ${curVol} CBM.`);
      return;
    }

    setIsSubmittingAddStock(true);
    try {
      const res = await fetch('/api/warehouse/receipts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          receipt: addStockReceipt.receipt,
          warehouse: addStockReceipt.warehouse,
          quantity: deltaQty,
          addedWeight: deltaWt !== 0 ? deltaWt : undefined,
          addedVolume: deltaVol !== 0 ? deltaVol : undefined,
          appendStock: true,
          addFoundStock: true,
          date: addStockReceipt.date || new Date().toISOString().split('T')[0],
          commodity: addStockReceipt.commodity || addStockReceipt.english || addStockReceipt.chinese || '',
          packaging: addStockReceipt.packaging || 'Carton',
          mainMarka: addStockReceipt.mainMarka || '',
          subMarka: addStockReceipt.subMarka || '',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to adjust stock');

      const parts = [];
      if (deltaQty !== 0) parts.push(deltaQty > 0 ? `+${deltaQty} CTN` : `${deltaQty} CTN`);
      if (deltaWt !== 0) parts.push(deltaWt > 0 ? `+${deltaWt} KG` : `${deltaWt} KG`);
      if (deltaVol !== 0) parts.push(deltaVol > 0 ? `+${deltaVol} CBM` : `${deltaVol} CBM`);

      alert(data.message || `Successfully adjusted stock (${parts.join(', ')}) for Receipt #${addStockReceipt.receipt}. Total is now ${newTotalQty} CTN.`);
      setAddStockReceipt(null);
      setAddStockQuantityInput('');
      setAddStockWeightInput('');
      setAddStockVolumeInput('');
      dispatch(fetchWarehouseReceipts());
      dispatch(fetchLoadingPlans());
    } catch (err: any) {
      alert(err.message || 'Failed to adjust stock');
    } finally {
      setIsSubmittingAddStock(false);
    }
  };

  // Multi-item inputs for Manual Goods Received Entry
  const [receiveItems, setReceiveItems] = useState<Array<{
    id: string;
    itemName: string;
    quantity: number | '';
    packaging: string;
    weight: string;
    volume: string;
  }>>([
    { id: '1', itemName: '', quantity: '', packaging: 'Carton', weight: '', volume: '' },
  ]);

  const handleAddReceiveItem = () => {
    setReceiveItems((prev) => [
      ...prev,
      { id: String(Date.now()), itemName: '', quantity: '', packaging: 'Carton', weight: '', volume: '' },
    ]);
  };

  const handleRemoveReceiveItem = (id: string) => {
    if (receiveItems.length <= 1) return;
    setReceiveItems((prev) => prev.filter((it) => it.id !== id));
  };

  const handleUpdateReceiveItem = (id: string, field: string, value: any) => {
    setReceiveItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, [field]: value } : it))
    );
  };

  const receiveItemsTotalQty = useMemo(() => {
    return receiveItems.reduce((sum, it) => {
      const q = typeof it.quantity === 'number' ? it.quantity : parseInt(String(it.quantity || 0), 10) || 0;
      return sum + q;
    }, 0);
  }, [receiveItems]);

  // Dedicated State & Handlers for Rate of Goods & Multi-Item Cargo Breakdown (CTN, CBM, Weight, Rate, Cost, Remarks)
  const [isRateModalOpen, setIsRateModalOpen] = useState(false);
  const [rateCargoTarget, setRateCargoTarget] = useState<any>(null);
  const [rateModalItems, setRateModalItems] = useState<Array<{
    id: string;
    name: string;
    rate: string;
    rateUnit: 'CTN' | 'CBM' | 'KG' | 'Fixed';
    ctn: number | '';
    cbm: string;
    weight: string;
    cost: string;
    remarks: string;
  }>>([]);
  const [rateModalFixedRate, setRateModalFixedRate] = useState<string>('');
  const [rateModalIsFixed, setRateModalIsFixed] = useState<boolean>(false);
  const [rateModalRemarks, setRateModalRemarks] = useState<string>('');
  const [isSavingRateOfGoods, setIsSavingRateOfGoods] = useState<boolean>(false);

  const handleOpenRateModal = (itemOrReceipt: any) => {
    setRateCargoTarget(itemOrReceipt);

    const existingGoods =
      itemOrReceipt.goodsItems && Array.isArray(itemOrReceipt.goodsItems) && itemOrReceipt.goodsItems.length > 0
        ? itemOrReceipt.goodsItems
        : itemOrReceipt.items && Array.isArray(itemOrReceipt.items) && itemOrReceipt.items.length > 0
        ? itemOrReceipt.items
        : null;

    const baseName =
      itemOrReceipt.name ||
      itemOrReceipt.itemName ||
      itemOrReceipt.english ||
      itemOrReceipt.commodity ||
      itemOrReceipt.chinese ||
      'Cargo Goods';
    const baseCtn =
      typeof itemOrReceipt.quantity === 'number'
        ? itemOrReceipt.quantity
        : parseInt(String(itemOrReceipt.quantity || 0), 10) || '';
    const baseCbm = itemOrReceipt.volume || itemOrReceipt.cbm || '';
    const baseWeight = itemOrReceipt.weight || '';
    const baseRate = itemOrReceipt.rate !== undefined && itemOrReceipt.rate !== '' ? String(itemOrReceipt.rate) : '';
    const baseRemarks = itemOrReceipt.remarks || itemOrReceipt.notes || '';

    if (existingGoods && existingGoods.length > 0) {
      setRateModalItems(
        existingGoods.map((g: any, idx: number) => ({
          id: g._id ? String(g._id) : `rate-item-${Date.now()}-${idx}`,
          name: g.name || g.itemName || baseName,
          rate: g.rate !== undefined && g.rate !== '' ? String(g.rate) : baseRate,
          rateUnit: (g.rateUnit as any) || 'CTN',
          ctn:
            g.ctn !== undefined && g.ctn !== ''
              ? g.ctn
              : g.quantity !== undefined && g.quantity !== ''
              ? g.quantity
              : '',
          cbm: g.cbm !== undefined ? String(g.cbm) : g.volume !== undefined ? String(g.volume) : '',
          weight: g.weight !== undefined ? String(g.weight) : '',
          cost: g.cost !== undefined ? String(g.cost) : '',
          remarks: g.remarks || '',
        }))
      );
    } else {
      setRateModalItems([
        {
          id: `rate-item-${Date.now()}-0`,
          name: baseName,
          rate: baseRate,
          rateUnit: 'CTN',
          ctn: baseCtn,
          cbm: baseCbm ? String(baseCbm) : '',
          weight: baseWeight ? String(baseWeight) : '',
          cost: itemOrReceipt.cost !== undefined && itemOrReceipt.cost !== '' ? String(itemOrReceipt.cost) : itemOrReceipt.totalCost !== undefined ? String(itemOrReceipt.totalCost) : '',
          remarks: baseRemarks,
        },
      ]);
    }

    setRateModalFixedRate(baseRate);
    setRateModalIsFixed(Boolean(itemOrReceipt.rateFixed));
    setRateModalRemarks(baseRemarks);
    setIsRateModalOpen(true);
  };

  const handleAddRateItem = () => {
    const baseName =
      rateCargoTarget?.name ||
      rateCargoTarget?.itemName ||
      rateCargoTarget?.english ||
      rateCargoTarget?.commodity ||
      '';
    setRateModalItems((prev) => [
      ...prev,
      {
        id: `rate-item-${Date.now()}-${prev.length}`,
        name: prev.length === 0 && baseName ? baseName : '',
        rate: rateModalFixedRate || '',
        rateUnit: 'CTN',
        ctn: '',
        cbm: '',
        weight: '',
        cost: '',
        remarks: '',
      },
    ]);
  };

  const handleRemoveRateItem = (id: string) => {
    if (rateModalItems.length <= 1) return;
    setRateModalItems((prev) => prev.filter((it) => it.id !== id));
  };

  const handleUpdateRateItem = (
    id: string,
    field: string,
    value: any
  ) => {
    setRateModalItems((prev) =>
      prev.map((it) => {
        if (it.id !== id) return it;
        const updated: any = { ...it, [field]: value };

        // Auto-calculate cost when rate, rateUnit, ctn, cbm, or weight changes
        if (field !== 'cost') {
          const r = parseFloat(updated.rate);
          if (!isNaN(r) && r > 0) {
            let autoCost: number | null = null;
            if (updated.rateUnit === 'CTN') {
              const q = typeof updated.ctn === 'number' ? updated.ctn : parseFloat(String(updated.ctn));
              if (!isNaN(q) && q > 0) autoCost = r * q;
            } else if (updated.rateUnit === 'CBM') {
              const v = parseFloat(updated.cbm);
              if (!isNaN(v) && v > 0) autoCost = r * v;
            } else if (updated.rateUnit === 'KG') {
              const w = parseFloat(updated.weight);
              if (!isNaN(w) && w > 0) autoCost = r * w;
            } else if (updated.rateUnit === 'Fixed') {
              autoCost = r;
            }

            if (autoCost !== null) {
              updated.cost = String(Math.round(autoCost * 100) / 100);
            }
          }
        }
        return updated;
      })
    );
  };

  const totalRateItemsCtn = useMemo(() => {
    return rateModalItems.reduce(
      (sum, it) => sum + (typeof it.ctn === 'number' ? it.ctn : parseFloat(String(it.ctn || 0)) || 0),
      0
    );
  }, [rateModalItems]);

  const totalRateItemsCbm = useMemo(() => {
    return rateModalItems.reduce(
      (sum, it) => sum + (parseFloat(String(it.cbm || 0)) || 0),
      0
    );
  }, [rateModalItems]);

  const totalRateItemsWeight = useMemo(() => {
    return rateModalItems.reduce(
      (sum, it) => sum + (parseFloat(String(it.weight || 0)) || 0),
      0
    );
  }, [rateModalItems]);

  const totalRateItemsCost = useMemo(() => {
    return rateModalItems.reduce(
      (sum, it) => sum + (parseFloat(String(it.cost || 0)) || 0),
      0
    );
  }, [rateModalItems]);

  const handleSaveRateOfGoods = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rateCargoTarget) return;

    setIsSavingRateOfGoods(true);
    try {
      const formattedGoods = rateModalItems.map((it) => ({
        name: it.name.trim(),
        rate: it.rate.trim(),
        rateUnit: it.rateUnit,
        ctn: typeof it.ctn === 'number' ? it.ctn : parseInt(String(it.ctn || 0), 10) || 0,
        cbm: it.cbm.trim(),
        weight: it.weight.trim(),
        cost: it.cost.trim(),
        remarks: it.remarks.trim(),
      }));

      const finalRemarks = rateModalRemarks.trim() || formattedGoods.map((g) => g.remarks).filter(Boolean).join('; ');
      const isLabbler = Boolean(finalRemarks.length > 0 || formattedGoods.some((g) => g.remarks.length > 0));

      const totalCostNum = formattedGoods.reduce((sum, it) => sum + (parseFloat(it.cost) || 0), 0);

      const res = await dispatch(
        saveRateOfGoods({
          shipmentId: rateCargoTarget.container ? rateCargoTarget._id : undefined,
          receiptId: rateCargoTarget.receiptId || rateCargoTarget._id,
          receipt: rateCargoTarget.receipt,
          container: rateCargoTarget.container,
          warehouse: rateCargoTarget.warehouse,
          goodsItems: formattedGoods,
          rate: rateModalFixedRate.trim() || (formattedGoods[0]?.rate || ''),
          rateFixed: rateModalIsFixed,
          totalCost: totalCostNum > 0 ? String(totalCostNum) : (formattedGoods[0]?.cost || ''),
          remarks: finalRemarks,
          isLabblerGoods: isLabbler,
        })
      );

      if (saveRateOfGoods.fulfilled.match(res)) {
        setIsRateModalOpen(false);
        setRateCargoTarget(null);
        dispatch(fetchLoadingPlans());
        dispatch(fetchWarehouseReceipts());
      } else {
        alert((res.payload as string) || 'Failed to save rate of goods');
      }
    } finally {
      setIsSavingRateOfGoods(false);
    }
  };

  // Local state for Alter / Rename Container Database-Wide
  const [isAlterContainerOpen, setIsAlterContainerOpen] = useState(false);
  const [containerToAlter, setContainerToAlter] = useState<LoadingPlanItem | null>(null);
  const [alterContainerAlias, setAlterContainerAlias] = useState('');
  const [alterActualNumber, setAlterActualNumber] = useState('');
  const [alterShippingLine, setAlterShippingLine] = useState('MSC');
  const [alterWarehouse, setAlterWarehouse] = useState('');
  const [alterLoadingDate, setAlterLoadingDate] = useState('');
  const [alterShippedTo, setAlterShippedTo] = useState('Nhava Sheva / Mundra, India');
  const [alterAutoSync, setAlterAutoSync] = useState(false);
  const [alterEtaBufferDays, setAlterEtaBufferDays] = useState<number>(7);
  const [isSubmittingAlter, setIsSubmittingAlter] = useState(false);

  // Local state for Container-Wise Cargo Loading (Container-wise planning only)
  const [isContainerWiseLoadOpen, setIsContainerWiseLoadOpen] = useState(false);
  const [containerWisePlan, setContainerWisePlan] = useState<LoadingPlanItem | null>(null);
  const [containerWiseReceiptId, setContainerWiseReceiptId] = useState('');
  const [containerWiseReceiptSearch, setContainerWiseReceiptSearch] = useState('');
  const [containerWiseWarehouse, setContainerWiseWarehouse] = useState('ALL');
  const [isReceiptDropdownOpen, setIsReceiptDropdownOpen] = useState(false);
  const [containerWiseQuantity, setContainerWiseQuantity] = useState<number | ''>('');
  const [containerWiseWeight, setContainerWiseWeight] = useState('');
  const [containerWiseVolume, setContainerWiseVolume] = useState('');
  const [containerWiseItemName, setContainerWiseItemName] = useState('');
  const [isContainerWiseLoading, setIsContainerWiseLoading] = useState(false);
  const [verifyStatus, setVerifyStatus] = useState<'idle' | 'verified' | 'not_found' | 'multi_wh'>('idle');
  const [verifyMessage, setVerifyMessage] = useState('');

  // Refs for smooth Enter-Enter keyboard navigation
  const receiptInputRef = useRef<HTMLInputElement>(null);
  const warehouseSelectRef = useRef<HTMLSelectElement>(null);
  const ctnInputRef = useRef<HTMLInputElement>(null);
  const cbmInputRef = useRef<HTMLInputElement>(null);
  const weightInputRef = useRef<HTMLInputElement>(null);

  // Local state for Mark Delivered modal
  const [isDeliverModalOpen, setIsDeliverModalOpen] = useState(false);
  const [planToDeliver, setPlanToDeliver] = useState<LoadingPlanItem | null>(null);
  const [deliveryDateInput, setDeliveryDateInput] = useState(new Date().toISOString().split('T')[0]);
  const [excludedReceiptsForDelivery, setExcludedReceiptsForDelivery] = useState<Set<string>>(new Set());

  // Filter and Search for Loading Plans tab (including date-wise sorting for delivered)
  const [planFilterStatus, setPlanFilterStatus] = useState<'all' | 'active' | 'delivered'>('all');
  const [planSearchQuery, setPlanSearchQuery] = useState('');
  const [stockShowAllHistory, setStockShowAllHistory] = useState(false);
  const stockSearchInitRef = useRef(false);
  const [apiStats, setApiStats] = useState<any | null>(null);
  const [isSyncingPlanContainer, setIsSyncingPlanContainer] = useState<string | null>(null);

  // Local state for Chinese Excel Import Modal
  const [isExcelUploadOpen, setIsExcelUploadOpen] = useState(false);
  const [excelUploadType, setExcelUploadType] = useState<'stock' | 'plan'>('stock');
  const [excelTargetContainer, setExcelTargetContainer] = useState('');
  const [excelFile, setExcelFile] = useState<File | null>(null);
  const [excelUploadWarehouse, setExcelUploadWarehouse] = useState('');
  const [excelPreviewRows, setExcelPreviewRows] = useState<any[]>([]);
  const [excelTotalRows, setExcelTotalRows] = useState(0);
  const [excelHeaders, setExcelHeaders] = useState<string[]>([]);
  const [excelRawRows, setExcelRawRows] = useState<Record<string, any>[]>([]);
  const [excelColumnMapping, setExcelColumnMapping] = useState<Record<string, string>>({});
  const [isColumnMappingOpen, setIsColumnMappingOpen] = useState(true);
  const [isUploadingExcel, setIsUploadingExcel] = useState(false);
  const [excelUploadStatus, setExcelUploadStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [excelUploadResult, setExcelUploadResult] = useState<{
    savedCount: number;
    duplicateCount: number;
    duplicates: Array<{ receipt: string; warehouse?: string; row?: number; reason: string }>;
    missingCount: number;
    missingDetails: Array<{ row: number; reason: string }>;
    uploadId?: string;
    message: string;
  } | null>(null);

  // Exact Error Reporting & Downloadable CSV State
  const [uploadErrorDetails, setUploadErrorDetails] = useState<
    Array<{ row?: number; receipt?: string; warehouse?: string; errorType?: string; reason: string }>
  >([]);

  const downloadErrorReportCsv = (
    errors: Array<{ row?: number; receipt?: string; warehouse?: string; errorType?: string; reason: string }>,
    fileName: string = 'Upload_Error_Report.csv'
  ) => {
    if (!errors || errors.length === 0) return;
    const headers = ['Row Number', 'Receipt Number', 'Warehouse', 'Error Type', 'Exact Failure Reason'];
    const csvRows = [headers.join(',')];

    for (const err of errors) {
      const rowNum = err.row !== undefined ? String(err.row) : '—';
      const receipt = err.receipt ? `"${String(err.receipt).replace(/"/g, '""')}"` : '—';
      const warehouse = err.warehouse ? `"${String(err.warehouse).replace(/"/g, '""')}"` : '—';
      const errorType = err.errorType ? `"${String(err.errorType).replace(/"/g, '""')}"` : '"Validation Error"';
      const reason = `"${String(err.reason || '').replace(/"/g, '""')}"`;
      csvRows.push([rowNum, receipt, warehouse, errorType, reason].join(','));
    }

    const blob = new Blob([csvRows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', fileName);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // On-Demand 1-Click China Warehouse Receipt Fetching State
  const [isChinaFetchModalOpen, setIsChinaFetchModalOpen] = useState(false);
  const [chinaFetchReceiptCode, setChinaFetchReceiptCode] = useState('');
  const [chinaFetchWh, setChinaFetchWh] = useState('');
  const [isFetchingChinaReceipt, setIsFetchingChinaReceipt] = useState(false);
  const [chinaFetchResult, setChinaFetchResult] = useState<{
    type: 'success' | 'error';
    message: string;
    details?: any;
  } | null>(null);

  const handleQuickFetchFromChina = async (receiptCode: string, targetWh?: string) => {
    if (!receiptCode || !receiptCode.trim()) return;
    const cleanReceipt = receiptCode.trim();
    setIsFetchingChinaReceipt(true);
    setChinaFetchResult(null);
    try {
      const res = await fetch('/api/warehouse/china-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'fetch_receipt',
          receipt: cleanReceipt,
          warehouse: targetWh && targetWh !== 'ALL' ? targetWh : 'ALL',
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setChinaFetchResult({
          type: 'success',
          message: `Successfully fetched receipt #${cleanReceipt} (${data.receipt?.commodity || ''}) into ${data.warehouse} warehouse DB!`,
          details: data.receipt,
        });
        dispatch(fetchWarehouseReceipts());
        // Auto-remove matching receipt error rows from uploadErrorDetails
        setUploadErrorDetails((prev) => prev.filter((e) => e.receipt !== cleanReceipt));
      } else {
        setChinaFetchResult({
          type: 'error',
          message: data.error || `Failed to fetch receipt #${cleanReceipt} from China warehouse portal.`,
        });
      }
    } catch (err: any) {
      setChinaFetchResult({
        type: 'error',
        message: err.message || 'Network error fetching receipt from China portal.',
      });
    } finally {
      setIsFetchingChinaReceipt(false);
    }
  };

  // China Warehouse Parameter Comparison & Error Checking State
  const [isChinaAuditModalOpen, setIsChinaAuditModalOpen] = useState(false);
  const [isAuditingChina, setIsAuditingChina] = useState(false);
  const [auditMismatches, setAuditMismatches] = useState<any[]>([]);
  const [auditStatusMessage, setAuditStatusMessage] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);
  const [auditWhFilter, setAuditWhFilter] = useState<'ALL' | 'GZ' | 'YW'>('ALL');
  const [isResolvingMismatchId, setIsResolvingMismatchId] = useState<string | null>(null);
  const [isBulkAcceptingAll, setIsBulkAcceptingAll] = useState(false);

  const handleRunChinaAudit = async (period: '24h' | 'sunday' = '24h') => {
    setIsAuditingChina(true);
    setAuditStatusMessage(null);
    setIsChinaAuditModalOpen(true);
    try {
      // 1. Run live comparison engine
      await fetch('/api/warehouse/china-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: period === 'sunday' ? 'audit_sunday' : 'verify_24h',
          warehouse: 'ALL',
        }),
      });

      // 2. Fetch pending mismatches
      const mRes = await fetch('/api/warehouse/mismatches?status=PENDING&limit=200');
      const mData = await mRes.json();
      if (mData.success) {
        setAuditMismatches(mData.mismatches || []);
        if (mData.mismatches && mData.mismatches.length > 0) {
          setAuditStatusMessage({
            type: 'warning',
            message: `Comparison complete: Found ${mData.mismatches.length} discrepancy(ies) between Chinese Warehouse portal and Local DB stock for CBM, Weight, or Quantity.`,
          });
        } else {
          setAuditStatusMessage({
            type: 'success',
            message: 'All parameters match 100%! Local DB stock (CTN, CBM, Weight) is perfectly in sync with the Chinese warehouse portal.',
          });
        }
      } else {
        setAuditStatusMessage({
          type: 'error',
          message: mData.error || 'Failed to retrieve comparison discrepancies.',
        });
      }
    } catch (err: any) {
      setAuditStatusMessage({
        type: 'error',
        message: err.message || 'Error running Chinese warehouse comparison audit.',
      });
    } finally {
      setIsAuditingChina(false);
    }
  };

  const handleAcceptChinaMismatch = async (mismatchId: string) => {
    setIsResolvingMismatchId(mismatchId);
    try {
      const res = await fetch('/api/warehouse/mismatches', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: mismatchId, action: 'ACCEPT_CHINA' }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setAuditMismatches((prev) => prev.filter((m) => m._id !== mismatchId));
        dispatch(fetchWarehouseReceipts());
      } else {
        alert(data.error || 'Failed to accept China warehouse data');
      }
    } catch (err: any) {
      alert(err.message || 'Network error accepting China warehouse data');
    } finally {
      setIsResolvingMismatchId(null);
    }
  };

  const handleBulkAcceptAllChina = async () => {
    if (!confirm('Are you sure you want to update all local DB receipts with the Chinese warehouse portal data (Quantity, CBM, and Weight) as-is?')) {
      return;
    }
    setIsBulkAcceptingAll(true);
    try {
      const res = await fetch('/api/warehouse/mismatches', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bulkAction: 'ACCEPT_ALL_CHINA' }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setAuditMismatches([]);
        setAuditStatusMessage({
          type: 'success',
          message: data.message || 'All records successfully updated in DB from Chinese warehouse portal!',
        });
        dispatch(fetchWarehouseReceipts());
      } else {
        alert(data.error || 'Failed to bulk accept China warehouse records');
      }
    } catch (err: any) {
      alert(err.message || 'Network error during bulk accept');
    } finally {
      setIsBulkAcceptingAll(false);
    }
  };

  const handleKeepDbMismatch = async (mismatchId: string) => {
    setIsResolvingMismatchId(mismatchId);
    try {
      const res = await fetch('/api/warehouse/mismatches', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: mismatchId, action: 'KEEP_DB' }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setAuditMismatches((prev) => prev.filter((m) => m._id !== mismatchId));
        dispatch(fetchWarehouseReceipts());
      } else {
        alert(data.error || 'Failed to preserve DB data');
      }
    } catch (err: any) {
      alert(err.message || 'Network error preserving DB data');
    } finally {
      setIsResolvingMismatchId(null);
    }
  };

  // Upload Tracking & Deletion History State
  const [uploadSearchTerm, setUploadSearchTerm] = useState('');
  const [uploadTypeFilter, setUploadTypeFilter] = useState<'all' | 'stock' | 'plan'>('all');
  const [selectedDuplicatesModal, setSelectedDuplicatesModal] = useState<UploadHistoryItem | null>(null);

  // Live Carrier API Lookup State for Loading Date & ETA
  const [isLookingUpApi, setIsLookingUpApi] = useState(false);
  const [apiLookupStatus, setApiLookupStatus] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
    loadingDate?: string;
  } | null>(null);
  const [isLookingUpAlterApi, setIsLookingUpAlterApi] = useState(false);
  const [alterApiLookupStatus, setAlterApiLookupStatus] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
    loadingDate?: string;
  } | null>(null);

  // Process-Wise Deletion & Unload States
  const [receiptToUnmarkAndDelete, setReceiptToUnmarkAndDelete] = useState<{
    receipt: WarehouseReceiptItem;
    containers: Array<{ container: string; containerNumber?: string; quantity: number; shippingLine?: string }>;
  } | null>(null);
  const [containerToUnloadAndDelete, setContainerToUnloadAndDelete] = useState<LoadingPlanItem | null>(null);
  const [containerToUnloadGoods, setContainerToUnloadGoods] = useState<LoadingPlanItem | null>(null);
  const [warehouseToDeleteWithReceipts, setWarehouseToDeleteWithReceipts] = useState<{
    warehouse: string;
    count: number;
  } | null>(null);
  const [isDeletingProcess, setIsDeletingProcess] = useState(false);

  // Edit Warehouse Mode (rename vs merge into existing warehouse)
  const [editWarehouseMode, setEditWarehouseMode] = useState<'rename' | 'merge'>('rename');
  const [editWarehouseTargetMerge, setEditWarehouseTargetMerge] = useState('');

  // Multi-Selection State for China Warehouse Stock
  const [selectedReceiptIds, setSelectedReceiptIds] = useState<Set<string>>(new Set());

  // Bulk Delete Modal State
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false);
  const [forceBulkDelete, setForceBulkDelete] = useState(false);

  // Bulk Edit Modal State
  const [isBulkEditOpen, setIsBulkEditOpen] = useState(false);
  const [bulkEditWarehouse, setBulkEditWarehouse] = useState('');
  const [bulkEditParty, setBulkEditParty] = useState('');
  const [bulkEditDate, setBulkEditDate] = useState('');
  const [bulkEditPackaging, setBulkEditPackaging] = useState('');
  const [bulkEditCommodity, setBulkEditCommodity] = useState('');
  const [bulkEditMainMark, setBulkEditMainMark] = useState('');
  const [bulkEditSubMark, setBulkEditSubMark] = useState('');
  const [bulkEditNotes, setBulkEditNotes] = useState('');
  const [bulkFieldsToUpdate, setBulkFieldsToUpdate] = useState<Record<string, boolean>>({
    warehouse: false,
    party: false,
    date: false,
    packaging: false,
    commodity: false,
    marks: false,
    notes: false,
  });

  // Single Edit Modal State
  const [isSingleEditOpen, setIsSingleEditOpen] = useState(false);
  const [editingReceiptItem, setEditingReceiptItem] = useState<WarehouseReceiptItem | null>(null);
  const [editReceiptNumber, setEditReceiptNumber] = useState('');
  const [editParty, setEditParty] = useState('');
  const [singleEditWarehouse, setSingleEditWarehouse] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editQuantity, setEditQuantity] = useState<number | ''>('');
  const [editCommodity, setEditCommodity] = useState('');
  const [editPackaging, setEditPackaging] = useState('Carton');
  const [editMainMark, setEditMainMark] = useState('');
  const [editSubMark, setEditSubMark] = useState('');
  const [editWeight, setEditWeight] = useState('');
  const [editVolume, setEditVolume] = useState('');
  const [editNotes, setEditNotes] = useState('');

  // Multi-item inputs for Single Edit Modal
  const [editItems, setEditItems] = useState<Array<{
    id: string;
    itemName: string;
    quantity: number | '';
    packaging: string;
    weight: string;
    volume: string;
  }>>([]);

  const handleAddEditItem = () => {
    setEditItems((prev) => [
      ...prev,
      { id: String(Date.now()), itemName: '', quantity: '', packaging: 'Carton', weight: '', volume: '' },
    ]);
  };

  const handleRemoveEditItem = (id: string) => {
    if (editItems.length <= 1) return;
    setEditItems((prev) => prev.filter((it) => it.id !== id));
  };

  const handleUpdateEditItem = (id: string, field: string, value: any) => {
    setEditItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, [field]: value } : it))
    );
  };

  const editItemsTotalQty = useMemo(() => {
    return editItems.reduce((sum, it) => {
      const q = typeof it.quantity === 'number' ? it.quantity : parseInt(String(it.quantity || 0), 10) || 0;
      return sum + q;
    }, 0);
  }, [editItems]);

  // Dynamic China Warehouse Management
  const [dynamicWarehouses, setDynamicWarehouses] = useState<string[]>([]);
  const [isAddWarehouseModalOpen, setIsAddWarehouseModalOpen] = useState(false);
  const [newWarehouseName, setNewWarehouseName] = useState('');
  const [newWarehouseCity, setNewWarehouseCity] = useState('');
  const [newWarehouseCode, setNewWarehouseCode] = useState('');
  const [isCreatingWarehouse, setIsCreatingWarehouse] = useState(false);
  const [warehouseModalContext, setWarehouseModalContext] = useState<'filter' | 'receive' | 'plan' | 'excel' | 'alter' | 'bulkEdit' | 'singleEdit'>('filter');

  // Transfer Goods between Warehouses State
  const [isTransferGoodsOpen, setIsTransferGoodsOpen] = useState(false);
  const [transferFromWarehouse, setTransferFromWarehouse] = useState('');
  const [transferToWarehouse, setTransferToWarehouse] = useState('');
  const [transferMode, setTransferMode] = useState<'all' | 'selected'>('all');
  const [transferReceiptList, setTransferReceiptList] = useState<string[]>([]);
  const [isSubmittingTransfer, setIsSubmittingTransfer] = useState(false);

  // Real-time duplicate receipt detection warehouse-wise
  const receiveReceiptDuplicate = useMemo(() => {
    if (!receiveReceipt.trim() || !receiveWarehouse.trim()) return null;
    const cleanRec = receiveReceipt.trim().toLowerCase();
    const cleanWh = receiveWarehouse.trim().toLowerCase();
    return warehouseReceipts.find(
      (r) => (r.receipt || '').trim().toLowerCase() === cleanRec && (r.warehouse || '').trim().toLowerCase() === cleanWh
    );
  }, [receiveReceipt, receiveWarehouse, warehouseReceipts]);

  const singleEditReceiptDuplicate = useMemo(() => {
    if (!editReceiptNumber.trim() || !singleEditWarehouse.trim() || !editingReceiptItem) return null;
    const cleanR = editReceiptNumber.trim().toLowerCase();
    const cleanW = singleEditWarehouse.trim().toLowerCase();
    const curId = String(editingReceiptItem._id || (editingReceiptItem as any).id || '');
    return warehouseReceipts.find(
      (r) =>
        (r.receipt || '').trim().toLowerCase() === cleanR &&
        (r.warehouse || '').trim().toLowerCase() === cleanW &&
        String(r._id || (r as any).id || '') !== curId
    );
  }, [editReceiptNumber, singleEditWarehouse, editingReceiptItem, warehouseReceipts]);

  const fetchWarehouses = async () => {
    try {
      const res = await fetch('/api/warehouse');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.warehouses)) {
          setDynamicWarehouses(data.warehouses);
        }
      }
    } catch (err) {
      console.warn('Failed to load warehouses:', err);
    }
  };

  const fetchHubApiStats = async () => {
    try {
      const res = await fetch('/api/admin/jsoncargo-stats');
      if (res.ok) {
        const data = await res.json();
        if (!data.error) {
          setApiStats(data);
        }
      }
    } catch {}
  };

  useEffect(() => {
    fetchWarehouses();
    fetchHubApiStats();
  }, []);

  useEffect(() => {
    if (activeSubTab === 'uploads' && uploadHistory.length === 0) {
      dispatch(fetchUploadHistory());
    }
  }, [activeSubTab, uploadHistory.length, dispatch]);

  const handleCreateWarehouse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWarehouseName.trim()) {
      alert('Warehouse name is required');
      return;
    }
    const cleanLower = newWarehouseName.trim().toLowerCase();
    const existing = availableWarehouses.find((w) => w.toLowerCase() === cleanLower);
    if (existing) {
      alert(`Warehouse '${existing}' already exists. Duplicate warehouses (e.g. YW = yw = Yw) are not allowed.`);
      return;
    }
    setIsCreatingWarehouse(true);
    try {
      const res = await fetch('/api/warehouse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newWarehouseName.trim(),
          city: newWarehouseCity.trim(),
          code: newWarehouseCode.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create warehouse');

      const createdName = data.warehouse?.name || newWarehouseName.trim();
      setDynamicWarehouses((prev) => Array.from(new Set([...prev, createdName])));

      if (warehouseModalContext === 'receive') {
        setReceiveWarehouse(createdName);
      } else if (warehouseModalContext === 'plan') {
        setNewPlanWarehouse(createdName);
      } else if (warehouseModalContext === 'excel') {
        setExcelUploadWarehouse(createdName);
      } else if (warehouseModalContext === 'alter') {
        setAlterWarehouse(createdName);
      } else if (warehouseModalContext === 'bulkEdit') {
        setBulkEditWarehouse(createdName);
      } else if (warehouseModalContext === 'singleEdit') {
        setSingleEditWarehouse(createdName);
      } else {
        dispatch(setSelectedWarehouse(createdName));
      }

      setNewWarehouseName('');
      setNewWarehouseCity('');
      setNewWarehouseCode('');
      setIsAddWarehouseModalOpen(false);
      fetchWarehouses();
    } catch (err: any) {
      alert(err.message || 'Failed to create warehouse');
    } finally {
      setIsCreatingWarehouse(false);
    }
  };

  // Delete Warehouse with Process-Wise Validation
  const handleDeleteWarehouse = async (targetWh?: string | React.MouseEvent) => {
    const whToDelete = typeof targetWh === 'string' && targetWh ? targetWh : selectedWarehouse;
    if (!whToDelete || whToDelete === 'ALL') {
      alert('Please select a specific warehouse to delete.');
      return;
    }

    const inWh = warehouseReceipts.filter((r) => (r.warehouse || '').toLowerCase() === whToDelete.toLowerCase());
    if (inWh.length > 0) {
      setWarehouseToDeleteWithReceipts({ warehouse: whToDelete, count: inWh.length });
      return;
    }

    if (
      !confirm(
        `Are you sure you want to delete warehouse '${whToDelete}'?\n\nThis warehouse currently has 0 receipts mapped to it.`
      )
    ) {
      return;
    }
    const res = await dispatch(deleteWarehouse({ name: whToDelete }));
    if (deleteWarehouse.fulfilled.match(res)) {
      alert(res.payload?.message || `Warehouse '${whToDelete}' deleted successfully.`);
      fetchWarehouses();
      dispatch(fetchWarehouseReceipts());
      dispatch(fetchLoadingPlans());
      if (isEditWarehouseOpen) setIsEditWarehouseOpen(false);
    } else {
      alert((res.payload as string) || `Cannot delete warehouse '${whToDelete}'.`);
    }
  };

  const handleConfirmDeleteWarehouseWithReceipts = async () => {
    if (!warehouseToDeleteWithReceipts) return;
    setIsDeletingProcess(true);
    try {
      const res = await dispatch(
        deleteWarehouse({ name: warehouseToDeleteWithReceipts.warehouse, deleteAllReceiptsFirst: true })
      );
      if (deleteWarehouse.fulfilled.match(res)) {
        alert(res.payload?.message || `Warehouse '${warehouseToDeleteWithReceipts.warehouse}' and its receipts deleted successfully.`);
        setWarehouseToDeleteWithReceipts(null);
        fetchWarehouses();
        dispatch(fetchWarehouseReceipts());
        dispatch(fetchLoadingPlans());
        if (isEditWarehouseOpen) setIsEditWarehouseOpen(false);
      } else {
        alert((res.payload as string) || 'Failed to delete warehouse.');
      }
    } finally {
      setIsDeletingProcess(false);
    }
  };

  // Goods Transfer Handlers (Transfer between China warehouses)
  const handleOpenTransferModalForSelected = () => {
    const selectedReceipts = warehouseReceipts
      .filter((r) => selectedReceiptIds.has(r._id || r.receipt))
      .map((r) => r.receipt);
    if (selectedReceipts.length === 0) {
      alert('Please select at least one receipt to transfer.');
      return;
    }
    const firstItem = warehouseReceipts.find((r) => selectedReceiptIds.has(r._id || r.receipt));
    const srcWh = (selectedWarehouse !== 'ALL' ? selectedWarehouse : firstItem?.warehouse) || '';
    setTransferFromWarehouse(srcWh);
    const otherWh = availableWarehouses.find((w) => w !== 'ALL' && w.toLowerCase() !== srcWh.toLowerCase()) || '';
    setTransferToWarehouse(otherWh);
    setTransferMode('selected');
    setTransferReceiptList(selectedReceipts);
    setIsTransferGoodsOpen(true);
  };

  const handleOpenTransferModalForAll = (fromWh?: string) => {
    const userWhs = availableWarehouses.filter((w) => w !== 'ALL');
    const src = fromWh || (selectedWarehouse !== 'ALL' ? selectedWarehouse : userWhs[0] || '');
    setTransferFromWarehouse(src);
    const otherWh = userWhs.find((w) => w.toLowerCase() !== src.toLowerCase()) || '';
    setTransferToWarehouse(otherWh);
    setTransferMode('all');
    setTransferReceiptList([]);
    setIsTransferGoodsOpen(true);
  };

  const handleExecuteTransferGoods = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferFromWarehouse.trim()) {
      alert('Please select source warehouse');
      return;
    }
    if (!transferToWarehouse.trim()) {
      alert('Please select destination warehouse');
      return;
    }
    if (transferFromWarehouse.trim().toLowerCase() === transferToWarehouse.trim().toLowerCase()) {
      alert('Source and destination warehouses cannot be the same (YW = yw = Yw are identical).');
      return;
    }
    setIsSubmittingTransfer(true);
    try {
      const res = await dispatch(
        transferWarehouseGoods({
          fromWarehouse: transferFromWarehouse.trim(),
          toWarehouse: transferToWarehouse.trim(),
          receipts: transferMode === 'selected' ? transferReceiptList : undefined,
          transferAll: transferMode === 'all',
        })
      );
      if (transferWarehouseGoods.fulfilled.match(res)) {
        alert(res.payload?.message || 'Goods transferred successfully!');
        setIsTransferGoodsOpen(false);
        setSelectedReceiptIds(new Set());
        fetchWarehouses();
      } else {
        alert((res.payload as string) || 'Failed to transfer goods');
      }
    } catch (err: any) {
      alert(err.message || 'Transfer error');
    } finally {
      setIsSubmittingTransfer(false);
    }
  };

  // Edit / Rename / Merge Warehouse Handlers
  const [isEditWarehouseOpen, setIsEditWarehouseOpen] = useState(false);
  const [editWarehouseOldName, setEditWarehouseOldName] = useState('');
  const [editWarehouseNewName, setEditWarehouseNewName] = useState('');
  const [editWarehouseCity, setEditWarehouseCity] = useState('');
  const [editWarehouseCode, setEditWarehouseCode] = useState('');
  const [isSubmittingEditWarehouse, setIsSubmittingEditWarehouse] = useState(false);

  const handleOpenEditWarehouse = () => {
    if (!selectedWarehouse || selectedWarehouse === 'ALL') {
      alert('Please select a specific warehouse from the dropdown to edit its name.');
      return;
    }
    setEditWarehouseOldName(selectedWarehouse);
    setEditWarehouseNewName(selectedWarehouse);
    setEditWarehouseCity('');
    setEditWarehouseCode('');
    setEditWarehouseMode('rename');
    setEditWarehouseTargetMerge('');
    setIsEditWarehouseOpen(true);
  };

  const handleEditWarehouseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (editWarehouseMode === 'merge') {
      if (!editWarehouseTargetMerge.trim()) {
        alert('Please select an existing warehouse to merge into.');
        return;
      }
      if (editWarehouseTargetMerge.trim().toLowerCase() === editWarehouseOldName.trim().toLowerCase()) {
        alert('Cannot merge warehouse into itself. Please select a different existing warehouse.');
        return;
      }
      if (
        !confirm(
          `Are you sure you want to merge '${editWarehouseOldName}' into '${editWarehouseTargetMerge}'?\n\nAll receipts, containers, and shipments mapped to '${editWarehouseOldName}' will be moved to '${editWarehouseTargetMerge}', and '${editWarehouseOldName}' will be removed.`
        )
      ) {
        return;
      }
      setIsSubmittingEditWarehouse(true);
      try {
        const res = await dispatch(
          updateWarehouse({
            oldName: editWarehouseOldName,
            newName: editWarehouseTargetMerge.trim(),
            mergeWithExisting: true,
          })
        );
        if (updateWarehouse.fulfilled.match(res)) {
          alert(res.payload?.message || `Warehouse merged into '${editWarehouseTargetMerge.trim()}' successfully.`);
          setIsEditWarehouseOpen(false);
          fetchWarehouses();
          dispatch(fetchWarehouseReceipts());
          dispatch(fetchLoadingPlans());
        } else {
          alert((res.payload as string) || 'Failed to merge warehouse');
        }
      } finally {
        setIsSubmittingEditWarehouse(false);
      }
      return;
    }

    // Rename mode
    if (!editWarehouseNewName.trim()) {
      alert('New warehouse name is required.');
      return;
    }
    setIsSubmittingEditWarehouse(true);
    try {
      const res = await dispatch(
        updateWarehouse({
          oldName: editWarehouseOldName,
          newName: editWarehouseNewName.trim(),
          city: editWarehouseCity.trim(),
          code: editWarehouseCode.trim(),
        })
      );
      if (updateWarehouse.fulfilled.match(res)) {
        alert(res.payload?.message || `Warehouse renamed to '${editWarehouseNewName.trim()}' successfully.`);
        setIsEditWarehouseOpen(false);
        fetchWarehouses();
        dispatch(fetchWarehouseReceipts());
        dispatch(fetchLoadingPlans());
      } else {
        alert((res.payload as string) || 'Failed to update warehouse');
      }
    } finally {
      setIsSubmittingEditWarehouse(false);
    }
  };

  // Manual Goods Received Entry Handler (Direct Form Input, Not Via Excel Uploading)
  const handleReceiveGoodsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const userWhs = availableWarehouses.filter((w) => w !== 'ALL');
    if (userWhs.length === 0) {
      alert('Cannot enter received goods until at least one China warehouse is created. Please create a warehouse first.');
      setWarehouseModalContext('receive');
      setIsAddWarehouseModalOpen(true);
      return;
    }
    if (!receiveReceipt.trim()) {
      alert('Receipt number is strictly mandatory. Goods cannot be received without a receipt number.');
      return;
    }
    if (!receiveDate.trim()) {
      alert('Receipt date is strictly mandatory. Goods cannot be received without a receipt date.');
      return;
    }
    if (!receiveWarehouse.trim() || receiveWarehouse === 'ALL') {
      alert('Please select a valid China warehouse.');
      return;
    }
    // Multi-items calculation
    const validItems = receiveItems.filter((it) => it.itemName.trim() || it.quantity !== '');
    const itemsTotal = validItems.reduce(
      (sum, it) => sum + (typeof it.quantity === 'number' ? it.quantity : parseInt(String(it.quantity || 0), 10) || 0),
      0
    );
    const qtyNum = itemsTotal > 0
      ? itemsTotal
      : (typeof receiveQuantity === 'number' ? receiveQuantity : parseInt(String(receiveQuantity || 0), 10) || 0);

    if (isNaN(qtyNum) || qtyNum <= 0) {
      alert('Quantity must be a positive number greater than 0');
      return;
    }

    if (receiveAssignToPlan && !receiveLoadingPlan.trim()) {
      alert('Loading Plan Number (Internal Container Number) is mandatory when loading goods into a plan.');
      return;
    }

    const cleanRec = receiveReceipt.trim().toLowerCase();
    const cleanWh = receiveWarehouse.trim().toLowerCase();
    const existingRec = warehouseReceipts.find(
      (r) => (r.receipt || '').trim().toLowerCase() === cleanRec && (r.warehouse || '').trim().toLowerCase() === cleanWh
    );
    let appendStock = false;
    if (existingRec) {
      const confirmAdd = confirm(
        `Receipt #${receiveReceipt.trim()} already exists in ${receiveWarehouse.trim()} warehouse!\n\n` +
        `• Current Total: ${existingRec.quantity} CTN\n` +
        `• Loaded / Delivered: ${existingRec.loadedQuantity || 0} CTN\n` +
        `• Remaining in Stock: ${existingRec.remainingQuantity || 0} CTN\n\n` +
        `Were ${qtyNum} additional / remaining pieces found in the godown?\n\n` +
        `Click OK to ADD ${qtyNum} pieces to this receipt (New Total: ${(existingRec.quantity || 0) + qtyNum} CTN).\n` +
        `Click Cancel to cancel and enter a different receipt number.`
      );
      if (!confirmAdd) {
        return;
      }
      appendStock = true;
    }

    setIsReceivingGoods(true);
    try {
      const res = await fetch('/api/warehouse/receipts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          receipt: receiveReceipt.trim(),
          appendStock,
          addFoundStock: appendStock,
          party: receiveParty.trim(),
          warehouse: receiveWarehouse.trim(),
          date: receiveDate.trim(),
          warehouseEntry: receiveWarehouseEntry.trim(),
          quantity: qtyNum,
          commodity: receiveCommodity.trim() || (validItems.length > 0 ? validItems.map(it => `${it.itemName}${it.quantity ? ` (${it.quantity} CTN)` : ''}`).join(', ') : ''),
          packaging: receivePackaging.trim() || 'Carton',
          mainMarka: receiveMainMark.trim(),
          subMarka: receiveSubMark.trim(),
          weight: receiveWeight.trim(),
          volume: receiveVolume.trim(),
          notes: receiveNotes.trim(),
          items: validItems.map((it) => ({
            itemName: it.itemName.trim(),
            quantity: typeof it.quantity === 'number' ? it.quantity : parseInt(String(it.quantity || 0), 10) || 0,
            packaging: it.packaging.trim() || receivePackaging.trim() || 'Carton',
            weight: it.weight.trim(),
            volume: it.volume.trim(),
          })),
          loadIntoPlan: receiveAssignToPlan,
          loadingPlan: receiveAssignToPlan ? receiveLoadingPlan.trim().toUpperCase() : '',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save received goods');

      setIsReceiveModalOpen(false);
      setReceiveReceipt('');
      setReceiveParty('');
      setReceiveQuantity('');
      setReceiveCommodity('');
      setReceiveWeight('');
      setReceiveVolume('');
      setReceiveMainMark('');
      setReceiveSubMark('');
      setReceiveWarehouseEntry('');
      setReceiveNotes('');
      setReceiveItems([{ id: '1', itemName: '', quantity: '', packaging: 'Carton', weight: '', volume: '' }]);
      setReceiveAssignToPlan(false);
      setReceiveLoadingPlan('');
      dispatch(fetchWarehouseReceipts());
      dispatch(fetchLoadingPlans());
      alert(data.message || `Receipt '${receiveReceipt.trim()}' successfully recorded in ${receiveWarehouse}`);
    } catch (err: any) {
      alert(err.message || 'Failed to record received goods');
    } finally {
      setIsReceivingGoods(false);
    }
  };

  // Alter / Rename Container Database-Wide Handlers
  const handleOpenAlterModal = (plan: LoadingPlanItem) => {
    setContainerToAlter(plan);
    setAlterContainerAlias(plan.container);
    setAlterActualNumber(plan.containerNumber || '');
    setAlterShippingLine(plan.shippingLine || 'MSC');
    setAlterWarehouse(plan.warehouse || '');
    setAlterLoadingDate(plan.loadingDate || '');
    setAlterShippedTo(plan.shippedTo || 'Nhava Sheva / Mundra, India');
    setAlterEtaBufferDays(plan.etaBufferDays !== undefined ? plan.etaBufferDays : 7);
    setAlterAutoSync(false);
    setAlterApiLookupStatus(null);
    setIsLookingUpAlterApi(false);
    setIsAlterContainerOpen(true);
  };

  const handleAlterContainerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!containerToAlter) return;
    if (!alterContainerAlias.trim()) {
      alert('Container alias / identifier is required');
      return;
    }
    if (alterActualNumber.trim() && !alterLoadingDate.trim()) {
      alert('Loading Date is strictly mandatory when assigning an actual carrier container number.');
      return;
    }
    setIsSubmittingAlter(true);
    try {
      const res = await dispatch(
        alterContainer({
          oldContainer: containerToAlter.container,
          newContainer: alterContainerAlias.trim().toUpperCase(),
          containerNumber: alterActualNumber.trim(),
          shippingLine: alterShippingLine.trim(),
          warehouse: alterWarehouse.trim(),
          loadingDate: alterLoadingDate.trim(),
          shippedTo: alterShippedTo.trim(),
          autoSync: alterAutoSync,
          etaBufferDays: alterEtaBufferDays,
        })
      );
      if (alterContainer.fulfilled.match(res)) {
        setIsAlterContainerOpen(false);
        setContainerToAlter(null);
        dispatch(fetchLoadingPlans());
        dispatch(fetchWarehouseReceipts());
      }
    } finally {
      setIsSubmittingAlter(false);
    }
  };

  // De-map Actual Container from Plan Handler
  const handleDemapActual = async (plan: LoadingPlanItem) => {
    if (
      !confirm(
        `Are you sure you want to de-map carrier container '${plan.containerNumber}' from plan '${plan.container}'?\n\nThe container will be unallotted and return to Planning status.`
      )
    ) {
      return;
    }
    await dispatch(demapActualContainer({ container: plan.container }));
    dispatch(fetchLoadingPlans());
  };

  // Delete Loading Plan / Container Handler with Process Rule
  const handleDeletePlan = async (plan: LoadingPlanItem) => {
    if ((plan.shipmentCount && plan.shipmentCount > 0) || (plan.totalQuantity && plan.totalQuantity > 0)) {
      setContainerToUnloadAndDelete(plan);
      return;
    }
    if (
      !confirm(
        `Are you sure you want to delete container plan '${plan.container}'?\n\nThis action cannot be undone.`
      )
    ) {
      return;
    }
    const res = await dispatch(deleteLoadingPlan({ container: plan.container }));
    if (deleteLoadingPlan.fulfilled.match(res)) {
      alert(res.payload?.message || `Container '${plan.container}' deleted successfully.`);
      dispatch(fetchLoadingPlans());
    } else {
      alert((res.payload as string) || `Failed to delete container '${plan.container}'.`);
    }
  };

  const handleConfirmUnloadAndDeleteContainer = async () => {
    if (!containerToUnloadAndDelete) return;
    setIsDeletingProcess(true);
    try {
      const res = await dispatch(
        deleteLoadingPlan({ container: containerToUnloadAndDelete.container, unloadFirst: true })
      );
      if (deleteLoadingPlan.fulfilled.match(res)) {
        alert(res.payload?.message || `Container '${containerToUnloadAndDelete.container}' unloaded and deleted.`);
        setContainerToUnloadAndDelete(null);
        dispatch(fetchLoadingPlans());
        dispatch(fetchWarehouseReceipts());
      } else {
        alert((res.payload as string) || 'Failed to delete container.');
      }
    } finally {
      setIsDeletingProcess(false);
    }
  };

  // Unload All Cargo items from container back to China Warehouse stock
  const handleUnloadAllCargo = async (plan: LoadingPlanItem) => {
    if (
      !confirm(
        `Are you sure you want to unload ALL cargo items from container '${plan.container}'?\n\nAll ${plan.totalQuantity || 0} cartons will be restored back to available China Warehouse stock. The container itself will remain active.`
      )
    ) {
      return;
    }
    const res = await dispatch(unloadContainer({ container: plan.container }));
    if (unloadContainer.fulfilled.match(res)) {
      alert(res.payload?.message || `All cargo unloaded from container '${plan.container}'.`);
      setContainerToUnloadGoods(null);
      dispatch(fetchLoadingPlans());
      dispatch(fetchWarehouseReceipts());
    } else {
      alert((res.payload as string) || 'Failed to unload cargo from container.');
    }
  };

  // Warehouse receipts that have remaining stock available to load container-wise
  const availableReceiptsWithStock = useMemo(() => {
    return warehouseReceipts.filter((r) => {
      // Filter by selected containerWiseWarehouse if not 'ALL'
      if (
        containerWiseWarehouse &&
        containerWiseWarehouse !== 'ALL'
      ) {
        if (
          (r.warehouse || '').toUpperCase().trim() !==
          containerWiseWarehouse.toUpperCase().trim()
        ) {
          return false;
        }
      }
      const remaining = r.remainingQuantity !== undefined ? r.remainingQuantity : r.quantity - (r.loadedQuantity || 0);
      return remaining > 0;
    });
  }, [warehouseReceipts, containerWiseWarehouse]);

  // Currently selected receipt in Container-Wise load modal
  const selectedContainerWiseReceipt = useMemo(() => {
    if (!containerWiseReceiptId) return null;
    return (
      warehouseReceipts.find((r) => String(r._id) === String(containerWiseReceiptId)) ||
      null
    );
  }, [containerWiseReceiptId, warehouseReceipts]);

  // Filtered available receipts for container loading search combobox
  const filteredAvailableReceipts = useMemo(() => {
    if (!containerWiseReceiptSearch.trim()) return availableReceiptsWithStock;
    const q = containerWiseReceiptSearch.toLowerCase().trim();
    return availableReceiptsWithStock.filter(
      (r) =>
        r.receipt.toLowerCase().includes(q) ||
        (r.party || '').toLowerCase().includes(q) ||
        (r.english || r.commodity || '').toLowerCase().includes(q) ||
        (r.chinese || '').toLowerCase().includes(q) ||
        (r.warehouse || '').toLowerCase().includes(q)
    );
  }, [availableReceiptsWithStock, containerWiseReceiptSearch]);

  // Handle Verify Receipt Details
  const handleVerifyReceipt = (receiptNum?: string, whName?: string) => {
    const rawCode = (receiptNum !== undefined ? receiptNum : containerWiseReceiptSearch).trim();
    const rawWh = (whName !== undefined ? whName : containerWiseWarehouse).trim();
    if (!rawCode) {
      setVerifyStatus('idle');
      setVerifyMessage('');
      setContainerWiseReceiptId('');
      return;
    }

    const matches = warehouseReceipts.filter((r) => {
      const codeMatches = (r.receipt || '').toLowerCase() === rawCode.toLowerCase();
      if (!codeMatches) return false;
      if (rawWh && rawWh !== 'ALL') {
        return (r.warehouse || '').toLowerCase() === rawWh.toLowerCase();
      }
      return true;
    });

    if (matches.length === 1) {
      const found = matches[0];
      const rem = found.remainingQuantity !== undefined
        ? found.remainingQuantity
        : found.quantity - (found.loadedQuantity || 0);

      setContainerWiseReceiptId(String(found._id));
      if (found.warehouse) {
        setContainerWiseWarehouse(found.warehouse);
      }
      setContainerWiseQuantity(rem > 0 ? rem : '');
      setContainerWiseWeight(found.weight || '');
      setContainerWiseVolume(found.volume || '');
      setContainerWiseItemName(found.english || found.commodity || '');
      setContainerWiseReceiptSearch(found.receipt);
      setIsReceiptDropdownOpen(false);

      if (rem <= 0) {
        setVerifyStatus('not_found');
        setVerifyMessage(
          `Receipt #${found.receipt} exists in ${found.warehouse || 'Warehouse'}, but 0 CTN is available (${found.quantity} received, ${found.loadedQuantity || 0} already loaded/delivered).`
        );
        return;
      }

      setVerifyStatus('verified');
      setVerifyMessage(`✓ Receipt #${found.receipt} verified in ${found.warehouse || 'Warehouse'} stock (${rem} CTN available)`);
      setTimeout(() => {
        ctnInputRef.current?.focus();
      }, 100);
      return;
    }

    if (matches.length > 1) {
      setVerifyStatus('multi_wh');
      const whList = matches.map((r) => r.warehouse).join(', ');
      setVerifyMessage(`Receipt #${rawCode} exists in multiple warehouses: ${whList}. Please select the specific warehouse to verify.`);
      return;
    }

    // Check if receipt exists in another warehouse if specific warehouse was selected
    if (rawWh && rawWh !== 'ALL') {
      const otherWh = warehouseReceipts.find(
        (r) => (r.receipt || '').toLowerCase() === rawCode.toLowerCase()
      );
      if (otherWh) {
        setContainerWiseWarehouse(otherWh.warehouse);
        const remOther = otherWh.remainingQuantity !== undefined
          ? otherWh.remainingQuantity
          : otherWh.quantity - (otherWh.loadedQuantity || 0);

        setContainerWiseReceiptId(String(otherWh._id));
        setContainerWiseQuantity(remOther > 0 ? remOther : '');
        setContainerWiseWeight(otherWh.weight || '');
        setContainerWiseVolume(otherWh.volume || '');
        setContainerWiseItemName(otherWh.english || otherWh.commodity || '');
        setContainerWiseReceiptSearch(otherWh.receipt);
        setIsReceiptDropdownOpen(false);

        if (remOther <= 0) {
          setVerifyStatus('not_found');
          setVerifyMessage(
            `Receipt #${otherWh.receipt} found in '${otherWh.warehouse}' warehouse, but 0 CTN is available (${otherWh.quantity} received, ${otherWh.loadedQuantity || 0} already loaded/delivered).`
          );
          return;
        }

        setVerifyStatus('verified');
        setVerifyMessage(`✓ Receipt #${otherWh.receipt} verified in '${otherWh.warehouse}' warehouse stock (${remOther} CTN available)`);
        setTimeout(() => {
          ctnInputRef.current?.focus();
        }, 100);
        return;
      }
    }

    setVerifyStatus('not_found');
    setVerifyMessage(`Receipt #${rawCode} was not found in received warehouse inventory.`);
  };

  // Auto-proportionate weight and volume when quantity changes
  const handleContainerWiseQuantityChange = (newVal: string) => {
    if (newVal === '') {
      setContainerWiseQuantity('');
      return;
    }
    const qty = parseInt(newVal, 10);
    if (isNaN(qty)) {
      setContainerWiseQuantity('');
      return;
    }
    setContainerWiseQuantity(qty);

    if (selectedContainerWiseReceipt && qty > 0) {
      const totalQty = selectedContainerWiseReceipt.quantity || qty;
      const rawW = parseFloat(String(selectedContainerWiseReceipt.weight || '0').replace(/[^0-9.]/g, '')) || 0;
      const rawV = parseFloat(String(selectedContainerWiseReceipt.volume || '0').replace(/[^0-9.]/g, '')) || 0;
      if (totalQty > 0) {
        if (rawW > 0) {
          const propW = Math.round(((rawW * qty) / totalQty) * 100) / 100;
          setContainerWiseWeight(String(propW));
        }
        if (rawV > 0) {
          const propV = Math.round(((rawV * qty) / totalQty) * 1000) / 1000;
          setContainerWiseVolume(String(propV));
        }
      }
    }
  };

  // 1-Click Fetch receipt directly from China Warehouse portal if not in local DB
  const handleFetchReceiptFromChina = async (codeToFetch: string, whTarget: string) => {
    if (!codeToFetch.trim()) return;
    setIsFetchingChinaReceipt(true);
    try {
      const res = await fetch('/api/warehouse/china-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'fetch_receipt',
          receipt: codeToFetch.trim(),
          warehouse: whTarget !== 'ALL' ? whTarget : 'ALL',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Receipt #${codeToFetch} not found in China warehouse portal.`);
      }
      await dispatch(fetchWarehouseReceipts());
      alert(`✓ Receipt #${codeToFetch} successfully imported from China warehouse (${data.warehouse || whTarget})!`);
      handleVerifyReceipt(codeToFetch.trim(), data.warehouse || whTarget);
    } catch (err: any) {
      alert(err.message || 'Failed to fetch receipt from China warehouse');
    } finally {
      setIsFetchingChinaReceipt(false);
    }
  };

  // Open Container-Wise Load Modal
  const handleOpenContainerWiseLoad = (plan: LoadingPlanItem) => {
    setContainerWisePlan(plan);
    setContainerWiseReceiptSearch('');
    const defaultWh = plan.warehouse && plan.warehouse !== 'China Warehouse' ? plan.warehouse : 'ALL';
    setContainerWiseWarehouse(defaultWh);
    setIsReceiptDropdownOpen(false);
    setContainerWiseReceiptId('');
    setContainerWiseQuantity('');
    setContainerWiseWeight('');
    setContainerWiseVolume('');
    setContainerWiseItemName('');
    setVerifyStatus('idle');
    setVerifyMessage('');
    setIsContainerWiseLoadOpen(true);
    setTimeout(() => {
      receiptInputRef.current?.focus();
    }, 150);
  };

  // Submit Container-Wise Cargo Allocation
  const handleContainerWiseLoadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!containerWisePlan) return;
    if (!selectedContainerWiseReceipt) {
      alert('No received goods selected with available warehouse stock.');
      return;
    }
    const qtyNum =
      typeof containerWiseQuantity === 'number'
        ? containerWiseQuantity
        : parseInt(String(containerWiseQuantity || 0), 10);
    if (isNaN(qtyNum) || qtyNum <= 0) {
      alert('Please enter a valid positive quantity greater than 0.');
      return;
    }
    const maxAvail =
      selectedContainerWiseReceipt.remainingQuantity !== undefined
        ? selectedContainerWiseReceipt.remainingQuantity
        : selectedContainerWiseReceipt.quantity - (selectedContainerWiseReceipt.loadedQuantity || 0);

    if (qtyNum > maxAvail) {
      alert(
        `Cannot load ${qtyNum} units: Exceeds received warehouse stock (${maxAvail} remaining). You cannot load more goods than received.`
      );
      return;
    }

    setIsContainerWiseLoading(true);
    try {
      const res = await dispatch(
        allocateReceiptSplit({
          receipt: selectedContainerWiseReceipt.receipt,
          receiptId: selectedContainerWiseReceipt._id,
          warehouse: selectedContainerWiseReceipt.warehouse,
          container: containerWisePlan.container,
          quantityToLoad: qtyNum,
          weightToLoad: containerWiseWeight.trim(),
          volumeToLoad: containerWiseVolume.trim(),
          itemName: containerWiseItemName.trim(),
        })
      );
      if (allocateReceiptSplit.fulfilled.match(res)) {
        const loadedReceipt = selectedContainerWiseReceipt;
        const targetPlan = containerWisePlan;
        setIsContainerWiseLoadOpen(false);
        setContainerWisePlan(null);
        dispatch(fetchLoadingPlans());
        dispatch(fetchWarehouseReceipts());

        setTimeout(() => {
          handleOpenRateModal({
            receipt: loadedReceipt.receipt,
            receiptId: loadedReceipt._id,
            container: targetPlan.container,
            warehouse: loadedReceipt.warehouse,
            quantity: qtyNum,
            weight: containerWiseWeight.trim() || loadedReceipt.weight,
            volume: containerWiseVolume.trim() || loadedReceipt.volume,
            commodity: containerWiseItemName.trim() || loadedReceipt.commodity || loadedReceipt.english,
            english: containerWiseItemName.trim() || loadedReceipt.english,
            chinese: loadedReceipt.chinese,
            party: loadedReceipt.party,
            rate: loadedReceipt.rate,
            remarks: loadedReceipt.remarks || loadedReceipt.notes,
            goodsItems: loadedReceipt.goodsItems,
          });
        }, 250);
      }
    } finally {
      setIsContainerWiseLoading(false);
    }
  };

  // Live translation of commodity entered in Chinese
  const liveTranslation = useMemo(() => {
    return translateCommodity(receiveCommodity);
  }, [receiveCommodity]);

  // Initial load: Fast 15-day window for China Warehouse Stock (instant display) + Loading Plans
  useEffect(() => {
    dispatch(fetchWarehouseReceipts({ days: stockShowAllHistory ? 'all' : 15 }));
    dispatch(fetchLoadingPlans());
  }, [dispatch]);

  // Debounced server-side search across ALL receipts when user types Receipt #, Party, Marka, or Container
  useEffect(() => {
    if (!stockSearchInitRef.current) {
      stockSearchInitRef.current = true;
      return;
    }
    const q = searchTerm.trim();
    const timer = setTimeout(() => {
      if (q.length >= 2) {
        dispatch(fetchWarehouseReceipts({ search: q, days: 'all' }));
      } else if (q.length === 0) {
        dispatch(fetchWarehouseReceipts({ days: stockShowAllHistory ? 'all' : 15 }));
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [searchTerm, stockShowAllHistory, dispatch]);

  // Available warehouse list dynamically aggregated and strictly deduplicated case-insensitively (YW = yw = Yw = yW)
  const availableWarehouses = useMemo(() => {
    const map = new Map<string, string>();
    map.set('all', 'ALL');
    dynamicWarehouses.forEach((w) => {
      if (w && typeof w === 'string' && w.trim()) {
        const key = w.trim().toLowerCase();
        if (!map.has(key)) map.set(key, w.trim());
      }
    });
    warehouseReceipts.forEach((r) => {
      if (r.warehouse && typeof r.warehouse === 'string' && r.warehouse.trim()) {
        const key = r.warehouse.trim().toLowerCase();
        if (!map.has(key)) map.set(key, r.warehouse.trim());
      }
    });
    return Array.from(map.values());
  }, [warehouseReceipts, dynamicWarehouses]);

  // Synchronize initial selections to first user warehouse when available
  useEffect(() => {
    const userWhs = availableWarehouses.filter((w) => w !== 'ALL');
    if (userWhs.length > 0) {
      const firstWh = userWhs[0];
      setNewPlanWarehouse((prev) => (prev && userWhs.includes(prev) ? prev : firstWh));
      setReceiveWarehouse((prev) => (prev && userWhs.includes(prev) ? prev : firstWh));
      setAlterWarehouse((prev) => (prev && userWhs.includes(prev) ? prev : firstWh));
      setExcelUploadWarehouse((prev) => (prev && userWhs.includes(prev) ? prev : firstWh));
      setBulkEditWarehouse((prev) => (prev && userWhs.includes(prev) ? prev : firstWh));
      setSingleEditWarehouse((prev) => (prev && userWhs.includes(prev) ? prev : firstWh));
    }
  }, [availableWarehouses]);

  // Filtered Warehouse Stock
  const filteredReceipts = useMemo(() => {
    return warehouseReceipts.filter((r) => {
      // Warehouse filter
      if (selectedWarehouse !== 'ALL' && r.warehouse?.toLowerCase() !== selectedWarehouse.toLowerCase()) {
        return false;
      }
      // Status filter
      if (statusFilter !== 'all') {
        if (statusFilter === 'Received' || statusFilter === 'Received in Warehouse') {
          if (r.status !== 'Received' && r.status !== 'Received in Warehouse') return false;
        } else if (statusFilter === 'Delivered') {
          if (r.status !== 'Delivered' && !r.isDelivered) return false;
        } else if (statusFilter === 'Partially Delivered') {
          if (r.status !== 'Partially Delivered') return false;
        } else if (r.status !== statusFilter) {
          return false;
        }
      }
      // Search term
      if (searchTerm.trim()) {
        const s = searchTerm.toLowerCase();
        const matchReceipt = String(r.receipt || '').toLowerCase().includes(s);
        const matchParty = String(r.party || '').toLowerCase().includes(s);
        const matchWarehouse = String(r.warehouse || '').toLowerCase().includes(s);
        const matchEntry = String(r.warehouseEntry || '').toLowerCase().includes(s);
        const matchCommodity = String(r.commodity || '').toLowerCase().includes(s);
        const matchChinese = String(r.chinese || '').toLowerCase().includes(s);
        const matchEnglish = String(r.english || '').toLowerCase().includes(s);
        const matchMainMark = String(r.mainMarka || '').toLowerCase().includes(s);
        const matchSubMark = String(r.subMarka || '').toLowerCase().includes(s);
        const matchContainer = (r.containers || []).some(
          (c) => String(c.container || '').toLowerCase().includes(s) || String(c.containerNumber || '').toLowerCase().includes(s)
        );
        const matchItems = (r.items || []).some(
          (it) =>
            String(it.itemName || '').toLowerCase().includes(s) ||
            String(it.english || '').toLowerCase().includes(s) ||
            String(it.chinese || '').toLowerCase().includes(s)
        );
        if (!matchReceipt && !matchParty && !matchWarehouse && !matchEntry && !matchCommodity && !matchChinese && !matchEnglish && !matchMainMark && !matchSubMark && !matchContainer && !matchItems) {
          return false;
        }
      }
      return true;
    });
  }, [warehouseReceipts, selectedWarehouse, statusFilter, searchTerm]);

  // Stock summary metrics
  const metrics = useMemo(() => {
    let totalInward = 0;
    let totalLoaded = 0;
    let totalRemaining = 0;
    warehouseReceipts.forEach((r) => {
      totalInward += r.quantity || 0;
      totalLoaded += r.loadedQuantity || 0;
      totalRemaining += r.remainingQuantity !== undefined ? r.remainingQuantity : (r.quantity || 0) - (r.loadedQuantity || 0);
    });
    return {
      receiptCount: warehouseReceipts.length,
      totalInward,
      totalLoaded,
      totalRemaining,
      planCount: loadingPlans.length,
    };
  }, [warehouseReceipts, loadingPlans]);

  // Filtered and Date-Sorted Loading Plans (including dedicated view for Delivered containers)
  const filteredLoadingPlans = useMemo(() => {
    let list = [...loadingPlans];

    if (planFilterStatus === 'active') {
      list = list.filter((p) => !p.isDelivered && !(p.status && p.status.toLowerCase().includes('deliver')));
    } else if (planFilterStatus === 'delivered') {
      list = list.filter(
        (p) =>
          p.isDelivered ||
          (p.deliveryDate && p.deliveryDate.trim() && p.deliveryDate !== '—' && p.deliveryDate !== 'N/A' && p.deliveryDate !== 'In Transit') ||
          (p.status && p.status.toLowerCase().trim() === 'delivered')
      );
      // Date-wise sorting (newest delivery/loading date first)
      list.sort((a, b) => {
        const dA = new Date(a.deliveryDate || a.loadingDate || 0).getTime();
        const dB = new Date(b.deliveryDate || b.loadingDate || 0).getTime();
        return dB - dA;
      });
    }

    if (planSearchQuery.trim()) {
      const q = planSearchQuery.toLowerCase().trim();
      list = list.filter(
        (p) =>
          p.container.toLowerCase().includes(q) ||
          (p.containerNumber || '').toLowerCase().includes(q) ||
          (p.warehouse || '').toLowerCase().includes(q) ||
          (p.shippingLine || '').toLowerCase().includes(q) ||
          (p.items &&
            p.items.some(
              (item) =>
                (item.receipt || '').toLowerCase().includes(q) ||
                (item.party || '').toLowerCase().includes(q) ||
                (item.commodity || '').toLowerCase().includes(q) ||
                (item.english || '').toLowerCase().includes(q)
            ))
      );
    }
    return list;
  }, [loadingPlans, planFilterStatus, planSearchQuery]);

  // ─── DOWNLOAD EXCEL FUNCTIONS (WAREHOUSE STOCK & LOADING PLANS) ───
  const handleDownloadWarehouseExcel = (customItems?: WarehouseReceiptItem[]) => {
    const targetItems = customItems || filteredReceipts;
    if (!targetItems || targetItems.length === 0) {
      alert('No warehouse receipts available to export.');
      return;
    }

    const rows = targetItems.map((r, idx) => ({
      'S.No': idx + 1,
      'Date': r.date || '',
      'Receipt No': r.receipt || '',
      'Warehouse': r.warehouse || '',
      'Warehouse Entry': r.warehouseEntry || '',
      'Main Mark': r.mainMarka || '',
      'Sub Mark': r.subMarka || '',
      'Commodity (English)': r.english || r.commodity || '',
      'Commodity (Chinese)': r.chinese || '',
      'Packaging': r.packaging || 'Carton',
      'Total Received (CTN)': r.quantity ?? 0,
      'Loaded (CTN)': r.loadedQuantity ?? 0,
      'Remaining in Stock (CTN)': r.remainingQuantity !== undefined ? r.remainingQuantity : (r.quantity || 0) - (r.loadedQuantity || 0),
      'Total Weight (KG)': r.weight || '',
      'Remaining Weight (KG)': r.remainingWeight || '',
      'Total Volume (CBM)': r.volume || '',
      'Remaining Volume (CBM)': r.remainingVolume || '',
      'Loading Status': r.status || 'Received in Warehouse',
      'Stock Status': r.stockstatus || 'In Stock',
      'Party': r.party || '',
      'Phone': (r as any).phone || '',
      'Remarks': r.remarks || r.notes || '',
    }));

    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Warehouse Stock');
    const safeWh = (selectedWarehouse && selectedWarehouse !== 'ALL') ? selectedWarehouse.replace(/[^a-zA-Z0-9_-]/g, '_') : 'All_Warehouses';
    XLSX.writeFile(wb, `China_Warehouse_Stock_${safeWh}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const handleDownloadLoadingPlanExcel = (targetPlanContainer?: string) => {
    const planToExport = targetPlanContainer && targetPlanContainer !== 'ALL'
      ? loadingPlans.find((p) => p.container === targetPlanContainer)
      : activePlan || null;

    if (planToExport) {
      const items = planToExport.items || [];
      const rows = items.map((it: any, idx: number) => ({
        'S.No': idx + 1,
        'Receipt No': it.receipt || '',
        'Container Alias': planToExport.container,
        'Carrier Container': planToExport.containerNumber || 'Pending Allotment',
        'Shipping Line': planToExport.shippingLine || '',
        'Origin Warehouse': planToExport.warehouse || it.warehouse || '',
        'Main Mark': it.mainMarka || '',
        'Sub Mark': it.subMarka || '',
        'Commodity': it.english || it.commodity || it.chinese || '',
        'Chinese Name': it.chinese || '',
        'Packaging': it.packaging || 'Carton',
        'Loaded Quantity (CTN)': it.quantity || 0,
        'Weight (KG)': it.weight || '',
        'Volume (CBM)': it.volume || '',
        'Port / Destination': planToExport.shippedTo || 'India Port',
        'ETA': planToExport.eta || planToExport.destinationDate || '',
        'Status': it.status || planToExport.status || 'Planned',
        'Remarks': it.remarks || '',
      }));

      if (rows.length === 0) {
        rows.push({
          'S.No': 1,
          'Receipt No': '(No cargo items loaded)',
          'Container Alias': planToExport.container,
          'Carrier Container': planToExport.containerNumber || 'Pending Allotment',
          'Shipping Line': planToExport.shippingLine || '',
          'Origin Warehouse': planToExport.warehouse || '',
          'Main Mark': '',
          'Sub Mark': '',
          'Commodity': '',
          'Chinese Name': '',
          'Packaging': '',
          'Loaded Quantity (CTN)': 0,
          'Weight (KG)': '',
          'Volume (CBM)': '',
          'Port / Destination': planToExport.shippedTo || '',
          'ETA': planToExport.eta || planToExport.destinationDate || '',
          'Status': planToExport.status || 'Planned',
          'Remarks': '',
        });
      }

      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      const safeSheet = planToExport.container.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 31);
      XLSX.utils.book_append_sheet(wb, ws, safeSheet);
      XLSX.writeFile(wb, `Loading_Plan_${safeSheet}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    } else {
      if (loadingPlans.length === 0) {
        alert('No loading plans available to export.');
        return;
      }

      const allRows: any[] = [];
      let sNo = 1;
      loadingPlans.forEach((plan) => {
        const items = plan.items || [];
        if (items.length > 0) {
          items.forEach((it: any) => {
            allRows.push({
              'S.No': sNo++,
              'Container Alias': plan.container,
              'Carrier Container': plan.containerNumber || 'Pending Allotment',
              'Shipping Line': plan.shippingLine || '',
              'Warehouse': plan.warehouse || '',
              'Plan Status': plan.planStatus || (plan.isDelivered ? 'Delivered' : plan.isFinalized ? 'Finalized' : 'Planning'),
              'Destination': plan.shippedTo || '',
              'ETA': plan.eta || plan.destinationDate || '',
              'Receipt No': it.receipt || '',
              'Main Mark': it.mainMarka || '',
              'Sub Mark': it.subMarka || '',
              'Commodity': it.english || it.commodity || it.chinese || '',
              'Loaded CTN': it.quantity || 0,
              'Weight (KG)': it.weight || '',
              'Volume (CBM)': it.volume || '',
              'Remarks': it.remarks || '',
            });
          });
        } else {
          allRows.push({
            'S.No': sNo++,
            'Container Alias': plan.container,
            'Carrier Container': plan.containerNumber || 'Pending Allotment',
            'Shipping Line': plan.shippingLine || '',
            'Warehouse': plan.warehouse || '',
            'Plan Status': plan.planStatus || 'Empty Plan',
            'Destination': plan.shippedTo || '',
            'ETA': plan.eta || plan.destinationDate || '',
            'Receipt No': '(Empty Plan)',
            'Main Mark': '',
            'Sub Mark': '',
            'Commodity': '',
            'Loaded CTN': 0,
            'Weight (KG)': '',
            'Volume (CBM)': '',
            'Remarks': '',
          });
        }
      });

      const ws = XLSX.utils.json_to_sheet(allRows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'All Loading Plans');
      XLSX.writeFile(wb, `All_Loading_Plans_${new Date().toISOString().slice(0, 10)}.xlsx`);
    }
  };

  // Handle open split modal
  const handleOpenSplit = (receipt: WarehouseReceiptItem) => {
    dispatch(openSplitModal({ receipt, targetContainer: targetContainerForSplit }));
    const avail = receipt.remainingQuantity !== undefined ? receipt.remainingQuantity : receipt.quantity - (receipt.loadedQuantity || 0);
    setSplitQuantityInput(avail > 0 ? avail : 1);
    setSplitWeightInput('');
    setSplitVolumeInput('');
    setSplitItemNameInput(receipt.english || receipt.commodity || '');
    if (loadingPlans.length > 0 && !selectedPlanForAllocation) {
      setSelectedPlanForAllocation(loadingPlans[0].container);
    }
  };

  // Delete Warehouse Receipt with Process Rule
  const handleDeleteReceipt = async (receiptItem: WarehouseReceiptItem) => {
    if (receiptItem.loadedQuantity && receiptItem.loadedQuantity > 0) {
      const loadedContainers: Array<{ container: string; containerNumber?: string; quantity: number; shippingLine?: string }> = [];
      for (const plan of loadingPlans) {
        const matching = plan.items?.filter((i: any) =>
          (i.receiptId && String(i.receiptId) === String(receiptItem._id)) ||
          (i.receipt?.toLowerCase() === receiptItem.receipt.toLowerCase() &&
           (!i.warehouse || !receiptItem.warehouse || i.warehouse.toLowerCase() === receiptItem.warehouse.toLowerCase()))
        ) || [];
        for (const m of matching) {
          loadedContainers.push({
            container: plan.container,
            containerNumber: plan.containerNumber,
            quantity: Number(m.quantity) || 0,
            shippingLine: plan.shippingLine,
          });
        }
      }
      setReceiptToUnmarkAndDelete({ receipt: receiptItem, containers: loadedContainers });
      return;
    }

    const confirmDelete = window.confirm(
      `Are you sure you want to delete receipt '${receiptItem.receipt}' from China warehouse stock?\n\nThis action cannot be undone.`
    );
    if (!confirmDelete) return;

    const res = await dispatch(deleteWarehouseReceipt({ id: receiptItem._id }));
    if (deleteWarehouseReceipt.fulfilled.match(res)) {
      alert(res.payload?.message || `Warehouse receipt '${receiptItem.receipt}' deleted successfully.`);
      dispatch(fetchWarehouseReceipts());
      dispatch(fetchLoadingPlans());
    } else {
      const errMsg = (res.payload as string) || '';
      if (errMsg.toLowerCase().includes('loaded') || errMsg.toLowerCase().includes('container') || errMsg.toLowerCase().includes('cannot delete')) {
        const forceConfirm = window.confirm(
          `${errMsg}\n\nDo you want to automatically UNMARK this cargo from the container(s) and delete this receipt from China warehouse stock anyway?`
        );
        if (forceConfirm) {
          const forceRes = await dispatch(deleteWarehouseReceipt({ id: receiptItem._id, unloadFirst: true }));
          if (deleteWarehouseReceipt.fulfilled.match(forceRes)) {
            alert(forceRes.payload?.message || `Receipt #${receiptItem.receipt} unmarked from container(s) and deleted successfully.`);
            dispatch(fetchWarehouseReceipts());
            dispatch(fetchLoadingPlans());
            return;
          } else {
            alert((forceRes.payload as string) || 'Failed to force delete receipt.');
            return;
          }
        }
      } else {
        alert(errMsg || `Failed to delete receipt '${receiptItem.receipt}'.`);
      }
    }
  };

  const handleConfirmUnmarkAndDeleteReceipt = async () => {
    if (!receiptToUnmarkAndDelete) return;
    setIsDeletingProcess(true);
    try {
      const res = await dispatch(
        deleteWarehouseReceipt({ id: receiptToUnmarkAndDelete.receipt._id, unloadFirst: true })
      );
      if (deleteWarehouseReceipt.fulfilled.match(res)) {
        alert(res.payload?.message || `Receipt #${receiptToUnmarkAndDelete.receipt.receipt} unmarked from container(s) and deleted successfully.`);
        setReceiptToUnmarkAndDelete(null);
        dispatch(fetchWarehouseReceipts());
        dispatch(fetchLoadingPlans());
      } else {
        alert((res.payload as string) || 'Failed to delete receipt.');
      }
    } finally {
      setIsDeletingProcess(false);
    }
  };

  // Submit split & load with strict limits and warning confirmation
  const handleConfirmSplitAndLoad = async () => {
    if (!activeReceiptForSplit || !selectedPlanForAllocation) return;
    const qty = Number(splitQuantityInput);
    if (isNaN(qty) || qty <= 0) {
      alert('Please enter a valid quantity greater than 0');
      return;
    }

    const avail = activeReceiptForSplit.remainingQuantity !== undefined
      ? activeReceiptForSplit.remainingQuantity
      : activeReceiptForSplit.quantity - (activeReceiptForSplit.loadedQuantity || 0);

    // 1. Strict validation: Cannot load more than received/remaining in warehouse
    if (qty > avail) {
      alert(
        `ERROR: Cannot load ${qty} units!\n\nOnly ${avail} units remain in warehouse for receipt '${activeReceiptForSplit.receipt}' (Total received: ${activeReceiptForSplit.quantity}, Already loaded: ${activeReceiptForSplit.loadedQuantity || 0}).`
      );
      return;
    }

    // 2. Loading less quantity triggers split warning & user confirmation
    if (qty < avail) {
      const remainingAfter = avail - qty;
      const ok = window.confirm(
        `WARNING: Loading Less Goods (Split Cargo)\n\n` +
        `You are loading ${qty} units out of ${avail} available units for Receipt '${activeReceiptForSplit.receipt}'.\n\n` +
        `This will SPLIT the cargo. The remaining ${remainingAfter} units will stay in warehouse stock to be loaded into another container.\n\n` +
        `Do you confirm this split? Click OK to proceed.`
      );
      if (!ok) return;
    }

    const res = await dispatch(
      allocateReceiptSplit({
        receipt: activeReceiptForSplit.receipt,
        receiptId: activeReceiptForSplit._id,
        warehouse: activeReceiptForSplit.warehouse,
        container: selectedPlanForAllocation,
        quantityToLoad: qty,
        weightToLoad: splitWeightInput,
        volumeToLoad: splitVolumeInput,
        itemName: splitItemNameInput.trim(),
      })
    );

    if (allocateReceiptSplit.fulfilled.match(res)) {
      const loadedReceipt = activeReceiptForSplit;
      const targetPlan = selectedPlanForAllocation;
      dispatch(fetchWarehouseReceipts());
      dispatch(fetchLoadingPlans());
      dispatch(closeSplitModal());

      setTimeout(() => {
        handleOpenRateModal({
          receipt: loadedReceipt.receipt,
          receiptId: loadedReceipt._id,
          container: targetPlan,
          warehouse: loadedReceipt.warehouse,
          quantity: qty,
          weight: splitWeightInput || loadedReceipt.weight,
          volume: splitVolumeInput || loadedReceipt.volume,
          commodity: splitItemNameInput.trim() || loadedReceipt.commodity || loadedReceipt.english,
          english: splitItemNameInput.trim() || loadedReceipt.english,
          chinese: loadedReceipt.chinese,
          party: loadedReceipt.party,
          rate: loadedReceipt.rate,
          remarks: loadedReceipt.remarks || loadedReceipt.notes,
          goodsItems: loadedReceipt.goodsItems,
        });
      }, 250);
    }
  };

  // Submit create loading plan
  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlanAlias.trim()) return;
    const userWhs = availableWarehouses.filter((w) => w !== 'ALL');
    if (userWhs.length === 0) {
      alert('Cannot create loading plan until at least one China warehouse is created. Please create a warehouse first.');
      setWarehouseModalContext('plan');
      setIsAddWarehouseModalOpen(true);
      return;
    }
    if (!newPlanWarehouse.trim() || newPlanWarehouse === 'ALL') {
      alert('Please create and select a valid China warehouse.');
      return;
    }

    const res = await dispatch(
      createLoadingPlan({
        container: newPlanAlias.trim().toUpperCase(),
        warehouse: newPlanWarehouse,
      })
    );

    if (createLoadingPlan.fulfilled.match(res)) {
      setNewPlanAlias('');
      setIsCreatePlanOpen(false);
      dispatch(fetchLoadingPlans());
    }
  };

  // Open Allot Modal
  const handleOpenAllotModal = (plan?: LoadingPlanItem) => {
    const targetPlan = plan || (loadingPlans.length > 0 ? loadingPlans[0] : null);
    if (!targetPlan) {
      alert('No loading plans found in system. Please create a loading plan first.');
      return;
    }
    dispatch(openAllotModal(targetPlan));
    setAllotSelectedContainer(targetPlan.container);
    setActualContainerNoInput(targetPlan.containerNumber || '');
    setAllotCarrierInput(targetPlan.shippingLine || 'MSC');
    setLoadingDateInput(targetPlan.loadingDate || new Date().toISOString().split('T')[0]);
    setDestinationInput(targetPlan.shippedTo || 'Nhava Sheva / Mundra, India');
    setApiLookupStatus(null);
    setIsLookingUpApi(false);
  };

  // Live Carrier API Lookup for Allot Modal (Fetches Loading Date & Live ETA)
  const handleLookupAllotContainer = async () => {
    const contNo = actualContainerNoInput.trim().toUpperCase();
    if (!contNo) {
      alert('Please enter an actual carrier container number first (e.g. MSCU1234567)');
      return;
    }
    setIsLookingUpApi(true);
    setApiLookupStatus(null);
    try {
      const res = await fetch('/api/containers/sync-eta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          containerNumber: contNo,
          shippingLine: allotCarrierInput,
          lookupOnly: true,
        }),
      });
      const data = await res.json();
      if (data.success && data.loadingDate) {
        setLoadingDateInput(data.loadingDate);
        if (data.shippedTo && (!destinationInput || destinationInput.includes('Nhava Sheva'))) {
          setDestinationInput(data.shippedTo);
        }
        setApiLookupStatus({
          type: 'success',
          message: `✓ Retrieved from Carrier API: Loading Date is ${data.loadingDate} (ETA: ${data.eta || 'N/A'}, Status: ${data.status})`,
          loadingDate: data.loadingDate,
        });
      } else if (data.success && !data.loadingDate) {
        setApiLookupStatus({
          type: 'warning',
          message: `Container found in API (${data.status}), but departure/loading date is pending in carrier system. Please enter the Loading Date manually below.`,
        });
      } else {
        setApiLookupStatus({
          type: 'warning',
          message: `Carrier API could not search container '${contNo}'. Please enter the Loading Date manually below.`,
        });
      }
    } catch (err: any) {
      setApiLookupStatus({
        type: 'warning',
        message: `API search could not reach carrier (${err?.message || 'Error'}). Please enter the Loading Date manually below.`,
      });
    } finally {
      setIsLookingUpApi(false);
    }
  };

  // Live Carrier API Lookup for Alter Modal
  const handleLookupAlterContainer = async () => {
    const contNo = alterActualNumber.trim().toUpperCase();
    if (!contNo) {
      alert('Please enter an actual carrier container number first (e.g. MSCU1234567)');
      return;
    }
    setIsLookingUpAlterApi(true);
    setAlterApiLookupStatus(null);
    try {
      const res = await fetch('/api/containers/sync-eta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          containerNumber: contNo,
          shippingLine: alterShippingLine,
          lookupOnly: true,
        }),
      });
      const data = await res.json();
      if (data.success && data.loadingDate) {
        setAlterLoadingDate(data.loadingDate);
        if (data.shippedTo && (!alterShippedTo || alterShippedTo.includes('Nhava Sheva'))) {
          setAlterShippedTo(data.shippedTo);
        }
        setAlterApiLookupStatus({
          type: 'success',
          message: `✓ Retrieved from Carrier API: Loading Date is ${data.loadingDate} (ETA: ${data.eta || 'N/A'}, Status: ${data.status})`,
          loadingDate: data.loadingDate,
        });
      } else if (data.success && !data.loadingDate) {
        setAlterApiLookupStatus({
          type: 'warning',
          message: `Container found in API (${data.status}), but departure/loading date is pending in carrier system. Please enter the Loading Date manually below.`,
        });
      } else {
        setAlterApiLookupStatus({
          type: 'warning',
          message: `Carrier API could not search container '${contNo}'. Please enter the Loading Date manually below.`,
        });
      }
    } catch (err: any) {
      setAlterApiLookupStatus({
        type: 'warning',
        message: `API search could not reach carrier (${err?.message || 'Error'}). Please enter the Loading Date manually below.`,
      });
    } finally {
      setIsLookingUpAlterApi(false);
    }
  };

  // Submit Allot Actual Container
  const handleConfirmAllotContainer = async () => {
    const targetPlanContainer = allotSelectedContainer || activePlanForAllot?.container;
    if (!targetPlanContainer) {
      alert('Internal container selection is mandatory. Please select an internal container first.');
      return;
    }
    if (!actualContainerNoInput.trim()) {
      alert('Please enter the actual carrier container number (e.g. MSCU1234567)');
      return;
    }
    if (!loadingDateInput.trim()) {
      alert('Loading Date is strictly mandatory when allotting actual carrier container number.');
      return;
    }

    const res = await dispatch(
      finalizeAndAllotContainer({
        container: targetPlanContainer,
        containerNumber: actualContainerNoInput.trim().toUpperCase(),
        shippingLine: allotCarrierInput,
        loadingDate: loadingDateInput.trim(),
        shippedTo: destinationInput,
        autoSync: autoSyncEtaChecked,
      })
    );

    if (finalizeAndAllotContainer.fulfilled.match(res)) {
      dispatch(fetchLoadingPlans());
    }
  };

  // Open Deliver Modal
  const handleOpenDeliverModal = (plan: LoadingPlanItem) => {
    setPlanToDeliver(plan);
    setDeliveryDateInput(plan.deliveryDate || new Date().toISOString().split('T')[0]);
    setExcludedReceiptsForDelivery(new Set());
    setIsDeliverModalOpen(true);
  };

  // Confirm Mark Delivered
  const handleConfirmDeliver = async () => {
    if (!planToDeliver) return;
    if (!deliveryDateInput.trim()) {
      alert('Delivery Date is strictly mandatory when marking container delivered.');
      return;
    }
    const deliveredContainer = planToDeliver.container;
    const res = await dispatch(
      markContainerDelivered({
        container: planToDeliver.container,
        deliveryDate: deliveryDateInput.trim(),
        isDelivered: true,
        excludedReceipts: Array.from(excludedReceiptsForDelivery),
      })
    );

    if (markContainerDelivered.fulfilled.match(res)) {
      setIsDeliverModalOpen(false);
      setPlanToDeliver(null);
      setExcludedReceiptsForDelivery(new Set());
      dispatch(fetchWarehouseReceipts());
      dispatch(fetchLoadingPlans());
      setPlanFilterStatus('delivered');
      alert(`Container '${deliveredContainer}' successfully marked as delivered on ${deliveryDateInput.trim()} and moved to the Delivered list.`);
    }
  };

  // Revert Container Delivery (Make Undelivered)
  const handleUnmarkDeliver = async (plan: LoadingPlanItem) => {
    const entered = window.prompt(
      `To revert delivered container '${plan.container}' back to Undelivered (In Transit), type UNDELIVERED below:`
    );
    if (!entered || !/^undeliver(?:ed)?$/i.test(entered.trim())) {
      if (entered !== null) {
        alert('Confirmation failed: you must type "UNDELIVERED" to mark a delivered container as undelivered.');
      }
      return;
    }
    const res = await dispatch(
      markContainerDelivered({
        container: plan.container,
        deliveryDate: '',
        isDelivered: false,
        confirmUndeliverText: entered.trim(),
      })
    );
    if (markContainerDelivered.fulfilled.match(res)) {
      dispatch(fetchWarehouseReceipts());
      dispatch(fetchLoadingPlans());
      setPlanFilterStatus('active');
      alert(`Container '${plan.container}' has been reverted back to Active / In Transit.`);
    } else {
      alert((res.payload as string) || 'Failed to revert delivery status.');
    }
  };

  // Quick Live Sync with Shipping Line API from Loader Hub
  const handleSyncContainerEta = async (plan: LoadingPlanItem) => {
    if (!plan.containerNumber) {
      alert(`Container '${plan.container}' has not been allotted an actual carrier container number yet.`);
      return;
    }
    setIsSyncingPlanContainer(plan.container);
    try {
      const res = await fetch('/api/containers/sync-eta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          container: plan.container,
          containerNumber: plan.containerNumber,
          shippingLine: plan.shippingLine || 'MSC',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to sync container ETA');
      }
      alert(
        `✓ Synced '${plan.container}' (${plan.shippingLine || 'MSC'}):\nStatus: ${data.status || 'In Transit'}\nETA: ${data.eta || 'N/A'}${
          data.loadingDate ? `\nLoading Date: ${data.loadingDate}` : ''
        }`
      );
      dispatch(fetchLoadingPlans());
      fetchHubApiStats();
    } catch (err: any) {
      alert(err?.message || 'Sync failed');
    } finally {
      setIsSyncingPlanContainer(null);
    }
  };

  const resetExcelUploadState = () => {
    setIsExcelUploadOpen(false);
    setExcelFile(null);
    setExcelHeaders([]);
    setExcelRawRows([]);
    setExcelColumnMapping({});
    setExcelPreviewRows([]);
    setExcelTotalRows(0);
    setExcelUploadType('stock');
    setExcelTargetContainer('');
    setExcelUploadStatus(null);
    setExcelUploadResult(null);
    setUploadErrorDetails([]);
  };

  const SYSTEM_MAPPING_FIELDS = useMemo(
    () => [
      { key: 'receipt', label: 'Receipt # / Bill No (MANDATORY)', mandatory: true, hint: '单号, 收据号, 入库单号' },
      { key: 'warehouse', label: 'Warehouse Name (MANDATORY)', mandatory: true, hint: '仓库, 仓库名称, 九边仓库, 总部, GZ, YW' },
      { key: 'warehouseEntry', label: 'Warehouse Entry Code (RS-21 / AS-14)', mandatory: false, hint: '入库号, 进仓号, RS-21, AS-14, YW-55' },
      { key: 'container', label: 'Internal Container / Plan No (e.g. USSI-358)', mandatory: false, hint: '内部柜号, 柜号, 箱号, USSI-358' },
      { key: 'containerNumber', label: 'Actual Container No (e.g. GESU6221024)', mandatory: false, hint: '实际柜号, 大柜号, GESU6221024' },
      { key: 'commodity', label: 'Item / Commodity Name', mandatory: true, hint: '品名, 货物名称, item name' },
      { key: 'quantity', label: 'Cartons / Qty (CTN)', mandatory: true, hint: '件数, 数量, 箱数' },
      { key: 'volume', label: 'Volume (CBM)', mandatory: false, hint: '体积, 方数, cbm' },
      { key: 'weight', label: 'Weight (KG)', mandatory: false, hint: '重量, 毛重, kg' },
      { key: 'packaging', label: 'Packaging Type / Code', mandatory: false, hint: '包装, QR1119, 纸箱, Carton' },
      { key: 'mainMarka', label: 'Shipping Mark / Marka', mandatory: false, hint: '唛头, TED, CS, VIP-1' },
      { key: 'delivery', label: 'Delivery Party / Driver', mandatory: false, hint: '送货, 送货人, HUBERT, 货拉拉' },
      { key: 'plate', label: 'Vehicle Plate', mandatory: false, hint: '车牌, 粤EDZ0505' },
      { key: 'phone', label: 'Contact Phone', mandatory: false, hint: '电话, 手机号' },
      { key: 'type', label: 'Cargo Type (normal/battery/custom)', mandatory: false, hint: '类型, normal, battery, custom' },
      { key: 'stockstatus', label: 'Stock Status', mandatory: false, hint: '库存状态, 库存中, In Stock' },
      { key: 'date', label: 'Receipt / Entry Date', mandatory: false, hint: '日期, 入库日期' },
      { key: 'rate', label: 'Rate of Goods', mandatory: false, hint: '单价, 费率, price' },
      { key: 'rateUnit', label: 'Rate Unit (CTN / CBM / KG / Fixed)', mandatory: false, hint: '单位, 计费单位' },
      { key: 'cost', label: 'Cost of Item / Total Amount', mandatory: false, hint: '金额, 费用, 成本' },
      { key: 'remarks', label: 'Remarks / Labeller Goods', mandatory: false, hint: '备注, 说明, 贴标' },
      { key: 'party', label: 'Party / Customer Name', mandatory: false, hint: '客户, 货主, 发货人' },
    ],
    []
  );

  const buildExcelPreview = (rows: Record<string, any>[], mapping: Record<string, string>) => {
    const preview = rows.slice(0, 5).map((row, idx) => {
      const getVal = (fieldKey: string) => {
        const mappedHeader = mapping[fieldKey];
        if (mappedHeader && row[mappedHeader] !== undefined && String(row[mappedHeader]).trim() !== '') {
          return String(row[mappedHeader]).trim();
        }
        return '';
      };

      const rawReceipt = getVal('receipt') || `Auto-REC-${idx + 1}`;
      const rawParty = getVal('party') || 'General Party';
      const rawComm = getVal('commodity') || 'General Goods';
      const trans = translateCommodity(rawComm);
      const rawQty = getVal('quantity') || '1';
      const rawVol = getVal('volume');
      const rawWt = getVal('weight');
      const rawRate = getVal('rate');
      const rawRateUnit = getVal('rateUnit') || 'CTN';
      const rawCost = getVal('cost');
      const rawRemarks = getVal('remarks');

      return {
        idx: idx + 1,
        receipt: rawReceipt,
        party: rawParty,
        chineseCommodity: rawComm,
        englishCommodity: trans.english || rawComm,
        qty: rawQty,
        volume: rawVol,
        weight: rawWt,
        rate: rawRate,
        rateUnit: rawRateUnit,
        cost: rawCost,
        remarks: rawRemarks,
      };
    });
    setExcelPreviewRows(preview);
  };

  const handleUpdateMappingField = (fieldKey: string, chosenHeader: string) => {
    const updated = { ...excelColumnMapping, [fieldKey]: chosenHeader };
    setExcelColumnMapping(updated);
    buildExcelPreview(excelRawRows, updated);
  };

  // Chinese Excel File Select & Live Translation Preview
  const handleExcelFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setExcelFile(file);
    setExcelUploadStatus(null);
    try {
      const buffer = await file.arrayBuffer();
      const wb = XLSX.read(buffer, { type: 'array' });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const rows: Record<string, any>[] = XLSX.utils.sheet_to_json(sheet, { defval: '' });
      setExcelTotalRows(rows.length);
      setExcelRawRows(rows);

      const rawHeaders = rows.length > 0 ? Object.keys(rows[0]) : [];
      setExcelHeaders(rawHeaders);

      // Auto-detect best column matches
      const autoMapping: Record<string, string> = {};
      const findBestHeader = (patterns: RegExp[]) => {
        return (
          rawHeaders.find((h) => {
            const cleaned = h.trim().replace(/^[\uFEFF\uFFFE]/, '');
            return patterns.some((p) => p.test(cleaned));
          }) || ''
        );
      };

      autoMapping.receipt = findBestHeader([/receipt|bill|单号|收据|入库单|提单|票号|运单|凭证/i]);
      autoMapping.commodity = findBestHeader([/commodity|item|goods|cargo|品名|货物|商品|货名|中文/i]);
      autoMapping.quantity = findBestHeader([/qty|quantity|ctn|carton|件数|数量|箱数|件|包数/i]);
      autoMapping.volume = findBestHeader([/volume|vol|cbm|m3|体积|方数|立方/i]);
      autoMapping.weight = findBestHeader([/weight|wt|gross|gw|kgs|重量|毛重/i]);
      autoMapping.rate = findBestHeader([/rate|price|单价|费率|价格/i]);
      autoMapping.rateUnit = findBestHeader([/rateunit|rate_unit|unit|basis|单位|计费/i]);
      autoMapping.cost = findBestHeader([/cost|amount|total|金额|费用|总价|成本/i]);
      autoMapping.remarks = findBestHeader([/remark|note|label|备注|说明|标签|贴标/i]);
      autoMapping.party = findBestHeader([/party|shipper|customer|client|客户|货主|发货人|供应商/i]);
      autoMapping.date = findBestHeader([/date|time|日期|收货日期|入库日期/i]);

      // Disambiguate container columns (Internal vs Actual Carrier Container)
      const containerCandidates = rawHeaders.filter((h) => /container|cntr|柜号|箱号|集装箱/i.test(h));
      if (containerCandidates.length >= 2) {
        const isIso6346 = (v: string) => /^[A-Z]{4}\d{6,7}$/i.test(String(v || '').replace(/[\s-_]/g, ''));
        const val0 = String(rows[0]?.[containerCandidates[0]] || '');
        const val1 = String(rows[0]?.[containerCandidates[1]] || '');
        if (isIso6346(val1) && !isIso6346(val0)) {
          autoMapping.container = containerCandidates[0];
          autoMapping.containerNumber = containerCandidates[1];
        } else if (isIso6346(val0) && !isIso6346(val1)) {
          autoMapping.container = containerCandidates[1];
          autoMapping.containerNumber = containerCandidates[0];
        } else {
          autoMapping.container = containerCandidates[0];
          autoMapping.containerNumber = containerCandidates[1];
        }
      } else if (containerCandidates.length === 1) {
        autoMapping.container = containerCandidates[0];
      }

      autoMapping.warehouse = findBestHeader([/warehouse$|wh$|仓库|仓位/i]);
      autoMapping.warehouseEntry = findBestHeader([/warehouse entry|warehouseentry|entry no|entry|进仓号|入库号/i]);
      autoMapping.packaging = findBestHeader([/packaging|pkg|packing|包装/i]);
      autoMapping.mainMarka = findBestHeader([/main_marka|main mark|marka|mark|唛头|主唛/i]);
      autoMapping.plate = findBestHeader([/plate|车牌/i]);
      autoMapping.phone = findBestHeader([/phone|mobile|tel|电话|手机/i]);
      autoMapping.delivery = findBestHeader([/delivery|sender|driver|送货/i]);
      autoMapping.type = findBestHeader([/type$|cargo type|类型/i]);
      autoMapping.stockstatus = findBestHeader([/stockstatus|stock status|库存状态|库存/i]);

      setExcelColumnMapping(autoMapping);
      buildExcelPreview(rows, autoMapping);
    } catch (err: any) {
      setExcelUploadStatus({ type: 'error', message: err?.message || 'Failed to read Excel file' });
    }
  };

  // Upload and Ingest Chinese Excel into DB
  const handleConfirmExcelUpload = async (forceAutoInwardArg?: boolean | React.MouseEvent) => {
    const forceAutoInwardMissing = forceAutoInwardArg === true;
    if (!excelFile) return;

    const userWhs = availableWarehouses.filter((w) => w !== 'ALL');
    if (userWhs.length === 0) {
      alert('No China warehouse found in system. You cannot upload goods or plans until at least one warehouse is created. Please create a warehouse first.');
      return;
    }

    const hasContainerInFile = Boolean(
      excelColumnMapping.container ||
      excelHeaders.some((h) => /container|cntr|柜号|箱号/i.test(h))
    );

    if (excelUploadType === 'plan' && !excelTargetContainer.trim() && !hasContainerInFile) {
      alert('Internal Loading Plan (Internal Container Number) is mandatory when uploading a loading plan. Either enter an internal container number or ensure your file has a container column.');
      return;
    }

    const hasWarehouseInFile = Boolean(
      excelColumnMapping.warehouse ||
      excelHeaders.some((h) => /warehouse|wh|仓库|进仓号/i.test(h))
    );

    if (!hasWarehouseInFile && (!excelUploadWarehouse || excelUploadWarehouse.trim() === '' || excelUploadWarehouse === 'ALL')) {
      alert('Selecting a China Warehouse is strictly mandatory when your file does not contain a warehouse column. Please select a warehouse.');
      return;
    }

    setIsUploadingExcel(true);
    setExcelUploadStatus(null);
    try {
      const formData = new FormData();
      formData.append('file', excelFile);
      formData.append('warehouse', excelUploadWarehouse);
      formData.append('mode', 'append');
      formData.append('uploadType', excelUploadType);
      if (forceAutoInwardMissing) {
        formData.append('autoInwardMissing', 'true');
      }
      if (Object.keys(excelColumnMapping).length > 0) {
        formData.append('mapping', JSON.stringify(excelColumnMapping));
      }
      if (excelUploadType === 'plan') {
        formData.append('targetContainer', excelTargetContainer.trim().toUpperCase());
      }

      const res = await fetch('/api/upload', {
        method: 'POST',
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) {
        if (data.errorDetails && Array.isArray(data.errorDetails) && data.errorDetails.length > 0) {
          setUploadErrorDetails(data.errorDetails);
        } else if (data.validationErrors && Array.isArray(data.validationErrors) && data.validationErrors.length > 0) {
          setUploadErrorDetails(
            data.validationErrors.map((v: string) => ({
              reason: v,
              errorType: 'Stock Over-Allocation',
              warehouse: excelUploadWarehouse,
            }))
          );
        }
        throw new Error(data.error || 'Failed to upload Excel file');
      }

      // Handle actual quantity confirmation or split warning confirmation for loading list upload
      if (data.requiresActualConfirmation || data.requiresConfirmation) {
        let confirmMsg = '';
        if (data.requiresActualConfirmation) {
          const mismatchCount = data.totalMismatches || data.detectedMismatches?.length || 0;
          confirmMsg =
            `⚠️ Loading Sheet Actual Quantities Confirmation\n\n` +
            `The uploaded loading sheet has ${mismatchCount} receipt(s) with carton, CBM, or weight differences from warehouse stock.\n\n` +
            `Do you want to load the actual quantities (CTN, CBM, Weight) into the container?\n` +
            `All mismatches will be automatically recorded in the Sales Head Exception Report.\n\n` +
            `Click OK to proceed and load actual quantities.`;
        } else {
          const splitCount = data.splitWarnings?.length || 0;
          confirmMsg =
            `WARNING: Loading Less Goods (Split Cargo)\n\n` +
            `The uploaded planning list is loading less goods than received in warehouse for ${splitCount} receipt(s).\n` +
            `These receipts will be SPLIT across containers, and remaining stock will stay in China warehouse inventory.\n\n` +
            `Do you want to confirm splitting these goods? Click OK to proceed.`;
        }
        const ok = window.confirm(confirmMsg);
        if (!ok) {
          setIsUploadingExcel(false);
          return;
        }

        // Re-submit with confirmActual: true & confirmSplit: true
        const confirmedFormData = new FormData();
        confirmedFormData.append('file', excelFile);
        confirmedFormData.append('warehouse', excelUploadWarehouse);
        confirmedFormData.append('mode', 'append');
        confirmedFormData.append('confirmActual', 'true');
        confirmedFormData.append('confirmSplit', 'true');
        if (forceAutoInwardMissing) {
          confirmedFormData.append('autoInwardMissing', 'true');
        }
        confirmedFormData.append('uploadType', excelUploadType);
        if (Object.keys(excelColumnMapping).length > 0) {
          confirmedFormData.append('mapping', JSON.stringify(excelColumnMapping));
        }
        if (excelUploadType === 'plan') {
          confirmedFormData.append('targetContainer', excelTargetContainer.trim().toUpperCase());
        }

        const confirmedRes = await fetch('/api/upload', {
          method: 'POST',
          body: confirmedFormData,
        });

        const confirmedData = await confirmedRes.json();
        if (!confirmedRes.ok) {
          if (confirmedData.errorDetails && Array.isArray(confirmedData.errorDetails) && confirmedData.errorDetails.length > 0) {
            setUploadErrorDetails(confirmedData.errorDetails);
          } else if (confirmedData.validationErrors && Array.isArray(confirmedData.validationErrors)) {
            setUploadErrorDetails(
              confirmedData.validationErrors.map((v: string) => ({
                reason: v,
                errorType: 'Stock Over-Allocation',
                warehouse: excelUploadWarehouse,
              }))
            );
          }
          throw new Error(confirmedData.error || 'Failed to upload Excel file');
        }

        dispatch(fetchWarehouseReceipts());
        dispatch(fetchLoadingPlans());
        dispatch(fetchUploadHistory());

        if (confirmedData.errorDetails && Array.isArray(confirmedData.errorDetails)) {
          setUploadErrorDetails(confirmedData.errorDetails);
        }

        if ((confirmedData.duplicateCount && confirmedData.duplicateCount > 0) || (confirmedData.missingCount && confirmedData.missingCount > 0)) {
          setExcelUploadResult({
            savedCount: confirmedData.savedCount || 0,
            duplicateCount: confirmedData.duplicateCount || 0,
            duplicates: confirmedData.duplicates || [],
            missingCount: confirmedData.missingCount || 0,
            missingDetails: confirmedData.missingDetails || [],
            uploadId: confirmedData.uploadId,
            message: confirmedData.message || '',
          });
          setExcelUploadStatus({
            type: confirmedData.savedCount > 0 ? 'success' : 'error',
            message: confirmedData.message || 'Upload completed with duplicates / missing records.',
          });
          return;
        }

        setExcelUploadStatus({
          type: 'success',
          message: confirmedData.message || `Successfully processed and split loading plans!`,
        });

        setTimeout(() => {
          resetExcelUploadState();
        }, 1500);
        return;
      }

      dispatch(fetchWarehouseReceipts());
      dispatch(fetchLoadingPlans());
      dispatch(fetchUploadHistory());

      if (data.errorDetails && Array.isArray(data.errorDetails)) {
        setUploadErrorDetails(data.errorDetails);
      }

      if ((data.duplicateCount && data.duplicateCount > 0) || (data.missingCount && data.missingCount > 0)) {
        setExcelUploadResult({
          savedCount: data.savedCount || 0,
          duplicateCount: data.duplicateCount || 0,
          duplicates: data.duplicates || [],
          missingCount: data.missingCount || 0,
          missingDetails: data.missingDetails || [],
          uploadId: data.uploadId,
          message: data.message || '',
        });
        setExcelUploadStatus({
          type: data.savedCount > 0 ? 'success' : 'error',
          message: data.message || 'Upload completed with duplicates / missing records.',
        });
        return;
      }

      setExcelUploadStatus({
        type: 'success',
        message: data.message || `Successfully imported and translated records into China Warehouse Stock!`,
      });

      setTimeout(() => {
        resetExcelUploadState();
      }, 1500);
    } catch (err: any) {
      setExcelUploadStatus({ type: 'error', message: err?.message || 'Upload error' });
    } finally {
      setIsUploadingExcel(false);
    }
  };

  // Deallocate / Delete entry from container loading plan straightaway
  const handleDeallocateItem = async (shipmentId: string) => {
    if (!confirm('Delete entry from loading plan? This cargo entry will be deleted from the container plan immediately and returned to available warehouse stock.')) {
      return;
    }
    const res = await dispatch(deallocateItem({ shipmentId }));
    if (deallocateItem.fulfilled.match(res)) {
      dispatch(fetchWarehouseReceipts());
      dispatch(fetchLoadingPlans());
    }
  };

  // Selected Receipt Objects
  const selectedReceiptObjects = useMemo(() => {
    return warehouseReceipts.filter((r) => selectedReceiptIds.has(r._id || r.receipt));
  }, [warehouseReceipts, selectedReceiptIds]);

  const selectedWithLoadedCargo = useMemo(() => {
    return selectedReceiptObjects.filter((r) => r.loadedQuantity && r.loadedQuantity > 0);
  }, [selectedReceiptObjects]);

  // Toggle selection
  const handleToggleSelectAll = () => {
    if (selectedReceiptIds.size === filteredReceipts.length && filteredReceipts.length > 0) {
      setSelectedReceiptIds(new Set());
    } else {
      const allIds = new Set<string>();
      filteredReceipts.forEach((r) => allIds.add(r._id || r.receipt));
      setSelectedReceiptIds(allIds);
    }
  };

  const handleToggleSelectRow = (id: string) => {
    setSelectedReceiptIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // Bulk Delete
  const handleBulkDeleteSubmit = async () => {
    const ids = Array.from(selectedReceiptIds);
    if (ids.length === 0) return;

    const res = await dispatch(
      bulkDeleteWarehouseReceipts({
        ids,
        force: forceBulkDelete,
      })
    );

    if (bulkDeleteWarehouseReceipts.fulfilled.match(res)) {
      setSelectedReceiptIds(new Set());
      setIsBulkDeleteOpen(false);
      setForceBulkDelete(false);
      dispatch(fetchWarehouseReceipts());
      dispatch(fetchLoadingPlans());
    }
  };

  // Bulk Edit
  const handleBulkEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const ids = Array.from(selectedReceiptIds);
    if (ids.length === 0) return;

    const updates: Partial<WarehouseReceiptItem> = {};
    if (bulkFieldsToUpdate.warehouse && bulkEditWarehouse) updates.warehouse = bulkEditWarehouse;
    if (bulkFieldsToUpdate.party && bulkEditParty) updates.party = bulkEditParty;
    if (bulkFieldsToUpdate.date && bulkEditDate) updates.date = bulkEditDate;
    if (bulkFieldsToUpdate.packaging && bulkEditPackaging) updates.packaging = bulkEditPackaging;
    if (bulkFieldsToUpdate.commodity && bulkEditCommodity) updates.commodity = bulkEditCommodity;
    if (bulkFieldsToUpdate.marks) {
      if (bulkEditMainMark !== undefined) updates.mainMarka = bulkEditMainMark;
      if (bulkEditSubMark !== undefined) updates.subMarka = bulkEditSubMark;
    }
    if (bulkFieldsToUpdate.notes && bulkEditNotes) updates.notes = bulkEditNotes;

    const selectedKeys = Object.entries(bulkFieldsToUpdate).filter(([_, v]) => v);
    if (selectedKeys.length === 0) {
      alert('Please check at least one field checkbox to apply bulk updates.');
      return;
    }

    const res = await dispatch(
      bulkEditWarehouseReceipts({
        ids,
        updates,
      })
    );

    if (bulkEditWarehouseReceipts.fulfilled.match(res)) {
      setSelectedReceiptIds(new Set());
      setIsBulkEditOpen(false);
      dispatch(fetchWarehouseReceipts());
    }
  };

  // Single Edit
  const handleOpenSingleEdit = (r: WarehouseReceiptItem) => {
    setEditingReceiptItem(r);
    setEditReceiptNumber(r.receipt);
    setEditParty(r.party || '');
    setSingleEditWarehouse(r.warehouse || '');
    setEditDate(r.date || '');
    setEditQuantity(r.quantity);
    setEditCommodity(r.chinese || r.english || r.commodity || '');
    setEditPackaging(r.packaging || 'Carton');
    setEditMainMark(r.mainMarka || '');
    setEditSubMark(r.subMarka || '');
    setEditWeight(r.weight || '');
    setEditVolume(r.volume || '');
    setEditNotes(r.notes || '');

    if (r.items && r.items.length > 0) {
      setEditItems(
        r.items.map((it, idx) => ({
          id: String(it._id || idx),
          itemName: it.itemName || it.english || it.chinese || '',
          quantity: it.quantity,
          packaging: it.packaging || 'Carton',
          weight: it.weight || '',
          volume: it.volume || '',
        }))
      );
    } else {
      setEditItems([
        {
          id: '1',
          itemName: r.chinese || r.english || r.commodity || '',
          quantity: r.quantity,
          packaging: r.packaging || 'Carton',
          weight: r.weight || '',
          volume: r.volume || '',
        },
      ]);
    }

    setIsSingleEditOpen(true);
  };

  const handleSingleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editReceiptNumber.trim()) {
      alert('Receipt number is required');
      return;
    }

    const targetId = editingReceiptItem?._id || (editingReceiptItem as any)?.id;
    const cleanR = editReceiptNumber.trim().toLowerCase();
    const cleanW = singleEditWarehouse.trim().toLowerCase();
    const isDup = warehouseReceipts.some(
      (r) =>
        (r.receipt || '').trim().toLowerCase() === cleanR &&
        (r.warehouse || '').trim().toLowerCase() === cleanW &&
        String(r._id || (r as any).id || '') !== String(targetId)
    );
    if (isDup) {
      alert(`Duplicate Receipt Error: Receipt #${editReceiptNumber.trim()} already exists in warehouse '${singleEditWarehouse.trim()}'.\n\nEvery warehouse must have strictly unique receipt numbers. Duplicate entries are rejected.`);
      return;
    }

    const validEditItems = editItems.filter((it) => it.itemName.trim() || it.quantity !== '');
    const itemsTotal = validEditItems.reduce(
      (sum, it) => sum + (typeof it.quantity === 'number' ? it.quantity : parseInt(String(it.quantity || 0), 10) || 0),
      0
    );
    const finalEditQty = itemsTotal > 0
      ? itemsTotal
      : (typeof editQuantity === 'number' ? editQuantity : parseInt(String(editQuantity || 0), 10) || 0);

    const res = await dispatch(
      editSingleWarehouseReceipt({
        id: targetId,
        _id: targetId,
        receipt: editReceiptNumber.trim(),
        party: editParty.trim(),
        warehouse: singleEditWarehouse.trim(),
        date: editDate.trim(),
        quantity: finalEditQty,
        commodity:
          editCommodity.trim() ||
          (validEditItems.length > 0
            ? validEditItems.map((it) => `${it.itemName}${it.quantity ? ` (${it.quantity} CTN)` : ''}`).join(', ')
            : ''),
        packaging: editPackaging.trim(),
        mainMarka: editMainMark.trim(),
        subMarka: editSubMark.trim(),
        weight: editWeight.trim(),
        volume: editVolume.trim(),
        notes: editNotes.trim(),
        items: validEditItems.map((it) => ({
          itemName: it.itemName.trim(),
          quantity: typeof it.quantity === 'number' ? it.quantity : parseInt(String(it.quantity || 0), 10) || 0,
          packaging: it.packaging.trim() || editPackaging.trim() || 'Carton',
          weight: it.weight.trim(),
          volume: it.volume.trim(),
        })),
      } as any)
    );

    if (editSingleWarehouseReceipt.fulfilled.match(res)) {
      alert(`Receipt #${editReceiptNumber.trim()} updated successfully.`);
      setIsSingleEditOpen(false);
      setEditingReceiptItem(null);
      setEditItems([]);
      dispatch(fetchWarehouseReceipts());
    } else {
      alert((res.payload as string) || 'Failed to update warehouse receipt');
    }
  };

  const [receiptSorting, setReceiptSorting] = useState<SortingState>([]);

  // TanStack Columns for China Warehouse Stock Receipts
  const receiptColumns = useMemo<ColumnDef<WarehouseReceiptItem>[]>(() => {
    const cols: ColumnDef<WarehouseReceiptItem>[] = [];

    if (!readOnly) {
      cols.push({
        id: 'select',
        header: () => (
          <div className="text-center w-8">
            <input
              type="checkbox"
              checked={filteredReceipts.length > 0 && selectedReceiptIds.size === filteredReceipts.length}
              onChange={handleToggleSelectAll}
              className="w-4 h-4 rounded text-red-600 cursor-pointer accent-red-600"
              title="Select All"
            />
          </div>
        ),
        cell: ({ row }) => {
          const r = row.original;
          const isSelected = selectedReceiptIds.has(r._id || r.receipt);
          return (
            <div className="text-center w-8">
              <input
                type="checkbox"
                checked={isSelected}
                onChange={() => handleToggleSelectRow(r._id || r.receipt)}
                className="w-4 h-4 rounded text-red-600 cursor-pointer accent-red-600"
              />
            </div>
          );
        },
      });
    }

    cols.push(
      {
        accessorKey: 'receipt',
        header: 'Receipt #',
        cell: ({ row }) => (
          <span className="font-bold text-slate-900 font-mono">
            {row.original.receipt}
          </span>
        ),
      },
      {
        accessorKey: 'party',
        header: 'Party / Shipper',
        cell: ({ row }) => (
          <span className="font-semibold text-slate-800">
            {row.original.party || 'General Party'}
          </span>
        ),
      },
      {
        accessorKey: 'warehouse',
        header: 'Warehouse',
        cell: ({ row }) => (
          <span className="inline-flex items-center space-x-1 text-slate-600">
            <MapPin className="w-3 h-3 text-slate-400" />
            <span>{row.original.warehouse || 'China Warehouse'}</span>
          </span>
        ),
      },
      {
        accessorKey: 'date',
        header: 'Received Date',
        cell: ({ row }) => (
          <span className="text-slate-500 whitespace-nowrap">
            {formatGlobalDate(row.original.date) || row.original.date || 'N/A'}
          </span>
        ),
      },
      {
        accessorKey: 'quantity',
        header: () => <div className="text-center">Total Inward</div>,
        cell: ({ row }) => {
          const r = row.original;
          const multiItems = r.items && r.items.length > 1;
          return (
            <div className="text-center">
              <div className="font-bold text-slate-800">{r.quantity} CTN</div>
              {multiItems && (
                <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                  {r.items!.length} items
                </span>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: 'loadedQuantity',
        header: () => <div className="text-center">Loaded Goods</div>,
        cell: ({ row }) => {
          const r = row.original;
          const loadedQty = r.loadedQuantity || 0;
          const loadedItems = r.loadedItems && Array.isArray(r.loadedItems) && r.loadedItems.length > 0 ? r.loadedItems : null;
          const loadedCbm = r.loadedVolume !== undefined && r.loadedVolume !== null ? r.loadedVolume : null;
          const loadedWt = r.loadedWeight !== undefined && r.loadedWeight !== null ? r.loadedWeight : null;

          return (
            <div className="text-center space-y-0.5 py-0.5 min-w-[110px]">
              <div className="font-bold text-emerald-600 text-xs">
                {loadedQty} CTN
              </div>
              {(loadedCbm !== null || loadedWt !== null) && (
                <div className="text-[10px] text-slate-500 font-mono">
                  {[loadedCbm !== null && loadedCbm !== '' && loadedCbm !== 0 ? `${loadedCbm} CBM` : '', loadedWt !== null && loadedWt !== '' && loadedWt !== 0 ? `${loadedWt} KG` : ''].filter(Boolean).join(' • ') || 'Metrics: 0'}
                </div>
              )}
              {loadedItems && loadedItems.length > 0 && (
                <div className="text-[10px] text-slate-700 max-w-[160px] mx-auto truncate font-medium bg-emerald-50/60 px-1 py-0.5 rounded border border-emerald-200/60" title={loadedItems.map((li: any) => `${li.name} (${li.ctn} CTN${li.cbm ? `, ${li.cbm} CBM` : ''}${li.weight ? `, ${li.weight} KG` : ''})`).join('; ')}>
                  {loadedItems.map((li: any) => `${li.name} (${li.ctn})`).join(', ')}
                </div>
              )}
            </div>
          );
        },
      },
      {
        id: 'remainingQuantity',
        header: () => <div className="text-center">Remaining Balance (Internal)</div>,
        cell: ({ row }) => {
          const r = row.original;
          const avail = r.remainingQuantity !== undefined ? r.remainingQuantity : r.quantity - (r.loadedQuantity || 0);
          const origName = r.balanceItem?.name || r.english || r.commodity || 'General Goods';
          const remCbm = r.remainingVolume !== undefined && r.remainingVolume !== null && r.remainingVolume !== '' ? r.remainingVolume : (r.volume || '—');
          const remWt = r.remainingWeight !== undefined && r.remainingWeight !== null && r.remainingWeight !== '' ? r.remainingWeight : (r.weight || '—');

          return (
            <div className="text-center space-y-1 py-0.5 min-w-[140px]">
              <div className="flex items-center justify-center space-x-1.5">
                <span
                  className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-black ${
                    avail > 0
                      ? 'bg-amber-100 text-amber-900 ring-1 ring-amber-300'
                      : 'bg-slate-100 text-slate-400'
                  }`}
                >
                  {avail} CTN
                </span>
                <span className="px-1.5 py-0.2 rounded text-[9px] font-black uppercase tracking-wider bg-slate-900 text-white shadow-2xs" title="Internal Warehouse Cargo Balance">
                  Internal
                </span>
              </div>
              {avail > 0 ? (
                <div className="text-[11px] font-semibold text-slate-700 bg-amber-50/70 p-1.5 rounded-lg border border-amber-200">
                  <div className="font-bold text-slate-900 truncate" title={`Receipt #${r.receipt} Original: ${origName}`}>
                    Balance: {origName}
                  </div>
                  <div className="text-[10px] text-slate-600 font-mono mt-0.5">
                    {remCbm !== '—' ? `${remCbm} CBM` : ''}{remCbm !== '—' && remWt !== '—' ? ' • ' : ''}{remWt !== '—' ? `${remWt} KG` : ''}
                  </div>
                </div>
              ) : (
                <span className="text-[10px] text-slate-400 italic block">Fully Loaded (0 Balance)</span>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: 'status',
        header: 'Goods Status',
        cell: ({ row }) => {
          const r = row.original;
          const isDelivered = r.status === 'Delivered';
          const isPartiallyDelivered = r.status === 'Partially Delivered';
          const isFullyLoaded = r.status === 'Fully Loaded';
          const isPartiallyLoaded = r.status === 'Partially Loaded';

          return (
            <span
              className={`inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-lg text-xs font-bold tracking-tight shadow-xs whitespace-nowrap ${
                isDelivered
                  ? 'bg-emerald-600 text-white border border-emerald-700 font-black'
                  : isPartiallyDelivered
                  ? 'bg-purple-100 text-purple-900 border border-purple-300 font-black'
                  : isFullyLoaded
                  ? 'bg-emerald-100 text-emerald-900 border border-emerald-300 font-black'
                  : isPartiallyLoaded
                  ? 'bg-blue-100 text-blue-900 border border-blue-300 font-black'
                  : 'bg-amber-100 text-amber-900 border border-amber-300 font-bold'
              }`}
            >
              {isDelivered && <CheckCircle2 className="w-3.5 h-3.5 text-white shrink-0" />}
              {isPartiallyDelivered && <Truck className="w-3.5 h-3.5 text-purple-700 shrink-0" />}
              {isFullyLoaded && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />}
              {isPartiallyLoaded && <Split className="w-3.5 h-3.5 text-blue-700 shrink-0" />}
              {!isDelivered && !isPartiallyDelivered && !isFullyLoaded && !isPartiallyLoaded && <Clock className="w-3.5 h-3.5 text-amber-700 shrink-0" />}
              <span>
                {isDelivered
                  ? `Delivered (${r.quantity} CTN)`
                  : isPartiallyDelivered
                  ? `Partially Delivered (${(r as any).deliveredQuantity || r.loadedQuantity || 0}/${r.quantity} CTN)`
                  : isFullyLoaded
                  ? 'Fully Loaded'
                  : isPartiallyLoaded
                  ? `Partially Loaded (${r.loadedQuantity || 0}/${r.quantity} CTN)`
                  : 'Received in Warehouse'}
              </span>
            </span>
          );
        },
      },
      {
        id: 'containerAllocation',
        header: 'Loaded Container / Status',
        cell: ({ row }) => {
          const r = row.original;
          const containersFromReceipt = r.containers && r.containers.length > 0 ? r.containers : [];

          // Dynamic lookup from loadingPlans state in Redux as well
          let resolvedContainers = [...containersFromReceipt];
          if (resolvedContainers.length === 0) {
            const rKey = (r.receipt || '').toUpperCase().trim();
            const rWh = (r.warehouse || '').toUpperCase().trim();
            for (const p of loadingPlans) {
              const planWh = (p.warehouse || '').toUpperCase().trim();
              for (const item of (p.items || []) as any[]) {
                const itemWh = (item.warehouse || planWh || '').toUpperCase().trim();
                const isMatch =
                  (item.receiptId && String(item.receiptId) === String(r._id)) ||
                  ((item.receipt || '').toUpperCase().trim() === rKey &&
                   Boolean(rWh && itemWh ? rWh === itemWh : true));
                if (isMatch) {
                  resolvedContainers.push({
                    container: p.container,
                    containerNumber: p.containerNumber || '',
                    shippingLine: p.shippingLine || 'MSC',
                    quantity: item.quantity,
                  });
                }
              }
            }
          }

          if (resolvedContainers.length > 0) {
            return (
              <div className="flex flex-col gap-1 py-0.5">
                {resolvedContainers.map((c, idx) => (
                  <button
                    key={`${c.container}-${idx}`}
                    type="button"
                    onClick={() => {
                      const targetPlan = loadingPlans.find(
                        (p) => p.container.toUpperCase() === c.container.toUpperCase()
                      );
                      if (targetPlan) {
                        dispatch(setActivePlan(targetPlan));
                        setActiveSubTab('plans');
                      }
                    }}
                    title={`Click to view loading plan for ${c.container}`}
                    className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-xs font-bold bg-slate-900 hover:bg-red-600 text-white transition shadow-xs text-left max-w-fit cursor-pointer group"
                  >
                    <Boxes className="w-3 h-3 text-red-400 group-hover:text-white shrink-0" />
                    <span className="font-mono font-black">{c.container}</span>
                    {c.containerNumber ? (
                      <span className="text-[11px] text-amber-300 font-mono">({c.containerNumber})</span>
                    ) : null}
                    <span className="text-[10px] bg-white/20 text-white px-1.5 py-0.5 rounded-full font-sans ml-1">
                      {c.quantity} CTN
                    </span>
                  </button>
                ))}
              </div>
            );
          }

          return (
            <span className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
              <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0"></span>
              <span>Available (To Load)</span>
            </span>
          );
        },
      },
      {
        id: 'commodity',
        header: 'Commodity / Items',
        cell: ({ row }) => {
          const r = row.original;
          const hasMultiItems = r.items && r.items.length > 1;

          if (hasMultiItems) {
            return (
              <div className="text-slate-700 max-w-[260px] space-y-1 py-0.5">
                <div className="flex items-center space-x-1.5">
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-black bg-indigo-600 text-white tracking-tight shrink-0">
                    {r.items!.length} Items
                  </span>
                  <span className="truncate font-semibold text-xs text-slate-800" title={r.english || r.commodity || ''}>
                    {r.items![0]?.itemName || r.english || r.commodity}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {r.items!.slice(0, 3).map((it, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center space-x-1 text-[10px] bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded border border-slate-200 font-medium"
                      title={`${it.itemName}: ${it.quantity} CTN`}
                    >
                      <span className="truncate max-w-[80px]">{it.itemName}</span>
                      <strong className="text-slate-900 font-bold">{it.quantity} CTN</strong>
                    </span>
                  ))}
                  {r.items!.length > 3 && (
                    <span className="text-[10px] text-slate-500 font-bold self-center">
                      +{r.items!.length - 3} more
                    </span>
                  )}
                </div>
              </div>
            );
          }

          return (
            <div className="text-slate-700 max-w-[200px] truncate" title={r.english || r.commodity || ''}>
              <div className="truncate font-semibold">{r.english || r.commodity || 'General Goods'}</div>
              {r.chinese && <div className="text-[10px] text-slate-400 truncate">{r.chinese}</div>}
            </div>
          );
        },
      },
      {
        id: 'marks',
        header: 'Marks',
        cell: ({ row }) => {
          const r = row.original;
          return (
            <span className="text-slate-500 font-mono text-[11px]">
              {[r.mainMarka ? `M:${r.mainMarka}` : '', r.subMarka ? `S:${r.subMarka}` : '']
                .filter(Boolean)
                .join(' ') || '-'}
            </span>
          );
        },
      }
    );

    if (!readOnly) {
      cols.push({
        id: 'actions',
        header: () => <div className="text-right">Loader Action</div>,
        cell: ({ row }) => {
          const r = row.original;
          const avail = r.remainingQuantity !== undefined ? r.remainingQuantity : r.quantity - (r.loadedQuantity || 0);
          const isComplete = avail <= 0;

          return (
            <div className="inline-flex items-center space-x-1.5 justify-end w-full">
              <button
                type="button"
                onClick={() => {
                  setNotificationReceiptDate(r.date || '');
                  setActiveSubTab('notifications');
                }}
                title="Send party arrival notification / WhatsApp message"
                className="inline-flex items-center space-x-1 px-2 py-1 rounded-lg text-xs font-bold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 transition shadow-2xs"
              >
                <MessageSquare className="w-3.5 h-3.5 text-emerald-600" />
                <span>Message</span>
              </button>

              <button
                type="button"
                onClick={() => handleOpenAddStock(r)}
                title="Adjust godown stock: Add (+) or Less (-) cartons, weight (KG), volume (CBM)"
                className="inline-flex items-center space-x-1 px-2 py-1 rounded-lg text-xs font-bold bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 hover:border-indigo-300 transition shadow-2xs"
              >
                <Plus className="w-3.5 h-3.5 text-indigo-600" />
                <span>+/- Stock</span>
              </button>

              <button
                type="button"
                onClick={() => handleOpenRateModal(r)}
                title="Save or edit Rate of Goods, multi-items, CTN, CBM, weight, cost, remarks"
                className={`inline-flex items-center space-x-1 px-2 py-1 rounded-lg text-xs font-bold transition shadow-2xs ${
                  (r.goodsItems && r.goodsItems.length > 0) || r.rate || r.remarks
                    ? 'bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300'
                    : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300'
                }`}
              >
                <Coins className="w-3.5 h-3.5" />
                <span>{(r.goodsItems && r.goodsItems.length > 0) || r.rate ? 'Edit Rate' : 'Rate'}</span>
              </button>

              <button
                type="button"
                onClick={() => handleOpenSingleEdit(r)}
                title="Edit warehouse receipt details (Change cartons, commodity, marks)"
                className="inline-flex items-center p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 border border-slate-200 hover:border-blue-200 transition"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>

              <button
                onClick={() => handleOpenSplit(r)}
                disabled={isComplete}
                title={isComplete ? 'Fully loaded / delivered into containers' : `Split & load remaining ${avail} carton(s) into container plan`}
                className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-xs font-bold transition shadow-sm ${
                  isComplete
                    ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                    : 'bg-red-600 hover:bg-red-700 text-white'
                }`}
              >
                <Split className="w-3.5 h-3.5" />
                <span>{avail > 0 && (r.loadedQuantity || 0) > 0 ? `Load ${avail} CTN` : 'Split'}</span>
              </button>

              <button
                onClick={() => handleDeleteReceipt(r)}
                title="Delete wrong receipt from warehouse stock"
                className="inline-flex items-center p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 border border-slate-200 hover:border-red-200 transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        },
      });
    }

    return cols;
  }, [filteredReceipts, selectedReceiptIds, readOnly]);

  // TanStack Columns for Active Plan Manifest Items (Loaded Cargo)
  const manifestColumns = useMemo<ColumnDef<any>[]>(() => {
    const cols: ColumnDef<any>[] = [
      {
        id: 'index',
        header: '#',
        cell: ({ row }) => <span className="text-slate-400">{row.index + 1}</span>,
      },
      {
        accessorKey: 'receipt',
        header: 'Receipt #',
        cell: ({ row }) => (
          <span className="font-bold font-mono text-slate-900">{row.original.receipt}</span>
        ),
      },
      {
        accessorKey: 'party',
        header: 'Party / Shipper',
        cell: ({ row }) => (
          <span className="font-semibold text-slate-800">{row.original.party || 'General Party'}</span>
        ),
      },
      {
        accessorKey: 'quantity',
        header: () => <div className="text-center">Loaded Qty</div>,
        cell: ({ row }) => (
          <span className="text-center font-bold text-emerald-600 block">{row.original.quantity} CTN</span>
        ),
      },
      {
        id: 'rateAndGoods',
        header: 'Rate of Goods & Items',
        cell: ({ row }) => {
          const item = row.original;
          const goods = item.goodsItems && Array.isArray(item.goodsItems) && item.goodsItems.length > 0 ? item.goodsItems : null;
          const hasRate = Boolean(item.rate && String(item.rate).trim());
          const isFixed = Boolean(item.rateFixed);

          return (
            <div className="space-y-1 py-0.5">
              {goods && goods.length > 0 ? (
                <div>
                  <div className="flex items-center space-x-1.5 flex-wrap gap-y-1">
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-black bg-indigo-100 text-indigo-800 border border-indigo-200">
                      {goods.length} {goods.length === 1 ? 'Item' : 'Items'}
                    </span>
                    {isFixed && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                        Rate Fixed
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-700 font-medium space-y-0.5">
                    {goods.slice(0, 2).map((g: any, idx: number) => (
                      <div key={idx} className="truncate max-w-[220px]">
                        <span className="font-semibold text-slate-900">{g.name || 'Item'}</span>: {g.rate ? `₹${g.rate}/${g.rateUnit || 'CTN'}` : 'No Rate'} {g.ctn ? `(${g.ctn} CTN)` : ''}
                      </div>
                    ))}
                    {goods.length > 2 && (
                      <span className="text-[10px] text-indigo-600 font-bold">+{goods.length - 2} more items</span>
                    )}
                  </div>
                </div>
              ) : hasRate ? (
                <div className="flex items-center space-x-1">
                  <span className="font-mono font-bold text-slate-900 text-xs">₹{item.rate}</span>
                  {isFixed && (
                    <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                      Fixed
                    </span>
                  )}
                </div>
              ) : (
                <span className="text-slate-400 italic text-[11px]">No Rate Set</span>
              )}
            </div>
          );
        },
      },
      {
        id: 'costAndMetrics',
        header: 'Cargo Cost & Metrics',
        cell: ({ row }) => {
          const item = row.original;
          const costVal = item.totalCost || item.cost;
          return (
            <div className="space-y-0.5 py-0.5">
              {costVal ? (
                <div className="font-mono font-black text-emerald-700 text-xs">
                  ₹{Number(costVal) ? Number(costVal).toLocaleString() : costVal}
                </div>
              ) : (
                <span className="text-slate-400 text-[11px] italic">Cost: —</span>
              )}
              <div className="text-[10px] text-slate-500 font-medium">
                {[item.volume ? `${item.volume} CBM` : '', item.weight ? `${item.weight} KG` : '']
                  .filter(Boolean)
                  .join(' • ') || 'Metrics: —'}
              </div>
            </div>
          );
        },
      },
      {
        id: 'remarksAndLabeller',
        header: 'Remarks / Labeller',
        cell: ({ row }) => {
          const item = row.original;
          const remarks = (item.remarks || '').trim();
          const isLabbler = Boolean(item.isLabblerGoods || remarks);
          return (
            <div className="space-y-1 py-0.5 max-w-[180px]">
              {isLabbler && (
                <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-900 border border-amber-300">
                  <Tag className="w-2.5 h-2.5 text-amber-700" />
                  <span>Labeller Goods</span>
                </span>
              )}
              {remarks ? (
                <p className="text-[11px] text-slate-600 truncate font-medium" title={remarks}>
                  {remarks}
                </p>
              ) : !isLabbler ? (
                <span className="text-slate-300 text-xs">—</span>
              ) : null}
            </div>
          );
        },
      },
      {
        id: 'commodity',
        header: 'Loaded Item Name(s)',
        cell: ({ row }) => {
          const item = row.original;
          const goods = item.goodsItems && Array.isArray(item.goodsItems) && item.goodsItems.length > 0 ? item.goodsItems : null;
          const currentName = item.english || item.commodity || 'General Cargo';

          if (goods && goods.length > 0) {
            return (
              <div className="space-y-1 py-0.5 max-w-[240px]">
                <div className="flex items-center space-x-1.5 flex-wrap">
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-black bg-emerald-100 text-emerald-800 border border-emerald-300">
                    New Item{goods.length > 1 ? `s (${goods.length})` : ''}
                  </span>
                </div>
                <div className="space-y-0.5">
                  {goods.map((g: any, idx: number) => (
                    <div key={idx} className="text-xs font-bold text-slate-900 truncate">
                      • {g.name || 'Item'} <span className="font-normal text-slate-500">({g.ctn || item.quantity || 1} CTN{g.cbm ? `, ${g.cbm} CBM` : ''}{g.weight ? `, ${g.weight} KG` : ''})</span>
                    </div>
                  ))}
                </div>
                {item.chinese && <div className="text-[10px] text-slate-400 truncate">{item.chinese}</div>}
              </div>
            );
          }

          return (
            <div className="space-y-0.5 py-0.5 max-w-[200px]">
              <div className="font-bold text-slate-900 text-xs truncate" title={currentName}>
                {currentName}
              </div>
              {item.chinese && (
                <div className="text-[10px] text-slate-400 truncate">{item.chinese}</div>
              )}
            </div>
          );
        },
      },
    ];

    if (!readOnly) {
      cols.push({
        id: 'action',
        header: () => <div className="text-right">Action</div>,
        cell: ({ row }) => {
          const item = row.original;
          const hasSavedRate = Boolean((item.goodsItems && item.goodsItems.length > 0) || item.rate || item.totalCost || item.cost || item.remarks);

          return (
            <div className="flex items-center justify-end space-x-1.5">
              <button
                type="button"
                onClick={() => handleOpenRateModal(item)}
                className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-xs font-bold transition shadow-xs ${
                  hasSavedRate
                    ? 'bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300'
                    : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                }`}
                title={hasSavedRate ? 'Edit saved rate of goods, items, cost, and remarks' : 'Save rate of goods, items, cost, and remarks'}
              >
                {hasSavedRate ? (
                  <>
                    <Pencil className="w-3 h-3 text-amber-700" />
                    <span>Edit Rate</span>
                  </>
                ) : (
                  <>
                    <Calculator className="w-3 h-3 text-emerald-200" />
                    <span>+ Set Rate</span>
                  </>
                )}
              </button>

              <button
                onClick={() => handleDeallocateItem(row.original._id)}
                className="text-red-500 hover:text-red-700 p-1.5 rounded-lg hover:bg-red-50 transition border border-transparent hover:border-red-200"
                title="Remove item and return quantity to warehouse stock"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        },
      });
    }

    return cols;
  }, [readOnly]);

  // TanStack Table Instances
  const receiptsTable = useReactTable({
    data: filteredReceipts,
    columns: receiptColumns,
    state: {
      sorting: receiptSorting,
    },
    onSortingChange: setReceiptSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: {
      pagination: {
        pageSize: 25,
      },
    },
  });

  const manifestTable = useReactTable({
    data: activePlan?.items || [],
    columns: manifestColumns,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  return (
    <div className="space-y-6">
      {/* Banner & Action Notification */}
      {actionMessage && (
        <div
          className={`p-4 rounded-xl flex items-center justify-between shadow-sm transition-all ${
            actionMessage.type === 'success'
              ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
              : 'bg-red-50 border border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-center space-x-3">
            {actionMessage.type === 'success' ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />
            )}
            <span className="text-sm font-semibold">{actionMessage.text}</span>
          </div>
          <button
            onClick={() => dispatch(clearActionMessage())}
            className="text-slate-400 hover:text-slate-600 p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Metrics Cards Header */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between text-slate-500 mb-1">
            <span className="text-xs font-bold uppercase tracking-wider">Total Inward Receipts</span>
            <Package className="w-4 h-4 text-blue-500" />
          </div>
          <div className="text-2xl font-black text-slate-900">{metrics.receiptCount}</div>
          <div className="text-[11px] text-slate-400 mt-1">Across China Warehouses</div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between text-slate-500 mb-1">
            <span className="text-xs font-bold uppercase tracking-wider">Total Cartons Inward</span>
            <Boxes className="w-4 h-4 text-indigo-500" />
          </div>
          <div className="text-2xl font-black text-indigo-900">{metrics.totalInward} <span className="text-xs font-semibold text-slate-400">CTN</span></div>
          <div className="text-[11px] text-slate-400 mt-1">Gross Inward Volume</div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between text-slate-500 mb-1">
            <span className="text-xs font-bold uppercase tracking-wider">Loaded in Containers</span>
            <Truck className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="text-2xl font-black text-emerald-600">{metrics.totalLoaded} <span className="text-xs font-semibold text-slate-400">CTN</span></div>
          <div className="text-[11px] text-slate-400 mt-1">Allocated to Plans</div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between text-slate-500 mb-1">
            <span className="text-xs font-bold uppercase tracking-wider">Remaining Stock</span>
            <Warehouse className="w-4 h-4 text-amber-500" />
          </div>
          <div className="text-2xl font-black text-amber-600">{metrics.totalRemaining} <span className="text-xs font-semibold text-slate-400">CTN</span></div>
          <div className="text-[11px] text-slate-400 mt-1">Awaiting Container Loading</div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between text-slate-500 mb-1">
            <span className="text-xs font-bold uppercase tracking-wider">Active Loading Plans</span>
            <Layers className="w-4 h-4 text-purple-500" />
          </div>
          <div className="text-2xl font-black text-purple-900">{metrics.planCount}</div>
          <div className="text-[11px] text-slate-400 mt-1">Internal Containers</div>
        </div>
      </div>

      {/* Sub-Navigation Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex items-center space-x-2">
          <button
            onClick={() => setActiveSubTab('stock')}
            className={`flex items-center space-x-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
              activeSubTab === 'stock'
                ? 'bg-red-600 text-white shadow-md shadow-red-200'
                : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
            }`}
          >
            <Warehouse className="w-4 h-4" />
            <span>1. China Warehouse Stock ({filteredReceipts.length})</span>
          </button>

          <button
            onClick={() => setActiveSubTab('plans')}
            className={`flex items-center space-x-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
              activeSubTab === 'plans'
                ? 'bg-red-600 text-white shadow-md shadow-red-200'
                : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
            }`}
          >
            <Truck className="w-4 h-4" />
            <span>2. Loading Plans & Allotments ({loadingPlans.length})</span>
          </button>

          <button
            onClick={() => setActiveSubTab('uploads')}
            className={`flex items-center space-x-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
              activeSubTab === 'uploads'
                ? 'bg-red-600 text-white shadow-md shadow-red-200'
                : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
            }`}
          >
            <History className="w-4 h-4" />
            <span>3. Upload Tracking Records ({uploadHistory.filter((u) => u.status === 'Active').length})</span>
          </button>

          <button
            onClick={() => setActiveSubTab('notifications')}
            className={`flex items-center space-x-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
              activeSubTab === 'notifications'
                ? 'bg-emerald-600 text-white shadow-md shadow-emerald-200'
                : 'bg-white text-emerald-800 hover:bg-emerald-50 border border-emerald-300'
            }`}
          >
            <MessageSquare className="w-4 h-4" />
            <span>4. Party Messages (Notifications / WhatsApp)</span>
          </button>

          <button
            onClick={() => setActiveSubTab('ml-predictor')}
            className={`flex items-center space-x-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
              activeSubTab === 'ml-predictor'
                ? 'bg-indigo-600 text-white shadow-md shadow-indigo-200'
                : 'bg-white text-indigo-800 hover:bg-indigo-50 border border-indigo-300'
            }`}
          >
            <Cpu className="w-4 h-4" />
            <span>5. Auto Loading Plan (68 CBM)</span>
          </button>

          <button
            onClick={() => setActiveSubTab('analytics-charts')}
            className={`flex items-center space-x-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
              activeSubTab === 'analytics-charts'
                ? 'bg-emerald-600 text-white shadow-md shadow-emerald-200'
                : 'bg-white text-emerald-800 hover:bg-emerald-50 border border-emerald-300'
            }`}
          >
            <BarChart3 className="w-4 h-4" />
            <span>6. Analytics & Risk Charts</span>
          </button>
        </div>

        <div className="flex items-center space-x-2 flex-wrap gap-y-1.5">
          <button
            onClick={() => {
              dispatch(fetchWarehouseReceipts());
              dispatch(fetchLoadingPlans());
              dispatch(fetchUploadHistory());
            }}
            disabled={loading}
            className="flex items-center space-x-1.5 px-3 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-semibold shadow-sm transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-red-600' : ''}`} />
            <span>Refresh</span>
          </button>

          {/* Download buttons available for both Admin and Staff */}
          <button
            type="button"
            onClick={() => handleDownloadWarehouseExcel()}
            className="flex items-center space-x-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-sm transition"
            title="Download complete China warehouse stock excel sheet"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-100" />
            <span>Download Warehouse Excel</span>
          </button>

          <button
            type="button"
            onClick={() => handleDownloadLoadingPlanExcel(activePlan?.container || 'ALL')}
            className="flex items-center space-x-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-sm transition"
            title="Download loading plans excel sheet"
          >
            <FileSpreadsheet className="w-4 h-4 text-blue-100" />
            <span>Download Loading Plan Excel</span>
          </button>

          {!readOnly && (
            <>
              <button
                onClick={() => {
                  const userWhs = availableWarehouses.filter((w) => w !== 'ALL');
                  if (userWhs.length === 0) {
                    alert('No China warehouse found! You cannot upload goods or plans until at least one China warehouse is created. Please create a warehouse first.');
                    setWarehouseModalContext('excel');
                    setIsAddWarehouseModalOpen(true);
                    return;
                  }
                  if (!excelUploadWarehouse || excelUploadWarehouse === 'ALL') {
                    setExcelUploadWarehouse(userWhs[0]);
                  }
                  setIsExcelUploadOpen(true);
                }}
                className="flex items-center space-x-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-md transition"
              >
                <FileSpreadsheet className="w-4 h-4 text-indigo-200" />
                <span>Import Chinese Excel</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const userWhs = availableWarehouses.filter((w) => w !== 'ALL');
                  if (userWhs.length > 0 && (!chinaFetchWh || chinaFetchWh === 'ALL')) {
                    setChinaFetchWh(userWhs[0]);
                  }
                  setIsChinaFetchModalOpen(true);
                }}
                className="flex items-center space-x-1.5 px-3.5 py-2 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-slate-950 rounded-xl text-xs font-black shadow-md transition active:scale-95"
                title="Fetch and save receipts directly from China warehouse portal (zg.kuaisongkj.com) into DB"
              >
                <Zap className="w-4 h-4 text-slate-950" />
                <span>⚡ Get Data (China WH)</span>
              </button>

              <button
                type="button"
                disabled={isAuditingChina}
                onClick={() => handleRunChinaAudit('24h')}
                className="flex items-center space-x-1.5 px-3.5 py-2 bg-gradient-to-r from-indigo-600 to-blue-700 hover:from-indigo-700 hover:to-blue-800 disabled:opacity-50 text-white rounded-xl text-xs font-black shadow-md transition active:scale-95"
                title="Check and compare Chinese warehouse vs DB warehouse (CTN, CBM, Weight) and accept updates"
              >
                {isAuditingChina ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin text-white" />
                    <span>Comparing...</span>
                  </>
                ) : (
                  <>
                    <Search className="w-4 h-4 text-blue-200" />
                    <span>🔍 Check &amp; Compare (China vs DB)</span>
                  </>
                )}
              </button>

              <button
                onClick={() => {
                  const userWhs = availableWarehouses.filter((w) => w !== 'ALL');
                  if (userWhs.length === 0) {
                    alert('No China warehouse found! You cannot enter received goods until at least one China warehouse is created. Please create a warehouse first.');
                    setWarehouseModalContext('receive');
                    setIsAddWarehouseModalOpen(true);
                    return;
                  }
                  if (!receiveWarehouse || receiveWarehouse === 'ALL') {
                    setReceiveWarehouse(userWhs[0]);
                  }
                  setIsReceiveModalOpen(true);
                }}
                className="flex items-center space-x-1.5 px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold shadow-md transition"
              >
                <Plus className="w-4 h-4 text-emerald-200" />
                <span>Receive Goods (China WH)</span>
              </button>

              <button
                onClick={() => {
                  const userWhs = availableWarehouses.filter((w) => w !== 'ALL');
                  if (userWhs.length === 0) {
                    alert('No China warehouse found! You cannot create a loading plan until at least one China warehouse is created. Please create a warehouse first.');
                    setWarehouseModalContext('plan');
                    setIsAddWarehouseModalOpen(true);
                    return;
                  }
                  if (!newPlanWarehouse || newPlanWarehouse === 'ALL') {
                    setNewPlanWarehouse(userWhs[0]);
                  }
                  setIsCreatePlanOpen(true);
                }}
                className="flex items-center space-x-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold shadow-md transition"
              >
                <Plus className="w-4 h-4 text-red-400" />
                <span>New Loading Plan</span>
              </button>

              {loadingPlans.length > 0 && (
                <button
                  onClick={() => handleOpenAllotModal()}
                  className="flex items-center space-x-1.5 px-3.5 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold shadow-md transition"
                  title="Allot actual ISO carrier container number into an internal container plan"
                >
                  <Anchor className="w-4 h-4 text-white" />
                  <span>Allot Actual Container</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {readOnly && (
        <div className="bg-blue-50 border border-blue-200 rounded-2xl p-3.5 flex items-center justify-between text-xs text-blue-900 font-medium shadow-xs">
          <div className="flex items-center space-x-2.5">
            <ShieldCheck className="w-5 h-5 text-blue-600 shrink-0" />
            <div>
              <strong className="font-bold">Staff View (Read-Only):</strong> Full visibility into China Warehouse Stock &amp; Container Loading Plans. You can download Excel sheets. Modifying, creating, or deleting records is restricted to Super Admin.
            </div>
          </div>
          <span className="font-mono text-[10px] bg-blue-200 text-blue-900 font-black px-2.5 py-1 rounded-md shrink-0">
            DOWNLOAD ONLY
          </span>
        </div>
      )}

      {/* SUB-TAB 1: CHINA WAREHOUSE INWARD STOCK */}
      {activeSubTab === 'stock' && (
        <div className="space-y-4">
          {/* Prominent China Warehouse Portal & Parameter Audit Bar */}
          <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 rounded-2xl p-4 text-white shadow-md flex flex-col md:flex-row md:items-center justify-between gap-4 border border-indigo-900/50">
            <div className="flex items-center space-x-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center shrink-0">
                <Zap className="w-5 h-5 text-amber-300" />
              </div>
              <div>
                <div className="flex items-center space-x-2">
                  <h4 className="font-black text-sm uppercase tracking-wider text-white">
                    China Warehouse Live Sync &amp; Verification
                  </h4>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-500 text-white shadow-xs">
                    Live Portal
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-blue-500 text-white shadow-xs">
                    CTN • CBM • Weight
                  </span>
                </div>
                <p className="text-xs text-slate-300 mt-0.5">
                  Fetch live data from Guangzhou (RS-21), Yiwu (AS-14, YW-55) &amp; Air (KS-29), auto-translate with Gemini AI, and compare DB vs China portal.
                </p>
              </div>
            </div>

            <div className="flex items-center space-x-2.5 shrink-0 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  const userWhs = availableWarehouses.filter((w) => w !== 'ALL');
                  if (userWhs.length > 0 && (!chinaFetchWh || chinaFetchWh === 'ALL')) {
                    setChinaFetchWh(userWhs[0]);
                  }
                  setIsChinaFetchModalOpen(true);
                }}
                className="px-4 py-2 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 active:scale-95 text-slate-950 font-black text-xs rounded-xl shadow-md transition flex items-center space-x-1.5"
                title="Fetch data/receipt from Chinese warehouse portal into DB"
              >
                <Zap className="w-4 h-4 text-slate-950" />
                <span>⚡ Get Data (China WH)</span>
              </button>

              <button
                type="button"
                disabled={isAuditingChina}
                onClick={() => handleRunChinaAudit('24h')}
                className="px-4 py-2 bg-gradient-to-r from-indigo-500 via-blue-600 to-blue-700 hover:from-indigo-600 hover:to-blue-800 disabled:opacity-50 active:scale-95 text-white font-black text-xs rounded-xl shadow-md transition flex items-center space-x-1.5"
                title="Compare Chinese warehouse vs DB warehouse (CTN, CBM, Weight) and accept updates"
              >
                {isAuditingChina ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin text-white" />
                    <span>Auditing DB vs China...</span>
                  </>
                ) : (
                  <>
                    <Search className="w-4 h-4 text-blue-200" />
                    <span>🔍 Check &amp; Compare DB</span>
                  </>
                )}
              </button>
            </div>
          </div>
          {/* Filters Bar */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {/* Warehouse Filter */}
              <div className="flex items-center space-x-1.5">
                <MapPin className="w-4 h-4 text-slate-400" />
                <select
                  value={selectedWarehouse}
                  onChange={(e) => dispatch(setSelectedWarehouse(e.target.value))}
                  className="px-3 py-1.5 text-xs font-semibold rounded-xl border border-slate-200 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-red-500"
                >
                  {availableWarehouses.map((w) => (
                    <option key={w} value={w}>
                      {w === 'ALL' ? 'All China Warehouses' : w}
                    </option>
                  ))}
                </select>

                {!readOnly && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setWarehouseModalContext('filter');
                        setIsAddWarehouseModalOpen(true);
                      }}
                      className="px-2 py-1.5 text-xs font-bold rounded-xl border border-slate-200 bg-slate-50 hover:bg-red-50 hover:border-red-200 text-slate-700 hover:text-red-600 transition flex items-center space-x-1"
                      title="Create new China warehouse if not found in list"
                    >
                      <Plus className="w-3.5 h-3.5 text-red-500" />
                      <span>+ Warehouse</span>
                    </button>

                    {selectedWarehouse !== 'ALL' && (
                      <button
                        type="button"
                        onClick={handleOpenEditWarehouse}
                        disabled={actionLoading}
                        className="px-2 py-1.5 text-xs font-bold rounded-xl border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 transition flex items-center space-x-1"
                        title={`Edit name of warehouse '${selectedWarehouse}'`}
                      >
                        <Pencil className="w-3.5 h-3.5 text-blue-600" />
                        <span>Edit WH</span>
                      </button>
                    )}

                    {selectedWarehouse !== 'ALL' && (
                      <button
                        type="button"
                        onClick={() => handleDeleteWarehouse()}
                        disabled={actionLoading}
                        className="px-2 py-1.5 text-xs font-bold rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 transition flex items-center space-x-1"
                        title={`Delete warehouse '${selectedWarehouse}' (Only allowed if ZERO data is mapped)`}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-red-600" />
                        <span>Delete WH</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleOpenTransferModalForAll(selectedWarehouse !== 'ALL' ? selectedWarehouse : undefined)}
                      className="px-2.5 py-1.5 text-xs font-bold rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 transition flex items-center space-x-1"
                      title="Transfer goods from one China warehouse to another"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5 text-emerald-600" />
                      <span>⇄ Transfer Goods</span>
                    </button>
                  </>
                )}
              </div>

              {/* Status Filter */}
              <div className="flex items-center space-x-1 overflow-x-auto">
                {[
                  { id: 'all', label: 'All Status' },
                  { id: 'Received', label: 'Received in Warehouse' },
                  { id: 'Partially Loaded', label: 'Partially Loaded' },
                  { id: 'Fully Loaded', label: 'Fully Loaded' },
                  { id: 'Partially Delivered', label: 'Partially Delivered' },
                  { id: 'Delivered', label: 'Delivered' },
                ].map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => dispatch(setStatusFilter(st.id as any))}
                    className={`px-3 py-1 rounded-lg text-xs font-bold transition whitespace-nowrap ${
                      statusFilter === st.id || (st.id === 'Received' && statusFilter === 'Received in Warehouse')
                        ? 'bg-slate-900 text-white shadow-sm font-black'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Search Box, 15-Day/All Toggle & Download Excel Button */}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  const next = !stockShowAllHistory;
                  setStockShowAllHistory(next);
                  dispatch(fetchWarehouseReceipts({ days: next ? 'all' : 15, search: searchTerm.trim() || undefined }));
                }}
                className={`px-2.5 py-1.5 text-[11px] font-bold rounded-xl border transition shrink-0 ${
                  stockShowAllHistory
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                }`}
                title="By default last 15 days load instantly; search box automatically searches ALL records or click to load full history"
              >
                {stockShowAllHistory ? 'Showing All History' : 'Last 15 Days (Fast) • Load All'}
              </button>

              <button
                type="button"
                onClick={() => handleDownloadWarehouseExcel()}
                className="px-3 py-1.5 text-xs font-bold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white transition flex items-center space-x-1.5 shadow-sm shrink-0"
                title="Download complete China warehouse stock excel sheet"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-100" />
                <span>Download WH Excel</span>
              </button>

              <div className="relative min-w-[230px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  placeholder="Type Receipt #, Container, Party, Marka (Searches All)..."
                  value={searchTerm}
                  onChange={(e) => dispatch(setSearchTerm(e.target.value))}
                  className="w-full pl-9 pr-3 py-1.5 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500 bg-slate-50 focus:bg-white"
                />
              </div>
            </div>
          </div>

          {/* Bulk Selection Action Bar */}
          {!readOnly && selectedReceiptIds.size > 0 && (
            <div className="bg-slate-900 text-white p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3 shadow-lg border border-slate-800 animate-fadeIn">
              <div className="flex items-center space-x-3">
                <span className="bg-red-600 text-white font-mono font-black text-xs px-2.5 py-1 rounded-lg">
                  {selectedReceiptIds.size} Selected
                </span>
                <span className="text-xs text-slate-300 font-medium">
                  China warehouse stock receipts selected for batch actions
                </span>
                {selectedWithLoadedCargo.length > 0 && (
                  <span className="text-[10px] font-bold text-amber-300 bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 rounded-md">
                    ⚠️ {selectedWithLoadedCargo.length} item(s) have container allocations
                  </span>
                )}
              </div>

              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={handleOpenTransferModalForSelected}
                  className="flex items-center space-x-1.5 px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-sm"
                  title="Transfer selected receipts to another China warehouse"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5 text-emerald-200" />
                  <span>Transfer Goods ({selectedReceiptIds.size})</span>
                </button>

                <button
                  type="button"
                  onClick={() => setIsBulkEditOpen(true)}
                  className="flex items-center space-x-1.5 px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition shadow-sm"
                >
                  <Pencil className="w-3.5 h-3.5 text-blue-200" />
                  <span>Bulk Edit ({selectedReceiptIds.size})</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setForceBulkDelete(false);
                    setIsBulkDeleteOpen(true);
                  }}
                  className="flex items-center space-x-1.5 px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold transition shadow-sm"
                >
                  <Trash2 className="w-3.5 h-3.5 text-red-200" />
                  <span>Bulk Delete ({selectedReceiptIds.size})</span>
                </button>

                <button
                  type="button"
                  onClick={() => setSelectedReceiptIds(new Set())}
                  className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold transition border border-slate-700"
                >
                  Deselect All
                </button>
              </div>
            </div>
          )}

          {/* Receipts Table (Powered by @tanstack/react-table) */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  {receiptsTable.getHeaderGroups().map((headerGroup) => (
                    <tr
                      key={headerGroup.id}
                      className="bg-slate-900 text-white text-[11px] font-bold uppercase tracking-wider border-b border-slate-800"
                    >
                      {headerGroup.headers.map((header) => (
                        <th key={header.id} className="py-3 px-3">
                          {header.isPlaceholder
                            ? null
                            : flexRender(header.column.columnDef.header, header.getContext())}
                        </th>
                      ))}
                    </tr>
                  ))}
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium">
                  {receiptsTable.getRowModel().rows.length === 0 ? (
                    <tr>
                      <td colSpan={receiptColumns.length} className="py-12 text-center text-slate-400 italic">
                        No warehouse receipts matching the selected criteria.
                      </td>
                    </tr>
                  ) : (
                    receiptsTable.getRowModel().rows.map((row) => {
                      const isSelected = selectedReceiptIds.has(row.original._id || row.original.receipt);
                      return (
                        <tr
                          key={row.id}
                          className={`transition ${
                            isSelected ? 'bg-red-50/60 hover:bg-red-50' : 'hover:bg-slate-50'
                          }`}
                        >
                          {row.getVisibleCells().map((cell) => (
                            <td key={cell.id} className="py-3 px-3">
                              {flexRender(cell.column.columnDef.cell, cell.getContext())}
                            </td>
                          ))}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* TanStack Table Pagination */}
            {receiptsTable.getPageCount() > 1 && (
              <div className="p-4 border-t border-slate-200 bg-slate-50/50 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
                <div className="text-slate-500 font-medium">
                  Showing{' '}
                  <strong className="text-slate-900">
                    {receiptsTable.getState().pagination.pageIndex * receiptsTable.getState().pagination.pageSize + 1}
                  </strong>{' '}
                  to{' '}
                  <strong className="text-slate-900">
                    {Math.min(
                      (receiptsTable.getState().pagination.pageIndex + 1) * receiptsTable.getState().pagination.pageSize,
                      filteredReceipts.length
                    )}
                  </strong>{' '}
                  of <strong className="text-slate-900">{filteredReceipts.length}</strong> receipts
                </div>

                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    onClick={() => receiptsTable.previousPage()}
                    disabled={!receiptsTable.getCanPreviousPage()}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 font-semibold disabled:opacity-40 disabled:cursor-not-allowed transition"
                  >
                    Previous
                  </button>
                  <span className="font-bold text-slate-700 px-2">
                    Page {receiptsTable.getState().pagination.pageIndex + 1} of {receiptsTable.getPageCount()}
                  </span>
                  <button
                    type="button"
                    onClick={() => receiptsTable.nextPage()}
                    disabled={!receiptsTable.getCanNextPage()}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 font-semibold disabled:opacity-40 disabled:cursor-not-allowed transition"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUB-TAB 2: LOADING PLANS & INTERNAL CONTAINERS */}
      {activeSubTab === 'plans' && (
        <div className="space-y-6">
          {/* Plans Filter Tabs & Search Bar */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-white p-3.5 rounded-2xl border border-slate-200 shadow-xs">
            <div className="flex items-center space-x-1.5 overflow-x-auto">
              <button
                type="button"
                onClick={() => setPlanFilterStatus('all')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                  planFilterStatus === 'all'
                    ? 'bg-slate-900 text-white shadow-sm font-black'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                All Plans ({loadingPlans.length})
              </button>
              <button
                type="button"
                onClick={() => setPlanFilterStatus('active')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                  planFilterStatus === 'active'
                    ? 'bg-blue-600 text-white shadow-sm font-black'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                Active / In Transit (
                {loadingPlans.filter((p) => !p.isDelivered && !(p.status && p.status.toLowerCase().includes('deliver'))).length}
                )
              </button>
              <button
                type="button"
                onClick={() => setPlanFilterStatus('delivered')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap flex items-center space-x-1.5 ${
                  planFilterStatus === 'delivered'
                    ? 'bg-emerald-600 text-white shadow-sm font-black'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>
                  Delivered / Reached Destination (
                  {
                    loadingPlans.filter(
                      (p) =>
                        p.isDelivered ||
                        (p.deliveryDate && p.deliveryDate.trim() && p.deliveryDate !== '—' && p.deliveryDate !== 'N/A' && p.deliveryDate !== 'In Transit') ||
                        (p.status && p.status.toLowerCase().trim() === 'delivered')
                    ).length
                  }
                  )
                </span>
              </button>
            </div>

            <div className="flex items-center space-x-2 flex-wrap sm:flex-nowrap gap-y-2">
              {apiStats && (
                <div
                  className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-xl text-xs whitespace-nowrap shadow-xs border ${
                    apiStats.status === 'invalid_key'
                      ? 'bg-rose-50 border-rose-200 text-rose-800'
                      : (apiStats.remainingCalls ?? apiStats.requests_available ?? 0) < 50
                      ? 'bg-rose-50 border-rose-200 text-rose-800'
                      : (apiStats.remainingCalls ?? apiStats.requests_available ?? 0) < 150
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : 'bg-emerald-50 border-emerald-200 text-slate-800'
                  }`}
                  title={
                    apiStats.status === 'invalid_key'
                      ? `JSONCargo API Key Error: ${apiStats.error || 'Key invalid or rejected by JSONCargo'}`
                      : `Remaining JSONCargo API calls: ${apiStats.usedCalls ?? apiStats.requests_made ?? 0} used / ${apiStats.totalCalls ?? apiStats.requests_total ?? 1000} total (Plan: ${apiStats.plan || 'Standard'})`
                  }
                >
                  <Zap className={`w-3.5 h-3.5 ${apiStats.status === 'invalid_key' ? 'text-rose-600' : 'text-amber-500 fill-amber-400'} shrink-0`} />
                  <span className="font-medium">
                    {apiStats.status === 'invalid_key' ? (
                      <span className="text-rose-700 font-bold">API Key Rejected (0 Left)</span>
                    ) : (
                      <>
                        API Syncs Left:
                        <strong className="font-mono text-emerald-800 font-bold ml-1">
                          {apiStats.remainingCalls ?? apiStats.requests_available ?? 0}
                        </strong>
                        <span className="text-slate-400 text-[10px]"> / {apiStats.totalCalls ?? apiStats.requests_total ?? 1000}</span>
                      </>
                    )}
                  </span>
                </div>
              )}

              <button
                type="button"
                onClick={() => handleDownloadLoadingPlanExcel(activePlan?.container || 'ALL')}
                className="px-3.5 py-1.5 text-xs font-bold rounded-xl bg-blue-600 hover:bg-blue-700 text-white transition flex items-center space-x-1.5 shadow-sm shrink-0"
                title="Download all or selected loading plan excel sheet"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-blue-100" />
                <span>Download Plan Excel</span>
              </button>

              <div className="relative w-full sm:w-60">
                <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
                <input
                  type="text"
                  value={planSearchQuery}
                  onChange={(e) => setPlanSearchQuery(e.target.value)}
                  placeholder="Search plan, container #, or receipt #..."
                  className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-red-500"
                />
              </div>
            </div>
          </div>

          {filteredLoadingPlans.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-400 text-xs">
              No container plans found matching your filter criteria.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {filteredLoadingPlans.map((plan) => {
                const isSelected = activePlan?.container === plan.container;
                const isArrived = Boolean(
                  plan.status &&
                    (plan.status.toLowerCase().includes('destination') ||
                      plan.status.toLowerCase().includes('arrived') ||
                      plan.status.toLowerCase().includes('reached'))
                );
                return (
                  <div
                    key={plan.container}
                    onClick={() => dispatch(setActivePlan(plan))}
                    className={`bg-white rounded-2xl border p-5 shadow-sm cursor-pointer transition-all hover:shadow-md ${
                      isSelected ? 'border-red-500 ring-2 ring-red-100' : 'border-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center space-x-2">
                        <div className="w-8 h-8 rounded-lg bg-red-100 text-red-700 flex items-center justify-center font-black text-sm">
                          {plan.container.slice(0, 3)}
                        </div>
                        <div>
                          <h4 className="text-base font-black text-slate-900 font-mono">{plan.container}</h4>
                          <span className="text-[11px] text-slate-400">{plan.warehouse || 'China Warehouse'}</span>
                        </div>
                      </div>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                          plan.isDelivered
                            ? 'bg-emerald-100 text-emerald-800'
                            : plan.status === 'Processing for Clearance'
                            ? 'bg-purple-100 text-purple-900'
                            : isArrived
                            ? 'bg-teal-100 text-teal-800'
                            : plan.status === 'In Transit' || plan.containerNumber
                            ? 'bg-blue-100 text-blue-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {plan.isDelivered
                          ? 'Delivered'
                          : plan.status || (plan.containerNumber ? 'In Transit' : 'Pending')}
                      </span>
                    </div>

                    {/* Matched Receipt Search Highlight Banner */}
                    {planSearchQuery.trim() &&
                      plan.items &&
                      plan.items.some(
                        (item) =>
                          (item.receipt || '').toLowerCase().includes(planSearchQuery.toLowerCase().trim()) ||
                          (item.party || '').toLowerCase().includes(planSearchQuery.toLowerCase().trim())
                      ) && (
                        <div className="mb-3 p-2 bg-red-50 border border-red-200 rounded-xl flex items-center space-x-1.5 text-xs text-red-900 font-bold animate-fadeIn">
                          <Package className="w-3.5 h-3.5 text-red-600 shrink-0" />
                          <span className="truncate">
                            Matched Receipt:{' '}
                            <strong className="font-mono text-red-700 font-black">
                              {plan.items
                                .filter(
                                  (item) =>
                                    (item.receipt || '').toLowerCase().includes(planSearchQuery.toLowerCase().trim()) ||
                                    (item.party || '').toLowerCase().includes(planSearchQuery.toLowerCase().trim())
                                )
                                .map((item) => `#${item.receipt} (${item.quantity} CTN)`)
                                .join(', ')}
                            </strong>
                          </span>
                        </div>
                      )}

                    <div className="space-y-2 text-xs border-t border-slate-100 pt-3 text-slate-600">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Actual Carrier No:</span>
                        <span className="font-mono font-bold text-slate-800">
                          {plan.containerNumber ? (
                            <span className="text-red-600">{plan.containerNumber} ({plan.shippingLine})</span>
                          ) : (
                            <span className="text-slate-400 italic">Not Allotted Yet</span>
                          )}
                        </span>
                      </div>

                      <div className="flex justify-between">
                        <span className="text-slate-400">Total Cartons:</span>
                        <span className="font-bold text-slate-900">{plan.totalQuantity || 0} CTN</span>
                      </div>

                      <div className="flex justify-between">
                        <span className="text-slate-400">Shipments Loaded:</span>
                        <span className="font-bold text-slate-900">{plan.shipmentCount || 0} items</span>
                      </div>

                      <div className="flex justify-between">
                        <span className="text-slate-400">Loading Date:</span>
                        <span className="font-semibold text-slate-800">
                          {formatGlobalDate(plan.loadingDate) || plan.loadingDate || 'Pending'}
                        </span>
                      </div>

                      <div className="flex justify-between">
                        <span className="text-slate-400">Destination:</span>
                        <span className="font-semibold text-slate-800 truncate max-w-[160px]" title={plan.shippedTo || 'Nhava Sheva / Mundra, India'}>
                          {plan.shippedTo || 'Nhava Sheva / Mundra, India'}
                        </span>
                      </div>

                      <div className="flex justify-between">
                        <span className="text-slate-400">Actual Vessel ETA:</span>
                        <span className="font-bold text-sky-700 font-mono text-xs">
                          {plan.rawEta ? (formatGlobalDate(plan.rawEta) || plan.rawEta) : 'Pending API'}
                        </span>
                      </div>

                      <div className="flex justify-between">
                        <span className="text-slate-400">Clearance ETA (+10d):</span>
                        <span className="font-bold text-emerald-700 font-mono text-xs">
                          {plan.eta ? (formatGlobalDate(plan.eta) || plan.eta) : 'Pending'}
                        </span>
                      </div>

                      <div className="flex justify-between items-center text-[11px]">
                        <span className="text-slate-400">ETA Last Updated:</span>
                        <span className="font-mono font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                          {(plan.etaUpdatedAt || plan.lastApiSync)
                            ? (formatGlobalDate(plan.etaUpdatedAt || plan.lastApiSync) || String(plan.etaUpdatedAt || plan.lastApiSync))
                            : 'Not Updated'}
                          {plan.apiCallCount ? ` (${plan.apiCallCount} API)` : ''}
                        </span>
                      </div>

                      <div className="flex justify-between items-center pt-1 border-t border-slate-100">
                        <span className="text-slate-400">Status:</span>
                        {plan.isDelivered ? (
                          <span className="text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-full text-[10px] font-black">
                            DELIVERED ({formatGlobalDate(plan.deliveryDate) || plan.deliveryDate || 'Done'}{plan.daysToDeliver !== null && plan.daysToDeliver !== undefined ? ` • ${plan.daysToDeliver}d` : ''})
                          </span>
                        ) : plan.status === 'Processing for Clearance' ? (
                          <span className="text-purple-900 bg-purple-100 px-2 py-0.5 rounded-full text-[10px] font-black border border-purple-300">
                            Processing for Clearance
                          </span>
                        ) : isArrived ? (
                          <span className="text-teal-900 bg-teal-100 px-2 py-0.5 rounded-full text-[10px] font-black border border-teal-300">
                            Arrived
                          </span>
                        ) : (
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                            plan.status === 'In Transit' || plan.containerNumber
                              ? 'bg-blue-100 text-blue-800 border border-blue-200'
                              : 'bg-amber-100 text-amber-800 border border-amber-200'
                          }`}>
                            {plan.status || (plan.containerNumber ? 'In Transit' : 'Pending')}
                          </span>
                        )}
                      </div>
                    </div>

                  <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between gap-1.5 flex-wrap">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDownloadLoadingPlanExcel(plan.container);
                      }}
                      className="px-2 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-lg text-[11px] font-bold transition flex items-center space-x-1"
                      title={`Download Excel loading plan for ${plan.container}`}
                    >
                      <Download className="w-3 h-3 text-blue-600" />
                      <span>Excel</span>
                    </button>

                    {!readOnly && (
                      <>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenAllotModal(plan);
                          }}
                          className="px-2 py-1 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-[11px] font-bold transition flex items-center space-x-1"
                        >
                          <Anchor className="w-3 h-3 text-red-400" />
                          <span>{plan.containerNumber ? 'Edit Actual No' : 'Allot Actual No'}</span>
                        </button>

                        {!plan.isDelivered && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenContainerWiseLoad(plan);
                            }}
                            className="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold transition flex items-center space-x-1 shadow-sm"
                            title={`Load received goods directly into ${plan.container} (Container-wise planning)`}
                          >
                            <Plus className="w-3 h-3 text-emerald-200" />
                            <span>Load Goods</span>
                          </button>
                        )}

                        {!plan.isDelivered && ((plan.shipmentCount && plan.shipmentCount > 0) || (plan.totalQuantity && plan.totalQuantity > 0)) && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setContainerToUnloadGoods(plan);
                            }}
                            className="px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 rounded-lg text-[11px] font-bold transition flex items-center space-x-1 shadow-sm"
                            title={`Unload cargo goods from ${plan.container} (restore back to warehouse stock)`}
                          >
                            <ArrowDownLeft className="w-3 h-3 text-amber-600" />
                            <span>Unload Goods</span>
                          </button>
                        )}

                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenAlterModal(plan);
                          }}
                          className="px-2 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-lg text-[11px] font-bold transition flex items-center space-x-1"
                          title="Alter container alias, actual container number, carrier, or warehouse database-wide"
                        >
                          <Pencil className="w-3 h-3 text-blue-600" />
                          <span>Alter</span>
                        </button>

                        {plan.containerNumber && !plan.isDelivered && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDemapActual(plan);
                            }}
                            className="px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg text-[11px] font-bold transition flex items-center space-x-1"
                            title="De-map actual carrier container so plan returns to Planning"
                          >
                            <X className="w-3 h-3 text-amber-600" />
                            <span>De-map</span>
                          </button>
                        )}

                        {plan.containerNumber && !plan.isDelivered && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSyncContainerEta(plan);
                            }}
                            disabled={isSyncingPlanContainer === plan.container}
                            className="px-2 py-1 bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-300 rounded-lg text-[11px] font-bold transition flex items-center space-x-1"
                            title="Sync live status and arrival ETA from carrier API"
                          >
                            <RefreshCw className={`w-3 h-3 text-sky-600 ${isSyncingPlanContainer === plan.container ? 'animate-spin' : ''}`} />
                            <span>{isSyncingPlanContainer === plan.container ? 'Syncing...' : 'Update Status'}</span>
                          </button>
                        )}

                        {plan.containerNumber && !plan.isDelivered && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenDeliverModal(plan);
                            }}
                            className="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold transition flex items-center space-x-1"
                          >
                            <CheckCircle2 className="w-3 h-3 text-emerald-200" />
                            <span>Deliver</span>
                          </button>
                        )}

                        {plan.isDelivered && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleUnmarkDeliver(plan);
                            }}
                            className="px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 rounded-lg text-[11px] font-bold transition flex items-center space-x-1"
                            title="Revert container delivery status back to Active / In Transit (correct mistake)"
                          >
                            <RotateCcw className="w-3 h-3 text-amber-600" />
                            <span>Make Undelivered</span>
                          </button>
                        )}

                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeletePlan(plan);
                          }}
                          className="px-2 py-1 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-lg text-[11px] font-bold transition flex items-center space-x-1"
                          title="Delete plan (Strict rules: blocked if actual container allotted, API called, or goods loaded)"
                        >
                          <Trash2 className="w-3 h-3 text-red-600" />
                          <span>Delete</span>
                        </button>
                      </>
                    )}

                    <button
                      onClick={() => dispatch(setActivePlan(plan))}
                      className="text-xs font-bold text-red-600 hover:underline inline-flex items-center space-x-0.5 ml-auto"
                    >
                      <span>Manifest</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

          {/* Detailed Selected Plan Manifest */}
          {activePlan && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <div className="flex items-center space-x-3">
                    <h3 className="text-lg font-black text-slate-900 font-mono">
                      Manifest for {activePlan.container}
                    </h3>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[11px] font-black uppercase tracking-wider ${
                        activePlan.isDelivered
                          ? 'bg-emerald-100 text-emerald-800'
                          : activePlan.isFinalized
                          ? 'bg-blue-100 text-blue-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {activePlan.isDelivered ? 'Delivered' : activePlan.isFinalized ? 'Finalized Plan' : 'In Planning'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Origin Warehouse: {activePlan.warehouse || 'China Warehouse'} | Loaded Cargo: {activePlan.totalQuantity || 0} CTN across {activePlan.shipmentCount || 0} items | Destination: {activePlan.shippedTo || 'Nhava Sheva / Mundra, India'}
                  </p>
                  <div className="flex items-center space-x-3 mt-1.5 text-xs flex-wrap gap-y-1">
                    <span className="text-slate-500">
                      Actual Vessel ETA: <strong className="text-sky-700 font-mono font-bold">{activePlan.rawEta ? (formatGlobalDate(activePlan.rawEta) || activePlan.rawEta) : 'Pending API'}</strong>
                    </span>
                    <span className="text-slate-300 hidden sm:inline">•</span>
                    <span className="text-slate-500">
                      Customer Delivery ETA (+{activePlan.etaBufferDays !== undefined ? activePlan.etaBufferDays : 10}d): <strong className="text-emerald-700 font-mono font-bold">{activePlan.eta ? (formatGlobalDate(activePlan.eta) || activePlan.eta) : activePlan.destinationDate ? (formatGlobalDate(activePlan.destinationDate) || activePlan.destinationDate) : 'Pending'}</strong>
                    </span>
                    <span className="text-slate-300 hidden sm:inline">•</span>
                    <span className="text-slate-500">
                      ETA Last Updated: <strong className="text-emerald-800 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded font-mono font-bold">{(activePlan.etaUpdatedAt || activePlan.lastApiSync) ? (formatGlobalDate(activePlan.etaUpdatedAt || activePlan.lastApiSync) || String(activePlan.etaUpdatedAt || activePlan.lastApiSync)) : 'Not Updated'}</strong>
                    </span>
                  </div>
                </div>

                <div className="flex items-center space-x-2 flex-wrap gap-y-2">
                  <button
                    type="button"
                    onClick={() => handleDownloadLoadingPlanExcel(activePlan.container)}
                    className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-md transition flex items-center space-x-1.5"
                    title={`Download complete loading plan manifest for ${activePlan.container} as Excel (.xlsx)`}
                  >
                    <FileSpreadsheet className="w-4 h-4 text-blue-100" />
                    <span>Download Manifest Excel</span>
                  </button>

                  {!readOnly && (
                    <>
                  {!activePlan.isDelivered && (
                    <button
                      onClick={() => handleOpenContainerWiseLoad(activePlan)}
                      className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-md transition flex items-center space-x-1.5"
                      title={`Load received warehouse goods directly into ${activePlan.container} (Container-wise planning)`}
                    >
                      <Plus className="w-4 h-4 text-emerald-200" />
                      <span>+ Load Goods into {activePlan.container}</span>
                    </button>
                  )}

                  {!activePlan.isDelivered && ((activePlan.shipmentCount || 0) > 0 || (activePlan.totalQuantity || 0) > 0) && (
                    <button
                      onClick={() => handleUnloadAllCargo(activePlan)}
                      className="px-3.5 py-2 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl text-xs font-bold shadow-sm transition flex items-center space-x-1.5"
                      title={`Unload all loaded cargo goods from ${activePlan.container} back to China Warehouse stock`}
                    >
                      <ArrowDownLeft className="w-3.5 h-3.5 text-amber-600" />
                      <span>⚡ Unload All Cargo to Stock</span>
                    </button>
                  )}

                  <button
                    onClick={() => handleOpenAllotModal(activePlan)}
                    className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold shadow-md transition flex items-center space-x-1.5"
                  >
                    <Anchor className="w-4 h-4 text-red-400" />
                    <span>{activePlan.containerNumber ? 'Edit Actual No' : 'Allot Actual No'}</span>
                  </button>

                  <button
                    onClick={() => handleOpenAlterModal(activePlan)}
                    className="px-3.5 py-2 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-xl text-xs font-bold shadow-sm transition flex items-center space-x-1.5"
                    title="Alter container alias, actual container number, carrier, or warehouse database-wide"
                  >
                    <Pencil className="w-3.5 h-3.5 text-blue-600" />
                    <span>Alter Container</span>
                  </button>

                  {activePlan.containerNumber && !activePlan.isDelivered && (
                    <button
                      onClick={() => handleDemapActual(activePlan)}
                      className="px-3.5 py-2 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl text-xs font-bold shadow-sm transition flex items-center space-x-1.5"
                      title="De-map actual carrier container so plan returns to Planning"
                    >
                      <X className="w-3.5 h-3.5 text-amber-600" />
                      <span>De-map Actual</span>
                    </button>
                  )}

                  {activePlan.containerNumber && !activePlan.isDelivered && (
                    <button
                      onClick={() => handleSyncContainerEta(activePlan)}
                      disabled={isSyncingPlanContainer === activePlan.container}
                      className="px-3.5 py-2 bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-300 rounded-xl text-xs font-bold shadow-md transition flex items-center space-x-1.5"
                      title="Sync live status and arrival ETA from shipping line API"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 text-sky-600 ${isSyncingPlanContainer === activePlan.container ? 'animate-spin' : ''}`} />
                      <span>{isSyncingPlanContainer === activePlan.container ? 'Syncing...' : 'Sync / Update Status'}</span>
                    </button>
                  )}

                  {activePlan.containerNumber && !activePlan.isDelivered && (
                    <button
                      onClick={() => handleOpenDeliverModal(activePlan)}
                      className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-md transition flex items-center space-x-1.5"
                    >
                      <CheckCircle2 className="w-4 h-4 text-emerald-200" />
                      <span>Mark Delivered</span>
                    </button>
                  )}

                  {activePlan.isDelivered && (
                    <button
                      onClick={() => handleUnmarkDeliver(activePlan)}
                      className="px-3.5 py-2 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 rounded-xl text-xs font-bold shadow-md transition flex items-center space-x-1.5"
                      title="Revert container delivery status back to Active / In Transit (correct mistake)"
                    >
                      <RotateCcw className="w-4 h-4 text-amber-600" />
                      <span>Make Undelivered</span>
                    </button>
                  )}

                  <button
                    onClick={() => handleDeletePlan(activePlan)}
                    className="px-3 py-2 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-xl text-xs font-bold shadow-sm transition flex items-center space-x-1.5"
                    title="Delete plan (Strict rules apply)"
                  >
                    <Trash2 className="w-3.5 h-3.5 text-red-600" />
                    <span>Delete Plan</span>
                  </button>
                    </>
                  )}
                </div>
              </div>

              {/* Items Table */}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    {manifestTable.getHeaderGroups().map((headerGroup) => (
                      <tr
                        key={headerGroup.id}
                        className="bg-slate-50 text-slate-700 text-[11px] font-bold uppercase tracking-wider border-b border-slate-200"
                      >
                        {headerGroup.headers.map((header) => (
                          <th key={header.id} className="py-2.5 px-3">
                            {header.isPlaceholder
                              ? null
                              : flexRender(header.column.columnDef.header, header.getContext())}
                          </th>
                        ))}
                      </tr>
                    ))}
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-medium">
                    {manifestTable.getRowModel().rows.length === 0 ? (
                      <tr>
                        <td colSpan={manifestColumns.length} className="py-8 text-center text-slate-400 italic">
                          No cargo allocated into this container yet. Go to the &quot;China Warehouse Stock&quot; tab to split &amp; load items.
                        </td>
                      </tr>
                    ) : (
                      manifestTable.getRowModel().rows.map((row) => (
                        <tr key={row.id} className="hover:bg-slate-50 transition">
                          {row.getVisibleCells().map((cell) => (
                            <td key={cell.id} className="py-2.5 px-3">
                              {flexRender(cell.column.columnDef.cell, cell.getContext())}
                            </td>
                          ))}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 3: UPLOAD TRACKING & ROLLBACK HISTORY */}
      {activeSubTab === 'uploads' && (
        <div className="space-y-4 animate-fadeIn">
          {/* Top Info & Filters Bar */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              {/* Search Bar */}
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  placeholder="Search file, batch, warehouse, receipt..."
                  value={uploadSearchTerm}
                  onChange={(e) => setUploadSearchTerm(e.target.value)}
                  className="pl-8 pr-3 py-1.5 text-xs font-medium rounded-xl border border-slate-200 bg-white text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-red-500 w-64"
                />
              </div>

              {/* Type Filter */}
              <div className="flex items-center space-x-1 bg-slate-100 p-1 rounded-xl text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setUploadTypeFilter('all')}
                  className={`px-3 py-1 rounded-lg transition ${
                    uploadTypeFilter === 'all'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All ({uploadHistory.length})
                </button>
                <button
                  type="button"
                  onClick={() => setUploadTypeFilter('stock')}
                  className={`px-3 py-1 rounded-lg transition ${
                    uploadTypeFilter === 'stock'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  📦 Stock ({uploadHistory.filter((u) => u.uploadType === 'stock').length})
                </button>
                <button
                  type="button"
                  onClick={() => setUploadTypeFilter('plan')}
                  className={`px-3 py-1 rounded-lg transition ${
                    uploadTypeFilter === 'plan'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  🚢 Plans ({uploadHistory.filter((u) => u.uploadType === 'plan').length})
                </button>
              </div>
            </div>

            <div className="flex items-center space-x-2">
              <span className="text-[11px] text-slate-500">
                {uploadHistory.filter((u) => u.status === 'Active').length} Active Batches
              </span>
              <button
                type="button"
                onClick={() => dispatch(fetchUploadHistory())}
                disabled={uploadHistoryLoading}
                className="flex items-center space-x-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${uploadHistoryLoading ? 'animate-spin text-red-600' : ''}`} />
                <span>Refresh History</span>
              </button>
            </div>
          </div>

          {/* Upload History Table */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] font-extrabold tracking-wider border-b border-slate-200">
                  <tr>
                    <th className="py-3 px-4">Uploaded At</th>
                    <th className="py-3 px-4">Batch ID</th>
                    <th className="py-3 px-4">File Name</th>
                    <th className="py-3 px-4">Upload Type</th>
                    <th className="py-3 px-4">Warehouse / Container</th>
                    <th className="py-3 px-4 text-center">Saved Unique</th>
                    <th className="py-3 px-4 text-center">Duplicates Skipped</th>
                    <th className="py-3 px-4 text-center">Missing Skipped</th>
                    <th className="py-3 px-4 text-center">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {uploadHistory.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-12 text-center text-slate-400">
                        <History className="w-10 h-10 mx-auto mb-2 opacity-30" />
                        <p className="font-semibold text-sm">No upload records found</p>
                        <p className="text-xs text-slate-400 mt-1">
                          When you upload China warehouse stock or loading plan Excel/CSV files, full tracking records will appear here.
                        </p>
                      </td>
                    </tr>
                  ) : (
                    uploadHistory
                      .filter((u) => {
                        if (uploadTypeFilter !== 'all' && u.uploadType !== uploadTypeFilter) return false;
                        if (!uploadSearchTerm.trim()) return true;
                        const term = uploadSearchTerm.toLowerCase();
                        return (
                          u.uploadId?.toLowerCase().includes(term) ||
                          u.fileName?.toLowerCase().includes(term) ||
                          u.warehouse?.toLowerCase().includes(term) ||
                          u.targetContainer?.toLowerCase().includes(term) ||
                          (u.receipts && u.receipts.some((r) => r.toLowerCase().includes(term)))
                        );
                      })
                      .map((u) => {
                        const isDeleted = u.status === 'Deleted';
                        return (
                          <tr
                            key={u.uploadId}
                            className={`hover:bg-slate-50 transition ${isDeleted ? 'opacity-60 bg-slate-50/50' : ''}`}
                          >
                            {/* Uploaded At */}
                            <td className="py-3 px-4 whitespace-nowrap text-slate-600 font-medium">
                              <div>{new Date(u.uploadedAt).toLocaleDateString()}</div>
                              <div className="text-[10px] text-slate-400">{new Date(u.uploadedAt).toLocaleTimeString()}</div>
                            </td>

                            {/* Batch ID */}
                            <td className="py-3 px-4 font-mono font-bold text-slate-800 whitespace-nowrap">
                              <span className="bg-slate-100 px-2 py-0.5 rounded text-[11px] text-slate-700">
                                {u.uploadId}
                              </span>
                            </td>

                            {/* File Name */}
                            <td className="py-3 px-4 font-medium text-slate-900 max-w-[220px]">
                              <div className="flex items-center space-x-1.5 truncate">
                                <FileSpreadsheet className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                                <span className="truncate font-semibold" title={u.fileName}>
                                  {u.fileName}
                                </span>
                              </div>
                              <span className="text-[10px] text-slate-400 font-mono">
                                Total: {u.totalRowsInFile || (u.savedCount + (u.duplicateCount || 0) + (u.missingCount || 0))} rows
                              </span>
                            </td>

                            {/* Upload Type */}
                            <td className="py-3 px-4 whitespace-nowrap">
                              {u.uploadType === 'stock' ? (
                                <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  <Boxes className="w-3 h-3 text-emerald-600" />
                                  <span>Warehouse Stock</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                  <Truck className="w-3 h-3 text-indigo-600" />
                                  <span>Loading Plan</span>
                                </span>
                              )}
                            </td>

                            {/* Warehouse / Container */}
                            <td className="py-3 px-4 whitespace-nowrap">
                              <div className="font-semibold text-slate-800">{u.warehouse || '—'}</div>
                              {u.targetContainer && (
                                <div className="text-[10px] font-mono text-indigo-600">
                                  Internal Cont: {u.targetContainer}
                                </div>
                              )}
                            </td>

                            {/* Saved Unique */}
                            <td className="py-3 px-4 text-center whitespace-nowrap">
                              <span className="font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded text-xs">
                                {u.savedCount}
                              </span>
                            </td>

                            {/* Duplicates Skipped */}
                            <td className="py-3 px-4 text-center whitespace-nowrap">
                              {u.duplicateCount && u.duplicateCount > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => setSelectedDuplicatesModal(u)}
                                  className="font-bold text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2 py-0.5 rounded text-xs transition inline-flex items-center space-x-1"
                                  title="Click to view duplicate receipts list"
                                >
                                  <span>{u.duplicateCount}</span>
                                  <span className="underline text-[10px]">View</span>
                                </button>
                              ) : (
                                <span className="text-slate-400 font-mono text-xs">0</span>
                              )}
                            </td>

                            {/* Missing Skipped */}
                            <td className="py-3 px-4 text-center whitespace-nowrap">
                              {u.missingCount && u.missingCount > 0 ? (
                                <span className="font-bold text-red-700 bg-red-50 border border-red-200 px-2 py-0.5 rounded text-xs" title={`${u.missingCount} rows missing receipt or date`}>
                                  {u.missingCount}
                                </span>
                              ) : (
                                <span className="text-slate-400 font-mono text-xs">0</span>
                              )}
                            </td>

                            {/* Status */}
                            <td className="py-3 px-4 text-center whitespace-nowrap">
                              {isDeleted ? (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-500 border border-slate-200">
                                  Rolled Back
                                </span>
                              ) : (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                                  Active
                                </span>
                              )}
                            </td>

                            {/* Actions */}
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <a
                                href={`/api/upload/history/download?uploadId=${encodeURIComponent(u.uploadId)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-2.5 py-1 text-xs font-bold text-emerald-700 hover:text-white hover:bg-emerald-600 border border-emerald-300 bg-emerald-50 rounded-lg transition inline-flex items-center space-x-1 mr-2 shadow-sm"
                                title="Re-download saved Excel data for this batch"
                              >
                                <Download className="w-3 h-3" />
                                <span>Re-Download</span>
                              </a>

                              {isDeleted ? (
                                <span className="text-[10px] text-slate-400">
                                  {u.deletedAt ? `Deleted ${new Date(u.deletedAt).toLocaleDateString()}` : 'Deleted'}
                                </span>
                              ) : !readOnly ? (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const confirmMsg =
                                      u.uploadType === 'stock'
                                        ? `Are you sure you want to delete and rollback upload batch "${u.fileName}" (${u.uploadId})?\n\n• All ${u.savedCount} receipts created by this upload will be removed from China warehouse stock.\n• Any receipt already allocated into a loading plan will be safely protected.\n\nThis action cannot be undone.`
                                        : `Are you sure you want to delete and rollback upload batch "${u.fileName}" (${u.uploadId})?\n\n• All shipments loaded by this upload into container "${u.targetContainer}" will be removed.\n• Allocated quantities will be returned to warehouse stock.\n\nThis action cannot be undone.`;

                                    if (!window.confirm(confirmMsg)) return;

                                    try {
                                      const resultAction = await dispatch(deleteUploadBatch({ uploadId: u.uploadId }));
                                      if (deleteUploadBatch.fulfilled.match(resultAction)) {
                                        alert(resultAction.payload?.message || 'Upload batch rolled back successfully!');
                                      } else {
                                        alert(resultAction.error?.message || 'Failed to rollback upload batch');
                                      }
                                    } catch (err: any) {
                                      alert(err?.message || 'Rollback error');
                                    }
                                  }}
                                  className="px-2.5 py-1 text-xs font-bold text-red-600 hover:text-white hover:bg-red-600 border border-red-200 rounded-lg transition inline-flex items-center space-x-1"
                                  title="Delete this upload and rollback its records"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>Delete Upload</span>
                                </button>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUBTAB 4: PARTY ARRIVAL NOTIFICATIONS (WHATSAPP NOTIFICATIONS) */}
      {activeSubTab === 'notifications' && (
        <PartyArrivalNotifications
          initialDate={notificationReceiptDate}
          onClose={() => setActiveSubTab('stock')}
        />
      )}

      {/* SUBTAB 5: AI/ML LOADING PLAN PREDICTOR & CUSTOMS AGENT */}
      {activeSubTab === 'ml-predictor' && (
        <MlLoadingPlanPredictor
          readOnly={readOnly}
          onPlanApplied={() => {
            dispatch(fetchWarehouseReceipts());
            dispatch(fetchLoadingPlans());
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new Event('loading-analytics-updated'));
            }
          }}
          onOpenPlansTab={() => setActiveSubTab('plans')}
          onOpenAnalyticsTab={(section) => {
            setAnalyticsFocusSection(section || null);
            setActiveSubTab('analytics-charts');
          }}
        />
      )}

      {/* SUBTAB 6: DEDICATED CHARTS-ONLY ANALYTICS & RISK DASHBOARD */}
      {activeSubTab === 'analytics-charts' && (
        <LoadingAnalyticsDashboard
          focusSection={analyticsFocusSection}
          refreshSignal={`${warehouseReceipts.length}-${loadingPlans.length}`}
          onClearFocus={() => setAnalyticsFocusSection(null)}
          onOpenPredictorTab={() => setActiveSubTab('ml-predictor')}
        />
      )}

      {/* MODAL 1: QUANTITY SPLITTING & LOADING MODAL */}
      {isSplitModalOpen && activeReceiptForSplit && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl max-w-lg w-full border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-5 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <Split className="w-5 h-5 text-red-500" />
                <h3 className="font-black text-sm uppercase tracking-wider">
                  Split & Load Cargo into Container
                </h3>
              </div>
              <button
                onClick={() => dispatch(closeSplitModal())}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-5">
              {/* Receipt Summary Card */}
              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-xs text-slate-400 font-bold uppercase">Receipt #</span>
                  <span className="font-mono font-black text-slate-900 text-sm">{activeReceiptForSplit.receipt}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-xs text-slate-400 font-bold uppercase">China Warehouse</span>
                  <span className="font-bold text-slate-700 text-xs">{activeReceiptForSplit.warehouse || 'China Warehouse'}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-xs text-slate-400 font-bold uppercase">Commodity</span>
                  <span className="font-semibold text-slate-800 text-xs truncate max-w-[220px]">
                    {activeReceiptForSplit.english || activeReceiptForSplit.commodity}
                  </span>
                </div>
                {activeReceiptForSplit.items && activeReceiptForSplit.items.length > 1 && (
                  <div className="bg-white p-2.5 rounded-xl border border-slate-200 text-xs space-y-1.5">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                      Items in this Receipt ({activeReceiptForSplit.items.length} items):
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {activeReceiptForSplit.items.map((it, idx) => (
                        <span
                          key={idx}
                          className="inline-flex items-center space-x-1 text-[11px] bg-slate-100 text-slate-800 px-2 py-0.5 rounded-md border border-slate-200 font-medium"
                        >
                          <span>{it.itemName}:</span>
                          <strong className="text-slate-900 font-bold">{it.quantity} CTN</strong>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                <div className="border-t border-slate-200 pt-2 flex justify-between items-center text-xs">
                  <span className="text-slate-500 font-medium">Total Inward: <strong className="text-slate-900">{activeReceiptForSplit.quantity} CTN</strong></span>
                  <span className="text-emerald-600 font-bold">Remaining Available: {activeReceiptForSplit.remainingQuantity !== undefined ? activeReceiptForSplit.remainingQuantity : activeReceiptForSplit.quantity - (activeReceiptForSplit.loadedQuantity || 0)} CTN</span>
                </div>
              </div>

              {/* Target Loading Plan Selection */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Select Target Loading Plan / Internal Container
                </label>
                {loadingPlans.length === 0 ? (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800">
                    No loading plans exist yet. Please create a loading plan first.
                  </div>
                ) : (
                  <select
                    value={selectedPlanForAllocation}
                    onChange={(e) => setSelectedPlanForAllocation(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-red-500"
                  >
                    {loadingPlans.map((p) => (
                      <option key={p.container} value={p.container}>
                        {p.container} ({p.warehouse || 'China WH'}) — {p.totalQuantity || 0} CTN currently loaded
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Goods / Item Name for this Loading Plan */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                  Item / Commodity Name in Loading Plan
                </label>
                <input
                  type="text"
                  value={splitItemNameInput}
                  onChange={(e) => setSplitItemNameInput(e.target.value)}
                  placeholder="e.g. Item B (Custom description for this container shipment)"
                  className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-red-500 shadow-xs"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  Displays in loading plan &amp; public tracking. Warehouse inventory balance keeps original receipt item name.
                </p>
              </div>

              {/* Quantity to Load (Split) */}
              <div>
                <div className="flex justify-between items-center mb-1.5">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-700">
                    Quantity to Load in this Container (CTN)
                  </label>
                  <span className="text-[11px] text-slate-400">
                    Max: {activeReceiptForSplit.remainingQuantity !== undefined ? activeReceiptForSplit.remainingQuantity : activeReceiptForSplit.quantity}
                  </span>
                </div>
                <input
                  type="number"
                  min={1}
                  value={splitQuantityInput}
                  onChange={(e) => setSplitQuantityInput(e.target.value === '' ? '' : Number(e.target.value))}
                  className={`w-full px-3 py-2 text-sm font-black rounded-xl border focus:outline-none focus:ring-2 ${
                    Number(splitQuantityInput) > (activeReceiptForSplit.remainingQuantity !== undefined ? activeReceiptForSplit.remainingQuantity : activeReceiptForSplit.quantity)
                      ? 'border-red-500 bg-red-50 text-red-900 focus:ring-red-500'
                      : 'border-slate-300 focus:ring-red-500'
                  }`}
                  placeholder="Enter cartons quantity to load"
                />

                {Number(splitQuantityInput) > (activeReceiptForSplit.remainingQuantity !== undefined ? activeReceiptForSplit.remainingQuantity : activeReceiptForSplit.quantity) && (
                  <div className="mt-2 p-2.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 font-bold flex items-start space-x-1.5">
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <span>Error: Cannot load {Number(splitQuantityInput)} CTN! Only {activeReceiptForSplit.remainingQuantity !== undefined ? activeReceiptForSplit.remainingQuantity : activeReceiptForSplit.quantity} CTN remain in warehouse stock.</span>
                  </div>
                )}

                {Number(splitQuantityInput) > 0 && Number(splitQuantityInput) < (activeReceiptForSplit.remainingQuantity !== undefined ? activeReceiptForSplit.remainingQuantity : activeReceiptForSplit.quantity) && (
                  <div className="mt-2 p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800 font-semibold flex items-start space-x-1.5">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-bold block text-amber-900">Notice: Splitting Cargo Quantity</span>
                      Loading {Number(splitQuantityInput)} CTN will leave {(activeReceiptForSplit.remainingQuantity !== undefined ? activeReceiptForSplit.remainingQuantity : activeReceiptForSplit.quantity) - Number(splitQuantityInput)} CTN in warehouse stock. You will be prompted to confirm this split on submit.
                    </div>
                  </div>
                )}

                <p className="text-[11px] text-slate-400 mt-1">
                  You can split this receipt across as many containers as needed. The remaining balance stays in warehouse stock.
                </p>
              </div>

              {/* Optional Weight & Volume */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1">Weight (KG)</label>
                  <input
                    type="text"
                    value={splitWeightInput}
                    onChange={(e) => setSplitWeightInput(e.target.value)}
                    placeholder="e.g. 250"
                    className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1">Volume (CBM)</label>
                  <input
                    type="text"
                    value={splitVolumeInput}
                    onChange={(e) => setSplitVolumeInput(e.target.value)}
                    placeholder="e.g. 3.5"
                    className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200"
                  />
                </div>
              </div>

              {/* Actions */}
              <div className="flex items-center justify-end space-x-3 pt-2">
                <button
                  type="button"
                  onClick={() => dispatch(closeSplitModal())}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>

                <button
                  type="button"
                  onClick={handleConfirmSplitAndLoad}
                  disabled={
                    actionLoading ||
                    !selectedPlanForAllocation ||
                    !splitQuantityInput ||
                    Number(splitQuantityInput) <= 0 ||
                    Number(splitQuantityInput) > (activeReceiptForSplit.remainingQuantity !== undefined ? activeReceiptForSplit.remainingQuantity : activeReceiptForSplit.quantity)
                  }
                  className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl shadow-md transition disabled:opacity-50 flex items-center space-x-1.5"
                >
                  {actionLoading ? (
                    <span>Allocating...</span>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Confirm & Load into Container</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: ALLOT ACTUAL CONTAINER MODAL */}
      {isAllotModalOpen && activePlanForAllot && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-5 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <Anchor className="w-5 h-5 text-red-500" />
                <h3 className="font-black text-sm uppercase tracking-wider">
                  Finalize & Allot Actual Container
                </h3>
              </div>
              <button
                onClick={() => dispatch(closeAllotModal())}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {/* Internal Container Selector (Mandatory) */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5 flex items-center justify-between">
                  <span>Select Internal Container / Plan</span>
                  <span className="text-red-600 font-bold text-[10px]">* Mandatory</span>
                </label>
                <select
                  value={allotSelectedContainer || activePlanForAllot.container}
                  onChange={(e) => {
                    const cName = e.target.value;
                    setAllotSelectedContainer(cName);
                    const found = loadingPlans.find((p) => p.container === cName);
                    if (found) {
                      setActualContainerNoInput(found.containerNumber || '');
                      setAllotCarrierInput(found.shippingLine || 'MSC');
                      setLoadingDateInput(found.loadingDate || new Date().toISOString().split('T')[0]);
                      setDestinationInput(found.shippedTo || 'Nhava Sheva / Mundra, India');
                    }
                  }}
                  className="w-full px-3 py-2 text-xs font-bold font-mono rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-red-500"
                >
                  {loadingPlans.map((p) => (
                    <option key={p.container} value={p.container}>
                      {p.container} {p.containerNumber ? `[${p.containerNumber}]` : ''} - {p.warehouse || 'China Warehouse'} ({p.totalQuantity || 0} CTN)
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-400 mt-1">
                  Selecting the internal container is mandatory to allot the actual carrier container number.
                </p>
              </div>

              {/* Internal Container Summary */}
              {(() => {
                const curPlan = loadingPlans.find((p) => p.container === (allotSelectedContainer || activePlanForAllot.container)) || activePlanForAllot;
                return (
                  <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200 text-xs space-y-1">
                    <div className="flex justify-between">
                      <span className="text-slate-500 font-semibold">Origin Warehouse:</span>
                      <span className="font-bold text-slate-800">{curPlan.warehouse || 'China Warehouse'}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500 font-semibold">Loaded Cargo:</span>
                      <span className="font-bold text-emerald-600">{curPlan.totalQuantity || 0} Cartons ({curPlan.shipmentCount || 0} items)</span>
                    </div>
                    {curPlan.containerNumber && (
                      <div className="flex justify-between">
                        <span className="text-slate-500 font-semibold">Current Carrier Container:</span>
                        <span className="font-bold font-mono text-red-600">{curPlan.containerNumber} ({curPlan.shippingLine || 'MSC'})</span>
                      </div>
                    )}
                  </div>
                );
              })()}

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Actual Carrier Container Number
                </label>
                <div className="flex items-center space-x-2">
                  <input
                    type="text"
                    value={actualContainerNoInput}
                    onChange={(e) => setActualContainerNoInput(e.target.value.toUpperCase())}
                    placeholder="e.g. MSCU1234567"
                    className="flex-1 px-3 py-2 font-mono text-sm font-black rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-red-500 uppercase"
                  />
                  <button
                    type="button"
                    onClick={handleLookupAllotContainer}
                    disabled={isLookingUpApi || !actualContainerNoInput.trim()}
                    className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-sm transition disabled:opacity-50 flex items-center space-x-1.5 shrink-0"
                    title="Fetch loading date and live ETA from JSONCargo API"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLookingUpApi ? 'animate-spin text-white' : ''}`} />
                    <span>{isLookingUpApi ? 'Searching...' : '⚡ Search API'}</span>
                  </button>
                </div>
                <p className="text-[11px] text-slate-400 mt-1">
                  Enter container number and click <strong>'⚡ Search API'</strong> to fetch Loading Date & ETA from Carrier API.
                </p>
              </div>

              {/* Live API Lookup Status Alert */}
              {apiLookupStatus && (
                <div
                  className={`p-3 rounded-xl text-xs font-semibold flex items-start space-x-2 animate-fadeIn ${
                    apiLookupStatus.type === 'success'
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      : 'bg-amber-50 text-amber-800 border border-amber-300'
                  }`}
                >
                  {apiLookupStatus.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  )}
                  <div className="flex-1">
                    <span>{apiLookupStatus.message}</span>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Shipping Carrier / Line
                </label>
                <select
                  value={allotCarrierInput}
                  onChange={(e) => setAllotCarrierInput(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-red-500"
                >
                  {dynamicCarriers.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5 flex items-center justify-between">
                  <span>Container Loading Date</span>
                  <span className="text-red-600 font-bold text-[10px]">* Mandatory</span>
                </label>
                <input
                  type="date"
                  required
                  value={loadingDateInput}
                  onChange={(e) => setLoadingDateInput(e.target.value)}
                  className={`w-full px-3 py-2 text-xs font-bold rounded-xl border bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-red-500 ${
                    apiLookupStatus && apiLookupStatus.type === 'warning'
                      ? 'border-amber-400 ring-2 ring-amber-200 bg-amber-50/20'
                      : 'border-slate-300'
                  }`}
                />
                <p className="text-[10px] text-slate-500 mt-1">
                  {apiLookupStatus?.loadingDate
                    ? `✓ Populated from JSON Cargo API: ${apiLookupStatus.loadingDate} (you can edit if needed)`
                    : 'If API does not find the container, please enter the Loading Date manually.'}
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Destination Port / Location
                </label>
                <input
                  type="text"
                  value={destinationInput}
                  onChange={(e) => setDestinationInput(e.target.value)}
                  placeholder="e.g. Nhava Sheva / Mundra, India"
                  className="w-full px-3 py-2 text-xs font-semibold rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-red-500"
                />
              </div>

              <div className="flex items-center space-x-2 pt-1">
                <input
                  type="checkbox"
                  id="autoSyncEta"
                  checked={autoSyncEtaChecked}
                  onChange={(e) => setAutoSyncEtaChecked(e.target.checked)}
                  className="w-4 h-4 rounded text-red-600 focus:ring-0"
                />
                <label htmlFor="autoSyncEta" className="text-xs font-semibold text-slate-700 cursor-pointer">
                  Auto-fetch live carrier ETA via JSONCargo API immediately
                </label>
              </div>

              <div className="flex items-center justify-end space-x-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => dispatch(closeAllotModal())}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>

                <button
                  type="button"
                  onClick={handleConfirmAllotContainer}
                  disabled={actionLoading}
                  className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl shadow-md transition disabled:opacity-50 flex items-center space-x-1.5"
                >
                  {actionLoading ? (
                    <span>Allotting & Syncing...</span>
                  ) : (
                    <>
                      <Anchor className="w-4 h-4" />
                      <span>Confirm & Finalize Plan</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: CREATE LOADING PLAN (INTERNAL CONTAINER) */}
      {isCreatePlanOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-5 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <Plus className="w-5 h-5 text-red-500" />
                <h3 className="font-black text-sm uppercase tracking-wider">
                  Create New Loading Plan
                </h3>
              </div>
              <button
                onClick={() => setIsCreatePlanOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreatePlan} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Plan / Internal Container Alias
                </label>
                <input
                  type="text"
                  value={newPlanAlias}
                  onChange={(e) => setNewPlanAlias(e.target.value.toUpperCase())}
                  placeholder="e.g. USI-05 or LP-2026-01"
                  required
                  className="w-full px-3 py-2 font-mono text-sm font-black rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-red-500 uppercase"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  This internal alias is visible to loaders during planning and to public customers for tracking.
                </p>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                    China Origin Loading Warehouse
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setWarehouseModalContext('plan');
                      setIsAddWarehouseModalOpen(true);
                    }}
                    className="text-xs font-bold text-red-600 hover:text-red-700 flex items-center space-x-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>+ New Warehouse</span>
                  </button>
                </div>
                <select
                  value={newPlanWarehouse}
                  onChange={(e) => setNewPlanWarehouse(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-red-500"
                >
                  {availableWarehouses.filter((w) => w !== 'ALL').length === 0 ? (
                    <option value="" disabled>
                      No warehouses created yet — Click '+ New Warehouse' above
                    </option>
                  ) : (
                    availableWarehouses
                      .filter((w) => w !== 'ALL')
                      .map((w) => (
                        <option key={w} value={w}>
                          {w}
                        </option>
                      ))
                  )}
                </select>
              </div>

              <div className="flex items-center justify-end space-x-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsCreatePlanOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>

                <button
                  type="submit"
                  disabled={
                    actionLoading ||
                    !newPlanAlias.trim() ||
                    availableWarehouses.filter((w) => w !== 'ALL').length === 0 ||
                    !newPlanWarehouse ||
                    newPlanWarehouse === 'ALL'
                  }
                  className="px-5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl shadow-md transition disabled:opacity-50 flex items-center space-x-1.5"
                >
                  {actionLoading ? <span>Creating...</span> : <span>Initialize Loading Plan</span>}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 5: MARK DELIVERED MODAL */}
      {isDeliverModalOpen && planToDeliver && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-5 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                <h3 className="font-black text-sm uppercase tracking-wider">
                  Mark Container Delivered
                </h3>
              </div>
              <button
                onClick={() => setIsDeliverModalOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 text-xs space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-slate-400 font-bold uppercase">Container Plan:</span>
                  <span className="font-mono font-bold text-slate-900">{planToDeliver.container}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400 font-bold uppercase">Carrier Container:</span>
                  <span className="font-mono font-bold text-red-600">{planToDeliver.containerNumber || 'N/A'} ({planToDeliver.shippingLine})</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400 font-bold uppercase">Destination:</span>
                  <span className="font-bold text-slate-700">{planToDeliver.shippedTo || 'Nhava Sheva / Mundra, India'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400 font-bold uppercase">Loaded Cargo:</span>
                  <span className="font-bold text-slate-900">{planToDeliver.totalQuantity || 0} CTN ({planToDeliver.shipmentCount || 0} shipments)</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400 font-bold uppercase">Loading Date:</span>
                  <span className="font-bold text-slate-700">{formatGlobalDate(planToDeliver.loadingDate) || planToDeliver.loadingDate || 'N/A'}</span>
                </div>
              </div>

              {/* Receipt Items Checklist (Partial Delivery Exclusion) */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                    Cargo Manifest / Receipts ({planToDeliver.items?.length || 0})
                  </label>
                  <div className="space-x-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setExcludedReceiptsForDelivery(new Set())}
                      className="font-bold text-emerald-600 hover:text-emerald-700 underline"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const allRecs = (planToDeliver.items || []).map((i) => String(i.receipt).trim().toLowerCase());
                        setExcludedReceiptsForDelivery(new Set(allRecs));
                      }}
                      className="font-bold text-slate-500 hover:text-slate-700 underline"
                    >
                      Exclude All
                    </button>
                  </div>
                </div>

                <div className="max-h-44 overflow-y-auto border border-slate-200 rounded-2xl p-2 space-y-1 bg-slate-50">
                  {(!planToDeliver.items || planToDeliver.items.length === 0) ? (
                    <p className="text-xs text-slate-400 p-2 italic text-center">No individual cargo items loaded.</p>
                  ) : (
                    planToDeliver.items.map((item, idx) => {
                      const recKey = String(item.receipt || '').trim().toLowerCase();
                      const isExcluded = excludedReceiptsForDelivery.has(recKey);
                      return (
                        <div
                          key={item._id || `${item.receipt}-${idx}`}
                          onClick={() => {
                            setExcludedReceiptsForDelivery((prev) => {
                              const next = new Set(prev);
                              if (next.has(recKey)) next.delete(recKey);
                              else next.add(recKey);
                              return next;
                            });
                          }}
                          className={`flex items-center justify-between p-2 rounded-xl text-xs cursor-pointer transition border ${
                            isExcluded
                              ? 'bg-rose-50 border-rose-200 text-rose-800'
                              : 'bg-white border-slate-200 text-slate-800 hover:border-emerald-300'
                          }`}
                        >
                          <div className="flex items-center space-x-2.5">
                            <input
                              type="checkbox"
                              checked={!isExcluded}
                              onChange={() => {}}
                              className="w-4 h-4 rounded text-emerald-600 accent-emerald-600 cursor-pointer"
                            />
                            <div>
                              <span className="font-mono font-bold">{item.receipt}</span>
                              {item.commodity && (
                                <span className="ml-2 text-[11px] text-slate-500 truncate max-w-[120px] inline-block align-bottom">
                                  ({item.commodity})
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="text-right">
                            <span className="font-bold text-slate-900">{item.quantity} CTN</span>
                            {isExcluded ? (
                              <span className="ml-2 text-[10px] font-bold uppercase bg-rose-200 text-rose-800 px-1.5 py-0.5 rounded">
                                Excluded
                              </span>
                            ) : (
                              <span className="ml-2 text-[10px] font-bold uppercase bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded">
                                Delivering
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
                <p className="text-[11px] text-slate-400 mt-1">
                  Uncheck any receipt if only part of the container was delivered. Excluded receipts will remain in transit.
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5 flex items-center justify-between">
                  <span>Actual Delivery Date</span>
                  <span className="text-emerald-700 font-bold text-[10px]">* Mandatory</span>
                </label>
                <input
                  type="date"
                  required
                  value={deliveryDateInput}
                  onChange={(e) => setDeliveryDateInput(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-bold rounded-xl border border-emerald-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  Marking as delivered will calculate transit turnaround days and update tracking status across public tracking and admin views.
                </p>
              </div>

              <div className="flex items-center justify-end space-x-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsDeliverModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>

                <button
                  type="button"
                  onClick={handleConfirmDeliver}
                  disabled={actionLoading}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-md transition disabled:opacity-50 flex items-center space-x-1.5"
                >
                  {actionLoading ? (
                    <span>Updating...</span>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Confirm Delivery</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 6: IMPORT CHINESE EXCEL / CSV WITH LIVE TRANSLATION */}
      {isExcelUploadOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl max-w-2xl w-full border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150 max-h-[90vh] flex flex-col">
            {/* Modal Header */}
            <div className="p-5 bg-gradient-to-r from-indigo-950 via-slate-900 to-slate-950 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-2.5">
                <FileSpreadsheet className="w-5 h-5 text-indigo-400" />
                <div>
                  <h3 className="font-black text-sm uppercase tracking-wider">
                    Upload China Warehouse Excel / CSV
                  </h3>
                  <p className="text-[11px] text-indigo-200">
                    Auto-Translates Chinese Commodity, Packaging & Warehouse Words into English
                  </p>
                </div>
              </div>
              <button
                onClick={resetExcelUploadState}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 space-y-4 overflow-y-auto flex-1">
              {/* Feedback Alert */}
              {excelUploadStatus && (
                <div
                  className={`p-3 rounded-xl text-xs font-semibold flex items-center space-x-2 ${
                    excelUploadStatus.type === 'success'
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      : 'bg-red-50 text-red-800 border border-red-200'
                  }`}
                >
                  {excelUploadStatus.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                  )}
                  <span>{excelUploadStatus.message}</span>
                </div>
              )}

              {/* Detailed Error Report & CSV Download (When upload fails with specific errors) */}
              {excelUploadStatus?.type === 'error' && uploadErrorDetails.length > 0 && (
                <div className="p-4 bg-red-50/90 border-2 border-red-300 rounded-2xl space-y-3 animate-fadeIn">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-2">
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                      <span className="text-xs font-bold text-red-900">
                        Exact Failure Details ({uploadErrorDetails.length} issue{uploadErrorDetails.length > 1 ? 's' : ''} detected):
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        downloadErrorReportCsv(
                          uploadErrorDetails,
                          `Upload_Error_Report_${excelUploadWarehouse || 'China'}.csv`
                        )
                      }
                      className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-sm transition"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Error CSV</span>
                    </button>
                  </div>

                  {chinaFetchResult && (
                    <div
                      className={`p-2.5 rounded-xl text-xs font-medium flex items-center justify-between ${
                        chinaFetchResult.type === 'success'
                          ? 'bg-emerald-100/80 text-emerald-900 border border-emerald-300'
                          : 'bg-red-100 text-red-900 border border-red-300'
                      }`}
                    >
                      <span>{chinaFetchResult.message}</span>
                      <button
                        type="button"
                        onClick={() => setChinaFetchResult(null)}
                        className="text-slate-500 hover:text-slate-700 ml-2"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                  <div className="max-h-48 overflow-y-auto rounded-xl border border-red-200 bg-white text-xs">
                    <table className="w-full text-left">
                      <thead className="bg-red-100/70 text-[10px] uppercase font-bold text-red-800 border-b border-red-200 sticky top-0">
                        <tr>
                          <th className="p-2">Row</th>
                          <th className="p-2">Receipt #</th>
                          <th className="p-2">Warehouse</th>
                          <th className="p-2">Error Type</th>
                          <th className="p-2">Exact Error / Reason</th>
                          <th className="p-2 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-red-100 text-[11px]">
                        {uploadErrorDetails.map((err, i) => (
                          <tr key={i} className="hover:bg-red-50/50">
                            <td className="p-2 font-mono font-bold text-slate-700">{err.row ? `Row ${err.row}` : '—'}</td>
                            <td className="p-2 font-mono font-bold text-slate-900">{err.receipt || '—'}</td>
                            <td className="p-2 text-slate-700">{err.warehouse || '—'}</td>
                            <td className="p-2 font-semibold text-red-700">{err.errorType || 'Validation'}</td>
                            <td className="p-2 text-slate-700">{err.reason}</td>
                            <td className="p-2 text-right whitespace-nowrap">
                              {err.receipt && (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={isFetchingChinaReceipt || isUploadingExcel}
                                    onClick={() => handleQuickFetchFromChina(err.receipt!, err.warehouse || excelUploadWarehouse)}
                                    className="px-2 py-1 bg-amber-500 hover:bg-amber-600 active:scale-95 disabled:opacity-50 text-white rounded text-[10px] font-bold shadow-sm inline-flex items-center gap-1 transition"
                                    title={`Search receipt #${err.receipt} across all 4 China warehouse accounts (RS-21, KS-29, AS-14, YW-55)`}
                                  >
                                    <Zap className="w-3 h-3 text-amber-100" />
                                    <span>{isFetchingChinaReceipt ? 'Fetching...' : '⚡ Fetch from China'}</span>
                                  </button>
                                  {excelFile && err.errorType === 'Receipt Not in DB Stock' && (
                                    <button
                                      type="button"
                                      disabled={isUploadingExcel || isFetchingChinaReceipt}
                                      onClick={() => handleConfirmExcelUpload(true)}
                                      className="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 active:scale-95 disabled:opacity-50 text-white rounded text-[10px] font-bold shadow-sm inline-flex items-center gap-1 transition"
                                      title="Create missing receipt stock directly from this Excel sheet row (for offline/unlinked receipts) and complete upload"
                                    >
                                      <span>{isUploadingExcel ? 'Uploading...' : '✅ Inward from Sheet & Upload'}</span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Rich Upload Results View (Shown when upload finishes with duplicates or missing rows) */}
              {excelUploadResult ? (
                <div className="space-y-4 animate-fadeIn">
                  {/* Download Skipped / Error CSV Bar */}
                  <div className="flex items-center justify-between bg-slate-50 border border-slate-200 p-3 rounded-2xl">
                    <div>
                      <span className="text-xs font-bold text-slate-800 block">Processing Complete</span>
                      <span className="text-[11px] text-slate-500">You can download a CSV report of any skipped/duplicate records</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const allErrors = [
                          ...(excelUploadResult.duplicates || []).map((d) => ({
                            row: d.row,
                            receipt: d.receipt,
                            warehouse: d.warehouse || excelUploadWarehouse,
                            errorType: 'Duplicate Receipt',
                            reason: d.reason,
                          })),
                          ...(excelUploadResult.missingDetails || []).map((m) => ({
                            row: m.row,
                            receipt: '',
                            warehouse: excelUploadWarehouse,
                            errorType: 'Missing Mandatory Field',
                            reason: m.reason,
                          })),
                          ...uploadErrorDetails,
                        ];
                        downloadErrorReportCsv(allErrors, `Upload_Skipped_Report_${excelUploadWarehouse || 'China'}.csv`);
                      }}
                      className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-sm transition"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Skipped (.CSV)</span>
                    </button>
                  </div>

                  {/* Results Summary Cards */}
                  <div className="grid grid-cols-3 gap-3">
                    <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-2xl text-center">
                      <span className="text-[10px] font-bold text-emerald-700 uppercase tracking-wider">Saved Unique</span>
                      <div className="text-2xl font-black text-emerald-800 mt-1">{excelUploadResult.savedCount}</div>
                      <span className="text-[10px] text-emerald-600">Successfully Ingested</span>
                    </div>
                    <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl text-center">
                      <span className="text-[10px] font-bold text-amber-700 uppercase tracking-wider">Duplicates Skipped</span>
                      <div className="text-2xl font-black text-amber-800 mt-1">{excelUploadResult.duplicateCount}</div>
                      <span className="text-[10px] text-amber-600">Already in DB / File</span>
                    </div>
                    <div className="p-3.5 bg-red-50 border border-red-200 rounded-2xl text-center">
                      <span className="text-[10px] font-bold text-red-700 uppercase tracking-wider">Missing Skipped</span>
                      <div className="text-2xl font-black text-red-800 mt-1">{excelUploadResult.missingCount}</div>
                      <span className="text-[10px] text-red-600">No Receipt / Date</span>
                    </div>
                  </div>

                  {/* Batch Tracking ID */}
                  {excelUploadResult.uploadId && (
                    <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs flex items-center justify-between">
                      <span className="text-slate-500 font-medium">Tracking Batch ID:</span>
                      <span className="font-mono font-bold text-slate-800">{excelUploadResult.uploadId}</span>
                    </div>
                  )}

                  {/* Duplicates List */}
                  {excelUploadResult.duplicates && excelUploadResult.duplicates.length > 0 && (
                    <div className="space-y-1.5">
                      <span className="text-xs font-bold text-amber-900 flex items-center space-x-1">
                        <AlertCircle className="w-3.5 h-3.5 text-amber-600" />
                        <span>Duplicate Receipts Found ({excelUploadResult.duplicates.length}):</span>
                      </span>
                      <div className="max-h-44 overflow-y-auto rounded-xl border border-amber-200 bg-amber-50/40 text-xs">
                        <table className="w-full text-left">
                          <thead className="bg-amber-100/60 text-[10px] uppercase font-bold text-amber-800 border-b border-amber-200 sticky top-0">
                            <tr>
                              <th className="p-2">Receipt #</th>
                              <th className="p-2 text-center">Row in File</th>
                              <th className="p-2">Reason / Details</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-amber-100 text-[11px]">
                            {excelUploadResult.duplicates.map((d, i) => (
                              <tr key={i} className="hover:bg-amber-100/40">
                                <td className="p-2 font-mono font-bold text-slate-900">{d.receipt}</td>
                                <td className="p-2 text-center font-mono text-slate-500">{d.row ? `Row ${d.row}` : '—'}</td>
                                <td className="p-2 text-slate-700">{d.reason}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Missing Mandatory Fields List */}
                  {excelUploadResult.missingDetails && excelUploadResult.missingDetails.length > 0 && (
                    <div className="space-y-1.5">
                      <span className="text-xs font-bold text-red-900 flex items-center space-x-1">
                        <AlertCircle className="w-3.5 h-3.5 text-red-600" />
                        <span>Rows Missing Mandatory Fields ({excelUploadResult.missingDetails.length}):</span>
                      </span>
                      <div className="max-h-36 overflow-y-auto rounded-xl border border-red-200 bg-red-50/40 text-xs p-2 space-y-1">
                        {excelUploadResult.missingDetails.map((m, i) => (
                          <div key={i} className="text-[11px] text-red-700 flex items-center justify-between border-b border-red-100 pb-1 last:border-0 last:pb-0">
                            <span className="font-mono font-bold">Row {m.row}</span>
                            <span>{m.reason}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {/* Upload Type Selector (Warehouse Stock vs Container Loading Plan) */}
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                      Select Upload Purpose
                    </label>
                    <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-xl">
                      <button
                        type="button"
                        onClick={() => setExcelUploadType('stock')}
                        className={`py-2 px-3 text-xs font-bold rounded-lg transition text-center ${
                          excelUploadType === 'stock'
                            ? 'bg-white text-slate-900 shadow-sm border border-slate-200'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        📦 Receive Goods (Warehouse Stock)
                      </button>
                      <button
                        type="button"
                        onClick={() => setExcelUploadType('plan')}
                        className={`py-2 px-3 text-xs font-bold rounded-lg transition text-center ${
                          excelUploadType === 'plan'
                            ? 'bg-indigo-600 text-white shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        🚢 Loading Plan (Container Cargo)
                      </button>
                    </div>
                  </div>

                  {/* Internal Container / Loading Plan Number (Mandatory for Loading Plan) */}
                  {excelUploadType === 'plan' && (
                    <div className="p-3.5 bg-indigo-50 border border-indigo-200 rounded-2xl space-y-1.5 animate-fadeIn">
                      <label className="block text-xs font-bold uppercase tracking-wider text-indigo-950 flex items-center justify-between">
                        <span>Internal Loading Plan / Container Number</span>
                        <span className="text-red-600 font-bold text-[10px]">* Mandatory</span>
                      </label>
                      <input
                        type="text"
                        list="excel-plans-list"
                        required
                        placeholder="Select or enter internal container number (e.g. USI-01)"
                        value={excelTargetContainer}
                        onChange={(e) => setExcelTargetContainer(e.target.value.toUpperCase())}
                        className="w-full px-3 py-2 text-xs font-mono font-bold uppercase rounded-xl border border-indigo-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                      <datalist id="excel-plans-list">
                        {loadingPlans.map((p) => (
                          <option key={p.container} value={p.container}>
                            {p.container} {p.containerNumber ? `(${p.containerNumber})` : ''} - {p.warehouse || 'China Warehouse'}
                          </option>
                        ))}
                      </datalist>
                      <p className="text-[11px] text-indigo-800">
                        Mandatory rule: When uploading a loading plan, the Internal Container Number must be selected or provided.
                      </p>
                    </div>
                  )}

                  {/* Target Warehouse Selector (Mandatory) */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center space-x-1">
                        <span>Target China Warehouse</span>
                        <span className="text-red-600 font-bold text-[10px]">* Mandatory</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setWarehouseModalContext('excel');
                          setIsAddWarehouseModalOpen(true);
                        }}
                        className="text-[11px] font-bold text-indigo-600 hover:text-indigo-700 flex items-center space-x-0.5"
                      >
                        <Plus className="w-3 h-3" />
                        <span>+ New Warehouse</span>
                      </button>
                    </div>
                    <select
                      value={excelUploadWarehouse}
                      onChange={(e) => setExcelUploadWarehouse(e.target.value)}
                      required
                      className="w-full px-3 py-2 text-xs font-semibold rounded-xl border border-slate-300 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      {availableWarehouses.filter((w) => w !== 'ALL').length === 0 ? (
                        <option value="" disabled>
                          No warehouses created yet — Click '+ New Warehouse' above
                        </option>
                      ) : (
                        availableWarehouses
                          .filter((w) => w !== 'ALL')
                          .map((wh) => (
                            <option key={wh} value={wh}>
                              {wh}
                            </option>
                          ))
                      )}
                    </select>
                  </div>

                  {availableWarehouses.filter((w) => w !== 'ALL').length === 0 && (
                    <div className="p-3 bg-amber-50 border border-amber-300 rounded-2xl flex items-start space-x-2 text-amber-900 text-xs">
                      <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <div className="flex-1">
                        <span className="font-bold">No Warehouse Found:</span> You cannot upload goods or loading plans until at least one China warehouse is created.
                        <button
                          type="button"
                          onClick={() => {
                            setWarehouseModalContext('excel');
                            setIsAddWarehouseModalOpen(true);
                          }}
                          className="block mt-1 font-bold text-indigo-700 underline"
                        >
                          Click here to create a China warehouse now
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Download Official Loading Plan Excel Template Banner */}
                  <div className="p-3 bg-gradient-to-r from-blue-50 via-indigo-50 to-indigo-100/60 border border-indigo-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
                    <div className="flex items-center space-x-2.5">
                      <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                        <Download className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="text-xs font-black text-indigo-950 flex items-center space-x-1.5">
                          <span>Official Loading Plan Excel Template</span>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                            ✓ Ready Format
                          </span>
                        </p>
                        <p className="text-[11px] text-indigo-700 leading-snug">
                          Download format with <strong>Internal & Actual Container No.</strong>, Warehouse & Receipt columns. Just paste data and upload!
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center space-x-2 shrink-0">
                      <a
                        href="/api/loading-plan/template?format=xlsx"
                        download="Loading_Plan_Upload_Template.xlsx"
                        className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold rounded-xl shadow-xs transition flex items-center space-x-1 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download .XLSX</span>
                      </a>
                      <a
                        href="/api/loading-plan/template?format=csv"
                        download="Loading_Plan_Upload_Template.csv"
                        className="px-2.5 py-1.5 bg-white hover:bg-slate-100 text-indigo-800 border border-indigo-300 text-[11px] font-bold rounded-xl transition flex items-center space-x-1 cursor-pointer"
                      >
                        <span>.CSV</span>
                      </a>
                    </div>
                  </div>

                  {/* File Dropzone */}
                  {!excelFile ? (
                    <div className="border-2 border-dashed border-indigo-200 hover:border-indigo-500 rounded-2xl p-6 text-center cursor-pointer transition bg-indigo-50/30 hover:bg-indigo-50/60 relative group">
                      <input
                        type="file"
                        accept=".xlsx, .xls, .csv"
                        onChange={handleExcelFileSelect}
                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                      />
                      <div className="space-y-2">
                        <div className="w-12 h-12 rounded-full bg-indigo-100 text-indigo-600 flex items-center justify-center mx-auto group-hover:scale-110 transition-transform">
                          <Upload className="w-6 h-6" />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-slate-800">
                            Choose or Drop Chinese Warehouse File (.xlsx / .xls / .csv)
                          </p>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            Supports pure Chinese headers (如: 单号, 客户, 品名, 件数, 包装, 仓库, 唛头)
                          </p>
                        </div>
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                          ✓ Instant Chinese-to-English translation before saving
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {/* Selected File Bar */}
                      <div className="flex items-center justify-between p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs">
                        <div className="flex items-center space-x-2 truncate">
                          <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
                          <span className="font-bold text-slate-900 truncate">{excelFile.name}</span>
                          <span className="text-slate-400 font-mono">({excelTotalRows} records)</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setExcelFile(null);
                            setExcelPreviewRows([]);
                            setExcelUploadStatus(null);
                            setExcelUploadResult(null);
                          }}
                          className="text-red-500 hover:underline font-bold text-[11px] ml-2 shrink-0"
                        >
                          Change File
                        </button>
                      </div>

                      {/* Column-Wise Field Mapping Accordion */}
                      {excelHeaders.length > 0 && (
                        <div className="rounded-2xl border border-indigo-200 bg-indigo-50/40 overflow-hidden shadow-xs">
                          <button
                            type="button"
                            onClick={() => setIsColumnMappingOpen(!isColumnMappingOpen)}
                            className="w-full p-3 flex items-center justify-between text-left hover:bg-indigo-50/80 transition"
                          >
                            <div className="flex items-center space-x-2">
                              <SlidersHorizontal className="w-4 h-4 text-indigo-600" />
                              <span className="text-xs font-black uppercase tracking-wider text-indigo-950">
                                Column-Wise Field Mapping ({Object.values(excelColumnMapping).filter(Boolean).length} mapped)
                              </span>
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                                ✓ Auto-Matched
                              </span>
                            </div>
                            <span className="text-[11px] font-bold text-indigo-700 hover:text-indigo-900">
                              {isColumnMappingOpen ? 'Hide Mapping ▲' : 'Customize Mapping ▼'}
                            </span>
                          </button>

                          {isColumnMappingOpen && (
                            <div className="p-3 bg-white border-t border-indigo-100 space-y-2 animate-fadeIn">
                              <p className="text-[11px] text-slate-500 mb-2">
                                Map Excel/CSV columns to system cargo fields. Any detected column can be changed or mapped:
                              </p>
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-1">
                                {SYSTEM_MAPPING_FIELDS.map((f) => {
                                  const currentMapped = excelColumnMapping[f.key] || '';
                                  const sampleVal = currentMapped && excelRawRows[0] ? String(excelRawRows[0][currentMapped] || '') : '';

                                  return (
                                    <div
                                      key={f.key}
                                      className={`p-2 rounded-xl border text-xs flex flex-col justify-between space-y-1 transition ${
                                        currentMapped
                                          ? 'border-indigo-200 bg-indigo-50/20'
                                          : f.mandatory
                                          ? 'border-red-200 bg-red-50/30'
                                          : 'border-slate-200 bg-slate-50/40'
                                      }`}
                                    >
                                      <div className="flex items-center justify-between">
                                        <span className="font-bold text-slate-800 flex items-center space-x-1">
                                          <span>{f.label}</span>
                                          {f.mandatory && <span className="text-red-600">*</span>}
                                        </span>
                                        {sampleVal && (
                                          <span className="text-[10px] text-slate-500 truncate max-w-[120px]" title={`Sample: ${sampleVal}`}>
                                            Sample: {sampleVal}
                                          </span>
                                        )}
                                      </div>
                                      <select
                                        value={currentMapped}
                                        onChange={(e) => handleUpdateMappingField(f.key, e.target.value)}
                                        className="w-full text-xs font-semibold px-2 py-1 rounded-lg border border-slate-300 bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                                      >
                                        <option value="">-- Do Not Map / Not in File --</option>
                                        {excelHeaders.map((h) => (
                                          <option key={h} value={h}>
                                            {h}
                                          </option>
                                        ))}
                                      </select>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Live Translation Preview */}
                      {excelPreviewRows.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-slate-700">
                              Live Translation &amp; Field Preview (First {excelPreviewRows.length} rows):
                            </span>
                            <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                              Chinese ➔ Clean English
                            </span>
                          </div>

                          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white text-xs shadow-inner max-h-52 overflow-y-auto">
                            <table className="w-full text-left">
                              <thead className="bg-slate-50 text-[10px] uppercase font-bold text-slate-500 border-b border-slate-200 sticky top-0">
                                <tr>
                                  <th className="p-2">Receipt</th>
                                  <th className="p-2">Party</th>
                                  <th className="p-2">Original Chinese</th>
                                  <th className="p-2 text-emerald-800 bg-emerald-50/50">Item Name</th>
                                  <th className="p-2">Qty</th>
                                  <th className="p-2">Metrics</th>
                                  <th className="p-2">Rate</th>
                                  <th className="p-2">Cost</th>
                                  <th className="p-2">Remarks</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 text-[11px]">
                                {excelPreviewRows.map((r) => (
                                  <tr key={r.idx} className="hover:bg-slate-50">
                                    <td className="p-2 font-mono font-bold text-slate-900 whitespace-nowrap">
                                      {r.receipt}
                                    </td>
                                    <td className="p-2 text-slate-600 whitespace-nowrap">{r.party}</td>
                                    <td className="p-2 font-medium text-slate-500 max-w-[100px] truncate">
                                      {r.chineseCommodity || '—'}
                                    </td>
                                    <td className="p-2 font-bold text-emerald-800 bg-emerald-50/30 max-w-[140px] truncate">
                                      {r.englishCommodity}
                                    </td>
                                    <td className="p-2 whitespace-nowrap text-slate-700 font-bold">
                                      {r.qty} CTN
                                    </td>
                                    <td className="p-2 whitespace-nowrap text-slate-500 text-[10px] font-mono">
                                      {[r.volume ? `${r.volume} CBM` : '', r.weight ? `${r.weight} KG` : ''].filter(Boolean).join(' • ') || '—'}
                                    </td>
                                    <td className="p-2 whitespace-nowrap font-mono text-slate-700 font-semibold">
                                      {r.rate ? `₹${r.rate}/${r.rateUnit || 'CTN'}` : '—'}
                                    </td>
                                    <td className="p-2 whitespace-nowrap font-mono text-emerald-700 font-bold">
                                      {r.cost ? `₹${r.cost}` : '—'}
                                    </td>
                                    <td className="p-2 text-slate-500 max-w-[100px] truncate">
                                      {r.remarks || '—'}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
              {excelUploadResult ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      resetExcelUploadState();
                      setActiveSubTab('uploads');
                    }}
                    className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold rounded-xl transition flex items-center space-x-1.5"
                  >
                    <History className="w-4 h-4 text-slate-600" />
                    <span>View in Upload Tracking</span>
                  </button>
                  <button
                    type="button"
                    onClick={resetExcelUploadState}
                    className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-md transition"
                  >
                    Done
                  </button>
                </>
              ) : (
                <>
                  <span className="text-[11px] text-slate-500">
                    {excelTotalRows > 0
                      ? excelUploadType === 'plan'
                        ? `${excelTotalRows} cargo entries will be loaded into Container '${excelTargetContainer || '...'}'`
                        : `${excelTotalRows} receipts will be added to China WH Stock`
                      : 'Select a file to begin'}
                  </span>
                  <div className="flex items-center space-x-2">
                    <button
                      type="button"
                      onClick={resetExcelUploadState}
                      className="px-4 py-2 bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold rounded-xl transition"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirmExcelUpload}
                      disabled={
                        !excelFile ||
                        isUploadingExcel ||
                        availableWarehouses.filter((w) => w !== 'ALL').length === 0 ||
                        (!excelColumnMapping.warehouse && !excelHeaders.some((h) => /warehouse|wh|仓库/i.test(h)) && (!excelUploadWarehouse || excelUploadWarehouse === 'ALL')) ||
                        (excelUploadType === 'plan' && !excelTargetContainer.trim() && !excelColumnMapping.container && !excelHeaders.some((h) => /container|cntr|柜号|箱号/i.test(h)))
                      }
                      className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-md transition disabled:opacity-50 flex items-center space-x-1.5"
                    >
                      {isUploadingExcel ? (
                        <span>Translating & Ingesting...</span>
                      ) : (
                        <>
                          <CheckCircle2 className="w-4 h-4" />
                          <span>{excelUploadType === 'plan' ? 'Process & Load into Container' : 'Translate & Save in DB'}</span>
                        </>
                      )}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL: ON-DEMAND CHINA WAREHOUSE RECEIPT FETCHER */}
      {isChinaFetchModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl max-w-lg w-full border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150 flex flex-col">
            {/* Header */}
            <div className="p-5 bg-gradient-to-r from-amber-600 via-amber-700 to-amber-800 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-2.5">
                <Zap className="w-5 h-5 text-amber-200" />
                <div>
                  <h3 className="font-black text-sm uppercase tracking-wider">
                    Get Data from China Warehouse
                  </h3>
                  <p className="text-[11px] text-amber-100 font-medium">
                    Live query portal (zg.kuaisongkj.com), auto-translate Chinese to English &amp; save to DB
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsChinaFetchModalOpen(false);
                  setChinaFetchResult(null);
                }}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center transition"
              >
                <X className="w-4 h-4 text-white" />
              </button>
            </div>

            {/* Body */}
            <div className="p-6 space-y-4">
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1.5">
                  Target Warehouse
                </label>
                <select
                  value={chinaFetchWh}
                  onChange={(e) => setChinaFetchWh(e.target.value)}
                  className="w-full text-xs font-semibold px-3 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500 bg-white"
                >
                  <option value="">Auto-Detect (GZ &amp; YW)</option>
                  {availableWarehouses
                    .filter((w) => w !== 'ALL')
                    .map((wh) => (
                      <option key={wh} value={wh}>
                        {wh} {wh.toUpperCase() === 'GZ' ? '(Guangzhou RS-21)' : wh.toUpperCase() === 'YW' ? '(Yiwu AS-14)' : ''}
                      </option>
                    ))}
                </select>
                <p className="text-[10px] text-slate-400 mt-1">
                  Leave on Auto-Detect to search across all configured China warehouse accounts.
                </p>
              </div>

              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1.5">
                  Receipt / Bill Number (单号) <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  placeholder="e.g. 261121020 or RS-21 / AS-14 receipt number"
                  value={chinaFetchReceiptCode}
                  onChange={(e) => setChinaFetchReceiptCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleQuickFetchFromChina(chinaFetchReceiptCode, chinaFetchWh);
                    }
                  }}
                  className="w-full text-xs font-mono font-bold px-3 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>

              {chinaFetchResult && (
                <div
                  className={`p-3.5 rounded-2xl text-xs ${
                    chinaFetchResult.type === 'success'
                      ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
                      : 'bg-red-50 border border-red-200 text-red-900'
                  }`}
                >
                  <div className="flex items-start space-x-2">
                    {chinaFetchResult.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    )}
                    <div className="flex-1 space-y-1">
                      <div className="font-bold">{chinaFetchResult.message}</div>
                      {chinaFetchResult.details && (
                        <div className="text-[11px] grid grid-cols-2 gap-1.5 mt-2 bg-white/70 p-2 rounded-lg border border-emerald-100">
                          <div><span className="font-semibold text-slate-500">Receipt:</span> #{chinaFetchResult.details.receipt}</div>
                          <div><span className="font-semibold text-slate-500">Warehouse:</span> {chinaFetchResult.details.warehouse}</div>
                          <div><span className="font-semibold text-slate-500">Commodity (EN):</span> {chinaFetchResult.details.commodity || '—'}</div>
                          <div><span className="font-semibold text-slate-500">Commodity (ZH):</span> {chinaFetchResult.details.chinese || '—'}</div>
                          <div><span className="font-semibold text-slate-500">CTN/Qty:</span> {chinaFetchResult.details.quantity}</div>
                          <div><span className="font-semibold text-slate-500">CBM / Weight:</span> {chinaFetchResult.details.volume || 0} m³ / {chinaFetchResult.details.weight || 0} kg</div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
              <button
                type="button"
                onClick={() => {
                  setIsChinaFetchModalOpen(false);
                  setChinaFetchResult(null);
                }}
                className="px-4 py-2 border border-slate-200 hover:bg-white text-slate-600 rounded-xl text-xs font-bold transition"
              >
                Close
              </button>
              <button
                type="button"
                disabled={isFetchingChinaReceipt || !chinaFetchReceiptCode.trim()}
                onClick={() => handleQuickFetchFromChina(chinaFetchReceiptCode, chinaFetchWh)}
                className="px-5 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-md transition"
              >
                {isFetchingChinaReceipt ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Fetching from China &amp; Translating...</span>
                  </>
                ) : (
                  <>
                    <Zap className="w-4 h-4" />
                    <span>Fetch &amp; Save in DB</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: CHINA WAREHOUSE VS DB PARAMETER COMPARISON & AUDIT */}
      {isChinaAuditModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 animate-fadeIn">
          <div className="bg-white rounded-3xl shadow-2xl max-w-5xl w-full border border-slate-200 overflow-hidden max-h-[90vh] flex flex-col">
            {/* Modal Header */}
            <div className="p-5 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white flex items-center justify-between shrink-0 border-b border-indigo-900/50">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 rounded-xl bg-blue-500/20 border border-blue-400/30 flex items-center justify-center">
                  <Search className="w-5 h-5 text-blue-300" />
                </div>
                <div>
                  <div className="flex items-center space-x-2">
                    <h3 className="font-black text-sm uppercase tracking-wider">
                      China Warehouse vs DB Warehouse Comparison
                    </h3>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-blue-500 text-white shadow-2xs">
                      CTN • CBM • Weight
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-300 mt-0.5">
                    Live comparison between Chinese portal (zg.kuaisongkj.com) and local DB stock. Accept any row to update DB as-is.
                  </p>
                </div>
              </div>

              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  disabled={isAuditingChina}
                  onClick={() => handleRunChinaAudit('24h')}
                  className="px-3 py-1.5 bg-white/10 hover:bg-white/20 text-white rounded-xl text-xs font-bold transition flex items-center space-x-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isAuditingChina ? 'animate-spin' : ''}`} />
                  <span>Re-Check</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsChinaAuditModalOpen(false)}
                  className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center transition"
                >
                  <X className="w-4 h-4 text-white" />
                </button>
              </div>
            </div>

            {/* Modal Sub-Header / Action Toolbar */}
            <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
              <div className="flex items-center space-x-2">
                <span className="text-xs font-bold text-slate-700">Filter Warehouse:</span>
                {(['ALL', 'GZ', 'YW'] as const).map((wh) => (
                  <button
                    key={wh}
                    type="button"
                    onClick={() => setAuditWhFilter(wh)}
                    className={`px-3 py-1 rounded-lg text-xs font-bold transition ${
                      auditWhFilter === wh
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {wh === 'ALL' ? 'All' : wh}
                  </button>
                ))}
              </div>

              {auditMismatches.length > 0 && (
                <button
                  type="button"
                  disabled={isBulkAcceptingAll || isAuditingChina}
                  onClick={handleBulkAcceptAllChina}
                  className="px-4 py-2 bg-gradient-to-r from-emerald-600 to-teal-700 hover:from-emerald-700 hover:to-teal-800 disabled:opacity-50 text-white rounded-xl text-xs font-black shadow-md flex items-center space-x-1.5 transition active:scale-95"
                >
                  {isBulkAcceptingAll ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Updating All to DB...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>⚡ Accept All &amp; Update DB ({auditMismatches.length})</span>
                    </>
                  )}
                </button>
              )}
            </div>

            {/* Modal Body */}
            <div className="p-5 overflow-y-auto flex-1 space-y-4">
              {auditStatusMessage && (
                <div
                  className={`p-3.5 rounded-2xl text-xs font-semibold flex items-center justify-between ${
                    auditStatusMessage.type === 'success'
                      ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
                      : auditStatusMessage.type === 'warning'
                      ? 'bg-amber-50 border border-amber-300 text-amber-900'
                      : 'bg-red-50 border border-red-200 text-red-900'
                  }`}
                >
                  <span>{auditStatusMessage.message}</span>
                  <button
                    type="button"
                    onClick={() => setAuditStatusMessage(null)}
                    className="text-slate-400 hover:text-slate-600"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {isAuditingChina ? (
                <div className="py-16 text-center space-y-3">
                  <RefreshCw className="w-8 h-8 text-indigo-600 animate-spin mx-auto" />
                  <p className="text-xs font-bold text-slate-700">
                    Connecting to Guangzhou (RS-21) and Yiwu (AS-14) portals...
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Comparing Cartons (CTN), CBM, Weight, and Commodity against local DB stock...
                  </p>
                </div>
              ) : (
                (() => {
                  const filtered = auditMismatches.filter(
                    (m) => auditWhFilter === 'ALL' || m.warehouse === auditWhFilter
                  );

                  if (filtered.length === 0) {
                    return (
                      <div className="py-12 text-center space-y-3 bg-emerald-50/50 rounded-2xl border border-emerald-100">
                        <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
                        <h4 className="text-sm font-black text-emerald-950 uppercase tracking-wider">
                          100% Parameter Match
                        </h4>
                        <p className="text-xs text-emerald-700 max-w-md mx-auto font-medium">
                          No discrepancies found. Local DB stock (Quantity, CBM, and Weight) perfectly mirrors the Chinese warehouse portal.
                        </p>
                      </div>
                    );
                  }

                  return (
                    <div className="rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-100 text-[10px] uppercase font-bold text-slate-700 border-b border-slate-200 sticky top-0">
                          <tr>
                            <th className="p-3">Receipt / WH</th>
                            <th className="p-3">Local DB Stock</th>
                            <th className="p-3">China Portal Live</th>
                            <th className="p-3">Parameter Mismatch</th>
                            <th className="p-3 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {filtered.map((m) => (
                            <tr key={m._id} className="hover:bg-slate-50 transition">
                              <td className="p-3">
                                <span className="font-mono font-black text-slate-900 block">
                                  #{m.receipt}
                                </span>
                                <span className="inline-block mt-0.5 px-2 py-0.5 rounded text-[10px] font-bold bg-slate-200 text-slate-800">
                                  {m.warehouse}
                                </span>
                              </td>

                              <td className="p-3">
                                <div className="space-y-0.5">
                                  <div className="font-bold text-slate-800">
                                    {m.dbData?.quantity !== undefined ? `${m.dbData.quantity} CTN` : '—'}
                                  </div>
                                  <div className="text-[11px] text-slate-500">
                                    {m.dbData?.volume || 0} m³ • {m.dbData?.weight || 0} kg
                                  </div>
                                  <div className="text-[11px] text-slate-400 truncate max-w-[140px]">
                                    {m.dbData?.commodity || '—'}
                                  </div>
                                </div>
                              </td>

                              <td className="p-3 bg-indigo-50/40">
                                <div className="space-y-0.5">
                                  <div className="font-black text-indigo-900">
                                    {m.portalData?.actualQuantity !== undefined ? `${m.portalData.actualQuantity} CTN` : '—'}
                                  </div>
                                  <div className="text-[11px] font-semibold text-indigo-700">
                                    {m.portalData?.volume || 0} m³ • {m.portalData?.weight || 0} kg
                                  </div>
                                  <div className="text-[11px] text-indigo-600 truncate max-w-[140px]">
                                    {m.portalData?.commodity || '—'}
                                  </div>
                                </div>
                              </td>

                              <td className="p-3">
                                <div className="space-y-1">
                                  <span className="inline-block px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-200">
                                    {m.mismatchType || 'PARAMETER_DIFF'}
                                  </span>
                                  <div className="text-[11px] text-slate-600 font-medium">
                                    {m.diffSummary}
                                  </div>
                                </div>
                              </td>

                              <td className="p-3 text-right whitespace-nowrap">
                                <div className="flex items-center justify-end space-x-1.5">
                                  <button
                                    type="button"
                                    disabled={isResolvingMismatchId === m._id}
                                    onClick={() => handleAcceptChinaMismatch(m._id)}
                                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs transition flex items-center space-x-1"
                                    title="Accept China warehouse data and update local DB as-is"
                                  >
                                    {isResolvingMismatchId === m._id ? (
                                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Check className="w-3.5 h-3.5" />
                                    )}
                                    <span>Accept China &amp; Update DB</span>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={isResolvingMismatchId === m._id}
                                    onClick={() => handleKeepDbMismatch(m._id)}
                                    className="px-2.5 py-1.5 bg-slate-200 hover:bg-slate-300 disabled:opacity-50 text-slate-700 rounded-xl text-xs font-bold transition"
                                    title="Keep local DB stock values as-is"
                                  >
                                    Keep DB
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                })()
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
              <span className="text-[11px] text-slate-500 font-medium">
                {auditMismatches.length > 0
                  ? `${auditMismatches.length} discrepancy(ies) detected across China warehouse accounts.`
                  : 'All warehouse receipts are verified and consistent.'}
              </span>
              <button
                type="button"
                onClick={() => setIsChinaAuditModalOpen(false)}
                className="px-5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: VIEW DUPLICATES LIST */}
      {selectedDuplicatesModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl max-w-xl w-full border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150 max-h-[85vh] flex flex-col">
            <div className="p-5 bg-amber-500 text-slate-950 flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-2.5">
                <AlertCircle className="w-5 h-5 text-slate-950" />
                <div>
                  <h3 className="font-black text-sm uppercase tracking-wider">
                    Duplicate Receipts ({selectedDuplicatesModal.duplicateCount})
                  </h3>
                  <p className="text-[11px] text-slate-900 font-medium">
                    Batch: {selectedDuplicatesModal.uploadId} • File: {selectedDuplicatesModal.fileName}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSelectedDuplicatesModal(null)}
                className="text-slate-800 hover:text-black p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 overflow-y-auto flex-1">
              <p className="text-xs text-slate-600">
                These receipt numbers already existed in China Warehouse stock or appeared multiple times in the uploaded file. To prevent duplicate entries, they were skipped while all unique records were saved.
              </p>

              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[10px] uppercase font-bold text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="p-2.5">Receipt #</th>
                      <th className="p-2.5 text-center">Row in File</th>
                      <th className="p-2.5">Reason / Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedDuplicatesModal.duplicates && selectedDuplicatesModal.duplicates.length > 0 ? (
                      selectedDuplicatesModal.duplicates.map((dup, idx) => (
                        <tr key={idx} className="hover:bg-slate-50">
                          <td className="p-2.5 font-mono font-bold text-slate-900">{dup.receipt}</td>
                          <td className="p-2.5 text-center text-slate-500 font-mono">{dup.row ? `Row ${dup.row}` : '—'}</td>
                          <td className="p-2.5 text-slate-600">{dup.reason}</td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={3} className="p-4 text-center text-slate-400">
                          No duplicate records detailed.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setSelectedDuplicatesModal(null)}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL: BULK EDIT WAREHOUSE RECEIPTS ── */}
      {isBulkEditOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-fadeIn">
          <div className="bg-white rounded-3xl shadow-2xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-slate-200">
            {/* Modal Header */}
            <div className="p-6 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-3">
                <div className="p-2.5 bg-blue-600 rounded-xl text-white">
                  <Pencil className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-black tracking-tight text-white">
                    Bulk Edit Warehouse Receipts
                  </h3>
                  <span className="text-xs text-blue-300 font-medium">
                    Updating {selectedReceiptIds.size} selected receipt(s) in China WH Stock
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsBulkEditOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleBulkEditSubmit} className="flex-1 overflow-y-auto p-6 space-y-5">
              <div className="bg-blue-50 border border-blue-200 p-3.5 rounded-2xl text-xs text-blue-900">
                <p className="font-bold flex items-center space-x-1.5">
                  <span>ℹ️ Check the checkbox for only the fields you wish to update in bulk:</span>
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                  {selectedReceiptObjects.map((r) => (
                    <span
                      key={r._id || r.receipt}
                      className="bg-white text-slate-800 font-mono text-[10px] font-bold px-2 py-0.5 rounded border border-blue-200"
                    >
                      {r.receipt}
                    </span>
                  ))}
                </div>
              </div>

              <div className="space-y-4">
                {/* 1. Warehouse */}
                <div className="p-3.5 rounded-2xl border border-slate-200 hover:border-slate-300 transition space-y-2 bg-slate-50/50">
                  <div className="flex items-center justify-between">
                    <label className="flex items-center space-x-2 text-xs font-bold text-slate-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={bulkFieldsToUpdate.warehouse}
                        onChange={(e) =>
                          setBulkFieldsToUpdate((prev) => ({ ...prev, warehouse: e.target.checked }))
                        }
                        className="w-4 h-4 rounded text-blue-600 accent-blue-600"
                      />
                      <span>Update Receiving China Warehouse</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setWarehouseModalContext('bulkEdit');
                        setIsAddWarehouseModalOpen(true);
                      }}
                      className="text-[11px] font-bold text-red-600 hover:text-red-700 flex items-center space-x-0.5"
                    >
                      <Plus className="w-3 h-3" />
                      <span>+ New</span>
                    </button>
                  </div>
                  {bulkFieldsToUpdate.warehouse && (
                    <select
                      value={bulkEditWarehouse}
                      onChange={(e) => setBulkEditWarehouse(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white font-semibold text-slate-900 focus:ring-2 focus:ring-blue-500"
                    >
                      {availableWarehouses.filter((w) => w !== 'ALL').length === 0 ? (
                        <option value="" disabled>
                          No warehouses created yet — Click '+ New' above
                        </option>
                      ) : (
                        availableWarehouses
                          .filter((w) => w !== 'ALL')
                          .map((w) => (
                            <option key={w} value={w}>
                              {w}
                            </option>
                          ))
                      )}
                    </select>
                  )}
                </div>

                {/* 2. Party / Shipper Name */}
                <div className="p-3.5 rounded-2xl border border-slate-200 hover:border-slate-300 transition space-y-2 bg-slate-50/50">
                  <label className="flex items-center space-x-2 text-xs font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bulkFieldsToUpdate.party}
                      onChange={(e) =>
                        setBulkFieldsToUpdate((prev) => ({ ...prev, party: e.target.checked }))
                      }
                      className="w-4 h-4 rounded text-blue-600 accent-blue-600"
                    />
                    <span>Update Party / Shipper Name</span>
                  </label>
                  {bulkFieldsToUpdate.party && (
                    <input
                      type="text"
                      placeholder="e.g. ABC Trading Co. / Client Name"
                      value={bulkEditParty}
                      onChange={(e) => setBulkEditParty(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white text-slate-900 focus:ring-2 focus:ring-blue-500"
                    />
                  )}
                </div>

                {/* 3. Received Date */}
                <div className="p-3.5 rounded-2xl border border-slate-200 hover:border-slate-300 transition space-y-2 bg-slate-50/50">
                  <label className="flex items-center space-x-2 text-xs font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bulkFieldsToUpdate.date}
                      onChange={(e) =>
                        setBulkFieldsToUpdate((prev) => ({ ...prev, date: e.target.checked }))
                      }
                      className="w-4 h-4 rounded text-blue-600 accent-blue-600"
                    />
                    <span>Update Goods Received Date</span>
                  </label>
                  {bulkFieldsToUpdate.date && (
                    <input
                      type="date"
                      value={bulkEditDate}
                      onChange={(e) => setBulkEditDate(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white text-slate-900 focus:ring-2 focus:ring-blue-500"
                    />
                  )}
                </div>

                {/* 4. Packaging Type */}
                <div className="p-3.5 rounded-2xl border border-slate-200 hover:border-slate-300 transition space-y-2 bg-slate-50/50">
                  <label className="flex items-center space-x-2 text-xs font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bulkFieldsToUpdate.packaging}
                      onChange={(e) =>
                        setBulkFieldsToUpdate((prev) => ({ ...prev, packaging: e.target.checked }))
                      }
                      className="w-4 h-4 rounded text-blue-600 accent-blue-600"
                    />
                    <span>Update Packaging Type</span>
                  </label>
                  {bulkFieldsToUpdate.packaging && (
                    <input
                      type="text"
                      placeholder="e.g. Carton, Wooden Box, Pallet, Bag"
                      value={bulkEditPackaging}
                      onChange={(e) => setBulkEditPackaging(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white text-slate-900 focus:ring-2 focus:ring-blue-500"
                    />
                  )}
                </div>

                {/* 5. Commodity / Item Description */}
                <div className="p-3.5 rounded-2xl border border-slate-200 hover:border-slate-300 transition space-y-2 bg-slate-50/50">
                  <label className="flex items-center space-x-2 text-xs font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bulkFieldsToUpdate.commodity}
                      onChange={(e) =>
                        setBulkFieldsToUpdate((prev) => ({ ...prev, commodity: e.target.checked }))
                      }
                      className="w-4 h-4 rounded text-blue-600 accent-blue-600"
                    />
                    <span>Update Commodity Description (Supports Chinese with Auto-Translation)</span>
                  </label>
                  {bulkFieldsToUpdate.commodity && (
                    <input
                      type="text"
                      placeholder="e.g. 塑料玩具 / Plastic Toys / Hardware Fittings"
                      value={bulkEditCommodity}
                      onChange={(e) => setBulkEditCommodity(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white text-slate-900 focus:ring-2 focus:ring-blue-500"
                    />
                  )}
                </div>

                {/* 6. Cargo Marks */}
                <div className="p-3.5 rounded-2xl border border-slate-200 hover:border-slate-300 transition space-y-2 bg-slate-50/50">
                  <label className="flex items-center space-x-2 text-xs font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bulkFieldsToUpdate.marks}
                      onChange={(e) =>
                        setBulkFieldsToUpdate((prev) => ({ ...prev, marks: e.target.checked }))
                      }
                      className="w-4 h-4 rounded text-blue-600 accent-blue-600"
                    />
                    <span>Update Cargo Marks (Main Mark & Sub Mark)</span>
                  </label>
                  {bulkFieldsToUpdate.marks && (
                    <div className="grid grid-cols-2 gap-3 pt-1">
                      <input
                        type="text"
                        placeholder="★ Main Mark (e.g. USI/MUM)"
                        value={bulkEditMainMark}
                        onChange={(e) => setBulkEditMainMark(e.target.value)}
                        className="px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white text-slate-900 focus:ring-2 focus:ring-blue-500 font-mono"
                      />
                      <input
                        type="text"
                        placeholder="◆ Sub Mark (e.g. 01/50)"
                        value={bulkEditSubMark}
                        onChange={(e) => setBulkEditSubMark(e.target.value)}
                        className="px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white text-slate-900 focus:ring-2 focus:ring-blue-500 font-mono"
                      />
                    </div>
                  )}
                </div>

                {/* 7. Notes */}
                <div className="p-3.5 rounded-2xl border border-slate-200 hover:border-slate-300 transition space-y-2 bg-slate-50/50">
                  <label className="flex items-center space-x-2 text-xs font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bulkFieldsToUpdate.notes}
                      onChange={(e) =>
                        setBulkFieldsToUpdate((prev) => ({ ...prev, notes: e.target.checked }))
                      }
                      className="w-4 h-4 rounded text-blue-600 accent-blue-600"
                    />
                    <span>Update Notes / Remarks</span>
                  </label>
                  {bulkFieldsToUpdate.notes && (
                    <textarea
                      rows={2}
                      placeholder="Warehouse notes, party contact, or handling instructions..."
                      value={bulkEditNotes}
                      onChange={(e) => setBulkEditNotes(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white text-slate-900 focus:ring-2 focus:ring-blue-500"
                    />
                  )}
                </div>
              </div>

              {/* Modal Footer */}
              <div className="pt-4 border-t border-slate-200 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setIsBulkEditOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center space-x-1.5 disabled:opacity-50"
                >
                  {actionLoading ? (
                    <span>Applying Updates...</span>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Save & Apply Bulk Updates</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL: BULK DELETE CONFIRMATION ── */}
      {isBulkDeleteOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-fadeIn">
          <div className="bg-white rounded-3xl shadow-2xl max-w-lg w-full overflow-hidden border border-slate-200">
            <div className="p-6 bg-red-600 text-white flex items-center justify-between">
              <div className="flex items-center space-x-3">
                <div className="p-2.5 bg-white/20 rounded-xl text-white">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-black tracking-tight text-white">
                    Bulk Delete Warehouse Receipts
                  </h3>
                  <span className="text-xs text-red-100 font-medium">
                    Permanent deletion of {selectedReceiptIds.size} receipt(s)
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsBulkDeleteOpen(false)}
                className="text-white/80 hover:text-white p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <p className="text-xs text-slate-700 leading-relaxed">
                Are you sure you want to permanently delete{' '}
                <strong className="text-slate-950 font-bold font-mono">
                  {selectedReceiptIds.size}
                </strong>{' '}
                warehouse receipt(s) from China warehouse inward stock?
              </p>

              <div className="max-h-32 overflow-y-auto p-3 bg-slate-50 rounded-xl border border-slate-200 flex flex-wrap gap-1.5">
                {selectedReceiptObjects.map((r) => (
                  <span
                    key={r._id || r.receipt}
                    className="bg-white text-slate-900 font-mono text-[10px] font-bold px-2 py-0.5 rounded border border-slate-200"
                  >
                    {r.receipt} ({r.quantity} CTN)
                  </span>
                ))}
              </div>

              {selectedWithLoadedCargo.length > 0 && (
                <div className="bg-amber-50 border-2 border-amber-300 p-4 rounded-2xl space-y-2 text-xs text-amber-950">
                  <div className="flex items-center space-x-2 font-bold text-amber-900">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>Warning: Cargo Already Allocated to Containers</span>
                  </div>
                  <p className="text-[11px] text-amber-800 leading-relaxed">
                    <strong>{selectedWithLoadedCargo.length}</strong> of the selected receipts have cargo cartons already loaded into internal container plans:
                  </p>
                  <ul className="list-disc list-inside text-[11px] font-mono text-amber-900 font-semibold space-y-0.5 max-h-20 overflow-y-auto">
                    {selectedWithLoadedCargo.map((r) => (
                      <li key={r._id || r.receipt}>
                        Receipt {r.receipt} — {r.loadedQuantity} CTN loaded
                      </li>
                    ))}
                  </ul>

                  <label className="flex items-start space-x-2 pt-2 border-t border-amber-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={forceBulkDelete}
                      onChange={(e) => setForceBulkDelete(e.target.checked)}
                      className="w-4 h-4 mt-0.5 rounded text-red-600 accent-red-600"
                    />
                    <span className="font-bold text-red-800">
                      I confirm force deletion: Roll back and remove these cartons from container loading plans.
                    </span>
                  </label>
                </div>
              )}

              <div className="pt-4 border-t border-slate-200 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setIsBulkDeleteOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleBulkDeleteSubmit}
                  disabled={actionLoading || (selectedWithLoadedCargo.length > 0 && !forceBulkDelete)}
                  className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center space-x-1.5 disabled:opacity-50"
                >
                  {actionLoading ? (
                    <span>Deleting...</span>
                  ) : (
                    <>
                      <Trash2 className="w-4 h-4" />
                      <span>Confirm Bulk Delete ({selectedReceiptIds.size})</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL: SINGLE RECEIPT EDIT ── */}
      {isSingleEditOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-fadeIn">
          <div className="bg-white rounded-3xl shadow-2xl max-w-xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-slate-200">
            {/* Header */}
            <div className="p-6 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-3">
                <div className="p-2.5 bg-blue-600 rounded-xl text-white">
                  <Pencil className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-black tracking-tight text-white">
                    Edit Warehouse Receipt
                  </h3>
                  <span className="text-xs text-blue-300 font-mono font-bold">
                    Receipt: {editReceiptNumber}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsSingleEditOpen(false);
                  setEditingReceiptItem(null);
                }}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <form onSubmit={handleSingleEditSubmit} className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">Receipt Number</label>
                  <input
                    type="text"
                    value={editReceiptNumber}
                    disabled
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-slate-100 font-mono font-bold text-slate-700"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">Party / Shipper</label>
                  <input
                    type="text"
                    value={editParty}
                    onChange={(e) => setEditParty(e.target.value)}
                    placeholder="Party Name"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-slate-900 font-medium focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-[11px] font-bold text-slate-500 uppercase">China Warehouse</label>
                    <button
                      type="button"
                      onClick={() => {
                        setWarehouseModalContext('singleEdit');
                        setIsAddWarehouseModalOpen(true);
                      }}
                      className="text-[11px] font-bold text-red-600 hover:text-red-700 flex items-center space-x-0.5"
                    >
                      <Plus className="w-3 h-3" />
                      <span>+ New</span>
                    </button>
                  </div>
                  <select
                    value={singleEditWarehouse}
                    onChange={(e) => setSingleEditWarehouse(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-slate-900 font-semibold focus:ring-2 focus:ring-blue-500"
                  >
                    {availableWarehouses.filter((w) => w !== 'ALL').length === 0 ? (
                      <option value="" disabled>
                        No warehouses created yet — Click '+ New' above
                      </option>
                    ) : (
                      availableWarehouses
                        .filter((w) => w !== 'ALL')
                        .map((w) => (
                          <option key={w} value={w}>
                            {w}
                          </option>
                        ))
                    )}
                  </select>
                  {singleEditReceiptDuplicate && (
                    <div className="mt-1.5 p-2 bg-red-50 border border-red-200 rounded-xl flex items-start space-x-1.5 text-red-700 text-[11px]">
                      <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold">Duplicate Receipt Error:</span> Receipt #{editReceiptNumber} already exists in {singleEditWarehouse}. Every warehouse must have strictly unique receipt numbers.
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">Received Date</label>
                  <input
                    type="date"
                    value={editDate}
                    onChange={(e) => setEditDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-slate-900 font-medium focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                {/* Multi-Item Line Items Section for Edit */}
                <div className="md:col-span-2 bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-xs font-black text-slate-800 uppercase tracking-wider flex items-center space-x-1.5">
                        <Package className="w-4 h-4 text-blue-600" />
                        <span>Receipt Items & Quantities</span>
                      </h4>
                      <p className="text-[11px] text-slate-500">
                        Manage item names and individual carton quantities for this receipt.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleAddEditItem}
                      className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white transition shadow-sm"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>+ Add Item</span>
                    </button>
                  </div>

                  <div className="space-y-2.5">
                    {editItems.map((it, idx) => (
                      <div
                        key={it.id}
                        className="bg-white p-3 rounded-xl border border-slate-200 grid grid-cols-12 gap-2 items-end shadow-2xs"
                      >
                        <div className="col-span-12 sm:col-span-5">
                          <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                            Item {idx + 1} Name / Description *
                          </label>
                          <input
                            type="text"
                            required
                            placeholder="e.g. 塑料玩具 / Plastic Toys / Bags"
                            value={it.itemName}
                            onChange={(e) => handleUpdateEditItem(it.id, 'itemName', e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 focus:ring-2 focus:ring-blue-500 text-slate-900 font-semibold"
                          />
                        </div>
                        <div className="col-span-6 sm:col-span-3">
                          <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                            Quantity (CTN) *
                          </label>
                          <input
                            type="number"
                            min="1"
                            required
                            placeholder="e.g. 50"
                            value={it.quantity}
                            onChange={(e) =>
                              handleUpdateEditItem(
                                it.id,
                                'quantity',
                                e.target.value === '' ? '' : parseInt(e.target.value, 10)
                              )
                            }
                            className="w-full px-2.5 py-1.5 text-xs font-bold rounded-lg border border-slate-200 focus:ring-2 focus:ring-blue-500 text-slate-900"
                          />
                        </div>
                        <div className="col-span-5 sm:col-span-3">
                          <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                            Packaging
                          </label>
                          <select
                            value={it.packaging}
                            onChange={(e) => handleUpdateEditItem(it.id, 'packaging', e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 focus:ring-2 focus:ring-blue-500 text-slate-900"
                          >
                            <option value="Carton">Carton (箱)</option>
                            <option value="Wooden Box">Wooden Box (木箱)</option>
                            <option value="Pallet">Pallet (托盘)</option>
                            <option value="Bag">Bag (袋)</option>
                            <option value="Roll">Roll (卷)</option>
                            <option value="Bundle">Bundle (捆)</option>
                            <option value="Drum">Drum (桶)</option>
                          </select>
                        </div>
                        <div className="col-span-1 flex justify-center pb-1">
                          {editItems.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveEditItem(it.id)}
                              title="Remove item"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Summary Total of Items */}
                  <div className="flex justify-between items-center bg-blue-50/80 px-3.5 py-2 rounded-xl border border-blue-200 text-xs">
                    <span className="text-blue-900 font-semibold">
                      Total Calculated Inward Quantity:
                    </span>
                    <span className="font-mono font-black text-blue-800 text-sm">
                      {editItemsTotalQty} CTN ({editItems.length} {editItems.length === 1 ? 'item' : 'items'})
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">
                    Total Inward Quantity (CTN)
                  </label>
                  <input
                    type="number"
                    value={editItemsTotalQty > 0 ? editItemsTotalQty : editQuantity}
                    onChange={(e) => setEditQuantity(e.target.value === '' ? '' : parseInt(e.target.value, 10))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-slate-900 font-bold focus:ring-2 focus:ring-blue-500"
                  />
                  {editItemsTotalQty > 0 && (
                    <span className="text-[10px] text-blue-700 font-bold mt-0.5 block">
                      Auto-synced from {editItems.length} items above
                    </span>
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">Packaging</label>
                  <input
                    type="text"
                    value={editPackaging}
                    onChange={(e) => setEditPackaging(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-slate-900 font-medium focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">
                    Commodity / Item Description (Supports Chinese)
                  </label>
                  <input
                    type="text"
                    value={editCommodity}
                    onChange={(e) => setEditCommodity(e.target.value)}
                    placeholder="Enter commodity description..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-slate-900 font-medium focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">★ Main Mark</label>
                  <input
                    type="text"
                    value={editMainMark}
                    onChange={(e) => setEditMainMark(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-slate-900 font-mono font-semibold focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">◆ Sub Mark</label>
                  <input
                    type="text"
                    value={editSubMark}
                    onChange={(e) => setEditSubMark(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-slate-900 font-mono font-semibold focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">Gross Weight</label>
                  <input
                    type="text"
                    value={editWeight}
                    onChange={(e) => setEditWeight(e.target.value)}
                    placeholder="e.g. 520 KG"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-slate-900 focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">Volume (CBM)</label>
                  <input
                    type="text"
                    value={editVolume}
                    onChange={(e) => setEditVolume(e.target.value)}
                    placeholder="e.g. 2.45"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-slate-900 focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">Notes / Warehouse Remarks</label>
                  <textarea
                    rows={2}
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                    placeholder="Optional remarks..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-slate-900 focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              {/* Footer */}
              <div className="pt-4 border-t border-slate-200 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => {
                    setIsSingleEditOpen(false);
                    setEditingReceiptItem(null);
                  }}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={actionLoading || !!singleEditReceiptDuplicate}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center space-x-1.5 disabled:opacity-50"
                >
                  {actionLoading ? (
                    <span>Saving Changes...</span>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Save Changes</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create New Warehouse Modal */}
      {isAddWarehouseModalOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden animate-fadeIn">
            <div className="p-5 bg-gradient-to-r from-slate-900 to-slate-800 text-white flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <div className="w-8 h-8 rounded-xl bg-red-600/30 border border-red-500/40 flex items-center justify-center">
                  <Warehouse className="w-4 h-4 text-red-400" />
                </div>
                <div>
                  <h3 className="text-sm font-black">Register New China Warehouse</h3>
                  <p className="text-[11px] text-slate-400">Add an operational receiving facility on the fly</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAddWarehouseModalOpen(false)}
                className="text-slate-400 hover:text-white transition p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateWarehouse} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                  Warehouse Name*
                </label>
                <input
                  type="text"
                  value={newWarehouseName}
                  onChange={(e) => setNewWarehouseName(e.target.value)}
                  placeholder="e.g. Qingdao Warehouse or Shantou Logistics Hub"
                  required
                  className="w-full px-3 py-2 text-sm font-semibold rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-red-500"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  Must be unique. Will automatically appear across all receiving and planning menus.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                    City / Province
                  </label>
                  <input
                    type="text"
                    value={newWarehouseCity}
                    onChange={(e) => setNewWarehouseCity(e.target.value)}
                    placeholder="e.g. Qingdao, Shandong"
                    className="w-full px-3 py-2 text-xs font-medium rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-red-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                    Warehouse Code
                  </label>
                  <input
                    type="text"
                    value={newWarehouseCode}
                    onChange={(e) => setNewWarehouseCode(e.target.value.toUpperCase())}
                    placeholder="e.g. QD-01"
                    className="w-full px-3 py-2 font-mono text-xs font-bold uppercase rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-red-500"
                  />
                </div>
              </div>

              <div className="pt-4 border-t border-slate-100 flex items-center justify-end space-x-3">
                <button
                  type="button"
                  onClick={() => setIsAddWarehouseModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isCreatingWarehouse || !newWarehouseName.trim()}
                  className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center space-x-1.5 disabled:opacity-50"
                >
                  {isCreatingWarehouse ? (
                    <span>Registering...</span>
                  ) : (
                    <>
                      <Plus className="w-4 h-4" />
                      <span>Create Warehouse</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit China Warehouse Modal */}
      {isEditWarehouseOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden animate-fadeIn">
            <div className="p-5 bg-gradient-to-r from-blue-900 to-indigo-900 text-white flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <div className="w-8 h-8 rounded-xl bg-blue-600/30 border border-blue-500/40 flex items-center justify-center">
                  <Pencil className="w-4 h-4 text-blue-300" />
                </div>
                <div>
                  <h3 className="text-sm font-black">Edit China Warehouse</h3>
                  <p className="text-[11px] text-blue-200">Rename warehouse and update facility details</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsEditWarehouseOpen(false)}
                className="text-white/80 hover:text-white transition p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Mode Switcher Tabs */}
            <div className="flex border-b border-slate-200 bg-slate-50 p-1.5 gap-1.5">
              <button
                type="button"
                onClick={() => setEditWarehouseMode('rename')}
                className={`flex-1 py-2 text-xs font-bold rounded-xl transition ${
                  editWarehouseMode === 'rename'
                    ? 'bg-white text-blue-700 shadow-sm border border-slate-200'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                Rename Warehouse
              </button>
              <button
                type="button"
                onClick={() => setEditWarehouseMode('merge')}
                className={`flex-1 py-2 text-xs font-bold rounded-xl transition ${
                  editWarehouseMode === 'merge'
                    ? 'bg-white text-indigo-700 shadow-sm border border-slate-200'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                Merge into Existing Warehouse
              </button>
            </div>

            <form onSubmit={handleEditWarehouseSubmit} className="p-6 space-y-4">
              {editWarehouseMode === 'rename' ? (
                <>
                  <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-900 leading-relaxed">
                    ℹ️ <strong>Database Synchronization:</strong> Renaming this warehouse will automatically update all receipts, container plans, and shipments currently mapped to <span className="font-bold">{editWarehouseOldName}</span> database-wide.
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                      Warehouse Name *
                    </label>
                    <input
                      type="text"
                      value={editWarehouseNewName}
                      onChange={(e) => setEditWarehouseNewName(e.target.value)}
                      placeholder="e.g. Qingdao Logistics Hub"
                      required
                      className="w-full px-3 py-2 text-sm font-bold rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                        City / Province
                      </label>
                      <input
                        type="text"
                        value={editWarehouseCity}
                        onChange={(e) => setEditWarehouseCity(e.target.value)}
                        placeholder="e.g. Qingdao, Shandong"
                        className="w-full px-3 py-2 text-xs font-medium rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                        Warehouse Code
                      </label>
                      <input
                        type="text"
                        value={editWarehouseCode}
                        onChange={(e) => setEditWarehouseCode(e.target.value.toUpperCase())}
                        placeholder="e.g. QD-01"
                        className="w-full px-3 py-2 font-mono text-xs font-bold uppercase rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="p-3 bg-indigo-50 border border-indigo-200 rounded-xl text-xs text-indigo-900 leading-relaxed">
                    🔀 <strong>Merge / Reassign Warehouse:</strong> Move all receipts, container plans, and cargo shipments from <span className="font-bold">{editWarehouseOldName}</span> into an existing China warehouse. Once migrated, <span className="font-bold">{editWarehouseOldName}</span> will be deleted automatically.
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                      Select Existing Warehouse to Merge Into *
                    </label>
                    <select
                      value={editWarehouseTargetMerge}
                      onChange={(e) => setEditWarehouseTargetMerge(e.target.value)}
                      required
                      className="w-full px-3 py-2 text-sm font-bold rounded-xl border border-slate-300 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="" disabled>-- Select Existing Destination Warehouse --</option>
                      {availableWarehouses
                        .filter((w) => w !== 'ALL' && w.toLowerCase() !== editWarehouseOldName.toLowerCase())
                        .map((w) => (
                          <option key={w} value={w}>
                            {w}
                          </option>
                        ))}
                    </select>
                    <p className="text-[10px] text-slate-500 mt-1">
                      All receipts, container plans, and cargo items will be transferred to this warehouse.
                    </p>
                  </div>
                </>
              )}

              <div className="pt-4 border-t border-slate-100 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => handleDeleteWarehouse(editWarehouseOldName)}
                  disabled={isSubmittingEditWarehouse}
                  className="px-3 py-2 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold rounded-xl border border-red-200 transition flex items-center space-x-1.5"
                  title={`Delete warehouse '${editWarehouseOldName}' (strict validation applies)`}
                >
                  <Trash2 className="w-3.5 h-3.5 text-red-600" />
                  <span>Delete Warehouse</span>
                </button>
                <div className="flex items-center space-x-3">
                  <button
                    type="button"
                    onClick={() => setIsEditWarehouseOpen(false)}
                    className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={
                      isSubmittingEditWarehouse ||
                      (editWarehouseMode === 'rename' ? !editWarehouseNewName.trim() : !editWarehouseTargetMerge.trim())
                    }
                    className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl shadow-md transition disabled:opacity-50 flex items-center space-x-1.5"
                  >
                    {isSubmittingEditWarehouse ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        <span>Processing...</span>
                      </>
                    ) : (
                      <span>{editWarehouseMode === 'merge' ? 'Merge All Data' : 'Save Changes'}</span>
                    )}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL: QUICK ADJUST GODOWN STOCK (ADD OR LESS PIECES / KG / CBM) ── */}
      {addStockReceipt && (() => {
        const dQty = addStockQuantityInput.trim() !== '' ? parseInt(addStockQuantityInput.trim(), 10) : 0;
        const dWt = addStockWeightInput.trim() !== '' ? parseFloat(addStockWeightInput.trim()) : 0;
        const dVol = addStockVolumeInput.trim() !== '' ? parseFloat(addStockVolumeInput.trim()) : 0;

        const curQty = addStockReceipt.quantity || 0;
        const curLoaded = addStockReceipt.loadedQuantity || 0;
        const curAvail = addStockReceipt.remainingQuantity !== undefined ? addStockReceipt.remainingQuantity : (curQty - curLoaded);
        const newTotalQty = !isNaN(dQty) ? curQty + dQty : curQty;
        const newAvail = !isNaN(dQty) ? curAvail + dQty : curAvail;

        const curWt = parseFloat(String(addStockReceipt.weight || 0)) || 0;
        const newWt = !isNaN(dWt) ? Math.round((curWt + dWt) * 1000) / 1000 : curWt;

        const curVol = parseFloat(String(addStockReceipt.volume || 0)) || 0;
        const newVol = !isNaN(dVol) ? Math.round((curVol + dVol) * 1000) / 1000 : curVol;

        const hasChange = (!isNaN(dQty) && dQty !== 0) || (!isNaN(dWt) && dWt !== 0) || (!isNaN(dVol) && dVol !== 0);
        const isQtyBelowLoaded = !isNaN(dQty) && dQty < 0 && newTotalQty < curLoaded;
        const isQtyNegative = !isNaN(dQty) && newTotalQty < 0;
        const isWtNegative = !isNaN(dWt) && newWt < 0;
        const isVolNegative = !isNaN(dVol) && newVol < 0;
        const hasError = isQtyBelowLoaded || isQtyNegative || isWtNegative || isVolNegative;

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-fadeIn">
            <div className="bg-white rounded-3xl shadow-2xl max-w-lg w-full overflow-hidden border border-slate-200">
              <div className="p-5 bg-gradient-to-r from-slate-900 via-indigo-950 to-blue-900 text-white flex items-center justify-between">
                <div className="flex items-center space-x-3">
                  <div className="p-2 bg-white/10 rounded-xl text-white">
                    <Package className="w-5 h-5 text-indigo-300" />
                  </div>
                  <div>
                    <h3 className="text-base font-black tracking-tight text-white">
                      Adjust Warehouse Stock
                    </h3>
                    <span className="text-xs text-indigo-200 font-medium">
                      Receipt #{addStockReceipt.receipt} &bull; Warehouse: {addStockReceipt.warehouse}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAddStockReceipt(null)}
                  className="text-white/70 hover:text-white transition p-1"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 space-y-4">
                {/* Receipt Summary Card */}
                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2 text-xs">
                  <div className="flex justify-between items-center text-slate-600">
                    <span>Currently Recorded Total:</span>
                    <span className="font-bold text-slate-900 font-mono text-sm">{addStockReceipt.quantity} CTN</span>
                  </div>
                  <div className="flex justify-between items-center text-slate-600">
                    <span>Current Weight &amp; Volume:</span>
                    <span className="font-bold text-slate-800 font-mono">
                      {addStockReceipt.weight ? `${addStockReceipt.weight} KG` : 'N/A'} &bull; {addStockReceipt.volume ? `${addStockReceipt.volume} CBM` : 'N/A'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center text-slate-600">
                    <span>Loaded / Delivered in Containers:</span>
                    <span className="font-bold text-blue-700 font-mono">{addStockReceipt.loadedQuantity || 0} CTN</span>
                  </div>
                  <div className="flex justify-between items-center text-slate-600">
                    <span>Current Available in Warehouse:</span>
                    <span className="font-bold text-emerald-700 font-mono">
                      {curAvail} CTN
                    </span>
                  </div>
                  {addStockReceipt.commodity && (
                    <div className="flex justify-between items-center text-slate-500 pt-1 border-t border-slate-200">
                      <span>Commodity:</span>
                      <span className="font-medium text-slate-800 truncate max-w-[220px]">{addStockReceipt.commodity}</span>
                    </div>
                  )}
                </div>

                {/* Instructions banner */}
                <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-900 flex items-start space-x-2">
                  <span className="text-sm">💡</span>
                  <div className="space-y-0.5">
                    <p className="font-bold">Add (+) or Less (-) Stock in CTN, KG, CBM</p>
                    <p className="text-[11px] text-blue-800">
                      Enter positive numbers to <strong>increase</strong> stock (e.g. <code className="bg-blue-100 px-1 rounded font-bold">2</code>, <code className="bg-blue-100 px-1 rounded font-bold">10</code>, <code className="bg-blue-100 px-1 rounded font-bold">0.5</code>) or negative numbers to <strong>reduce</strong> stock (e.g. <code className="bg-blue-100 px-1 rounded font-bold">-2</code>, <code className="bg-blue-100 px-1 rounded font-bold">-10</code>, <code className="bg-blue-100 px-1 rounded font-bold">-0.5</code>).
                    </p>
                  </div>
                </div>

                {/* Adjustment Inputs: CTN, KG, CBM */}
                <div className="space-y-3">
                  {/* Cartons Adjustment */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold uppercase tracking-wider text-slate-700">
                        Cartons Adjustment (CTN)
                      </label>
                      <span className="text-indigo-600 font-bold text-[11px]">Type 2 to Add, -2 to Reduce</span>
                    </div>
                    <div className="relative">
                      <input
                        type="text"
                        placeholder="e.g. 2 to add or -2 to reduce"
                        value={addStockQuantityInput}
                        onChange={(e) => setAddStockQuantityInput(e.target.value)}
                        className="w-full px-3.5 py-2.5 text-sm font-mono font-bold rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-xs"
                        autoFocus
                      />
                      <span className="absolute right-3.5 top-3 text-xs font-bold text-slate-400">CTN</span>
                    </div>

                    {/* Quick Preset Buttons for Cartons */}
                    <div className="flex items-center space-x-1.5 pt-0.5">
                      <span className="text-[10px] text-slate-400 font-semibold uppercase">Quick:</span>
                      {[
                        { label: '+1', val: '1' },
                        { label: '+2', val: '2' },
                        { label: '+5', val: '5' },
                        { label: '+10', val: '10' },
                        { label: '-1', val: '-1' },
                        { label: '-2', val: '-2' },
                        { label: '-5', val: '-5' },
                      ].map((btn) => (
                        <button
                          key={btn.label}
                          type="button"
                          onClick={() => setAddStockQuantityInput(btn.val)}
                          className={`px-2 py-0.5 rounded text-[11px] font-mono font-bold border transition ${
                            btn.val.startsWith('-')
                              ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                              : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                          }`}
                        >
                          {btn.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Weight & Volume Adjustments */}
                  <div className="grid grid-cols-2 gap-3">
                    {/* Weight (KG) */}
                    <div className="space-y-1.5">
                      <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center justify-between">
                        <span>Weight (KG)</span>
                        <span className="text-slate-400 text-[10px]">e.g. 15 or -10</span>
                      </label>
                      <div className="relative">
                        <input
                          type="text"
                          placeholder="e.g. 25 or -10"
                          value={addStockWeightInput}
                          onChange={(e) => setAddStockWeightInput(e.target.value)}
                          className="w-full px-3 py-2 text-xs font-mono font-bold rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-xs"
                        />
                        <span className="absolute right-3 top-2.5 text-[11px] font-bold text-slate-400">KG</span>
                      </div>
                    </div>

                    {/* Volume (CBM) */}
                    <div className="space-y-1.5">
                      <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center justify-between">
                        <span>Volume (CBM)</span>
                        <span className="text-slate-400 text-[10px]">e.g. 0.5 or -0.2</span>
                      </label>
                      <div className="relative">
                        <input
                          type="text"
                          placeholder="e.g. 0.5 or -0.2"
                          value={addStockVolumeInput}
                          onChange={(e) => setAddStockVolumeInput(e.target.value)}
                          className="w-full px-3 py-2 text-xs font-mono font-bold rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-xs"
                        />
                        <span className="absolute right-3 top-2.5 text-[11px] font-bold text-slate-400">CBM</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Real-time Calculation Preview */}
                {hasChange && (
                  hasError ? (
                    <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-2xl text-xs space-y-1 text-rose-900 animate-fadeIn">
                      <div className="font-bold flex items-center space-x-1.5 text-rose-700">
                        <span>⚠️ Adjustment Error</span>
                      </div>
                      {isQtyBelowLoaded && (
                        <p>
                          Cannot reduce below already loaded/delivered quantity ({curLoaded} CTN). Max reduction possible is {curAvail} CTN.
                        </p>
                      )}
                      {isQtyNegative && <p>Total quantity cannot be negative.</p>}
                      {isWtNegative && <p>Total weight cannot be negative (Current: {curWt} KG).</p>}
                      {isVolNegative && <p>Total volume cannot be negative (Current: {curVol} CBM).</p>}
                    </div>
                  ) : (
                    <div className="p-3.5 bg-indigo-50 border border-indigo-200 rounded-2xl text-xs space-y-1.5 text-indigo-950 animate-fadeIn">
                      <div className="flex justify-between items-center font-bold">
                        <span>New Total Quantity:</span>
                        <span className="font-mono text-sm text-indigo-900">
                          {curQty} &rarr; <span className="underline">{newTotalQty} CTN</span>{' '}
                          <span className={`text-xs ${dQty > 0 ? 'text-emerald-700' : dQty < 0 ? 'text-rose-600' : 'text-slate-500'}`}>
                            ({dQty > 0 ? `+${dQty}` : dQty} CTN)
                          </span>
                        </span>
                      </div>
                      <div className="flex justify-between items-center font-bold text-emerald-800">
                        <span>New Warehouse Available Stock:</span>
                        <span className="font-mono text-sm">
                          {curAvail} &rarr; <span className="underline">{newAvail} CTN</span>
                        </span>
                      </div>
                      {dWt !== 0 && (
                        <div className="flex justify-between items-center font-semibold text-blue-900">
                          <span>New Total Weight:</span>
                          <span className="font-mono">
                            {curWt} &rarr; {newWt} KG{' '}
                            <span className={`text-[11px] ${dWt > 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                              ({dWt > 0 ? `+${dWt}` : dWt} KG)
                            </span>
                          </span>
                        </div>
                      )}
                      {dVol !== 0 && (
                        <div className="flex justify-between items-center font-semibold text-violet-900">
                          <span>New Total Volume:</span>
                          <span className="font-mono">
                            {curVol} &rarr; {newVol} CBM{' '}
                            <span className={`text-[11px] ${dVol > 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                              ({dVol > 0 ? `+${dVol}` : dVol} CBM)
                            </span>
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between text-slate-500 text-[11px] pt-1 border-t border-indigo-200">
                        <span>Status will update to:</span>
                        <span className="font-semibold text-indigo-800">
                          {newAvail > 0
                            ? curLoaded > 0
                              ? 'Partially Delivered (Ready to Load)'
                              : 'Received in Warehouse'
                            : curLoaded > 0
                            ? 'Delivered / Fully Loaded'
                            : 'Out of Stock'}
                        </span>
                      </div>
                    </div>
                  )
                )}

                {/* Action Buttons */}
                <div className="pt-3 border-t border-slate-100 flex items-center justify-end space-x-2">
                  <button
                    type="button"
                    onClick={() => setAddStockReceipt(null)}
                    disabled={isSubmittingAddStock}
                    className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmAddStock}
                    disabled={isSubmittingAddStock || !hasChange || hasError}
                    className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center space-x-1.5 disabled:opacity-50"
                  >
                    {isSubmittingAddStock ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        <span>Updating Stock...</span>
                      </>
                    ) : (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Confirm &amp; Update Stock</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── MODAL: MANUAL GOODS RECEIVED IN WAREHOUSE (DIRECT ENTRY, NO EXCEL) ── */}
      {isReceiveModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-fadeIn">
          <div className="bg-white rounded-3xl shadow-2xl max-w-2xl w-full overflow-hidden border border-slate-200">
            <div className="p-6 bg-gradient-to-r from-emerald-700 to-teal-800 text-white flex items-center justify-between">
              <div className="flex items-center space-x-3">
                <div className="p-2.5 bg-white/20 rounded-xl text-white">
                  <Package className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-black tracking-tight text-white">
                    Manual Goods Received Entry
                  </h3>
                  <span className="text-xs text-emerald-100 font-medium">
                    Direct warehouse stock entry (No Excel file upload required)
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsReceiveModalOpen(false)}
                className="text-white/80 hover:text-white p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleReceiveGoodsSubmit} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Receipt Number */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Receipt # / Inward Bill *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. RCP-2026-001 or YIWU-8821"
                    value={receiveReceipt}
                    onChange={(e) => setReceiveReceipt(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono font-bold rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-slate-50 focus:bg-white text-slate-900"
                  />
                  {receiveReceiptDuplicate && (
                    <div className="mt-1.5 p-2 bg-red-50 border border-red-200 rounded-xl flex items-start space-x-1.5 text-red-700 text-xs">
                      <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold">Duplicate Receipt Error:</span> Receipt #{receiveReceipt.trim()} already exists in {receiveWarehouse}. Every warehouse must have strictly unique receipt numbers.
                      </div>
                    </div>
                  )}
                </div>

                {/* Warehouse */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center space-x-1">
                      <span>Origin China Warehouse</span>
                      <span className="text-red-600 font-bold text-[10px]">* Mandatory</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setWarehouseModalContext('receive');
                        setIsAddWarehouseModalOpen(true);
                      }}
                      className="text-[11px] font-bold text-emerald-700 hover:text-emerald-800 flex items-center space-x-0.5"
                    >
                      <Plus className="w-3 h-3" />
                      <span>+ New Warehouse</span>
                    </button>
                  </div>
                  <select
                    value={receiveWarehouse}
                    onChange={(e) => setReceiveWarehouse(e.target.value)}
                    required
                    className="w-full px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-slate-50 focus:bg-white text-slate-900"
                  >
                    {availableWarehouses.filter((w) => w !== 'ALL').length === 0 ? (
                      <option value="" disabled>
                        No warehouses created yet — Click '+ New Warehouse' above
                      </option>
                    ) : (
                      <>
                        <option value="" disabled>
                          -- Select China Warehouse --
                        </option>
                        {availableWarehouses
                          .filter((w) => w !== 'ALL')
                          .map((w) => (
                            <option key={w} value={w}>
                              {w}
                            </option>
                          ))}
                      </>
                    )}
                  </select>
                </div>

                {availableWarehouses.filter((w) => w !== 'ALL').length === 0 && (
                  <div className="p-3 bg-amber-50 border border-amber-300 rounded-2xl flex items-start space-x-2 text-amber-900 text-xs md:col-span-2">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <span className="font-bold">No Warehouse Found:</span> You cannot enter received goods until at least one China warehouse is created.
                      <button
                        type="button"
                        onClick={() => {
                          setWarehouseModalContext('receive');
                          setIsAddWarehouseModalOpen(true);
                        }}
                        className="block mt-1 font-bold text-emerald-800 underline"
                      >
                        Click here to create a China warehouse now
                      </button>
                    </div>
                  </div>
                )}

                {/* Shipper / Party */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Party / Shipper / Supplier
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Yiwu Trade Co. or General Shipper"
                    value={receiveParty}
                    onChange={(e) => setReceiveParty(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-slate-50 focus:bg-white text-slate-900"
                  />
                </div>

                {/* Warehouse Entry Number */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Warehouse Entry Record #
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. ENT-0091"
                    value={receiveWarehouseEntry}
                    onChange={(e) => setReceiveWarehouseEntry(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-slate-50 focus:bg-white text-slate-900"
                  />
                </div>

                {/* Received Date */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Date Received *
                  </label>
                  <input
                    type="date"
                    required
                    value={receiveDate}
                    onChange={(e) => setReceiveDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-slate-50 focus:bg-white text-slate-900"
                  />
                </div>

                {/* Multi-Item Line Items Section */}
                <div className="md:col-span-2 bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-xs font-black text-slate-800 uppercase tracking-wider flex items-center space-x-1.5">
                        <Package className="w-4 h-4 text-emerald-600" />
                        <span>Receipt Items & Quantities</span>
                      </h4>
                      <p className="text-[11px] text-slate-500">
                        Add one or multiple item names with their individual quantities for this receipt.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleAddReceiveItem}
                      className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition shadow-sm"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>+ Add Item</span>
                    </button>
                  </div>

                  <div className="space-y-2.5">
                    {receiveItems.map((it, idx) => (
                      <div
                        key={it.id}
                        className="bg-white p-3 rounded-xl border border-slate-200 grid grid-cols-12 gap-2 items-end shadow-2xs"
                      >
                        <div className="col-span-12 sm:col-span-5">
                          <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                            Item {idx + 1} Name / Description *
                          </label>
                          <input
                            type="text"
                            required
                            placeholder="e.g. 塑料玩具 / Plastic Toys / Bags"
                            value={it.itemName}
                            onChange={(e) => handleUpdateReceiveItem(it.id, 'itemName', e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 focus:ring-2 focus:ring-emerald-500 text-slate-900 font-semibold"
                          />
                        </div>
                        <div className="col-span-6 sm:col-span-3">
                          <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                            Quantity (CTN) *
                          </label>
                          <input
                            type="number"
                            min="1"
                            required
                            placeholder="e.g. 50"
                            value={it.quantity}
                            onChange={(e) =>
                              handleUpdateReceiveItem(
                                it.id,
                                'quantity',
                                e.target.value === '' ? '' : parseInt(e.target.value, 10)
                              )
                            }
                            className="w-full px-2.5 py-1.5 text-xs font-bold rounded-lg border border-slate-200 focus:ring-2 focus:ring-emerald-500 text-slate-900"
                          />
                        </div>
                        <div className="col-span-5 sm:col-span-3">
                          <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                            Packaging
                          </label>
                          <select
                            value={it.packaging}
                            onChange={(e) => handleUpdateReceiveItem(it.id, 'packaging', e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 focus:ring-2 focus:ring-emerald-500 text-slate-900"
                          >
                            <option value="Carton">Carton (箱)</option>
                            <option value="Wooden Box">Wooden Box (木箱)</option>
                            <option value="Pallet">Pallet (托盘)</option>
                            <option value="Bag">Bag (袋)</option>
                            <option value="Roll">Roll (卷)</option>
                            <option value="Bundle">Bundle (捆)</option>
                            <option value="Drum">Drum (桶)</option>
                          </select>
                        </div>
                        <div className="col-span-1 flex justify-center pb-1">
                          {receiveItems.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveReceiveItem(it.id)}
                              title="Remove item"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Summary Total of Items */}
                  <div className="flex justify-between items-center bg-emerald-50/80 px-3.5 py-2 rounded-xl border border-emerald-200 text-xs">
                    <span className="text-emerald-900 font-semibold">
                      Total Calculated Inward Quantity:
                    </span>
                    <span className="font-mono font-black text-emerald-800 text-sm">
                      {receiveItemsTotalQty} CTN ({receiveItems.length} {receiveItems.length === 1 ? 'item' : 'items'})
                    </span>
                  </div>
                </div>

                {/* Total Quantity */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Total Quantity (Cartons / Packages) *
                  </label>
                  <input
                    type="number"
                    min="1"
                    required
                    placeholder="e.g. 50"
                    value={receiveItemsTotalQty > 0 ? receiveItemsTotalQty : receiveQuantity}
                    onChange={(e) => setReceiveQuantity(e.target.value === '' ? '' : parseInt(e.target.value, 10))}
                    className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-slate-50 focus:bg-white text-slate-900"
                  />
                  {receiveItemsTotalQty > 0 && (
                    <span className="text-[10px] text-emerald-700 font-bold mt-0.5 block">
                      Auto-synced from {receiveItems.length} items above
                    </span>
                  )}
                </div>

                {/* Packaging Type */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Packaging Type
                  </label>
                  <select
                    value={receivePackaging}
                    onChange={(e) => setReceivePackaging(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-slate-50 focus:bg-white text-slate-900"
                  >
                    <option value="Carton">Carton (箱)</option>
                    <option value="Wooden Box">Wooden Box (木箱)</option>
                    <option value="Pallet">Pallet (托盘)</option>
                    <option value="Bag">Bag (袋)</option>
                    <option value="Roll">Roll (卷)</option>
                    <option value="Bundle">Bundle (捆)</option>
                    <option value="Drum">Drum (桶)</option>
                  </select>
                </div>

                {/* Gross Weight */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Gross Weight
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. 450 KG"
                    value={receiveWeight}
                    onChange={(e) => setReceiveWeight(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-slate-50 focus:bg-white text-slate-900"
                  />
                </div>

                {/* Volume (CBM) */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Total Volume (CBM)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. 2.45 CBM"
                    value={receiveVolume}
                    onChange={(e) => setReceiveVolume(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-slate-50 focus:bg-white text-slate-900"
                  />
                </div>

                {/* Commodity Description */}
                <div className="md:col-span-2">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Commodity Description (Supports Chinese / Auto-Translate)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. 塑料玩具 / Plastic Toys / Hardware"
                    value={receiveCommodity}
                    onChange={(e) => setReceiveCommodity(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-slate-50 focus:bg-white text-slate-900"
                  />
                  {liveTranslation.english && liveTranslation.english !== receiveCommodity && (
                    <p className="text-[11px] text-emerald-700 font-semibold mt-1">
                      Translation preview: {liveTranslation.english} {liveTranslation.chinese ? `(${liveTranslation.chinese})` : ''}
                    </p>
                  )}
                </div>

                {/* Main Marka */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    ★ Main Marka
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. USI/MUM"
                    value={receiveMainMark}
                    onChange={(e) => setReceiveMainMark(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-slate-50 focus:bg-white text-slate-900"
                  />
                </div>

                {/* Sub Marka */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    ◆ Sub Marka
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. 01/50"
                    value={receiveSubMark}
                    onChange={(e) => setReceiveSubMark(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-slate-50 focus:bg-white text-slate-900"
                  />
                </div>

                {/* Notes / Remarks */}
                <div className="md:col-span-2">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Warehouse Remarks / Notes
                  </label>
                  <textarea
                    rows={2}
                    placeholder="Optional handling notes, batch numbers, or supplier contacts..."
                    value={receiveNotes}
                    onChange={(e) => setReceiveNotes(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-slate-50 focus:bg-white text-slate-900"
                  />
                </div>

                {/* Direct Container / Loading Plan Allocation */}
                <div className="md:col-span-2 p-4 bg-emerald-50/60 border border-emerald-200 rounded-2xl space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="flex items-center space-x-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={receiveAssignToPlan}
                        onChange={(e) => setReceiveAssignToPlan(e.target.checked)}
                        className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer accent-emerald-600"
                      />
                      <span className="text-xs font-bold text-slate-900">
                        Directly Load into Container / Loading Plan
                      </span>
                    </label>
                    {receiveAssignToPlan && (
                      <span className="text-[10px] font-black uppercase px-2.5 py-0.5 rounded-full bg-emerald-600 text-white shadow-sm">
                        Internal Container Mandatory
                      </span>
                    )}
                  </div>

                  {receiveAssignToPlan && (
                    <div className="pt-2 border-t border-emerald-200/60 animate-fadeIn space-y-1.5">
                      <label className="block text-xs font-bold uppercase tracking-wider text-emerald-950 flex items-center justify-between">
                        <span>Loading Plan Number (Internal Container Number)</span>
                        <span className="text-red-600 font-bold text-[10px]">* Mandatory</span>
                      </label>
                      <input
                        type="text"
                        list="manual-plans-list"
                        required={receiveAssignToPlan}
                        placeholder="Select or type internal plan (e.g. USI-01, PLAN-01)"
                        value={receiveLoadingPlan}
                        onChange={(e) => setReceiveLoadingPlan(e.target.value.toUpperCase())}
                        className="w-full px-3 py-2 text-xs font-mono font-bold uppercase rounded-xl border border-emerald-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                      <datalist id="manual-plans-list">
                        {loadingPlans.map((p) => (
                          <option key={p.container} value={p.container}>
                            {p.container} {p.containerNumber ? `(${p.containerNumber})` : ''} - {p.warehouse || 'China Warehouse'}
                          </option>
                        ))}
                      </datalist>
                      <p className="text-[11px] text-emerald-800">
                        Mandatory rule: Providing the Internal Container Number is mandatory when allocating directly to a loading plan.
                      </p>
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-4 border-t border-slate-200 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => {
                    setIsReceiveModalOpen(false);
                    setReceiveAssignToPlan(false);
                    setReceiveLoadingPlan('');
                  }}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    isReceivingGoods ||
                    availableWarehouses.filter((w) => w !== 'ALL').length === 0 ||
                    !receiveWarehouse.trim() ||
                    receiveWarehouse === 'ALL' ||
                    !!receiveReceiptDuplicate ||
                    !receiveReceipt.trim() ||
                    (receiveAssignToPlan && !receiveLoadingPlan.trim())
                  }
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center space-x-1.5 disabled:opacity-50"
                >
                  {isReceivingGoods ? (
                    <span>Saving Inward Goods...</span>
                  ) : (
                    <>
                      <Plus className="w-4 h-4" />
                      <span>{receiveAssignToPlan ? 'Record & Load into Plan' : 'Record Inward Stock'}</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL: ALTER / RENAME CONTAINER DATABASE-WIDE ── */}
      {isAlterContainerOpen && containerToAlter && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-fadeIn">
          <div className="bg-white rounded-3xl shadow-2xl max-w-xl w-full overflow-hidden border border-slate-200">
            <div className="p-6 bg-gradient-to-r from-blue-700 to-indigo-800 text-white flex items-center justify-between">
              <div className="flex items-center space-x-3">
                <div className="p-2.5 bg-white/20 rounded-xl text-white">
                  <Pencil className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-black tracking-tight text-white">
                    Alter / Rename Container Database-Wide
                  </h3>
                  <span className="text-xs text-blue-100 font-medium">
                    Propagate alias, carrier, or actual container changes across all collections
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAlterContainerOpen(false)}
                className="text-white/80 hover:text-white p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAlterContainerSubmit} className="p-6 space-y-4">
              <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-900 leading-relaxed">
                ℹ️ <strong>Database Synchronization Rule:</strong> If you rename the container identifier (e.g. from <span className="font-mono font-bold">{containerToAlter.container}</span> to another name) or update the actual carrier container number, the system will automatically update the Container fleet master and <strong>all matching shipment manifest items</strong> in the database.
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Internal Container Alias */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Internal Container Alias *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. USSI-01, USI-02"
                    value={alterContainerAlias}
                    onChange={(e) => setAlterContainerAlias(e.target.value.toUpperCase())}
                    className="w-full px-3 py-2 text-xs font-mono font-bold rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white text-slate-900 uppercase"
                  />
                  <span className="text-[10px] text-slate-400">Originally: {containerToAlter.container}</span>
                </div>

                {/* Actual Carrier Container Number */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Actual Carrier Container No
                  </label>
                  <div className="flex space-x-2">
                    <input
                      type="text"
                      placeholder="e.g. MSCU1234567"
                      value={alterActualNumber}
                      onChange={(e) => setAlterActualNumber(e.target.value.toUpperCase())}
                      className="flex-1 px-3 py-2 text-xs font-mono font-bold rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white text-slate-900 uppercase"
                    />
                    <button
                      type="button"
                      onClick={handleLookupAlterContainer}
                      disabled={isLookingUpAlterApi || !alterActualNumber.trim()}
                      className="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-sm transition disabled:opacity-50 flex items-center space-x-1.5 shrink-0"
                      title="Fetch loading date and live ETA from JSONCargo API"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isLookingUpAlterApi ? 'animate-spin text-white' : ''}`} />
                      <span>{isLookingUpAlterApi ? 'Searching...' : '⚡ Search API'}</span>
                    </button>
                  </div>
                  <span className="text-[10px] text-slate-400">Carrier tracking number (click '⚡ Search API' to prefill loading date & ETA)</span>
                </div>

                {/* Carrier Line */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Shipping Carrier
                  </label>
                  <select
                    value={alterShippingLine}
                    onChange={(e) => setAlterShippingLine(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white text-slate-900"
                  >
                    {dynamicCarriers.map((sc) => (
                      <option key={sc} value={sc}>
                        {sc}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Live Alter API Status Alert Banner */}
                {alterApiLookupStatus && (
                  <div
                    className={`md:col-span-2 p-3 rounded-xl text-xs font-semibold flex items-start space-x-2 animate-fadeIn ${
                      alterApiLookupStatus.type === 'success'
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : 'bg-amber-50 text-amber-800 border border-amber-300'
                    }`}
                  >
                    {alterApiLookupStatus.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    )}
                    <div className="flex-1">
                      <span>{alterApiLookupStatus.message}</span>
                    </div>
                  </div>
                )}

                {/* Warehouse */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                      Loading Warehouse
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setWarehouseModalContext('alter');
                        setIsAddWarehouseModalOpen(true);
                      }}
                      className="text-xs font-bold text-blue-600 hover:text-blue-700 flex items-center space-x-0.5"
                    >
                      <Plus className="w-3 h-3" />
                      <span>+ New</span>
                    </button>
                  </div>
                  <select
                    value={alterWarehouse}
                    onChange={(e) => setAlterWarehouse(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white text-slate-900"
                  >
                    {availableWarehouses.filter((w) => w !== 'ALL').length === 0 ? (
                      <option value="" disabled>
                        No warehouses created yet — Click '+ New' above
                      </option>
                    ) : (
                      availableWarehouses
                        .filter((w) => w !== 'ALL')
                        .map((w) => (
                          <option key={w} value={w}>
                            {w}
                          </option>
                        ))
                    )}
                  </select>
                </div>

                {/* Loading Date */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1 flex items-center justify-between">
                    <span>Loading Date</span>
                    {alterActualNumber.trim() && <span className="text-red-600 font-bold text-[10px]">* Mandatory</span>}
                  </label>
                  <input
                    type="date"
                    required={!!alterActualNumber.trim()}
                    value={alterLoadingDate}
                    onChange={(e) => setAlterLoadingDate(e.target.value)}
                    className={`w-full px-3 py-2 text-xs font-bold rounded-xl border focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-900 ${
                      alterApiLookupStatus && alterApiLookupStatus.type === 'warning'
                        ? 'border-amber-400 ring-2 ring-amber-200 bg-amber-50/20'
                        : 'border-slate-200 bg-slate-50 focus:bg-white'
                    }`}
                  />
                  <p className="text-[10px] text-slate-500 mt-1">
                    {alterApiLookupStatus?.loadingDate
                      ? `✓ Populated from JSON Cargo API: ${alterApiLookupStatus.loadingDate}`
                      : 'If API does not find the container, please enter the Loading Date manually.'}
                  </p>
                </div>

                {/* Destination */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Destination Port
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Nhava Sheva / Mundra, India"
                    value={alterShippedTo}
                    onChange={(e) => setAlterShippedTo(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white text-slate-900"
                  />
                </div>

                {/* Public ETA Delivery Buffer */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1 flex items-center justify-between">
                    <span>Public Delivery Buffer (Days)</span>
                    <span className="text-[10px] text-blue-600 font-semibold">Default: +10 Days</span>
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={alterEtaBufferDays}
                    onChange={(e) => setAlterEtaBufferDays(parseInt(e.target.value, 10) || 0)}
                    className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white text-slate-900"
                  />
                  <p className="text-[10px] text-slate-400 mt-1">
                    Public portal shows Carrier ETA + {alterEtaBufferDays} buffer days.
                  </p>
                </div>
              </div>

              {/* Auto Sync Checkbox */}
              {alterActualNumber.trim() && (
                <div className="pt-2">
                  <label className="flex items-center space-x-2 text-xs font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={alterAutoSync}
                      onChange={(e) => setAlterAutoSync(e.target.checked)}
                      className="w-4 h-4 rounded text-blue-600 accent-blue-600"
                    />
                    <span>Automatically call Carrier API to fetch live ETA & tracking</span>
                  </label>
                </div>
              )}

              <div className="pt-4 border-t border-slate-200 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setIsAlterContainerOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingAlter}
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center space-x-1.5 disabled:opacity-50"
                >
                  {isSubmittingAlter ? (
                    <span>Updating Database...</span>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Update Container Across Database</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL: CONTAINER-WISE CARGO LOADING (CONTAINER-WISE PLANNING ONLY) ── */}
      {isContainerWiseLoadOpen && containerWisePlan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-fadeIn">
          <div className="bg-white rounded-3xl shadow-2xl max-w-xl w-full overflow-hidden border border-slate-200">
            <div className="p-6 bg-gradient-to-r from-emerald-800 to-teal-900 text-white flex items-center justify-between">
              <div className="flex items-center space-x-3">
                <div className="p-2.5 bg-white/20 rounded-xl text-white">
                  <Boxes className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-black tracking-tight text-white font-mono">
                    Load Cargo into {containerWisePlan.container}
                  </h3>
                  <span className="text-xs text-emerald-100 font-medium">
                    Container-Wise Planning: Direct allocation from received China warehouse stock
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsContainerWiseLoadOpen(false)}
                className="text-white/80 hover:text-white p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleContainerWiseLoadSubmit} className="p-6 space-y-4 max-h-[85vh] overflow-y-auto">
              {/* Container Summary Banner */}
              <div className="p-4 bg-gradient-to-r from-emerald-50 via-teal-50 to-emerald-50 border border-emerald-200/80 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-xs shadow-xs">
                <div className="space-y-0.5">
                  <div className="flex items-center space-x-2">
                    <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wide">Target Container:</span>
                    <strong className="text-emerald-950 font-black font-mono text-base">{containerWisePlan.container}</strong>
                    {containerWisePlan.containerNumber && (
                      <span className="text-slate-600 font-mono text-xs">({containerWisePlan.containerNumber})</span>
                    )}
                  </div>
                  <div className="text-[11px] text-emerald-800">
                    Destination: <strong>{containerWisePlan.shippedTo || 'Nhava Sheva / Mundra, India'}</strong>
                  </div>
                </div>
                <div className="flex items-center space-x-3 text-right">
                  <div className="bg-white/80 backdrop-blur px-3 py-1.5 rounded-xl border border-emerald-200 text-center">
                    <span className="text-[10px] text-slate-500 uppercase block font-semibold">Loaded CTN</span>
                    <strong className="text-emerald-900 font-black text-sm">{containerWisePlan.totalQuantity || 0} CTN</strong>
                  </div>
                  <div className="bg-white/80 backdrop-blur px-3 py-1.5 rounded-xl border border-emerald-200 text-center">
                    <span className="text-[10px] text-slate-500 uppercase block font-semibold">Shipments</span>
                    <strong className="text-slate-800 font-black text-sm">{containerWisePlan.shipmentCount || 0} items</strong>
                  </div>
                </div>
                <div className="w-full pt-2 border-t border-emerald-200/60 flex items-center justify-between text-[11px] text-emerald-900">
                  <span className="flex items-center space-x-1">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block animate-pulse"></span>
                    <span className="font-semibold">Multi-Warehouse Loading:</span>
                    <span>Load cargo from multiple origin warehouses into this container</span>
                  </span>
                  <span className="text-slate-500 font-mono">
                    Container Base WH: <strong>{containerWisePlan.warehouse || 'China Warehouse'}</strong>
                  </span>
                </div>
              </div>

              {/* ── STEP 1 & 2: RECEIPT NO. & ORIGIN WAREHOUSE ── */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 bg-slate-50/80 p-4 rounded-2xl border border-slate-200">
                {/* 1. Receipt No. Input */}
                <div className="space-y-1.5 relative">
                  <label className="block text-xs font-black text-slate-800 uppercase tracking-wider flex items-center justify-between">
                    <span className="flex items-center space-x-1.5">
                      <span className="w-5 h-5 rounded-full bg-emerald-600 text-white inline-flex items-center justify-center text-[10px] font-bold">1</span>
                      <span>Receipt No. *</span>
                    </span>
                    <span className="text-[10px] text-slate-500 font-normal">Press Enter → Warehouse</span>
                  </label>
                  <div className="relative">
                    <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                      ref={receiptInputRef}
                      type="text"
                      value={containerWiseReceiptSearch}
                      onChange={(e) => {
                        const val = e.target.value;
                        setContainerWiseReceiptSearch(val);
                        setIsReceiptDropdownOpen(true);
                        if (verifyStatus !== 'idle') {
                          setVerifyStatus('idle');
                          setVerifyMessage('');
                        }
                      }}
                      onFocus={() => setIsReceiptDropdownOpen(true)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          warehouseSelectRef.current?.focus();
                        }
                      }}
                      placeholder="e.g. 261125001 (Type receipt #)"
                      className="w-full pl-9 pr-8 py-2.5 text-xs font-bold rounded-xl border border-slate-300 bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 shadow-xs font-mono"
                      autoFocus
                    />
                    {containerWiseReceiptSearch ? (
                      <button
                        type="button"
                        onClick={() => {
                          setContainerWiseReceiptSearch('');
                          setContainerWiseReceiptId('');
                          setVerifyStatus('idle');
                          setVerifyMessage('');
                          setIsReceiptDropdownOpen(false);
                          receiptInputRef.current?.focus();
                        }}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    ) : null}
                  </div>

                  {/* Suggestion Dropdown */}
                  {isReceiptDropdownOpen && containerWiseReceiptSearch.trim() && (
                    <div className="absolute left-0 right-0 top-full mt-1.5 z-50 bg-white border border-slate-200 rounded-2xl shadow-2xl max-h-52 overflow-y-auto divide-y divide-slate-100 animate-fadeIn">
                      <div className="p-2 bg-slate-50 text-[10px] font-bold text-slate-500 flex justify-between items-center sticky top-0 border-b border-slate-200 z-10">
                        <span>Matching stock receipts ({filteredAvailableReceipts.length})</span>
                        <button
                          type="button"
                          onClick={() => setIsReceiptDropdownOpen(false)}
                          className="text-slate-500 hover:text-slate-800 text-[10px] uppercase font-bold"
                        >
                          Close ✕
                        </button>
                      </div>

                      {filteredAvailableReceipts.length === 0 ? (
                        <div className="p-3 text-center text-xs text-slate-400 italic">
                          No received warehouse stock matching &quot;{containerWiseReceiptSearch}&quot;
                        </div>
                      ) : (
                        filteredAvailableReceipts.slice(0, 15).map((r) => {
                          const rem =
                            r.remainingQuantity !== undefined
                              ? r.remainingQuantity
                              : r.quantity - (r.loadedQuantity || 0);
                          return (
                            <button
                              key={String(r._id)}
                              type="button"
                              onClick={() => {
                                setContainerWiseReceiptSearch(r.receipt);
                                if (r.warehouse) setContainerWiseWarehouse(r.warehouse);
                                setIsReceiptDropdownOpen(false);
                                handleVerifyReceipt(r.receipt, r.warehouse);
                              }}
                              className="w-full p-2.5 text-left hover:bg-emerald-50 transition flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center space-x-1.5">
                                  <span className="font-mono font-black text-slate-900 text-xs">#{r.receipt}</span>
                                  <span className="text-[10px] px-1.5 py-0.5 bg-slate-100 font-bold text-slate-700 rounded">
                                    {r.warehouse || 'China'}
                                  </span>
                                  <span className="text-[11px] text-slate-600 truncate">{r.party || 'General'}</span>
                                </div>
                                <p className="text-[10px] text-slate-400 truncate mt-0.5">
                                  {r.english || r.commodity || 'Goods'}
                                </p>
                              </div>
                              <span className="shrink-0 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">
                                {rem} CTN Avail
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>

                {/* 2. Origin Warehouse Selection */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-black text-slate-800 uppercase tracking-wider flex items-center justify-between">
                    <span className="flex items-center space-x-1.5">
                      <span className="w-5 h-5 rounded-full bg-emerald-600 text-white inline-flex items-center justify-center text-[10px] font-bold">2</span>
                      <span>Origin Warehouse *</span>
                    </span>
                    <span className="text-[10px] text-slate-500 font-normal">Press Enter → Verify</span>
                  </label>
                  <div className="flex items-center space-x-2">
                    <select
                      ref={warehouseSelectRef}
                      value={containerWiseWarehouse}
                      onChange={(e) => {
                        const val = e.target.value;
                        setContainerWiseWarehouse(val);
                        if (verifyStatus !== 'idle') {
                          setVerifyStatus('idle');
                          setVerifyMessage('');
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleVerifyReceipt(containerWiseReceiptSearch, containerWiseWarehouse);
                        }
                      }}
                      className="w-full py-2.5 px-3 text-xs font-bold rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500 shadow-xs"
                    >
                      <option value="ALL">🔍 All / Any Warehouse (Auto-Detect)</option>
                      {availableWarehouses
                        .filter((w) => w !== 'ALL')
                        .map((wh) => (
                          <option key={wh} value={wh}>
                            {wh === 'YW-55'
                              ? 'YW-55 (Yiwu Portal UID: YW-55)'
                              : wh === 'KS-29'
                                ? 'KS-29 (Air Warehouse)'
                                : wh}
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => handleVerifyReceipt(containerWiseReceiptSearch, containerWiseWarehouse)}
                      className="px-3.5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-xs flex items-center space-x-1 shrink-0"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Verify</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* ── STEP 3: VERIFIED DETAILS CARD ── */}
              {verifyStatus === 'verified' && selectedContainerWiseReceipt ? (
                <div className="p-4 bg-gradient-to-br from-emerald-50 to-teal-50 border-2 border-emerald-300 rounded-2xl space-y-3 animate-fadeIn shadow-xs">
                  <div className="flex items-center justify-between pb-2 border-b border-emerald-200/80">
                    <div className="flex items-center space-x-2">
                      <div className="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center font-bold text-xs shadow-xs">
                        ✓
                      </div>
                      <div>
                        <h4 className="text-xs font-black uppercase text-emerald-950 tracking-wider">
                          Receipt Verified &amp; Ready to Load
                        </h4>
                        <span className="text-[11px] text-emerald-800 font-medium">
                          Receipt #{selectedContainerWiseReceipt.receipt} ({selectedContainerWiseReceipt.warehouse || 'Warehouse'})
                        </span>
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded-full text-xs font-black bg-emerald-600 text-white shadow-xs">
                      {selectedContainerWiseReceipt.remainingQuantity !== undefined
                        ? selectedContainerWiseReceipt.remainingQuantity
                        : selectedContainerWiseReceipt.quantity - (selectedContainerWiseReceipt.loadedQuantity || 0)}{' '}
                      CTN Available
                    </span>
                  </div>

                  {/* Receipt Meta Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="bg-white/90 p-2.5 rounded-xl border border-emerald-200">
                      <span className="text-[10px] text-slate-400 font-bold uppercase block">Party / Shipper</span>
                      <strong className="text-slate-800 truncate block mt-0.5" title={selectedContainerWiseReceipt.party}>
                        {selectedContainerWiseReceipt.party || 'General Party'}
                      </strong>
                    </div>
                    <div className="bg-white/90 p-2.5 rounded-xl border border-emerald-200">
                      <span className="text-[10px] text-slate-400 font-bold uppercase block">Commodity</span>
                      <strong className="text-slate-800 truncate block mt-0.5" title={selectedContainerWiseReceipt.english || selectedContainerWiseReceipt.commodity}>
                        {selectedContainerWiseReceipt.english || selectedContainerWiseReceipt.commodity || 'Goods'}
                      </strong>
                    </div>
                    <div className="bg-white/90 p-2.5 rounded-xl border border-emerald-200">
                      <span className="text-[10px] text-slate-400 font-bold uppercase block">Origin Warehouse</span>
                      <strong className="text-emerald-900 font-mono font-bold block mt-0.5">
                        {selectedContainerWiseReceipt.warehouse}
                      </strong>
                    </div>
                    <div className="bg-white/90 p-2.5 rounded-xl border border-emerald-200">
                      <span className="text-[10px] text-slate-400 font-bold uppercase block">Marka / Pkg</span>
                      <strong className="text-slate-700 truncate block mt-0.5">
                        {selectedContainerWiseReceipt.mainMarka || selectedContainerWiseReceipt.subMarka || '—'} / {selectedContainerWiseReceipt.packaging || 'Carton'}
                      </strong>
                    </div>
                  </div>

                  {/* Stock Metrics Bar */}
                  <div className="grid grid-cols-3 gap-2 text-center pt-1">
                    <div className="bg-white p-2 rounded-xl border border-slate-200">
                      <span className="text-[10px] text-slate-400 font-bold uppercase block">Inward Received</span>
                      <strong className="text-slate-900 text-xs font-mono">{selectedContainerWiseReceipt.quantity} CTN</strong>
                      <span className="block text-[10px] text-slate-400 font-mono">
                        {selectedContainerWiseReceipt.weight || '—'} / {selectedContainerWiseReceipt.volume || '—'}
                      </span>
                    </div>
                    <div className="bg-white p-2 rounded-xl border border-slate-200">
                      <span className="text-[10px] text-slate-400 font-bold uppercase block">Already Loaded</span>
                      <strong className="text-slate-600 text-xs font-mono">{selectedContainerWiseReceipt.loadedQuantity || 0} CTN</strong>
                      <span className="block text-[10px] text-slate-400 font-mono">In containers/delivered</span>
                    </div>
                    <div className="bg-emerald-100/80 p-2 rounded-xl border border-emerald-300">
                      <span className="text-[10px] text-emerald-800 font-bold uppercase block">Available Stock</span>
                      <strong className="text-emerald-900 text-xs font-mono">
                        {selectedContainerWiseReceipt.remainingQuantity !== undefined
                          ? selectedContainerWiseReceipt.remainingQuantity
                          : selectedContainerWiseReceipt.quantity - (selectedContainerWiseReceipt.loadedQuantity || 0)}{' '}
                        CTN
                      </strong>
                      <span className="block text-[10px] text-emerald-700 font-medium">Ready to allocate</span>
                    </div>
                  </div>
                </div>
              ) : verifyStatus === 'not_found' ? (
                <div className="p-3.5 bg-amber-50 border border-amber-300 rounded-2xl text-xs space-y-2 animate-fadeIn">
                  <div className="flex items-start space-x-2">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <strong className="text-amber-900 font-bold block">Verification Alert</strong>
                      <p className="text-amber-800 leading-relaxed mt-0.5">{verifyMessage}</p>
                    </div>
                  </div>
                  {containerWiseReceiptSearch && (
                    <div className="pt-2 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleFetchReceiptFromChina(containerWiseReceiptSearch, containerWiseWarehouse)}
                        disabled={isFetchingChinaReceipt}
                        className="inline-flex items-center space-x-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs shadow-xs transition"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isFetchingChinaReceipt ? 'animate-spin' : ''}`} />
                        <span>
                          {isFetchingChinaReceipt
                            ? 'Fetching from China Portal...'
                            : `Fetch #${containerWiseReceiptSearch} from China Warehouse Portal`}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              ) : verifyStatus === 'multi_wh' ? (
                <div className="p-3.5 bg-blue-50 border border-blue-200 rounded-2xl text-xs space-y-1.5 animate-fadeIn">
                  <div className="flex items-start space-x-2">
                    <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                    <div>
                      <strong className="text-blue-900 font-bold block">Multiple Warehouses Found</strong>
                      <p className="text-blue-800 leading-relaxed mt-0.5">{verifyMessage}</p>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* ── STEP 4: CARGO LOADING DETAILS (ACTUAL CTN, CBM, WEIGHT) ── */}
              <div className="space-y-3 pt-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-black text-slate-800 uppercase tracking-wider flex items-center space-x-1.5">
                    <span className="w-5 h-5 rounded-full bg-emerald-600 text-white inline-flex items-center justify-center text-[10px] font-bold">3</span>
                    <span>Enter Cargo to Load (CTN, CBM, Weight)</span>
                  </label>
                  {selectedContainerWiseReceipt && (
                    <span className="text-[11px] text-slate-500 font-medium">
                      Max Stock: {selectedContainerWiseReceipt.remainingQuantity !== undefined ? selectedContainerWiseReceipt.remainingQuantity : selectedContainerWiseReceipt.quantity} CTN
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {/* Actual CTN */}
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-slate-700">
                      Actual CTN * <span className="text-[10px] text-slate-400 font-normal">(Enter → CBM)</span>
                    </label>
                    <input
                      ref={ctnInputRef}
                      type="number"
                      min={1}
                      max={
                        selectedContainerWiseReceipt
                          ? selectedContainerWiseReceipt.remainingQuantity !== undefined
                            ? selectedContainerWiseReceipt.remainingQuantity
                            : selectedContainerWiseReceipt.quantity
                          : undefined
                      }
                      required
                      placeholder="e.g. 25"
                      value={containerWiseQuantity}
                      onChange={(e) => handleContainerWiseQuantityChange(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          cbmInputRef.current?.focus();
                        }
                      }}
                      className={`w-full px-3 py-2 text-sm font-black rounded-xl border focus:outline-none focus:ring-2 font-mono ${
                        selectedContainerWiseReceipt &&
                        Number(containerWiseQuantity) >
                          (selectedContainerWiseReceipt.remainingQuantity !== undefined
                            ? selectedContainerWiseReceipt.remainingQuantity
                            : selectedContainerWiseReceipt.quantity)
                          ? 'border-red-500 bg-red-50 text-red-900 focus:ring-red-500'
                          : 'border-slate-300 bg-white text-slate-900 focus:ring-emerald-500'
                      }`}
                    />
                  </div>

                  {/* Volume CBM */}
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-slate-700">
                      Actual CBM <span className="text-[10px] text-slate-400 font-normal">(Enter → Weight)</span>
                    </label>
                    <input
                      ref={cbmInputRef}
                      type="text"
                      placeholder="e.g. 1.25 CBM"
                      value={containerWiseVolume}
                      onChange={(e) => setContainerWiseVolume(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          weightInputRef.current?.focus();
                        }
                      }}
                      className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white text-slate-900 font-mono"
                    />
                  </div>

                  {/* Gross Weight */}
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-slate-700">
                      Gross Weight <span className="text-[10px] text-slate-400 font-normal">(KG)</span>
                    </label>
                    <input
                      ref={weightInputRef}
                      type="text"
                      placeholder="e.g. 250 KG"
                      value={containerWiseWeight}
                      onChange={(e) => setContainerWiseWeight(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white text-slate-900 font-mono"
                    />
                  </div>
                </div>

                {/* Exceeds Stock Warning */}
                {selectedContainerWiseReceipt &&
                  Number(containerWiseQuantity) >
                    (selectedContainerWiseReceipt.remainingQuantity !== undefined
                      ? selectedContainerWiseReceipt.remainingQuantity
                      : selectedContainerWiseReceipt.quantity) && (
                    <p className="text-[11px] text-red-600 font-bold bg-red-50 p-2 rounded-lg border border-red-200">
                      ⚠️ Strict Rule: You cannot load {containerWiseQuantity} CTN. Max available received stock is{' '}
                      {selectedContainerWiseReceipt.remainingQuantity !== undefined
                        ? selectedContainerWiseReceipt.remainingQuantity
                        : selectedContainerWiseReceipt.quantity}{' '}
                      CTN.
                    </p>
                  )}

                {/* Optional Item / Commodity Description */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Item Description for Container Manifest <span className="text-slate-400 font-normal">(Optional)</span>
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Item B (Custom description for this container plan)"
                    value={containerWiseItemName}
                    onChange={(e) => setContainerWiseItemName(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-medium rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500 shadow-xs"
                  />
                  <p className="text-[10px] text-slate-400 mt-1">
                    Custom item name on container loading sheet. Warehouse stock receipt keeps original commodity name.
                  </p>
                </div>
              </div>

              {/* ── MODAL FOOTER ── */}
              <div className="pt-4 border-t border-slate-200 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setIsContainerWiseLoadOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>

                <button
                  type="submit"
                  disabled={
                    isContainerWiseLoading ||
                    !selectedContainerWiseReceipt ||
                    !containerWiseQuantity ||
                    Number(containerWiseQuantity) <= 0 ||
                    (selectedContainerWiseReceipt &&
                      Number(containerWiseQuantity) >
                        (selectedContainerWiseReceipt.remainingQuantity !== undefined
                          ? selectedContainerWiseReceipt.remainingQuantity
                          : selectedContainerWiseReceipt.quantity))
                  }
                  className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black rounded-xl shadow-md transition flex items-center space-x-2 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                >
                  {isContainerWiseLoading ? (
                    <span>Allocating to {containerWisePlan.container}...</span>
                  ) : (
                    <>
                      <Boxes className="w-4 h-4" />
                      <span>
                        + Load {containerWiseQuantity ? `${containerWiseQuantity} CTN` : 'Goods'} into{' '}
                        {containerWisePlan.container}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL 1: PROCESS-WISE RECEIPT DELETION (UNMARK LOADED GOODS FIRST) ── */}
      {receiptToUnmarkAndDelete && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full shadow-2xl border border-red-200 overflow-hidden animate-fadeIn">
            <div className="p-5 bg-gradient-to-r from-red-900 to-rose-900 text-white flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <div className="w-8 h-8 rounded-xl bg-red-600/40 border border-red-500/50 flex items-center justify-center">
                  <AlertCircle className="w-4 h-4 text-red-200" />
                </div>
                <div>
                  <h3 className="text-sm font-black">Process Integrity: Loaded Receipt Deletion</h3>
                  <p className="text-[11px] text-red-200">Goods are currently allocated inside container(s)</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReceiptToUnmarkAndDelete(null)}
                className="text-white/80 hover:text-white transition p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-900 leading-relaxed">
                ⚠️ <strong>Integrity Rule:</strong> Receipt <strong className="font-mono">#{receiptToUnmarkAndDelete.receipt.receipt}</strong> ({receiptToUnmarkAndDelete.receipt.quantity} CTN total) is currently loaded inside container loading plans. You cannot delete a receipt until it is unmarked / unloaded from all containers.
              </div>

              <div>
                <p className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                  Currently Loaded In:
                </p>
                <div className="rounded-xl border border-slate-200 overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-[10px] uppercase font-bold text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="p-2.5">Container Plan</th>
                        <th className="p-2.5">Carrier / No</th>
                        <th className="p-2.5 text-right">Loaded Qty</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-medium">
                      {receiptToUnmarkAndDelete.containers.map((c, idx) => (
                        <tr key={idx} className="hover:bg-slate-50">
                          <td className="p-2.5 font-mono font-bold text-slate-900">{c.container}</td>
                          <td className="p-2.5 font-mono text-slate-600">
                            {c.containerNumber ? `${c.containerNumber} (${c.shippingLine || 'MSC'})` : 'In Planning'}
                          </td>
                          <td className="p-2.5 text-right font-bold text-slate-900">{c.quantity} CTN</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="p-3.5 bg-amber-50 rounded-xl border border-amber-200 text-xs text-amber-900">
                <span className="font-bold">Automated Process Action:</span> Clicking &ldquo;Unmark &amp; Delete&rdquo; will automatically unmark / remove this cargo from the container(s), restore the container counts, and delete the receipt entry from the system.
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setReceiptToUnmarkAndDelete(null)}
                  disabled={isDeletingProcess}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmUnmarkAndDeleteReceipt}
                  disabled={isDeletingProcess}
                  className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center space-x-1.5 disabled:opacity-50"
                >
                  {isDeletingProcess ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Unmarking &amp; Deleting...</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Unmark from Containers &amp; Delete</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL 2: PROCESS-WISE CONTAINER DELETION (UNLOAD ALL CARGO FIRST) ── */}
      {containerToUnloadAndDelete && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full shadow-2xl border border-red-200 overflow-hidden animate-fadeIn">
            <div className="p-5 bg-gradient-to-r from-red-900 to-rose-900 text-white flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <div className="w-8 h-8 rounded-xl bg-red-600/40 border border-red-500/50 flex items-center justify-center">
                  <AlertCircle className="w-4 h-4 text-red-200" />
                </div>
                <div>
                  <h3 className="text-sm font-black">Process Integrity: Container Deletion</h3>
                  <p className="text-[11px] text-red-200">Container contains loaded cargo goods</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setContainerToUnloadAndDelete(null)}
                className="text-white/80 hover:text-white transition p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-900 leading-relaxed">
                ⚠️ <strong>Integrity Rule:</strong> Container plan <strong className="font-mono">{containerToUnloadAndDelete.container}</strong> currently holds <strong className="font-bold">{containerToUnloadAndDelete.totalQuantity || 0} CTN</strong> across <strong className="font-bold">{containerToUnloadAndDelete.shipmentCount || 0} cargo items</strong>. Under system integrity rules, you must unload the container before deleting it.
              </div>

              <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 text-xs text-amber-900">
                <span className="font-bold">Safe Unload &amp; Delete:</span> Clicking &ldquo;Unload Cargo &amp; Delete Container&rdquo; will restore all {containerToUnloadAndDelete.totalQuantity || 0} cartons back to China Warehouse stock as available items, and then delete the container plan.
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setContainerToUnloadAndDelete(null)}
                  disabled={isDeletingProcess}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmUnloadAndDeleteContainer}
                  disabled={isDeletingProcess}
                  className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center space-x-1.5 disabled:opacity-50"
                >
                  {isDeletingProcess ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Unloading &amp; Deleting...</span>
                    </>
                  ) : (
                    <>
                      <ArrowDownLeft className="w-3.5 h-3.5" />
                      <span>⚡ Unload Cargo to Stock &amp; Delete Container</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL 3: DIRECT LOAD & UNLOAD GOODS FROM CONTAINER ── */}
      {containerToUnloadGoods && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-2xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-amber-200 overflow-hidden animate-fadeIn">
            <div className="p-5 bg-gradient-to-r from-amber-900 to-orange-900 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-2.5">
                <div className="w-8 h-8 rounded-xl bg-amber-600/40 border border-amber-500/50 flex items-center justify-center">
                  <ArrowDownLeft className="w-4 h-4 text-amber-200" />
                </div>
                <div>
                  <h3 className="text-sm font-black">Unload Goods: {containerToUnloadGoods.container}</h3>
                  <p className="text-[11px] text-amber-200">
                    Carrier: {containerToUnloadGoods.containerNumber || 'Planning'} ({containerToUnloadGoods.shippingLine || 'MSC'}) | Loaded: {containerToUnloadGoods.totalQuantity || 0} CTN
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setContainerToUnloadGoods(null)}
                className="text-white/80 hover:text-white transition p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 overflow-y-auto flex-1">
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 leading-relaxed flex items-center justify-between">
                <span>
                  Unload individual items back to warehouse stock, or click <strong>Unload All Cargo</strong> to restore all goods into China Warehouse stock at once.
                </span>
                <button
                  type="button"
                  onClick={() => handleUnloadAllCargo(containerToUnloadGoods)}
                  className="ml-3 px-3 py-1.5 bg-amber-700 hover:bg-amber-800 text-white text-xs font-bold rounded-xl shadow-sm shrink-0 transition flex items-center space-x-1"
                >
                  <ArrowDownLeft className="w-3.5 h-3.5" />
                  <span>⚡ Unload All Cargo</span>
                </button>
              </div>

              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-[10px] uppercase font-bold text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="p-2.5">Receipt #</th>
                      <th className="p-2.5">Shipper / Party</th>
                      <th className="p-2.5">Commodity</th>
                      <th className="p-2.5 text-center">Cartons</th>
                      <th className="p-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-medium">
                    {(() => {
                      const livePlan = loadingPlans.find((p) => p.container === containerToUnloadGoods.container) || containerToUnloadGoods;
                      const items = livePlan.items || [];
                      if (items.length === 0) {
                        return (
                          <tr>
                            <td colSpan={5} className="p-6 text-center text-slate-400 font-semibold">
                              No cargo items currently loaded in this container.
                            </td>
                          </tr>
                        );
                      }
                      return items.map((item) => (
                        <tr key={item._id} className="hover:bg-slate-50">
                          <td className="p-2.5 font-mono font-bold text-slate-900">#{item.receipt}</td>
                          <td className="p-2.5 font-bold text-slate-800">{item.party || 'General'}</td>
                          <td className="p-2.5 text-slate-600 truncate max-w-[180px]">
                            {item.english || item.commodity || 'Goods'}
                          </td>
                          <td className="p-2.5 text-center font-black text-slate-900">{item.quantity} CTN</td>
                          <td className="p-2.5 text-right">
                            <button
                              type="button"
                              onClick={async () => {
                                await handleDeallocateItem(item._id);
                              }}
                              className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg text-[11px] font-bold transition inline-flex items-center space-x-1"
                              title="Unload this cargo item back to warehouse stock"
                            >
                              <ArrowDownLeft className="w-3 h-3 text-amber-600" />
                              <span>Unload Item</span>
                            </button>
                          </td>
                        </tr>
                      ));
                    })()}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
              <button
                type="button"
                onClick={() => setContainerToUnloadGoods(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  setContainerToUnloadGoods(null);
                  handleOpenContainerWiseLoad(containerToUnloadGoods);
                }}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-sm transition flex items-center space-x-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>+ Load More Goods</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL 4: PROCESS-WISE WAREHOUSE DELETION (RECEIPTS EXIST) ── */}
      {warehouseToDeleteWithReceipts && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full shadow-2xl border border-red-200 overflow-hidden animate-fadeIn">
            <div className="p-5 bg-gradient-to-r from-red-900 to-rose-900 text-white flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <div className="w-8 h-8 rounded-xl bg-red-600/40 border border-red-500/50 flex items-center justify-center">
                  <AlertCircle className="w-4 h-4 text-red-200" />
                </div>
                <div>
                  <h3 className="text-sm font-black">Process Integrity: Warehouse Deletion</h3>
                  <p className="text-[11px] text-red-200">Receipt records are mapped to this warehouse</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setWarehouseToDeleteWithReceipts(null)}
                className="text-white/80 hover:text-white transition p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-900 leading-relaxed">
                ⚠️ <strong>Integrity Rule:</strong> Warehouse <strong className="font-bold">{warehouseToDeleteWithReceipts.warehouse}</strong> currently contains <strong className="font-bold">{warehouseToDeleteWithReceipts.count} receipt entry/entries</strong>. Under system integrity rules, you cannot delete a warehouse while receipt entries exist.
              </div>

              <div className="space-y-2">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-700">
                  <strong className="text-slate-900">Option A: Review or Delete Receipts First</strong>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Filter by this warehouse in China Warehouse Stock to review, edit, or delete receipts individually.
                  </p>
                </div>

                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900">
                  <strong className="text-amber-950">Option B: Automated Process Cascade</strong>
                  <p className="text-[11px] text-amber-700 mt-0.5">
                    Unmark all loaded goods from container plans, delete all {warehouseToDeleteWithReceipts.count} receipts, and delete this warehouse.
                  </p>
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-between flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setWarehouseToDeleteWithReceipts(null)}
                  disabled={isDeletingProcess}
                  className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>
                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    onClick={() => {
                      dispatch(setSelectedWarehouse(warehouseToDeleteWithReceipts.warehouse));
                      setWarehouseToDeleteWithReceipts(null);
                    }}
                    disabled={isDeletingProcess}
                    className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition"
                  >
                    View Receipts in Stock
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const wh = warehouseToDeleteWithReceipts.warehouse;
                      setWarehouseToDeleteWithReceipts(null);
                      handleOpenTransferModalForAll(wh);
                    }}
                    disabled={isDeletingProcess}
                    className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center space-x-1.5"
                    title="Transfer goods from this warehouse to another warehouse"
                  >
                    <ArrowRightLeft className="w-3.5 h-3.5" />
                    <span>⇄ Transfer Goods First</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmDeleteWarehouseWithReceipts}
                    disabled={isDeletingProcess}
                    className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center space-x-1.5 disabled:opacity-50"
                  >
                    {isDeletingProcess ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        <span>Deleting All...</span>
                      </>
                    ) : (
                      <>
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete All Receipts &amp; Warehouse</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL 5: TRANSFER GOODS BETWEEN CHINA WAREHOUSES ── */}
      {isTransferGoodsOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full shadow-2xl border border-emerald-200 overflow-hidden animate-fadeIn">
            {/* Header */}
            <div className="p-5 bg-gradient-to-r from-emerald-900 to-teal-900 text-white flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <div className="w-8 h-8 rounded-xl bg-emerald-600/40 border border-emerald-500/50 flex items-center justify-center">
                  <ArrowRightLeft className="w-4 h-4 text-emerald-200" />
                </div>
                <div>
                  <h3 className="text-sm font-black">Transfer Goods</h3>
                  <p className="text-[11px] text-emerald-200">Move cargo receipts between China warehouses</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsTransferGoodsOpen(false)}
                className="text-white/80 hover:text-white transition p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Form */}
            <form onSubmit={handleExecuteTransferGoods} className="p-6 space-y-4">
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-950 leading-relaxed">
                ℹ️ <strong>Warehouse Goods Transfer:</strong> Move {transferMode === 'selected' ? `${transferReceiptList.length} selected cargo receipt(s)` : 'all cargo receipts'} from one warehouse to another. Database records and full-text search will automatically update.
              </div>

              {/* Mode Toggle */}
              <div className="flex border border-slate-200 rounded-xl p-1 bg-slate-50 text-xs font-bold">
                <button
                  type="button"
                  onClick={() => setTransferMode('all')}
                  className={`flex-1 py-1.5 rounded-lg transition ${
                    transferMode === 'all'
                      ? 'bg-white text-emerald-700 shadow-sm border border-slate-200'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Transfer ALL Goods in Warehouse
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (selectedReceiptIds.size === 0) {
                      alert('Select receipts using the checkboxes first to transfer specific items.');
                      return;
                    }
                    handleOpenTransferModalForSelected();
                  }}
                  className={`flex-1 py-1.5 rounded-lg transition ${
                    transferMode === 'selected'
                      ? 'bg-white text-emerald-700 shadow-sm border border-slate-200'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Selected Receipts ({transferReceiptList.length || selectedReceiptIds.size})
                </button>
              </div>

              {/* Source Warehouse */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                  Source Warehouse *
                </label>
                <select
                  value={transferFromWarehouse}
                  onChange={(e) => setTransferFromWarehouse(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-sm font-bold rounded-xl border border-slate-300 bg-white text-slate-900 focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="" disabled>-- Select Source Warehouse --</option>
                  {availableWarehouses
                    .filter((w) => w !== 'ALL')
                    .map((w) => (
                      <option key={w} value={w}>
                        {w} ({warehouseReceipts.filter((r) => (r.warehouse || '').toLowerCase() === w.toLowerCase()).length} items)
                      </option>
                    ))}
                </select>
              </div>

              {/* Destination Warehouse */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                  Destination Warehouse *
                </label>
                <select
                  value={transferToWarehouse}
                  onChange={(e) => setTransferToWarehouse(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-sm font-bold rounded-xl border border-slate-300 bg-white text-slate-900 focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="" disabled>-- Select Destination Warehouse --</option>
                  {availableWarehouses
                    .filter((w) => w !== 'ALL' && w.toLowerCase() !== transferFromWarehouse.toLowerCase())
                    .map((w) => (
                      <option key={w} value={w}>
                        {w}
                      </option>
                    ))}
                </select>
                <p className="text-[11px] text-slate-500 mt-1">
                  Strictly prevents duplicate warehouses (YW = yw = Yw are identical).
                </p>
              </div>

              {/* Selected receipts preview if mode is selected */}
              {transferMode === 'selected' && transferReceiptList.length > 0 && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs space-y-1">
                  <div className="font-bold text-slate-700">Receipts to Transfer ({transferReceiptList.length}):</div>
                  <div className="font-mono text-[11px] text-slate-600 max-h-24 overflow-y-auto">
                    {transferReceiptList.join(', ')}
                  </div>
                </div>
              )}

              {/* Action Buttons */}
              <div className="pt-4 border-t border-slate-100 flex items-center justify-end space-x-3">
                <button
                  type="button"
                  onClick={() => setIsTransferGoodsOpen(false)}
                  disabled={isSubmittingTransfer}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    isSubmittingTransfer ||
                    !transferFromWarehouse.trim() ||
                    !transferToWarehouse.trim() ||
                    transferFromWarehouse.trim().toLowerCase() === transferToWarehouse.trim().toLowerCase()
                  }
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center space-x-1.5 disabled:opacity-50"
                >
                  {isSubmittingTransfer ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Transferring Goods...</span>
                    </>
                  ) : (
                    <>
                      <ArrowRightLeft className="w-3.5 h-3.5" />
                      <span>Confirm Transfer</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: RATE OF GOODS & MULTI-ITEM CARGO BREAKDOWN */}
      {isRateModalOpen && rateCargoTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-y-auto animate-fadeIn">
          <div className="bg-white rounded-3xl shadow-2xl max-w-4xl w-full border border-slate-200 overflow-hidden my-auto max-h-[92vh] flex flex-col">
            {/* Modal Header */}
            <div className="p-4 sm:p-5 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 rounded-2xl bg-indigo-600/40 border border-indigo-400/50 flex items-center justify-center shadow-inner">
                  <Calculator className="w-5 h-5 text-indigo-300" />
                </div>
                <div>
                  <div className="flex items-center space-x-2">
                    <h3 className="text-base sm:text-lg font-black tracking-tight">Rate of Goods &amp; Multi-Item Breakdown</h3>
                    {(rateModalRemarks || rateModalItems.some((it) => it.remarks) || rateCargoTarget.isLabblerGoods) && (
                      <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-amber-400 text-slate-950 shadow-xs">
                        <Tag className="w-2.5 h-2.5" />
                        <span>Labeller Goods</span>
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-300 font-mono mt-0.5">
                    Receipt #{rateCargoTarget.receipt}
                    {rateCargoTarget.container ? ` • Plan: ${rateCargoTarget.container}` : ` • ${rateCargoTarget.warehouse || 'Warehouse Stock'}`}
                    {rateCargoTarget.party ? ` • Shipper: ${rateCargoTarget.party}` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsRateModalOpen(false);
                  setRateCargoTarget(null);
                }}
                className="text-white/70 hover:text-white p-1.5 rounded-xl hover:bg-white/10 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Form Content */}
            <form onSubmit={handleSaveRateOfGoods} className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
              {/* Reference Baseline Banner */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center space-x-4 flex-wrap gap-y-1">
                  <div>
                    <span className="text-slate-400 font-medium">Receipt Inward/Loaded Qty:</span>{' '}
                    <strong className="text-slate-900 font-black font-mono">{rateCargoTarget.quantity || 0} CTN</strong>
                  </div>
                  {rateCargoTarget.volume && (
                    <div>
                      <span className="text-slate-400 font-medium">Volume:</span>{' '}
                      <strong className="text-slate-800 font-mono">{rateCargoTarget.volume} CBM</strong>
                    </div>
                  )}
                  {rateCargoTarget.weight && (
                    <div>
                      <span className="text-slate-400 font-medium">Weight:</span>{' '}
                      <strong className="text-slate-800 font-mono">{rateCargoTarget.weight} KG</strong>
                    </div>
                  )}
                </div>
                <div className="text-[11px] text-indigo-700 bg-indigo-50 border border-indigo-200 px-2.5 py-1 rounded-xl font-medium">
                  Commodity: <strong className="font-bold">{rateCargoTarget.english || rateCargoTarget.commodity || 'Cargo Goods'}</strong>
                </div>
              </div>

              {/* Dynamic Goods Items List (One or More Items per Receipt) */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-sm font-black text-slate-900 flex items-center space-x-1.5">
                      <span>Receipt Goods Items ({rateModalItems.length})</span>
                      <span className="text-[11px] font-medium text-slate-500">(1 or more items supported)</span>
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Use existing / last name or edit name. Enter rate, cartons, CBM, weight, and cost for each item.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleAddRateItem}
                    className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition flex items-center space-x-1 shadow-sm"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>+ Add Another Item</span>
                  </button>
                </div>

                <div className="space-y-3.5">
                  {rateModalItems.map((item, index) => (
                    <div
                      key={item.id}
                      className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-3 relative group hover:border-indigo-300 transition"
                    >
                      {/* Item Header */}
                      <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                        <div className="flex items-center space-x-2">
                          <span className="w-6 h-6 rounded-lg bg-indigo-100 text-indigo-700 text-xs font-black flex items-center justify-center font-mono">
                            {index + 1}
                          </span>
                          <span className="text-xs font-bold text-slate-800">
                            Item #{index + 1} {item.name ? `— ${item.name}` : ''}
                          </span>
                        </div>
                        {rateModalItems.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveRateItem(item.id)}
                            className="text-red-500 hover:text-red-700 p-1 rounded-lg hover:bg-red-50 transition"
                            title="Remove this line item"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      {/* Row 1: Item Name (Same or Edit), Rate, Rate Unit */}
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 text-xs">
                        <div className="sm:col-span-6 space-y-1">
                          <label className="font-bold text-slate-700 flex items-center justify-between">
                            <span>Item / Goods Name *</span>
                            <span className="text-[10px] text-slate-400 font-normal">Use last name or edit name</span>
                          </label>
                          <input
                            type="text"
                            required
                            value={item.name}
                            onChange={(e) => handleUpdateRateItem(item.id, 'name', e.target.value)}
                            placeholder="e.g. Shoes, Baby Clothes, Electronic Accessories"
                            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          />
                        </div>

                        <div className="sm:col-span-3 space-y-1">
                          <label className="font-bold text-slate-700">Rate of Item</label>
                          <input
                            type="text"
                            value={item.rate}
                            onChange={(e) => handleUpdateRateItem(item.id, 'rate', e.target.value)}
                            placeholder="e.g. 50 or 25k"
                            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 font-mono"
                          />
                        </div>

                        <div className="sm:col-span-3 space-y-1">
                          <label className="font-bold text-slate-700">Rate Basis</label>
                          <select
                            value={item.rateUnit}
                            onChange={(e) => handleUpdateRateItem(item.id, 'rateUnit', e.target.value)}
                            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          >
                            <option value="CTN">per CTN (Cartons)</option>
                            <option value="CBM">per CBM (Volume)</option>
                            <option value="KG">per KG (Weight)</option>
                            <option value="Fixed">Fixed Rate</option>
                          </select>
                        </div>
                      </div>

                      {/* Row 2: CTN, CBM, Weight, Cost of Item */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                        <div className="space-y-1">
                          <label className="font-bold text-slate-700">Cartons (CTN)</label>
                          <input
                            type="number"
                            min={0}
                            value={item.ctn}
                            onChange={(e) =>
                              handleUpdateRateItem(
                                item.id,
                                'ctn',
                                e.target.value === '' ? '' : parseInt(e.target.value, 10) || 0
                              )
                            }
                            placeholder="e.g. 10"
                            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 font-mono"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="font-bold text-slate-700">Volume (CBM)</label>
                          <input
                            type="text"
                            value={item.cbm}
                            onChange={(e) => handleUpdateRateItem(item.id, 'cbm', e.target.value)}
                            placeholder="e.g. 0.45"
                            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 font-mono"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="font-bold text-slate-700">Weight (KG)</label>
                          <input
                            type="text"
                            value={item.weight}
                            onChange={(e) => handleUpdateRateItem(item.id, 'weight', e.target.value)}
                            placeholder="e.g. 120"
                            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 font-mono"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="font-bold text-slate-700 flex items-center justify-between">
                            <span>Cost of Item</span>
                            <span className="text-[10px] text-emerald-600 font-semibold">Rate fixed / total</span>
                          </label>
                          <input
                            type="text"
                            value={item.cost}
                            onChange={(e) => handleUpdateRateItem(item.id, 'cost', e.target.value)}
                            placeholder="e.g. 500"
                            className="w-full px-3 py-2 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-black text-emerald-950 focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
                          />
                        </div>
                      </div>

                      {/* Row 3: Item Remarks (Labeller Notes) */}
                      <div className="space-y-1 text-xs">
                        <label className="font-bold text-slate-700 flex items-center space-x-1">
                          <Tag className="w-3 h-3 text-amber-600" />
                          <span>Item Remarks / Labeller Notes (Marks as Labeller Goods)</span>
                        </label>
                        <input
                          type="text"
                          value={item.remarks}
                          onChange={(e) => handleUpdateRateItem(item.id, 'remarks', e.target.value)}
                          placeholder="e.g. Fragile goods, Special label sticker required, Brand marking #A"
                          className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Total Calculation Summary Card */}
              <div className="bg-gradient-to-r from-slate-900 to-indigo-950 text-white rounded-2xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-4 text-xs">
                <div className="flex items-center space-x-6 flex-wrap gap-y-2">
                  <div>
                    <span className="text-slate-400 text-[11px] block">Items Total CTN:</span>
                    <strong className="text-base font-black font-mono text-white">
                      {totalRateItemsCtn} CTN
                    </strong>
                    {rateCargoTarget.quantity && totalRateItemsCtn !== Number(rateCargoTarget.quantity) && (
                      <span className="text-[10px] text-amber-300 block font-medium">
                        (Diff: {totalRateItemsCtn - Number(rateCargoTarget.quantity)} CTN vs receipt inward)
                      </span>
                    )}
                  </div>
                  <div>
                    <span className="text-slate-400 text-[11px] block">Total CBM:</span>
                    <strong className="text-sm font-bold font-mono text-slate-200">
                      {totalRateItemsCbm > 0 ? totalRateItemsCbm.toFixed(3) : '—'} CBM
                    </strong>
                  </div>
                  <div>
                    <span className="text-slate-400 text-[11px] block">Total Weight:</span>
                    <strong className="text-sm font-bold font-mono text-slate-200">
                      {totalRateItemsWeight > 0 ? totalRateItemsWeight.toFixed(2) : '—'} KG
                    </strong>
                  </div>
                </div>

                <div className="text-right">
                  <span className="text-indigo-300 text-[11px] uppercase tracking-wider font-bold block">
                    Total Cargo Cost
                  </span>
                  <div className="text-xl font-black font-mono text-emerald-400">
                    ₹{totalRateItemsCost > 0 ? totalRateItemsCost.toLocaleString() : '0.00'}
                  </div>
                </div>
              </div>

              {/* Overall Rate Fixed & Labeller Remarks Section */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 text-xs">
                  <div className="sm:col-span-6 space-y-1">
                    <label className="font-bold text-slate-700 flex items-center justify-between">
                      <span>Overall / Receipt Freight Rate</span>
                      <span className="text-[10px] text-slate-400">Fixed rate applied across receipt</span>
                    </label>
                    <input
                      type="text"
                      value={rateModalFixedRate}
                      onChange={(e) => setRateModalFixedRate(e.target.value)}
                      placeholder="e.g. 25k, 50, 25000"
                      className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 font-mono"
                    />
                  </div>

                  <div className="sm:col-span-6 flex items-center pt-5">
                    <label className="flex items-center space-x-2.5 cursor-pointer bg-white px-3.5 py-2 rounded-xl border border-slate-200 hover:border-slate-300 w-full">
                      <input
                        type="checkbox"
                        checked={rateModalIsFixed}
                        onChange={(e) => setRateModalIsFixed(e.target.checked)}
                        className="w-4 h-4 rounded text-indigo-600 accent-indigo-600 cursor-pointer"
                      />
                      <div>
                        <span className="font-bold text-slate-900 text-xs block">Rate Fixed (Fixed Cargo Rate)</span>
                        <span className="text-[10px] text-slate-400 block">Marks this cargo rate as fixed and finalized</span>
                      </div>
                    </label>
                  </div>
                </div>

                {/* Overall Remarks / Labeller Goods */}
                <div className="space-y-1.5 text-xs">
                  <div className="flex items-center justify-between">
                    <label className="font-bold text-slate-800 flex items-center space-x-1.5">
                      <Tag className="w-3.5 h-3.5 text-amber-600" />
                      <span>Labeller Goods Remarks / Notes</span>
                    </label>
                    {(rateModalRemarks || rateModalItems.some((it) => it.remarks)) && (
                      <span className="text-[10px] font-bold text-amber-700 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-full">
                        🏷️ Marked as Labeller Goods
                      </span>
                    )}
                  </div>
                  <textarea
                    rows={2}
                    value={rateModalRemarks}
                    onChange={(e) => setRateModalRemarks(e.target.value)}
                    placeholder="Enter remarks for labeller goods (e.g. Labeller branding required, custom box packaging, client special notes). Remarks will be permanently saved."
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500 font-medium"
                  />
                  <p className="text-[11px] text-slate-500">
                    💡 Entering remarks permanently marks these goods as <strong>Labeller Goods</strong>. Remarks are saved in the database and visible on all manifests and receipts.
                  </p>
                </div>
              </div>

              {/* Modal Action Buttons */}
              <div className="pt-2 flex items-center justify-between border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setIsRateModalOpen(false);
                    setRateCargoTarget(null);
                  }}
                  disabled={isSavingRateOfGoods}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition"
                >
                  Cancel
                </button>

                <div className="flex items-center space-x-2">
                  <button
                    type="submit"
                    disabled={isSavingRateOfGoods}
                    className="px-5 py-2.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-xs font-black rounded-xl shadow-md transition flex items-center space-x-1.5 disabled:opacity-50"
                  >
                    {isSavingRateOfGoods ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        <span>Saving Rate &amp; Items...</span>
                      </>
                    ) : (
                      <>
                        <Check className="w-4 h-4" />
                        <span>Save Rate of Goods</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
