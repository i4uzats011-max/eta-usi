'use client';

import React from 'react';
import LiveAutoLoadingPlanPanel from '@/components/LiveAutoLoadingPlanPanel';

export type PredictorAnalyticsSection =
  | 'risk-analysis'
  | 'warehouse-stock'
  | 'if-loaded'
  | 'fifo-time'
  | 'model-learning'
  | 'scenarios';

interface MlLoadingPlanPredictorProps {
  readOnly?: boolean;
  canApplyToDb?: boolean;
  onPlanApplied?: () => void;
  onOpenPlansTab?: () => void;
  onOpenAnalyticsTab?: (section?: PredictorAnalyticsSection) => void;
  onSendPlanToClearance?: (plan: any) => void;
}

/**
 * Clean Redesigned Loading Plan Tab:
 * - Zero legacy sliders, zero manual freezing, zero EP1..EP18 clutter.
 * - Live auto-updated 40ft container plans (68 CBM mandatory, systematic weight balance <= 28T).
 * - Warehouse-wise by default (manual Mix Warehouses opt-in).
 * - Exception-only split preference + learned ratios from existing finalized loading plans.
 * - Color-coded Safe -> Risky UI table & multi-sheet Excel (Sheet 1 All Plans + Sheet-Wise Tabs).
 */
export default function MlLoadingPlanPredictor({
  readOnly = false,
  onOpenAnalyticsTab,
  onSendPlanToClearance,
}: MlLoadingPlanPredictorProps) {
  return (
    <LiveAutoLoadingPlanPanel
      readOnly={readOnly}
      onOpenAnalyticsTab={onOpenAnalyticsTab ? () => onOpenAnalyticsTab('risk-analysis') : undefined}
      onSendPlanToClearance={onSendPlanToClearance}
    />
  );
}
