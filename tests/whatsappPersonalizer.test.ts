import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBroadcastPhoneWithSpacing,
  personalizeBroadcastTemplate,
  personalizeBroadcastWithStyle,
  preservesAllCriticalFacts,
} from '../lib/whatsappBroadcastPersonalizer';
import {
  detectWhatsappLanguage,
  formatDiplomaticEtaWindow,
  resolveWhatsappLanguageWithHistory,
} from '../lib/whatsappVectorMlModel';

test('personalizeBroadcastTemplate creates distinct customized messages across 7 languages using connected contactRefPhone', () => {
  const tpl = 'Your shipment #261215042 (USSI-385) ETA update is ready. Track 24/7 at https://easyaccountindia.tech/track/trk_abc123';
  const connectedOwnerPhone = '918826383313';
  const contacts = [
    { name: 'Ramesh Kumar', phone: '919811012345', contactRefPhone: connectedOwnerPhone, preferredLang: 'hindi' },
    { name: 'Suresh Traders', phone: '919820054321', contactRefPhone: connectedOwnerPhone, preferredLang: 'hinglish' },
    { name: 'Anita Textiles', phone: '919811199999', contactRefPhone: connectedOwnerPhone, preferredLang: 'english' },
    { name: 'Chen Wei', phone: '8613800138000', contactRefPhone: connectedOwnerPhone, preferredLang: 'chinese' },
    { name: 'Karthik Exports', phone: '919444011223', contactRefPhone: connectedOwnerPhone, preferredLang: 'tamil' },
    { name: 'Harpreet Singh', phone: '919814099887', contactRefPhone: connectedOwnerPhone, preferredLang: 'punjabi' },
    { name: '919999888877', phone: '919999888877', contactRefPhone: connectedOwnerPhone, preferredLang: 'english' },
    { name: 'shahabuddin Bhaiya', phone: '919266120876', contactRefPhone: connectedOwnerPhone },
  ];

  const generated = contacts.map((c, idx) => personalizeBroadcastTemplate(tpl, c, idx));
  const uniqueSet = new Set(generated);
  assert.equal(uniqueSet.size, contacts.length);

  for (let i = 0; i < generated.length; i++) {
    const out = generated[i];
    assert.equal(preservesAllCriticalFacts(tpl, out), true);
    assert.match(out, /261215042/);
    assert.match(out, /USSI-385/);
    assert.match(out, /https:\/\/easyaccountindia\.tech\/track\/trk_abc123/);
    const outDigits = out.replace(/\D/g, '');
    assert.ok(outDigits.includes('88263') || outDigits.includes('8826'), `Expected connected WhatsApp contact ref in message ${i}`);
    assert.ok(!outDigits.includes('9266120876'), `Recipient personal number 9266120876 must NEVER appear in message text ${i}`);
  }

  // Group personalization never emits empty () or personal Sir/phone tags
  const grpMsg = personalizeBroadcastWithStyle(
    'Dispatch update 261215042 ready',
    { name: 'Mark-RHL (RAMA MOTORS)', isGroup: true, contactRefPhone: connectedOwnerPhone },
    0,
    'hinglish'
  );
  assert.match(grpMsg.messageText, /Mark-RHL \(RAMA MOTORS\)/);
  assert.doesNotMatch(grpMsg.messageText, /\(\s*\)/);
  assert.ok(grpMsg.messageText.replace(/\D/g, '').includes('88263'));

  // Verify Hindi, Hinglish, Casual English, Proper English, Chinese, Tamil, Punjabi all honor their style
  const stHindi = personalizeBroadcastWithStyle('Shipment 261215042 dispatched', { name: 'Ramesh', phone: '919811012345', contactRefPhone: connectedOwnerPhone }, 0, 'hindi');
  const stHinglish = personalizeBroadcastWithStyle('Shipment 261215042 dispatched', { name: 'Ramesh', phone: '919811012345', contactRefPhone: connectedOwnerPhone }, 1, 'hinglish');
  const stCasual = personalizeBroadcastWithStyle('Shipment 261215042 dispatched', { name: 'Ramesh', phone: '919811012345', contactRefPhone: connectedOwnerPhone }, 2, 'casual_english');
  const stProper = personalizeBroadcastWithStyle('Shipment 261215042 dispatched', { name: 'Ramesh', phone: '919811012345', contactRefPhone: connectedOwnerPhone }, 3, 'proper_english');
  const stChinese = personalizeBroadcastWithStyle('Shipment 261215042 dispatched', { name: 'Chen', phone: '8613800138000', contactRefPhone: connectedOwnerPhone, preferredLang: 'chinese' }, 4, 'auto_mix');
  const stTamil = personalizeBroadcastWithStyle('Shipment 261215042 dispatched', { name: 'Karthik', phone: '919444011223', contactRefPhone: connectedOwnerPhone, preferredLang: 'tamil' }, 5, 'auto_mix');
  const stPunjabi = personalizeBroadcastWithStyle('Shipment 261215042 dispatched', { name: 'Harpreet', phone: '919814099887', contactRefPhone: connectedOwnerPhone, preferredLang: 'punjabi' }, 6, 'auto_mix');

  assert.equal(stHindi.languageStyle, 'hindi');
  assert.equal(stHinglish.languageStyle, 'hinglish');
  assert.equal(stCasual.languageStyle, 'casual_english');
  assert.equal(stProper.languageStyle, 'proper_english');
  assert.equal(stChinese.languageStyle, 'chinese');
  assert.equal(stTamil.languageStyle, 'tamil');
  assert.equal(stPunjabi.languageStyle, 'punjabi');
  assert.match(stHindi.messageText, /[\u0900-\u097F]/);
  assert.match(stChinese.messageText, /[\u4E00-\u9FFF]/);
  assert.match(stTamil.messageText, /[\u0B80-\u0BFF]/);
  assert.match(stPunjabi.messageText, /[\u0A00-\u0A7F]/);
  assert.match(stProper.messageText, /Dear|Warm regards|US International Logistics/);

  // Auto-mix covers all 4 core styles evenly when preferredLang is absent
  const autoStyles = new Set(
    [0, 1, 2, 3, 4, 5, 6, 7].map((idx) =>
      personalizeBroadcastWithStyle('Update for 261215042', { name: `Client${idx}`, phone: `91981100000${idx}` }, idx, 'auto_mix').languageStyle
    )
  );
  assert.equal(autoStyles.size, 4);

  // Greeting mix across recipients naturally uses Namaskar / हलो / नमस्कार / Hello
  const hindiGreets = Array.from({ length: 12 }, (_, idx) =>
    personalizeBroadcastWithStyle('Dispatch ready 261215042', { name: `Client${idx}`, phone: `9198110001${idx}` }, idx, 'hindi').messageText
  ).join('\n');
  assert.match(hindiGreets, /नमस्कार/);
  assert.match(hindiGreets, /हलो/);
});

test('personalizeBroadcastTemplate expands placeholders and spintax cleanly', () => {
  const msg = personalizeBroadcastTemplate(
    '{नमस्ते|हलो} {name}, आपकी रसीद 26122001234 का नंबर {phone} पर लिंक है। {company}',
    { name: 'Arjun', phone: '919811001122', contactRefPhone: '918826383313' },
    1,
    'hindi'
  );
  assert.match(msg, /Arjun/);
  assert.match(msg, /26122001234/);
  assert.ok(msg.replace(/\D/g, '').includes('88263'));
  assert.match(msg, /यूएस इंटरनेशनल लॉजिस्टिक्स/);
  assert.doesNotMatch(msg, /\{name\}|\{phone\}|\|/);

  const spaced0 = formatBroadcastPhoneWithSpacing('918826383313', 0);
  const spaced1 = formatBroadcastPhoneWithSpacing('918826383313', 1);
  const spaced2 = formatBroadcastPhoneWithSpacing('918826383313', 2);
  assert.notEqual(spaced0, spaced1);
  assert.notEqual(spaced1, spaced2);
  assert.match(spaced0, /^\+91\s/);
  assert.match(spaced1, /^91\s/);
  assert.match(spaced2, /^\+/);
});

test('resolveWhatsappLanguageWithHistory detects Chinese, Hindi, English, Hinglish, Tamil, and Punjabi from message + history', () => {
  assert.equal(detectWhatsappLanguage('我的货物什么时候到？'), 'chinese');
  assert.equal(detectWhatsappLanguage('என் சரக்கு எப்போது வரும்?'), 'tamil');
  assert.equal(detectWhatsappLanguage('ਮੇਰਾ ਸਮਾਨ ਕਦੋਂ ਆਵੇਗਾ ਪਾਜੀ?'), 'punjabi');
  assert.equal(detectWhatsappLanguage('paaji tuhada cargo kadon aayega?'), 'punjabi');
  assert.equal(detectWhatsappLanguage('vanakkam anna, cargo eppo varum?'), 'tamil');
  assert.equal(detectWhatsappLanguage('मेरा माल कब आएगा?'), 'hindi');
  assert.equal(detectWhatsappLanguage('mera maal kab tak aayega bhai?'), 'hinglish');
  assert.equal(detectWhatsappLanguage('When is my shipment expected to arrive please?'), 'english');

  // Neutral follow-up ("ETA", "385", "Hi") inherits customer language from WhatsApp chat history or saved profile
  assert.equal(
    resolveWhatsappLanguageWithHistory({
      currentText: 'ETA',
      recentChatContext: 'Client: 我的收据 261215042\nBot: 请稍等',
    }),
    'chinese',
  );
  assert.equal(
    resolveWhatsappLanguageWithHistory({
      currentText: '26122001234',
      recentChatContext: 'Client: என் சரக்கு எப்போது வரும்?\nBot: சரிபார்க்கிறோம்',
    }),
    'tamil',
  );
  assert.equal(
    resolveWhatsappLanguageWithHistory({
      currentText: 'Hi',
      recentChatContext: 'Client: ਪਾਜੀ ਕਦੋਂ ਤੱਕ ਆਵੇਗਾ?\nBot: ਜੀ',
    }),
    'punjabi',
  );
  assert.equal(
    resolveWhatsappLanguageWithHistory({
      currentText: 'ETA',
      savedProfileLang: 'hindi',
    }),
    'hindi',
  );

  // Outgoing "Me:" bot replies containing Chinese supplier names in DB must NEVER switch the customer's language to Chinese
  assert.equal(
    resolveWhatsappLanguageWithHistory({
      currentText: 'USSI-380 loading list',
      recentChatContext:
        'shahabuddin Bhaiya: Receipt 261215042\nMe: *Warehouse Receipt #261215042* - *Party:* 优斯国际贸易',
      savedProfileLang: 'english',
    }),
    'english',
  );

  // Diplomatic ETA phrasing works cleanly for Chinese, Tamil, and Punjabi
  assert.match(formatDiplomaticEtaWindow('2026-12-28', 'chinese'), /[\u4E00-\u9FFF]/);
  assert.match(formatDiplomaticEtaWindow('2026-12-28', 'tamil'), /[\u0B80-\u0BFF]/);
  assert.match(formatDiplomaticEtaWindow('2026-12-28', 'punjabi'), /[\u0A00-\u0A7F]/);
});
