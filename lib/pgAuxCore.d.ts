export type AuxColType = 'text' | 'num' | 'bigint' | 'bool' | 'date' | 'jsonb';
export type AuxFilterMode = 'eq' | 'lower' | 'dateRange';

export interface AuxColSpec {
  doc: string;
  col: string;
  type: AuxColType;
  idx?: boolean;
  filter?: AuxFilterMode;
  distinct?: boolean;
  sortDesc?: boolean;
}

export interface AuxTableSpec {
  collection: string;
  table: string;
  cols: AuxColSpec[];
}

export interface AuxBatchItem {
  id: string;
  doc: Record<string, any>;
  rawJson: string;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export function assertSafeIdent(ident: string): string;
export function getAllAuxSpecs(): AuxTableSpec[];
export function getAuxSpec(collectionName: string): AuxTableSpec | null;
export function getAuxSpecByTable(tableName: string): AuxTableSpec | null;
export function isAuxDedicatedTable(collectionName: string): boolean;
export function getTableForCollection(collectionName: string): string | null;
export function generateAuxSchemaSql(options?: { includeRawGin?: boolean }): string;
export function coerceAuxValue(colType: AuxColType, val: any): any;
export function buildAuxRowParams(
  spec: AuxTableSpec,
  id: string,
  doc: Record<string, any>,
  rawJson: string,
  createdAt: Date | string,
  updatedAt: Date | string,
): { columns: string[]; values: any[] };
export function upsertAuxBatchToQueryable(
  queryable: { query: (sql: string, params?: any[]) => Promise<any> },
  spec: AuxTableSpec,
  items: AuxBatchItem[],
  opts?: { onlyIfRawChanged?: boolean },
): Promise<void>;
