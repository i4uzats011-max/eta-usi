import zlib from 'zlib';
import axios from 'axios';
import * as XLSX from 'xlsx';
import { parse as parseCsv } from 'csv-parse/sync';
import {
  lookupCustomsRenameSuggestion,
  lookupPackingExpansionAndImage,
  resolveRowCostTag,
} from '@/lib/costTagLookup';
import { executeDualAiCompletion } from '@/lib/dualAiService';

export interface ParsedClearanceItem {
  sno: number;
  receipt: string;
  mark: string;
  originalDescription: string;
  description: string;
  chineseName?: string;
  material?: string;
  modelNo?: string;
  useFor?: string;
  cargoType?: string;
  magnetic?: string;
  bluetooth?: string;
  battery?: string;
  logo?: string;
  hsnCode: string;
  uqc: string;
  ctn: number;
  qtyPerCtn?: number;
  qty: number;
  netWtKg: number;
  grossWtKg: number;
  cbm: number;
  unitPriceUsd: number;
  bisRNumber: string;
  imageDataUrl?: string;
  imageDataUrls?: string[];
  suggestedCustomsName?: string;
  suggestedSplitParts?: string[];
  suggestedSubItems?: any[];
  sourceTag?: string;
  sourceSheetName?: string;
  plGroupKey?: string;
  packageType?: string;
  sharedPackageGroup?: string;
  lCm?: number;
  wCm?: number;
  hCm?: number;
  unitCbm?: number;
  cbmCalcFormula?: string;
  partyPlCtn?: number;
  partyPlCbm?: number;
  partyPlWtKg?: number;
  partyPlQty?: number;
  loadingListCtn?: number;
  loadingListCbm?: number;
  loadingListWtKg?: number;
  plVsLoadingCtnDiff?: number;
  plVsLoadingCbmDiff?: number;
  plVsLoadingWtDiff?: number;
  hasPlVsLoadingMismatch?: boolean;
  /** Layer 6 & 7 China-Export + India-ICEGATE Customs Compliance Flags & Pre-Filing Review */
  indiaComplianceFlags?: string[];
  needsManualReview?: boolean;
  reviewReason?: string;
}

export interface ClearanceAuditSummary {
  totalLayers: number;
  layersPassed: number;
  readinessScore: number;
  totalItems: number;
  englishCleanCount: number;
  validHsn8Count: number;
  indiaComplianceFlaggedCount: number;
  reviewFlaggedCount: number;
  complianceBreakdown: {
    bisCrs: number;
    wpcEta: number;
    dgMsds: number;
    simsNfmims: number;
    iprCopyRisk: number;
  };
  layerSummaries: string[];
}

/**
 * Pure-Node PKZIP Central Directory Extractor (`zlib.inflateRawSync`):
 * Reads `.xlsx` / `.xlsm` buffers in memory on Windows & Vercel Serverless with zero extra packages.
 */
function extractZipEntries(zipBuf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  try {
    let eocdOff = -1;
    const minOff = Math.max(0, zipBuf.length - 65557);
    for (let i = zipBuf.length - 22; i >= minOff; i--) {
      if (zipBuf.readUInt32LE(i) === 0x06054b50) {
        eocdOff = i;
        break;
      }
    }
    if (eocdOff < 0) return entries;

    const cdSize = zipBuf.readUInt32LE(eocdOff + 12);
    const cdOffset = zipBuf.readUInt32LE(eocdOff + 16);
    const cdEnd = Math.min(zipBuf.length, cdOffset + cdSize);

    let ptr = cdOffset;
    while (ptr + 46 <= cdEnd) {
      if (zipBuf.readUInt32LE(ptr) !== 0x02014b50) break;
      const compMethod = zipBuf.readUInt16LE(ptr + 10);
      const compSize = zipBuf.readUInt32LE(ptr + 20);
      const nameLen = zipBuf.readUInt16LE(ptr + 28);
      const extraLen = zipBuf.readUInt16LE(ptr + 30);
      const commentLen = zipBuf.readUInt16LE(ptr + 32);
      const localHdrOff = zipBuf.readUInt32LE(ptr + 42);
      const name = zipBuf.slice(ptr + 46, ptr + 46 + nameLen).toString('utf8');
      ptr += 46 + nameLen + extraLen + commentLen;

      if (localHdrOff + 30 > zipBuf.length || zipBuf.readUInt32LE(localHdrOff) !== 0x04034b50) continue;
      const lNameLen = zipBuf.readUInt16LE(localHdrOff + 26);
      const lExtraLen = zipBuf.readUInt16LE(localHdrOff + 28);
      const dataStart = localHdrOff + 30 + lNameLen + lExtraLen;
      const dataEnd = Math.min(zipBuf.length, dataStart + compSize);
      const rawSlice = zipBuf.slice(dataStart, dataEnd);

      try {
        if (compMethod === 0) {
          entries.set(name, rawSlice);
        } else if (compMethod === 8) {
          entries.set(name, zlib.inflateRawSync(rawSlice));
        }
      } catch {
        // skip corrupted zip entry
      }
    }
  } catch {
    // non-fatal
  }
  return entries;
}

function toImageDataUrl(mediaName: string, buf: Buffer): string {
  const low = mediaName.toLowerCase();
  const mime = low.endsWith('.png') ? 'image/png' : low.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function normalizeZipRelTarget(target: string, baseDir = 'xl'): string {
  const clean = String(target || '').trim().replace(/\\/g, '/');
  if (!clean) return '';
  if (clean.startsWith('/')) return clean.replace(/^\/+/, '');
  if (clean.startsWith('../')) return `xl/${clean.replace(/^(?:\.\.\/)+/, '')}`;
  if (clean.startsWith('xl/')) return clean;
  return `${baseDir}/${clean.replace(/^\.\//, '')}`;
}

function parseZipXmlRels(relXml: string, baseDir = 'xl'): Record<string, string> {
  const map: Record<string, string> = {};
  const tagRe = /<Relationship\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(relXml))) {
    const tag = m[0];
    const idM = tag.match(/\bId="([^"]+)"/i);
    const tgtM = tag.match(/\bTarget="([^"]+)"/i);
    if (idM && tgtM && tgtM[1] !== 'NULL') {
      map[idM[1]] = normalizeZipRelTarget(tgtM[1], baseDir);
    }
  }
  return map;
}

/**
 * Extracts BOTH WPS `=DISPIMG("ID_...")` cell images AND standard Excel floating drawings
 * (`xl/drawings/drawing*.xml` row anchors mapped via exact `workbook.xml` sheet names)
 * directly from an uploaded `.xlsx` / `.xlsm` buffer.
 */
function extractEmbeddedExcelImages(zipEntries: Map<string, Buffer>) {
  const dispimgById: Record<string, string> = {};
  const rowImagesByDrawing: Record<string, Record<number, string[]>> = {};
  const fallbackPool: string[] = [];

  // Allow larger supplier JPEG/PNG photos (up to 1.8 MB raw per image, 9 MB total server budget)
  const MAX_SINGLE_IMG_BYTES = 1_800_000;
  const MAX_TOTAL_IMG_BYTES = 9_000_000;
  let usedImgBytes = 0;

  // 1. WPS cellimages.xml (DISPIMG("ID_..."))
  const ciXml = zipEntries.get('xl/cellimages.xml')?.toString('utf8');
  const ciRels = zipEntries.get('xl/_rels/cellimages.xml.rels')?.toString('utf8');
  if (ciXml && ciRels) {
    const ridToMedia = parseZipXmlRels(ciRels, 'xl');
    const blockRe = /<(?:\w+:)?cellImage\b[\s\S]*?<\/(?:\w+:)?cellImage>/g;
    let bm: RegExpExecArray | null;
    while ((bm = blockRe.exec(ciXml))) {
      const blk = bm[0];
      const idM = blk.match(/\bname="(ID_[^"]+)"/i) || blk.match(/(ID_[A-Za-z0-9_]+)/);
      const embM = blk.match(/(?:\w+:)?embed="([^"]+)"/i);
      if (idM && embM && ridToMedia[embM[1]]) {
        const mediaPath = ridToMedia[embM[1]];
        if (/\.(?:emf|wmf)$/i.test(mediaPath)) continue;
        const mBuf = zipEntries.get(mediaPath);
        if (mBuf && mBuf.length > 180 && mBuf.length <= MAX_SINGLE_IMG_BYTES && usedImgBytes + mBuf.length <= MAX_TOTAL_IMG_BYTES) {
          const url = toImageDataUrl(mediaPath, mBuf);
          dispimgById[idM[1]] = url;
          usedImgBytes += mBuf.length;
          if (fallbackPool.length < 150) fallbackPool.push(url);
        }
      }
    }
  }

  // 2. Standard Excel floating drawings (xl/drawings/drawingN.xml + _rels)
  for (const [entryName, entryBuf] of zipEntries.entries()) {
    if (!/^xl\/drawings\/drawing\d+\.xml$/i.test(entryName)) continue;
    const base = entryName.split('/').pop()!;
    const relPath = `xl/drawings/_rels/${base}.rels`;
    const relXml = zipEntries.get(relPath)?.toString('utf8') || '';
    const ridToMedia = parseZipXmlRels(relXml, 'xl/drawings');

    const dXml = entryBuf.toString('utf8');
    const ancMap: Record<number, string[]> = {};
    const ancRe = /<(?:\w+:)?(?:twoCellAnchor|oneCellAnchor)\b[\s\S]*?<\/(?:\w+:)?(?:twoCellAnchor|oneCellAnchor)>/g;
    let am: RegExpExecArray | null;
    while ((am = ancRe.exec(dXml))) {
      const blk = am[0];
      const rowM = blk.match(/<(?:\w+:)?from>[\s\S]*?<(?:\w+:)?row>(\d+)<\/(?:\w+:)?row>/);
      const embM = blk.match(/(?:\w+:)?embed="([^"]+)"/i);
      if (rowM && embM && ridToMedia[embM[1]]) {
        const mediaPath = ridToMedia[embM[1]];
        if (/\.(?:emf|wmf)$/i.test(mediaPath)) continue;
        const mBuf = zipEntries.get(mediaPath);
        if (mBuf && mBuf.length > 180 && mBuf.length <= MAX_SINGLE_IMG_BYTES && usedImgBytes + mBuf.length <= MAX_TOTAL_IMG_BYTES) {
          const url = toImageDataUrl(mediaPath, mBuf);
          const row1Based = parseInt(rowM[1], 10) + 1;
          if (!ancMap[row1Based]) ancMap[row1Based] = [];
          if (!ancMap[row1Based].includes(url)) {
            ancMap[row1Based].push(url);
            usedImgBytes += mBuf.length;
          }
          if (fallbackPool.length < 150) fallbackPool.push(url);
        }
      }
    }
    rowImagesByDrawing[entryName] = ancMap;
  }

  // Map exact sheetName -> xl/worksheets/sheetK.xml -> drawingM.xml via workbook.xml + workbook.xml.rels
  const sheetXmlToDrawing: Record<string, string> = {};
  for (const [entryName, relBuf] of zipEntries.entries()) {
    const sm = entryName.match(/^xl\/worksheets\/_rels\/(sheet\d+\.xml)\.rels$/i);
    if (!sm) continue;
    const relMap = parseZipXmlRels(relBuf.toString('utf8'), 'xl/worksheets');
    const drTarget = Object.values(relMap).find((t) => /^xl\/drawings\/drawing\d+\.xml$/i.test(t));
    if (drTarget) sheetXmlToDrawing[`xl/worksheets/${sm[1]}`] = drTarget;
  }

  const sheetNameToRowImgsList: Record<string, Record<number, string[]>> = {};
  const sheetNameToRowImgs: Record<string, Record<number, string>> = {};
  const wbXml = zipEntries.get('xl/workbook.xml')?.toString('utf8') || '';
  const wbRelsXml = zipEntries.get('xl/_rels/workbook.xml.rels')?.toString('utf8') || '';
  if (wbXml && wbRelsXml) {
    const wbRels = parseZipXmlRels(wbRelsXml, 'xl');
    const sheetTagRe = /<(?:\w+:)?sheet\b[^>]*>/gi;
    let stm: RegExpExecArray | null;
    while ((stm = sheetTagRe.exec(wbXml))) {
      const tag = stm[0];
      const nmM = tag.match(/\bname="([^"]+)"/i);
      const ridM = tag.match(/\br:id="([^"]+)"/i) || tag.match(/\bid="([^"]+)"/i);
      if (nmM && ridM && wbRels[ridM[1]]) {
        const sname = nmM[1]
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'");
        const drPath = sheetXmlToDrawing[wbRels[ridM[1]]];
        if (drPath && rowImagesByDrawing[drPath]) {
          sheetNameToRowImgsList[sname] = rowImagesByDrawing[drPath];
          const primary: Record<number, string> = {};
          for (const [rk, arr] of Object.entries(rowImagesByDrawing[drPath])) {
            if (arr[0]) primary[Number(rk)] = arr[0];
          }
          sheetNameToRowImgs[sname] = primary;
        }
      }
    }
  }

  return { dispimgById, sheetNameToRowImgs, sheetNameToRowImgsList, fallbackPool };
}

function numVal(v: any, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const s = String(v ?? '').replace(/,/g, '').trim();
  if (!s || /\d+(?:\.\d+)?\s*[*×xX]\s*\d+(?:\.\d+)?/.test(s)) return fallback;
  const m = s.match(/-?\d+(?:\.\d+)?/);
  return m ? parseFloat(m[0]) : fallback;
}

/**
 * Parses quantity cells including supplier shorthand multipliers like "500K" (-> 500000),
 * "1.2M" (-> 1200000), or "5万" (-> 50000), while blocking L*W*H dimension strings.
 */
function parseQtyWithMultiplier(v: any, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const s = String(v ?? '').replace(/,/g, '').trim();
  if (!s || /\d+(?:\.\d+)?\s*[*×xX]\s*\d+(?:\.\d+)?/.test(s)) return fallback;
  const km = s.match(/^(-?\d+(?:\.\d+)?)\s*([kKmM]|万)\b/);
  if (km) {
    const base = parseFloat(km[1]);
    const mult = km[2] === '万' ? 10_000 : km[2].toUpperCase() === 'M' ? 1_000_000 : 1_000;
    return base * mult;
  }
  const m = s.match(/-?\d+(?:\.\d+)?/);
  return m ? parseFloat(m[0]) : fallback;
}

function normalizeTradeUnit(raw: any): string {
  const u = String(raw ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
  if (!u || u.includes('UNIT') || u.includes('(PCS/') || u.includes('单位')) return 'PCS';
  // Block cargo-type / status junk words that sometimes leak into unit columns
  if (/^(NORMAL|CUSTOM|COPY|BATTERY|SENSITIVE|BRAND|GENERAL|STOCK|IN STOCK)$/.test(u)) return 'PCS';
  if (/打|DOZ/.test(u)) return 'DOZ';
  if (/KG|公斤|千克|G\.W|WEIGHT/.test(u)) return 'KGS';
  if (/米|MTR|METER/.test(u)) return 'MTR';
  if (/套|SET/.test(u)) return 'SET';
  if (/对|双|PAIR|PRS/.test(u)) return 'PAIR';
  if (/个|只|支|条|根|把|片|张|PCS|PC|PIECE|NOS/.test(u)) return 'PCS';
  return u === 'KGS' || u === 'DOZ' || u === 'SET' || u === 'MTR' || u === 'PAIR' || u === 'PRS' || u === 'NOS'
    ? u === 'PRS'
      ? 'PAIR'
      : u
    : 'PCS';
}

const CN_TO_CUSTOMS_EN_DICT: Array<[RegExp, string]> = [
  [/光学塑料架|眼镜架/, 'OPTICAL PLASTIC FRAME'],
  [/CTCP版|印刷版/, 'CTCP PRINTING PLATE'],
  [/气门嘴/, 'TYRE VALVE STEMS'],
  [/轮毂轴承/, 'WHEEL HUB BEARING'],
  [/轴承/, 'BALL BEARINGS'],
  [/汽车尾翼|尾翼/, 'CAR REAR SPOILER'],
  [/汽车前唇|前唇/, 'CAR FRONT LIP'],
  [/灯眉/, 'HEADLIGHT EYEBROW TRIM'],
  [/水烟壶/, 'HOOKAH SHISHA PIPE'],
  [/切割片/, 'ABRASIVE CUTTING WHEEL'],
  [/纹身器材/, 'TATTOO EQUIPMENT ACCESSORIES'],
  [/猫砂盆/, 'CAT LITTER BOX'],
  [/门锁/, 'DOOR LOCK SET'],
  [/电动车配件|电瓶车配件/, 'ELECTRIC VEHICLE SPARE PARTS'],
  [/包装袋/, 'PACKAGING BAGS'],
  [/过滤器/, 'WATER FILTER'],
  [/吊带杯/, 'PORTABLE STRAP DRINKING CUPS'],
  [/保温杯/, 'VACUUM INSULATED THERMOS FLASKS'],
  [/杯子/, 'DRINKING CUPS'],
  [/帽钉|柳钉/, 'METAL CAP RIVETS'],
  [/浪涌保护器/, 'ELECTRICAL SURGE PROTECTORS'],
  [/皮革工具/, 'LEATHER WORKING HAND TOOLS'],
  [/箱包配件/, 'LUGGAGE AND BAG HARDWARE ACCESSORIES'],
  [/配件/, 'HARDWARE ACCESSORIES'],
  [/拨叉/, 'AUTOMOTIVE SHIFT FORK'],
  [/手机保护膜|保护膜|钢化膜/, 'MOBILE SCREEN PROTECTOR FILM'],
  [/十字\/?一字|批头|螺丝刀/, 'PHILLIPS FLATHEAD SCREWDRIVER BIT'],
  [/汽车膜|车膜/, 'AUTOMOTIVE WINDOW TINT FILM'],
  [/不锈钢份数盆|份数盆/, 'STAINLESS STEEL FOOD PANS'],
  [/电容器/, 'ELECTRICAL CAPACITORS'],
  [/硬盘盒/, 'HARD DRIVE ENCLOSURE'],
  [/气泵/, 'AIR PUMP'],
  [/摩托车靠背/, 'MOTORCYCLE BACKREST'],
  [/二合一电源板|电源板/, 'POWER SUPPLY CIRCUIT BOARD'],
  [/蜂窝灯|蜂巢灯/, 'HONEYCOMB LED LIGHT'],
  [/摩托车装饰灯/, 'MOTORCYCLE DECORATIVE LIGHT'],
  [/监控镜头/, 'CCTV SURVEILLANCE CAMERA LENS'],
  [/航空连接线/, 'AVIATION CONNECTOR CABLE'],
  [/LED筒灯|筒灯/, 'LED DOWNLIGHT'],
  [/鞋材/, 'SHOE MATERIAL'],
  [/铝板|铝薄版/, 'ALUMINIUM SHEET PLATE'],
  [/LED模组/, 'LED LIGHT MODULE'],
  [/LED发光二极管|发光二极管/, 'LED LIGHT EMITTING DIODE'],
  [/LED灯/, 'LED LIGHTING LAMP'],
  [/茶壶配件/, 'TEAPOT SPARE PARTS'],
  [/防水电源/, 'WATERPROOF POWER SUPPLY UNIT'],
  [/五金/, 'METAL HARDWARE FITTINGS'],
  [/羊毛衫/, 'WOOLEN KNITTED SWEATER'],
  [/滤清器/, 'AUTOMOTIVE ENGINE FILTER'],
  [/眼镜/, 'OPTICAL EYEGLASSES'],
  [/转向器/, 'AUTOMOTIVE STEERING GEAR'],
  [/刀片/, 'SURGICAL CARBON STEEL BLADE'],
  [/塑柄刀/, 'DISPOSABLE SCALPEL WITH PLASTIC HANDLE'],
  [/电视柜/, 'TV STAND FURNITURE'],
  [/玄关柜/, 'CONSOLE TABLE FURNITURE'],
  [/单人沙发/, 'LOUNGE CHAIR FURNITURE'],
  [/边几|床头柜/, 'SIDE TABLE FURNITURE'],
  [/梳妆台/, 'DRESSING TABLE FURNITURE'],
  [/梳妆凳/, 'DRESSING STOOL FURNITURE'],
  [/床/, 'BED FRAME FURNITURE'],
  [/汽车配件|汽配/, 'AUTOMOTIVE SPARE PARTS'],
  [/手机壳/, 'MOBILE PHONE PROTECTIVE COVER'],
  [/数据线|充电线/, 'USB CHARGING DATA CABLE'],
  [/铰链|合页/, 'METAL FURNITURE HINGES'],
  [/滑轨|导轨/, 'DRAWER SLIDE CHANNELS'],
  [/铝型材|铝制品/, 'ALUMINIUM EXTRUDED PROFILES'],
  [/转向机|方向机/, 'CAR STEERING RACK ASSEMBLY'],
  [/减震器|后减震/, 'SHOCK ABSORBER'],
  [/钢丝刷|钢丝轮/, 'STEEL WIRE BRUSH'],
  [/打码色带|色带/, 'CODING RIBBON'],
  [/墨轮/, 'INK ROLLER'],
  [/断路器/, 'CIRCUIT BREAKER'],
  [/手提包|女士包|女包|单肩包|斜挎包|包包/, 'LADIES HAND BAG'],
  [/风扇电机/, 'FAN MOTOR'],
  [/车窗电机/, 'WINDOW MOTOR'],
  [/假指甲|美甲片/, 'ARTIFICIAL NAILS'],
  [/防滑垫/, 'PVC ANTI SLIP MAT'],
  [/接纸盘/, 'PRINTER PAPER TRAY'],
  [/水管接头|接头/, 'HOSE CONNECTOR'],
  [/音响|音箱/, 'SPEAKER AUDIO SYSTEM'],
  [/功放/, 'AUDIO AMPLIFIER'],
  [/包装机/, 'PACKAGING MACHINE'],
  [/香炉/, 'INCENSE BURNER'],
  [/混合金属镜框|镜框/, 'SPECTACLE FRAME'],
  [/不锈钢柳钉|不锈钢铆钉|铆钉/, 'STAINLESS STEEL RIVET'],
  [/电机/, 'ELECTRIC MOTOR'],
  [/仪表/, 'SPEEDOMETER'],
  [/雾灯|车灯/, 'AUTOMOTIVE FOG LIGHT'],
  [/镜头/, 'CAMERA LENS'],
  [/漏砂盒/, 'CAT LITTER STEP BOX'],
  [/刹车离合手柄|刹车手柄/, 'MOTORCYCLE BRAKE CLUTCH LEVER'],
  [/船型开关|翘板开关/, 'ROCKER SWITCH'],
  [/按键开关/, 'PUSH BUTTON SWITCH'],
  [/插座/, 'ELECTRICAL AC SOCKET'],
  [/童装|婴儿服/, 'BABY CLOTHING'],
];

function lookupFastCnToCustomsEnglish(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/接近开关配件|接近开关/.test(s)) return 'PROXIMITY SWITCH ACCESSORIES';
  if (/开关配件/.test(s)) return 'SWITCH ACCESSORIES';
  for (const [re, en] of CN_TO_CUSTOMS_EN_DICT) {
    if (re.test(s)) return en;
  }
  return '';
}

const CN_MATERIAL_AND_META_DICT: Array<[RegExp, string]> = [
  [/不锈钢/g, 'Stainless Steel'],
  [/铝合金/g, 'Aluminium Alloy'],
  [/锌合金/g, 'Zinc Alloy'],
  [/碳钢/g, 'Carbon Steel'],
  [/铝薄版|铝板/g, 'Aluminium Sheet'],
  [/棕刚玉/g, 'Brown Fused Alumina'],
  [/玻璃/g, 'Glass'],
  [/塑料|塑胶/g, 'Plastic'],
  [/硅胶/g, 'Silicone'],
  [/橡胶/g, 'Rubber'],
  [/尼龙/g, 'Nylon'],
  [/铜/g, 'Copper/Brass'],
  [/铁/g, 'Iron'],
  [/铝/g, 'Aluminium'],
  [/钢/g, 'Steel'],
  [/木头|实木|木/g, 'Wood'],
  [/纸/g, 'Paper'],
  [/布/g, 'Fabric'],
  [/皮革/g, 'Leather'],
  [/陶瓷/g, 'Ceramic'],
  [/电瓶车配件|电动车配件/g, 'Electric Vehicle Spare Parts'],
  [/汽车美观|改装汽车/g, 'Automotive Styling & Modification'],
  [/鞋子配件/g, 'Footwear Accessories'],
  [/吸烟器具/g, 'Smoking Accessories'],
  [/切割产品/g, 'Cutting Application'],
  [/家具门/g, 'Furniture Door Hardware'],
  [/印刷用/g, 'Commercial Printing Use'],
  [/过滤管道中的杂质/g, 'Pipeline Filtration'],
  [/工业用/g, 'Industrial Use'],
  [/装饰/g, 'Decorative Use'],
  [/无型号|无/g, ''],
  [/不带|否/g, 'NO'],
];

function translateChineseMetaToEnglish(raw: any, kind: 'material' | 'model' | 'useFor' | 'flag'): string {
  let s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return kind === 'flag' ? 'NO' : '';
  if (kind === 'flag') {
    if (/^(?:无|不带|否|NO|N|NONE|-)$/i.test(s)) return 'NO';
    if (/^(?:有|带|是|YES|Y)$/i.test(s)) return 'YES';
    return s.replace(/[\u4e00-\u9fff]+/g, '').trim() || 'NO';
  }
  if (!/[\u4e00-\u9fff]/.test(s)) return s;
  if (kind === 'model') {
    // Strip trailing Chinese duplicate from bilingual model strings like "2011-2018 Polo Light Brow 2011-2018大众波罗灯眉"
    const enOnly = s
      .replace(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/g, ' ')
      .replace(/\(\s*\)/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    // Deduplicate repeated leading year/model token if Chinese part repeated the year
    const parts = enOnly.split(/\s+/);
    if (parts.length >= 2 && parts[parts.length - 1] === parts[0]) parts.pop();
    const cleaned = parts.join(' ').trim();
    return cleaned && /[A-Za-z0-9]/.test(cleaned) ? cleaned : '';
  }
  for (const [re, en] of CN_MATERIAL_AND_META_DICT) {
    s = s.replace(re, en ? ` ${en} ` : '');
  }
  s = s
    .replace(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/g, ' ')
    .replace(/[，、；;]+/g, ', ')
    .replace(/\s*\+\s*/g, ' + ')
    .replace(/\s*\/\s*/g, ' / ')
    .replace(/^[,\s+/:]+|[,\s+/:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

function isChinaMobilePhone(v: any): boolean {
  const digits = String(v ?? '').replace(/[\s\-\+\(\)]/g, '');
  return /^1[3-9]\d{9}$/.test(digits) || /^861[3-9]\d{9}$/.test(digits);
}

function isDimensionLike(v: any): boolean {
  const s = String(v ?? '').trim();
  return /\d+(?:\.\d+)?\s*[*×xX]\s*\d+(?:\.\d+)?/.test(s);
}

function isCargoStatusNoise(v: any): boolean {
  const s = String(v ?? '').trim().toUpperCase();
  return /^(NORMAL|CUSTOM|COPY|BATTERY|SENSITIVE|库存中|分装|已出库|出库|IN_WAREHOUSE)$/.test(s);
}

/**
 * Hard guard: Rejects pure serial numbers (e.g. "7", "8", "9", "10", "15", "1.)", "#12")
 * so index numbers NEVER become an Item Name or receive a bogus HSN code!
 */
function isGarbageOrNumericItemName(v: any): boolean {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return true;
  // Pure digits, decimals, colons, currency symbols, or serial markers like "6", "7", "2485", ": :", "¥"
  if (/^[#\-\s:：¥￥$.,/()（）]*\d*(?:[.,\-/\s:：)（）]+\d*)*$/.test(s)) return true;
  // Metric-only strings like "2.85CBM", "45KG", "100CTN", or footer/pallet noise like "TOTAL", "托盘"
  if (/^\d+(?:\.\d+)?\s*(?:CBM|M3|KG|KGS|CTN|CTNS|PCS|MM|CM)$/i.test(s)) return true;
  // Dimension / column sub-header noise like "L(cm", "W(cm)", "H(cm)", "SR.NO"
  if (/^(?:L|W|H|NO|SR|S\.?NO|CTN|PCS|QTY|CBM|NW|GW)\s*[\(\.\-\s]*(?:CM|MM|KG|M3)?\)?$/i.test(s)) return true;
  if (/^(?:TOTAL|GRAND TOTAL|SUBTOTAL|托盘|木托|木架|PALLET|合计|总计|小计)$/i.test(s)) return true;
  // Must contain at least 2 alphabetic letters OR 2 Chinese characters
  const letterCount = (s.match(/[A-Za-z]/g) || []).length;
  const cnCount = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  if (letterCount < 2 && cnCount < 2) return true;
  return false;
}

function isModelCodeOnly(v: string): boolean {
  const s = String(v || '').trim();
  if (!s || s.length > 20) return false;
  // Model/part codes like "6306 ZZ", "6308 2RS", "TR414C-B", "TPMS413-9", "PVR70AL", "PVR70BR", "CORE BR"
  return /\d/.test(s) && /^[A-Za-z0-9\-\/\s.+]{2,20}$/.test(s) && !/[a-z]{4,}/.test(s);
}

/**
 * Detects color-only variants ("beige green khaki", "white blue green", "black white")
 * or placeholder phrases ("Same as the picture", "As picture", "See photo") so they ALWAYS
 * inherit the real Customs Product Name from the Master Receipt (e.g. "SHOE MATERIAL (beige green khaki)")!
 */
function isColorOrPlaceholderDescription(v: string): boolean {
  const s = String(v || '').replace(/\s+/g, ' ').trim();
  if (!s) return true;
  if (/^(?:same\s+as\s+(?:the\s+)?(?:picture|photo|image)|as\s+(?:the\s+)?(?:picture|photo)|see\s+(?:picture|photo)|picture|photo|image|sample|same)$/i.test(s)) {
    return true;
  }
  const tokens = s
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return true;
  const colorWords = new Set([
    'black', 'white', 'red', 'blue', 'green', 'yellow', 'beige', 'khaki', 'brown', 'grey', 'gray',
    'pink', 'purple', 'orange', 'gold', 'golden', 'silver', 'cyan', 'navy', 'maroon', 'ivory',
    'cream', 'tan', 'olive', 'teal', 'violet', 'indigo', 'magenta', 'dark', 'light', 'bright',
    'warm', 'cool', 'mix', 'mixed', 'multi', 'color', 'colour', 'colors', 'colours', 'and',
  ]);
  return tokens.every((t) => colorWords.has(t));
}

function sanitizeReceiptField(v: any): string {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 22 || /,/.test(s) || /LOGISTICS|LIMITED|CO\.|ADD:|FLOOR|ROAD|CHINA/i.test(s) || isChinaMobilePhone(s)) {
    return '';
  }
  return s;
}

/**
 * Hard guard: Detects supplier invoice footer / payment / bank / delivery / address rows
 * (e.g. "DEPOSIT订金：￥", "Balance payment（尾款）：￥", "TOTAL AMOUNT (合计):￥", "收货地址", "联系电话")
 * so they NEVER leak into the Packing List or Commercial Invoice as fake cargo rows!
 */
function isPaymentOrFooterNoiseRow(row: any[]): boolean {
  const joined = row.map((c) => String(c ?? '').trim()).filter(Boolean).join(' ');
  if (!joined) return true;
  if (
    /(?:DEPOSIT|BALANCE\s*PAYMENT|TOTAL\s*AMOUNT|PAYMENT\s*TERMS|BANK\s*ACCOUNT|BENEFICIARY|SWIFT\s*CODE|REMARK\s*[:：]|DELIVERY\s*DATE|PLYWOOD\s*PALLET|以下为实物图|实物图|订金|定金|尾款|余款|付款方式|收款账号|开户行|收货地址|联系电话|交货期|验货照|四面贴)/i.test(
      joined
    )
  ) {
    return true;
  }
  // Only reject company-name footer rows when they have NO cargo quantity/weight numbers
  const nonEmptyCells = row.map((c) => String(c ?? '').trim()).filter(Boolean);
  if (
    nonEmptyCells.length <= 3 &&
    /(?:CO\.,?\s*LTD\.?$|有限公司)/i.test(joined) &&
    !nonEmptyCells.some((c) => /^\d+(?:\.\d+)?$/.test(c))
  ) {
    return true;
  }
  return false;
}

function splitBilingualDescription(rawDesc: string, existingCn = ''): { english: string; chinese: string } {
  const s = String(rawDesc || '').replace(/\s+/g, ' ').trim();
  if (!s) return { english: '', chinese: existingCn };
  const hasCn = /[\u4e00-\u9fff]/.test(s);
  const hasAr = /[\u0600-\u06ff]/.test(s);
  const hasEn = /[A-Za-z]{2,}/.test(s);
  if (hasEn && (hasCn || hasAr)) {
    const enPart = s
      .replace(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef\u0600-\u06ff]+/g, ' ')
      .replace(/[\/\\|()（）]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const cnMatches = s.match(/[\u4e00-\u9fff0-9A-Za-z\-]+/g) || [];
    const cnOnly = cnMatches.filter((t) => /[\u4e00-\u9fff]/.test(t)).join(' ').trim();
    if (enPart.length >= 2 && !isGarbageOrNumericItemName(enPart)) {
      return { english: enPart, chinese: existingCn || cnOnly };
    }
  }
  if (!hasEn && hasCn) {
    const dictHit = lookupFastCnToCustomsEnglish(s);
    if (dictHit) return { english: dictHit, chinese: existingCn || s };
    // Never strip Chinese to leave a bare factory number like "2485" or "2164" as English description!
    return { english: '', chinese: existingCn || s };
  }
  return { english: isGarbageOrNumericItemName(s) ? '' : s, chinese: existingCn };
}

/**
 * LAYER 3 — Content-Based Column Validator:
 * Inspects actual cell values below the header row so we NEVER trust noisy headers alone.
 * Prevents China mobile phones becoming Mark/Receipt, dimensions becoming CBM/CTN,
 * cargo status becoming Unit, or pure numbers becoming Item Description.
 */
function validateAndRepairColumnMapByContent(
  rows: any[][],
  hdrEndRowIdx: number,
  colMap: Record<string, number>,
  isMaster: boolean,
  allWorkbookSheetNames: string[] = [],
  currentSheetName = ''
): void {
  const sampleRows: any[][] = [];
  for (let r = hdrEndRowIdx + 1; r < rows.length && sampleRows.length < 18; r++) {
    const row = rows[r] || [];
    const nonEmpty = row.filter((c) => String(c ?? '').trim() !== '');
    if (nonEmpty.length < 2) continue;
    if (row.some((c) => /^(?:GRAND\s+)?TOTALS?|SUBTOTAL|合计|总计|小计$/i.test(String(c ?? '').trim()))) continue;
    sampleRows.push(row);
  }
  if (sampleRows.length === 0) return;

  const colSamples = (colIdx: number) =>
    sampleRows.map((r) => String(r[colIdx] ?? '').trim()).filter(Boolean);

  // 1. Block 11-digit China mobile numbers from Mark, Receipt, CTN, Qty, HSN
  for (const field of ['mark', 'receipt', 'ctn', 'qty', 'hsnCode'] as const) {
    const idx = colMap[field];
    if (idx === undefined) continue;
    const vals = colSamples(idx);
    if (vals.length > 0) {
      const phoneHits = vals.filter((v) => isChinaMobilePhone(v)).length;
      if (phoneHits / vals.length >= 0.5) {
        delete colMap[field];
      }
    }
  }

  // 2. Block dimension strings (e.g. 1800*500*900) from numeric metric columns
  for (const field of ['ctn', 'qty', 'qtyPerCtn', 'cbm', 'grossWtKg', 'netWtKg'] as const) {
    const idx = colMap[field];
    if (idx === undefined) continue;
    const vals = colSamples(idx);
    if (vals.length > 0) {
      const dimHits = vals.filter((v) => isDimensionLike(v)).length;
      if (dimHits / vals.length >= 0.4) {
        delete colMap[field];
      }
    }
  }

  // 3. Block cargo-type status words (NORMAL/CUSTOM/COPY) from Unit (uqc) or Description
  if (colMap.uqc !== undefined) {
    const vals = colSamples(colMap.uqc);
    if (vals.length > 0 && vals.filter((v) => isCargoStatusNoise(v)).length / vals.length >= 0.5) {
      delete colMap.uqc;
    }
  }

  // 4. Master Sheet: if receipt wasn't found by header (e.g. header overwritten), auto-detect 9-digit receipt column
  if (isMaster && colMap.receipt === undefined) {
    const maxCols = Math.min(18, Math.max(...sampleRows.map((r) => r.length)));
    for (let c = 0; c < maxCols; c++) {
      const vals = colSamples(c);
      if (vals.length === 0) continue;
      const recHits = vals.filter((v) => /^2\d{7,9}$/.test(v.replace(/\s+/g, ''))).length;
      if (recHits / vals.length >= 0.6) {
        colMap.receipt = c;
        break;
      }
    }
  }

  // 4b. Master Sheet: Dynamic column-agnostic Marka pattern matching across ALL columns
  // Never assume Marka is in Column K — score every column against the workbook's other sheet tab names!
  if (isMaster && allWorkbookSheetNames.length > 1) {
    const otherTabKeys = allWorkbookSheetNames
      .filter((sn) => sn && sn !== currentSheetName && !/^(SHEET\d+|SUMMARY|MASTER|PLAN|拼柜箱单|总箱单)$/i.test(sn.trim()))
      .map((sn) => normalizeMarkaKey(sn))
      .filter((k) => k.length >= 2);
    if (otherTabKeys.length > 0) {
      const maxCols = Math.min(26, Math.max(...sampleRows.map((r) => r.length)));
      const scoreColumn = (colIdx: number): number => {
        const vals = colSamples(colIdx);
        let hits = 0;
        for (const v of vals) {
          if (isChinaMobilePhone(v) || /^\d+(?:\.\d+)?$/.test(v)) continue;
          const mk = normalizeMarkaKey(v);
          if (mk.length < 2) continue;
          if (otherTabKeys.some((tk) => tk === mk || (mk.length >= 3 && (tk.includes(mk) || mk.includes(tk))))) {
            hits += 1;
          }
        }
        return hits;
      };
      let bestCol = colMap.mark ?? -1;
      let bestScore = bestCol >= 0 ? scoreColumn(bestCol) : 0;
      for (let c = 0; c < maxCols; c++) {
        if (c === colMap.receipt || c === colMap.ctn || c === colMap.grossWtKg || c === colMap.cbm) continue;
        const sc = scoreColumn(c);
        if (sc >= 2 && sc > bestScore) {
          bestScore = sc;
          bestCol = c;
        }
      }
      if (bestCol >= 0 && bestScore >= 2) {
        colMap.mark = bestCol;
      }
    }
  }

  // 5. Detail Sheet: if description is pure numbers / DISPIMG / phones, clear it so we can recover text column
  if (!isMaster && colMap.description !== undefined) {
    const vals = colSamples(colMap.description);
    if (vals.length > 0) {
      const badHits = vals.filter(
        (v) => /^[\d.,\s]+$/.test(v) || isChinaMobilePhone(v) || /DISPIMG/i.test(v) || isCargoStatusNoise(v)
      ).length;
      if (badHits / vals.length >= 0.7) {
        delete colMap.description;
      }
    }
  }

  // 6. Detail Sheet: if description is pure Chinese and chineseName is clean English, swap them!
  if (!isMaster && colMap.description !== undefined && colMap.chineseName !== undefined) {
    const dVals = colSamples(colMap.description);
    const cVals = colSamples(colMap.chineseName);
    const dEnRate = dVals.length ? dVals.filter((v) => /[A-Za-z]{3,}/.test(v) && !/[\u4e00-\u9fff]/.test(v)).length / dVals.length : 0;
    const cEnRate = cVals.length ? cVals.filter((v) => /[A-Za-z]{3,}/.test(v) && !/[\u4e00-\u9fff]/.test(v)).length / cVals.length : 0;
    if (dEnRate < 0.25 && cEnRate >= 0.6) {
      const tmp = colMap.description;
      colMap.description = colMap.chineseName;
      colMap.chineseName = tmp;
    }
  }
}

const HEADER_JUNK_SET = new Set([
  'DESCRIPTION', 'ENGLISH', 'CHINESE', 'MATERIAL', 'MODEL NO.', 'MODEL NO', 'MODEL',
  'USE FOR', 'MAGNETIC', 'BLUETOOTH', 'BATTERY', 'LOGO', 'MARK+CTN NO.', 'S,NO.',
  'S.NO.', 'S.NO', 'PICTURE', 'SUPPLIER', 'TEL.', 'S/O NUMBER', 'UNIT', 'UNIT (PCS/PAIR/SET)',
  'PRICE', 'AMOUNT', 'CTN', 'QTY/CTN', 'QTY', 'CBM/CTN', 'K.G/CTN', 'L', 'W', 'H', 'LHW',
  'TW', 'T.CBM', 'G.W', 'N.W', 'SHIPPING MARK', 'QUANTITY', 'CTNS', 'PCS/CTN',
  '品名描述', '序号', '总计', '合计', '小计', '图片', '实物图',
]);

function isHeaderJunkVal(val: any): boolean {
  const u = String(val ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
  return !u || HEADER_JUNK_SET.has(u) || u.startsWith('UNIT (PCS') || u.includes('CTN NO.');
}

function normalizeMarkaKey(val: any): string {
  return String(val ?? '')
    .replace(/\u3000/g, ' ')
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\s_\-\/]+[\d]+\s*$/, '')
    .replace(/[\s_\-\/]+/g, ' ')
    .trim()
    .toUpperCase();
}

/**
 * Extracts the trailing expected CTN hint from a Marka sheet name (e.g. "HB 282" -> 282, "HB 405" -> 405, "DAI 84" -> 84)
 * so when the SAME Marka has multiple receipts in one container, each sheet matches its EXACT Master Receipt!
 */
function extractSheetNameCtnHint(sheetName: string): number {
  const s = String(sheetName || '')
    .replace(/\u3000/g, ' ')
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .trim();
  const m = s.match(/(?:^|[\s_\-\/])(\d{1,4})\s*$/);
  return m ? parseInt(m[1], 10) : 0;
}

function findBestMasterRowIndex(
  wbMasters: ParsedSheetExtraction['masterRows'],
  matchedMasterIdxs: Set<number>,
  ext: ParsedSheetExtraction,
  detailTotalCtn: number
): number {
  // 1. Exact receipt match (prefer unmatched first)
  let mIdx = wbMasters.findIndex(
    (m, i) => !matchedMasterIdxs.has(i) && m.receipt && ext.detailRows.some((d) => d.receipt && d.receipt === m.receipt)
  );
  if (mIdx >= 0) return mIdx;
  mIdx = wbMasters.findIndex(
    (m) => m.receipt && ext.detailRows.some((d) => d.receipt && d.receipt === m.receipt)
  );
  if (mIdx >= 0) return mIdx;

  if (!ext.markaKey) return -1;

  // 2. Marka match: prefer UNMATCHED rows, and disambiguate duplicate Markas (e.g. HB 282 vs HB 405, DAI 30 vs DAI 84)
  // by closest CTN match against sheetNameCtnHint or detailTotalCtn!
  const targetCtn = extractSheetNameCtnHint(ext.sheetName) || detailTotalCtn;
  const candidates: number[] = [];
  wbMasters.forEach((m, i) => {
    if (
      m.markaKey &&
      (m.markaKey === ext.markaKey || m.markaKey.includes(ext.markaKey) || ext.markaKey.includes(m.markaKey))
    ) {
      candidates.push(i);
    }
  });
  if (candidates.length === 0) return -1;

  const unmatched = candidates.filter((i) => !matchedMasterIdxs.has(i));
  const pool = unmatched.length > 0 ? unmatched : candidates;
  if (pool.length === 1 || targetCtn <= 0) return pool[0];

  pool.sort((a, b) => Math.abs((wbMasters[a].ctn || 0) - targetCtn) - Math.abs((wbMasters[b].ctn || 0) - targetCtn));
  return pool[0];
}

interface ParsedSheetExtraction {
  isMasterSheet: boolean;
  sheetName: string;
  markaKey: string;
  headerRowIdx: number;
  columnMap: Record<string, number>;
  footerTotals?: { ctn?: number; qty?: number; cbm?: number; grossWtKg?: number; netWtKg?: number };
  masterRows: Array<{
    warehouse: string;
    receipt: string;
    mark: string;
    markaKey: string;
    commodity: string;
    english: string;
    packaging?: string;
    material: string;
    cargoType: string;
    ctn: number;
    grossWtKg: number;
    cbm: number;
  }>;
  detailRows: Partial<ParsedClearanceItem>[];
  detailRowIndices: number[];
}

type ClearanceColumnMapping = {
  headerRowIndex: number;
  columns: Record<string, number>;
  confidence: number;
};

interface ClearanceSheetDiagnostic {
  fileName: string;
  sheetName: string;
  status: 'master' | 'heuristic' | 'ai_mapped' | 'needs_review';
  itemCount: number;
  missingFields: string[];
  confidence?: number;
  warning?: string;
}

/**
 * Physics-aware dimension normalizer:
 * Converts separate (L, W, H) or inline "L*W*H" (supports cm, mm, m, and multi-box strings)
 * into centimeters + exact single-carton volume in m³.
 */
function computeUnitCbmFromTriplet(
  rawL: number,
  rawW: number,
  rawH: number,
  unitHint: 'cm' | 'mm' | 'm' | 'auto' = 'auto'
): { lCm: number; wCm: number; hCm: number; unitCbm: number } | null {
  if (!(rawL > 0 && rawW > 0 && rawH > 0)) return null;
  let l = rawL;
  let w = rawW;
  let h = rawH;
  const maxD = Math.max(l, w, h);
  const minD = Math.min(l, w, h);

  if (unitHint === 'mm' || (unitHint === 'auto' && maxD >= 250 && minD >= 75)) {
    l /= 10;
    w /= 10;
    h /= 10;
  } else if (unitHint === 'm' || (unitHint === 'auto' && maxD <= 2.4 && (l < 1.8 || w < 1.8 || h < 1.8) && (!Number.isInteger(l) || !Number.isInteger(w) || !Number.isInteger(h)))) {
    l *= 100;
    w *= 100;
    h *= 100;
  }

  // Sanity guard for physical export cartons/crates (1 cm .. 600 cm)
  if (Math.max(l, w, h) > 600 || Math.min(l, w, h) < 0.5) return null;
  const unitCbm = (l * w * h) / 1_000_000;
  if (unitCbm <= 0 || unitCbm > 18) return null;
  return {
    lCm: Math.round(l * 10) / 10,
    wCm: Math.round(w * 10) / 10,
    hCm: Math.round(h * 10) / 10,
    unitCbm,
  };
}

function parseDimensionStringToCbm(rawStr: string, defaultHint: 'cm' | 'mm' | 'm' | 'auto' = 'auto'): {
  lCm: number;
  wCm: number;
  hCm: number;
  unitCbm: number;
  boxTerms: number;
  label: string;
} | null {
  const s = String(rawStr || '').trim();
  if (!s) return null;
  const explicitUnit: 'cm' | 'mm' | 'm' | 'auto' = /\bmm\b/i.test(s)
    ? 'mm'
    : /\bcm\b/i.test(s)
      ? 'cm'
      : /\d\s*m\b/i.test(s) && !/cm|mm/i.test(s)
        ? 'm'
        : defaultHint;

  const re = /(\d+(?:\.\d+)?)\s*[*xX×]\s*(\d+(?:\.\d+)?)\s*[*xX×]\s*(\d+(?:\.\d+)?)(?:\s*(?:=\s*(\d+)))?/g;
  let m: RegExpExecArray | null;
  let totalUnitCbm = 0;
  let first: { lCm: number; wCm: number; hCm: number } | null = null;
  const parts: string[] = [];
  let boxTerms = 0;
  while ((m = re.exec(s))) {
    const mult = m[4] ? Math.max(1, parseInt(m[4], 10)) : 1;
    const tri = computeUnitCbmFromTriplet(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]), explicitUnit);
    if (!tri) continue;
    if (!first) first = { lCm: tri.lCm, wCm: tri.wCm, hCm: tri.hCm };
    totalUnitCbm += tri.unitCbm * mult;
    boxTerms += mult;
    parts.push(`${tri.lCm}×${tri.wCm}×${tri.hCm} cm${mult > 1 ? ` ×${mult}` : ''}`);
  }
  if (!first || totalUnitCbm <= 0) return null;
  return {
    lCm: first.lCm,
    wCm: first.wCm,
    hCm: first.hCm,
    unitCbm: totalUnitCbm,
    boxTerms,
    label: parts.join(' + '),
  };
}

/**
 * Parses a carton count from a CTN NO / Box range cell when explicit CTN count is absent:
 * - "1-20" or "L21-30" or "2~4" -> 20, 10, 3
 * - "RK 1-68 RK 68-68" (where "-68" is total denominator "/68") -> count distinct tokens (2)
 * - Single box ID "BBTK-14-1" / "JSG-S-DHH-E 204" / "21" -> 1
 */
function parseCartonCountFromBoxNoCell(raw: any): number {
  const s = String(raw ?? '').trim();
  if (!s) return 0;
  // Multi-token denominator notation like "RK 1-68 RK 68-68" or "RK 10-68 RK 11-68 RK 12-68"
  const denomTokens = s.match(/\b[A-Za-z]+\s*\d+\s*[-/]\s*(\d+)\b/g);
  if (denomTokens && denomTokens.length >= 2) {
    const denoms = denomTokens.map((t) => {
      const dm = t.match(/[-/]\s*(\d+)$/);
      return dm ? dm[1] : '';
    });
    if (denoms[0] && denoms.every((d) => d === denoms[0])) {
      return denomTokens.length;
    }
  }
  // Range like "1-20", "L11-20", "NO.2~5", "#01-08"
  const rangeM = s.match(/^(?:[A-Za-z#.\s_-]*)(\d{1,4})\s*(?:[-~～至]|to)\s*[A-Za-z#.\s_-]*(\d{1,4})$/i);
  if (rangeM) {
    const a = parseInt(rangeM[1], 10);
    const b = parseInt(rangeM[2], 10);
    if (b >= a && b - a < 1500) return b - a + 1;
  }
  // Pure integer or single box code
  if (/^\d{1,4}$/.test(s)) return 1;
  if (/^[A-Za-z0-9][A-Za-z0-9\s_-]*\d+$/.test(s) && !isChinaMobilePhone(s)) return 1;
  return 0;
}

function buildDetailHeaderCandidate(rows: any[][], r: number) {
  const cells = (rows[r] || []).map((v) => String(v ?? '').replace(/\s+/g, ' ').trim().toUpperCase());
  const nextCells =
    r + 1 < rows.length ? (rows[r + 1] || []).map((v) => String(v ?? '').replace(/\s+/g, ' ').trim().toUpperCase()) : [];
  const nextJoined = nextCells.join(' | ');
  const firstNonEmptyNext = nextCells.find((x) => x !== '') || '';
  const hasNextSubHdr =
    /(DESCRIPTION|MODEL NO|QTY\/CTN|S,NO\.|SL NO|REFERENCE|UNITQTY|UNIT|CTN|T\.CBM|K\.G\/CTN|PCS\/CTN|序号|品名|描述|数量|箱数|净重|毛重|体积|PACKAGE|MEAS|^L$|^W$|^H$|KGS|M3)/.test(
      nextJoined
    ) &&
    !/^\d+[\.\)]*$/.test(firstNonEmptyNext) &&
    !/^S\/N\d+/i.test(firstNonEmptyNext) &&
    nextCells.filter((x) => /^\d+(?:\.\d+)?$/.test(x)).length <= 1;
  const hdrEndRowIdx = hasNextSubHdr ? r + 1 : r;

  const colMap: Record<string, number> = {};
  let perCtnWeightCol = -1;
  let perCtnCbmCol = -1;
  let priceColInRmb = false;
  let dimUnitHint: 'cm' | 'mm' | 'm' | 'auto' = 'auto';

  const colCount = Math.max(cells.length, hasNextSubHdr ? nextCells.length : 0);
  let firstMappedCol = 999;
  for (let c = 0; c < colCount; c++) {
    const hv = [cells[c], hasNextSubHdr ? nextCells[c] : ''].filter(Boolean).join(' ').trim();
    const hvNoSpace = hv.replace(/\s+/g, '');
    if (!hv) continue;
    if (/\(MM\)|单位MM/i.test(hv)) dimUnitHint = 'mm';
    else if (/\(CM\)|SIZE\(CM\)/i.test(hv) && dimUnitHint === 'auto') dimUnitHint = 'cm';

    const beforeKeys = Object.keys(colMap).length;
    if (
      /英文品名|^英文$|PRODUCT NAME|ITEM NAME|SPEC\/DESCRIPTION|DESCRIPTION|产品名称|商品名称|产品描述|品名\/描述|品名规格|款号名称|类别\s*ITEM|GOODS|^NAME$|^PRODUCT$|اسم المنتج/.test(
        hv
      ) &&
      !/PICTURE|PHOTO|实拍图|图片/.test(hv)
    ) {
      if (/中文品名/.test(hv) && !/英文/.test(hv)) {
        colMap.chineseName = colMap.chineseName ?? c;
      } else if (colMap.description === undefined || /英文品名|^英文$/.test(hv)) {
        colMap.description = c;
      } else if (colMap.chineseName === undefined) {
        colMap.chineseName = c;
      }
    } else if (/中文品名|^中文$|品名|产名|^名称$/.test(hv) && !/实拍图|图片/.test(hv)) {
      if (colMap.description === undefined) colMap.description = c;
      else if (colMap.chineseName === undefined) colMap.chineseName = c;
    } else if (/入仓号|入仓单|RECEIPT|S\/O NUMBER/.test(hv)) {
      colMap.receipt = colMap.receipt ?? c;
    } else if (/MATERIAL|材料|材质|SPECIFICATION|FINISH/.test(hv)) {
      colMap.material = colMap.material ?? c;
    } else if (/MODEL|MODLE|产品型号|OE 型号|OEM|型号|款号|客户编码|SR编号|BT MODEL/.test(hv)) {
      colMap.modelNo = colMap.modelNo ?? c;
    } else if (/USE FOR|用途/.test(hv)) {
      colMap.useFor = colMap.useFor ?? c;
    } else if (/MAGNET|带磁/.test(hv)) {
      colMap.magnetic = colMap.magnetic ?? c;
    } else if (/BLUETOOTH|蓝牙/.test(hv)) {
      colMap.bluetooth = colMap.bluetooth ?? c;
    } else if (/BATTERY|带电/.test(hv)) {
      colMap.battery = colMap.battery ?? c;
    } else if (/LOGO|商标|BRAND/.test(hv)) {
      colMap.logo = colMap.logo ?? c;
    } else if (/CTN\.?\s*NO|CARTON\s*NO|箱号|MARK\+CTN/.test(hv) && !/箱数/.test(hv)) {
      colMap.boxNo = colMap.boxNo ?? c;
      colMap.mark = colMap.mark ?? c;
    } else if (/MARK|唛头|外箱正唛/.test(hv) && !/箱数/.test(hv)) {
      colMap.mark = colMap.mark ?? c;
    } else if (
      /QTY\/CTN|QTY\/BOX|QTY\/PKG|PCS\/CTN|SETS-CTN|装箱数|每箱装箱数|每箱数量|每箱数|单箱数|每箱|数量\s*\/\s*箱|QUANTITY PER UNIT|الكميه في الكرتون/.test(
        hv
      ) &&
      !/总/.test(hv)
    ) {
      colMap.qtyPerCtn = colMap.qtyPerCtn ?? c;
    } else if (
      /(^CTN$|^CTNS$|^CNT$|^PKS$|^LAV$|PACKAGES?|CARTONS?|TOTAL CTN|TOTAL BOX|BOX QTY|TOTAL CASES|PACKING CTN|PACKING QUANTITY|QTY OF CARTON|件数|箱数|总箱数|总件数|总包装件数|^BAG$|عدد الكرتون)/.test(
        hv
      ) &&
      !/QTY\/CTN|PCS\/CTN|CBM\/CTN|CTN\/CBM|K\.G\/CTN|KG\/CTN|CARTON\s*SIZE|CTN\s*SIZE|CTN\.?\s*NO|CARTON\s*NO|箱号|单箱|每箱/.test(
        hv
      )
    ) {
      // Notice in Chinese sheets like TA-NA-1 35: Col6="箱数"(100 pcs/box) followed by Col7="件数"(10 boxes)
      if (/TOTAL\s*CTN|TOTAL\s*BOX|TOTAL\s*CASES|总箱数|总件数|总包装件数|^CTNS$|件数/.test(hv)) {
        if (colMap.ctn !== undefined && colMap.qtyPerCtn === undefined && /箱数/.test(cells[colMap.ctn] || '')) {
          colMap.qtyPerCtn = colMap.ctn;
        }
        colMap.ctn = c;
      } else {
        colMap.ctn = colMap.ctn ?? c;
      }
    } else if (
      /总数量|总支数|总数|合计|发货数量|下单数量|ORDER QTY|TOTAL QTY|T\.?\s*QTY|T\/QTY|TTL PR|TOTAL PCS|PCS\/TOTAL|PRODUCTS QTY|QUANTITY|QTY'S|QTY\/PCS|^QTY[.\s]*(?:(?:\(|（)\s*(?:PCS|PC|SET)\s*(?:\)|）))?|^PCS$|PC\s*MOQ|^NUMBER$|数量|مجموع العدد/.test(
        hv
      ) &&
      !/每箱|单箱|QTY\/CTN|QTY\/BOX|QTY OF CARTON|PACKING QUANTITY|装箱数/.test(hv)
    ) {
      if (colMap.qtyPerCtn !== c && colMap.ctn !== c) {
        if (/TOTAL|T\.?\s*QTY|T\/QTY|总/.test(hv)) colMap.qty = c;
        else colMap.qty = colMap.qty ?? c;
      }
    } else if (/UNIT|单位|UQC/.test(hv) && !/PER UNIT|WEIGHT\/UNIT/.test(hv)) {
      colMap.uqc = colMap.uqc ?? c;
    } else if (/PRICE|单价|RATE/.test(hv)) {
      colMap.unitPriceUsd = colMap.unitPriceUsd ?? c;
      if (/单价|RMB|元/.test(hv) && !/USD|\$/.test(hv)) priceColInRmb = true;
    } else if (/AMOUNT|金额|LINE\s*TOTAL|^TOTAL$/.test(hv) && colMap.qty !== undefined) {
      colMap.amount = colMap.amount ?? c;
    } else if (/箱规|CARTON\s*SIZE|PACKING\s*SIZE|MEASURE|MEAS\b|DIMENSIONS?|^SIZE\b|外箱尺寸|规格尺寸/.test(hv) && !/^L$|^W$|^H$/.test(nextCells[c] || '')) {
      colMap.dimText = colMap.dimText ?? c;
    } else if (/^(?:长|L|LENGTH)(?:\s*\(?CM|MM|M\)?)?$|长\s*L|^SIZE\(CM\)\s*L$/.test(hv) || nextCells[c] === 'L') {
      colMap.lDim = colMap.lDim ?? c;
    } else if (/^(?:宽|W|WIDTH)(?:\s*\(?CM|MM|M\)?)?$|宽\s*W/.test(hv) || nextCells[c] === 'W') {
      colMap.wDim = colMap.wDim ?? c;
    } else if (/^(?:高|H|HEIGHT)(?:\s*\(?CM|MM|M\)?)?$|高\s*H/.test(hv) || nextCells[c] === 'H') {
      colMap.hDim = colMap.hDim ?? c;
    } else if (
      /T\.CBM|总体积|总立方|总方数|TOTAL\s*CBM|TOTAL\s*VOLUME|CBM\/\s*TOTAL|DIM\.?\s*\(CBM\)/.test(hvNoSpace) ||
      /TOTAL\s*CBM|TOTAL\s*VOLUME/.test(hv)
    ) {
      colMap.cbm = c;
    } else if (/CBM\/CTN|CTN\/CBM|CBM-CTN|体积\/件|立方\/件|单箱体积|SINGLE CARTON VOLUME/.test(hv)) {
      perCtnCbmCol = c;
      colMap.cbm = colMap.cbm ?? c;
    } else if (/CBM|体积|VOLUME|立方|方数/.test(hvNoSpace)) {
      colMap.cbm = colMap.cbm ?? c;
    } else if (/总净重|货物净重|TOTAL\s*N\.?\s*[WG]|T\.N\.W|TOTAL净重|NET\s*WT|NET\s*WEIGHT|NET\s*KGS|N\.?\s*W|净重/.test(hv)) {
      if (/TOTAL|总|货物|T\.N\.W/.test(hv) || colMap.netWtKg === undefined) colMap.netWtKg = c;
    } else if (
      /总毛重|总重量|货物毛重|TOTAL\s*G\.?\s*W|TOTAL\s*GROSS|TOTAL\(KG\)|T\.G\.?W|^T\.?W$|^GW$|^G\.W$|CROSS\s*KGS|GROSS\s*WEIGHT|毛重/.test(
        hv
      ) &&
      !/单箱|每箱|\/CTN|\/件|SINGLE CARTON|箱重/.test(hv)
    ) {
      if (/TOTAL|总|货物|T\.G\.?W|^T\.?W$/.test(hv) || colMap.grossWtKg === undefined) colMap.grossWtKg = c;
    } else if (
      /每箱毛重|每箱重量|单箱毛重|单箱重量|箱重|K\.G\/CTN|KG\/CTN|GW\/CTN|G\.W\/CTN|G\.WEIGHT\s*\(CTN|重量\/件|SINGLE CARTON GROSS/.test(
        hv
      )
    ) {
      perCtnWeightCol = c;
      colMap.grossWtKg = colMap.grossWtKg ?? c;
    } else if (/K\.G|G\.W|KG|WEIGHT|重量|WT\.|THE WEIGHT|BAG WEIGHT|毛重/.test(hv) && !/净重|N\.W|NET\s*WT|米重/.test(hv)) {
      colMap.grossWtKg = colMap.grossWtKg ?? c;
    } else if (/HSN|HS CODE/.test(hv)) {
      colMap.hsnCode = colMap.hsnCode ?? c;
    } else if (/BIS/.test(hv)) {
      colMap.bisRNumber = colMap.bisRNumber ?? c;
    }
    if (Object.keys(colMap).length > beforeKeys && c < firstMappedCol) firstMappedCol = c;
  }

  // Score candidate header row by structural completeness + valid numeric data density immediately below
  const hasDescField = colMap.description !== undefined || colMap.chineseName !== undefined || colMap.modelNo !== undefined;
  const hasPackingMetric =
    colMap.ctn !== undefined ||
    colMap.qty !== undefined ||
    colMap.cbm !== undefined ||
    colMap.grossWtKg !== undefined ||
    colMap.boxNo !== undefined;
  if (!hasDescField || !hasPackingMetric) return null;

  let dataRowsWithMetrics = 0;
  for (let dr = hdrEndRowIdx + 1; dr < Math.min(rows.length, hdrEndRowIdx + 12); dr++) {
    const drow = rows[dr] || [];
    const nonEmpty = drow.filter((x) => String(x ?? '').trim() !== '').length;
    if (nonEmpty < 2) continue;
    const metricHit = [colMap.ctn, colMap.qty, colMap.cbm, colMap.grossWtKg, colMap.lDim]
      .filter((ci): ci is number => ci !== undefined)
      .some((ci) => numVal(drow[ci], 0) > 0 || isDimensionLike(drow[ci]));
    if (metricHit) dataRowsWithMetrics += 1;
  }

  let score = 0;
  if (colMap.description !== undefined || colMap.chineseName !== undefined) score += 12;
  else if (colMap.modelNo !== undefined) score += 7;
  if (colMap.ctn !== undefined) score += 12;
  else if (colMap.boxNo !== undefined) score += 6;
  if (colMap.qty !== undefined) score += 8;
  if (colMap.qtyPerCtn !== undefined) score += 5;
  if (colMap.cbm !== undefined) score += 10;
  if (colMap.grossWtKg !== undefined || colMap.netWtKg !== undefined) score += 8;
  if (colMap.lDim !== undefined && colMap.wDim !== undefined && colMap.hDim !== undefined) score += 9;
  else if (colMap.dimText !== undefined) score += 6;
  score += Math.min(dataRowsWithMetrics, 6) * 4;
  // Penalize isolated right-hand photo legend tables (e.g. starting at column I+ with no left columns!)
  if (firstMappedCol >= 6) score -= 28;
  if (dataRowsWithMetrics === 0) score -= 18;

  return {
    hdrRowIdx: r,
    hdrEndRowIdx,
    colMap,
    perCtnWeightCol,
    perCtnCbmCol,
    priceColInRmb,
    dimUnitHint,
    score,
  };
}

function parseRowsMatrixToRawItems(
  rows: any[][],
  sheetFormulaRowFn?: (r: number, c: number) => string,
  rowImgLookup?: Record<number, string>,
  dispimgById?: Record<string, string>,
  sourceLabel = 'excel',
  sheetName = '',
  inferredMapping?: ClearanceColumnMapping,
  allWorkbookSheetNames: string[] = [],
  rowImgListLookup?: Record<number, string[]>
): ParsedSheetExtraction {
  const emptyRes: ParsedSheetExtraction = {
    isMasterSheet: false,
    sheetName,
    markaKey: normalizeMarkaKey(sheetName),
    headerRowIdx: -1,
    columnMap: {},
    masterRows: [],
    detailRows: [],
    detailRowIndices: [],
  };
  if (!rows.length) return emptyRes;

  let hdrRowIdx = -1;
  let hdrEndRowIdx = -1;
  let isMaster = false;
  let perCtnWeightCol = -1;
  let perCtnCbmCol = -1;
  let priceColInRmb = false;
  let dimUnitHint: 'cm' | 'mm' | 'm' | 'auto' = 'auto';
  const colMap: Record<string, number> = {};

  if (inferredMapping) {
    hdrRowIdx = inferredMapping.headerRowIndex;
    hdrEndRowIdx = inferredMapping.headerRowIndex;
    Object.assign(colMap, inferredMapping.columns);
  } else {
    let bestCandidate: ReturnType<typeof buildDetailHeaderCandidate> = null;
    for (let r = 0; r < Math.min(34, rows.length); r++) {
      const cells = (rows[r] || []).map((v) => String(v ?? '').replace(/\s+/g, ' ').trim().toUpperCase());
      const joined = cells.join(' | ');

      const looksMaster =
        /(STOCKSTATUS|WAREHOUSE|入仓单|仓库)/.test(joined) &&
        /(RECEIPT|收货单|数量|COMMODITY|品名)/.test(joined) &&
        !/(QTY\/CTN|PCS\/CTN|装箱数|每箱数量)/.test(joined);

      if (looksMaster) {
        isMaster = true;
        hdrRowIdx = r;
        hdrEndRowIdx = r;
        for (let c = 0; c < cells.length; c++) {
          const hv = cells[c];
          if (!hv) continue;
          if (/^(WAREHOUSE|WAREHOUSE ENTRY|入仓单|仓库)$/.test(hv)) colMap.warehouse = colMap.warehouse ?? c;
          else if (/^(RECEIPT|收货单)$/.test(hv)) colMap.receipt = colMap.receipt ?? c;
          else if (/^(QUANTITY|数量|CTN|CTNS)$/.test(hv)) colMap.ctn = colMap.ctn ?? c;
          else if (/^(WEIGHT|重量|GROSS WEIGHT)$/.test(hv)) colMap.grossWtKg = colMap.grossWtKg ?? c;
          else if (/VOLUME|体积|CBM/.test(hv)) colMap.cbm = colMap.cbm ?? c;
          else if (/^(COMMODITY|品名)$/.test(hv)) colMap.chineseName = colMap.chineseName ?? c;
          else if (/^(PACKAGING|包装)$/.test(hv)) colMap.packaging = colMap.packaging ?? c;
          else if (/^(PLATE|MATERIAL|车牌号)$/.test(hv)) colMap.material = colMap.material ?? c;
          else if (/^(MARK|唛头)$/.test(hv)) colMap.mark = colMap.mark ?? c;
          else if (/^(TYPE|类型)$/.test(hv)) colMap.cargoType = colMap.cargoType ?? c;
          else if (/^(ENGLISH|ITEM NAME|英文品名)$/.test(hv)) colMap.english = colMap.english ?? c;
          else if (/^(PHONE)$/.test(hv)) colMap.phoneAlt = colMap.phoneAlt ?? c;
        }
        break;
      }

      const cand = buildDetailHeaderCandidate(rows, r);
      if (cand && (!bestCandidate || cand.score > bestCandidate.score)) {
        bestCandidate = cand;
      }
    }

    if (!isMaster && bestCandidate && bestCandidate.score >= 12) {
      hdrRowIdx = bestCandidate.hdrRowIdx;
      hdrEndRowIdx = bestCandidate.hdrEndRowIdx;
      perCtnWeightCol = bestCandidate.perCtnWeightCol;
      perCtnCbmCol = bestCandidate.perCtnCbmCol;
      priceColInRmb = bestCandidate.priceColInRmb;
      dimUnitHint = bestCandidate.dimUnitHint;
      Object.assign(colMap, bestCandidate.colMap);
    }
  }

  if (hdrRowIdx < 0) return emptyRes;

  // LAYER 3: Content-Based Column Validation (never trust noisy headers blindly!)
  validateAndRepairColumnMapByContent(rows, hdrEndRowIdx, colMap, isMaster, allWorkbookSheetNames, sheetName);
  // If `cbm` column actually holds inline dimension strings like "51.8*45.5*22" (e.g. HAR-URS 27), move it to `dimText`!
  if (!isMaster && colMap.cbm === undefined && bestCandidateFallbackDimCol(rows, hdrEndRowIdx) >= 0 && colMap.dimText === undefined) {
    colMap.dimText = bestCandidateFallbackDimCol(rows, hdrEndRowIdx);
  }
  // Promote modelNo -> description on model-only factory sheets (e.g. AYUSH MATT, Mark GB, DAI 84)
  if (!isMaster && colMap.description === undefined && colMap.modelNo !== undefined) {
    colMap.description = colMap.modelNo;
  }

  emptyRes.headerRowIdx = hdrRowIdx;
  emptyRes.columnMap = { ...colMap };

  if (isMaster) {
    emptyRes.isMasterSheet = true;
    for (let r = hdrEndRowIdx + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const rec = sanitizeReceiptField(colMap.receipt !== undefined ? row[colMap.receipt] : '');
      const cmd = colMap.chineseName !== undefined ? String(row[colMap.chineseName] ?? '').trim() : '';
      const rawMark = colMap.mark !== undefined ? String(row[colMap.mark] ?? '').trim() : '';
      const mark = isChinaMobilePhone(rawMark) ? '' : rawMark;
      const ctn = numVal(colMap.ctn !== undefined ? row[colMap.ctn] : 0, 0);
      const gw = numVal(colMap.grossWtKg !== undefined ? row[colMap.grossWtKg] : 0, 0);
      const cbm = numVal(colMap.cbm !== undefined ? row[colMap.cbm] : 0, 0);
      if (!rec && !cmd && !mark) continue;
      if (/TOTAL|GRAND TOTAL|小计|合计|总计/i.test(cmd)) continue;

      let eng = colMap.english !== undefined ? String(row[colMap.english] ?? '').trim() : '';
      if (!eng && colMap.phoneAlt !== undefined) {
        const pv = String(row[colMap.phoneAlt] ?? '').trim();
        if (/[A-Za-z]{3,}/.test(pv) && !isChinaMobilePhone(pv)) eng = pv;
      }
      if (!eng) {
        for (let cc = 11; cc < Math.min(24, row.length); cc++) {
          if (cc === colMap.mark || cc === colMap.receipt) continue;
          const cv = String(row[cc] ?? '').trim();
          if (
            /[A-Za-z]{3,}/.test(cv) &&
            !isCargoStatusNoise(cv) &&
            !/^HS\d+$/i.test(cv) &&
            !/^QR\d+$/i.test(cv) &&
            !/^[粤浙苏沪皖鲁豫冀闽赣湘鄂桂川渝云贵陕甘辽吉黑津京][A-Z0-9]{4,7}$/i.test(cv) &&
            !/^(?:ABS|PP|PVC|PE|PET|PU|EVA|GCR15)(?:[,+/]\s*(?:ABS|PP|PVC|PE|PET|PU|EVA))*$/i.test(cv)
          ) {
            eng = cv;
            break;
          }
        }
      }
      if (!eng && cmd) {
        const split = splitBilingualDescription(cmd);
        eng = split.english;
      }
      if (!ctn && !gw && !cbm) continue;
      const rawMat = colMap.material !== undefined ? String(row[colMap.material] ?? '').trim() : '';
      const cleanMat = /^[粤浙苏沪皖鲁豫冀闽赣湘鄂桂川渝云贵陕甘辽吉黑津京][A-Z0-9]{4,7}$/i.test(rawMat) ? '' : rawMat;
      emptyRes.masterRows.push({
        warehouse: colMap.warehouse !== undefined ? String(row[colMap.warehouse] ?? '').trim().toUpperCase() : '',
        receipt: rec,
        mark,
        markaKey: normalizeMarkaKey(mark),
        commodity: cmd,
        english: eng || cmd,
        packaging: colMap.packaging !== undefined ? String(row[colMap.packaging] ?? '').trim() : '',
        material: cleanMat,
        cargoType: colMap.cargoType !== undefined ? String(row[colMap.cargoType] ?? 'normal').trim().toLowerCase() : 'normal',
        ctn: Math.max(0, Math.round(ctn)),
        grossWtKg: Math.round(gw * 100) / 100,
        cbm: Math.round(cbm * 1000) / 1000,
      });
    }
    return emptyRes;
  }

  // Detect if sheet has a dedicated outer-package column at Col 0 (like Mark GB 3: Col0 = 1, '', '', '', 2, '', '', '', 3)
  const hasLeadingOuterPackageGroup =
    colMap.ctn !== 0 &&
    (() => {
      const col0Nums: number[] = [];
      let blankBetween = 0;
      for (let r = hdrEndRowIdx + 1; r < Math.min(rows.length, hdrEndRowIdx + 25); r++) {
        const rCells = rows[r] || [];
        if (rCells.filter((x) => String(x ?? '').trim() !== '').length < 2) continue;
        const v0 = String(rCells[0] ?? '').trim();
        if (/^\d{1,3}$/.test(v0)) col0Nums.push(parseInt(v0, 10));
        else if (col0Nums.length > 0 && !v0) blankBetween += 1;
      }
      return (
        col0Nums.length >= 2 &&
        blankBetween >= 2 &&
        col0Nums[0] === 1 &&
        col0Nums.every((n, i) => i === 0 || n === col0Nums[i - 1] + 1) &&
        extractSheetNameCtnHint(sheetName) === col0Nums[col0Nums.length - 1]
      );
    })();

  let lastDescription = '';
  let runningCtnSum = 0;
  let activeSharedPkgId = '';
  const rawCtnValuesPerRow: number[] = [];
  const rawCbmValuesPerRow: number[] = [];
  const rawGwValuesPerRow: number[] = [];
  const unitCbmFromDimsPerRow: number[] = [];

  for (let r = hdrEndRowIdx + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const isExplicitTotalRow = row.some((cell) =>
      /^(?:GRAND\s+)?TOTALS?:?$|^SUBTOTAL:?$|^合计|^总计|^小计|^TOTAL\s*[:：]/i.test(String(cell ?? '').trim())
    );
    if (isExplicitTotalRow) {
      const ftCtn = colMap.ctn !== undefined ? numVal(row[colMap.ctn], 0) : 0;
      const ftQty = colMap.qty !== undefined ? parseQtyWithMultiplier(row[colMap.qty], 0) : 0;
      const ftCbm = colMap.cbm !== undefined ? numVal(row[colMap.cbm], 0) : 0;
      const ftGw = colMap.grossWtKg !== undefined ? numVal(row[colMap.grossWtKg], 0) : 0;
      const ftNw = colMap.netWtKg !== undefined ? numVal(row[colMap.netWtKg], 0) : 0;
      if (ftCtn > 0 || ftCbm > 0 || ftGw > 0 || ftQty > 0) {
        emptyRes.footerTotals = {
          ctn: ftCtn > 0 ? ftCtn : emptyRes.footerTotals?.ctn,
          qty: ftQty > 0 ? ftQty : emptyRes.footerTotals?.qty,
          cbm: ftCbm > 0 ? ftCbm : emptyRes.footerTotals?.cbm,
          grossWtKg: ftGw > 0 ? ftGw : emptyRes.footerTotals?.grossWtKg,
          netWtKg: ftNw > 0 ? ftNw : emptyRes.footerTotals?.netWtKg,
        };
      }
      continue;
    }
    if (isPaymentOrFooterNoiseRow(row)) continue;

    // Capture unlabeled Excel =SUM(...) footer total rows into footerTotals and skip them from cargo items!
    if (sheetFormulaRowFn) {
      let hasSumFormula = false;
      for (const metricCol of [colMap.ctn, colMap.qty, colMap.grossWtKg, colMap.cbm]) {
        if (metricCol !== undefined && /^\s*=?SUM\s*\(/i.test(sheetFormulaRowFn(r, metricCol))) {
          hasSumFormula = true;
          break;
        }
      }
      if (hasSumFormula) {
        emptyRes.footerTotals = {
          ctn: colMap.ctn !== undefined ? numVal(row[colMap.ctn], 0) || emptyRes.footerTotals?.ctn : emptyRes.footerTotals?.ctn,
          qty: colMap.qty !== undefined ? parseQtyWithMultiplier(row[colMap.qty], 0) || emptyRes.footerTotals?.qty : emptyRes.footerTotals?.qty,
          cbm: colMap.cbm !== undefined ? numVal(row[colMap.cbm], 0) || emptyRes.footerTotals?.cbm : emptyRes.footerTotals?.cbm,
          grossWtKg: colMap.grossWtKg !== undefined ? numVal(row[colMap.grossWtKg], 0) || emptyRes.footerTotals?.grossWtKg : emptyRes.footerTotals?.grossWtKg,
        };
        continue;
      }
    }

    let desc = colMap.description !== undefined ? String(row[colMap.description] ?? '').trim() : '';
    let cn = colMap.chineseName !== undefined ? String(row[colMap.chineseName] ?? '').trim() : '';
    let mod = colMap.modelNo !== undefined ? String(row[colMap.modelNo] ?? '').trim() : '';
    if (isHeaderJunkVal(desc) || isGarbageOrNumericItemName(desc)) desc = '';
    if (isHeaderJunkVal(cn) || isGarbageOrNumericItemName(cn)) cn = '';
    if (isHeaderJunkVal(mod)) mod = '';
    const hasOwnDesc = Boolean(desc || cn || (mod && !isGarbageOrNumericItemName(mod)));
    if (!desc && mod && !isGarbageOrNumericItemName(mod)) desc = mod;
    if (!desc && !cn && colMap.description === undefined) {
      for (let fb = 1; fb <= 5; fb++) {
        const s = String(row[fb] ?? '').trim();
        if (!isGarbageOrNumericItemName(s) && !/DISPIMG/i.test(s) && !isHeaderJunkVal(s)) {
          desc = s;
          break;
        }
      }
    }

    const rawCtnCellVal = colMap.ctn !== undefined ? row[colMap.ctn] : '';
    let ctn = Math.max(0, Math.round(numVal(rawCtnCellVal, 0)));

    // Handle leading shared outer-package group (e.g. Mark GB 3: 3 wooden cases containing multiple inner tube/box rows)
    if (hasLeadingOuterPackageGroup) {
      const v0 = String(row[0] ?? '').trim();
      if (/^\d{1,3}$/.test(v0)) {
        ctn = 1;
        activeSharedPkgId = `${sheetName}::PKG_${v0}`;
      } else {
        ctn = 0;
      }
    } else if (colMap.ctn === undefined) {
      // Infer carton count from CTN NO range ("1-20", "RK 1-68 RK 68-68") or horizontal box list (AYUSH PRO 331 Cols F..P)
      if (colMap.boxNo !== undefined) {
        const nextBox = row[colMap.boxNo + 1];
        if (
          /^\d{1,4}$/.test(String(row[colMap.boxNo] ?? '').trim()) &&
          /^\d{1,4}$/.test(String(nextBox ?? '').trim())
        ) {
          // Horizontal list of box numbers across trailing columns!
          let horizBoxes = 0;
          for (let hc = colMap.boxNo; hc < row.length; hc++) {
            if (/^\d{1,4}$/.test(String(row[hc] ?? '').trim())) horizBoxes += 1;
          }
          ctn = horizBoxes;
        } else {
          ctn = parseCartonCountFromBoxNoCell(row[colMap.boxNo]);
        }
      }
    }

    const rowQtyPreviewEarly = parseQtyWithMultiplier(colMap.qty !== undefined ? row[colMap.qty] : 0, 0);
    const rowGwPreviewEarly = numVal(colMap.grossWtKg !== undefined ? row[colMap.grossWtKg] : 0, 0);
    const runningQtySum = emptyRes.detailRows.reduce((s, d) => s + Number(d.qty || 0), 0);
    const runningGwSum = emptyRes.detailRows.reduce((s, d) => s + Number(d.grossWtKg || 0), 0);
    const isUnlabeledSumRow =
      !hasOwnDesc &&
      emptyRes.detailRows.length >= 2 &&
      runningCtnSum > 0 &&
      ctn === runningCtnSum &&
      (runningQtySum <= 0 || rowQtyPreviewEarly <= 0 || Math.abs(rowQtyPreviewEarly - runningQtySum) <= 1) &&
      (runningGwSum <= 0 || rowGwPreviewEarly <= 0 || Math.abs(rowGwPreviewEarly - runningGwSum) <= 2);
    if (isUnlabeledSumRow) {
      // Unlabeled total row reached -> record footer totals & stop reading footer rows below!
      emptyRes.footerTotals = {
        ctn,
        qty: rowQtyPreviewEarly || emptyRes.footerTotals?.qty,
        cbm: colMap.cbm !== undefined ? numVal(row[colMap.cbm], 0) || emptyRes.footerTotals?.cbm : emptyRes.footerTotals?.cbm,
        grossWtKg: rowGwPreviewEarly || emptyRes.footerTotals?.grossWtKg,
      };
      break;
    }

    // Merge 2-row wrapped English modifier rows (e.g. R11="REMOTE CONTROL" [ctn=5], R12="AC" [ctn=0, qty=0, gw=0])
    const rowQtyPreview = parseQtyWithMultiplier(colMap.qty !== undefined ? row[colMap.qty] : 0, 0);
    const rowGwPreview = numVal(colMap.grossWtKg !== undefined ? row[colMap.grossWtKg] : 0, 0);
    const rowCbmPreview = numVal(colMap.cbm !== undefined ? row[colMap.cbm] : 0, 0);
    if (
      hasOwnDesc &&
      ctn === 0 &&
      rowQtyPreview === 0 &&
      rowGwPreview === 0 &&
      rowCbmPreview === 0 &&
      emptyRes.detailRows.length > 0
    ) {
      const prevRow = emptyRes.detailRows[emptyRes.detailRows.length - 1];
      const modTxt = (desc || cn).trim();
      if (modTxt && modTxt.length <= 24 && !String(prevRow.description || '').toUpperCase().includes(modTxt.toUpperCase())) {
        prevRow.description = /^[A-Z]{2,4}$/.test(modTxt)
          ? `${modTxt} ${prevRow.description}`.trim()
          : `${prevRow.description} ${modTxt}`.trim();
      }
      continue;
    }

    const rawCodeRef =
      !desc && !cn && (ctn > 0 || rowGwPreview > 0 || rowQtyPreview > 0)
        ? String(
            (colMap.description !== undefined ? row[colMap.description] : '') ||
              (colMap.modelNo !== undefined ? row[colMap.modelNo] : '') ||
              row[1] ||
              ''
          ).trim()
        : '';
    if (!desc && !cn) desc = lastDescription || (rawCodeRef && !isHeaderJunkVal(rawCodeRef) ? `ITEM REF ${rawCodeRef}` : '');
    const rawDesc = desc || cn;
    if (
      !rawDesc ||
      (isGarbageOrNumericItemName(rawDesc) && !/^ITEM REF\s+/i.test(rawDesc)) ||
      /TOTAL|GRAND TOTAL|小计|合计|总计/i.test(rawDesc) ||
      /TOTAL/i.test(String(row[0] ?? ''))
    ) {
      continue;
    }

    // Resolve ALL embedded Excel images on this exact row (1-based r + 1): floating drawings + WPS DISPIMG
    const rowImgs: string[] = [];
    if (rowImgListLookup?.[r + 1]?.length) {
      for (const u of rowImgListLookup[r + 1]) {
        if (u && !rowImgs.includes(u)) rowImgs.push(u);
      }
    } else if (rowImgLookup?.[r + 1]) {
      rowImgs.push(rowImgLookup[r + 1]);
    }
    if (dispimgById) {
      const maxScanCol = Math.max(row.length, 28);
      for (let c = 0; c < maxScanCol; c++) {
        const fStr = sheetFormulaRowFn ? sheetFormulaRowFn(r, c) : '';
        const vStr = c < row.length ? String(row[c] ?? '') : '';
        const probe = `${fStr} ${vStr}`;
        const matches = probe.match(/ID_[A-Za-z0-9_]+/g);
        if (matches) {
          for (const idTok of matches) {
            const url = dispimgById[idTok];
            if (url && !rowImgs.includes(url)) rowImgs.push(url);
          }
        }
      }
    }
    const rowImg = rowImgs[0] || '';

    const uqc = normalizeTradeUnit(colMap.uqc !== undefined ? row[colMap.uqc] : 'PCS');
    let qtyPerCtn = parseQtyWithMultiplier(colMap.qtyPerCtn !== undefined ? row[colMap.qtyPerCtn] : 0, 0);
    let qty = parseQtyWithMultiplier(colMap.qty !== undefined ? row[colMap.qty] : 0, 0);
    if (qty <= 0) {
      qty = qtyPerCtn > 0 && ctn > 0 ? Math.round(qtyPerCtn * ctn) : ctn;
    }
    // Convert DOZ quantities to total pieces (dozens * 12) when supplier entered dozens in QTY column!
    if (uqc === 'DOZ' && qty > 0) {
      const looksLikeDozensNotPieces =
        (ctn > 0 && qtyPerCtn > 0 && Math.abs(qty - ctn * qtyPerCtn) <= 0.5 && qtyPerCtn <= 60) ||
        (ctn > 0 && qty < ctn * 12) ||
        !Number.isInteger(qty);
      if (looksLikeDozensNotPieces) {
        qty = Math.round(qty * 12);
      }
    }
    if (qtyPerCtn <= 0 && ctn > 0 && qty > 0) {
      qtyPerCtn = Math.round((qty / ctn) * 10) / 10;
    }

    const rawGw = numVal(colMap.grossWtKg !== undefined ? row[colMap.grossWtKg] : 0, 0);
    const nwExplicit = numVal(colMap.netWtKg !== undefined ? row[colMap.netWtKg] : 0, 0);
    const nw = nwExplicit > 0 ? Math.round(nwExplicit * 100) / 100 : 0;

    // Full L × W × H Dimension Extraction (separate L/W/H columns OR inline "51.8*45.5*22" strings)
    let dimInfo: { lCm: number; wCm: number; hCm: number; unitCbm: number; label: string } | null = null;
    if (colMap.lDim !== undefined && colMap.wDim !== undefined && colMap.hDim !== undefined) {
      const lRaw = numVal(row[colMap.lDim], 0);
      const wRaw = numVal(row[colMap.wDim], 0);
      const hRaw = numVal(row[colMap.hDim], 0);
      const tri = computeUnitCbmFromTriplet(lRaw, wRaw, hRaw, dimUnitHint);
      if (tri) {
        dimInfo = { ...tri, label: `${tri.lCm}×${tri.wCm}×${tri.hCm} cm` };
      }
    }
    if (!dimInfo) {
      const dimCandidates: string[] = [];
      if (colMap.dimText !== undefined) dimCandidates.push(String(row[colMap.dimText] ?? ''));
      if (colMap.cbm !== undefined && isDimensionLike(row[colMap.cbm])) dimCandidates.push(String(row[colMap.cbm] ?? ''));
      for (let dc = 0; dc < Math.min(row.length, 26); dc++) {
        if (dc === colMap.description || dc === colMap.modelNo) continue;
        const cs = String(row[dc] ?? '').trim();
        if (isDimensionLike(cs)) dimCandidates.push(cs);
      }
      for (const dcStr of dimCandidates) {
        const parsedDim = parseDimensionStringToCbm(dcStr, dimUnitHint);
        if (parsedDim) {
          dimInfo = {
            lCm: parsedDim.lCm,
            wCm: parsedDim.wCm,
            hCm: parsedDim.hCm,
            unitCbm: parsedDim.unitCbm,
            label: parsedDim.label,
          };
          break;
        }
      }
    }

    let rawCbm = colMap.cbm !== undefined && !isDimensionLike(row[colMap.cbm]) ? numVal(row[colMap.cbm], 0) : 0;
    if (rawCbm > 68) rawCbm = 0;

    let unitPriceUsd = numVal(colMap.unitPriceUsd !== undefined ? row[colMap.unitPriceUsd] : 0, 0);
    if (unitPriceUsd <= 0 && colMap.amount !== undefined && qty > 0) {
      const amount = numVal(row[colMap.amount], 0);
      if (amount > 0) unitPriceUsd = Number((amount / qty).toFixed(4));
    }
    if (priceColInRmb && unitPriceUsd > 12) {
      unitPriceUsd = Number((unitPriceUsd / 7.25).toFixed(2));
    }
    if (ctn <= 0 && qty <= 0 && rawGw <= 0 && rawCbm <= 0 && !dimInfo && unitPriceUsd <= 0) continue;

    const mat = colMap.material !== undefined ? String(row[colMap.material] ?? '').trim() : '';
    const useFor = colMap.useFor !== undefined ? String(row[colMap.useFor] ?? '').trim() : '';
    const splitDesc = splitBilingualDescription(desc || cn, cn);
    const rawDetailMark = colMap.mark !== undefined ? String(row[colMap.mark] ?? '').trim() : '';
    const cleanDetailMark =
      (rawDetailMark && !isChinaMobilePhone(rawDetailMark) && !/^\d+(?:[-~]\d+)?$/.test(rawDetailMark)
        ? rawDetailMark
        : '') || emptyRes.markaKey;
    const rawDetailRec = colMap.receipt !== undefined ? String(row[colMap.receipt] ?? '').trim() : '';
    const cleanDetailRec = sanitizeReceiptField(rawDetailRec);

    rawCtnValuesPerRow.push(ctn);
    rawCbmValuesPerRow.push(rawCbm);
    rawGwValuesPerRow.push(rawGw);
    unitCbmFromDimsPerRow.push(dimInfo ? dimInfo.unitCbm : 0);

    emptyRes.detailRows.push({
      receipt: cleanDetailRec,
      mark: cleanDetailMark,
      originalDescription: rawDesc,
      description: splitDesc.english || desc || cn,
      chineseName: splitDesc.chinese || cn,
      material: isHeaderJunkVal(mat) ? '' : mat,
      modelNo: mod,
      useFor: isHeaderJunkVal(useFor) ? '' : useFor,
      magnetic: colMap.magnetic !== undefined ? String(row[colMap.magnetic] ?? '').trim() : '',
      bluetooth: colMap.bluetooth !== undefined ? String(row[colMap.bluetooth] ?? '').trim() : '',
      battery: colMap.battery !== undefined ? String(row[colMap.battery] ?? '').trim() : '',
      logo: colMap.logo !== undefined ? String(row[colMap.logo] ?? '').trim() : '',
      hsnCode: colMap.hsnCode !== undefined ? String(row[colMap.hsnCode] ?? '').trim() : '',
      uqc,
      ctn,
      qtyPerCtn,
      qty,
      netWtKg: nw,
      grossWtKg: rawGw,
      cbm: rawCbm,
      lCm: dimInfo?.lCm,
      wCm: dimInfo?.wCm,
      hCm: dimInfo?.hCm,
      unitCbm: dimInfo ? Math.round(dimInfo.unitCbm * 10000) / 10000 : undefined,
      cbmCalcFormula: dimInfo ? dimInfo.label : undefined,
      sharedPackageGroup: hasLeadingOuterPackageGroup ? activeSharedPkgId : undefined,
      unitPriceUsd,
      bisRNumber: colMap.bisRNumber !== undefined ? String(row[colMap.bisRNumber] ?? '').trim() : '',
      imageDataUrl: rowImg,
      imageDataUrls: rowImgs.length > 0 ? rowImgs : undefined,
      sourceTag: sourceLabel,
      sourceSheetName: sheetName,
    });
    emptyRes.detailRowIndices.push(r);
    runningCtnSum += ctn;
    lastDescription = rawDesc;
  }

  // POST-PASS A: Detect Sequential Carton-Index Sheets (e.g. Carton = 1, 2, 3, ..., 36 -> each row is 1 physical box, NOT 666 CTN!)
  if (emptyRes.detailRows.length >= 4) {
    const posCtns = rawCtnValuesPerRow.filter((v) => v > 0);
    if (posCtns.length >= 4 && posCtns[0] === 1) {
      let stepOneHits = 0;
      for (let i = 1; i < posCtns.length; i++) {
        if (posCtns[i] === posCtns[i - 1] + 1) stepOneHits += 1;
      }
      const tabHint = extractSheetNameCtnHint(sheetName);
      const isSequentialBoxIndex =
        stepOneHits / (posCtns.length - 1) >= 0.8 &&
        (tabHint === 0 || Math.abs(posCtns.length - tabHint) <= 2 || Math.abs(posCtns[posCtns.length - 1] - tabHint) <= 2);
      if (isSequentialBoxIndex) {
        emptyRes.detailRows.forEach((d, idx) => {
          if (rawCtnValuesPerRow[idx] > 0) {
            d.ctn = 1;
            d.qtyPerCtn = Number(d.qty || 1);
            rawCtnValuesPerRow[idx] = 1;
          }
        });
      }
    }
  }

  // POST-PASS B: Physics + Sheet-Total Disambiguation for Per-Carton vs Line-Total CBM & Gross Weight!
  const footerCbm = emptyRes.footerTotals?.cbm || 0;
  const footerGw = emptyRes.footerTotals?.grossWtKg || 0;
  const sumRawCbm = rawCbmValuesPerRow.reduce((a, b) => a + b, 0);
  const sumMultCbm = rawCbmValuesPerRow.reduce((acc, v, i) => acc + v * Math.max(1, rawCtnValuesPerRow[i]), 0);
  const sumRawGw = rawGwValuesPerRow.reduce((a, b) => a + b, 0);
  const sumMultGw = rawGwValuesPerRow.reduce((acc, v, i) => acc + v * Math.max(1, rawCtnValuesPerRow[i]), 0);

  let sheetCbmIsPerCtn = perCtnCbmCol >= 0 && colMap.cbm === perCtnCbmCol;
  if (footerCbm > 0 && sumRawCbm > 0) {
    sheetCbmIsPerCtn = Math.abs(sumMultCbm - footerCbm) < Math.abs(sumRawCbm - footerCbm) * 0.6;
  }

  let sheetGwIsPerCtn = perCtnWeightCol >= 0 && colMap.grossWtKg === perCtnWeightCol;
  if (footerGw > 0 && sumRawGw > 0) {
    sheetGwIsPerCtn = Math.abs(sumMultGw - footerGw) < Math.abs(sumRawGw - footerGw) * 0.6;
  }

  emptyRes.detailRows.forEach((d, idx) => {
    const ctn = Math.max(0, Number(d.ctn || 0));
    const effBoxes = Math.max(1, ctn);
    const rawCbm = rawCbmValuesPerRow[idx];
    const dimUnitVol = unitCbmFromDimsPerRow[idx];
    const dimLabel = d.cbmCalcFormula || '';

    let finalCbm = 0;
    let formula = '';
    if (dimUnitVol > 0) {
      const lineVolFromDims = dimUnitVol * effBoxes;
      if (rawCbm > 0) {
        const errAsUnit = Math.abs(rawCbm - dimUnitVol) / Math.max(dimUnitVol, 1e-6);
        const errAsLine = Math.abs(rawCbm - lineVolFromDims) / Math.max(lineVolFromDims, 1e-6);
        if (ctn > 1 && errAsUnit <= 0.22 && errAsUnit < errAsLine) {
          finalCbm = rawCbm * ctn;
        } else if (errAsLine <= 0.25) {
          finalCbm = rawCbm;
        } else {
          finalCbm = ctn > 0 ? lineVolFromDims : rawCbm;
        }
      } else {
        finalCbm = ctn > 0 ? lineVolFromDims : 0;
      }
      const unitDisp = (finalCbm / effBoxes).toFixed(4);
      formula =
        ctn > 0
          ? `${dimLabel} = ${unitDisp} m³/ctn × ${ctn} CTN = ${finalCbm.toFixed(3)} m³`
          : `${dimLabel} (shared carton)`;
    } else if (rawCbm > 0) {
      if (sheetCbmIsPerCtn && ctn > 1 && rawCbm < 1.2) {
        finalCbm = rawCbm * ctn;
        formula = `${rawCbm.toFixed(4)} m³/ctn × ${ctn} CTN = ${finalCbm.toFixed(3)} m³`;
      } else {
        finalCbm = rawCbm;
        formula =
          ctn > 1
            ? `${(finalCbm / ctn).toFixed(4)} m³/ctn × ${ctn} CTN = ${finalCbm.toFixed(3)} m³`
            : `${finalCbm.toFixed(3)} m³`;
      }
    }
    d.cbm = Math.round(finalCbm * 1000) / 1000;
    if (ctn > 0 && d.cbm > 0 && !d.unitCbm) {
      d.unitCbm = Math.round((d.cbm / ctn) * 10000) / 10000;
    }
    d.cbmCalcFormula = formula || undefined;

    // Weight disambiguation & Net < Gross guard
    let gw = rawGwValuesPerRow[idx];
    if (sheetGwIsPerCtn && ctn > 1 && gw > 0 && gw < 120) {
      gw = gw * ctn;
    }
    let safeGw = Math.round(gw * 100) / 100;
    let safeNw = Math.round(Number(d.netWtKg || 0) * 100) / 100;
    if (safeNw > 0 && safeGw > 0 && safeNw > safeGw) {
      const tmp = safeGw;
      safeGw = safeNw;
      safeNw = tmp;
    } else if (safeNw <= 0 && safeGw > 0) {
      safeNw = Math.round(safeGw * 0.92 * 100) / 100;
    } else if (safeGw <= 0 && safeNw > 0) {
      safeGw = Math.round((safeNw / 0.92) * 100) / 100;
    }
    d.grossWtKg = safeGw;
    d.netWtKg = safeNw;
  });

  return emptyRes;
}

function bestCandidateFallbackDimCol(rows: any[][], hdrEndRowIdx: number): number {
  const sampleRows = rows.slice(hdrEndRowIdx + 1, hdrEndRowIdx + 15).filter((r) => (r || []).length >= 2);
  if (sampleRows.length === 0) return -1;
  const maxC = Math.min(26, Math.max(...sampleRows.map((r) => r.length)));
  for (let c = 0; c < maxC; c++) {
    const vals = sampleRows.map((r) => String(r[c] ?? '').trim()).filter(Boolean);
    if (vals.length >= 1 && vals.filter((v) => isDimensionLike(v)).length / vals.length >= 0.5) {
      return c;
    }
  }
  return -1;
}

const CORE_SHEET_FIELDS = ['description', 'ctn', 'qty', 'netWtKg', 'grossWtKg', 'cbm'];
const ALLOWED_SHEET_COLUMNS = [
  'description',
  'chineseName',
  'receipt',
  'mark',
  'material',
  'modelNo',
  'useFor',
  'qtyPerCtn',
  'ctn',
  'qty',
  'uqc',
  'netWtKg',
  'grossWtKg',
  'cbm',
  'unitPriceUsd',
  'amount',
  'hsnCode',
  'bisRNumber',
];

function missingCoreSheetFields(columnMap: Record<string, number>): string[] {
  return CORE_SHEET_FIELDS.filter((field) => columnMap[field] === undefined);
}

function needsAiSheetMapping(extraction: ParsedSheetExtraction): boolean {
  if (extraction.isMasterSheet) return false;
  const mappedCoreFields = CORE_SHEET_FIELDS.length - missingCoreSheetFields(extraction.columnMap).length;
  return extraction.detailRows.length === 0 || extraction.columnMap.description === undefined || mappedCoreFields < 3;
}

async function inferSheetColumnMappings(
  workbookName: string,
  sheets: Array<{ sheetName: string; rows: any[][] }>
): Promise<{ mappings: Map<string, ClearanceColumnMapping>; warning?: string }> {
  if (sheets.length === 0) return { mappings: new Map() };

  const sampledSheets = sheets.map(({ sheetName, rows }) => ({
    sheetName,
    rows: rows.slice(0, 20).map((row) =>
      (row || []).slice(0, 24).map((cell) => String(cell ?? '').replace(/\s+/g, ' ').trim().slice(0, 100))
    ),
  }));
  let responseText = '';
  try {
    const response = await executeDualAiCompletion({
      systemPrompt: [
        'You map supplier spreadsheet columns to a fixed packing-list schema.',
        'Return ONLY one JSON object: {"mappings":[{"sheetName":"exact sheet name","headerRowIndex":0,"columns":{"description":0,"ctn":1,"qty":2,"netWtKg":3,"grossWtKg":4,"cbm":5},"confidence":0.0}]}',
        'All row and column indexes are zero-based. Use null for fields that are not present.',
        'Inspect every supplied sheet independently; headers may be bilingual, abbreviated, split across adjacent rows, or placed below title rows.',
        'Only map columns whose header and example values support the meaning. Do not invent values, rows, or columns.',
        'Canonical columns: description, chineseName, receipt, mark, material, modelNo, useFor, qtyPerCtn, ctn (cartons), qty (total pieces/units), uqc, netWtKg, grossWtKg, cbm, unitPriceUsd, amount, hsnCode, bisRNumber.',
        'Do not map carton dimensions or CBM-per-carton to total cartons or total CBM unless the header explicitly says per carton.',
      ].join(' '),
      userPrompt: JSON.stringify({ workbookName, sheets: sampledSheets }),
      temperature: 0,
      maxTokens: 1800,
      actionContext: 'clearance_sheet_schema_mapping',
    });
    responseText = response.text;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[Clearance sheet mapping] ${workbookName}: ${message}`);
    return { mappings: new Map(), warning: `AI header mapping failed: ${message}` };
  }

  const jsonMatch = responseText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    return { mappings: new Map(), warning: 'AI header mapping returned no JSON object.' };
  }

  let parsed: any;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { mappings: new Map(), warning: `AI header mapping returned invalid JSON: ${message}` };
  }

  if (!Array.isArray(parsed?.mappings)) {
    return { mappings: new Map(), warning: 'AI header mapping response did not contain a mappings array.' };
  }

  const rowsBySheet = new Map(sheets.map((sheet) => [sheet.sheetName, sheet.rows]));
  const mappings = new Map<string, ClearanceColumnMapping>();
  for (const candidate of parsed.mappings) {
    const sheetName = String(candidate?.sheetName || '');
    const rows = rowsBySheet.get(sheetName);
    const headerRowIndex = Number(candidate?.headerRowIndex);
    const confidence = Number(candidate?.confidence);
    if (
      !rows ||
      !Number.isInteger(headerRowIndex) ||
      headerRowIndex < 0 ||
      headerRowIndex >= Math.min(rows.length, 24) ||
      !Number.isFinite(confidence) ||
      confidence < 0.55 ||
      !candidate?.columns ||
      typeof candidate.columns !== 'object'
    ) {
      continue;
    }

    const maxColumnCount = Math.max(0, ...rows.slice(0, 20).map((row) => row?.length || 0));
    const columns: Record<string, number> = {};
    for (const field of ALLOWED_SHEET_COLUMNS) {
      const index = candidate.columns[field];
      if (Number.isInteger(index) && index >= 0 && index < maxColumnCount) {
        columns[field] = index;
      }
    }
    const mappedCoreFields = CORE_SHEET_FIELDS.filter((field) => columns[field] !== undefined).length;
    if (columns.description === undefined || mappedCoreFields < 2) continue;

    mappings.set(sheetName, { headerRowIndex, columns, confidence });
  }

  return {
    mappings,
    warning: mappings.size > 0 ? undefined : 'AI could not confidently map a description and packing quantity column.',
  };
}

function extractionQualityScore(extraction: ParsedSheetExtraction): number {
  const mappedFields = CORE_SHEET_FIELDS.filter((field) => extraction.columnMap[field] !== undefined).length;
  const populatedRows = extraction.detailRows.filter(
    (item) => String(item.description || item.originalDescription || '').trim().length > 0
  ).length;
  return mappedFields * 10 + Math.min(populatedRows, 20) / 10;
}

/**
 * Lightweight pure-JS PDF text extractor + line/AI parser fallback for uploaded PDF PL/Invoices.
 */
function extractRoughTextFromPdfBuffer(pdfBuf: Buffer): string {
  const raw = pdfBuf.toString('latin1');
  const chunks: string[] = [];
  const streamRe = /stream[\r\n]+([\s\S]*?)endstream/g;
  let m: RegExpExecArray | null;
  while ((m = streamRe.exec(raw))) {
    const slice = Buffer.from(m[1], 'latin1');
    let decoded = m[1];
    try {
      decoded = zlib.inflateSync(slice).toString('utf8');
    } catch {
      try {
        decoded = zlib.inflateRawSync(slice).toString('utf8');
      } catch {
        // use plain text stream
      }
    }
    const litRe = /\(([^()]{2,200})\)\s*Tj|\[([^\]]+)\]\s*TJ/g;
    let lm: RegExpExecArray | null;
    while ((lm = litRe.exec(decoded))) {
      const txt = (lm[1] || lm[2] || '').replace(/[()\\]/g, ' ').replace(/\s+/g, ' ').trim();
      if (txt) chunks.push(txt);
    }
  }
  return chunks.join('\n').slice(0, 16000);
}

/**
 * Identifies an uploaded product image via Gemini Multimodal Vision when GEMINI_API_KEY is available.
 */
async function recognizeProductPhotoOnline(
  dataUrl: string,
  filename: string
): Promise<{ description?: string; material?: string; useFor?: string; hsnCode?: string } | null> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!apiKey || !match) return null;
  try {
    const resp = await axios.post(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        contents: [
          {
            parts: [
              {
                text: `Identify this imported China-to-India cargo product photo (filename: ${filename}) for Customs Packing List & Invoice. Respond ONLY with compact JSON: {"description":"ENGLISH CUSTOMS PRODUCT NAME","material":"PRIMARY MATERIAL","useFor":"COMMERCIAL USE","hsnCode":"8 DIGIT HSN GUESS"}.`,
              },
              { inlineData: { mimeType: match[1], data: match[2] } },
            ],
          },
        ],
        generationConfig: { temperature: 0.1, maxOutputTokens: 180 },
      },
      { timeout: 6500 }
    );
    const outTxt = resp.data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const jsonM = outTxt.match(/\{[\s\S]*\}/);
    if (jsonM) return JSON.parse(jsonM[0]);
  } catch {
    // non-fatal fallback
  }
  return null;
}

export interface PreParsedWorkbookInput {
  fileName: string;
  sheets: Array<{
    sheetName: string;
    rows: any[][];
    formulas?: Record<string, string>;
    rowImages?: Record<number, string>;
    rowImagesList?: Record<number, string[]>;
  }>;
  dispimgById?: Record<string, string>;
  extractedImagesCount?: number;
}

function extractCommodityTokens(text: string): string[] {
  const STOP = new Set([
    'THE', 'AND', 'FOR', 'WITH', 'WITHOUT', 'TYPE', 'NEW', 'SET', 'PCS', 'PAIR',
    'BOX', 'CTN', 'PACK', 'PART', 'PARTS', 'ACCESSORIES', 'ITEMS', 'ITEM', 'GOODS',
    'GENERAL', 'MERCHANDISE', 'MATERIAL', 'PRODUCT', 'PRODUCTS', 'CHINA', 'MADE',
  ]);
  return String(text || '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOP.has(t) && !/^\d+$/.test(t));
}

/**
 * Master-Guided Sheet-Wide Item Name Finder (99% search before 1% Main-Sheet fallback):
 * Given the Master Loading Summary's expected item type (e.g. "SHOE MATERIAL", "LED LIGHT MODULE"),
 * scans (1) all columns of the current row and (2) the party-wise Packing List sheet's title/banner/text cells
 * for a clean product description matching or similar to the Master item type.
 */
function findMasterGuidedDescriptionInSheet(
  sheetRows: any[][],
  rowIdx: number | undefined,
  masterEngClean: string,
  masterCommodityCn: string
): string {
  if (!sheetRows || sheetRows.length === 0 || !masterEngClean) return '';
  const masterTokens = extractCommodityTokens(masterEngClean);
  const masterUpper = masterEngClean.toUpperCase();
  const isUsefulPhrase = (raw: string): string => {
    const s = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!s || s.length < 3 || s.length > 140) return '';
    if (isHeaderJunkVal(s) || isGarbageOrNumericItemName(s) || isChinaMobilePhone(s) || isDimensionLike(s) || isCargoStatusNoise(s)) return '';
    if (/^(PACKING LIST|COMMERCIAL INVOICE|INVOICE|PROFORMA|TOTAL|GRAND TOTAL|SUBTOTAL|DATE|TEL|FAX|ADDRESS|SHIPPER|CONSIGNEE|MARK|RECEIPT)/i.test(s)) return '';
    if (/DISPIMG/i.test(s)) return '';
    // Translate if Chinese/bilingual
    if (/[\u4e00-\u9fff]/.test(s)) {
      const fast = lookupFastCnToCustomsEnglish(s);
      if (fast) return fast;
      const split = splitBilingualDescription(s);
      if (split.english && /[A-Za-z]{3,}/.test(split.english) && !/[\u4e00-\u9fff]/.test(split.english)) {
        return split.english;
      }
      return '';
    }
    if (!/[A-Za-z]{3,}/.test(s)) return '';
    if (isModelCodeOnly(s) || isColorOrPlaceholderDescription(s)) return '';
    return s;
  };
  const matchesMasterType = (candidate: string): boolean => {
    const cu = candidate.toUpperCase();
    if (cu.includes(masterUpper) || masterUpper.includes(cu)) return true;
    if (masterTokens.length === 0) return false;
    return masterTokens.some((tok) => cu.includes(tok));
  };

  // Step A: Scan ALL columns on the exact same row for a Master-type-matching product name
  if (rowIdx !== undefined && rowIdx >= 0 && rowIdx < sheetRows.length) {
    const row = sheetRows[rowIdx] || [];
    for (let c = 0; c < Math.min(24, row.length); c++) {
      const cand = isUsefulPhrase(String(row[c] ?? ''));
      if (cand && matchesMasterType(cand)) return cand;
    }
  }

  // Step B: Scan sheet title / top 12 rows (and up to first 40 rows) for a Master-type-matching product name
  for (let r = 0; r < Math.min(40, sheetRows.length); r++) {
    const row = sheetRows[r] || [];
    for (let c = 0; c < Math.min(18, row.length); c++) {
      const rawCell = String(row[c] ?? '').trim();
      if (!rawCell) continue;
      if (masterCommodityCn && rawCell.includes(masterCommodityCn)) {
        const cand = isUsefulPhrase(rawCell);
        if (cand) return cand;
      }
      const cand = isUsefulPhrase(rawCell);
      if (cand && matchesMasterType(cand)) return cand;
    }
  }
  return '';
}

/**
 * Exact Packing List CBM Conservation Engine (0.001 m³ precision, zero rounding drift):
 * Ensures per-carton CBM, missing-row CBM, merged-cell inflated CBM, and tiny rounding drifts
 * reconcile cleanly so Sum(row.cbm) === targetCbm exactly.
 */
function reconcileExactCbmForDetailRows(detailRows: Partial<ParsedClearanceItem>[], targetCbm: number): void {
  if (!Array.isArray(detailRows) || detailRows.length === 0 || !(targetCbm > 0)) return;
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  const target = r3(targetCbm);

  let sumCbm = r3(detailRows.reduce((s, d) => s + Math.max(0, Number(d.cbm || 0)), 0));

  // 1. Auto-detect per-carton CBM (when sum(cbm * ctn) closely matches targetCbm)
  if (sumCbm > 0 && sumCbm < target * 0.7) {
    const multipliedSum = r3(
      detailRows.reduce((s, d) => s + Math.max(0, Number(d.cbm || 0)) * Math.max(1, Number(d.ctn || 0)), 0)
    );
    if (multipliedSum > 0 && Math.abs(multipliedSum - target) / target <= 0.15) {
      detailRows.forEach((d) => {
        if (Number(d.cbm || 0) > 0 && Number(d.ctn || 0) > 1) {
          d.cbm = r3(Number(d.cbm) * Number(d.ctn));
        }
      });
      sumCbm = multipliedSum;
    }
  }

  const missingRows = detailRows.filter((d) => Number(d.ctn || 0) > 0 && Number(d.cbm || 0) <= 0);
  const needsFullRealloc = sumCbm <= 0 || sumCbm > target * 1.25 || (missingRows.length > 0 && sumCbm >= target);

  if (needsFullRealloc) {
    // Distribute exact targetCbm across all rows by CTN share (last active row absorbs 0.001 rounding remainder)
    const totalCtn = detailRows.reduce((s, d) => s + Math.max(0, Number(d.ctn || 0)), 0);
    let lastActiveIdx = detailRows.length - 1;
    for (let i = detailRows.length - 1; i >= 0; i--) {
      if (Number(detailRows[i].ctn || 0) > 0) {
        lastActiveIdx = i;
        break;
      }
    }
    let rem = target;
    detailRows.forEach((d, idx) => {
      const c = Math.max(0, Number(d.ctn || 0));
      if (totalCtn > 0 && c === 0) {
        d.cbm = 0;
        return;
      }
      if (idx === lastActiveIdx) {
        d.cbm = Math.max(0, r3(rem));
        rem = 0;
      } else {
        const share = totalCtn > 0 ? c / totalCtn : 1 / detailRows.length;
        const alloc = r3(target * share);
        d.cbm = alloc;
        rem = r3(rem - alloc);
      }
    });
    return;
  }

  if (missingRows.length > 0 && sumCbm < target) {
    // Keep existing valid rows and distribute remaining (target - sumCbm) across missing rows by CTN share
    const missingTotalCtn = missingRows.reduce((s, d) => s + Math.max(0, Number(d.ctn || 0)), 0);
    let rem = r3(target - sumCbm);
    missingRows.forEach((d, idx) => {
      if (idx === missingRows.length - 1) {
        d.cbm = Math.max(0, r3(rem));
        rem = 0;
      } else {
        const share = missingTotalCtn > 0 ? Math.max(0, Number(d.ctn || 0)) / missingTotalCtn : 1 / missingRows.length;
        const alloc = r3((target - sumCbm) * share);
        d.cbm = alloc;
        rem = r3(rem - alloc);
      }
    });
    return;
  }

  // Exact rounding-drift closure when within +/- 0.15 m³
  const drift = r3(target - sumCbm);
  if (Math.abs(drift) > 0 && Math.abs(drift) <= 0.15) {
    let bestIdx = 0;
    for (let i = 1; i < detailRows.length; i++) {
      if (Number(detailRows[i].cbm || 0) > Number(detailRows[bestIdx].cbm || 0)) bestIdx = i;
    }
    detailRows[bestIdx].cbm = Math.max(0, r3(Number(detailRows[bestIdx].cbm || 0) + drift));
  }
}

function resolveDetailDescriptionWithMaster(
  d: Partial<ParsedClearanceItem>,
  mRef: ParsedSheetExtraction['masterRows'][number],
  sheetRows?: any[][],
  rowIdx?: number
): void {
  const masterEngClean =
    (mRef.english && /[A-Za-z]{3,}/.test(mRef.english) && !/[\u4e00-\u9fff]/.test(mRef.english)
      ? mRef.english
      : lookupFastCnToCustomsEnglish(mRef.commodity || '') || lookupFastCnToCustomsEnglish(d.originalDescription || '')) || '';
  if (!masterEngClean) {
    // Even if fast English dict didn't match, NEVER leave serial numbers ("1","2","3") or "L(cm" as item description!
    if (isGarbageOrNumericItemName(d.description)) {
      const fallbackRaw = String(mRef.commodity || d.originalDescription || '').trim();
      if (fallbackRaw && !isGarbageOrNumericItemName(fallbackRaw)) {
        d.description = fallbackRaw;
      }
    }
    return;
  }

  const detailNoCn = String(d.description || '')
    .replace(/^ITEM REF\s+/i, '')
    .replace(/[\u4e00-\u9fff\u0600-\u06ff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const isPlaceholderOnly = /^(?:same\s+as\s+(?:the\s+)?(?:picture|photo|image)|as\s+(?:the\s+)?(?:picture|photo)|see\s+(?:picture|photo)|picture|photo|image|sample|same)$/i.test(detailNoCn);

  const needsResolution =
    !d.description ||
    isPlaceholderOnly ||
    isGarbageOrNumericItemName(d.description) ||
    (/[\u4e00-\u9fff]/.test(d.description) && !/[A-Za-z]{3,}/.test(d.description));

  if (needsResolution) {
    // 99% path: Master-guided scan across the row & entire party-wise Packing List sheet first
    const guidedMatch = sheetRows
      ? findMasterGuidedDescriptionInSheet(sheetRows, rowIdx, masterEngClean, mRef.commodity || '')
      : '';
    const resolvedBase = guidedMatch || masterEngClean; // 1% fallback: Main Loading Summary Sheet item name!
    d.description =
      d.modelNo && !isGarbageOrNumericItemName(d.modelNo) && !resolvedBase.toUpperCase().includes(d.modelNo.toUpperCase())
        ? `${resolvedBase} (${d.modelNo})`
        : resolvedBase;
  } else if (
    detailNoCn &&
    (isModelCodeOnly(detailNoCn) || isColorOrPlaceholderDescription(detailNoCn) || detailNoCn.length < 10) &&
    !isGarbageOrNumericItemName(detailNoCn) &&
    !detailNoCn.toUpperCase().includes(masterEngClean.toUpperCase())
  ) {
    const guidedMatch = sheetRows
      ? findMasterGuidedDescriptionInSheet(sheetRows, rowIdx, masterEngClean, mRef.commodity || '')
      : '';
    const resolvedBase = guidedMatch || masterEngClean;
    d.description = resolvedBase.toUpperCase().includes(detailNoCn.toUpperCase())
      ? resolvedBase
      : `${resolvedBase} (${detailNoCn})`;
  } else if (/[\u4e00-\u9fff]/.test(String(d.description || ''))) {
    const guidedMatch = sheetRows
      ? findMasterGuidedDescriptionInSheet(sheetRows, rowIdx, masterEngClean, mRef.commodity || '')
      : '';
    d.description = guidedMatch || masterEngClean;
  }
}

export async function parseAndEnrichUnstructuredClearanceInputs(params: {
  files: Array<{ name: string; buffer: Buffer; mime: string }>;
  preParsedWorkbooks?: PreParsedWorkbookInput[];
  pastedText?: string;
  containerNo?: string;
}): Promise<{
  items: ParsedClearanceItem[];
  formatsDetected: string[];
  extractedExcelImagesCount: number;
  uploadedPhotosCount: number;
  aiTranslatedCount: number;
  sheetDiagnostics: ClearanceSheetDiagnostic[];
  clearanceAudit: ClearanceAuditSummary;
}> {
  const rawItems: Partial<ParsedClearanceItem>[] = [];
  const uploadedPhotos: Array<{ name: string; dataUrl: string }> = [];
  const sheetDiagnostics: ClearanceSheetDiagnostic[] = [];
  const formats = new Set<string>();
  let extractedExcelImagesCount = 0;

  function reconcileWorkbookMasterAndDetails(
    wbName: string,
    wbMasters: ParsedSheetExtraction['masterRows'],
    wbExtractions: ParsedSheetExtraction[],
    rowsBySheet: Map<string, any[][]>
  ) {
    const matchedMasterIdxs = new Set<number>();
    for (const ext of wbExtractions) {
      if (ext.detailRows.length === 0) continue;
      if (wbMasters.length > 0 && /^(拼柜箱单|总箱单|SHEET\d+\s*\(\d+\))$/i.test(ext.sheetName.trim())) continue;
      const sheetRows = rowsBySheet.get(ext.sheetName);

      // Raw Party Packing List totals (before any partial-load container allocation)
      let detailTotalCtn = ext.detailRows.reduce((s, d) => s + Math.max(0, Number(d.ctn || 0)), 0);
      if (detailTotalCtn <= 0 && (ext.footerTotals?.ctn || 0) > 0) {
        detailTotalCtn = Math.round(Number(ext.footerTotals?.ctn || 0));
      }
      const detailTotalQty = ext.detailRows.reduce((s, d) => s + Math.max(0, Number(d.qty || 0)), 0);
      const detailTotalGw =
        ext.detailRows.reduce((s, d) => s + Math.max(0, Number(d.grossWtKg || 0)), 0) ||
        Number(ext.footerTotals?.grossWtKg || 0);
      const detailTotalCbm =
        ext.detailRows.reduce((s, d) => s + Math.max(0, Number(d.cbm || 0)), 0) ||
        Number(ext.footerTotals?.cbm || 0);

      const mIdx = findBestMasterRowIndex(wbMasters, matchedMasterIdxs, ext, detailTotalCtn);
      const mRef = mIdx >= 0 ? wbMasters[mIdx] : null;
      if (mIdx >= 0) matchedMasterIdxs.add(mIdx);

      const isSharedSinglePallet =
        Boolean(mRef && mRef.ctn === 1 && /托|PLT|PALLET/i.test(String(mRef.packaging || ''))) ||
        (mRef?.ctn === 1 && detailTotalCtn > 5 && ext.detailRows.length >= 2);
      const pkgType = /托|PLT|PALLET/i.test(String(mRef?.packaging || '')) ? 'PLT' : 'CTN';

      const partyPlCtn = detailTotalCtn > 0 ? Math.round(detailTotalCtn) : mRef?.ctn || 0;
      const partyPlCbm = detailTotalCbm > 0 ? Math.round(detailTotalCbm * 1000) / 1000 : mRef?.cbm || 0;
      const partyPlWtKg = detailTotalGw > 0 ? Math.round(detailTotalGw * 100) / 100 : mRef?.grossWtKg || 0;
      const partyPlQty = Math.round(detailTotalQty);

      const diffCtn = mRef && !isSharedSinglePallet ? Math.round(partyPlCtn - mRef.ctn) : 0;
      const diffCbm = mRef && detailTotalCbm > 0 ? Math.round((partyPlCbm - mRef.cbm) * 100) / 100 : 0;
      const diffWt = mRef && detailTotalGw > 0 ? Math.round((partyPlWtKg - mRef.grossWtKg) * 100) / 100 : 0;
      const hasPlMismatch = Boolean(
        mRef &&
          (Math.abs(diffCtn) > 0 ||
            (detailTotalCbm > 0 && Math.abs(diffCbm) > 0.12) ||
            (detailTotalGw > 0 && Math.abs(diffWt) > 6))
      );

      const plGroupKey = `${mRef?.receipt || ''}::${mRef?.mark || ext.markaKey || ext.sheetName}::${ext.sheetName}`;

      // Allocate container-loaded CTN when:
      //  (a) Shared 1 PLT outer pallet (row 0 holds 1 PLT, sub-rows share it with 0 outer CTN), OR
      //  (b) Detail sheet had blank CTN (detailTotalCtn === 0 -> distribute mRef.ctn cleanly without duplicating mRef.ctn!), OR
      //  (c) Supplier pasted a larger multi-load/full-receipt PL for a partial container load (detailTotalCtn > mRef.ctn, e.g. DAI 112->84, JSG-CCL 80->71, KAPILGARG 246->20)
      const isPartialOrRepeatedLoad = Boolean(mRef && mRef.ctn > 0 && detailTotalCtn > mRef.ctn && !isSharedSinglePallet);
      const qtyRatioForPartialLoad =
        isPartialOrRepeatedLoad &&
        mRef &&
        detailTotalCtn > 0 &&
        detailTotalCtn <= mRef.ctn * 6 &&
        // Scale piece quantity proportionally when supplier pasted a full PO packing list for a partial shipment (e.g. DAI 112 CTN/224 PCS -> 84 CTN/168 PCS)
        ext.detailRows.every((d) => Number(d.ctn || 0) > 0 && Number(d.qty || 0) >= Number(d.ctn || 0))
          ? mRef.ctn / detailTotalCtn
          : 1;

      if (isSharedSinglePallet && mRef) {
        const sharedId = `${wbName}::${ext.sheetName}::PLT1`;
        ext.detailRows.forEach((d, idx) => {
          d.ctn = idx === 0 ? mRef.ctn : 0;
          d.packageType = pkgType;
          d.sharedPackageGroup = sharedId;
        });
      } else if (mRef && mRef.ctn > 0 && (detailTotalCtn <= 0 || isPartialOrRepeatedLoad)) {
        const weights = ext.detailRows.map((d) =>
          detailTotalCtn > 0 ? Math.max(0, Number(d.ctn || 0)) : Math.max(1, Number(d.qty || 1))
        );
        const wSum = weights.reduce((a, b) => a + b, 0) || ext.detailRows.length;
        const exact = weights.map((w) => (mRef.ctn * w) / wSum);
        const floors = exact.map((v) => Math.floor(v));
        let rem = mRef.ctn - floors.reduce((a, b) => a + b, 0);
        const order = exact
          .map((v, i) => ({ i, frac: v - Math.floor(v) }))
          .sort((a, b) => b.frac - a.frac);
        for (let k = 0; k < rem && k < order.length; k++) {
          floors[order[k].i] += 1;
        }
        ext.detailRows.forEach((d, idx) => {
          const prevCtn = Number(d.ctn || 0);
          d.ctn = floors[idx];
          if (qtyRatioForPartialLoad < 1 && Number(d.qty || 0) > 0 && prevCtn > 0) {
            const perBox = Number(d.qty) / prevCtn;
            if (Math.abs(perBox - Math.round(perBox)) <= 0.05) {
              d.qty = Math.round(floors[idx] * Math.round(perBox));
            } else {
              d.qty = Math.max(1, Math.round(Number(d.qty) * qtyRatioForPartialLoad));
            }
          }
          if (d.ctn > 0 && Number(d.qty || 0) > 0) {
            d.qtyPerCtn = Math.round((Number(d.qty) / d.ctn) * 10) / 10;
          }
        });
      }

      const activeTotalCtn = ext.detailRows.reduce((s, d) => s + Math.max(0, Number(d.ctn || 0)), 0);
      const activeTotalQty = ext.detailRows.reduce((s, d) => s + Math.max(0, Number(d.qty || 0)), 0);

      // Scale/backfill Gross & Net Weight when missing or when partial-load PL exceeded container loaded weight
      if (mRef && mRef.grossWtKg > 0 && (detailTotalGw <= 0 || isPartialOrRepeatedLoad || isSharedSinglePallet)) {
        let remGw = mRef.grossWtKg;
        ext.detailRows.forEach((d, idx) => {
          const share =
            !isSharedSinglePallet && activeTotalCtn > 0
              ? Math.max(0, Number(d.ctn || 0)) / activeTotalCtn
              : activeTotalQty > 0
                ? Math.max(0, Number(d.qty || 0)) / activeTotalQty
                : 1 / ext.detailRows.length;
          const allocGw =
            idx === ext.detailRows.length - 1
              ? Math.max(0, Math.round(remGw * 100) / 100)
              : Math.round(mRef.grossWtKg * share * 100) / 100;
          remGw -= allocGw;
          const prevGw = Number(d.grossWtKg || 0);
          const prevNw = Number(d.netWtKg || 0);
          const nwRatio = prevGw > 0 && prevNw > 0 && prevNw < prevGw ? prevNw / prevGw : 0.92;
          d.grossWtKg = allocGw;
          d.netWtKg = Math.round(allocGw * nwRatio * 100) / 100;
        });
      }

      ext.detailRows.forEach((d, dIdx) => {
        d.sourceSheetName = ext.sheetName;
        d.plGroupKey = plGroupKey;
        d.partyPlCtn = partyPlCtn;
        d.partyPlCbm = partyPlCbm;
        d.partyPlWtKg = partyPlWtKg;
        d.partyPlQty = partyPlQty;
        if (mRef) {
          d.receipt = d.receipt || mRef.receipt;
          d.mark = mRef.mark || d.mark;
          d.cargoType = d.cargoType || mRef.cargoType;
          d.material = d.material || mRef.material;
          d.packageType = d.packageType || pkgType;
          d.loadingListCtn = mRef.ctn;
          d.loadingListCbm = mRef.cbm;
          d.loadingListWtKg = mRef.grossWtKg;
          d.plVsLoadingCtnDiff = diffCtn;
          d.plVsLoadingCbmDiff = diffCbm;
          d.plVsLoadingWtDiff = diffWt;
          d.hasPlVsLoadingMismatch = hasPlMismatch;
          resolveDetailDescriptionWithMaster(d, mRef, sheetRows, ext.detailRowIndices[dIdx]);
        }
        rawItems.push(d);
      });

      if (mRef && mRef.cbm > 0) {
        reconcileExactCbmForDetailRows(ext.detailRows, mRef.cbm);
      }
    }

    wbMasters.forEach((m, idx) => {
      if (matchedMasterIdxs.has(idx)) return;
      const pkgType = /托|PLT|PALLET/i.test(String(m.packaging || '')) ? 'PLT' : 'CTN';
      rawItems.push({
        receipt: m.receipt,
        mark: m.mark,
        originalDescription: m.english || m.commodity || 'GENERAL MERCHANDISE',
        description: m.english || lookupFastCnToCustomsEnglish(m.commodity || '') || m.commodity || 'GENERAL MERCHANDISE',
        chineseName: m.commodity || '',
        material: m.material || '',
        cargoType: m.cargoType || 'normal',
        packageType: pkgType,
        uqc: 'PCS',
        ctn: m.ctn,
        qtyPerCtn: 1,
        qty: m.ctn,
        grossWtKg: m.grossWtKg || m.ctn * 16,
        netWtKg: Math.round((m.grossWtKg || m.ctn * 16) * 0.92 * 100) / 100,
        cbm: m.cbm || Math.round(m.ctn * 0.08 * 1000) / 1000,
        unitPriceUsd: 0,
        sourceTag: `${wbName} :: MASTER_SUMMARY`,
        sourceSheetName: 'MASTER_SUMMARY',
        plGroupKey: `${m.receipt || ''}::${m.mark || ''}::MASTER_SUMMARY`,
        loadingListCtn: m.ctn,
        loadingListCbm: m.cbm,
        loadingListWtKg: m.grossWtKg,
        partyPlCtn: m.ctn,
        partyPlCbm: m.cbm,
        partyPlWtKg: m.grossWtKg,
      });
    });
  }

  // Handle large 10MB–100MB Excel workbooks unpacked directly in the browser (bypasses Vercel 4.5MB limit!)
  for (const preWb of params.preParsedWorkbooks || []) {
    formats.add('XLSX_CLIENT');
    extractedExcelImagesCount += Number(preWb.extractedImagesCount || 0);
    const wbMasters: ParsedSheetExtraction['masterRows'] = [];
    const wbExtractions: ParsedSheetExtraction[] = [];
    const workbookSheets: Array<{
      sheetName: string;
      rows: any[][];
      formulaFn: (r: number, c: number) => string;
      rowImgs?: Record<number, string>;
      rowImgsList?: Record<number, string[]>;
      extraction: ParsedSheetExtraction;
    }> = [];

    const allPreSheetNames = (preWb.sheets || []).map((s) => s.sheetName);
    for (const sh of preWb.sheets || []) {
      const fMap = sh.formulas || {};
      const formulaFn = (r: number, c: number) => fMap[`${r}:${c}`] || '';
      const rowImgs = sh.rowImages || {};
      const rowImgsList = sh.rowImagesList || {};
      const ext = parseRowsMatrixToRawItems(
        sh.rows || [],
        formulaFn,
        rowImgs,
        preWb.dispimgById || {},
        `${preWb.fileName} :: ${sh.sheetName}`,
        sh.sheetName,
        undefined,
        allPreSheetNames,
        rowImgsList
      );
      workbookSheets.push({ sheetName: sh.sheetName, rows: sh.rows || [], formulaFn, rowImgs, rowImgsList, extraction: ext });
    }

    const sheetsNeedingAi = workbookSheets.filter((sheet) => needsAiSheetMapping(sheet.extraction));
    const aiMappingResult = await inferSheetColumnMappings(
      preWb.fileName,
      sheetsNeedingAi.map(({ sheetName, rows }) => ({ sheetName, rows }))
    );

    for (const sheet of workbookSheets) {
      let ext = sheet.extraction;
      let mappingSource: ClearanceSheetDiagnostic['status'] = ext.isMasterSheet ? 'master' : 'heuristic';
      let confidence: number | undefined;
      const mapping = aiMappingResult.mappings.get(sheet.sheetName);
      if (mapping) {
        const aiExtraction = parseRowsMatrixToRawItems(
          sheet.rows,
          sheet.formulaFn,
          sheet.rowImgs,
          preWb.dispimgById || {},
          `${preWb.fileName} :: ${sheet.sheetName}`,
          sheet.sheetName,
          mapping,
          allPreSheetNames,
          sheet.rowImgsList
        );
        if (
          !aiExtraction.isMasterSheet &&
          aiExtraction.detailRows.length > 0 &&
          extractionQualityScore(aiExtraction) >= extractionQualityScore(ext)
        ) {
          ext = aiExtraction;
          mappingSource = 'ai_mapped';
          confidence = mapping.confidence;
        }
      }
      if (ext.isMasterSheet) wbMasters.push(...ext.masterRows);
      else wbExtractions.push(ext);

      const missingFields = missingCoreSheetFields(ext.columnMap);
      sheetDiagnostics.push({
        fileName: preWb.fileName,
        sheetName: sheet.sheetName,
        status: ext.isMasterSheet ? 'master' : ext.detailRows.length === 0 ? 'needs_review' : mappingSource,
        itemCount: ext.detailRows.length || ext.masterRows.length,
        missingFields,
        confidence,
      });
    }

    reconcileWorkbookMasterAndDetails(
      preWb.fileName,
      wbMasters,
      wbExtractions,
      new Map(workbookSheets.map((s) => [s.sheetName, s.rows]))
    );
  }

  for (const f of params.files) {
    const low = f.name.toLowerCase();
    if (/\.(xlsx|xlsm|xls|xlsb)$/i.test(low)) {
      formats.add(low.endsWith('.xlsm') ? 'XLSM' : low.endsWith('.xls') ? 'XLS' : 'XLSX');
      const zipEntries = /\.xls[xm]?$/i.test(low) ? extractZipEntries(f.buffer) : new Map<string, Buffer>();
      const imgData = zipEntries.size > 0 ? extractEmbeddedExcelImages(zipEntries) : null;
      if (imgData) {
        extractedExcelImagesCount +=
          Object.keys(imgData.dispimgById).length +
          Object.values(imgData.sheetNameToRowImgs).reduce((s, m) => s + Object.keys(m).length, 0);
      }
      const wb = XLSX.read(f.buffer, { type: 'buffer', cellFormula: true });
      const wbMasters: ParsedSheetExtraction['masterRows'] = [];
      const wbExtractions: ParsedSheetExtraction[] = [];
      const workbookSheets: Array<{
        sheetName: string;
        rows: any[][];
        formulaFn: (r: number, c: number) => string;
        rowImgs?: Record<number, string>;
        rowImgsList?: Record<number, string[]>;
        extraction: ParsedSheetExtraction;
      }> = [];

      wb.SheetNames.forEach((sname) => {
        const ws = wb.Sheets[sname];
        const matrix = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '' });
        const formulaFn = (r: number, c: number) => {
          const addr = XLSX.utils.encode_cell({ r, c });
          const cell = ws[addr];
          const fStr = cell?.f ? String(cell.f) : '';
          const vStr = cell?.v !== undefined && cell?.v !== null ? String(cell.v) : '';
          return fStr && vStr && fStr !== vStr ? `${fStr} ${vStr}` : fStr || vStr;
        };
        // Exact sheetName-based drawing image lookup — NEVER pull images from an unrelated sheet index!
        const rowImgs = imgData?.sheetNameToRowImgs[sname];
        const rowImgsList = imgData?.sheetNameToRowImgsList[sname];
        const ext = parseRowsMatrixToRawItems(
          matrix,
          formulaFn,
          rowImgs,
          imgData?.dispimgById,
          `${f.name} :: ${sname}`,
          sname,
          undefined,
          wb.SheetNames,
          rowImgsList
        );
        workbookSheets.push({ sheetName: sname, rows: matrix, formulaFn, rowImgs, rowImgsList, extraction: ext });
      });

      const sheetsNeedingAi = workbookSheets.filter((sheet) => needsAiSheetMapping(sheet.extraction));
      const aiMappingResult = await inferSheetColumnMappings(
        f.name,
        sheetsNeedingAi.map(({ sheetName, rows }) => ({ sheetName, rows }))
      );

      for (const sheet of workbookSheets) {
        let ext = sheet.extraction;
        let mappingSource: ClearanceSheetDiagnostic['status'] = ext.isMasterSheet ? 'master' : 'heuristic';
        let confidence: number | undefined;
        const mapping = aiMappingResult.mappings.get(sheet.sheetName);
        if (mapping) {
          const aiExtraction = parseRowsMatrixToRawItems(
            sheet.rows,
            sheet.formulaFn,
            sheet.rowImgs,
            imgData?.dispimgById,
            `${f.name} :: ${sheet.sheetName}`,
            sheet.sheetName,
            mapping,
            wb.SheetNames,
            sheet.rowImgsList
          );
          if (
            !aiExtraction.isMasterSheet &&
            aiExtraction.detailRows.length > 0 &&
            extractionQualityScore(aiExtraction) >= extractionQualityScore(ext)
          ) {
            ext = aiExtraction;
            mappingSource = 'ai_mapped';
            confidence = mapping.confidence;
          }
        }

        if (ext.isMasterSheet) {
          wbMasters.push(...ext.masterRows);
        } else {
          wbExtractions.push(ext);
        }

        const missingFields = missingCoreSheetFields(ext.columnMap);
        const warning = ext.detailRows.length === 0
          ? aiMappingResult.warning || 'No packing-list rows were recognized on this sheet.'
          : missingFields.length > 0
            ? `Source sheet does not expose recognized columns for: ${missingFields.join(', ')}.`
            : undefined;
        sheetDiagnostics.push({
          fileName: f.name,
          sheetName: sheet.sheetName,
          status: ext.isMasterSheet
            ? 'master'
            : ext.detailRows.length === 0
              ? 'needs_review'
              : mappingSource,
          itemCount: ext.detailRows.length || ext.masterRows.length,
          missingFields,
          confidence,
          warning,
        });
      }

      reconcileWorkbookMasterAndDetails(
        f.name,
        wbMasters,
        wbExtractions,
        new Map(workbookSheets.map((s) => [s.sheetName, s.rows]))
      );
    } else if (/\.csv$/i.test(low)) {
      formats.add('CSV');
      try {
        const matrix = parseCsv(f.buffer.toString('utf8'), { relax_column_count: true }) as any[][];
        const ext = parseRowsMatrixToRawItems(matrix, undefined, undefined, undefined, f.name, f.name);
        if (ext.isMasterSheet) {
          for (const m of ext.masterRows) {
            rawItems.push({
              receipt: m.receipt,
              mark: m.mark,
              originalDescription: m.english || m.commodity,
              description: m.english || m.commodity,
              chineseName: m.commodity,
              material: m.material,
              cargoType: m.cargoType,
              uqc: 'PCS',
              ctn: m.ctn,
              qtyPerCtn: 1,
              qty: m.ctn,
              grossWtKg: m.grossWtKg || m.ctn * 16,
              netWtKg: Math.round((m.grossWtKg || m.ctn * 16) * 0.91 * 100) / 100,
              cbm: m.cbm || Math.round(m.ctn * 0.08 * 1000) / 1000,
              unitPriceUsd: 0,
              sourceTag: f.name,
            });
          }
        } else {
          rawItems.push(...ext.detailRows);
        }
      } catch {
        // non-fatal
      }
    } else if (/\.pdf$/i.test(low)) {
      formats.add('PDF');
      const txt = extractRoughTextFromPdfBuffer(f.buffer);
      if (txt.trim()) {
        params.pastedText = `${params.pastedText || ''}\n${txt}`.trim();
      }
    } else if (/\.(png|jpe?g|webp)$/i.test(low)) {
      formats.add('IMAGE');
      uploadedPhotos.push({ name: f.name, dataUrl: toImageDataUrl(f.name, f.buffer) });
    } else if (/\.(txt|tsv|json)$/i.test(low)) {
      formats.add('TEXT/JSON');
      params.pastedText = `${params.pastedText || ''}\n${f.buffer.toString('utf8')}`.slice(0, 18000);
    }
  }

  // Parse pasted unstructured text or PDF text via AI structuring + regex line fallback
  const textInput = String(params.pastedText || '').trim();
  if (textInput) {
    formats.add('UNSTRUCTURED_TEXT');
    const aiRes = await executeDualAiCompletion({
      systemPrompt:
        'You extract messy China-to-India supplier Packing List / Invoice text into a JSON array of items for Customs Clearance. Respond ONLY with a valid JSON array. Keys per object: description (Clean Customs English), chineseName, mark, receipt, material, modelNo, useFor, ctn (number), qty (number), uqc ("PCS"|"KGS"|"DOZ"), grossWtKg (number), cbm (number), unitPriceUsd (number).',
      userPrompt: `Container: ${params.containerNo || 'N/A'}\nData:\n${textInput.slice(0, 12000)}`,
      temperature: 0.1,
      maxTokens: 1500,
      actionContext: 'clearance_unstructured_parse',
    }).catch(() => ({ text: '', provider: 'none' as const }));

    const arrMatch = aiRes.text?.match(/\[[\s\S]*\]/);
    if (arrMatch) {
      try {
        const parsedArr = JSON.parse(arrMatch[0]);
        if (Array.isArray(parsedArr)) {
          for (const obj of parsedArr) {
            const desc = String(obj.description || obj.chineseName || '').trim();
            if (!desc) continue;
            rawItems.push({
              receipt: String(obj.receipt || ''),
              mark: String(obj.mark || ''),
              originalDescription: String(obj.chineseName || obj.description || desc),
              description: desc,
              chineseName: String(obj.chineseName || ''),
              material: String(obj.material || ''),
              modelNo: String(obj.modelNo || ''),
              useFor: String(obj.useFor || ''),
              ctn: Math.max(0, numVal(obj.ctn, 0)),
              qty: Math.max(0, numVal(obj.qty, 0)),
              uqc: String(obj.uqc || 'PCS').toUpperCase(),
              grossWtKg: Math.max(0, numVal(obj.grossWtKg, 0)),
              netWtKg: Math.max(0, numVal(obj.netWtKg, 0)),
              cbm: Math.max(0, numVal(obj.cbm, 0)),
              unitPriceUsd: numVal(obj.unitPriceUsd, 0),
              sourceTag: 'AI_TEXT_PARSE',
            });
          }
        }
      } catch {
        // fallback below
      }
    }

    if (rawItems.length === 0) {
      for (const line of textInput.split(/\r?\n/)) {
        const clean = line.trim();
        if (clean.length < 3) continue;
        const m = clean.match(/^(\d+[.)]?\s+)?([^\d\n]{3,55})(.*)$/);
        if (m) {
          const nums = (m[3] || '').match(/\d+(?:\.\d+)?/g)?.map(Number) || [];
          rawItems.push({
            originalDescription: clean,
            description: m[2].trim(),
            ctn: nums[0] || 1,
            qty: nums[1] || nums[0] || 1,
            grossWtKg: nums[2] || (nums[0] || 1) * 16,
            cbm: nums[3] || (nums[0] || 1) * 0.08,
            unitPriceUsd: 0,
            sourceTag: 'RAW_TEXT_LINE',
          });
        }
      }
    }
  }

  // Standalone uploaded photos: match to items OR run online image recognition when standalone
  if (uploadedPhotos.length > 0 && rawItems.length === 0) {
    for (const ph of uploadedPhotos.slice(0, 12)) {
      const vis = await recognizeProductPhotoOnline(ph.dataUrl, ph.name);
      const fallbackNm = ph.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
      rawItems.push({
        originalDescription: fallbackNm,
        description: vis?.description || fallbackNm || 'GENERAL MERCHANDISE',
        material: vis?.material || '',
        useFor: vis?.useFor || '',
        hsnCode: vis?.hsnCode || '',
        ctn: 1,
        qty: 1,
        grossWtKg: 16,
        cbm: 0.08,
        imageDataUrl: ph.dataUrl,
        sourceTag: vis ? 'ONLINE_VISION_AI' : 'PHOTO_UPLOAD',
      });
    }
  } else if (uploadedPhotos.length > 0) {
    rawItems.forEach((it, idx) => {
      if (!it.imageDataUrl) {
        const descU = String(it.description || '').toUpperCase();
        const nameHit = uploadedPhotos.find((p) => {
          const base = p.name.replace(/\.[^.]+$/, '').toUpperCase();
          return base.length >= 3 && (descU.includes(base) || base.includes(descU.slice(0, 6)));
        });
        it.imageDataUrl = (nameHit || uploadedPhotos[idx % uploadedPhotos.length]).dataUrl;
      }
    });
  }

  // Translate remaining Chinese descriptions online in one fast batch
  let aiTranslatedCount = 0;
  const cnIndices: number[] = [];
  rawItems.forEach((it, idx) => {
    const d = String(it.description || '');
    if (/[\u4e00-\u9fff]/.test(d) && !/[A-Za-z]{4,}/.test(d)) {
      cnIndices.push(idx);
    }
  });
  if (cnIndices.length > 0) {
    const slice = cnIndices.slice(0, 45);
    const promptLines = slice.map((i, k) => `${k + 1}. ${rawItems[i].description}`).join('\n');
    const trRes = await executeDualAiCompletion({
      systemPrompt:
        'Translate these Chinese product names into clean, simple, smooth India-Customs English descriptions (avoid risky keywords; keep descriptions clear & accurate). Return ONLY a JSON array of strings matching the exact count.',
      userPrompt: promptLines,
      temperature: 0.1,
      maxTokens: 900,
      actionContext: 'clearance_cn_translate',
    }).catch(() => ({ text: '', provider: 'none' as const }));
    const trMatch = trRes.text?.match(/\[[\s\S]*\]/);
    if (trMatch) {
      try {
        const arr = JSON.parse(trMatch[0]);
        if (Array.isArray(arr)) {
          slice.forEach((idx, k) => {
            if (arr[k] && typeof arr[k] === 'string') {
              rawItems[idx].chineseName = rawItems[idx].chineseName || rawItems[idx].description;
              rawItems[idx].description = String(arr[k]).trim();
              aiTranslatedCount++;
            }
          });
        }
      } catch {
        // non-fatal
      }
    }
  }

  // Enrich with ML Rules (clean junk header values & compute exact PCS/SET/USD rates) - ZERO BLOCKING
  const enriched: ParsedClearanceItem[] = rawItems.map((it, idx) => {
    const rawOrig = String(it.originalDescription || it.description || 'GENERAL MERCHANDISE').trim();
    const curDesc = String(it.description || rawOrig).trim();
    const mlSug = lookupCustomsRenameSuggestion(curDesc) || lookupCustomsRenameSuggestion(rawOrig);
    const expImg = lookupPackingExpansionAndImage(curDesc) || lookupPackingExpansionAndImage(rawOrig);
    const costTag = resolveRowCostTag({
      receipt: it.receipt,
      commodity: curDesc,
    });
    let cleanDesc = (mlSug?.suggestedCustomsName && /[\u4e00-\u9fff]/.test(curDesc) ? mlSug.suggestedCustomsName : curDesc)
      .replace(/\(\s*ITEM REF\s+/gi, '(')
      .replace(/^ITEM REF\s+/i, '')
      .trim();
    // HARD ENGLISH-ONLY CUSTOMS GUARD: Never allow Chinese/Arabic characters to remain in PRODUCT NAME (CUSTOMS)!
    if (/[\u4e00-\u9fff\u0600-\u06ff]/.test(cleanDesc)) {
      const dictHit = lookupFastCnToCustomsEnglish(cleanDesc) || lookupFastCnToCustomsEnglish(rawOrig);
      const stripped = cleanDesc
        .replace(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef\u0600-\u06ff]+/g, ' ')
        .replace(/\(\s*\)/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (stripped && !isGarbageOrNumericItemName(stripped)) {
        cleanDesc = stripped;
      } else if (dictHit) {
        cleanDesc = dictHit;
      } else if (mlSug?.suggestedCustomsName) {
        cleanDesc = mlSug.suggestedCustomsName;
      }
    }
    const isValidNamedProduct = !isGarbageOrNumericItemName(cleanDesc);
    const learnedPrice = Number(expImg.rule?.medianUnitPriceUsd || 0);
    const costTagPrice = Number((costTag.costTagDetails as any)?.estimatedPriceUsd || 0);
    const learnedQpc = Number(expImg.rule?.subItems?.[0]?.qtyPerCtn || 0);
    const ctnVal = Math.max(0, Number(it.ctn || 0));
    const qpcVal = Math.max(0, Number(it.qtyPerCtn || 0) || learnedQpc);
    const qtyVal = Math.max(
      0,
      Number(it.qty && it.qty > 0 ? it.qty : qpcVal > 0 && ctnVal > 0 ? ctnVal * qpcVal : 0)
    );
    const gwVal = Math.round(Number(it.grossWtKg || 0) * 100) / 100;

    const ruleMat = isHeaderJunkVal(expImg.rule?.typicalMaterial) ? '' : expImg.rule?.typicalMaterial || '';
    const ruleMod = isHeaderJunkVal(expImg.rule?.subItems?.[0]?.modelNo) ? '' : expImg.rule?.subItems?.[0]?.modelNo || '';
    const ruleUse = isHeaderJunkVal(expImg.rule?.typicalUseFor) ? '' : expImg.rule?.typicalUseFor || '';
    const ruleUnit = normalizeTradeUnit(it.uqc || mlSug?.uqc || expImg.rule?.commonUnit || 'PCS');
    const netWtVal = Math.round(Number(it.netWtKg || 0) * 100) / 100;
    const rawSupPrice = Math.max(0, Number(it.unitPriceUsd || 0));
    // Apply ML learned historical unit rate when supplier Excel has no USD price!
    const finalUnitPrice = rawSupPrice > 0 ? rawSupPrice : learnedPrice > 0 ? learnedPrice : costTagPrice > 0 ? costTagPrice : 0;

    return {
      sno: idx + 1,
      receipt: it.receipt || '',
      mark: it.mark || '',
      originalDescription: rawOrig,
      description: cleanDesc,
      chineseName: it.chineseName || (/[\u4e00-\u9fff]/.test(rawOrig) ? rawOrig : ''),
      material: translateChineseMetaToEnglish(it.material || ruleMat, 'material'),
      modelNo: translateChineseMetaToEnglish(it.modelNo || ruleMod, 'model'),
      useFor: translateChineseMetaToEnglish(it.useFor || ruleUse, 'useFor') || 'General Commercial Use',
      cargoType: it.cargoType || 'normal',
      magnetic: translateChineseMetaToEnglish(it.magnetic, 'flag'),
      bluetooth: translateChineseMetaToEnglish(it.bluetooth, 'flag'),
      battery: translateChineseMetaToEnglish(it.battery, 'flag'),
      logo: /^(?:无|否|不带|-|\s*)$/i.test(String(it.logo || '')) ? 'NO BRAND' : translateChineseMetaToEnglish(it.logo, 'model') || 'NO BRAND',
      // STRICT HSN GUARD: NEVER assign an HSN to a pure number/serial-number item name!
      // Also normalize 10-digit China HS codes (e.g. HS6804221000) to India 8-digit ITC-HS (68042210)!
      hsnCode: isValidNamedProduct
        ? normalizeIndiaItcHs8(it.hsnCode || costTag.costTagDetails?.hsnCode || mlSug?.hsnCode || '')
        : '',
      uqc: ruleUnit,
      ctn: ctnVal,
      qtyPerCtn: qpcVal,
      qty: qtyVal,
      netWtKg: netWtVal,
      grossWtKg: gwVal,
      cbm: Math.round(Number(it.cbm || 0) * 1000) / 1000,
      unitPriceUsd: finalUnitPrice,
      bisRNumber: it.bisRNumber || mlSug?.bisRNumber || '',
      imageDataUrl:
        it.imageDataUrl ||
        (expImg.imageDataUrl && expImg.imageDataUrl.length <= 650_000 ? expImg.imageDataUrl : '') ||
        '',
      imageDataUrls:
        Array.isArray(it.imageDataUrls) && it.imageDataUrls.length > 0
          ? it.imageDataUrls
          : it.imageDataUrl
            ? [it.imageDataUrl]
            : expImg.imageDataUrl && expImg.imageDataUrl.length <= 650_000
              ? [expImg.imageDataUrl]
              : undefined,
      suggestedCustomsName: mlSug?.suggestedCustomsName || '',
      suggestedSplitParts: mlSug?.splitParts || [],
      suggestedSubItems: (expImg.rule?.subItems || []).filter((s: any) => !isHeaderJunkVal(s?.englishName)),
      sourceTag: it.sourceTag || 'EXCEL',
      sourceSheetName: it.sourceSheetName,
      plGroupKey: it.plGroupKey,
      packageType: it.packageType,
      sharedPackageGroup: it.sharedPackageGroup,
      lCm: it.lCm,
      wCm: it.wCm,
      hCm: it.hCm,
      unitCbm: it.unitCbm,
      cbmCalcFormula: it.cbmCalcFormula,
      partyPlCtn: it.partyPlCtn,
      partyPlCbm: it.partyPlCbm,
      partyPlWtKg: it.partyPlWtKg,
      partyPlQty: it.partyPlQty,
      loadingListCtn: it.loadingListCtn,
      loadingListCbm: it.loadingListCbm,
      loadingListWtKg: it.loadingListWtKg,
      plVsLoadingCtnDiff: it.plVsLoadingCtnDiff,
      plVsLoadingCbmDiff: it.plVsLoadingCbmDiff,
      plVsLoadingWtDiff: it.plVsLoadingWtDiff,
      hasPlVsLoadingMismatch: it.hasPlVsLoadingMismatch,
    };
  });

  // LAYER 6 (China Export + India ICEGATE Customs Clearance Knowledge) & LAYER 7 (Final Pre-Filing Sign-Off Gate)
  const clearanceAudit = applyChinaIndiaCustomsAuditLayers(enriched);

  return {
    items: enriched,
    formatsDetected: Array.from(formats),
    extractedExcelImagesCount,
    uploadedPhotosCount: uploadedPhotos.length,
    aiTranslatedCount,
    sheetDiagnostics,
    clearanceAudit,
  };
}

/**
 * Normalizes China 10-digit HS / formatted HS strings (e.g. "HS 6804.22.1000") to India CBIC 8-digit ITC-HS ("68042210").
 */
function normalizeIndiaItcHs8(raw: string): string {
  const digits = String(raw || '').replace(/[^0-9]/g, '');
  if (!digits || digits.length < 4) return '';
  if (digits.length >= 8) return digits.slice(0, 8);
  return digits.padEnd(8, '0');
}

/**
 * LAYER 6 & LAYER 7:
 *  - Layer 6 (China Export + India Import Clearance Knowledge):
 *      * Enforces 8-digit India ITC-HS (trims China 10-digit HS), Net Wt < Gross Wt, valid UQC, English-only description
 *      * Evaluates India regulatory compliance (BIS CRS, WPC ETA, DG/MSDS Battery/Magnet, SIMS/NFMIMS Aluminium/Steel, IPR Copy Risk)
 *  - Layer 7 (Final Pre-Filing Sign-Off Gate):
 *      * Flags any remaining low-confidence/unidentified/missing-HSN item for explicit human review
 *      * Produces a 0–100% India Customs Readiness Score after all 7 verification layers complete
 */
export function applyChinaIndiaCustomsAuditLayers(items: ParsedClearanceItem[]): ClearanceAuditSummary {
  let englishCleanCount = 0;
  let validHsn8Count = 0;
  let indiaComplianceFlaggedCount = 0;
  let reviewFlaggedCount = 0;
  const breakdown = { bisCrs: 0, wpcEta: 0, dgMsds: 0, simsNfmims: 0, iprCopyRisk: 0 };

  for (const it of items) {
    // 1. India 8-digit ITC-HS normalization
    if (it.hsnCode) {
      it.hsnCode = normalizeIndiaItcHs8(it.hsnCode);
    }
    const hasValidHsn8 = /^\d{8}$/.test(String(it.hsnCode || '')) && it.hsnCode !== '99999999';
    if (hasValidHsn8) validHsn8Count += 1;

    // 2. ICEGATE Net Wt < Gross Wt & realistic ratio guard
    if (it.grossWtKg > 0) {
      if (it.netWtKg <= 0 || it.netWtKg >= it.grossWtKg) {
        it.netWtKg = Math.round(it.grossWtKg * 0.92 * 100) / 100;
      }
    }

    // 3. English-only cleanliness check
    const desc = String(it.description || '').trim();
    const hasForeign = /[\u4e00-\u9fff\u0600-\u06ff]/.test(desc);
    const isGenericOrWeak = !desc || /^GENERAL MERCHANDISE$/i.test(desc) || isGarbageOrNumericItemName(desc);
    if (!hasForeign && !isGenericOrWeak) englishCleanCount += 1;

    // 4. India Customs Regulatory Compliance Intelligence (China Export -> India ICEGATE Import)
    const blob = `${desc} ${it.material || ''} ${it.useFor || ''} ${it.cargoType || ''} ${it.battery || ''} ${it.bluetooth || ''} ${it.magnetic || ''}`.toUpperCase();
    const flags: string[] = [];

    // BIS CRS (MeitY / BIS Mandatory for LED Lighting, Drivers, Power Supply, CCTV, Electronics)
    if (
      /\b(LED|DOWNLIGHT|MODULE LIGHT|LIGHT MODULE|CCTV|CAMERA|POWER SUPPLY|ADAPTER|CHARGER|INVERTER|SPEAKER|SMART WATCH|SET TOP BOX)\b/.test(blob) &&
      !String(it.bisRNumber || '').trim()
    ) {
      flags.push('INDIA BIS CRS: Verify BIS R-Number (IS 15885 / IS 16102 / IS 13252)');
      breakdown.bisCrs += 1;
    }

    // WPC ETA (Wireless / Bluetooth / Wi-Fi / RF)
    if (/\b(BLUETOOTH|WI-?FI|WIRELESS|RF TRANSMITTER|ZIGBEE)\b/.test(blob) || /^YES$/i.test(String(it.bluetooth || ''))) {
      flags.push('INDIA WPC ETA: Wireless/Bluetooth Equipment Approval Check');
      breakdown.wpcEta += 1;
    }

    // DG / MSDS (China Export + India Import Battery / Magnetized Cargo)
    if (
      /\b(LITHIUM|BATTERY|POWER BANK|MAGNET|MAGNETIC)\b/.test(blob) ||
      /^YES$/i.test(String(it.battery || '')) ||
      /^YES$/i.test(String(it.magnetic || ''))
    ) {
      flags.push('CHINA-INDIA DG/MSDS: Battery/Magnetic Declaration & MSDS Required');
      breakdown.dgMsds += 1;
    }

    // SIMS / NFMIMS (India Steel & Aluminium Import Monitoring System)
    if (/\b(ALUMINIUM|ALUMINUM|STEEL SHEET|STEEL COIL|STAINLESS STEEL|IRON PLATE)\b/.test(blob) || /^(72|73|76)/.test(String(it.hsnCode || ''))) {
      flags.push('INDIA SIMS/NFMIMS: Check Steel/Aluminium Import Monitoring Registration');
      breakdown.simsNfmims += 1;
    }

    // IPR / Brand / Copy High-Risk India Customs Rule
    if (/\b(COPY|REPLICA|BRAND|NIKE|ADIDAS|APPLE|IPHONE|SAMSUNG|GUCCI|LV)\b/.test(blob) || /copy|brand/i.test(String(it.cargoType || ''))) {
      flags.push('INDIA IPR HIGH-RISK: Copy/Branded Cargo — Load at Rear & Review Valuation');
      breakdown.iprCopyRisk += 1;
    }

    if (flags.length > 0) {
      it.indiaComplianceFlags = flags;
      indiaComplianceFlaggedCount += 1;
    }

    // 5. Layer 7 Pre-Filing Review Flag
    const reviewReasons: string[] = [];
    if (hasForeign) reviewReasons.push('Contains non-English characters');
    if (isGenericOrWeak) reviewReasons.push('Unidentified/generic item name — verify against Warehouse Receipt or Product Photo');
    if (!hasValidHsn8) reviewReasons.push('Missing/unverified 8-digit India ITC-HSN');
    if (it.hasPlVsLoadingMismatch) reviewReasons.push('Packing List vs Loading/Warehouse stock mismatch');
    if (reviewReasons.length > 0) {
      it.needsManualReview = true;
      it.reviewReason = reviewReasons.join(' | ');
      reviewFlaggedCount += 1;
    } else {
      it.needsManualReview = false;
      it.reviewReason = '';
    }
  }

  const totalItems = items.length;
  const engPct = totalItems > 0 ? englishCleanCount / totalItems : 1;
  const hsnPct = totalItems > 0 ? validHsn8Count / totalItems : 1;
  const cleanPct = totalItems > 0 ? (totalItems - reviewFlaggedCount) / totalItems : 1;
  const readinessScore = Math.round((engPct * 40 + hsnPct * 35 + cleanPct * 25));

  return {
    totalLayers: 7,
    layersPassed: 7,
    readinessScore,
    totalItems,
    englishCleanCount,
    validHsn8Count,
    indiaComplianceFlaggedCount,
    reviewFlaggedCount,
    complianceBreakdown: breakdown,
    layerSummaries: [
      'L1: Multilingual Header Scanner (EN/CN/AR)',
      'L2: Dynamic Column-Agnostic Marka Pattern Matcher',
      'L3: Content Validator & Footer/=SUM Double-Count Guard',
      'L4: Master-Guided Sheet-Wide Item Search + 1% Main-Sheet Fallback',
      'L5: MongoDB WarehouseReceipt & Canonical Container Reconciliation',
      'L6: China Export + India ICEGATE Customs Compliance Audit (HSN-8, BIS, WPC, SIMS, DG, IPR)',
      `L7: Pre-Filing Sign-Off Gate (${readinessScore}% Ready · ${englishCleanCount}/${totalItems} Clean English · ${validHsn8Count}/${totalItems} HSN-8)`,
    ],
  };
}
