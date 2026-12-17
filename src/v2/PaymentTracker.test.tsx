import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { ALLOWLISTED_EMAILS, FALLBACK_OPTION_TEXT } from './constants';
import { formatPaymentSummaryHtml } from './domain/telegramFormatter';
import type { AuthUser, Player, V2Poll } from './types';
import { V2App } from './V2App';

const ORGANIZER: AuthUser = {
  uid: 'uid-organizer',
  email: ALLOWLISTED_EMAILS[0],
  emailVerified: true,
  displayName: 'Organizer',
};

async function createSeededFinalizedWorkspace(options?: {
  extraDirectoryPlayers?: Player[];
  pollOverrides?: Partial<V2Poll>;
}) {
  const initialRows = [
    {
      id: 'tg_101',
      playerId: 'tg_101',
      telegramUserId: 101,
      name: 'Alice <Ace>',
      username: 'alice',
      amount: 25,
      paid: false,
    },
    {
      id: 'tg_202',
      playerId: 'tg_202',
      telegramUserId: 202,
      name: 'Bob & Co',
      amount: 30,
      paid: false,
    },
    {
      id: 'tg_303',
      playerId: 'tg_303',
      telegramUserId: 303,
      name: 'Zoe Organizer',
      username: 'org_handle',
      amount: 25,
      paid: true,
    },
  ];

  const title = '💰 Summary Payments';
  const instructions = 'Деньги переводим по Zelle: 555-0100';
  const renderedText = formatPaymentSummaryHtml({
    title,
    instructions,
    rows: initialRows,
    hasMissingPriceWarning: false,
  });

  const directoryPlayers: Player[] = [
    {
      id: 'tg_101',
      telegramUserId: 101,
      name: 'Alice <Ace>',
      username: 'alice',
      createdAt: 100,
      updatedAt: 100,
    },
    {
      id: 'tg_202',
      telegramUserId: 202,
      name: 'Bob & Co',
      createdAt: 100,
      updatedAt: 100,
    },
    {
      id: 'tg_303',
      telegramUserId: 303,
      name: 'Zoe Organizer',
      username: 'org_handle',
      createdAt: 100,
      updatedAt: 100,
    },
    {
      id: 'tg_404',
      telegramUserId: 404,
      name: 'Diana Directory',
      username: 'diana_v',
      createdAt: 100,
      updatedAt: 100,
    },
    ...(options?.extraDirectoryPlayers ?? []),
  ];

  const adapters = createInMemoryAdapters({
    user: ORGANIZER,
    telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
    v2Players: directoryPlayers,
  });

  const sentSummary = await adapters.telegram.sendMessage({
    botToken: 'bot-token',
    chatId: '-1002222222222',
    text: renderedText,
    parseMode: 'HTML',
  });
  if (!sentSummary.ok) {
    throw new Error('Failed to seed initial Payment Summary message');
  }

  const poll: V2Poll = {
    id: 'poll-finalized-e2e',
    messageId: 777,
    chatId: '-1002222222222',
    question: 'Friday Night Volleyball',
    options: [
      { text: 'Fri 12/18 | 8PM - 10PM | VB1', courtPrice: 80, isFallback: false },
      { text: FALLBACK_OPTION_TEXT, isFallback: true },
    ],
    createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
    stage: 'finalized',
    stoppedAt: Date.UTC(2026, 11, 10, 15, 0, 0),
    finalizedAt: Date.UTC(2026, 11, 10, 16, 0, 0),
    archived: false,
    rosterPlayers: {
      tg_101: {
        playerId: 'tg_101',
        telegramUserId: 101,
        name: 'Alice <Ace>',
        username: 'alice',
        optionIds: [0],
        optionVotedAt: { 0: 1 },
      },
      tg_202: {
        playerId: 'tg_202',
        telegramUserId: 202,
        name: 'Bob & Co',
        optionIds: [0],
        optionVotedAt: { 0: 2 },
      },
      tg_303: {
        playerId: 'tg_303',
        telegramUserId: 303,
        name: 'Zoe Organizer',
        username: 'org_handle',
        optionIds: [0],
        optionVotedAt: { 0: 3 },
      },
      tg_999: {
        playerId: 'tg_999',
        telegramUserId: 999,
        name: 'Fallback Voter',
        optionIds: [1],
        optionVotedAt: { 1: 4 },
      },
    },
    publishedLineups: [
      {
        optionIndex: 0,
        messageId: 999,
        chatId: '-1002222222222',
        text: '<b>Fri 12/18 | 8PM - 10PM | VB1</b>\n\n1. Alice &lt;Ace&gt; (@alice)\n',
        sentAt: Date.UTC(2026, 11, 10, 16, 0, 0),
      },
    ],
    paymentSummary: {
      messageId: sentSummary.data.messageId,
      chatId: sentSummary.data.chatId,
      title,
      instructions,
      rows: initialRows,
      hasMissingPriceWarning: false,
      renderedText,
      sentAt: Date.UTC(2026, 11, 10, 16, 0, 0),
      updatedAt: Date.UTC(2026, 11, 10, 16, 0, 0),
    },
    ...(options?.pollOverrides ?? {}),
  };

  await adapters.store.saveV2Poll(poll);
  return { adapters, poll, summaryMessageId: sentSummary.data.messageId };
}

describe('V2App — Live Payment Tracker (#10)', () => {
  it('prioritizes Payment Tracker on Finalized polls with live app-only Total to collect, collapsible original poll results, and immediate Paid/Unpaid toggle sync', async () => {
    const user = userEvent.setup();
    const { adapters, poll, summaryMessageId } = await createSeededFinalizedWorkspace();

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByTestId('poll-card-poll-finalized-e2e'));
    const dialog = await screen.findByRole('dialog', { name: poll.question });

    // Payment Tracker is front and center
    expect(within(dialog).getByTestId('payment-tracker-view')).toBeInTheDocument();
    expect(within(dialog).getByTestId('payment-tracker-total')).toHaveTextContent('$80.00');

    // Original poll breakdown is collapsed by default and accessible on demand
    const originalToggle = within(dialog).getByRole('button', {
      name: /Original Poll Results/i,
    });
    expect(originalToggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(dialog).queryByTestId('finalized-session-0')).not.toBeInTheDocument();

    await user.click(originalToggle);
    expect(originalToggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(dialog).getByTestId('finalized-session-0')).toHaveTextContent(
      'Fri 12/18 | 8PM - 10PM | VB1',
    );
    expect(within(dialog).getByTestId('fallback-option-context')).toHaveTextContent(
      'Fallback Voter',
    );

    // Toggle Alice Paid -> updates UI & calls Telegram editMessageText immediately with escaped HTML
    const aliceToggle = within(dialog).getByTestId('payment-row-toggle-tg_101');
    expect(aliceToggle).toHaveAttribute('aria-pressed', 'false');

    await user.click(aliceToggle);

    await waitFor(() => {
      expect(aliceToggle).toHaveAttribute('aria-pressed', 'true');
      expect(adapters.controls.getSentMessages()[0].editCount).toBe(1);
    });

    const [summaryMsg] = adapters.controls.getSentMessages();
    expect(summaryMsg.messageId).toBe(summaryMessageId);
    expect(summaryMsg.chatId).toBe('-1002222222222');
    expect(summaryMsg.text).toContain('Alice &lt;Ace&gt; (@alice): <b>$25.00</b> ✅');
    expect(summaryMsg.text).toContain('<a href="tg://user?id=202">Bob &amp; Co</a>: <b>$30.00</b> ❌');
    expect(summaryMsg.text).toContain('Zoe Organizer (@org_handle): <b>$25.00</b> ✅');
    expect(summaryMsg.text).not.toContain('Total to collect');
    expect(summaryMsg.text).not.toContain('$80.00');
  });

  it('commits inline Header, name, handle, and amount edits on blur/Enter, skips Telegram when unchanged, preserves identity on rename, and never mutates v2Players or other rows', async () => {
    const user = userEvent.setup();
    const { adapters, poll } = await createSeededFinalizedWorkspace();

    let editCallCount = 0;
    const originalEdit = adapters.telegram.editMessageText;
    adapters.telegram.editMessageText = async (params) => {
      editCallCount += 1;
      return originalEdit(params);
    };

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByTestId('poll-card-poll-finalized-e2e'));
    const dialog = await screen.findByRole('dialog', { name: poll.question });

    // 1. Focus & blur unchanged title and row inputs -> MUST skip Telegram API calls
    const titleInput = within(dialog).getByLabelText(/Payment Summary title/i);
    await user.click(titleInput);
    await user.tab();
    const aliceNameInput = within(dialog).getByTestId('payment-row-name-tg_101');
    await user.click(aliceNameInput);
    await user.tab();
    const aliceHandleInput = within(dialog).getByTestId('payment-row-handle-tg_101');
    await user.click(aliceHandleInput);
    await user.tab();
    const aliceAmountInput = within(dialog).getByTestId('payment-row-amount-tg_101');
    await user.click(aliceAmountInput);
    await user.tab();

    expect(editCallCount).toBe(0);

    // 2. Typing in title does NOT call Telegram until Enter; pressing Enter commits ONCE
    await user.clear(titleInput);
    await user.type(titleInput, '💰 Friday <Updated> & Co');
    expect(editCallCount).toBe(0);

    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(editCallCount).toBe(1);
    });
    expect(adapters.controls.getSentMessages()[0].text).toContain(
      '<b>💰 Friday &lt;Updated&gt; &amp; Co</b>',
    );

    // 3. Edit Payment instructions and commit on blur
    const instructionsInput = within(dialog).getByLabelText(/Payment instructions/i);
    await user.clear(instructionsInput);
    await user.type(instructionsInput, 'Zelle: 111-2222 <memo>');
    expect(editCallCount).toBe(1);
    await user.tab();
    await waitFor(() => {
      expect(editCallCount).toBe(2);
    });
    expect(adapters.controls.getSentMessages()[0].text).toContain(
      'Zelle: 111-2222 &lt;memo&gt;',
    );

    // 4. Rename Alice on Enter -> preserves existing @alice handle AND telegramUserId: 101
    await user.clear(aliceNameInput);
    await user.type(aliceNameInput, 'Alicia <Star>');
    expect(editCallCount).toBe(2);
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(editCallCount).toBe(3);
    });
    expect(adapters.controls.getSentMessages()[0].text).toContain(
      'Alicia &lt;Star&gt; (@alice): <b>$25.00</b> ❌',
    );

    // 5. Clear Alice's handle on blur -> preserves telegramUserId so Telegram renders tg://user?id=101 link
    await user.clear(aliceHandleInput);
    await user.tab();
    await waitFor(() => {
      expect(editCallCount).toBe(4);
    });
    expect(adapters.controls.getSentMessages()[0].text).toContain(
      '<a href="tg://user?id=101">Alicia &lt;Star&gt;</a>: <b>$25.00</b> ❌',
    );

    // 6. Edit Alice's dollar amount from 25 -> 40 on Enter -> updates Total to collect ($80 -> $95)
    //    without altering Bob ($30) or Zoe ($25), and Total to collect stays app-only
    await user.clear(aliceAmountInput);
    await user.type(aliceAmountInput, '40');
    expect(editCallCount).toBe(4);
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(editCallCount).toBe(5);
      expect(within(dialog).getByTestId('payment-tracker-total')).toHaveTextContent('$95.00');
    });

    const latestMessage = adapters.controls.getSentMessages()[0].text;
    expect(latestMessage).toContain('<a href="tg://user?id=101">Alicia &lt;Star&gt;</a>: <b>$40.00</b> ❌');
    expect(latestMessage).toContain('<a href="tg://user?id=202">Bob &amp; Co</a>: <b>$30.00</b> ❌');
    expect(latestMessage).toContain('Zoe Organizer (@org_handle): <b>$25.00</b> ✅');
    expect(latestMessage).not.toContain('Total to collect');
    expect(latestMessage).not.toContain('$95.00');

    // 7. Strict directory isolation: v2Players MUST remain completely untouched!
    let latestPlayers: Player[] = [];
    const unsubPlayers = adapters.store.subscribeV2Players((list) => {
      latestPlayers = list;
    });
    unsubPlayers();

    const storedAlice = latestPlayers.find((p) => p.id === 'tg_101');
    expect(storedAlice).toMatchObject({
      name: 'Alice <Ace>',
      username: 'alice',
      telegramUserId: 101,
    });
  });

  it('adds Players from the Central Player Directory or manually and removes rows after ConfirmModal confirmation with escaped HTML and no split recalculation', async () => {
    const user = userEvent.setup();
    const { adapters, poll } = await createSeededFinalizedWorkspace();

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByTestId('poll-card-poll-finalized-e2e'));
    const dialog = await screen.findByRole('dialog', { name: poll.question });

    // 1. Add Diana from Central Player Directory with initial amount $20
    await user.click(within(dialog).getByRole('button', { name: /Add Player/i }));
    const initialAmountInput = within(dialog).getByLabelText(/Initial amount for added Player/i);
    await user.clear(initialAmountInput);
    await user.type(initialAmountInput, '20');

    await user.click(within(dialog).getByRole('button', { name: /Diana Directory/i }));

    await waitFor(() => {
      expect(within(dialog).getByTestId('payment-row-tg_404')).toBeInTheDocument();
      expect(within(dialog).getByTestId('payment-tracker-total')).toHaveTextContent('$100.00');
      expect(adapters.controls.getSentMessages()[0].editCount).toBe(1);
    });
    expect(adapters.controls.getSentMessages()[0].text).toContain(
      'Diana Directory (@diana_v): <b>$20.00</b> ❌',
    );
    // Existing rows unchanged
    expect(adapters.controls.getSentMessages()[0].text).toContain('Alice &lt;Ace&gt; (@alice): <b>$25.00</b> ❌');
    expect(adapters.controls.getSentMessages()[0].text).toContain('<a href="tg://user?id=202">Bob &amp; Co</a>: <b>$30.00</b> ❌');

    // 2. Add a brand new manual Player inline (saved to v2Players for reuse, no tg://user link)
    await user.click(within(dialog).getByRole('button', { name: /Add Player/i }));
    const addAmountInput2 = within(dialog).getByLabelText(/Initial amount for added Player/i);
    await user.clear(addAmountInput2);
    await user.type(addAmountInput2, '15.5');

    await user.type(within(dialog).getByLabelText(/Manual Player name/i), 'Evan <Guest>');
    await user.click(
      within(within(dialog).getByTestId('player-picker')).getByRole('button', {
        name: /^Add Player$/i,
      }),
    );

    await waitFor(() => {
      expect(within(dialog).getByTestId('payment-tracker-total')).toHaveTextContent('$115.50');
      expect(adapters.controls.getSentMessages()[0].editCount).toBe(2);
    });
    expect(adapters.controls.getSentMessages()[0].text).toContain(
      'Evan &lt;Guest&gt;: <b>$15.50</b> ❌',
    );
    expect(adapters.controls.getSentMessages()[0].text).not.toContain('tg://user?id=manual');

    // Verify new manual Player was saved to Central Player Directory for reuse
    let directoryPlayers: Player[] = [];
    const unsub = adapters.store.subscribeV2Players((list) => {
      directoryPlayers = list;
    });
    unsub();
    expect(directoryPlayers.some((p) => p.name === 'Evan <Guest>')).toBe(true);

    // 3. Remove Bob -> requires ConfirmModal confirmation before modifying Telegram, then leaves remaining rows' amounts unchanged ($115.50 - $30 = $85.50)
    await user.click(within(dialog).getByTestId('payment-row-remove-tg_202'));

    const confirmDialog = await screen.findByRole('dialog', {
      name: /Remove Player from Payment Summary\?/i,
    });
    expect(within(dialog).getByTestId('payment-row-tg_202')).toBeInTheDocument();
    expect(adapters.controls.getSentMessages()[0].editCount).toBe(2);

    await user.click(within(confirmDialog).getByRole('button', { name: /^Remove Player$/i }));

    await waitFor(() => {
      expect(within(dialog).queryByTestId('payment-row-tg_202')).not.toBeInTheDocument();
      expect(within(dialog).getByTestId('payment-tracker-total')).toHaveTextContent('$85.50');
      expect(adapters.controls.getSentMessages()[0].editCount).toBe(3);
    });
    expect(adapters.controls.getSentMessages()[0].text).not.toContain('Bob &amp; Co');
    expect(adapters.controls.getSentMessages()[0].text).toContain('Alice &lt;Ace&gt; (@alice): <b>$25.00</b> ❌');
    expect(adapters.controls.getSentMessages()[0].text).toContain('Diana Directory (@diana_v): <b>$20.00</b> ❌');
  });

  it('merges concurrent Paid/Unpaid toggles from two open organizer views safely via transactions without overwriting each other', async () => {
    const userA = userEvent.setup();
    const userB = userEvent.setup();
    const { adapters, poll } = await createSeededFinalizedWorkspace();

    // Mount two organizer views backed by the same shared store + Telegram adapters
    const viewA = render(<V2App adapters={adapters} />);
    const viewB = render(<V2App adapters={adapters} />);

    await userA.click(await within(viewA.container).findByTestId('poll-card-poll-finalized-e2e'));
    await userB.click(await within(viewB.container).findByTestId('poll-card-poll-finalized-e2e'));

    const dialogA = await within(viewA.container).findByRole('dialog', { name: poll.question });
    const dialogB = await within(viewB.container).findByRole('dialog', { name: poll.question });

    const aliceToggleInA = within(dialogA).getByTestId('payment-row-toggle-tg_101');
    const bobToggleInB = within(dialogB).getByTestId('payment-row-toggle-tg_202');

    // Trigger both toggles concurrently before awaiting either
    await Promise.all([userA.click(aliceToggleInA), userB.click(bobToggleInB)]);

    await waitFor(() => {
      expect(within(dialogA).getByTestId('payment-row-toggle-tg_101')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(within(dialogA).getByTestId('payment-row-toggle-tg_202')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(within(dialogB).getByTestId('payment-row-toggle-tg_101')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(within(dialogB).getByTestId('payment-row-toggle-tg_202')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });

    // Final Telegram message has BOTH Alice and Bob marked Paid
    const [summaryMsg] = adapters.controls.getSentMessages();
    expect(summaryMsg.text).toContain('Alice &lt;Ace&gt; (@alice): <b>$25.00</b> ✅');
    expect(summaryMsg.text).toContain('<a href="tg://user?id=202">Bob &amp; Co</a>: <b>$30.00</b> ✅');
  });

  it('surfaces inline Telegram edit errors and recovers from deleted Payment Summary messages via Re-send Payment Summary', async () => {
    const user = userEvent.setup();
    const { adapters, poll, summaryMessageId } = await createSeededFinalizedWorkspace();

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByTestId('poll-card-poll-finalized-e2e'));
    const dialog = await screen.findByRole('dialog', { name: poll.question });

    // 1. General Telegram failure surfaces clear inline alert (without Re-send button)
    adapters.controls.failNextTelegramCall('editMessageText', {
      code: 'rate_limited',
      message: 'Too Many Requests: retry after 4',
      httpStatus: 429,
      retryAfterSeconds: 4,
    });

    await user.click(within(dialog).getByTestId('payment-row-toggle-tg_101'));

    const errorBanner = await within(dialog).findByTestId('payment-sync-error');
    expect(errorBanner).toHaveTextContent(/Too Many Requests/i);
    expect(
      within(errorBanner).queryByRole('button', { name: /Re-send Payment Summary/i }),
    ).not.toBeInTheDocument();

    // 2. Deleted message in Telegram -> message_not_found surfaces inline banner WITH Re-send recovery button
    adapters.controls.deleteTelegramMessage(poll.chatId, summaryMessageId);

    await user.click(within(dialog).getByTestId('payment-row-toggle-tg_202'));

    const deletedBanner = await within(dialog).findByTestId('payment-sync-error');
    expect(deletedBanner).toHaveTextContent(/deleted|could not be found/i);
    const resendButton = within(deletedBanner).getByRole('button', {
      name: /Re-send Payment Summary/i,
    });
    expect(resendButton).toBeEnabled();

    // 3. Click Re-send Payment Summary -> posts fresh message with latest committed state, clears error, updates messageId
    await user.click(resendButton);

    await waitFor(() => {
      expect(within(dialog).queryByTestId('payment-sync-error')).not.toBeInTheDocument();
      expect(adapters.controls.getSentMessages()).toHaveLength(2);
    });

    const messagesAfterResend = adapters.controls.getSentMessages();
    const freshSummary = messagesAfterResend[1];
    expect(freshSummary.messageId).not.toBe(summaryMessageId);
    expect(freshSummary.chatId).toBe(poll.chatId);
    expect(freshSummary.text).toContain('Alice &lt;Ace&gt; (@alice): <b>$25.00</b> ✅');
    expect(freshSummary.text).toContain('<a href="tg://user?id=202">Bob &amp; Co</a>: <b>$30.00</b> ✅');

    // 4. Subsequent edit targets the NEW messageId cleanly
    await user.click(within(dialog).getByTestId('payment-row-toggle-tg_303'));

    await waitFor(() => {
      expect(adapters.controls.getSentMessages()[1].editCount).toBe(1);
    });
    expect(adapters.controls.getSentMessages()[1].text).toContain(
      'Zoe Organizer (@org_handle): <b>$25.00</b> ❌',
    );
    expect(within(dialog).queryByTestId('payment-sync-error')).not.toBeInTheDocument();
  });

  it('reverts rejected inline row and header drafts on transient store failure and commits cleanly once re-entered', async () => {
    const user = userEvent.setup();
    const { adapters, poll } = await createSeededFinalizedWorkspace();

    let failNextStoreCommit = false;
    const originalTx = adapters.store.updateV2PollTransaction.bind(adapters.store);
    adapters.store.updateV2PollTransaction = async (pollId, updater) => {
      if (failNextStoreCommit) {
        failNextStoreCommit = false;
        throw new Error('Temporary Firestore outage');
      }
      return originalTx(pollId, updater);
    };

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByTestId('poll-card-poll-finalized-e2e'));
    const dialog = await screen.findByRole('dialog', { name: poll.question });

    // 1. Row edit fails transiently in Firestore -> reverts draft to last committed value
    failNextStoreCommit = true;
    const aliceNameInput = within(dialog).getByTestId('payment-row-name-tg_101');
    await user.clear(aliceNameInput);
    await user.type(aliceNameInput, 'Alice Retried');
    await user.tab();

    const rowErrorBanner = await within(dialog).findByTestId('payment-sync-error');
    expect(rowErrorBanner).toHaveTextContent(/Temporary Firestore outage/i);
    expect(aliceNameInput).toHaveValue('Alice <Ace>');
    expect(adapters.controls.getSentMessages()[0].editCount).toBe(0);

    // Re-enter edit and press Enter after store recovers -> MUST commit & sync!
    await user.clear(aliceNameInput);
    await user.type(aliceNameInput, 'Alice Retried');
    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(within(dialog).queryByTestId('payment-sync-error')).not.toBeInTheDocument();
      expect(adapters.controls.getSentMessages()[0].editCount).toBe(1);
    });
    expect(adapters.controls.getSentMessages()[0].text).toContain(
      'Alice Retried (@alice): <b>$25.00</b> ❌',
    );

    // 2. Header edit fails transiently in Firestore -> reverts draft to last committed value
    failNextStoreCommit = true;
    const titleInput = within(dialog).getByLabelText(/Payment Summary title/i);
    await user.clear(titleInput);
    await user.type(titleInput, '💰 Retried Header');
    await user.keyboard('{Enter}');

    const headerErrorBanner = await within(dialog).findByTestId('payment-sync-error');
    expect(headerErrorBanner).toHaveTextContent(/Temporary Firestore outage/i);
    expect(titleInput).toHaveValue('💰 Summary Payments');
    expect(adapters.controls.getSentMessages()[0].editCount).toBe(1);

    // Re-enter header edit and blur after store recovers -> MUST commit & sync!
    await user.clear(titleInput);
    await user.type(titleInput, '💰 Retried Header');
    await user.tab();

    await waitFor(() => {
      expect(within(dialog).queryByTestId('payment-sync-error')).not.toBeInTheDocument();
      expect(adapters.controls.getSentMessages()[0].editCount).toBe(2);
    });
    expect(adapters.controls.getSentMessages()[0].text).toContain('<b>💰 Retried Header</b>');
  });

  it('supports adding manual Players with Telegram User ID and inline-editing row Telegram User IDs (blur/Enter, Escape revert, validation, unchanged skip, strict v2Players isolation)', async () => {
    const user = userEvent.setup();
    const { adapters, poll } = await createSeededFinalizedWorkspace();

    let editCallCount = 0;
    const originalEdit = adapters.telegram.editMessageText;
    adapters.telegram.editMessageText = async (params) => {
      editCallCount += 1;
      return originalEdit(params);
    };

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByTestId('poll-card-poll-finalized-e2e'));
    const dialog = await screen.findByRole('dialog', { name: poll.question });

    // 1. Focus & blur unchanged Telegram User ID on Bob (202) -> MUST skip Telegram API calls
    const bobTgIdInput = within(dialog).getByTestId('payment-row-tgid-tg_202');
    expect(bobTgIdInput).toHaveValue('202');
    await user.click(bobTgIdInput);
    await user.tab();
    expect(editCallCount).toBe(0);

    // 2. Typing an invalid Telegram User ID surfaces inline validation, skips Telegram, and Escape reverts without closing modal
    await user.clear(bobTgIdInput);
    await user.type(bobTgIdInput, '1000000000000');
    await user.keyboard('{Enter}');
    const bobRow = within(dialog).getByTestId('payment-row-tg_202');
    expect(within(bobRow).getByRole('alert')).toHaveTextContent(/Telegram User ID/i);
    expect(editCallCount).toBe(0);

    await user.click(bobTgIdInput);
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: poll.question })).toBeInTheDocument();
    expect(bobTgIdInput).toHaveValue('202');
    expect(within(bobRow).queryByRole('alert')).not.toBeInTheDocument();

    // 3. Update Bob's Telegram User ID on Enter -> commits transactionally and updates Telegram HTML link
    await user.clear(bobTgIdInput);
    await user.type(bobTgIdInput, '909090');
    expect(editCallCount).toBe(0);
    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(editCallCount).toBe(1);
    });
    expect(adapters.controls.getSentMessages()[0].text).toContain(
      '<a href="tg://user?id=909090">Bob &amp; Co</a>: <b>$30.00</b> ❌',
    );
    expect(adapters.controls.getSentMessages()[0].text).not.toContain('tg://user?id=202');

    // 4. Clear Bob's Telegram User ID on blur -> reverts to plain name in Telegram HTML
    await user.clear(bobTgIdInput);
    await user.tab();

    await waitFor(() => {
      expect(editCallCount).toBe(2);
    });
    expect(adapters.controls.getSentMessages()[0].text).toContain('Bob &amp; Co: <b>$30.00</b> ❌');
    expect(adapters.controls.getSentMessages()[0].text).not.toContain('tg://user?id=909090');

    // 5. Strict isolation: v2Players Bob record still has telegramUserId: 202, and other rows' amounts are untouched
    let latestPlayers: Player[] = [];
    const unsubPlayers = adapters.store.subscribeV2Players((list) => {
      latestPlayers = list;
    });
    expect(latestPlayers.find((p) => p.id === 'tg_202')?.telegramUserId).toBe(202);
    expect(adapters.controls.getSentMessages()[0].text).toContain('Alice &lt;Ace&gt; (@alice): <b>$25.00</b> ❌');
    expect(adapters.controls.getSentMessages()[0].text).toContain('Zoe Organizer (@org_handle): <b>$25.00</b> ✅');

    // 6. Add a new manual Player with a numeric Telegram User ID (and no @handle) in Payment Tracker
    await user.click(within(dialog).getByRole('button', { name: /Add Player/i }));
    const initialAmountInput = within(dialog).getByLabelText(/Initial amount for added Player/i);
    await user.clear(initialAmountInput);
    await user.type(initialAmountInput, '18');

    const picker = within(dialog).getByTestId('player-picker');
    await user.type(within(picker).getByLabelText(/Manual Player name/i), 'Viktor <Sub>');
    await user.type(within(picker).getByLabelText(/Manual Player Telegram User ID/i), '612345');
    await user.click(within(picker).getByRole('button', { name: /^Add Player$/i }));

    await waitFor(() => {
      expect(editCallCount).toBe(3);
      expect(within(dialog).getByTestId('payment-row-tg_612345')).toBeInTheDocument();
    });
    expect(latestPlayers.find((p) => p.id === 'tg_612345')).toMatchObject({
      id: 'tg_612345',
      telegramUserId: 612345,
      name: 'Viktor <Sub>',
    });
    expect(adapters.controls.getSentMessages()[0].text).toContain(
      '<a href="tg://user?id=612345">Viktor &lt;Sub&gt;</a>: <b>$18.00</b> ❌',
    );
    expect(within(dialog).getByTestId('payment-row-tgid-tg_612345')).toHaveValue('612345');

    unsubPlayers();
  });
});
