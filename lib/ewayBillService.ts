import Seller from '@/models/Seller';
import EwayCredential from '@/models/EwayCredential';
import { sanitizeVehicleNumber } from './ewayBillJson';

export { sanitizeVehicleNumber };

/**
 * Helper to resolve GSTIN credentials from sellerId, credentialId, or active default seller
 */
export async function resolveEwayCredentials(params: {
  sellerId?: string;
  credentialId?: string;
  gstin?: string;
  gstin_username?: string;
  password?: string;
  fromPlace?: string;
  fromPincode?: string;
  fromStateCode?: string;
}) {
  let gstin = (params.gstin || '').trim().toUpperCase();
  let gstin_username = (params.gstin_username || '').trim();
  let password = (params.password || '').trim();
  let fromPlace = (params.fromPlace || 'Delhi').trim();
  let fromPincode = (params.fromPincode || '').trim();
  let fromStateCode = (params.fromStateCode || '07').trim();
  let sellerName = '';

  const targetId = params.sellerId || params.credentialId;
  if (targetId) {
    const seller = await Seller.findById(targetId);
    if (seller) {
      sellerName = seller.name;
      gstin = seller.gstin || gstin;
      gstin_username = seller.ewayApiUsername || gstin_username;
      password = seller.ewayApiPassword || password;
      fromPlace = seller.dispatchCity || seller.city || fromPlace;
      fromPincode = seller.dispatchPincode || seller.pincode || fromPincode;
      fromStateCode = seller.dispatchStateCode || seller.stateCode || fromStateCode;
    } else {
      const saved = await EwayCredential.findById(targetId);
      if (saved) {
        sellerName = saved.label;
        gstin = saved.gstin;
        gstin_username = saved.gstin_username;
        password = saved.password || password;
        fromPlace = saved.fromPlace || fromPlace;
        fromPincode = saved.fromPincode || fromPincode;
        fromStateCode = String(saved.fromStateCode || fromStateCode);
      }
    }
  }

  // 1b. Match by explicit GSTIN when caller passed gstin without sellerId (never pair GSTIN A with Seller B's username!)
  if (gstin && (!gstin_username || !password)) {
    const matchedSeller = await Seller.findOne({
      gstin,
      ewayApiUsername: { $exists: true, $ne: '' },
      ewayApiPassword: { $exists: true, $ne: '' },
    }).lean().catch(() => null) as any;
    if (matchedSeller) {
      sellerName = sellerName || matchedSeller.name;
      gstin_username = gstin_username || matchedSeller.ewayApiUsername || '';
      password = password || matchedSeller.ewayApiPassword || '';
      fromPlace = fromPlace || matchedSeller.dispatchCity || matchedSeller.city || 'Delhi';
      fromPincode = fromPincode || matchedSeller.dispatchPincode || matchedSeller.pincode || '';
      fromStateCode = fromStateCode || matchedSeller.dispatchStateCode || matchedSeller.stateCode || '07';
    }
  }

  // Fallback to active seller only if still missing credentials
  if (!gstin || !gstin_username || !password) {
    const activeSeller = await Seller.findOne({
      ewayApiUsername: { $exists: true, $ne: '' },
      ewayApiPassword: { $exists: true, $ne: '' }
    }).sort({ updatedAt: -1 });

    if (activeSeller) {
      sellerName = sellerName || activeSeller.name;
      gstin = gstin || activeSeller.gstin || '';
      gstin_username = gstin_username || activeSeller.ewayApiUsername || '';
      password = password || activeSeller.ewayApiPassword || '';
      fromPlace = fromPlace || activeSeller.dispatchCity || activeSeller.city || 'Delhi';
      fromPincode = fromPincode || activeSeller.dispatchPincode || activeSeller.pincode || '';
      fromStateCode = fromStateCode || activeSeller.dispatchStateCode || activeSeller.stateCode || '07';
    }
  }

  return {
    gstin,
    gstin_username,
    password,
    fromPlace,
    fromPincode,
    fromStateCode,
    sellerName
  };
}

/**
 * Test E-Way Bill Portal API Credentials for free (0 credits)
 * POST /v1/ewaybill/credentials/test
 */
export async function testEwayCredentials(params: {
  gstin: string;
  gstin_username: string;
  password?: string;
}): Promise<{
  success: boolean;
  message?: string;
  error?: string;
}> {
  const { gstin, gstin_username, password } = params;

  if (!gstin || !gstin_username || !password) {
    return { success: false, error: 'GSTIN, API Username, and API Password are required.' };
  }

  try {
    const apiKey = getGstinApiKey();
    const res = await fetch(`${GSTIN_API_BASE}/v1/ewaybill/credentials/test`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        gstin: gstin.trim().toUpperCase(),
        gstin_username: gstin_username.trim(),
        password: password.trim(),
      }),
      cache: 'no-store',
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      return {
        success: false,
        error: data.error || data.message || `Credentials test failed (${res.status}). Ensure GSP is set to 'Chartered Information Systems Private Limited'.`,
      };
    }

    return {
      success: true,
      message: data.message || '✓ API Credentials verified successfully! Portal access is active without OTP.',
    };
  } catch (error: any) {
    return { success: false, error: error?.message || 'Failed to verify portal credentials.' };
  }
}

/**
 * Service for GSTIN API (https://www.gstinapi.in)
 * Handles E-Way Bill pre-validation (free), generation, PDF download, and credit tracking.
 */

export const GSTIN_API_BASE = 'https://www.gstinapi.in';

export function getGstinApiKey(): string {
  return (process.env.GSTIN_API_KEY || 'gak_43f6384b15ee4671bfe06f7fe8b92638').trim();
}


/**
 * Check Developer Credit Stats from gstinapi.in
 */
export async function getGstinCreditStats(): Promise<{
  success: boolean;
  total_calls?: number;
  credits_used?: number | null;
  credits_remaining?: number;
  raw?: any;
  error?: string;
}> {
  try {
    const apiKey = getGstinApiKey();
    const res = await fetch(`${GSTIN_API_BASE}/v1/gstin/stats/me`, {
      method: 'GET',
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      cache: 'no-store',
    });

    if (!res.ok) {
      const errText = await res.text();
      return { success: false, error: `Stats API error (${res.status}): ${errText}` };
    }

    const data = await res.json();
    return {
      success: true,
      total_calls: data.total_calls ?? 0,
      credits_used: data.credits_used,
      credits_remaining: data.credits_remaining,
      raw: data,
    };
  } catch (error: any) {
    return { success: false, error: error?.message || 'Failed to fetch credit stats' };
  }
}

/**
 * Free Pre-Validation of E-Way Bill (Costs 0 credits).
 * Checks document number, date rules, GSTIN formats, pincodes, HSNs, vehicle numbers.
 */
export async function validateEwayBillPayload(payload: Record<string, any>): Promise<{
  success: boolean;
  valid: boolean;
  errors?: Array<{ severity: string; field: string; code: string; message: string; fix?: string }>;
  warnings?: Array<{ severity: string; field: string; code: string; message: string; fix?: string }>;
  charged: number;
  error?: string;
}> {
  try {
    const apiKey = getGstinApiKey();

    // Auto-sanitize vehicle number and mandatory NIC transactionType / transMode fields
    if (payload.vehicleNo) {
      payload.vehicleNo = sanitizeVehicleNumber(payload.vehicleNo);
    }
    if (!payload.vehicleType && payload.vehicleNo) {
      payload.vehicleType = 'R'; // Regular cargo
    }
    payload.transactionType = Number(payload.transactionType || payload.transType || 1) || 1;
    payload.transType = payload.transactionType;
    if (!payload.transMode) {
      payload.transMode = '1';
    }
    if (!payload.actFromStateCode) {
      payload.actFromStateCode = Number(payload.actualFromStateCode || payload.fromStateCode || 7) || 7;
    }
    if (!payload.actualFromStateCode) {
      payload.actualFromStateCode = payload.actFromStateCode;
    }
    if (!payload.actToStateCode) {
      payload.actToStateCode = Number(payload.actualToStateCode || payload.toStateCode || 7) || 7;
    }
    if (!payload.actualToStateCode) {
      payload.actualToStateCode = payload.actToStateCode;
    }

    const res = await fetch(`${GSTIN_API_BASE}/v1/ewaybill/validate`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ payload }),
      cache: 'no-store',
    });

    const data = await res.json();
    if (!res.ok && !data.errors) {
      return {
        success: false,
        valid: false,
        charged: 0,
        error: data.error || data.message || `Validation error HTTP ${res.status}`,
      };
    }

    return {
      success: true,
      valid: Boolean(data.valid),
      errors: data.errors || [],
      warnings: data.warnings || [],
      charged: 0,
    };
  } catch (error: any) {
    return {
      success: false,
      valid: false,
      charged: 0,
      error: error?.message || 'Failed to contact validation endpoint',
    };
  }
}

export interface IGenerateEwayBillParams {
  gstin: string;
  gstin_username: string;
  password?: string;
  payload: Record<string, any>;
  test_mode?: boolean;
}

/**
 * Generate E-Way Bill on Government Network via gstinapi.in.
 * Optimized for Credit Usage:
 * 1. Sanitizes inputs
 * 2. Runs free pre-validation to avoid wasting credits on malformed payloads
 * 3. Handles safe retries
 */
export async function generateEwayBill(params: IGenerateEwayBillParams): Promise<{
  success: boolean;
  ewaybill_no?: string;
  ewaybill_date?: string;
  valid_upto?: string;
  doc_no?: string;
  distance_km?: string;
  already_existed?: boolean;
  credits_remaining?: number;
  test_mode?: boolean;
  message?: string;
  error?: string;
  validationErrors?: any[];
}> {
  const { gstin, gstin_username, password, payload, test_mode } = params;

  if (!gstin || !gstin_username) {
    return {
      success: false,
      error: 'GSTIN and E-Way Bill Portal API Username are required.',
    };
  }

  // Sanitize vehicle number & mandatory NIC transactionType in payload
  if (payload.vehicleNo) {
    payload.vehicleNo = sanitizeVehicleNumber(payload.vehicleNo);
  }
  if (!payload.vehicleType && payload.vehicleNo) {
    payload.vehicleType = 'R';
  }
  if (payload.vehicleNo && !payload.transMode) {
    payload.transMode = '1'; // 1: Road (mandatory by NIC specs when vehicleNo is provided)
  }
  payload.transactionType = Number(payload.transactionType || payload.transType || 1) || 1;
  payload.transType = payload.transactionType;
  if (!payload.actFromStateCode) {
    payload.actFromStateCode = Number(payload.actualFromStateCode || payload.fromStateCode || 7) || 7;
  }
  if (!payload.actualFromStateCode) payload.actualFromStateCode = payload.actFromStateCode;
  if (!payload.actToStateCode) {
    payload.actToStateCode = Number(payload.actualToStateCode || payload.toStateCode || 7) || 7;
  }
  if (!payload.actualToStateCode) payload.actualToStateCode = payload.actToStateCode;

  // Pre-validate first for free (0 credits) to protect user's balance
  if (!test_mode) {
    const valResult = await validateEwayBillPayload(payload);
    if (valResult.errors && valResult.errors.length > 0) {
      const topError = valResult.errors[0];
      return {
        success: false,
        error: `Pre-validation failed: ${topError.message}${topError.fix ? ` (${topError.fix})` : ''}`,
        validationErrors: valResult.errors,
      };
    }
  }

  try {
    const apiKey = getGstinApiKey();
    const reqBody: any = {
      gstin: gstin.trim().toUpperCase(),
      gstin_username: gstin_username.trim(),
      password: (password || '').trim(),
      payload,
    };

    if (test_mode) {
      reqBody.test_mode = true;
    }

    let res = await fetch(`${GSTIN_API_BASE}/v1/ewaybill`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(reqBody),
      cache: 'no-store',
    });

    let data = await res.json();

    // Auto-heal NIC pincode distance tolerance error ("The distance between the pincodes given is too high or low"):
    // Retrying with transDistance = 0 lets NIC portal auto-calculate the exact allowed road distance!
    const rawErr = String(data?.error || data?.message || '');
    if ((!res.ok || !data.success) && /distance\s+between\s+the\s+pincodes|too\s+high\s+or\s+low/i.test(rawErr) && Number(payload.transDistance) !== 0) {
      reqBody.payload = { ...payload, transDistance: 0 };
      res = await fetch(`${GSTIN_API_BASE}/v1/ewaybill`, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(reqBody),
        cache: 'no-store',
      });
      data = await res.json();
    }

    if (!res.ok || !data.success) {
      const errMsg =
        data.error ||
        data.message ||
        (Array.isArray(data.errors) && data.errors.map((e: any) => e.message || e).join(', ')) ||
        `E-Way Bill generation failed (${res.status})`;
      return {
        success: false,
        error: errMsg,
        credits_remaining: data.credits_remaining,
      };
    }

    return {
      success: true,
      ewaybill_no: data.ewaybill_no,
      ewaybill_date: data.ewaybill_date,
      valid_upto: data.valid_upto,
      doc_no: data.doc_no,
      distance_km: data.distance_km,
      already_existed: Boolean(data.already_existed),
      credits_remaining: data.credits_remaining,
      test_mode: Boolean(data.test_mode),
      message: data.message,
    };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || 'Error occurred while connecting to E-Way Bill network',
    };
  }
}

/**
 * Fetch Official E-Way Bill PDF
 */
export async function fetchEwayBillPdf(params: {
  gstin: string;
  gstin_username: string;
  password?: string;
  ewaybill_no: string;
  print_type?: 'detailed' | 'regular';
  test_mode?: boolean;
}): Promise<{
  success: boolean;
  pdf_base64?: string;
  error?: string;
}> {
  const { gstin, gstin_username, password, ewaybill_no, print_type = 'detailed', test_mode } = params;

  if (!ewaybill_no) {
    return { success: false, error: 'E-Way Bill Number is required.' };
  }

  try {
    const apiKey = getGstinApiKey();
    const res = await fetch(`${GSTIN_API_BASE}/v1/ewaybill/pdf`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        gstin: (gstin || '').trim().toUpperCase(),
        gstin_username: (gstin_username || '').trim(),
        password: (password || '').trim(),
        ewaybill_no: String(ewaybill_no).trim(),
        print_type,
        format: 'base64',
        test_mode: Boolean(test_mode),
      }),
      cache: 'no-store',
    });

    const data = await res.json();
    if (!res.ok || !data.pdf_base64) {
      return {
        success: false,
        error: data.error || data.message || 'Failed to download E-Way Bill PDF',
      };
    }

    return {
      success: true,
      pdf_base64: data.pdf_base64,
    };
  } catch (error: any) {
    return { success: false, error: error?.message || 'Error downloading PDF' };
  }
}

/**
 * Update Vehicle / Part-B transit details on an active E-Way Bill (Breakdown, Transshipment, etc.)
 * POST /v1/ewaybill/update-vehicle
 */
export async function updateEwayBillVehicle(params: {
  gstin: string;
  gstin_username: string;
  password?: string;
  ewaybill_no: string;
  vehicle_no: string;
  from_place: string;
  from_state: number;
  reason_code: string; // 1: Break Down, 2: Transhipment, 3: Others, 4: First Time
  trans_mode?: string; // 1: Road (default), 2: Rail, 3: Air, 4: Ship
  trans_doc_no?: string;
  trans_doc_date?: string;
  remarks?: string;
  test_mode?: boolean;
}): Promise<{
  success: boolean;
  message?: string;
  valid_upto?: string;
  credits_remaining?: number;
  error?: string;
}> {
  const {
    gstin,
    gstin_username,
    password,
    ewaybill_no,
    vehicle_no,
    from_place,
    from_state,
    reason_code,
    trans_mode = '1',
    trans_doc_no,
    trans_doc_date,
    remarks,
    test_mode,
  } = params;

  if (!ewaybill_no || !vehicle_no) {
    return { success: false, error: 'E-Way Bill Number and new Vehicle Number are required.' };
  }

  try {
    const apiKey = getGstinApiKey();
    const cleanVehicle = sanitizeVehicleNumber(vehicle_no);

    const reqBody: any = {
      gstin: (gstin || '').trim().toUpperCase(),
      gstin_username: (gstin_username || '').trim(),
      password: (password || '').trim(),
      ewaybill_no: String(ewaybill_no).trim(),
      vehicle_no: cleanVehicle,
      from_place: (from_place || 'Delhi').trim(),
      from_state: Number(from_state) || 7,
      reason_code: String(reason_code || '2'),
      trans_mode: String(trans_mode || '1'),
    };

    if (trans_doc_no) reqBody.trans_doc_no = String(trans_doc_no).trim();
    if (trans_doc_date) reqBody.trans_doc_date = String(trans_doc_date).trim();
    if (remarks) reqBody.remarks = String(remarks).trim();
    if (test_mode) reqBody.test_mode = true;

    const res = await fetch(`${GSTIN_API_BASE}/v1/ewaybill/update-vehicle`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(reqBody),
      cache: 'no-store',
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      return {
        success: false,
        error: data.error || data.message || `Failed to update vehicle (${res.status})`,
        credits_remaining: data.credits_remaining,
      };
    }

    return {
      success: true,
      message: data.message || `Vehicle ${cleanVehicle} updated successfully on E-Way Bill ${ewaybill_no}`,
      valid_upto: data.valid_upto,
      credits_remaining: data.credits_remaining,
    };
  } catch (error: any) {
    return { success: false, error: error?.message || 'Failed to update vehicle on government portal' };
  }
}

/**
 * Cancel an active E-Way Bill (Allowed within 24 hours of generation)
 * POST /v1/ewaybill/cancel
 */
export async function cancelEwayBill(params: {
  gstin: string;
  gstin_username: string;
  password?: string;
  ewaybill_no: string;
  cancel_reason_code: number | string; // 1: Duplicate, 2: Order Cancelled, 3: Data Entry Error, 4: Others
  cancel_remarks: string;
  test_mode?: boolean;
}): Promise<{
  success: boolean;
  message?: string;
  cancel_date?: string;
  credits_remaining?: number;
  error?: string;
}> {
  const { gstin, gstin_username, password, ewaybill_no, cancel_reason_code, cancel_remarks, test_mode } = params;

  if (!ewaybill_no) {
    return { success: false, error: 'E-Way Bill Number is required for cancellation.' };
  }
  if (!cancel_remarks) {
    return { success: false, error: 'Cancellation remarks are mandatory.' };
  }

  try {
    const apiKey = getGstinApiKey();
    const reqBody: any = {
      gstin: (gstin || '').trim().toUpperCase(),
      gstin_username: (gstin_username || '').trim(),
      password: (password || '').trim(),
      ewaybill_no: String(ewaybill_no).trim(),
      cancel_reason_code: Number(cancel_reason_code) || 2,
      cancel_remarks: String(cancel_remarks).trim(),
    };
    if (test_mode) reqBody.test_mode = true;

    const res = await fetch(`${GSTIN_API_BASE}/v1/ewaybill/cancel`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(reqBody),
      cache: 'no-store',
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      return {
        success: false,
        error: data.error || data.message || `Failed to cancel E-Way Bill (${res.status})`,
        credits_remaining: data.credits_remaining,
      };
    }

    return {
      success: true,
      message: data.message || `E-Way Bill ${ewaybill_no} cancelled successfully.`,
      cancel_date: data.cancel_date,
      credits_remaining: data.credits_remaining,
    };
  } catch (error: any) {
    return { success: false, error: error?.message || 'Failed to cancel E-Way Bill on government portal' };
  }
}

/**
 * Assign or Update Transporter ID on an active E-Way Bill
 * POST /v1/ewaybill/update-transporter
 */
export async function updateEwayBillTransporter(params: {
  gstin: string;
  gstin_username: string;
  password?: string;
  ewaybill_no: string;
  transporter_id: string;
  test_mode?: boolean;
}): Promise<{
  success: boolean;
  message?: string;
  credits_remaining?: number;
  error?: string;
}> {
  const { gstin, gstin_username, password, ewaybill_no, transporter_id, test_mode } = params;

  if (!ewaybill_no || !transporter_id) {
    return { success: false, error: 'E-Way Bill Number and new Transporter ID are required.' };
  }

  try {
    const apiKey = getGstinApiKey();
    const reqBody: any = {
      gstin: (gstin || '').trim().toUpperCase(),
      gstin_username: (gstin_username || '').trim(),
      password: (password || '').trim(),
      ewaybill_no: String(ewaybill_no).trim(),
      transporter_id: String(transporter_id).trim().toUpperCase(),
    };
    if (test_mode) reqBody.test_mode = true;

    const res = await fetch(`${GSTIN_API_BASE}/v1/ewaybill/update-transporter`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(reqBody),
      cache: 'no-store',
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      return {
        success: false,
        error: data.error || data.message || `Failed to update transporter (${res.status})`,
        credits_remaining: data.credits_remaining,
      };
    }

    return {
      success: true,
      message: data.message || `Transporter updated to ${transporter_id} on E-Way Bill ${ewaybill_no}`,
      credits_remaining: data.credits_remaining,
    };
  } catch (error: any) {
    return { success: false, error: error?.message || 'Failed to update transporter on government portal' };
  }
}

/**
 * Extend E-Way Bill Validity Period
 * POST /v1/ewaybill/extend-validity
 * NIC allows extension within 8 hours before or after expiry
 */
export async function extendEwayBillValidity(params: {
  gstin: string;
  gstin_username: string;
  password?: string;
  ewaybill_no: string;
  from_place: string;
  from_state: number;
  from_pincode: number | string;
  remaining_distance: number;
  extension_reason_code?: number; // 1 Natural Calamity, 2 Law & Order, 4 Transshipment, 5 Accident, 99 Others
  extension_remark?: string;
  consignment_status?: 'M' | 'T'; // M: in movement, T: in transit
  vehicle_no?: string;
  transit_type?: 'R' | 'W' | 'O';
  test_mode?: boolean;
}): Promise<{
  success: boolean;
  ewaybill_no?: string;
  updated_date?: string;
  valid_upto?: string;
  message?: string;
  credits_remaining?: number;
  error?: string;
}> {
  const {
    gstin,
    gstin_username,
    password,
    ewaybill_no,
    from_place,
    from_state,
    from_pincode,
    remaining_distance,
    extension_reason_code = 4,
    extension_remark = 'Extended validity due to transit and transshipment delay',
    consignment_status = 'M',
    vehicle_no,
    transit_type = 'R',
    test_mode,
  } = params;

  if (!ewaybill_no) {
    return { success: false, error: 'E-Way Bill Number is required for validity extension.' };
  }

  try {
    const apiKey = getGstinApiKey();
    const reqBody: any = {
      gstin: (gstin || '').trim().toUpperCase(),
      gstin_username: (gstin_username || '').trim(),
      password: (password || '').trim(),
      ewaybill_no: String(ewaybill_no).trim(),
      from_place: (from_place || 'Delhi').trim(),
      from_state: Number(from_state) || 7,
      from_pincode: Number(from_pincode) || 110006,
      remaining_distance: Number(remaining_distance) || 100,
      extension_reason_code: Number(extension_reason_code) || 4,
      extension_remark: String(extension_remark).trim(),
      consignment_status: consignment_status === 'T' ? 'T' : 'M',
    };

    if (reqBody.consignment_status === 'M') {
      reqBody.vehicle_no = sanitizeVehicleNumber(vehicle_no || 'DL01AB1234');
    } else {
      reqBody.transit_type = transit_type || 'R';
    }

    if (test_mode) reqBody.test_mode = true;

    const res = await fetch(`${GSTIN_API_BASE}/v1/ewaybill/extend-validity`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(reqBody),
      cache: 'no-store',
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      return {
        success: false,
        error: data.error || data.message || `Failed to extend E-Way Bill validity (${res.status})`,
        credits_remaining: data.credits_remaining,
      };
    }

    return {
      success: true,
      ewaybill_no: data.ewaybill_no || ewaybill_no,
      updated_date: data.updated_date,
      valid_upto: data.valid_upto,
      message: data.message || `E-Way Bill ${ewaybill_no} validity extended successfully until ${data.valid_upto || 'extended date'}`,
      credits_remaining: data.credits_remaining,
    };
  } catch (error: any) {
    return { success: false, error: error?.message || 'Failed to extend E-Way Bill validity on government portal' };
  }
}

