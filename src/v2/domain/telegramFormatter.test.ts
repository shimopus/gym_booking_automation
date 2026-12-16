import { describe, expect, it } from 'vitest';
import { DEFAULT_V2_SETTINGS } from '../constants';
import type { V2Poll } from '../types';
import { calculatePollRoster } from './rosterCalculator';
import {
  buildInitialPaymentSummaryState,
  computePaymentSummaryTotal,
  escapeTelegramHtml,
  formatLineupHtml,
  formatPaymentSummaryHtml,
  formatPlayerMention,
} from './telegramFormatter';

describe('telegramFormatter', () => {
  describe('escapeTelegramHtml', () => {
    it('escapes &, <, and > without corrupting quotes or plain characters', () => {
      expect(escapeTelegramHtml('Tom & Jerry <script>alert("hi")</script>')).toBe(
        'Tom &amp; Jerry &lt;script&gt;alert("hi")&lt;/script&gt;',
      );
      expect(escapeTelegramHtml("Can't make it ❌")).toBe("Can't make it ❌");
    });
  });

  describe('formatPlayerMention', () => {
    it('formats Players with a handle as escaped Name (@handle) and strips leading @', () => {
      expect(
        formatPlayerMention({
          name: 'Alice <Ace> & Co',
          username: '@@alice_vb',
          telegramUserId: 123,
        }),
      ).toBe('Alice &lt;Ace&gt; &amp; Co (@alice_vb)');
    });

    it('escapes HTML special characters in handles too', () => {
      expect(
        formatPlayerMention({
          name: 'Bob',
          username: 'bob<tag>&1',
        }),
      ).toBe('Bob (@bob&lt;tag&gt;&amp;1)');
    });

    it('emits tg://user?id= link ONLY for real positive integer Telegram IDs without handles', () => {
      expect(
        formatPlayerMention({
          name: 'Bob <Setter> & Capt',
          telegramUserId: 456789,
        }),
      ).toBe('<a href="tg://user?id=456789">Bob &lt;Setter&gt; &amp; Capt</a>');
    });

    it('renders plain escaped Name for manual Players without handles and never emits tg://user links', () => {
      expect(
        formatPlayerMention({
          name: 'Manual <Guest> & Friend',
        }),
      ).toBe('Manual &lt;Guest&gt; &amp; Friend');

      // Even if a stale or invalid ID exists on an explicitly manual entry or non-positive/NaN ID
      expect(
        formatPlayerMention({
          name: 'Flagged Manual',
          telegramUserId: 999,
          isManual: true,
        }),
      ).toBe('Flagged Manual');

      expect(
        formatPlayerMention({
          name: 'Zero ID',
          telegramUserId: 0,
        }),
      ).toBe('Zero ID');

      expect(
        formatPlayerMention({
          name: 'Negative ID',
          telegramUserId: -42,
        }),
      ).toBe('Negative ID');

      expect(
        formatPlayerMention({
          name: 'NaN ID',
          telegramUserId: Number.NaN,
        }),
      ).toBe('NaN ID');
    });
  });

  describe('formatLineupHtml', () => {
    it('formats bold escaped Session title followed by 1-indexed player mentions', () => {
      const html = formatLineupHtml('Tue 12/15 | 8PM - 10PM | VB1 <Main & Gym>', [
        { name: 'Alice', username: 'alice', telegramUserId: 101 },
        { name: 'Bob Smith', telegramUserId: 202 },
        { name: 'Guest <Player>', isManual: true },
      ]);

      expect(html).toBe(
        [
          '<b>Tue 12/15 | 8PM - 10PM | VB1 &lt;Main &amp; Gym&gt;</b>',
          '',
          '1. Alice (@alice)',
          '2. <a href="tg://user?id=202">Bob Smith</a>',
          '3. Guest &lt;Player&gt;',
          '',
        ].join('\n'),
      );
    });
  });

  describe('buildInitialPaymentSummaryState & formatPaymentSummaryHtml', () => {
    const basePoll: V2Poll = {
      id: 'poll-fmt-1',
      messageId: 10,
      chatId: '-1001111111111',
      question: 'Weekly Volleyball',
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 100, isFallback: false },
        { text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 0, isFallback: false },
      ],
      createdAt: 1_000,
      stage: 'stopped',
      archived: false,
      rosterPlayers: {
        tg_1: {
          playerId: 'tg_1',
          telegramUserId: 1001,
          name: 'Zoe Organizer',
          username: 'org_handle',
          optionIds: [0, 1],
          optionVotedAt: { 0: 1, 1: 1 },
        },
        tg_2: {
          playerId: 'tg_2',
          telegramUserId: 1002,
          name: 'Bob <Middle>',
          optionIds: [0, 1],
          optionVotedAt: { 0: 2, 1: 2 },
        },
        manual_1: {
          playerId: 'manual_1',
          isManual: true,
          name: 'Alice & Co',
          optionIds: [0, 1],
          optionVotedAt: { 0: 3, 1: 3 },
        },
      },
    };

    it('auto-marks configured organizer handles case-insensitively as Paid, sorts alphabetically, omits Total to collect, and appends missing-price warning', () => {
      const calculation = calculatePollRoster(basePoll);
      const draft = buildInitialPaymentSummaryState(
        calculation,
        {
          ...DEFAULT_V2_SETTINGS,
          organizerHandles: ['@org_handle', 'co_org'],
        },
        '💰 Summary <Week 1>',
        'Zelle: 123 & memo "VB"',
      );

      expect(draft.hasMissingPriceWarning).toBe(true);
      expect(draft.totalToCollect).toBe(100.5);
      expect(computePaymentSummaryTotal(draft.rows)).toBe(100.5);

      expect(draft.rows.map((r) => ({ name: r.name, amount: r.amount, paid: r.paid }))).toEqual([
        { name: 'Alice & Co', amount: 33.5, paid: false },
        { name: 'Bob <Middle>', amount: 33.5, paid: false },
        { name: 'Zoe Organizer', amount: 33.5, paid: true },
      ]);
      expect(draft.rows[0].telegramUserId).toBeUndefined();
      expect(draft.rows[1].telegramUserId).toBe(1002);

      const html = formatPaymentSummaryHtml(draft);
      expect(html).toBe(
        [
          '<b>💰 Summary &lt;Week 1&gt;</b>',
          'Zelle: 123 &amp; memo "VB"',
          '',
          'Alice &amp; Co: <b>$33.50</b> ❌',
          '<a href="tg://user?id=1002">Bob &lt;Middle&gt;</a>: <b>$33.50</b> ❌',
          'Zoe Organizer (@org_handle): <b>$33.50</b> ✅',
          '',
          '<i>⚠️ Note: Some sessions had missing price data. Totals might be incomplete.</i>',
        ].join('\n'),
      );
      expect(html).not.toContain('Total to collect');
      expect(html).not.toContain('100.50');
    });

    it('omits missing-price warning footer when all included Sessions have positive Court Prices', () => {
      const pricedPoll: V2Poll = {
        ...basePoll,
        options: [
          { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 90, isFallback: false },
          { text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 60, isFallback: false },
        ],
      };
      const calculation = calculatePollRoster(pricedPoll);
      const draft = buildInitialPaymentSummaryState(calculation, DEFAULT_V2_SETTINGS);

      expect(draft.hasMissingPriceWarning).toBe(false);
      const html = formatPaymentSummaryHtml(draft);
      expect(html).toBe(
        [
          '<b>💰 Summary Payments</b>',
          'Деньги переводим по Zelle: 5550100000',
          '',
          'Alice &amp; Co: <b>$50.00</b> ❌',
          '<a href="tg://user?id=1002">Bob &lt;Middle&gt;</a>: <b>$50.00</b> ❌',
          'Zoe Organizer (@org_handle): <b>$50.00</b> ✅',
          '',
        ].join('\n'),
      );
      expect(html).not.toContain('missing price data');
    });

    it('handles empty payment instructions cleanly without extra blank lines', () => {
      const html = formatPaymentSummaryHtml({
        title: '💰 Summary Payments',
        instructions: '   ',
        rows: [{ id: 'tg_1', telegramUserId: 1, name: 'Alex', amount: 20, paid: true }],
        hasMissingPriceWarning: false,
      });

      expect(html).toBe(
        [
          '<b>💰 Summary Payments</b>',
          '',
          '<a href="tg://user?id=1">Alex</a>: <b>$20.00</b> ✅',
          '',
        ].join('\n'),
      );
    });
  });
});
