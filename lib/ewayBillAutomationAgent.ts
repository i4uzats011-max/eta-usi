/**
 * Automated E-Way Bill Cancellation & Validity Extension Agent: PERMANENTLY REMOVED.
 *
 * Policy:
 * - No AI agent, background timer, or automated job may cancel or extend any E-Way Bill.
 * - Only an authenticated, authorized human operator may cancel (GST Rule 138(9): within
 *   24 hours of generation) or extend validity (GST Rule 138(10): within 8 hours before
 *   or after expiry) manually via /api/billing/ewaybill.
 */

export interface IScheduleCancelParams {
  billId: string;
  cancelAt: Date | string;
  reasonCode?: string;
  remarks?: string;
}

export interface IScheduleExtendParams {
  billId: string;
  extendAt: Date | string;
  remainingDistance?: number;
  reasonCode?: number;
  remarks?: string;
  vehicleNo?: string;
}

export function isEwayAutoCancelEnabled(): boolean {
  return false;
}

export function isEwayAutoExtendEnabled(): boolean {
  return false;
}

export async function runPendingEwayAutomations(): Promise<{
  cancelledCount: number;
  extendedCount: number;
  results: Array<{ ewbNo: string; action: string; success: boolean; message?: string }>;
}> {
  return { cancelledCount: 0, extendedCount: 0, results: [] };
}

export async function scheduleAutoCancel(_params: IScheduleCancelParams): Promise<never> {
  throw new Error(
    'Automated E-Way Bill cancellation has been permanently removed. Only an authorized person can cancel manually within 24 hours of generation (GST Rule 138(9)).'
  );
}

export async function scheduleAutoExtend(_params: IScheduleExtendParams): Promise<never> {
  throw new Error(
    'Automated E-Way Bill validity extension has been permanently removed. Only an authorized person can extend manually within 8 hours before or after expiry (GST Rule 138(10)).'
  );
}

/**
 * Clears any legacy in-memory automation interval and guarantees no background timer runs.
 */
export function ensureAutomationTimerRunning() {
  if (typeof global !== 'undefined' && (global as any).__ewayAutomationInterval) {
    clearInterval((global as any).__ewayAutomationInterval);
    (global as any).__ewayAutomationInterval = null;
  }
}
