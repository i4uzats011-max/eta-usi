import type { MongooseEncryptPluginOptions } from './mongooseEncryptPlugin';

/**
 * Central Full-Field E2EE + Blind Index Configuration for all 40 MongoDB Models.
 *
 * Design principles:
 * - Every sensitive business, PII, financial, party, marka, item/commodity,
 *   clearance document, image/PDF, credential, message, location, visitor IP,
 *   and ML payload field is encrypted with AES-256-GCM (`enc:v1:...`).
 * - Unique index keys (`receipt`, `container`, `billNumber`, `username`, `token`,
 *   `modelKey`, etc.) and structural filter/sort fields (`status`, `warehouse`,
 *   dates, numeric quantities) remain indexable so app search, aggregations,
 *   and ML pipelines stay fast and 100% compatible.
 * - `blindIndexFields` maintain deterministic HMAC-SHA256 hashes (`<field>_bidx`)
 *   for fast exact-match queries on encrypted fields.
 */
export const MODEL_ENCRYPTION_CONFIG: Record<string, MongooseEncryptPluginOptions> = {
  AccountingLedger: {
    fields: [
      'ledgerName',
      'partyName',
      'mobileNo',
      'alternateMobileNo',
      'secondaryMobileNos',
      'defaultMarkas',
      'gstin',
      'address',
      'notes',
      'preferredWhatsappChatKey',
    ],
    blindIndexFields: ['ledgerName', 'mobileNo', 'gstin'],
  },

  AccountingReceiptMapping: {
    fields: [
      'marks',
      'ledgerName',
      'mobileNo',
      'commodity',
      'remarks',
    ],
    blindIndexFields: ['marks', 'mobileNo'],
  },

  AccountingVoucher: {
    fields: [
      'ledgerName',
      'mobileNo',
      'referenceNo',
      'narration',
    ],
    blindIndexFields: ['mobileNo', 'referenceNo'],
  },

  AiCommodityBisCache: {
    fields: ['sampleName', 'bisStandard', 'reasonSimple', 'chinaRuleSimple', 'indiaRuleSimple'],
  },

  ApiUsageLog: {
    fields: ['errorMessage'],
    mixedFields: ['metadata'],
  },

  Bill: {
    fields: [
      'containerNumber',
      'party',
      'mainMarka',
      'subMarka',
      'commodity',
      'items',
      'sellerName',
      'sellerGstin',
      'sellerAddress',
      'sellerCity',
      'sellerPincode',
      'sellerState',
      'sellerPhone',
      'sellerEmail',
      'purchaserName',
      'purchaserGstin',
      'purchaserAddress',
      'purchaserState',
      'consigneeName',
      'consigneeAddress',
      'consigneeGstin',
      'consigneeState',
      'buyerName',
      'buyerMarka',
      'buyerAddress',
      'buyerGstin',
      'buyerState',
      'deliveryAddressTitle',
      'deliveryAddress',
      'deliveryPhone',
      'vehicleNumber',
      'dispatchRemarks',
      'eWayBillNo',
      'eWayBillPdfBase64',
      'cancelReason',
      'autoCancelRemarks',
      'autoExtendRemarks',
      'deliveryNote',
      'referenceNo',
      'otherReferences',
      'buyerOrderNo',
      'dispatchDocNo',
      'destination',
      'termsOfDelivery',
    ],
    blindIndexFields: [
      'party',
      'mainMarka',
      'sellerGstin',
      'purchaserGstin',
      'buyerGstin',
      'eWayBillNo',
      'vehicleNumber',
    ],
  },

  ChinaSyncMismatch: {
    fields: ['diffSummary', 'resolutionNotes'],
    mixedFields: ['dbData', 'portalData'],
  },

  ClearanceTemplate: {
    fields: [
      'label',
      'exporterText',
      'consigneeText',
      'portOfDischarge',
      'finalDestination',
      'paymentTerms',
      'preCarriageBy',
      'stampTitle',
      'stampSubtitle',
    ],
  },

  ClearanceVectorDoc: {
    fields: ['bisNumbers', 'supplementalNotes', 'sourceDocuments', 'items', 'aiSummary'],
    mixedFields: ['header', 'vectorData'],
  },

  Container: {
    fields: [
      'containerNumber',
      'blNumber',
      'vesselName',
      'voyageNumber',
      'currentLocation',
      'etaChangeMessage',
      'remarks',
      'modifiedHistory',
      'dailyChanges',
    ],
    mixedFields: ['jsonCargoData'],
    blindIndexFields: ['containerNumber', 'blNumber'],
  },

  DailyTask: {
    fields: ['title', 'description'],
  },

  DispatchRequest: {
    fields: ['containerNumber', 'marka', 'party', 'commodity', 'vehicleNumber', 'place', 'remarks'],
    blindIndexFields: ['party', 'marka', 'vehicleNumber'],
  },

  DraftLoadingPlan: {
    fields: ['include_markas', 'exclude_markas'],
    mixedFields: [
      'container_overrides',
      'stock_diagnostics',
      'historical_profile',
      'summary',
      'containers',
      'unassigned_warehouse_goods',
    ],
  },

  EditLog: {
    fields: ['description', 'ip', 'userAgent'],
    mixedFields: ['details'],
  },

  EtaTrainingSnapshot: {
    fields: ['containerNumber', 'blNumber', 'mlErrorReasons'],
    mixedFields: ['newsSnapshot', 'modelFactors', 'remarkTimelineOffsets', 'pairwiseMilestoneIntervals'],
  },

  EwayCredential: {
    fields: ['label', 'gstin', 'gstin_username', 'password', 'fromPlace', 'fromPincode', 'fromAddress'],
    blindIndexFields: ['gstin', 'gstin_username'],
  },

  FrozenLoadingPlan: {
    fields: ['plan_name', 'source_filename', 'notes'],
    mixedFields: ['items'],
  },

  InventoryExceptionLog: {
    fields: ['itemName', 'sku', 'party', 'resolutionNotes'],
    mixedFields: ['containerBreakdown'],
    blindIndexFields: ['party'],
  },

  ItemHsn: {
    fields: ['description', 'category'],
  },

  KhataContact: {
    fields: ['name', 'phone', 'email', 'upiId', 'address', 'notes'],
    blindIndexFields: ['name', 'phone', 'email'],
  },

  KhataTransaction: {
    fields: ['contactName', 'category', 'description'],
    blindIndexFields: ['contactName'],
  },

  LoadingPlanModelState: {
    fields: [],
    mixedFields: [
      'metrics',
      'anomalyDetection',
      'rlPolicy',
      'nlpModel',
      'clusteringModel',
      'gnnModel',
      'tfModelWeights',
      'learnedConstraints',
      'featureWeights',
      'feedbackCalibration',
    ],
  },

  LoadingPlanPrediction: {
    fields: ['optionComparisonSummary'],
    mixedFields: ['items', 'deferredItemsSummary', 'customsComplianceReport', 'aiAgentReview', 'feedbackMatch'],
  },

  MarkaAddress: {
    fields: [
      'purchaserName',
      'gstin',
      'pan',
      'state',
      'phone',
      'email',
      'buyerName',
      'buyerAddress',
      'buyerGstin',
      'buyerState',
      'addresses',
    ],
    blindIndexFields: ['gstin', 'pan', 'phone', 'email', 'purchaserName'],
  },

  ReceiptTracking: {
    fields: ['name'],
  },

  RoleCredential: {
    fields: ['roleName'],
  },

  SalesHeadAlertRule: {
    fields: ['name', 'keywords', 'notes'],
  },

  SalesMessage: {
    fields: ['senderName', 'message', 'originalMessage'],
    mixedFields: ['metadata'],
  },

  Seller: {
    fields: [
      'name',
      'gstin',
      'pan',
      'address',
      'city',
      'state',
      'pincode',
      'phone',
      'email',
      'ewayApiUsername',
      'ewayApiPassword',
      'dispatchAddress',
      'dispatchCity',
      'dispatchPincode',
    ],
    blindIndexFields: ['name', 'gstin', 'pan', 'phone', 'email'],
  },

  Shipment: {
    fields: [
      'containerNumber',
      'blNumber',
      'party',
      'phone',
      'partyPhone',
      'plate',
      'delivery',
      'commodity',
      'chinese',
      'english',
      'packaging',
      'mainMarka',
      'subMarka',
      'rate',
      'Overall / Receipt Freight Rate',
      'salesRate',
      'remarks',
      'salesRemarks',
      'holdReason',
      'unloadRemarks',
      'etaChangeMessage',
      'currentLocation',
      'vesselName',
      'voyageNumber',
      'aiClearanceSummary',
      'aiClearanceDetails',
      'costTag',
      'partyProfileTag',
      'rateCostReason',
      'rateCostTag',
      'goodsItems',
      'containerRemarks',
    ],
    mixedFields: ['jsonCargoData', 'costTagDetails', 'partyProfileDetails', 'salesDiscrepancy'],
    blindIndexFields: ['party', 'phone', 'partyPhone', 'mainMarka', 'subMarka', 'containerNumber', 'blNumber'],
  },

  ShippingLine: {
    fields: ['website', 'notes'],
  },

  StockBalanceMlModel: {
    fields: [],
    mixedFields: ['featureWeights', 'warehouseBaselines', 'categoryDistribution', 'trainingHistory'],
  },

  SyncError: {
    fields: ['containerNumber', 'errorMessage'],
  },

  TrackingAgentSnapshot: {
    fields: [],
    mixedFields: ['results', 'failureList', 'runHistory'],
  },

  TrackingQuery: {
    fields: ['marka', 'senderName', 'senderPhone', 'message', 'reply'],
    blindIndexFields: ['marka', 'senderPhone'],
  },

  UploadHistory: {
    fields: ['fileName'],
    mixedFields: ['duplicates', 'missingDetails', 'receipts'],
  },

  User: {
    fields: ['name', 'plainPasswordView', 'phone', 'email', 'salesNotes'],
    blindIndexFields: ['phone', 'email'],
  },

  UserLocation: {
    fields: ['name', 'vehicleNumber', 'googleMapsUrl', 'history'],
    blindIndexFields: ['vehicleNumber'],
  },

  VisitorLog: {
    fields: ['ip', 'referrer', 'userAgent', 'city', 'postal', 'isp', 'org'],
    blindIndexFields: ['ip'],
  },

  Warehouse: {
    fields: ['address', 'contact'],
  },

  WarehouseReceipt: {
    fields: [
      'party',
      'phone',
      'partyPhone',
      'commodity',
      'chinese',
      'english',
      'packaging',
      'mainMarka',
      'subMarka',
      'items',
      'notes',
      'remarks',
      'rate',
      'Overall / Receipt Freight Rate',
      'salesRate',
      'salesRemarks',
      'aiClearanceSummary',
      'aiClearanceDetails',
      'costTag',
      'partyProfileTag',
      'rateCostReason',
      'rateCostTag',
      'holdReason',
      'loadingHoldReason',
      'loadingHoldReleaseNote',
      'unloadRemarks',
      'goodsItems',
    ],
    mixedFields: ['balanceItem', 'loadedItems', 'costTagDetails', 'partyProfileDetails', 'salesDiscrepancy'],
    blindIndexFields: ['party', 'phone', 'partyPhone', 'mainMarka', 'subMarka'],
  },

  WebPushSubscription: {
    fields: ['userAgent'],
    mixedFields: ['keys'],
  },

  WhatsappQaVector: {
    fields: [
      'senderName',
      'phoneNumber',
      'questionText',
      'imageSummary',
      'replyText',
      'extractedMarkas',
    ],
    mixedFields: ['vectorWeights'],
    blindIndexFields: ['phoneNumber'],
  },
};
