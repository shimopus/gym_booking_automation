import { describe, expect, it } from 'vitest';
import {
  buildLegacySummaryHeader,
  buildSummaryMessageText,
  extractSummaryHeaderAndFooter,
  isLegacyOrganizerUser,
} from './summaryFormat';

describe('summaryFormat', () => {
  describe('extractSummaryHeaderAndFooter', () => {
    it('returns a generic header with no phone number when existing text is empty or blank', () => {
      expect(extractSummaryHeaderAndFooter('')).toEqual({
        header: '<b>💰 Summary Payments</b>',
        footer: '',
      });
      expect(extractSummaryHeaderAndFooter('   \n  ')).toEqual({
        header: '<b>💰 Summary Payments</b>',
        footer: '',
      });
    });

    it('falls back to a generic header with no phone number when the first line is already a user row', () => {
      const existing = 'Alice (@alice): <b>$20.00</b> ❌\nBob: <b>$20.00</b> ✅\n\nThanks!';
      expect(extractSummaryHeaderAndFooter(existing)).toEqual({
        header: '<b>💰 Summary Payments</b>',
        footer: 'Thanks!',
      });
    });
  });

  describe('buildSummaryMessageText', () => {
    const users = [
      { userId: 101, name: 'Alice', username: 'alice', total: 20, paid: false },
      { userId: 102, name: 'Bob', total: 20, paid: true },
    ];

    it('preserves custom headers and footers verbatim', () => {
      const existing = '<b>Custom Title</b>\nPay via Zelle: 555-0100\n\nOld row: <b>$10.00</b> ❌\n\n<i>Footer note</i>';
      const rebuilt = buildSummaryMessageText(existing, users);

      expect(rebuilt).toBe(
        '<b>Custom Title</b>\nPay via Zelle: 555-0100\n\n' +
          'Alice (@alice): <b>$20.00</b> ❌\n' +
          '<a href="tg://user?id=102">Bob</a>: <b>$20.00</b> ✅\n\n' +
          '<i>Footer note</i>',
      );
    });

    it('uses the generic fallback header when existing text is empty', () => {
      const rebuilt = buildSummaryMessageText('', users);

      expect(rebuilt).toBe(
        '<b>💰 Summary Payments</b>\n\n' +
          'Alice (@alice): <b>$20.00</b> ❌\n' +
          '<a href="tg://user?id=102">Bob</a>: <b>$20.00</b> ✅\n',
      );
    });
  });

  describe('buildLegacySummaryHeader', () => {
    it('renders escaped title and Collector template instructions when configured', () => {
      const header = buildLegacySummaryHeader({
        paymentSummaryTitle: '💰 Summary & Payments',
        paymentInstructions: 'Fallback Zelle: 555-0199',
        paymentInstructionsTemplate: 'Pay via Zelle: {zelle}',
        organizers: [
          { playerId: 'tg_101', name: 'Alex', username: 'org_handle', telegramUserId: 101, zelle: '555-0100' },
        ],
        defaultCollectorPlayerId: 'tg_101',
      });

      expect(header).toBe('<b>💰 Summary &amp; Payments</b>\nPay via Zelle: 555-0100');
    });

    it('falls back to static paymentInstructions when Collector has no Zelle', () => {
      const header = buildLegacySummaryHeader({
        paymentSummaryTitle: '💰 Summary Payments',
        paymentInstructions: 'Zelle: collector@example.com',
        paymentInstructionsTemplate: 'Pay via Zelle: {zelle}',
        organizers: [{ playerId: 'tg_101', name: 'Alex', telegramUserId: 101 }],
        defaultCollectorPlayerId: 'tg_101',
      });

      expect(header).toBe('<b>💰 Summary Payments</b>\nZelle: collector@example.com');
    });

    it('omits the instructions line cleanly when resolved instructions are empty or whitespace', () => {
      const header = buildLegacySummaryHeader({
        paymentSummaryTitle: '💰 Summary Payments',
        paymentInstructions: '   ',
        paymentInstructionsTemplate: 'Pay via Zelle: {zelle}',
        organizers: [],
      });

      expect(header).toBe('<b>💰 Summary Payments</b>');
    });

    it('falls back to default title when paymentSummaryTitle is blank', () => {
      const header = buildLegacySummaryHeader({
        paymentSummaryTitle: '   ',
        paymentInstructions: '',
        paymentInstructionsTemplate: 'Pay via Zelle: {zelle}',
        organizers: [],
      });

      expect(header).toBe('<b>💰 Summary Payments</b>');
    });
  });

  describe('isLegacyOrganizerUser', () => {
    it('matches structured organizers by telegramUserId or @handle and legacy organizerHandles', () => {
      const settings = {
        organizerHandles: ['legacy_org'],
        organizers: [
          { playerId: 'tg_101', name: 'Alex', telegramUserId: 101 },
          { playerId: 'tg_102', name: 'Sam', username: 'sam_org', telegramUserId: 102 },
        ],
      };

      expect(isLegacyOrganizerUser({ userId: 101, username: undefined }, settings)).toBe(true);
      expect(isLegacyOrganizerUser({ userId: 999, username: 'SAM_ORG' }, settings)).toBe(true);
      expect(isLegacyOrganizerUser({ userId: 888, username: '@Legacy_Org' }, settings)).toBe(true);
      expect(isLegacyOrganizerUser({ userId: 777, username: 'regular_player' }, settings)).toBe(false);
    });
  });
});
