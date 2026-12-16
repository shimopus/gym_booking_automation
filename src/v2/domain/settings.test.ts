import { describe, expect, it } from 'vitest';
import { DEFAULT_V2_SETTINGS, normalizeHandle } from '../constants';
import { normalizeHandles, reorderList, resolveV2Settings } from './settings';

describe('settings domain helpers', () => {
  describe('normalizeHandle', () => {
    it.each([
      ['shimopus', 'shimopus'],
      ['@shimopus', 'shimopus'],
      ['  @ShimoPus  ', 'shimopus'],
      ['@@Alice_VB', 'alice_vb'],
      ['   ', ''],
      ['@@@', ''],
    ])('normalizes %j to %j', (input, expected) => {
      expect(normalizeHandle(input)).toBe(expected);
    });
  });

  describe('normalizeHandles', () => {
    it('normalizes, removes blanks, and deduplicates handles case-insensitively while preserving order', () => {
      expect(normalizeHandles(['@Shimopus', '  ', '@Alice', 'shimopus', 'ALICE', 'bob'])).toEqual([
        'shimopus',
        'alice',
        'bob',
      ]);
    });
  });

  describe('reorderList', () => {
    it('moves an item to a new index without mutating the source array', () => {
      const source = ['VB1', 'VB2', 'VB3'];
      expect(reorderList(source, 0, 1)).toEqual(['VB2', 'VB1', 'VB3']);
      expect(reorderList(source, 2, 0)).toEqual(['VB3', 'VB1', 'VB2']);
      expect(source).toEqual(['VB1', 'VB2', 'VB3']);
    });

    it('returns a shallow copy unchanged when indices are out of bounds or identical', () => {
      const source = ['VB1', 'VB2'];
      expect(reorderList(source, 0, -1)).toEqual(['VB1', 'VB2']);
      expect(reorderList(source, 1, 2)).toEqual(['VB1', 'VB2']);
      expect(reorderList(source, 1, 1)).toEqual(['VB1', 'VB2']);
    });
  });

  describe('resolveV2Settings', () => {
    it('returns seeded defaults when stored settings are null', () => {
      const resolved = resolveV2Settings(null);
      expect(resolved).toEqual({
        savedChats: [
          { id: '-5037930746', label: 'Test chat' },
          { id: '-1002692599988', label: 'Сильный Состав' },
        ],
        activeChatId: '-5037930746',
        defaultHourlyRate: 110,
        courts: ['VB1', 'VB2', 'VB3', 'MS4', 'MS5', 'MS6', 'MS7', 'BBallA', 'BBallB'],
        paymentSummaryTitle: '💰 Summary Payments',
        paymentInstructions: 'Деньги переводим по Zelle: 6692045921',
        organizerHandles: ['shimopus'],
        organizers: [],
        defaultPollQuestion: 'Кто готов закоммититься на зал - голосуем! 🏐',
      });
      // Must return fresh copies so callers cannot mutate DEFAULT_V2_SETTINGS
      resolved.courts.push('EXTRA');
      expect(DEFAULT_V2_SETTINGS.courts).not.toContain('EXTRA');
    });

    it('preserves explicit empty arrays and normalizes organizer handles and activeChatId', () => {
      const resolved = resolveV2Settings({
        savedChats: [{ id: '-1001', label: 'Main' }],
        activeChatId: '-9999',
        defaultHourlyRate: 125,
        courts: [],
        paymentSummaryTitle: 'Custom Title',
        paymentInstructions: 'Pay via Venmo',
        organizerHandles: ['@OrganizerOne', 'organizerone', '  @CoAdmin '],
        defaultPollQuestion: 'Play Friday?',
      });

      expect(resolved.activeChatId).toBe('-1001');
      expect(resolved.courts).toEqual([]);
      expect(resolved.organizerHandles).toEqual(['organizerone', 'coadmin']);
    });

    it('clears activeChatId when savedChats is empty', () => {
      const resolved = resolveV2Settings({
        ...DEFAULT_V2_SETTINGS,
        savedChats: [],
        activeChatId: '-5037930746',
      });

      expect(resolved.activeChatId).toBe('');
    });

    it('sanitizes, deduplicates, and omits empty optional fields on structured organizers while keeping legacy organizerHandles intact', () => {
      const resolved = resolveV2Settings({
        organizerHandles: ['@Shimopus'],
        organizers: [
          {
            playerId: ' tg_101 ',
            name: '  Alex Organizer  ',
            username: ' @@Alex_VB ',
            telegramUserId: 101,
            zelle: '  555-0100  ',
          },
          {
            playerId: 'tg_101',
            name: 'Duplicate Should Be Ignored',
            telegramUserId: 101,
          },
          {
            playerId: 'tg_202',
            name: 'Handleless Org',
            username: '  @@@ ',
            telegramUserId: 202,
            zelle: '   ',
          },
          {
            playerId: 'manual_1',
            name: 'Manual With Synthetic ID',
            telegramUserId: 1_700_000_000_000,
          },
          {
            playerId: '  ',
            name: 'Missing ID',
          },
          {
            playerId: 'manual_2',
            name: '   ',
          },
        ],
      });

      expect(resolved.organizerHandles).toEqual(['shimopus']);
      expect(resolved.organizers).toEqual([
        {
          playerId: 'tg_101',
          name: 'Alex Organizer',
          username: 'Alex_VB',
          telegramUserId: 101,
          zelle: '555-0100',
        },
        {
          playerId: 'tg_202',
          name: 'Handleless Org',
          telegramUserId: 202,
        },
        {
          playerId: 'manual_1',
          name: 'Manual With Synthetic ID',
        },
      ]);

      // Verify optional fields are truly omitted rather than set to undefined
      expect('username' in resolved.organizers![1]).toBe(false);
      expect('zelle' in resolved.organizers![1]).toBe(false);
      expect('telegramUserId' in resolved.organizers![2]).toBe(false);
    });
  });
});
