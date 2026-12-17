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
  isOrganizerPlayer,
  isRealTelegramUserId,
  parseTelegramUserIdInput,
  renderPaymentInstructions,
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

    it('emits tg://user?id= link for real positive integer Telegram IDs (< 1e12) without handles, including manual Players', () => {
      expect(
        formatPlayerMention({
          name: 'Bob <Setter> & Capt',
          telegramUserId: 456789,
        }),
      ).toBe('<a href="tg://user?id=456789">Bob &lt;Setter&gt; &amp; Capt</a>');

      expect(
        formatPlayerMention({
          name: 'Manual With ID',
          telegramUserId: 999,
          isManual: true,
        }),
      ).toBe('<a href="tg://user?id=999">Manual With ID</a>');

      expect(
        formatPlayerMention({
          name: 'Max Valid ID',
          telegramUserId: 999_999_999_999,
          isManual: true,
        }),
      ).toBe('<a href="tg://user?id=999999999999">Max Valid ID</a>');
    });

    it('renders plain escaped Name when neither handle nor valid Telegram User ID (< 1e12) is present', () => {
      expect(
        formatPlayerMention({
          name: 'Manual <Guest> & Friend',
        }),
      ).toBe('Manual &lt;Guest&gt; &amp; Friend');

      expect(
        formatPlayerMention({
          name: 'Legacy Synthetic Timestamp ID',
          telegramUserId: 1_000_000_000_000,
          isManual: true,
        }),
      ).toBe('Legacy Synthetic Timestamp ID');

      expect(
        formatPlayerMention({
          name: 'Legacy Large Synthetic ID',
          telegramUserId: 1_735_000_000_000,
        }),
      ).toBe('Legacy Large Synthetic ID');

      expect(
        formatPlayerMention({
          name: 'Decimal ID',
          telegramUserId: 123.45,
        }),
      ).toBe('Decimal ID');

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

  describe('isRealTelegramUserId & parseTelegramUserIdInput', () => {
    it('accepts positive integers strictly less than 1e12 and rejects invalid or synthetic IDs', () => {
      expect(isRealTelegramUserId(1)).toBe(true);
      expect(isRealTelegramUserId(999_999_999_999)).toBe(true);
      expect(isRealTelegramUserId(undefined)).toBe(false);
      expect(isRealTelegramUserId(0)).toBe(false);
      expect(isRealTelegramUserId(-1)).toBe(false);
      expect(isRealTelegramUserId(12.5)).toBe(false);
      expect(isRealTelegramUserId(Number.NaN)).toBe(false);
      expect(isRealTelegramUserId(Number.POSITIVE_INFINITY)).toBe(false);
      expect(isRealTelegramUserId(1_000_000_000_000)).toBe(false);
      expect(isRealTelegramUserId(1_735_000_000_000)).toBe(false);
    });

    it('parses optional Telegram User ID text input with clear validation errors', () => {
      expect(parseTelegramUserIdInput('')).toEqual({ ok: true, value: undefined });
      expect(parseTelegramUserIdInput('   ')).toEqual({ ok: true, value: undefined });
      expect(parseTelegramUserIdInput(' 456789 ')).toEqual({ ok: true, value: 456789 });
      expect(parseTelegramUserIdInput('999999999999')).toEqual({
        ok: true,
        value: 999_999_999_999,
      });

      for (const bad of ['abc', '123abc', '0', '-5', '12.5', '1e5', '1000000000000', '1735000000000']) {
        const result = parseTelegramUserIdInput(bad);
        expect(result.ok, `expected "${bad}" to be rejected`).toBe(false);
      }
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
          username: 'ORG_HANDLE',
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
          organizerHandles: ['@Org_Handle', 'co_org'],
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
          'Zoe Organizer (@ORG_HANDLE): <b>$33.50</b> ✅',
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
      const draft = buildInitialPaymentSummaryState(calculation, {
        ...DEFAULT_V2_SETTINGS,
        paymentInstructions: 'Деньги переводим по Zelle: 555-0100',
        organizerHandles: ['org_handle'],
      });

      expect(draft.hasMissingPriceWarning).toBe(false);
      const html = formatPaymentSummaryHtml(draft);
      expect(html).toBe(
        [
          '<b>💰 Summary Payments</b>',
          'Деньги переводим по Zelle: 555-0100',
          '',
          'Alice &amp; Co: <b>$50.00</b> ❌',
          '<a href="tg://user?id=1002">Bob &lt;Middle&gt;</a>: <b>$50.00</b> ❌',
          'Zoe Organizer (@ORG_HANDLE): <b>$50.00</b> ✅',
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

    it('auto-marks Organizers as Paid when matched by playerId, handle-less telegramUserId, structured @handle, or legacy organizerHandles', () => {
      const pollWithMixedOrganizers: V2Poll = {
        ...basePoll,
        options: [{ text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 100, isFallback: false }],
        rosterPlayers: {
          manual_org: {
            playerId: 'manual_org',
            isManual: true,
            name: 'Anna Manual Org',
            optionIds: [0],
            optionVotedAt: { 0: 1 },
          },
          tg_2002: {
            playerId: 'tg_2002',
            telegramUserId: 2002,
            name: 'Boris Handleless Org',
            optionIds: [0],
            optionVotedAt: { 0: 2 },
          },
          tg_3003: {
            playerId: 'tg_3003',
            telegramUserId: 3003,
            name: 'Cara Handle Org',
            username: 'Cara_VB',
            optionIds: [0],
            optionVotedAt: { 0: 3 },
          },
          tg_4004: {
            playerId: 'tg_4004',
            telegramUserId: 4004,
            name: 'Dan Legacy Handle Org',
            username: 'ORG_HANDLE',
            optionIds: [0],
            optionVotedAt: { 0: 4 },
          },
          tg_5005: {
            playerId: 'tg_5005',
            telegramUserId: 5005,
            name: 'Eve Regular Player',
            username: 'eve_player',
            optionIds: [0],
            optionVotedAt: { 0: 5 },
          },
        },
      };

      const calculation = calculatePollRoster(pollWithMixedOrganizers);
      const draft = buildInitialPaymentSummaryState(calculation, {
        ...DEFAULT_V2_SETTINGS,
        organizerHandles: ['org_handle'],
        organizers: [
          { playerId: 'manual_org', name: 'Anna Manual Org' },
          { playerId: 'legacy_2002', name: 'Boris Handleless Org', telegramUserId: 2002 },
          { playerId: 'manual_cara', name: 'Cara Handle Org', username: '@cara_vb' },
        ],
      });

      expect(draft.rows.map((r) => ({ name: r.name, paid: r.paid }))).toEqual([
        { name: 'Anna Manual Org', paid: true },
        { name: 'Boris Handleless Org', paid: true },
        { name: 'Cara Handle Org', paid: true },
        { name: 'Dan Legacy Handle Org', paid: true },
        { name: 'Eve Regular Player', paid: false },
      ]);
    });
  });

  describe('isOrganizerPlayer', () => {
    it('matches by playerId, real telegramUserId, structured @handle, or legacy organizerHandles and ignores synthetic IDs', () => {
      const settings = {
        organizerHandles: ['@LegacyOrg'],
        organizers: [
          { playerId: 'manual_1', name: 'Manual Org' },
          { playerId: 'tg_777', name: 'ID Org', telegramUserId: 777 },
          { playerId: 'manual_handle', name: 'Handle Org', username: 'Cap_VB' },
          {
            playerId: 'manual_bad_id',
            name: 'Synthetic Org',
            telegramUserId: 1_735_000_000_000,
          },
        ],
      };

      expect(isOrganizerPlayer({ playerId: 'manual_1' }, settings)).toBe(true);
      expect(isOrganizerPlayer({ playerId: 'other_id', telegramUserId: 777 }, settings)).toBe(true);
      expect(isOrganizerPlayer({ playerId: 'tg_999', username: '@CAP_VB' }, settings)).toBe(true);
      expect(isOrganizerPlayer({ playerId: 'tg_888', username: 'legacyorg' }, settings)).toBe(true);

      // Synthetic timestamp IDs (>= 1e12) must never match by telegramUserId
      expect(
        isOrganizerPlayer(
          { playerId: 'other_manual', telegramUserId: 1_735_000_000_000 },
          settings,
        ),
      ).toBe(false);

      // Non-organizer
      expect(
        isOrganizerPlayer({ playerId: 'tg_123', telegramUserId: 123, username: 'guest' }, settings),
      ).toBe(false);

      // Works cleanly when settings.organizers is omitted (legacy settings doc)
      expect(
        isOrganizerPlayer({ playerId: 'tg_1', username: 'LEGACYORG' }, { organizerHandles: ['legacyorg'] }),
      ).toBe(true);
    });
  });

  describe('renderPaymentInstructions', () => {
    it('replaces {zelle} placeholders with trimmed Zelle value (phone or email)', () => {
      expect(
        renderPaymentInstructions(
          'Деньги переводим по Zelle: {zelle}',
          '  555-010-0000  ',
          'Fallback instructions',
        ),
      ).toBe('Деньги переводим по Zelle: 555-010-0000');

      expect(
        renderPaymentInstructions(
          'Zelle {zelle} (confirm {zelle})',
          'collector@example.com',
          'Fallback instructions',
        ),
      ).toBe('Zelle collector@example.com (confirm collector@example.com)');
    });

    it('falls back to fallbackInstructions when zelle is missing/blank or template is blank', () => {
      expect(
        renderPaymentInstructions(
          'Деньги переводим по Zelle: {zelle}',
          undefined,
          'Static fallback Zelle',
        ),
      ).toBe('Static fallback Zelle');

      expect(
        renderPaymentInstructions(
          'Деньги переводим по Zelle: {zelle}',
          '   ',
          'Static fallback Zelle',
        ),
      ).toBe('Static fallback Zelle');

      expect(
        renderPaymentInstructions('   ', '555-0100', 'Static fallback Zelle'),
      ).toBe('Static fallback Zelle');
    });

    it('preserves literal $ characters in Zelle strings without regex replacement distortion', () => {
      expect(
        renderPaymentInstructions('Pay: {zelle}', 'pay$&team@example.com', 'Fallback'),
      ).toBe('Pay: pay$&team@example.com');
    });
  });
});
