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
  contactRefPhone?: string;
  chatKey?: string;
  isGroup?: boolean;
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
 * Formats the connected WhatsApp support/contact reference number with diverse
 * anti-ban prefix & spacing variations (+91, 91, +, space splits) so bulk messages
 * remain readable while avoiding identical spam fingerprints.
 */
export function formatBroadcastPhoneWithSpacing(rawPhone?: string, variant = 0): string {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  const last10 = digits.length >= 10 ? digits.slice(-10) : digits;
  const p5a = last10.slice(0, 5);
  const p5b = last10.slice(5);
  const p4a = last10.slice(0, 4);
  const p3b = last10.slice(4, 7);
  const p3c = last10.slice(7);
  const ccNum = digits.length > 10 ? digits.slice(0, digits.length - 10) : '91';

  const variants = [
    `+${ccNum} ${p5a} ${p5b}`,
    `${ccNum} ${p5a} ${p5b}`,
    `+${p5a} ${p5b}`,
    `+${ccNum}-${p5a}-${p5b}`,
    `${ccNum}-${p4a} ${p3b} ${p3c}`,
    `+${ccNum} ${p4a} ${p3b}${p3c}`,
    `+ ${ccNum} ${p5a}  ${p5b}`,
    `${p5a} ${p5b}`,
    `+${ccNum} ${p4a} ${p3b} ${p3c}`,
    `${ccNum} ${last10}`,
  ];
  return variants[Math.abs(variant) % variants.length];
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
  const isGroup = Boolean(contact.isGroup);
  const rawName = String(contact.name || contact.chatKey || '').trim();
  const named = isNamedContactLabel(rawName) && !/@g\.us$/i.test(rawName);
  const unnamedByStyle: Record<BroadcastLanguageStyle, string> = {
    hindi: isGroup ? 'सभी सदस्य' : 'सर',
    hinglish: isGroup ? 'Team' : 'Sir',
    casual_english: isGroup ? 'Everyone' : 'Sir',
    proper_english: isGroup ? 'Team Members' : 'Valued Client',
    chinese: isGroup ? '各位' : '先生/女士',
    tamil: isGroup ? 'அனைவருக்கும்' : 'சார்',
    punjabi: isGroup ? 'ਸਭ ਨੂੰ' : 'ਜੀ',
  };
  const displayName = named ? rawName : unnamedByStyle[languageStyle];
  // Contact Reference strictly uses the connected WhatsApp business number (never the recipient's or personal number)
  const rawContactRef = String(contact.contactRefPhone || '').replace(/\D/g, '');
  const cleanPhone = rawContactRef;
  const spacedPhone = cleanPhone ? formatBroadcastPhoneWithSpacing(cleanPhone, seed) : '';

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

  const openTemplatesByStyle: Record<BroadcastLanguageStyle, string[]> = isGroup
    ? {
        hindi: [
          `${greetingWord} सभी को (${formattedName.trim()}),`,
          `${greetingWord} टीम — ${formattedName.trim()}:`,
          `${formattedName.trim()} (${greetingWord} जी),`,
        ],
        hinglish: [
          `${greetingWord} everyone (${formattedName.trim()}),`,
          `${greetingWord} Team — ${formattedName.trim()}:`,
          `${formattedName.trim()} — ${greetingWord} sabhi ko,`,
        ],
        proper_english: [
          `Dear ${formattedName.trim()} members,`,
          `Greetings everyone (${formattedName.trim()}) —`,
          `Hello ${formattedName.trim()}, please note this update:`,
        ],
        casual_english: [
          `${greetingWord} everyone — ${formattedName.trim()}!`,
          `${greetingWord} team (${formattedName.trim()}),`,
          `Hi all (${formattedName.trim()}) — quick update:`,
        ],
        chinese: [
          `${greetingWord} 各位（${formattedName.trim()}）：`,
          `${formattedName.trim()} 群友${greetingWord} — 最新通知：`,
        ],
        tamil: [
          `${greetingWord} அனைவருக்கும் (${formattedName.trim()}),`,
          `${formattedName.trim()} குழு நண்பர்களுக்கு ${greetingWord}:`,
        ],
        punjabi: [
          `${greetingWord} ਸਭ ਨੂੰ (${formattedName.trim()}),`,
          `${formattedName.trim()} ਟੀਮ (${greetingWord}) —`,
        ],
      }
    : {
        hindi: [
          `${greetingWord} ${formattedName},`,
          `${greetingWord} ${formattedName} जी —`,
          `${formattedName} जी (${greetingWord}),`,
        ],
        hinglish: [
          `${greetingWord} ${formattedName},`,
          `${greetingWord} ${formattedName} ji —`,
          `${formattedName} ji, ${greetingWord.toLowerCase()},`,
        ],
        proper_english: [
          `Dear ${formattedName},`,
          `Greetings ${formattedName} —`,
          `Hello ${formattedName}, please find this update:`,
        ],
        casual_english: [
          `${greetingWord} ${formattedName},`,
          `${greetingWord} ${formattedName}!`,
          `Hi ${formattedName} — quick update:`,
        ],
        chinese: [
          `${greetingWord} ${formattedName}，`,
          `${formattedName} ${greetingWord} — 最新货运通知：`,
        ],
        tamil: [
          `${greetingWord} ${formattedName},`,
          `${formattedName} ${greetingWord} — புதிய தகவல்:`,
        ],
        punjabi: [
          `${greetingWord} ${formattedName},`,
          `${formattedName} ਜੀ (${greetingWord}) —`,
        ],
      };
  const openTemplates = openTemplatesByStyle[languageStyle];
  const openLine = openTemplates[seed % openTemplates.length];

  const phoneMissingFromOpen = Boolean(spacedPhone) && !openLine.includes(spacedPhone.trim());
  const defaultPhoneTag = spacedPhone
    ? (seed % 3 === 0 ? `Contact Ref: ${spacedPhone}` : seed % 3 === 1 ? `Support / Ref: ${spacedPhone}` : `(${spacedPhone})`)
    : '';

  const signOffByStyle: Record<BroadcastLanguageStyle, string[]> = {
    hindi: [
      defaultPhoneTag,
      `${defaultPhoneTag ? `संपर्क नंबर: ${spacedPhone} • ` : ''}यूएस इंटरनेशनल लॉजिस्टिक्स 🙏`,
      `${formattedName.trim()}${spacedPhone ? ` | मदद हेतु: ${spacedPhone}` : ''} | धन्यवाद 👍`,
    ],
    hinglish: [
      defaultPhoneTag,
      `${defaultPhoneTag ? `Contact: ${spacedPhone} — ` : ''}US International Logistic 🙏`,
      `US International Logistic${spacedPhone ? ` • ${spacedPhone}` : ''} | Shukriya 👍`,
    ],
    proper_english: [
      defaultPhoneTag ? `Contact Reference: ${spacedPhone.trim()}\nWarm regards,\nUS International Logistics` : 'Warm regards,\nUS International Logistics',
      `Warm regards,\nUS International Logistics${spacedPhone ? ` | ${spacedPhone}` : ''}`,
    ],
    casual_english: [
      defaultPhoneTag,
      `${defaultPhoneTag ? `Contact: ${spacedPhone} — ` : ''}US International Logistic 👍`,
      `US International Logistic${spacedPhone ? ` • ${spacedPhone}` : ''} — Thanks!`,
    ],
    chinese: [
      `${defaultPhoneTag ? `联系: ${spacedPhone} • ` : ''}US International Logistics 谢谢`,
      `US International Logistics${spacedPhone ? ` • ${spacedPhone}` : ''} | 感谢配合`,
    ],
    tamil: [
      `${defaultPhoneTag ? `தொடர்பு: ${spacedPhone} • ` : ''}US International Logistics நன்றி 🙏`,
      `US International Logistics${spacedPhone ? ` • ${spacedPhone}` : ''} | நன்றி 👍`,
    ],
    punjabi: [
      `${defaultPhoneTag ? `ਸੰਪਰਕ: ${spacedPhone} • ` : ''}US International Logistics ਧੰਨਵਾਦ 🙏`,
      `US International Logistics${spacedPhone ? ` • ${spacedPhone}` : ''} | ਸ਼ੁਕਰੀਆ 👍`,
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
      const footerRef = spacedPhone ? `Contact Reference: ${spacedPhone}` : formattedName.trim();
      finalMsg = `${arrangedBody}\n\n[${footerRef}]${
        languageStyle === 'proper_english' ? '\nWarm regards,\nUS International Logistics' : ''
      }`;
    } else {
      finalMsg = `${openLine.includes(displayName) ? openLine : `${greetingWord} ${formattedName.trim()},`}\n${arrangedBody}\n${
        spacedPhone ? `${languageStyle === 'proper_english' ? 'Contact' : 'Helpline'}: ${spacedPhone}` : ''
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
