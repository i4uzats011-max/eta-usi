export interface BroadcastPersonalizeContact {
  name?: string;
  phone?: string;
  chatKey?: string;
  hasIncomingText?: boolean;
  isSavedContact?: boolean;
}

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

/**
 * Builds a uniquely customized per-recipient WhatsApp broadcast message from `templateText`:
 * - Expands `{name}`, `{phone}`, `{greeting}`, `{company}` & Spintax `{a|b|c}`
 * - Automatically weaves recipient's name + mobile number with front/back spacing
 *   and top/bottom structural shifts so every sent message has a unique hash
 *   while preserving 100% of original numbers, tracking links, and meaning.
 */
export function personalizeBroadcastTemplate(
  templateText: string,
  contact: BroadcastPersonalizeContact,
  index = 0
): string {
  const cleanTemplate = String(templateText || '').trim();
  if (!cleanTemplate) return '';

  const seed = hashSeed(`${contact.phone || ''}:${contact.name || ''}:${index}`) + index * 7;
  const hasDevanagari = /[\u0900-\u097F]/.test(cleanTemplate);
  const rawName = String(contact.name || '').trim();
  const named = isNamedContactLabel(rawName);
  const firstWord = named ? rawName.split(/\s+/)[0] : '';
  const displayName = named ? (firstWord.length >= 2 ? rawName : rawName) : hasDevanagari ? 'सर' : 'Sir';
  const cleanPhone = String(contact.phone || '').replace(/\D/g, '');
  const spacedPhone = formatBroadcastPhoneWithSpacing(cleanPhone, seed);

  const greetingsList = hasDevanagari
    ? ['नमस्ते', 'जी', 'हलो', 'नमस्कार', 'सादर']
    : ['Namaste', 'Hello', 'Hi', 'Ji', 'Greetings'];
  const greetingWord = greetingsList[seed % greetingsList.length];

  const hadExplicitName = /\{(?:name|नाम)\}/i.test(cleanTemplate);
  const hadExplicitPhone = /\{(?:phone|mobile|नंबर)\}/i.test(cleanTemplate);

  let body = cleanTemplate
    .replace(/\{(?:name|नाम)\}/gi, displayName)
    .replace(/\{(?:phone|mobile|नंबर)\}/gi, spacedPhone.trim() || cleanPhone)
    .replace(/\{greeting\}/gi, greetingWord)
    .replace(/\{company\}/gi, hasDevanagari ? 'यूएस इंटरनेशनल लॉजिस्टिक्स' : 'US International Logistic');

  body = resolveSpintax(body, seed);

  // Subtle top/bottom paragraph shuffle & spacing adjustment while preserving line meaning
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
    // Subtle sentence break variance when single paragraph has multiple sentences
    arrangedBody = arrangedBody.replace(/\.\s+(?=[A-Za-z\u0900-\u097F])/g, seed % 2 === 0 ? '.\n' : '.  ');
  }

  // Name + Mobile framing with slight leading/trailing spacing shifts
  const nameLeadPad = seed % 2 === 0 ? ' ' : '';
  const nameTailPad = seed % 3 === 0 ? ' ' : '';
  const formattedName = `${nameLeadPad}${displayName}${nameTailPad}`;
  const phoneTag = spacedPhone ? `(${spacedPhone})` : '';

  const openTemplates = hasDevanagari
    ? [
        `${greetingWord} ${formattedName}${phoneTag ? ` ${phoneTag}` : ''},`,
        `${greetingWord} ${formattedName} जी —`,
        `${formattedName} जी (${greetingWord}),`,
      ]
    : [
        `${greetingWord} ${formattedName}${phoneTag ? ` ${phoneTag}` : ''},`,
        `${greetingWord} ${formattedName} ji —`,
        `Dear ${formattedName},`,
      ];
  const openLine = openTemplates[seed % openTemplates.length];

  const phoneMissingFromOpen = Boolean(spacedPhone) && !openLine.includes(spacedPhone.trim());
  const defaultPhoneTag = spacedPhone ? (seed % 2 === 0 ? `Ref:${spacedPhone}` : `(${spacedPhone})`) : '';
  const signOffPool = hasDevanagari
    ? [
        defaultPhoneTag,
        `${defaultPhoneTag ? `${defaultPhoneTag} • ` : ''}यूएस इंटरनेशनल लॉजिस्टिक्स 🙏`,
        `${formattedName}${spacedPhone ? ` • ${spacedPhone}` : ''} | धन्यवाद 👍`,
        defaultPhoneTag,
      ]
    : [
        defaultPhoneTag,
        `${defaultPhoneTag ? `${defaultPhoneTag} — ` : ''}US International Logistic 🙏`,
        `${formattedName}${spacedPhone ? ` • ${spacedPhone}` : ''} 👍`,
        defaultPhoneTag,
      ];
  let signOff = signOffPool[(seed + 1) % signOffPool.length];
  if (phoneMissingFromOpen && spacedPhone && !signOff.includes(spacedPhone.trim())) {
    signOff = signOff ? `${signOff} (${spacedPhone})` : defaultPhoneTag;
  }

  // If operator did NOT already embed both {name} and {phone}, apply top/bottom personalization frame
  let finalMsg = arrangedBody;
  if (!hadExplicitName || !hadExplicitPhone) {
    const layout = (seed + index) % 4;
    if (layout === 0) {
      finalMsg = `${openLine}${sep}${arrangedBody}${signOff ? `\n${signOff}` : ''}`;
    } else if (layout === 1) {
      finalMsg = `${openLine} ${arrangedBody}${signOff ? `  ${signOff}` : ''}`;
    } else if (layout === 2) {
      const footerRef = named
        ? `${formattedName} •${spacedPhone}`
        : `${greetingWord} •${spacedPhone}`;
      finalMsg = `${arrangedBody}\n\n[${footerRef.trim()}]`;
    } else {
      finalMsg = `${greetingWord}${named ? ` ${formattedName}` : ` ${formattedName}`},\n${arrangedBody}\n${
        spacedPhone ? `Mob:${spacedPhone}` : ''
      }`.trim();
    }
  } else if (signOff && seed % 2 === 0) {
    finalMsg = `${arrangedBody}\n${signOff}`;
  }

  return preservesAllCriticalFacts(cleanTemplate, finalMsg)
    ? finalMsg.trim()
    : `${openLine}\n${cleanTemplate}${phoneMissingFromOpen && spacedPhone ? `\n(${spacedPhone})` : ''}`;
}
