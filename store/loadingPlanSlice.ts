import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';

export interface ReceiptItem {
  _id?: string;
  itemName: string;
  chinese?: string;
  english?: string;
  quantity: number;
  packaging?: string;
  weight?: string;
  volume?: string;
  rate?: number | string;
  rateUnit?: string;
  cost?: number | string;
  remarks?: string;
  mainMarka?: string;
  subMarka?: string;
}

export interface GoodsRateItem {
  _id?: string;
  name: string;
  rate?: number | string;
  rateUnit?: string;
  ctn: number;
  cbm?: string | number;
  weight?: string | number;
  cost?: number | string;
  remarks?: string;
}

export interface WarehouseReceiptItem {
  _id: string;
  receipt: string;
  party?: string;
  warehouse: string;
  warehouseEntry?: string;
  date?: string;
  quantity: number;
  loadedQuantity: number;
  remainingQuantity: number;
  weight?: string;
  loadedWeight?: number | string;
  remainingWeight?: number | string;
  volume?: string;
  loadedVolume?: number | string;
  remainingVolume?: number | string;
  balanceItem?: {
    name: string;
    ctn: number;
    cbm: number;
    weight: number;
  };
  loadedItems?: Array<{
    name: string;
    ctn: number;
    cbm: number;
    weight: number;
    container?: string;
    rate?: number | string;
    cost?: number | string;
  }>;
  commodity?: string;
  chinese?: string;
  english?: string;
  packaging?: string;
  mainMarka?: string;
  subMarka?: string;
  items?: ReceiptItem[];
  status: 'Received in Warehouse' | 'Received' | 'Partially Loaded' | 'Fully Loaded' | 'Partially Delivered' | 'Delivered';
  stockstatus?: string;
  deliveryDate?: string;
  isDelivered?: boolean;
  notes?: string;
  remarks?: string;
  isLabblerGoods?: boolean;
  rate?: string;
  rateFixed?: boolean;
  totalCost?: number | string;
  cost?: number | string;
  goodsItems?: GoodsRateItem[];
  uploadedAt: string;
  containers?: Array<{
    container: string;
    containerNumber?: string;
    shippingLine?: string;
    quantity: string | number;
  }>;
}

export interface LoadingItemAllocation {
  _id: string;
  receipt: string;
  receiptId?: string;
  party?: string;
  container: string;
  containerNumber?: string;
  shippingLine?: string;
  quantity: string | number;
  originalTotalQuantity?: string;
  isSplit?: boolean;
  splitIndex?: number;
  weight?: string;
  volume?: string;
  commodity?: string;
  english?: string;
  chinese?: string;
  packaging?: string;
  mainMarka?: string;
  subMarka?: string;
  warehouse?: string;
  date?: string;
  loadingDate?: string;
  deliveryDate?: string;
  daysToDeliver?: number | null;
  isDelivered?: boolean;
  eta?: string;
  rawEta?: string;
  destinationDate?: string;
  etaBufferDays?: number;
  etaUpdatedAt?: string | null;
  status?: string;
  rate?: string;
  rateFixed?: boolean;
  totalCost?: number | string;
  cost?: number | string;
  remarks?: string;
  isLabblerGoods?: boolean;
  goodsItems?: GoodsRateItem[];
}

export interface LoadingPlanItem {
  _id: string;
  container: string;            // Internal container alias / Plan ID (e.g. 'USI-01', 'LP-01')
  containerNumber: string;      // Actual carrier container number (e.g. 'MSCU1234567')
  shippingLine: string;         // Carrier (e.g. 'MSC', 'MAERSK')
  warehouse?: string;           // China origin loading warehouse
  loadingDate?: string;
  shippedTo?: string;
  deliveryDate?: string;
  daysToDeliver?: number | null;
  isDelivered?: boolean;
  planStatus: 'Draft' | 'Planning' | 'Finalized' | 'In Transit' | 'Delivered';
  isFinalized: boolean;
  finalizedAt?: string | null;
  allottedActualAt?: string | null;
  eta?: string;
  rawEta?: string;
  destinationDate?: string;
  etaBufferDays?: number;
  etaUpdatedAt?: string | null;
  status?: string;
  lastApiSync?: string | Date | null;
  apiCallCount?: number;
  apiCalled?: boolean;
  shipmentCount?: number;
  totalQuantity?: number;
  totalWeight?: string;
  totalVolume?: string;
  items?: LoadingItemAllocation[];
}

export interface UploadHistoryItem {
  _id: string;
  uploadId: string;
  fileName: string;
  uploadType: 'stock' | 'plan';
  warehouse: string;
  targetContainer?: string;
  totalRowsInFile: number;
  savedCount: number;
  duplicateCount: number;
  duplicates: Array<{ receipt: string; row?: number; reason: string }>;
  missingCount: number;
  missingDetails: Array<{ row: number; reason: string }>;
  receipts: string[];
  status: 'Active' | 'Deleted';
  deletedAt?: string | null;
  uploadedAt: string;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  totalCount: number;
  totalPages: number;
  hasMore: boolean;
}

export interface LoadingPlanState {
  warehouseReceipts: WarehouseReceiptItem[];
  loadingPlans: LoadingPlanItem[];
  receiptsPagination: PaginationMeta | null;
  plansPagination: PaginationMeta | null;
  loading: boolean;
  error: string | null;
  selectedWarehouse: string;
  statusFilter: 'all' | 'Received' | 'Received in Warehouse' | 'Partially Loaded' | 'Fully Loaded' | 'Partially Delivered' | 'Delivered';
  searchTerm: string;
  activePlan: LoadingPlanItem | null;
  // Split & Allocate Modal
  isSplitModalOpen: boolean;
  activeReceiptForSplit: WarehouseReceiptItem | null;
  targetContainerForSplit: string;
  // Allot Actual Container Modal
  isAllotModalOpen: boolean;
  activePlanForAllot: LoadingPlanItem | null;
  // Action Status
  actionLoading: boolean;
  actionMessage: { type: 'success' | 'error'; text: string } | null;
  // Upload History Tracking
  uploadHistory: UploadHistoryItem[];
  uploadHistoryLoading: boolean;
}

const initialState: LoadingPlanState = {
  warehouseReceipts: [],
  loadingPlans: [],
  receiptsPagination: null,
  plansPagination: null,
  loading: false,
  error: null,
  selectedWarehouse: 'ALL',
  statusFilter: 'all',
  searchTerm: '',
  activePlan: null,
  isSplitModalOpen: false,
  activeReceiptForSplit: null,
  targetContainerForSplit: '',
  isAllotModalOpen: false,
  activePlanForAllot: null,
  actionLoading: false,
  actionMessage: null,
  uploadHistory: [],
  uploadHistoryLoading: false,
};

async function safeParseJson(res: Response): Promise<any> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    const cleanSnippet = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
    throw new Error(
      `Server returned HTTP ${res.status} (non-JSON response)${cleanSnippet ? `: ${cleanSnippet}` : ''}`
    );
  }
}

// 1. Fetch Warehouse Receipts (fast 15-day recent window by default; full DB search or 'all' when requested)
export const fetchWarehouseReceipts = createAsyncThunk(
  'loadingPlan/fetchWarehouseReceipts',
  async (
    params: { warehouse?: string; status?: string; search?: string; days?: number | 'all'; page?: number; limit?: number; append?: boolean } | undefined,
    { rejectWithValue }
  ) => {
    try {
      const effectiveDays = params?.search ? 'all' : (params?.days ?? 15);
      const buildUrl = (page: number, limit: number) => {
        const query = new URLSearchParams();
        if (params?.warehouse && params.warehouse !== 'ALL') query.set('warehouse', params.warehouse);
        if (params?.status && params.status !== 'all') query.set('status', params.status);
        if (params?.search) query.set('search', params.search);
        query.set('days', String(effectiveDays));
        query.set('page', String(page));
        query.set('limit', String(limit));
        return `/api/warehouse/receipts?${query.toString()}`;
      };

      if (params?.page !== undefined) {
        const res = await fetch(buildUrl(params.page, params.limit || 250));
        const data = await safeParseJson(res);
        if (!res.ok) throw new Error(data.error || 'Failed to fetch warehouse receipts');
        return {
          receipts: (data.receipts || []) as WarehouseReceiptItem[],
          pagination: (data.pagination || null) as PaginationMeta | null,
          append: Boolean(params.append),
        };
      }

      // Single fast request for 15-day window or search; only paginate if > 1,000 rows exist
      const pageSize = 1000;
      const firstRes = await fetch(buildUrl(1, pageSize));
      const firstData = await safeParseJson(firstRes);
      if (!firstRes.ok) throw new Error(firstData.error || 'Failed to fetch warehouse receipts');

      let allReceipts: WarehouseReceiptItem[] = Array.isArray(firstData.receipts) ? [...firstData.receipts] : [];
      const pagination: PaginationMeta | null = firstData.pagination || null;
      const totalPages = pagination?.totalPages || 1;

      for (let p = 2; p <= totalPages; p += 2) {
        const batchPages = p + 1 <= totalPages ? [p, p + 1] : [p];
        const batchResults = await Promise.all(
          batchPages.map(async (pg) => {
            const r = await fetch(buildUrl(pg, pageSize));
            const d = await safeParseJson(r);
            if (!r.ok) throw new Error(d.error || `Failed to fetch warehouse receipts page ${pg}`);
            return (d.receipts || []) as WarehouseReceiptItem[];
          })
        );
        for (const chunk of batchResults) allReceipts = allReceipts.concat(chunk);
      }

      return {
        receipts: allReceipts,
        pagination: pagination ? { ...pagination, page: totalPages, hasMore: false } : null,
        append: false,
      };
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error fetching warehouse receipts');
    }
  }
);

// 2. Fetch Loading Plans (paginated in <= 60-container chunks to keep response payload small)
export const fetchLoadingPlans = createAsyncThunk(
  'loadingPlan/fetchLoadingPlans',
  async (
    params: { status?: string; search?: string; page?: number; limit?: number; append?: boolean } | void,
    { rejectWithValue }
  ) => {
    try {
      const opts = params || {};
      const buildUrl = (page: number, limit: number) => {
        const query = new URLSearchParams();
        if (opts.status && opts.status !== 'all') query.set('status', opts.status);
        if (opts.search) query.set('search', opts.search);
        query.set('page', String(page));
        query.set('limit', String(limit));
        return `/api/loading-plan?${query.toString()}`;
      };

      if (opts.page !== undefined) {
        const res = await fetch(buildUrl(opts.page, opts.limit || 50));
        const data = await safeParseJson(res);
        if (!res.ok) throw new Error(data.error || 'Failed to fetch loading plans');
        return {
          plans: (data.plans || []) as LoadingPlanItem[],
          pagination: (data.pagination || null) as PaginationMeta | null,
          append: Boolean(opts.append),
        };
      }

      const pageSize = 60;
      const firstRes = await fetch(buildUrl(1, pageSize));
      const firstData = await safeParseJson(firstRes);
      if (!firstRes.ok) throw new Error(firstData.error || 'Failed to fetch loading plans');

      let allPlans: LoadingPlanItem[] = Array.isArray(firstData.plans) ? [...firstData.plans] : [];
      const pagination: PaginationMeta | null = firstData.pagination || null;
      const totalPages = pagination?.totalPages || 1;

      for (let p = 2; p <= totalPages; p += 2) {
        const batchPages = p + 1 <= totalPages ? [p, p + 1] : [p];
        const batchResults = await Promise.all(
          batchPages.map(async (pg) => {
            const r = await fetch(buildUrl(pg, pageSize));
            const d = await safeParseJson(r);
            if (!r.ok) throw new Error(d.error || `Failed to fetch loading plans page ${pg}`);
            return (d.plans || []) as LoadingPlanItem[];
          })
        );
        for (const chunk of batchResults) allPlans = allPlans.concat(chunk);
      }

      return {
        plans: allPlans,
        pagination: pagination ? { ...pagination, page: totalPages, hasMore: false } : null,
        append: false,
      };
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error fetching loading plans');
    }
  }
);

// 3. Create Loading Plan (Internal Container)
export const createLoadingPlan = createAsyncThunk(
  'loadingPlan/createLoadingPlan',
  async (
    payload: { container: string; warehouse?: string; notes?: string },
    { rejectWithValue }
  ) => {
    try {
      const res = await fetch('/api/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create-plan',
          ...payload,
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to create loading plan');
      return data;
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error creating loading plan');
    }
  }
);

// 4. Split and Allocate Cargo into Loading Plan
export const allocateReceiptSplit = createAsyncThunk(
  'loadingPlan/allocateReceiptSplit',
  async (
    payload: {
      receipt: string;
      receiptId?: string;
      warehouse?: string;
      container: string;
      quantityToLoad: number;
      weightToLoad?: string;
      volumeToLoad?: string;
      itemName?: string;
    },
    { rejectWithValue }
  ) => {
    try {
      const res = await fetch('/api/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'allocate-split',
          ...payload,
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to allocate cargo quantity');
      return data;
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error allocating cargo');
    }
  }
);

// 5. Deallocate item from plan (return to warehouse stock)
export const deallocateItem = createAsyncThunk(
  'loadingPlan/deallocateItem',
  async (
    payload: { shipmentId: string },
    { rejectWithValue }
  ) => {
    try {
      const res = await fetch('/api/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'deallocate',
          ...payload,
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to deallocate item');
      return data;
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error deallocating item');
    }
  }
);

// 5b. Unload All goods from container (return all cargo to warehouse stock)
export const unloadContainer = createAsyncThunk(
  'loadingPlan/unloadContainer',
  async (
    payload: { container: string },
    { rejectWithValue }
  ) => {
    try {
      const res = await fetch('/api/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'unload-container',
          ...payload,
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to unload container');
      return data;
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error unloading container');
    }
  }
);

// 6. Finalize Plan & Allot Actual Carrier Container
export const finalizeAndAllotContainer = createAsyncThunk(
  'loadingPlan/finalizeAndAllotContainer',
  async (
    payload: {
      container: string;
      containerNumber: string;
      shippingLine: string;
      loadingDate?: string;
      shippedTo?: string;
      autoSync?: boolean;
      etaBufferDays?: number;
    },
    { rejectWithValue }
  ) => {
    try {
      const res = await fetch('/api/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'finalize-and-allot',
          ...payload,
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to allot actual container');
      return data;
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error allotting container');
    }
  }
);

// 7. Mark Container as Delivered / Undelivered
export const markContainerDelivered = createAsyncThunk(
  'loadingPlan/markContainerDelivered',
  async (
    payload: {
      container: string;
      deliveryDate?: string;
      isDelivered?: boolean;
      excludedReceipts?: string[];
      confirmUndeliverText?: string;
    },
    { rejectWithValue }
  ) => {
    try {
      const res = await fetch('/api/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: payload.isDelivered === false ? 'unmark-delivered' : 'mark-delivered',
          ...payload,
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to update container delivery status');
      return data;
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error updating container delivery status');
    }
  }
);

// 8. Delete Wrong Warehouse Receipt
export const deleteWarehouseReceipt = createAsyncThunk(
  'loadingPlan/deleteWarehouseReceipt',
  async (
    payload: { id?: string; receipt?: string; force?: boolean; unloadFirst?: boolean },
    { rejectWithValue }
  ) => {
    try {
      const params = new URLSearchParams();
      if (payload.id) params.append('id', payload.id);
      if (payload.receipt) params.append('receipt', payload.receipt);
      if (payload.force) params.append('force', 'true');
      if (payload.unloadFirst) params.append('unloadFirst', 'true');

      const res = await fetch(`/api/warehouse/receipts?${params.toString()}`, {
        method: 'DELETE',
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to delete warehouse receipt');
      return { id: payload.id, receipt: payload.receipt || data.receipt, message: data.message, unloadedFirst: payload.unloadFirst };
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error deleting warehouse receipt');
    }
  }
);

// 9. Bulk Delete Warehouse Receipts
export const bulkDeleteWarehouseReceipts = createAsyncThunk(
  'loadingPlan/bulkDeleteWarehouseReceipts',
  async (
    payload: { ids?: string[]; receipts?: string[]; force?: boolean },
    { rejectWithValue }
  ) => {
    try {
      const res = await fetch('/api/warehouse/receipts/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'bulk-delete',
          ...payload,
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to delete warehouse receipts');
      return {
        ids: payload.ids || [],
        receipts: payload.receipts || data.deletedReceipts || [],
        deletedCount: data.deletedCount,
        message: data.message,
      };
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error deleting warehouse receipts');
    }
  }
);

// 10. Bulk Edit Warehouse Receipts
export const bulkEditWarehouseReceipts = createAsyncThunk(
  'loadingPlan/bulkEditWarehouseReceipts',
  async (
    payload: { ids?: string[]; receipts?: string[]; updates: Partial<WarehouseReceiptItem> },
    { rejectWithValue }
  ) => {
    try {
      const res = await fetch('/api/warehouse/receipts/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'bulk-edit',
          ...payload,
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to bulk edit warehouse receipts');
      return {
        receipts: data.receipts as WarehouseReceiptItem[],
        count: data.count,
        message: data.message,
      };
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error updating warehouse receipts');
    }
  }
);

// 11. Edit Single Warehouse Receipt
export const editSingleWarehouseReceipt = createAsyncThunk(
  'loadingPlan/editSingleWarehouseReceipt',
  async (
    receiptData: Partial<WarehouseReceiptItem> & { receipt: string },
    { rejectWithValue }
  ) => {
    try {
      const res = await fetch('/api/warehouse/receipts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(receiptData),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to update warehouse receipt');
      return data.receipt as WarehouseReceiptItem;
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error updating warehouse receipt');
    }
  }
);

// 12. De-map Actual Container from Plan
export const demapActualContainer = createAsyncThunk(
  'loadingPlan/demapActualContainer',
  async (payload: { container: string }, { rejectWithValue }) => {
    try {
      const res = await fetch('/api/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'demap-actual',
          ...payload,
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to de-map actual container');
      return data;
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error de-mapping actual container');
    }
  }
);

// 13. Alter Container Identifier / Actual Container / Carrier Database-Wide
export const alterContainer = createAsyncThunk(
  'loadingPlan/alterContainer',
  async (
    payload: {
      oldContainer: string;
      newContainer?: string;
      containerNumber?: string;
      shippingLine?: string;
      warehouse?: string;
      loadingDate?: string;
      shippedTo?: string;
      autoSync?: boolean;
      etaBufferDays?: number;
      destinationDate?: string;
    },
    { rejectWithValue }
  ) => {
    try {
      const res = await fetch('/api/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'alter-container',
          ...payload,
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to alter container');
      return data;
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error altering container');
    }
  }
);

// 14. Delete Loading Plan / Container (supports unloadFirst to restore stock before delete)
export const deleteLoadingPlan = createAsyncThunk(
  'loadingPlan/deleteLoadingPlan',
  async (payload: { container: string; unloadFirst?: boolean }, { rejectWithValue }) => {
    try {
      const url = `/api/loading-plan?container=${encodeURIComponent(payload.container)}${payload.unloadFirst ? '&unloadFirst=true' : ''}`;
      const res = await fetch(url, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ container: payload.container, unloadFirst: payload.unloadFirst }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to delete loading plan');
      return { container: payload.container, message: data.message, unloadedFirst: payload.unloadFirst };
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error deleting loading plan');
    }
  }
);

// 15. Delete Warehouse (Supports process rule to delete all receipts first)
export const deleteWarehouse = createAsyncThunk(
  'loadingPlan/deleteWarehouse',
  async (payload: { name: string; deleteAllReceiptsFirst?: boolean }, { rejectWithValue }) => {
    try {
      const url = `/api/warehouse?name=${encodeURIComponent(payload.name)}${payload.deleteAllReceiptsFirst ? '&deleteAllReceiptsFirst=true' : ''}`;
      const res = await fetch(url, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: payload.name, deleteAllReceiptsFirst: payload.deleteAllReceiptsFirst }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to delete warehouse');
      return { name: payload.name, message: data.message, deleteAllReceiptsFirst: payload.deleteAllReceiptsFirst };
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error deleting warehouse');
    }
  }
);

// 16. Edit / Rename / Merge Warehouse (propagates database-wide)
export const updateWarehouse = createAsyncThunk(
  'loadingPlan/updateWarehouse',
  async (
    payload: {
      oldName: string;
      newName: string;
      code?: string;
      city?: string;
      address?: string;
      contact?: string;
      mergeWithExisting?: boolean;
    },
    { rejectWithValue }
  ) => {
    try {
      const res = await fetch('/api/warehouse', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to update warehouse');
      return data;
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error updating warehouse');
    }
  }
);
export const editWarehouse = updateWarehouse;

// 16b. Transfer Warehouse Goods
export const transferWarehouseGoods = createAsyncThunk(
  'loadingPlan/transferWarehouseGoods',
  async (
    payload: {
      fromWarehouse: string;
      toWarehouse: string;
      receipts?: string[];
      transferAll?: boolean;
    },
    { rejectWithValue, dispatch }
  ) => {
    try {
      const res = await fetch('/api/warehouse/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to transfer goods');
      dispatch(fetchWarehouseReceipts());
      dispatch(fetchLoadingPlans());
      return data;
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error transferring warehouse goods');
    }
  }
);

// 17. fetchUploadHistory
export const fetchUploadHistory = createAsyncThunk(
  'loadingPlan/fetchUploadHistory',
  async (
    params: { warehouse?: string; type?: string; status?: string } | undefined,
    { rejectWithValue }
  ) => {
    try {
      const query = new URLSearchParams();
      if (params?.warehouse && params.warehouse !== 'ALL') query.set('warehouse', params.warehouse);
      if (params?.type) query.set('type', params.type);
      if (params?.status) query.set('status', params.status);

      const res = await fetch(`/api/upload/history?${query.toString()}`);
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to fetch upload history');
      return data.history as UploadHistoryItem[];
    } catch (err: any) {
      return rejectWithValue(err.message || 'Failed to fetch upload history');
    }
  }
);

// 18. deleteUploadBatch
export const deleteUploadBatch = createAsyncThunk(
  'loadingPlan/deleteUploadBatch',
  async ({ uploadId }: { uploadId: string }, { rejectWithValue, dispatch }) => {
    try {
      const res = await fetch(`/api/upload/history?id=${encodeURIComponent(uploadId)}`, {
        method: 'DELETE',
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to delete upload batch');
      dispatch(fetchWarehouseReceipts());
      dispatch(fetchLoadingPlans());
      dispatch(fetchUploadHistory());
      return { uploadId, message: data.message };
    } catch (err: any) {
      return rejectWithValue(err.message || 'Failed to delete upload batch');
    }
  }
);

// 19. Save / Edit Rate of Goods and Cargo Breakdown (One or more items, CTN, CBM, Weight, Cost, Remarks)
export const saveRateOfGoods = createAsyncThunk(
  'loadingPlan/saveRateOfGoods',
  async (
    payload: {
      shipmentId?: string;
      receiptId?: string;
      receipt: string;
      container?: string;
      warehouse?: string;
      goodsItems: GoodsRateItem[];
      rate?: string;
      rateFixed?: boolean;
      totalCost?: number | string;
      remarks?: string;
      isLabblerGoods?: boolean;
    },
    { rejectWithValue }
  ) => {
    try {
      const res = await fetch('/api/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save-rate-of-goods',
          ...payload,
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to save rate of goods');
      return data;
    } catch (err: any) {
      return rejectWithValue(err.message || 'Error saving rate of goods');
    }
  }
);

export const loadingPlanSlice = createSlice({
  name: 'loadingPlan',
  initialState,
  reducers: {
    setSelectedWarehouse: (state, action: PayloadAction<string>) => {
      state.selectedWarehouse = action.payload;
    },
    setStatusFilter: (
      state,
      action: PayloadAction<'all' | 'Received' | 'Received in Warehouse' | 'Partially Loaded' | 'Fully Loaded' | 'Partially Delivered' | 'Delivered'>
    ) => {
      state.statusFilter = action.payload;
    },
    setSearchTerm: (state, action: PayloadAction<string>) => {
      state.searchTerm = action.payload;
    },
    setActivePlan: (state, action: PayloadAction<LoadingPlanItem | null>) => {
      state.activePlan = action.payload;
    },
    openSplitModal: (
      state,
      action: PayloadAction<{ receipt: WarehouseReceiptItem; targetContainer?: string }>
    ) => {
      state.activeReceiptForSplit = action.payload.receipt;
      state.targetContainerForSplit = action.payload.targetContainer || '';
      state.isSplitModalOpen = true;
      state.actionMessage = null;
    },
    closeSplitModal: (state) => {
      state.isSplitModalOpen = false;
      state.activeReceiptForSplit = null;
      state.targetContainerForSplit = '';
    },
    openAllotModal: (state, action: PayloadAction<LoadingPlanItem>) => {
      state.activePlanForAllot = action.payload;
      state.isAllotModalOpen = true;
      state.actionMessage = null;
    },
    closeAllotModal: (state) => {
      state.isAllotModalOpen = false;
      state.activePlanForAllot = null;
    },
    clearActionMessage: (state) => {
      state.actionMessage = null;
    },
  },
  extraReducers: (builder) => {
    // 1. fetchWarehouseReceipts
    builder.addCase(fetchWarehouseReceipts.pending, (state) => {
      state.loading = true;
      state.error = null;
    });
    builder.addCase(fetchWarehouseReceipts.fulfilled, (state, action) => {
      state.loading = false;
      state.receiptsPagination = action.payload.pagination;
      state.warehouseReceipts = action.payload.append
        ? [...state.warehouseReceipts, ...action.payload.receipts]
        : action.payload.receipts;
    });
    builder.addCase(fetchWarehouseReceipts.rejected, (state, action) => {
      state.loading = false;
      state.error = action.payload as string;
    });

    // 2. fetchLoadingPlans
    builder.addCase(fetchLoadingPlans.pending, (state) => {
      state.loading = true;
      state.error = null;
    });
    builder.addCase(fetchLoadingPlans.fulfilled, (state, action) => {
      state.loading = false;
      state.plansPagination = action.payload.pagination;
      state.loadingPlans = action.payload.append
        ? [...state.loadingPlans, ...action.payload.plans]
        : action.payload.plans;
      // Also refresh activePlan if open
      if (state.activePlan) {
        const found = state.loadingPlans.find((p) => p.container === state.activePlan?.container);
        if (found) state.activePlan = found;
      }
    });
    builder.addCase(fetchLoadingPlans.rejected, (state, action) => {
      state.loading = false;
      state.error = action.payload as string;
    });

    // 3. createLoadingPlan
    builder.addCase(createLoadingPlan.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(createLoadingPlan.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Loading plan created successfully',
      };
      if (action.payload.plan) {
        state.loadingPlans.unshift(action.payload.plan);
        state.activePlan = action.payload.plan;
      }
    });
    builder.addCase(createLoadingPlan.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to create loading plan',
      };
    });

    // 4. allocateReceiptSplit
    builder.addCase(allocateReceiptSplit.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(allocateReceiptSplit.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.isSplitModalOpen = false;
      state.activeReceiptForSplit = null;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Cargo quantity allocated successfully',
      };
      // Update receipt in local list (Scoped by _id and warehouse)
      if (action.payload.receipt) {
        const targetRec = action.payload.receipt;
        const idx = state.warehouseReceipts.findIndex(
          (r) => (targetRec._id && r._id === targetRec._id) ||
                 (r.receipt.toUpperCase() === targetRec.receipt.toUpperCase() &&
                  (!r.warehouse || !targetRec.warehouse || r.warehouse.toUpperCase() === targetRec.warehouse.toUpperCase()))
        );
        if (idx !== -1) {
          state.warehouseReceipts[idx] = targetRec;
        }
      }
    });
    builder.addCase(allocateReceiptSplit.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to allocate cargo',
      };
    });

    // 5. deallocateItem
    builder.addCase(deallocateItem.pending, (state) => {
      state.actionLoading = true;
    });
    builder.addCase(deallocateItem.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Item deallocated from loading plan',
      };
    });
    builder.addCase(deallocateItem.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to deallocate item',
      };
    });

    // 6. finalizeAndAllotContainer
    builder.addCase(finalizeAndAllotContainer.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(finalizeAndAllotContainer.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.isAllotModalOpen = false;
      state.activePlanForAllot = null;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Actual container number allotted successfully',
      };
      if (action.payload.plan) {
        const idx = state.loadingPlans.findIndex((p) => p.container === action.payload.plan.container);
        if (idx !== -1) {
          state.loadingPlans[idx] = action.payload.plan;
        }
        if (state.activePlan?.container === action.payload.plan.container) {
          state.activePlan = action.payload.plan;
        }
      }
    });
    builder.addCase(finalizeAndAllotContainer.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to allot container number',
      };
    });

    // 7. markContainerDelivered
    builder.addCase(markContainerDelivered.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(markContainerDelivered.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Container marked as delivered successfully',
      };
      if (action.payload.plan) {
        const idx = state.loadingPlans.findIndex((p) => p.container === action.payload.plan.container);
        if (idx !== -1) {
          state.loadingPlans[idx] = action.payload.plan;
        }
        if (state.activePlan?.container === action.payload.plan.container) {
          state.activePlan = action.payload.plan;
        }
      }
    });
    builder.addCase(markContainerDelivered.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to mark container as delivered',
      };
    });

    // 8. deleteWarehouseReceipt
    builder.addCase(deleteWarehouseReceipt.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(deleteWarehouseReceipt.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Warehouse receipt deleted successfully',
      };
      if (action.payload.id) {
        state.warehouseReceipts = state.warehouseReceipts.filter((r) => r._id !== action.payload.id);
      } else if (action.payload.receipt) {
        state.warehouseReceipts = state.warehouseReceipts.filter((r) => r.receipt !== action.payload.receipt);
      }
    });
    builder.addCase(deleteWarehouseReceipt.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to delete warehouse receipt',
      };
    });

    // 9. bulkDeleteWarehouseReceipts
    builder.addCase(bulkDeleteWarehouseReceipts.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(bulkDeleteWarehouseReceipts.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Selected warehouse receipts deleted successfully',
      };
      const deletedIds = new Set(action.payload.ids);
      const deletedReceipts = new Set(action.payload.receipts);
      state.warehouseReceipts = state.warehouseReceipts.filter((r) => {
        if (deletedIds.size > 0) return !deletedIds.has(r._id);
        return !deletedReceipts.has(r.receipt);
      });
    });
    builder.addCase(bulkDeleteWarehouseReceipts.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to bulk delete warehouse receipts',
      };
    });

    // 10. bulkEditWarehouseReceipts
    builder.addCase(bulkEditWarehouseReceipts.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(bulkEditWarehouseReceipts.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Warehouse receipts updated successfully',
      };
      if (action.payload.receipts && action.payload.receipts.length > 0) {
        const updatedMap = new Map(action.payload.receipts.map((r) => [r._id || r.receipt, r]));
        state.warehouseReceipts = state.warehouseReceipts.map((r) => {
          const updated = updatedMap.get(r._id) || updatedMap.get(r.receipt);
          return updated ? { ...r, ...updated } : r;
        });
      }
    });
    builder.addCase(bulkEditWarehouseReceipts.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to update warehouse receipts',
      };
    });

    // 11. editSingleWarehouseReceipt
    builder.addCase(editSingleWarehouseReceipt.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(editSingleWarehouseReceipt.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: `Warehouse receipt '${action.payload.receipt}' updated successfully`,
      };
      const idx = state.warehouseReceipts.findIndex(
        (r) => r._id === action.payload._id || r.receipt === action.payload.receipt
      );
      if (idx !== -1) {
        state.warehouseReceipts[idx] = action.payload;
      } else {
        state.warehouseReceipts.unshift(action.payload);
      }
    });
    builder.addCase(editSingleWarehouseReceipt.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to update warehouse receipt',
      };
    });

    // 12. demapActualContainer
    builder.addCase(demapActualContainer.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(demapActualContainer.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Actual carrier container unassigned successfully',
      };
      if (action.payload.plan) {
        const p = action.payload.plan;
        const idx = state.loadingPlans.findIndex((lp) => lp.container.toLowerCase() === p.container.toLowerCase());
        if (idx !== -1) {
          state.loadingPlans[idx] = { ...state.loadingPlans[idx], ...p, containerNumber: '', isFinalized: false, planStatus: 'Planning' };
        }
        if (state.activePlan && state.activePlan.container.toLowerCase() === p.container.toLowerCase()) {
          state.activePlan = { ...state.activePlan, ...p, containerNumber: '', isFinalized: false, planStatus: 'Planning' };
        }
      }
    });
    builder.addCase(demapActualContainer.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to de-map actual container',
      };
    });

    // 13. alterContainer
    builder.addCase(alterContainer.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(alterContainer.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Container altered successfully across database',
      };
      if (action.payload.plan) {
        const updated = action.payload.plan;
        const oldAlias = action.meta.arg.oldContainer;
        const idx = state.loadingPlans.findIndex(
          (lp) => lp.container.toLowerCase() === oldAlias.toLowerCase() || lp.container.toLowerCase() === updated.container.toLowerCase()
        );
        if (idx !== -1) {
          state.loadingPlans[idx] = { ...state.loadingPlans[idx], ...updated };
        }
        if (state.activePlan && (state.activePlan.container.toLowerCase() === oldAlias.toLowerCase() || state.activePlan.container.toLowerCase() === updated.container.toLowerCase())) {
          state.activePlan = { ...state.activePlan, ...updated };
        }
      }
    });
    builder.addCase(alterContainer.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to alter container',
      };
    });

    // 14. deleteLoadingPlan
    builder.addCase(deleteLoadingPlan.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(deleteLoadingPlan.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Loading plan deleted successfully',
      };
      state.loadingPlans = state.loadingPlans.filter(
        (p) => p.container.toLowerCase() !== action.payload.container.toLowerCase()
      );
      if (state.activePlan && state.activePlan.container.toLowerCase() === action.payload.container.toLowerCase()) {
        state.activePlan = null;
      }
    });
    builder.addCase(deleteLoadingPlan.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to delete loading plan',
      };
    });

    // 15. deleteWarehouse
    builder.addCase(deleteWarehouse.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(deleteWarehouse.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Warehouse deleted successfully',
      };
      if (state.selectedWarehouse.toLowerCase() === action.payload.name.toLowerCase()) {
        state.selectedWarehouse = 'ALL';
      }
    });
    builder.addCase(deleteWarehouse.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to delete warehouse',
      };
    });

    // 16. updateWarehouse
    builder.addCase(updateWarehouse.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(updateWarehouse.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Warehouse updated successfully',
      };
      const oldName = action.payload.oldName;
      const newName = action.payload.newName;
      if (state.selectedWarehouse && state.selectedWarehouse.toLowerCase() === oldName.toLowerCase()) {
        state.selectedWarehouse = newName;
      }
      state.warehouseReceipts.forEach((r) => {
        if (r.warehouse && r.warehouse.toLowerCase() === oldName.toLowerCase()) {
          r.warehouse = newName;
        }
      });
      state.loadingPlans.forEach((p) => {
        if (p.warehouse && p.warehouse.toLowerCase() === oldName.toLowerCase()) {
          p.warehouse = newName;
        }
      });
    });
    builder.addCase(updateWarehouse.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to update warehouse',
      };
    });

    // 16b. transferWarehouseGoods
    builder.addCase(transferWarehouseGoods.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(transferWarehouseGoods.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Goods transferred successfully',
      };
      const toWh = action.payload.toWarehouse;
      const fromWh = action.payload.fromWarehouse;
      if (toWh && fromWh) {
        state.warehouseReceipts.forEach((r) => {
          if (r.warehouse && r.warehouse.toLowerCase() === fromWh.toLowerCase()) {
            r.warehouse = toWh;
          }
        });
      }
    });
    builder.addCase(transferWarehouseGoods.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to transfer goods',
      };
    });

    // 17. fetchUploadHistory
    builder.addCase(fetchUploadHistory.pending, (state) => {
      state.uploadHistoryLoading = true;
    });
    builder.addCase(fetchUploadHistory.fulfilled, (state, action) => {
      state.uploadHistoryLoading = false;
      state.uploadHistory = action.payload;
    });
    builder.addCase(fetchUploadHistory.rejected, (state) => {
      state.uploadHistoryLoading = false;
    });

    // 18. deleteUploadBatch
    builder.addCase(deleteUploadBatch.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(deleteUploadBatch.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Upload batch deleted successfully',
      };
      // Mark as deleted in local state
      state.uploadHistory = state.uploadHistory.map((u) =>
        u.uploadId === action.payload.uploadId
          ? { ...u, status: 'Deleted', deletedAt: new Date().toISOString() }
          : u
      );
    });
    builder.addCase(deleteUploadBatch.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to delete upload batch',
      };
    });

    // 19. saveRateOfGoods
    builder.addCase(saveRateOfGoods.pending, (state) => {
      state.actionLoading = true;
      state.actionMessage = null;
    });
    builder.addCase(saveRateOfGoods.fulfilled, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'success',
        text: action.payload.message || 'Rate of goods and details saved successfully!',
      };

      const updated = action.payload.shipment;
      if (updated) {
        // Update in activePlan.items
        if (state.activePlan && state.activePlan.items) {
          state.activePlan.items = state.activePlan.items.map((item) => {
            const matchesId = updated._id && String(item._id) === String(updated._id);
            const matchesReceipt =
              item.receipt &&
              updated.receipt &&
              item.receipt.trim().toUpperCase() === updated.receipt.trim().toUpperCase() &&
              (!updated.container || (item.container && item.container.trim().toUpperCase() === updated.container.trim().toUpperCase()));
            if (matchesId || matchesReceipt) {
              return {
                ...item,
                rate: updated.rate !== undefined ? updated.rate : item.rate,
                rateFixed: updated.rateFixed !== undefined ? updated.rateFixed : item.rateFixed,
                totalCost: updated.totalCost !== undefined ? updated.totalCost : item.totalCost,
                cost: updated.cost !== undefined ? updated.cost : item.cost,
                remarks: updated.remarks !== undefined ? updated.remarks : item.remarks,
                isLabblerGoods: updated.isLabblerGoods !== undefined ? updated.isLabblerGoods : item.isLabblerGoods,
                goodsItems: updated.goodsItems || item.goodsItems,
              };
            }
            return item;
          });
        }

        // Update in loadingPlans
        state.loadingPlans = state.loadingPlans.map((plan) => {
          if (!plan.items) return plan;
          return {
            ...plan,
            items: plan.items.map((item) => {
              const matchesId = updated._id && String(item._id) === String(updated._id);
              const matchesReceipt =
                item.receipt &&
                updated.receipt &&
                item.receipt.trim().toUpperCase() === updated.receipt.trim().toUpperCase() &&
                (!updated.container || (item.container && item.container.trim().toUpperCase() === updated.container.trim().toUpperCase()));
              if (matchesId || matchesReceipt) {
                return {
                  ...item,
                  rate: updated.rate !== undefined ? updated.rate : item.rate,
                  rateFixed: updated.rateFixed !== undefined ? updated.rateFixed : item.rateFixed,
                  totalCost: updated.totalCost !== undefined ? updated.totalCost : item.totalCost,
                  cost: updated.cost !== undefined ? updated.cost : item.cost,
                  remarks: updated.remarks !== undefined ? updated.remarks : item.remarks,
                  isLabblerGoods: updated.isLabblerGoods !== undefined ? updated.isLabblerGoods : item.isLabblerGoods,
                  goodsItems: updated.goodsItems || item.goodsItems,
                };
              }
              return item;
            }),
          };
        });

        // Also update matching warehouseReceipts
        state.warehouseReceipts = state.warehouseReceipts.map((r) => {
          if (updated.receipt && r.receipt && r.receipt.trim().toUpperCase() === updated.receipt.trim().toUpperCase()) {
            return {
              ...r,
              rate: updated.rate !== undefined ? updated.rate : r.rate,
              rateFixed: updated.rateFixed !== undefined ? updated.rateFixed : r.rateFixed,
              totalCost: updated.totalCost !== undefined ? updated.totalCost : r.totalCost,
              cost: updated.cost !== undefined ? updated.cost : r.cost,
              remarks: updated.remarks !== undefined ? updated.remarks : r.remarks,
              isLabblerGoods: updated.isLabblerGoods !== undefined ? updated.isLabblerGoods : r.isLabblerGoods,
              goodsItems: updated.goodsItems || r.goodsItems,
            };
          }
          return r;
        });
      }
    });
    builder.addCase(saveRateOfGoods.rejected, (state, action) => {
      state.actionLoading = false;
      state.actionMessage = {
        type: 'error',
        text: (action.payload as string) || 'Failed to save rate of goods',
      };
    });
  },
});

export const {
  setSelectedWarehouse,
  setStatusFilter,
  setSearchTerm,
  setActivePlan,
  openSplitModal,
  closeSplitModal,
  openAllotModal,
  closeAllotModal,
  clearActionMessage,
} = loadingPlanSlice.actions;

export default loadingPlanSlice.reducer;
