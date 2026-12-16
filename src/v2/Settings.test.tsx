import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import type { V2AppSettings } from './types';
import { V2App } from './V2App';

const ALLOWLISTED_USER = {
  uid: 'uid-admin',
  email: 'shimopus@gmail.com',
  emailVerified: true,
  displayName: 'Organizer',
};

function readCurrentV2Settings(
  adapters: ReturnType<typeof createInMemoryAdapters>,
): V2AppSettings | null {
  let latest: V2AppSettings | null = null;
  const unsub = adapters.store.subscribeV2Settings((value) => {
    latest = value;
  });
  unsub();
  return latest;
}

describe('V2App — Configurable Settings & Shared Bot Connection', () => {
  it('displays exact seeded defaults and existing shared Bot Token when v2Settings/app is absent', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: null,
      telegramSettings: {
        tgBotToken: '123456:existing-shared-token',
        tgChatId: '-1001111111111',
        lastUpdateId: 42,
      },
    });

    render(<V2App adapters={adapters} />);

    await user.click(screen.getByRole('button', { name: /settings/i }));

    const dialog = screen.getByRole('dialog', { name: /settings/i });

    expect(within(dialog).getByLabelText(/telegram bot token/i)).toHaveValue(
      '123456:existing-shared-token',
    );

    // Two seeded target group chats, first selected active
    expect(within(dialog).getByLabelText(/chat label for -1001111111111/i)).toHaveValue('Test chat');
    expect(within(dialog).getByLabelText(/chat label for -1002222222222/i)).toHaveValue(
      'Main Group',
    );
    expect(
      within(dialog).getByRole('radio', { name: /select test chat as active chat/i }),
    ).toBeChecked();
    expect(
      within(dialog).getByRole('radio', { name: /select сильный состав as active chat/i }),
    ).not.toBeChecked();

    // Default hourly rate
    expect(within(dialog).getByLabelText(/default hourly rate/i)).toHaveValue(110);

    // 9 seeded courts in order
    const courtsList = within(dialog).getByRole('list', { name: /court list/i });
    const courtItems = within(courtsList)
      .getAllByRole('listitem')
      .map((item) => item.getAttribute('data-court'));
    expect(courtItems).toEqual([
      'VB1',
      'VB2',
      'VB3',
      'MS4',
      'MS5',
      'MS6',
      'MS7',
      'BBallA',
      'BBallB',
    ]);

    // Payment Summary defaults
    expect(within(dialog).getByLabelText(/payment summary title/i)).toHaveValue(
      '💰 Summary Payments',
    );
    expect(within(dialog).getByLabelText(/payment instructions/i)).toHaveValue(
      'Деньги переводим по Zelle: 5550100000',
    );

    // Organizer handle seeded
    expect(within(dialog).getByText('@org_handle')).toBeInTheDocument();

    // Default poll question
    expect(within(dialog).getByLabelText(/default poll question/i)).toHaveValue(
      'Кто готов закоммититься на зал - голосуем! 🏐',
    );

    // Closing without saving keeps v2Settings/app absent
    await user.click(within(dialog).getByRole('button', { name: /cancel/i }));
    expect(screen.queryByRole('dialog', { name: /settings/i })).not.toBeInTheDocument();
    expect(readCurrentV2Settings(adapters)).toBeNull();
  });

  it('adds, renames, removes, and selects active Saved Target Group Chats and persists to v2Settings/app', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: null,
      telegramSettings: { tgBotToken: '111:tok', lastUpdateId: 5 },
    });

    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const dialog = screen.getByRole('dialog', { name: /settings/i });

    // Reject duplicate chat ID with inline error
    await user.type(within(dialog).getByLabelText(/new chat label/i), 'Dup');
    await user.type(within(dialog).getByLabelText(/new chat id/i), '-1001111111111');
    await user.click(within(dialog).getByRole('button', { name: /add chat/i }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/already/i);

    // Add a new saved chat
    await user.clear(within(dialog).getByLabelText(/new chat label/i));
    await user.clear(within(dialog).getByLabelText(/new chat id/i));
    await user.type(within(dialog).getByLabelText(/new chat label/i), 'Friday League');
    await user.type(within(dialog).getByLabelText(/new chat id/i), '-100999888777');
    await user.click(within(dialog).getByRole('button', { name: /add chat/i }));

    // Rename the second seeded chat
    const mainChatLabelInput = within(dialog).getByLabelText(/chat label for -1002222222222/i);
    await user.clear(mainChatLabelInput);
    await user.type(mainChatLabelInput, 'Main Volleyball');

    // Remove the currently active chat (-1001111111111) — active should auto-fallback to first remaining
    await user.click(within(dialog).getByRole('button', { name: /remove chat test chat/i }));
    expect(
      within(dialog).getByRole('radio', { name: /select main volleyball as active chat/i }),
    ).toBeChecked();

    // Select Friday League as active default chat
    await user.click(
      within(dialog).getByRole('radio', { name: /select friday league as active chat/i }),
    );
    expect(
      within(dialog).getByRole('radio', { name: /select friday league as active chat/i }),
    ).toBeChecked();

    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));
    expect(screen.queryByRole('dialog', { name: /settings/i })).not.toBeInTheDocument();

    const saved = readCurrentV2Settings(adapters);
    expect(saved?.savedChats).toEqual([
      { id: '-1002222222222', label: 'Main Volleyball' },
      { id: '-100999888777', label: 'Friday League' },
    ]);
    expect(saved?.activeChatId).toBe('-100999888777');
  });

  it('edits Court List (add, remove, reorder) and Default Hourly Rate and persists them', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: null,
      telegramSettings: { tgBotToken: '111:tok', lastUpdateId: 0 },
    });

    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const dialog = screen.getByRole('dialog', { name: /settings/i });

    // Update Default Hourly Rate
    const rateInput = within(dialog).getByLabelText(/default hourly rate/i);
    await user.clear(rateInput);
    await user.type(rateInput, '135.5');

    // Reject duplicate court (case-insensitive)
    await user.type(within(dialog).getByLabelText(/new court name/i), 'vb1');
    await user.click(within(dialog).getByRole('button', { name: /add court/i }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/already/i);

    // Add new court
    await user.clear(within(dialog).getByLabelText(/new court name/i));
    await user.type(within(dialog).getByLabelText(/new court name/i), 'VB4');
    await user.click(within(dialog).getByRole('button', { name: /add court/i }));

    // Remove BBallB
    await user.click(within(dialog).getByRole('button', { name: /remove court bballb/i }));

    // Reorder: move VB2 up (now first), then move VB1 down (now third, after VB3)
    await user.click(within(dialog).getByRole('button', { name: /move vb2 up/i }));
    await user.click(within(dialog).getByRole('button', { name: /move vb1 down/i }));

    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));

    const saved = readCurrentV2Settings(adapters);
    expect(saved?.defaultHourlyRate).toBe(135.5);
    expect(saved?.courts).toEqual([
      'VB2',
      'VB3',
      'VB1',
      'MS4',
      'MS5',
      'MS6',
      'MS7',
      'BBallA',
      'VB4',
    ]);
  });

  it('edits Payment Summary defaults, Organizer Handles (normalizing @ and case), Poll Question, and syncs Bot Token to shared settings/telegram', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: null,
      telegramSettings: {
        tgBotToken: '111:old-token',
        tgChatId: '-1002222222222',
        lastUpdateId: 777,
      },
    });

    const { unmount } = render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const dialog = screen.getByRole('dialog', { name: /settings/i });

    // Toggle bot token visibility and update token
    const tokenInput = within(dialog).getByLabelText(/telegram bot token/i);
    expect(tokenInput).toHaveAttribute('type', 'password');
    await user.click(within(dialog).getByRole('button', { name: /show bot token/i }));
    expect(tokenInput).toHaveAttribute('type', 'text');
    await user.clear(tokenInput);
    await user.type(tokenInput, '  987654:new-shared-token  ');

    // Edit Payment Summary title and instructions
    const titleInput = within(dialog).getByLabelText(/payment summary title/i);
    await user.clear(titleInput);
    await user.type(titleInput, '🏐 Weekly Court Split');

    const instructionsInput = within(dialog).getByLabelText(/payment instructions/i);
    await user.clear(instructionsInput);
    await user.type(instructionsInput, 'Send via Zelle 555-0100');

    // Organizer Handles: duplicate (different case + @) is rejected
    const handleInput = within(dialog).getByLabelText(/new organizer handle/i);
    await user.type(handleInput, '  @org_handle ');
    await user.click(within(dialog).getByRole('button', { name: /add handle/i }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/already/i);

    // Add normalized handles with and without leading @, and remove shimopus
    await user.clear(handleInput);
    await user.type(handleInput, '@CoAdmin_VB');
    await user.click(within(dialog).getByRole('button', { name: /add handle/i }));

    await user.type(handleInput, 'Anna_O');
    await user.click(within(dialog).getByRole('button', { name: /add handle/i }));

    await user.click(within(dialog).getByRole('button', { name: /remove organizer handle shimopus/i }));

    // Edit Default Poll Question
    const questionInput = within(dialog).getByLabelText(/default poll question/i);
    await user.clear(questionInput);
    await user.type(questionInput, 'Who is in for Thursday volleyball?');

    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));

    // Verify v2Settings/app persistence
    const saved = readCurrentV2Settings(adapters);
    expect(saved).toEqual({
      savedChats: [
        { id: '-1001111111111', label: 'Test chat' },
        { id: '-1002222222222', label: 'Main Group' },
      ],
      activeChatId: '-1001111111111',
      defaultHourlyRate: 110,
      courts: ['VB1', 'VB2', 'VB3', 'MS4', 'MS5', 'MS6', 'MS7', 'BBallA', 'BBallB'],
      paymentSummaryTitle: '🏐 Weekly Court Split',
      paymentInstructions: 'Send via Zelle 555-0100',
      organizerHandles: ['coadmin_vb', 'anna_o'],
      defaultPollQuestion: 'Who is in for Thursday volleyball?',
    });

    // Verify shared settings/telegram updated Bot Token while preserving lastUpdateId & tgChatId
    const sharedTelegram = await adapters.store.getTelegramSettings();
    expect(sharedTelegram).toEqual({
      tgBotToken: '987654:new-shared-token',
      tgChatId: '-1002222222222',
      defaultHourlyPrice: undefined,
      lastUpdateId: 777,
    });

    // Remount V2App to verify everything reloads cleanly from the store
    unmount();
    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const reopened = screen.getByRole('dialog', { name: /settings/i });

    expect(within(reopened).getByLabelText(/telegram bot token/i)).toHaveValue(
      '987654:new-shared-token',
    );
    expect(within(reopened).getByLabelText(/payment summary title/i)).toHaveValue(
      '🏐 Weekly Court Split',
    );
    expect(within(reopened).getByLabelText(/payment instructions/i)).toHaveValue(
      'Send via Zelle 555-0100',
    );
    expect(within(reopened).getByText('@coadmin_vb')).toBeInTheDocument();
    expect(within(reopened).getByText('@anna_o')).toBeInTheDocument();
    expect(within(reopened).queryByText('@org_handle')).not.toBeInTheDocument();
    expect(within(reopened).getByLabelText(/default poll question/i)).toHaveValue(
      'Who is in for Thursday volleyball?',
    );
  });

  it('validates negative hourly rate inline and surfaces save failures without closing the modal', async () => {
    const user = userEvent.setup();
    const baseAdapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: null,
      telegramSettings: { tgBotToken: '111:tok', lastUpdateId: 0 },
    });

    let failOnce = true;
    const adapters = {
      ...baseAdapters,
      store: {
        ...baseAdapters.store,
        async saveV2Settings(settings: V2AppSettings) {
          if (failOnce) {
            failOnce = false;
            throw new Error('Firestore permission denied');
          }
          await baseAdapters.store.saveV2Settings(settings);
        },
      },
    };

    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const dialog = screen.getByRole('dialog', { name: /settings/i });

    const rateInput = within(dialog).getByLabelText(/default hourly rate/i);
    await user.clear(rateInput);
    await user.type(rateInput, '-25');
    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));

    expect(within(dialog).getByRole('alert')).toHaveTextContent(/non-negative/i);
    expect(screen.getByRole('dialog', { name: /settings/i })).toBeInTheDocument();
    expect(readCurrentV2Settings(baseAdapters)).toBeNull();

    // Fix hourly rate, trigger simulated store failure -> inline alert, modal remains open
    await user.clear(rateInput);
    await user.type(rateInput, '120');
    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));

    expect(within(dialog).getByRole('alert')).toHaveTextContent(/firestore permission denied/i);
    expect(screen.getByRole('dialog', { name: /settings/i })).toBeInTheDocument();

    // Retry save -> succeeds and closes modal
    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));
    expect(screen.queryByRole('dialog', { name: /settings/i })).not.toBeInTheDocument();
    expect(readCurrentV2Settings(baseAdapters)?.defaultHourlyRate).toBe(120);
  });
});
