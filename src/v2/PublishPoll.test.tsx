import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { ALLOWLISTED_EMAILS, DEFAULT_V2_SETTINGS, FALLBACK_OPTION_TEXT } from './constants';
import type { AuthUser, LegacyPoll, V2Poll } from './types';
import { V2App } from './V2App';

const ORGANIZER: AuthUser = {
  uid: 'uid-organizer',
  email: ALLOWLISTED_EMAILS[0],
  emailVerified: true,
  displayName: 'Organizer',
};

function createStoppedPollFixture(overrides: Partial<V2Poll> = {}): V2Poll {
  return {
    id: 'poll-stopped-publish',
    messageId: 700,
    chatId: '-1002222222222',
    question: 'Friday Night Volleyball',
    options: [
      { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 90, isFallback: false },
      { text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 120, isFallback: false },
      { text: FALLBACK_OPTION_TEXT, isFallback: true },
    ],
    createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
    stage: 'stopped',
    stoppedAt: Date.UTC(2026, 11, 10, 15, 0, 0),
    archived: false,
    rosterPlayers: {
      tg_1: {
        playerId: 'tg_1',
        telegramUserId: 101,
        name: 'Zoe Organizer',
        username: 'ORG_HANDLE',
        optionIds: [0, 1],
        optionVotedAt: { 0: 1, 1: 1 },
      },
      tg_2: {
        playerId: 'tg_2',
        telegramUserId: 202,
        name: 'Bob <Setter>',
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
      tg_4: {
        playerId: 'tg_4',
        telegramUserId: 404,
        name: 'Fallback Voter',
        username: 'fallback_u',
        optionIds: [2],
        optionVotedAt: { 2: 4 },
      },
    },
    ...overrides,
  };
}

describe('V2App — Live Previews, Guardrails & Idempotent Publish & Finalize (#9)', () => {
  it('updates Lineup & Payment Summary previews live as Rosters, Sessions, Court Prices, and Payment Summary header/instructions change, with app-only Total to collect omitted from Telegram output', async () => {
    const user = userEvent.setup();
    const poll = createStoppedPollFixture();
    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      v2Settings: {
        ...DEFAULT_V2_SETTINGS,
        paymentInstructions: 'Деньги переводим по Zelle: 555-0100',
        organizerHandles: ['org_handle'],
      },
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByTestId('poll-card-poll-stopped-publish'));
    const dialog = await screen.findByRole('dialog', { name: poll.question });

    // Initial live Lineup previews (one per included Session; Fallback Option never gets a Lineup)
    const lineup0 = within(dialog).getByTestId('lineup-preview-0');
    const lineup1 = within(dialog).getByTestId('lineup-preview-1');
    expect(lineup0).toHaveTextContent('Tue 12/15 | 8PM - 10PM | VB1');
    expect(lineup0).toHaveTextContent('1. Zoe Organizer (@ORG_HANDLE)');
    expect(lineup0).toHaveTextContent('2. Bob <Setter>');
    expect(lineup0).toHaveTextContent('3. Alice & Co');
    expect(lineup1).toHaveTextContent('Thu 12/17 | 8PM - 10PM | VB2');
    expect(within(dialog).queryByTestId('lineup-preview-2')).not.toBeInTheDocument();

    // Payment Summary preview: alphabetical, organizer auto-marked ✅, others ❌
    // Shares: VB1 ($90/3 = $30) + VB2 ($120/3 = $40) = $70.00 each -> Total to collect: $210.00
    const summaryBubble = within(dialog).getByTestId('payment-summary-preview');
    expect(summaryBubble).toHaveTextContent('💰 Summary Payments');
    expect(summaryBubble).toHaveTextContent('Деньги переводим по Zelle: 555-0100');
    expect(summaryBubble).toHaveTextContent('Alice & Co: $70.00 ❌');
    expect(summaryBubble).toHaveTextContent('Bob <Setter>: $70.00 ❌');
    expect(summaryBubble).toHaveTextContent('Zoe Organizer (@ORG_HANDLE): $70.00 ✅');
    expect(summaryBubble).not.toHaveTextContent('Total to collect');
    expect(within(dialog).getByTestId('preview-total-to-collect')).toHaveTextContent('$210.00');

    // Alphabetical order check inside Payment Summary preview
    const summaryText = summaryBubble.textContent ?? '';
    expect(summaryText.indexOf('Alice & Co')).toBeLessThan(summaryText.indexOf('Bob <Setter>'));
    expect(summaryText.indexOf('Bob <Setter>')).toBeLessThan(summaryText.indexOf('Zoe Organizer'));

    // Edit Payment Summary header and payment instructions -> preview updates immediately
    const titleInput = within(dialog).getByLabelText(/Payment Summary title/i);
    await user.clear(titleInput);
    await user.type(titleInput, '💰 Friday <Volleyball> & Fun');

    const instructionsInput = within(dialog).getByLabelText(/Payment instructions/i);
    await user.clear(instructionsInput);
    await user.type(instructionsInput, 'Zelle: 999 & memo <VB>');

    expect(summaryBubble).toHaveTextContent('💰 Friday <Volleyball> & Fun');
    expect(summaryBubble).toHaveTextContent('Zelle: 999 & memo <VB>');

    // Exclude Session 1 -> Lineup 1 disappears and totals recalculate immediately ($30 each, $90 total)
    await user.click(
      within(dialog).getByRole('checkbox', {
        name: /Include session Thu 12\/17 \| 8PM - 10PM \| VB2/i,
      }),
    );

    await waitFor(() => {
      expect(within(dialog).queryByTestId('lineup-preview-1')).not.toBeInTheDocument();
      expect(within(dialog).getByTestId('preview-total-to-collect')).toHaveTextContent('$90.00');
      expect(summaryBubble).toHaveTextContent('Alice & Co: $30.00 ❌');
    });

    // Change Session 0 Court Price from 90 -> 100 ($100/3 = $33.33 -> $33.50 each, $100.50 total)
    const priceInput0 = within(dialog).getByLabelText(
      /Court Price for Tue 12\/15 \| 8PM - 10PM \| VB1/i,
    );
    await user.clear(priceInput0);
    await user.type(priceInput0, '100');

    await waitFor(() => {
      expect(within(dialog).getByTestId('preview-total-to-collect')).toHaveTextContent('$100.50');
      expect(summaryBubble).toHaveTextContent('Alice & Co: $33.50 ❌');
    });

    // Publish button uses emerald green styling per spec and sends exact escaped HTML output
    const publishBtn = within(dialog).getByRole('button', { name: /Publish & Finalize/i });
    expect(publishBtn.className).toContain('bg-emerald-600');
    await user.click(publishBtn);

    await waitFor(() => {
      expect(adapters.controls.getSentMessages()).toHaveLength(2);
    });

    const [sentLineup, sentSummary] = adapters.controls.getSentMessages();
    expect(sentLineup.chatId).toBe('-1002222222222');
    expect(sentLineup.text).toBe(
      [
        '<b>Tue 12/15 | 8PM - 10PM | VB1</b>',
        '',
        '1. Zoe Organizer (@ORG_HANDLE)',
        '2. <a href="tg://user?id=202">Bob &lt;Setter&gt;</a>',
        '3. Alice &amp; Co',
        '',
      ].join('\n'),
    );

    expect(sentSummary.chatId).toBe('-1002222222222');
    expect(sentSummary.text).toBe(
      [
        '<b>💰 Friday &lt;Volleyball&gt; &amp; Fun</b>',
        'Zelle: 999 &amp; memo &lt;VB&gt;',
        '',
        'Alice &amp; Co: <b>$33.50</b> ❌',
        '<a href="tg://user?id=202">Bob &lt;Setter&gt;</a>: <b>$33.50</b> ❌',
        'Zoe Organizer (@ORG_HANDLE): <b>$33.50</b> ✅',
        '',
      ].join('\n'),
    );
    expect(sentSummary.text).not.toContain('Total to collect');
    expect(sentSummary.text).not.toContain('100.50');
    expect(sentSummary.text).not.toContain('tg://user?id=manual');
  });

  it('hard-blocks publishing when an included Session has <= 2 selected Players, and allows missing/$0 Court Price with warning footer', async () => {
    const user = userEvent.setup();
    const poll = createStoppedPollFixture({
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 0, isFallback: false },
        { text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 120, isFallback: false },
      ],
      unselectedSessionPlayers: {
        1: ['manual_1'], // Session 1 only has 2 selected Players
      },
    });

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByTestId('poll-card-poll-stopped-publish'));
    const dialog = await screen.findByRole('dialog', { name: poll.question });

    // Publish button must be disabled with inline guardrail guidance
    const publishButton = within(dialog).getByRole('button', { name: /Publish & Finalize/i });
    expect(publishButton).toBeDisabled();
    expect(within(dialog).getByTestId('publish-guardrail-alert')).toHaveTextContent(
      /at least 3 selected Players/i,
    );
    expect(within(dialog).getByTestId('publish-guardrail-alert')).toHaveTextContent(
      'Thu 12/17 | 8PM - 10PM | VB2',
    );

    // Exclude the under-minimum Session -> Session 0 has 3 Players and $0 Court Price, so Publish becomes enabled!
    await user.click(
      within(dialog).getByRole('checkbox', {
        name: /Include session Thu 12\/17 \| 8PM - 10PM \| VB2/i,
      }),
    );

    await waitFor(() => {
      expect(publishButton).toBeEnabled();
    });

    // Payment Summary preview includes missing-price warning footer
    expect(within(dialog).getByTestId('payment-summary-preview')).toHaveTextContent(
      '⚠️ Note: Some sessions had missing price data. Totals might be incomplete.',
    );

    await user.click(publishButton);

    await waitFor(() => {
      expect(adapters.controls.getSentMessages()).toHaveLength(2);
    });

    const [, sentSummary] = adapters.controls.getSentMessages();
    expect(sentSummary.text).toContain(
      '<i>⚠️ Note: Some sessions had missing price data. Totals might be incomplete.</i>',
    );
    expect(sentSummary.text).toContain('Alice &amp; Co: <b>$0.00</b> ❌');
  });

  it('recovers idempotently from a mid-publish Telegram failure without duplicating sent Lineups, transitions to Finalized, and mirrors to Legacy', async () => {
    const user = userEvent.setup();
    const poll = createStoppedPollFixture();
    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    // Fail the 2nd sendMessage call (Session 1 Lineup)
    let sendCallCount = 0;
    const originalSendMessage = adapters.telegram.sendMessage;
    adapters.telegram.sendMessage = async (params) => {
      sendCallCount += 1;
      if (sendCallCount === 2) {
        return {
          ok: false,
          error: {
            code: 'rate_limited',
            message: 'Too Many Requests: retry after 3',
            httpStatus: 429,
            retryAfterSeconds: 3,
          },
        };
      }
      return originalSendMessage(params);
    };

    let latestLegacyPolls: LegacyPoll[] = [];
    const unsubLegacy = adapters.store.subscribeLegacyPolls((list) => {
      latestLegacyPolls = list;
    });

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByTestId('poll-card-poll-stopped-publish'));
    const dialog = await screen.findByRole('dialog', { name: poll.question });

    // First publish attempt: Lineup 0 succeeds & persists, Lineup 1 fails
    await user.click(within(dialog).getByRole('button', { name: /Publish & Finalize/i }));

    await waitFor(() => {
      expect(within(dialog).getByRole('alert')).toHaveTextContent(/Too Many Requests/i);
    });
    expect(adapters.controls.getSentMessages()).toHaveLength(1);
    expect(within(dialog).getByTestId('lineup-preview-0')).toHaveTextContent(/Sent/i);
    expect(within(dialog).getByTestId('publish-partial-status')).toHaveTextContent(
      /1 of 2 Lineups already sent/i,
    );

    // Retry Publish: must skip Lineup 0 and send ONLY Lineup 1 + Payment Summary
    await user.click(within(dialog).getByRole('button', { name: /Retry Publish & Finalize/i }));

    await waitFor(() => {
      expect(adapters.controls.getSentMessages()).toHaveLength(3);
      expect(within(dialog).getByText(/This poll is/i)).toHaveTextContent(/Finalized/i);
    });

    // Verify Publish button is gone (preventing accidental re-publishing)
    expect(
      within(dialog).queryByRole('button', { name: /Publish & Finalize/i }),
    ).not.toBeInTheDocument();

    // Verify zero duplicate Lineups sent
    const allSent = adapters.controls.getSentMessages();
    expect(allSent.filter((m) => m.text.includes('VB1'))).toHaveLength(1);
    expect(allSent.filter((m) => m.text.includes('VB2'))).toHaveLength(1);
    expect(allSent.filter((m) => m.text.includes('Summary Payments'))).toHaveLength(1);

    // Verify Legacy mirror persisted sentLineups + sentSummaries
    await waitFor(() => {
      expect(latestLegacyPolls).toHaveLength(1);
      expect(latestLegacyPolls[0].sentLineups).toHaveLength(2);
      expect(latestLegacyPolls[0].sentSummaries).toHaveLength(1);
      expect(latestLegacyPolls[0].sentSummaries?.[0].chatId).toBe('-1002222222222');
    });

    unsubLegacy();
  });

  it('reorders Roster Players and adds a new manual Player inline, updating Lineup preview order and omitting tg://user links for manual Players', async () => {
    const user = userEvent.setup();
    const poll = createStoppedPollFixture({
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1 <Main & Court>', courtPrice: 100, isFallback: false },
      ],
      rosterPlayers: {
        tg_1: {
          playerId: 'tg_1',
          telegramUserId: 101,
          name: 'Alice',
          username: 'alice',
          optionIds: [0],
          optionVotedAt: { 0: 1 },
        },
        tg_2: {
          playerId: 'tg_2',
          telegramUserId: 202,
          name: 'Bob',
          optionIds: [0],
          optionVotedAt: { 0: 2 },
        },
      },
    });

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByTestId('poll-card-poll-stopped-publish'));
    const dialog = await screen.findByRole('dialog', { name: poll.question });

    // Initially only 2 Players -> Publish blocked
    const publishButton = within(dialog).getByRole('button', { name: /Publish & Finalize/i });
    expect(publishButton).toBeDisabled();

    // Move Bob earlier than Alice -> Lineup preview order updates live
    await user.click(
      within(dialog).getByRole('button', {
        name: /Move Bob earlier in Tue 12\/15 \| 8PM - 10PM \| VB1 <Main & Court>/i,
      }),
    );

    const lineup0 = within(dialog).getByTestId('lineup-preview-0');
    await waitFor(() => {
      const text = lineup0.textContent ?? '';
      expect(text.indexOf('1. Bob')).toBeLessThan(text.indexOf('2. Alice (@alice)'));
    });

    // Add a manual Player without handle inline -> reaches 3 selected Players & unblocks Publish
    await user.click(
      within(dialog).getByRole('button', {
        name: /Add Player to Tue 12\/15 \| 8PM - 10PM \| VB1 <Main & Court>/i,
      }),
    );

    const nameInput = within(dialog).getByPlaceholderText(/Player name/i);
    await user.type(nameInput, 'Dan <Guest> & Friend');
    await user.click(within(dialog).getByRole('button', { name: /Add Manual Player/i }));

    await waitFor(() => {
      expect(lineup0).toHaveTextContent('3. Dan <Guest> & Friend');
      expect(publishButton).toBeEnabled();
    });

    await user.click(publishButton);

    await waitFor(() => {
      expect(adapters.controls.getSentMessages()).toHaveLength(2);
    });

    const [sentLineup, sentSummary] = adapters.controls.getSentMessages();
    expect(sentLineup.text).toBe(
      [
        '<b>Tue 12/15 | 8PM - 10PM | VB1 &lt;Main &amp; Court&gt;</b>',
        '',
        '1. <a href="tg://user?id=202">Bob</a>',
        '2. Alice (@alice)',
        '3. Dan &lt;Guest&gt; &amp; Friend',
        '',
      ].join('\n'),
    );
    expect(sentSummary.text).toContain('Dan &lt;Guest&gt; &amp; Friend: <b>$33.50</b> ❌');
    expect(sentSummary.text).not.toContain('tg://user?id=manual');
  });

  it('auto-populates Payment Summary instructions from the default Collector Zelle & template, switches Collector (with fallback for no-Zelle Organizer), and preserves manual edits on Publish (#14)', async () => {
    const user = userEvent.setup();
    const poll = createStoppedPollFixture({ id: 'poll-collector-14' });
    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      v2Settings: {
        ...DEFAULT_V2_SETTINGS,
        paymentInstructions: 'Fallback static Zelle: 000-0000',
        paymentInstructionsTemplate: 'Деньги переводим по Zelle: {zelle}',
        defaultCollectorPlayerId: 'tg_202',
        organizers: [
          {
            playerId: 'tg_101',
            name: 'Alex Organizer',
            username: 'alex_vb',
            telegramUserId: 101,
            zelle: '555-010-0000',
          },
          {
            playerId: 'tg_202',
            name: 'Anna Collector',
            username: 'anna_vb',
            telegramUserId: 202,
            zelle: 'anna@volleyball.org',
          },
          {
            playerId: 'manual_3',
            name: 'Sam NoZelle',
          },
        ],
      },
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByTestId('poll-card-poll-collector-14'));
    const dialog = await screen.findByRole('dialog', { name: poll.question });

    // Pre-selected to default Collector (Anna Collector) and auto-populated from template
    const collectorSelect = within(dialog).getByLabelText(/collector/i);
    expect(collectorSelect).toHaveValue('tg_202');

    const instructionsInput = within(dialog).getByLabelText(/payment instructions/i);
    expect(instructionsInput).toHaveValue('Деньги переводим по Zelle: anna@volleyball.org');

    const summaryBubble = within(dialog).getByTestId('payment-summary-preview');
    expect(summaryBubble).toHaveTextContent('Деньги переводим по Zelle: anna@volleyball.org');

    // Switch Collector to Alex Organizer -> immediately updates input, live preview, and persists draftPaymentInstructions
    await user.selectOptions(collectorSelect, 'tg_101');
    expect(instructionsInput).toHaveValue('Деньги переводим по Zelle: 555-010-0000');
    expect(summaryBubble).toHaveTextContent('Деньги переводим по Zelle: 555-010-0000');

    await waitFor(async () => {
      const stored = await adapters.store.getV2Poll('poll-collector-14');
      expect(stored?.draftPaymentInstructions).toBe('Деньги переводим по Zelle: 555-010-0000');
    });

    // Switch Collector to Sam NoZelle -> gracefully falls back to static settings.paymentInstructions
    await user.selectOptions(collectorSelect, 'manual_3');
    expect(instructionsInput).toHaveValue('Fallback static Zelle: 000-0000');
    expect(summaryBubble).toHaveTextContent('Fallback static Zelle: 000-0000');

    // Switch back to Alex Organizer, then apply a manual inline tweak
    await user.selectOptions(collectorSelect, 'tg_101');
    expect(instructionsInput).toHaveValue('Деньги переводим по Zelle: 555-010-0000');

    await user.clear(instructionsInput);
    await user.type(instructionsInput, 'Zelle 555-010-0000 — add Friday memo');
    await user.tab();

    await waitFor(async () => {
      const stored = await adapters.store.getV2Poll('poll-collector-14');
      expect(stored?.draftPaymentInstructions).toBe('Zelle 555-010-0000 — add Friday memo');
    });
    expect(summaryBubble).toHaveTextContent('Zelle 555-010-0000 — add Friday memo');

    // Perform an unrelated roster edit to ensure manual instructions are never clobbered
    await user.click(
      within(dialog).getByRole('checkbox', {
        name: /Include session Thu 12\/17 \| 8PM - 10PM \| VB2/i,
      }),
    );
    expect(instructionsInput).toHaveValue('Zelle 555-010-0000 — add Friday memo');

    // Publish & Finalize -> custom edited text is sent verbatim to Telegram
    await user.click(within(dialog).getByRole('button', { name: /Publish & Finalize/i }));

    await waitFor(() => {
      expect(adapters.controls.getSentMessages()).toHaveLength(2);
    });
    const sentSummary = adapters.controls.getSentMessages()[1];
    expect(sentSummary.text).toContain('Zelle 555-010-0000 — add Friday memo');
    expect(sentSummary.text).not.toContain('anna@volleyball.org');
  });

  it('defaults Collector to the first Organizer with Zelle when no default is set, and omits Collector selector for legacy settings without Zelle (#14)', async () => {
    const user = userEvent.setup();
    const pollWithZelle = createStoppedPollFixture({ id: 'poll-first-zelle' });
    const adaptersWithZelle = createInMemoryAdapters({
      user: ORGANIZER,
      v2Settings: {
        ...DEFAULT_V2_SETTINGS,
        paymentInstructions: 'Fallback Zelle',
        organizers: [
          { playerId: 'manual_no_zelle', name: 'No Zelle Org' },
          { playerId: 'tg_first_zelle', name: 'First Zelle Org', zelle: '555-0199' },
        ],
      },
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [pollWithZelle],
    });

    const { unmount } = render(<V2App adapters={adaptersWithZelle} />);
    await user.click(await screen.findByTestId('poll-card-poll-first-zelle'));
    const dialog1 = await screen.findByRole('dialog', { name: pollWithZelle.question });

    expect(within(dialog1).getByLabelText(/collector/i)).toHaveValue('tg_first_zelle');
    expect(within(dialog1).getByLabelText(/payment instructions/i)).toHaveValue(
      'Деньги переводим по Zelle: 555-0199',
    );
    unmount();

    // Legacy v2Settings/app document without paymentInstructionsTemplate, organizers, or defaultCollectorPlayerId
    const pollLegacy = createStoppedPollFixture({ id: 'poll-legacy-settings' });
    const adaptersLegacy = createInMemoryAdapters({
      user: ORGANIZER,
      v2Settings: {
        savedChats: [{ id: '-1002222222222', label: 'Main' }],
        activeChatId: '-1002222222222',
        defaultHourlyRate: 110,
        courts: ['VB1'],
        paymentSummaryTitle: '💰 Summary Payments',
        paymentInstructions: 'Деньги переводим по Zelle: 555-0100',
        organizerHandles: ['org_handle'],
        defaultPollQuestion: 'Play?',
      },
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [pollLegacy],
    });

    render(<V2App adapters={adaptersLegacy} />);
    await user.click(await screen.findByTestId('poll-card-poll-legacy-settings'));
    const dialog2 = await screen.findByRole('dialog', { name: pollLegacy.question });

    expect(within(dialog2).queryByLabelText(/collector/i)).not.toBeInTheDocument();
    expect(within(dialog2).getByLabelText(/payment instructions/i)).toHaveValue(
      'Деньги переводим по Zelle: 555-0100',
    );
    expect(within(dialog2).getByTestId('payment-summary-preview')).toHaveTextContent(
      'Деньги переводим по Zelle: 555-0100',
    );
  });
});
