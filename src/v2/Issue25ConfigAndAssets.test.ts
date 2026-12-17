import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALLOWLISTED_EMAILS } from './constants';

const ROOT_DIR = resolve(__dirname, '../..');

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(ROOT_DIR, relativePath), 'utf8');
}

describe('Issue #25: docs, metadata, Firestore allowlist casing, and static favicon', () => {
  it('guards string type and lowercases email in firestore.rules allowlist check', () => {
    const rules = readRepoFile('firestore.rules');
    expect(rules).toContain('request.auth.token.email is string');
    expect(rules).toContain('request.auth.token.email.lower() in [');
    for (const email of ALLOWLISTED_EMAILS) {
      expect(rules).toContain(`"${email}"`);
    }
  });

  it('documents active v2, shared, and Legacy-coexistence collections without botMessages in firebase-blueprint.json', () => {
    const blueprint = JSON.parse(readRepoFile('firebase-blueprint.json')) as {
      entities: Record<string, unknown>;
      firestore: Record<string, unknown>;
    };

    expect(Object.keys(blueprint.firestore)).toEqual(
      expect.arrayContaining([
        'v2Polls/{pollId}',
        'v2Players/{playerId}',
        'v2Settings/{settingId}',
        'rawUpdates/{updateId}',
        'settings/{settingId}',
        'polls/{pollId}',
        'deletedPolls/{pollId}',
      ]),
    );
    expect(blueprint.firestore['botMessages/{messageId}']).toBeUndefined();
    expect(blueprint.entities.BotMessage).toBeUndefined();
  });

  it('documents Organizer, Collector, default Collector, {zelle} template, and fallback instructions in docs/spec.md', () => {
    const spec = readRepoFile('docs/spec.md');
    expect(spec).toContain('Organizer');
    expect(spec).toContain('Collector');
    expect(spec).toContain('default Collector');
    expect(spec).toContain('{zelle}');
    expect(spec).toContain('Fallback Payment Instructions');
  });

  it('updates metadata.json, README.md, and .env.example to Volleyball Court Bot without AI Studio leftovers', () => {
    const metadata = JSON.parse(readRepoFile('metadata.json')) as {
      name: string;
      description: string;
    };
    const readme = readRepoFile('README.md');
    const envExample = readRepoFile('.env.example');

    expect(metadata.name).toBe('Volleyball Court Bot');
    expect(metadata.description).not.toContain('JSON data');

    expect(readme).toContain('Volleyball Court Bot');
    expect(readme).not.toContain('GEMINI_API_KEY');
    expect(readme).not.toContain('GHBanner');

    expect(envExample).toContain('Volleyball Court Bot');
    expect(envExample).not.toContain('GEMINI_API_KEY');
    expect(envExample).not.toContain('AI Studio');
  });

  it('uses static public/favicon.svg in index.html without Gemini_bot_icon.jpg or runtime canvas cropping', () => {
    const indexHtml = readRepoFile('index.html');
    const mainTsx = readRepoFile('src/main.tsx');

    expect(indexHtml).toContain('href="./favicon.svg"');
    expect(indexHtml).not.toContain('Gemini_bot_icon.jpg');

    expect(mainTsx).not.toContain('Gemini_bot_icon.jpg');
    expect(mainTsx).not.toContain('toDataURL');

    expect(existsSync(resolve(ROOT_DIR, 'public/favicon.svg'))).toBe(true);
    expect(existsSync(resolve(ROOT_DIR, 'public/Gemini_bot_icon.jpg'))).toBe(false);
  });
});
