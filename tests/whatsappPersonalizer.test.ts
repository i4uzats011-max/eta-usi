import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBroadcastPhoneWithSpacing,
  personalizeBroadcastTemplate,
  preservesAllCriticalFacts,
} from '../lib/whatsappBroadcastPersonalizer';

test('personalizeBroadcastTemplate creates distinct customized messages with name/phone spacing while keeping facts verbatim', () => {
  const tpl = 'Your shipment #261215042 (USSI-385) ETA update is ready. Track 24/7 at https://easyaccountindia.tech/track/trk_abc123';
  const contacts = [
    { name: 'Ramesh Kumar', phone: '919811012345' },
    { name: 'Suresh Traders', phone: '919820054321' },
    { name: 'Anita Textiles', phone: '919811199999' },
    { name: '919999888877', phone: '919999888877' },
    { name: 'Vikram Exports', phone: '919711223344' },
    { name: 'Deepak Cargo', phone: '919876543210' },
  ];

  const generated = contacts.map((c, idx) => personalizeBroadcastTemplate(tpl, c, idx));
  // Every single recipient receives a unique variation
  const uniqueSet = new Set(generated);
  assert.equal(uniqueSet.size, contacts.length);

  for (let i = 0; i < generated.length; i++) {
    const out = generated[i];
    assert.equal(preservesAllCriticalFacts(tpl, out), true);
    assert.match(out, /261215042/);
    assert.match(out, /USSI-385/);
    assert.match(out, /https:\/\/easyaccountindia\.tech\/track\/trk_abc123/);
    const last5 = contacts[i].phone.slice(-5);
    assert.ok(out.includes(last5), `Expected recipient last 5 digits in message ${i}`);
  }
});

test('personalizeBroadcastTemplate expands placeholders and spintax cleanly', () => {
  const msg = personalizeBroadcastTemplate(
    '{नमस्ते|हलो} {name}, आपकी रसीद 26122001234 का नंबर {phone} पर लिंक है। {company}',
    { name: 'Arjun', phone: '919811001122' },
    1
  );
  assert.match(msg, /Arjun/);
  assert.match(msg, /26122001234/);
  assert.match(msg, /98110/);
  assert.match(msg, /यूएस इंटरनेशनल लॉजिस्टिक्स/);
  assert.doesNotMatch(msg, /\{name\}|\{phone\}|\|/);

  const spaced0 = formatBroadcastPhoneWithSpacing('919811012345', 0);
  const spaced1 = formatBroadcastPhoneWithSpacing('919811012345', 1);
  assert.notEqual(spaced0, spaced1);
});
