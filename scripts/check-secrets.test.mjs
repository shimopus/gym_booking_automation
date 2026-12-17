import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isForbiddenPath, scanContent } from './check-secrets.mjs';

describe('check-secrets', () => {
  it('flags forbidden env and log filenames while allowing .env.example', () => {
    assert.ok(isForbiddenPath('.env'));
    assert.ok(isForbiddenPath('.env.local'));
    assert.ok(isForbiddenPath('firebase-debug.log'));
    assert.equal(isForbiddenPath('.env.example'), null);
    assert.equal(isForbiddenPath('src/App.tsx'), null);
  });

  it('allows clean synthetic fixtures and banner filenames', () => {
    const clean = [
      "const zelle = '555-010-0000';",
      "const alt = '111-222-3333';",
      "const chatA = '-1001111111111';",
      "const chatB = '-1002222222222';",
      "const placeholder = 'e.g. -1001234567890';",
      "const tokenPlaceholder = '123456789:ABCdefGHIjklMNOpqrsTUVwxyz';",
      "const img = 'https://ai.google.dev/static/site-assets/images/share-ais-513315318.png';",
    ].join('\n');

    assert.deepEqual(scanContent('src/example.ts', clean), []);
  });

  it('catches real-shaped Telegram bot tokens, private keys, chat IDs, and phone numbers', () => {
    const fakeToken = `${'123456789'}:${'AbCdEfGhIjKlMnOpQrStUvWxYz123456789'}`;
    const fakePrivKey = `-----BEGIN ${'PRIVATE KEY'}-----`;
    const fakeChatId = `-100${'8472918374'}`;
    const fakeFormattedPhone = ['415', '890', '1234'].join('-');
    const fakeRawZelle = `Zelle: ${'415'}${'8901234'}`;

    assert.equal(scanContent('a.ts', fakeToken)[0]?.rule, 'telegram-bot-token');
    assert.equal(scanContent('b.ts', fakePrivKey)[0]?.rule, 'private-key');
    assert.equal(scanContent('c.ts', fakeChatId)[0]?.rule, 'telegram-chat-id');
    assert.equal(scanContent('d.ts', fakeFormattedPhone)[0]?.rule, 'phone-number');
    assert.equal(scanContent('e.ts', fakeRawZelle)[0]?.rule, 'phone-number');
  });
});
