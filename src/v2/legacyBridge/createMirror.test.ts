import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from '../adapters/inMemoryAdapters';
import { FALLBACK_OPTION_TEXT } from '../constants';
import type { LegacyPoll, V2Poll } from '../types';
import { buildLegacyCreateStub, mirrorCreatePollToLegacy } from './createMirror';

describe('legacyBridge/createMirror', () => {
  it('maps a v2 Poll into a live LegacyPoll stub (courtPrice -> price2h, omitting price2h on Fallback Option)', () => {
    const v2Poll: V2Poll = {
      id: 'tg_poll_42',
      messageId: 1099,
      chatId: '-1001111111111',
      question: 'Кто готов закоммититься на зал - голосуем! 🏐',
      options: [
        {
          text: 'Tue 12/15 | 8PM - 10PM | VB1',
          courtPrice: 220,
          isFallback: false,
        },
        {
          text: FALLBACK_OPTION_TEXT,
          isFallback: true,
        },
      ],
      createdAt: 1765800000000,
      stage: 'live',
      archived: false,
    };

    const stub = buildLegacyCreateStub(v2Poll);

    expect(stub).toEqual({
      id: 'tg_poll_42',
      messageId: 1099,
      chatId: '-1001111111111',
      question: 'Кто готов закоммититься на зал - голосуем! 🏐',
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', price2h: 220 },
        { text: FALLBACK_OPTION_TEXT },
      ],
      createdAt: 1765800000000,
      isStopped: false,
      voterAnswers: {},
    });
    expect('price2h' in stub.options[1]).toBe(false);
  });

  it('persists the mirrored stub to legacy polls collection via store.saveLegacyPoll', async () => {
    const adapters = createInMemoryAdapters();
    const v2Poll: V2Poll = {
      id: 'tg_poll_88',
      messageId: 2055,
      chatId: '-1002222222222',
      question: 'Weekly games',
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false },
        { text: 'Tue 12/15 | 8PM - 9:30PM | VB2', courtPrice: 165, isFallback: false },
      ],
      createdAt: 1765800000500,
      stage: 'live',
      archived: false,
    };

    await mirrorCreatePollToLegacy(adapters.store, v2Poll);

    let storedLegacyPolls: LegacyPoll[] = [];
    const unsub = adapters.store.subscribeLegacyPolls((polls) => {
      storedLegacyPolls = polls;
    });
    unsub();

    expect(storedLegacyPolls).toEqual([
      {
        id: 'tg_poll_88',
        messageId: 2055,
        chatId: '-1002222222222',
        question: 'Weekly games',
        options: [
          { text: 'Tue 12/15 | 8PM - 10PM | VB1', price2h: 220 },
          { text: 'Tue 12/15 | 8PM - 9:30PM | VB2', price2h: 165 },
        ],
        createdAt: 1765800000500,
        isStopped: false,
        voterAnswers: {},
      },
    ]);
  });
});
