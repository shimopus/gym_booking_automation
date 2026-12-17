import { describe, expect, it } from 'vitest';
import { createTelegramHttpAdapter } from './telegramHttpAdapter';

function createFakeFetch(
  handler: (url: string, body: Record<string, unknown>) => Response | Promise<Response>,
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    return handler(url, body);
  }) as typeof fetch;
}

describe('createTelegramHttpAdapter', () => {
  it('sends public multi-answer poll with options wrapped as objects and normalizes chatId as string', async () => {
    let capturedUrl = '';
    let capturedBody: Record<string, unknown> = {};

    const adapter = createTelegramHttpAdapter(
      createFakeFetch((url, body) => {
        capturedUrl = url;
        capturedBody = body;
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              message_id: 777,
              chat: { id: -1001111111111 },
              poll: {
                id: 'poll-abc',
                question: 'Play?',
                options: [
                  { text: 'Tue VB1', voter_count: 0 },
                  { text: "Can't make it ❌", voter_count: 0 },
                ],
                total_voter_count: 0,
                is_closed: false,
              },
            },
          }),
          { status: 200 },
        );
      }),
    );

    const res = await adapter.sendPoll({
      botToken: '123:ABC',
      chatId: '-1001111111111',
      question: 'Play?',
      options: ['Tue VB1', "Can't make it ❌"],
    });

    expect(capturedUrl).toBe('https://api.telegram.org/bot123:ABC/sendPoll');
    expect(capturedBody).toEqual({
      chat_id: '-1001111111111',
      question: 'Play?',
      options: [{ text: 'Tue VB1' }, { text: "Can't make it ❌" }],
      is_anonymous: false,
      allows_multiple_answers: true,
    });
    expect(res).toEqual({
      ok: true,
      data: {
        pollId: 'poll-abc',
        messageId: 777,
        chatId: '-1001111111111',
      },
    });
  });

  it('classifies deleted-message and network failures on editMessageText', async () => {
    const deletedAdapter = createTelegramHttpAdapter(
      createFakeFetch(
        () =>
          new Response(
            JSON.stringify({
              ok: false,
              error_code: 400,
              description: 'Bad Request: message to edit not found',
            }),
            { status: 400 },
          ),
      ),
    );

    const deletedResult = await deletedAdapter.editMessageText({
      botToken: 'tok',
      chatId: '-1001111111111',
      messageId: 55,
      text: '<b>Updated</b>',
    });
    expect(deletedResult).toEqual({
      ok: false,
      error: {
        code: 'message_not_found',
        message: 'Bad Request: message to edit not found',
        httpStatus: 400,
      },
    });

    const offlineAdapter = createTelegramHttpAdapter((() => {
      return Promise.reject(new TypeError('Failed to fetch'));
    }) as typeof fetch);

    const offlineResult = await offlineAdapter.getUpdates({
      botToken: 'tok',
      offset: 1,
    });
    expect(offlineResult).toEqual({
      ok: false,
      error: {
        code: 'network',
        message: 'Failed to fetch',
      },
    });
  });
});
