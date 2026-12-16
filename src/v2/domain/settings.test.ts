import { describe, expect, it } from 'vitest';
import { DEFAULT_V2_SETTINGS, normalizeHandle } from '../constants';
import { normalizeHandles, reorderList, resolveV2Settings } from './settings';

describe('settings domain helpers', () => {
  describe('normalizeHandle', () => {
    it.each([
      ['org_handle', 'org_handle'],
      ['@org_handle', 'org_handle'],
      ['  @org_handle  ', 'org_handle'],
      ['@@Alice_VB', 'alice_vb'],
      ['   ', ''],
      ['@@@', ''],
    ])('normalizes %j to %j', (input, expected) => {
      expect(normalizeHandle(input)).toBe(expected);
    });
  });

  describe('normalizeHandles', () => {
    it('normalizes, removes blanks, and deduplicates handles case-insensitively while preserving order', () => {
      expect(normalizeHandles(['@org_handle', '  ', '@Alice', 'org_handle', 'ALICE', 'bob'])).toEqual([
        'org_handle',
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
          { id: '-1001111111111', label: 'Test chat' },
          { id: '-1002222222222', label: 'Main Group' },
        ],
        activeChatId: '-1001111111111',
        defaultHourlyRate: 110,
        courts: ['VB1', 'VB2', 'VB3', 'MS4', 'MS5', 'MS6', 'MS7', 'BBallA', 'BBallB'],
        paymentSummaryTitle: '💰 Summary Payments',
        paymentInstructions: 'Деньги переводим по Zelle: 5550100000',
        organizerHandles: ['org_handle'],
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
        activeChatId: '-1001111111111',
      });

      expect(resolved.activeChatId).toBe('');
    });
  });
});
