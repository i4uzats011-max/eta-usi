export type BroadcastLanguageStyle =
  | 'hindi'
  | 'hinglish'
  | 'casual_english'
  | 'proper_english'
  | 'chinese'
  | 'tamil'
  | 'punjabi';
export type BroadcastLanguageMode = 'auto_mix' | BroadcastLanguageStyle;

export interface BroadcastPersonalizeContact {
  name?: string;
  phone?: string;
  chatKey?: string;
  hasIncomingText?: boolean;
  isSavedContact?: boolean;
  preferredLang?: string;
}

const CORE_STYLE_CYCLE: BroadcastLanguageStyle[] = [
  'hindi',
  'hinglish',
  'casual_english',
  'proper_english',
];

const ALL_STYLES: BroadcastLanguageStyle[] = [
  ...CORE_STYLE_CYCLE,
  'chinese',
  'tamil',
  'punjabi',
];

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function isNamedContactLabel(raw?: string): boolean {
  const s = String(raw || '').trim();
  if (!s || /^(unknown|client|whatsapp client|general party)$/i.test(s)) return false;
  return !/^\+?\d[\d\s\-().]{6,}$/.test(s);
}

/**
 * Resolves the target message tone/language for a recipient:
 * - Uses explicit mode when locked by operator
 * - Otherwise uses `preferredLang` (hindi / hinglish / english -> casual/proper alternation)
 * - If unknown, rotates across all 4 styles (Hindi, Hinglish, Casual English, Proper English)
 */
export function resolveBroadcastLanguageStyle(
  contact: BroadcastPersonalizeContact,
  index = 0,
  requestedMode: BroadcastLanguageMode = 'auto_mix'
): BroadcastLanguageStyle {
  if (requestedMode && requestedMode !== 'auto_mix' && ALL_STYLES.includes(requestedMode)) {
    return requestedMode;
  }
  const pref = String(contact.preferredLang || '').trim().toLowerCase();
  if (pref === 'chinese' || pref === 'zh') return 'chinese';
  if (pref === 'tamil' || pref === 'ta') return 'tamil';
  if (pref === 'punjabi' || pref === 'pa') return 'punjabi';
  if (pref === 'hindi' || pref === 'hi') return 'hindi';
  if (pref === 'hinglish') return 'hinglish';
  if (pref === 'english' || pref === 'en') {
    return index % 2 === 0 ? 'casual_english' : 'proper_english';
  }
  // Rotate evenly across Hindi, Hinglish, Casual English, and Proper English
  // so every broadcast batch guarantees balanced 4-style variation while per-contact
  // seed still randomizes greeting word, phone spacing, layout, and Ollama wording.
  return CORE_STYLE_CYCLE[Math.abs(index) % CORE_STYLE_CYCLE.length];
}

/**
 * Formats mobile number with subtle natural spacing/grouping variations
 * while keeping the actual 10-digit mobile number readable.
 */
export function formatBroadcastPhoneWithSpacing(rawPhone?: string, variant = 0): string {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  const last10 = digits.length >= 10 ? digits.slice(-10) : digits;
  const p1 = last10.slice(0, 5);
  const p2 = last10.slice(5);
  const cc = digits.length > 10 ? `+${digits.slice(0, digits.length - 10)}` : '+91';

  const mode = Math.abs(variant) % 6;
  if (mode === 0) return ` ${cc} ${p1} ${p2} `;
  if (mode === 1) return `${cc}-${p1}-${p2}`;
  if (mode === 2) return `(${last10})`;
  if (mode === 3) return `${p1}  ${p2}`;
  if (mode === 4) return ` ${cc} ${last10}`;
  return `${p1}-${p2} `;
}

export function resolveSpintax(text: string, seed: number): string {
  let matchIdx = 0;
  return text.replace(/\{([^{}|]+\|[^{}]+)\}/g, (_full, inner: string) => {
    const options = inner.split('|').map((o) => o.trim()).filter(Boolean);
    if (options.length === 0) return '';
    const picked = options[(seed + matchIdx * 3) % options.length];
    matchIdx++;
    return picked;
  });
}

/**
 * Verifies every critical number (>=2 digits), tracking/shipment code, and URL in `source`
 * still appears verbatim in `candidate` after rewriting.
 */
export function preservesAllCriticalFacts(source: string, candidate: string): boolean {
  const urls = source.match(/https?:\/\/[^\s]+/gi) || [];
  for (const u of urls) {
    if (!candidate.includes(u)) return false;
  }
  const codes = source.match(/\b(?:USSI|USI|MM|RS|AS|YW|KS)[-_]?\d{1,5}(?:[-_]?\d+)?\b/gi) || [];
  for (const c of codes) {
    if (!candidate.toLowerCase().includes(c.toLowerCase())) return false;
  }
  const digits = source.match(/\d{2,}/g) || [];
  for (const d of digits) {
    if (!candidate.includes(d)) return false;
  }
  return true;
}

export function personalizeBroadcastWithStyle(
  templateText: string,
  contact: BroadcastPersonalizeContact,
  index = 0,
  requestedMode: BroadcastLanguageMode = 'auto_mix'
): { messageText: string; languageStyle: BroadcastLanguageStyle } {
  const cleanTemplate = String(templateText || '').trim();
  const languageStyle = resolveBroadcastLanguageStyle(contact, index, requestedMode);
  if (!cleanTemplate) return { messageText: '', languageStyle };

  const seed = hashSeed(`${contact.phone || ''}:${contact.name || ''}:${index}`) + index * 7;
  const rawName = String(contact.name || '').trim();
  const named = isNamedContactLabel(rawName);
  const unnamedByStyle: Record<BroadcastLanguageStyle, string> = {
    hindi: 'सर',
    hinglish: 'Sir',
    casual_english: 'Sir',
    proper_english: 'Valued Client',
    chinese: '先生/女士',
    tamil: 'சார்',
    punjabi: 'ਜੀ',
  };
  const displayName = named ? rawName : unnamedByStyle[languageStyle];
  const cleanPhone = String(contact.phone || '').replace(/\D/g, '');
  const spacedPhone = formatBroadcastPhoneWithSpacing(cleanPhone, seed);

  // Mix Devanagari/Roman Namaskar & Hello/हलो naturally across recipients to prevent spam fingerprints
  const greetingMap: Record<BroadcastLanguageStyle, string[]> = {
    hindi: ['नमस्कार', 'हलो', 'नमस्ते', 'जी नमस्कार', 'हलो जी'],
    hinglish: ['Namaskar', 'Hello', 'Namaste', 'Hello ji', 'Haanji'],
    casual_english: ['Hello', 'Hi', 'Hey', 'Namaskar', 'Hi there'],
    proper_english: ['Dear', 'Hello', 'Greetings', 'Good day', 'Respected'],
    chinese: ['您好', '你好', '尊敬的', '老板您好'],
    tamil: ['வணக்கம்', 'ஹலோ', 'அன்புள்ள'],
    punjabi: ['ਸਤ ਸ੍ਰੀ ਅਕਾਲ', 'ਹੈਲੋ ਜੀ', 'ਨਮਸਕਾਰ ਜੀ'],
  };
  const greetingList = greetingMap[languageStyle];
  const greetingWord = greetingList[seed % greetingList.length];

  const hadExplicitName = /\{(?:name|नाम)\}/i.test(cleanTemplate);
  const hadExplicitPhone = /\{(?:phone|mobile|नंबर)\}/i.test(cleanTemplate);

  let body = cleanTemplate
    .replace(/\{(?:name|नाम)\}/gi, displayName)
    .replace(/\{(?:phone|mobile|नंबर)\}/gi, spacedPhone.trim() || cleanPhone)
    .replace(/\{greeting\}/gi, greetingWord)
    .replace(/\{company\}/gi, languageStyle === 'hindi' ? 'यूएस इंटरनेशनल लॉजिस्टिक्स' : 'US International Logistic');

  body = resolveSpintax(body, seed);

  const rawLines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const gapVariants = ['\n', '\n\n', '  \n', ' — '];
  const sep = gapVariants[seed % gapVariants.length];

  let arrangedBody = body;
  if (rawLines.length >= 2) {
    arrangedBody = rawLines.join(seed % 3 === 0 ? '\n\n' : '\n');
  } else {
    arrangedBody = arrangedBody.replace(/\.\s+(?=[A-Za-z\u0900-\u097F\u0A00-\u0A7F\u0B80-\u0BFF\u4E00-\u9FFF])/g, seed % 2 === 0 ? '.\n' : '.  ');
  }

  const nameLeadPad = seed % 2 === 0 ? ' ' : '';
  const nameTailPad = seed % 3 === 0 ? ' ' : '';
  const formattedName = `${nameLeadPad}${displayName}${nameTailPad}`;
  const phoneTag = spacedPhone ? `(${spacedPhone})` : '';

  const openTemplatesByStyle: Record<BroadcastLanguageStyle, string[]> = {
    hindi: [
      `${greetingWord} ${formattedName}${phoneTag ? ` ${phoneTag}` : ''},`,
      `${greetingWord} ${formattedName} जी —`,
      `${formattedName} जी (${greetingWord}),`,
    ],
    hinglish: [
      `${greetingWord} ${formattedName}${phoneTag ? ` ${phoneTag}` : ''},`,
      `${greetingWord} ${formattedName} ji —`,
      `${formattedName} ji, ${greetingWord.toLowerCase()},`,
    ],
    proper_english: [
      `Dear ${formattedName}${phoneTag ? ` ${phoneTag}` : ''},`,
      `Greetings ${formattedName} —`,
      `Hello ${formattedName}, please find this update:`,
    ],
    casual_english: [
      `${greetingWord} ${formattedName}${phoneTag ? ` ${phoneTag}` : ''},`,
      `${greetingWord} ${formattedName}!`,
      `Hi ${formattedName} — quick update:`,
    ],
    chinese: [
      `${greetingWord} ${formattedName}${phoneTag ? ` ${phoneTag}` : ''}，`,
      `${formattedName} ${greetingWord} — 最新货运通知：`,
    ],
    tamil: [
      `${greetingWord} ${formattedName}${phoneTag ? ` ${phoneTag}` : ''},`,
      `${formattedName} ${greetingWord} — புதிய தகவல்:`,
    ],
    punjabi: [
      `${greetingWord} ${formattedName}${phoneTag ? ` ${phoneTag}` : ''},`,
      `${formattedName} ਜੀ (${greetingWord}) —`,
    ],
  };
  const openTemplates = openTemplatesByStyle[languageStyle];
  const openLine = openTemplates[seed % openTemplates.length];

  const phoneMissingFromOpen = Boolean(spacedPhone) && !openLine.includes(spacedPhone.trim());
  const defaultPhoneTag = spacedPhone ? (seed % 2 === 0 ? `Ref:${spacedPhone}` : `(${spacedPhone})`) : '';

  const signOffByStyle: Record<BroadcastLanguageStyle, string[]> = {
    hindi: [
      defaultPhoneTag,
      `${defaultPhoneTag ? `${defaultPhoneTag} • ` : ''}यूएस इंटरनेशनल लॉजिस्टिक्स 🙏`,
      `${formattedName}${spacedPhone ? ` • ${spacedPhone}` : ''} | धन्यवाद 👍`,
    ],
    hinglish: [
      defaultPhoneTag,
      `${defaultPhoneTag ? `${defaultPhoneTag} — ` : ''}US International Logistic 🙏`,
      `${formattedName}${spacedPhone ? ` • ${spacedPhone}` : ''} | Shukriya 👍`,
    ],
    proper_english: [
      defaultPhoneTag ? `Contact Reference: ${spacedPhone.trim()}\nWarm regards,\nUS International Logistics` : 'Warm regards,\nUS International Logistics',
      `${formattedName}${spacedPhone ? ` (${spacedPhone})` : ''} | Sincerely, US International Logistics`,
    ],
    casual_english: [
      defaultPhoneTag,
      `${defaultPhoneTag ? `${defaultPhoneTag} — ` : ''}US International Logistic 👍`,
      `${formattedName}${spacedPhone ? ` • ${spacedPhone}` : ''} — Thanks!`,
    ],
    chinese: [
      `${defaultPhoneTag ? `${defaultPhoneTag} • ` : ''}US International Logistics 谢谢`,
      `${formattedName}${spacedPhone ? ` • ${spacedPhone}` : ''} | 感谢配合`,
    ],
    tamil: [
      `${defaultPhoneTag ? `${defaultPhoneTag} • ` : ''}US International Logistics நன்றி 🙏`,
      `${formattedName}${spacedPhone ? ` • ${spacedPhone}` : ''} | நன்றி 👍`,
    ],
    punjabi: [
      `${defaultPhoneTag ? `${defaultPhoneTag} • ` : ''}US International Logistics ਧੰਨਵਾਦ 🙏`,
      `${formattedName}${spacedPhone ? ` • ${spacedPhone}` : ''} | ਸ਼ੁਕਰੀਆ 👍`,
    ],
  };
  const signOffPool = signOffByStyle[languageStyle];

  let signOff = signOffPool[(seed + 1) % signOffPool.length];
  if (phoneMissingFromOpen && spacedPhone && !signOff.includes(spacedPhone.trim())) {
    signOff = signOff ? `${signOff} (${spacedPhone})` : defaultPhoneTag;
  }

  let finalMsg = arrangedBody;
  if (!hadExplicitName || !hadExplicitPhone) {
    const layout = (seed + index) % 4;
    if (layout === 0) {
      finalMsg = `${openLine}${sep}${arrangedBody}${signOff ? `\n${signOff}` : ''}`;
    } else if (layout === 1) {
      finalMsg = `${openLine} ${arrangedBody}${signOff ? `  ${signOff}` : ''}`;
    } else if (layout === 2) {
      const footerRef = `${formattedName} •${spacedPhone}`;
      finalMsg = `${arrangedBody}\n\n[${footerRef.trim()}]${
        languageStyle === 'proper_english' ? '\nWarm regards,\nUS International Logistics' : ''
      }`;
    } else {
      finalMsg = `${openLine.includes(displayName) ? openLine : `${greetingWord} ${formattedName},`}\n${arrangedBody}\n${
        spacedPhone ? `${languageStyle === 'proper_english' ? 'Phone' : 'Mob'}:${spacedPhone}` : ''
      }`.trim();
    }
  } else if (signOff && seed % 2 === 0) {
    finalMsg = `${arrangedBody}\n${signOff}`;
  }

  const safeText = preservesAllCriticalFacts(cleanTemplate, finalMsg)
    ? finalMsg.trim()
    : `${openLine}\n${cleanTemplate}${phoneMissingFromOpen && spacedPhone ? `\n(${spacedPhone})` : ''}`;

  return { messageText: safeText, languageStyle };
}

export function personalizeBroadcastTemplate(
  templateText: string,
  contact: BroadcastPersonalizeContact,
  index = 0,
  requestedMode: BroadcastLanguageMode = 'auto_mix'
): string {
  return personalizeBroadcastWithStyle(templateText, contact, index, requestedMode).messageText;
}
