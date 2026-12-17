import { describe, expect, it } from 'vitest';
import {
  TELEGRAM_POLL_OPTION_MAX_LENGTH,
  TELEGRAM_POLL_QUESTION_MAX_LENGTH,
  formatSessionOptionText,
  validateAndBuildPollPayload,
  type SessionDraft,
} from './pollBuilder';

function makeSession(overrides: Partial<SessionDraft> = {}): SessionDraft {
  return {
    id: 'session-row-1',
    date: '2026-04-15',
    startTime: '20:00',
    durationHours: 2,
    courtName: 'VB1',
    courtPriceOverride: null,
    ...overrides,
  };
}

describe('validateAndBuildPollPayload — Telegram length limits (#22)', () => {
  it('exports Telegram poll question (300) and option (100) max length constants', () => {
    expect(TELEGRAM_POLL_QUESTION_MAX_LENGTH).toBe(300);
    expect(TELEGRAM_POLL_OPTION_MAX_LENGTH).toBe(100);
  });

  it('rejects poll questions whose trimmed length exceeds 300 characters', () => {
    const tooLongQuestion = 'q'.repeat(301);
    const result = validateAndBuildPollPayload({
      botToken: '123456:synthetic-bot-token',
      activeChatId: '-1001234567890',
      question: tooLongQuestion,
      sessions: [makeSession()],
      defaultHourlyRate: 110,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/300/);
    }
  });

  it('accepts a poll question of exactly 300 characters after trimming', () => {
    const exactQuestion = `  ${'q'.repeat(300)}  `;
    const result = validateAndBuildPollPayload({
      botToken: '123456:synthetic-bot-token',
      activeChatId: '-1001234567890',
      question: exactQuestion,
      sessions: [makeSession()],
      defaultHourlyRate: 110,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload.question).toHaveLength(300);
    }
  });

  it('rejects a Session whose formatted Poll Option text exceeds 100 characters', () => {
    // Prefix "Wed 04/15 | 8PM - 10PM | " is 25 chars; 76-char court makes 101 chars total.
    const prefix = formatSessionOptionText(makeSession({ courtName: 'X' })).slice(0, -1);
    const court101 = 'C'.repeat(101 - prefix.length);
    const session = makeSession({ courtName: court101 });
    expect(formatSessionOptionText(session)).toHaveLength(101);

    const result = validateAndBuildPollPayload({
      botToken: '123456:synthetic-bot-token',
      activeChatId: '-1001234567890',
      question: 'Wednesday Volleyball',
      sessions: [session],
      defaultHourlyRate: 110,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/100/);
      expect(result.error).toMatch(/Session 1/);
    }
  });

  it('accepts a Session whose formatted Poll Option text is exactly 100 characters', () => {
    const prefix = formatSessionOptionText(makeSession({ courtName: 'X' })).slice(0, -1);
    const court100 = 'C'.repeat(100 - prefix.length);
    const session = makeSession({ courtName: court100 });
    expect(formatSessionOptionText(session)).toHaveLength(100);

    const result = validateAndBuildPollPayload({
      botToken: '123456:synthetic-bot-token',
      activeChatId: '-1001234567890',
      question: 'Wednesday Volleyball',
      sessions: [session],
      defaultHourlyRate: 110,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload.options[0].text).toHaveLength(100);
    }
  });
});
