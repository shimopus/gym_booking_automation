import { describe, expect, it } from 'vitest';
import { FALLBACK_OPTION_TEXT } from '../constants';
import {
  calculateDefaultCourtPrice,
  createEmptySessionDraft,
  createNextSessionDraft,
  formatSessionOptionText,
  validateAndBuildPollPayload,
} from './pollBuilder';

describe('pollBuilder — Session formatting & Court Price calculation', () => {
  it('formats whole-hour evening sessions like legacy (Tue 12/15 | 8PM - 10PM | VB1)', () => {
    expect(
      formatSessionOptionText({
        date: '2026-12-15',
        startTime: '20:00',
        durationHours: 2,
        courtName: 'VB1',
      }),
    ).toBe('Tue 12/15 | 8PM - 10PM | VB1');
  });

  it('formats 30-minute start and end times cleanly without trailing :00', () => {
    expect(
      formatSessionOptionText({
        date: '2026-12-15',
        startTime: '20:00',
        durationHours: 1.5,
        courtName: 'MS4',
      }),
    ).toBe('Tue 12/15 | 8PM - 9:30PM | MS4');

    expect(
      formatSessionOptionText({
        date: '2026-12-16',
        startTime: '19:30',
        durationHours: 1.5,
        courtName: 'VB2',
      }),
    ).toBe('Wed 12/16 | 7:30PM - 9PM | VB2');

    expect(
      formatSessionOptionText({
        date: '2026-12-17',
        startTime: '18:30',
        durationHours: 2.5,
        courtName: 'BBallA',
      }),
    ).toBe('Thu 12/17 | 6:30PM - 9PM | BBallA');
  });

  it('formats noon, midnight, and midnight-crossing ranges deterministically', () => {
    expect(
      formatSessionOptionText({
        date: '2026-12-19',
        startTime: '12:00',
        durationHours: 1,
        courtName: 'VB1',
      }),
    ).toBe('Sat 12/19 | 12PM - 1PM | VB1');

    expect(
      formatSessionOptionText({
        date: '2026-12-20',
        startTime: '00:00',
        durationHours: 1.5,
        courtName: 'VB3',
      }),
    ).toBe('Sun 12/20 | 12AM - 1:30AM | VB3');

    expect(
      formatSessionOptionText({
        date: '2026-12-18',
        startTime: '22:30',
        durationHours: 2,
        courtName: 'MS5',
      }),
    ).toBe('Fri 12/18 | 10:30PM - 12:30AM | MS5');
  });

  it('returns empty string for missing or invalid date/time/court inputs', () => {
    expect(
      formatSessionOptionText({
        date: '',
        startTime: '20:00',
        durationHours: 2,
        courtName: 'VB1',
      }),
    ).toBe('');

    expect(
      formatSessionOptionText({
        date: '2026-02-31',
        startTime: '20:00',
        durationHours: 2,
        courtName: 'VB1',
      }),
    ).toBe('');

    expect(
      formatSessionOptionText({
        date: '2026-12-15',
        startTime: '20:00',
        durationHours: 2,
        courtName: '   ',
      }),
    ).toBe('');
  });

  it('auto-calculates default Court Price from duration * hourly rate without float artifacts', () => {
    expect(calculateDefaultCourtPrice(2, 110)).toBe(220);
    expect(calculateDefaultCourtPrice(1.5, 110)).toBe(165);
    expect(calculateDefaultCourtPrice(2.5, 115.5)).toBe(288.75);
    expect(calculateDefaultCourtPrice(1.5, 110.1)).toBe(165.15);
    expect(calculateDefaultCourtPrice(2, 0)).toBe(0);
  });

  it('creates default empty drafts and copies previous date, startTime, and duration when adding next row', () => {
    const first = createEmptySessionDraft('row-1');
    expect(first).toEqual({
      id: 'row-1',
      date: '',
      startTime: '20:00',
      durationHours: 2,
      courtName: '',
      courtPriceOverride: null,
    });

    const filled = {
      ...first,
      date: '2026-12-15',
      startTime: '19:30',
      durationHours: 2.5,
      courtName: 'VB1',
      courtPriceOverride: '300',
    };

    const second = createNextSessionDraft('row-2', filled);
    expect(second).toEqual({
      id: 'row-2',
      date: '2026-12-15',
      startTime: '19:30',
      durationHours: 2.5,
      courtName: '',
      courtPriceOverride: null,
    });
  });

  it('appends Fallback Option without courtPrice for a single-Session poll', () => {
    const result = validateAndBuildPollPayload({
      botToken: '123:tok',
      activeChatId: '-1001111111111',
      question: '  Who is in? 🏐  ',
      defaultHourlyRate: 110,
      sessions: [
        {
          id: 'row-1',
          date: '2026-12-15',
          startTime: '20:00',
          durationHours: 2,
          courtName: 'VB1',
          courtPriceOverride: null,
        },
      ],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.payload.question).toBe('Who is in? 🏐');
    expect(result.payload.chatId).toBe('-1001111111111');
    expect(result.payload.hasFallbackOption).toBe(true);
    expect(result.payload.options).toEqual([
      {
        text: 'Tue 12/15 | 8PM - 10PM | VB1',
        courtPrice: 220,
        isFallback: false,
      },
      {
        text: FALLBACK_OPTION_TEXT,
        isFallback: true,
      },
    ]);
    expect(result.payload.options[1].courtPrice).toBeUndefined();
    expect('courtPrice' in result.payload.options[1]).toBe(false);
  });

  it('builds multi-Session polls without Fallback Option and respects manual Court Price overrides', () => {
    const result = validateAndBuildPollPayload({
      botToken: '123:tok',
      activeChatId: '-1002222222222',
      question: 'Weekly games',
      defaultHourlyRate: 110,
      sessions: [
        {
          id: 'row-1',
          date: '2026-12-15',
          startTime: '20:00',
          durationHours: 2,
          courtName: 'VB1',
          courtPriceOverride: null,
        },
        {
          id: 'row-2',
          date: '2026-12-15',
          startTime: '20:00',
          durationHours: 1.5,
          courtName: 'VB2',
          courtPriceOverride: '180.5',
        },
        {
          id: 'row-3',
          date: '2026-12-16',
          startTime: '19:30',
          durationHours: 2,
          courtName: 'MS4',
          courtPriceOverride: '0',
        },
      ],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.payload.hasFallbackOption).toBe(false);
    expect(result.payload.options).toEqual([
      { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false },
      { text: 'Tue 12/15 | 8PM - 9:30PM | VB2', courtPrice: 180.5, isFallback: false },
      { text: 'Wed 12/16 | 7:30PM - 9:30PM | MS4', courtPrice: 0, isFallback: false },
    ]);
  });

  it('validates missing Bot Token, missing active Target Chat, blank question, incomplete Sessions, and negative prices', () => {
    const validSession = {
      id: 'row-1',
      date: '2026-12-15',
      startTime: '20:00',
      durationHours: 2,
      courtName: 'VB1',
      courtPriceOverride: null,
    };

    const noToken = validateAndBuildPollPayload({
      botToken: '   ',
      activeChatId: '-1001111111111',
      question: 'Poll?',
      defaultHourlyRate: 110,
      sessions: [validSession],
    });
    expect(noToken.ok).toBe(false);
    if (!noToken.ok) expect(noToken.error).toMatch(/bot token/i);

    const noChat = validateAndBuildPollPayload({
      botToken: '123:tok',
      activeChatId: '',
      question: 'Poll?',
      defaultHourlyRate: 110,
      sessions: [validSession],
    });
    expect(noChat.ok).toBe(false);
    if (!noChat.ok) expect(noChat.error).toMatch(/target chat/i);

    const noQuestion = validateAndBuildPollPayload({
      botToken: '123:tok',
      activeChatId: '-1001111111111',
      question: '   ',
      defaultHourlyRate: 110,
      sessions: [validSession],
    });
    expect(noQuestion.ok).toBe(false);
    if (!noQuestion.ok) expect(noQuestion.error).toMatch(/question/i);

    const incompleteRow = validateAndBuildPollPayload({
      botToken: '123:tok',
      activeChatId: '-1001111111111',
      question: 'Poll?',
      defaultHourlyRate: 110,
      sessions: [
        validSession,
        {
          id: 'row-2',
          date: '2026-12-15',
          startTime: '20:00',
          durationHours: 2,
          courtName: '',
          courtPriceOverride: null,
        },
      ],
    });
    expect(incompleteRow.ok).toBe(false);
    if (!incompleteRow.ok) expect(incompleteRow.error).toMatch(/session 2/i);

    const negativePrice = validateAndBuildPollPayload({
      botToken: '123:tok',
      activeChatId: '-1001111111111',
      question: 'Poll?',
      defaultHourlyRate: 110,
      sessions: [{ ...validSession, courtPriceOverride: '-10' }],
    });
    expect(negativePrice.ok).toBe(false);
    if (!negativePrice.ok) expect(negativePrice.error).toMatch(/court price/i);

    const tooMany = validateAndBuildPollPayload({
      botToken: '123:tok',
      activeChatId: '-1001111111111',
      question: 'Poll?',
      defaultHourlyRate: 110,
      sessions: Array.from({ length: 11 }, (_, idx) => ({
        ...validSession,
        id: `row-${idx + 1}`,
      })),
    });
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.error).toMatch(/10/);
  });
});
