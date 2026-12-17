import type { TelegramPollPayload, TelegramUpdate } from '../types';
import type {
  EditMessageTextParams,
  GetUpdatesParams,
  SendMessageParams,
  SendMessageResponse,
  SendPollParams,
  SendPollResponse,
  StopPollParams,
  TelegramAdapter,
  TelegramError,
  TelegramResult,
} from './types';

interface TelegramApiEnvelope<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: {
    retry_after?: number;
  };
}

interface TelegramMessageApiResult {
  message_id: number;
  chat: { id: number | string };
  poll?: TelegramPollPayload;
}

export const DEFAULT_TELEGRAM_TIMEOUT_MS = 15_000;

export interface TelegramHttpAdapterOptions {
  timeoutMs?: number;
}

export function classifyTelegramError(
  httpStatus: number | undefined,
  description: string,
  retryAfterSeconds?: number,
): TelegramError {
  const normalized = description.toLowerCase();

  if (
    normalized.includes('message to edit not found') ||
    normalized.includes('message to stop not found') ||
    normalized.includes('message_id_invalid') ||
    normalized.includes('message not found')
  ) {
    return {
      code: 'message_not_found',
      message: description,
      httpStatus,
    };
  }

  if (normalized.includes('message is not modified')) {
    return {
      code: 'message_not_modified',
      message: description,
      httpStatus,
    };
  }

  if (httpStatus === 409) {
    return { code: 'conflict', message: description, httpStatus };
  }

  if (httpStatus === 401) {
    return { code: 'unauthorized', message: description, httpStatus };
  }

  if (httpStatus === 429) {
    return {
      code: 'rate_limited',
      message: description,
      httpStatus,
      retryAfterSeconds,
    };
  }

  if (httpStatus === 400) {
    return { code: 'bad_request', message: description, httpStatus };
  }

  return {
    code: 'unknown',
    message: description || 'Unknown Telegram API error',
    httpStatus,
  };
}

async function callTelegramApi<T>(
  botToken: string,
  method: string,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch,
  timeoutMs: number = DEFAULT_TELEGRAM_TIMEOUT_MS,
): Promise<TelegramResult<T>> {
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchImpl(
      `https://api.telegram.org/bot${botToken.trim()}/${method}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      },
    );

    let data: TelegramApiEnvelope<T> | null = null;
    try {
      data = (await response.json()) as TelegramApiEnvelope<T>;
    } catch {
      return {
        ok: false,
        error: classifyTelegramError(
          response.status,
          `Telegram API returned non-JSON response (HTTP ${response.status})`,
        ),
      };
    }

    if (!data.ok || data.result === undefined) {
      return {
        ok: false,
        error: classifyTelegramError(
          data.error_code ?? response.status,
          data.description ?? `Telegram API error (HTTP ${response.status})`,
          data.parameters?.retry_after,
        ),
      };
    }

    return { ok: true, data: data.result };
  } catch (err) {
    const message = timedOut
      ? `Telegram API request (${method}) timed out after ${timeoutMs}ms`
      : err instanceof Error
        ? err.message
        : 'Network request failed';
    return {
      ok: false,
      error: {
        code: 'network',
        message,
      },
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export function createTelegramHttpAdapter(
  fetchImpl: typeof fetch = fetch,
  options?: TelegramHttpAdapterOptions,
): TelegramAdapter {
  const timeoutMs =
    options?.timeoutMs !== undefined &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TELEGRAM_TIMEOUT_MS;

  return {
    async sendPoll(params: SendPollParams): Promise<TelegramResult<SendPollResponse>> {
      const result = await callTelegramApi<TelegramMessageApiResult>(
        params.botToken,
        'sendPoll',
        {
          chat_id: params.chatId,
          question: params.question,
          options: params.options.map((text) => ({ text })),
          is_anonymous: params.isAnonymous ?? false,
          allows_multiple_answers: params.allowsMultipleAnswers ?? true,
        },
        fetchImpl,
        timeoutMs,
      );

      if (!result.ok) return result;
      if (!result.data.poll) {
        return {
          ok: false,
          error: { code: 'unknown', message: 'Telegram sendPoll response missing poll object' },
        };
      }

      return {
        ok: true,
        data: {
          pollId: result.data.poll.id,
          messageId: result.data.message_id,
          chatId: String(result.data.chat.id),
        },
      };
    },

    async getUpdates(params: GetUpdatesParams): Promise<TelegramResult<TelegramUpdate[]>> {
      return callTelegramApi<TelegramUpdate[]>(
        params.botToken,
        'getUpdates',
        {
          offset: params.offset,
          limit: params.limit ?? 100,
          allowed_updates: params.allowedUpdates ?? ['poll', 'poll_answer'],
        },
        fetchImpl,
        timeoutMs,
      );
    },

    async stopPoll(params: StopPollParams): Promise<TelegramResult<TelegramPollPayload>> {
      return callTelegramApi<TelegramPollPayload>(
        params.botToken,
        'stopPoll',
        {
          chat_id: params.chatId,
          message_id: params.messageId,
        },
        fetchImpl,
        timeoutMs,
      );
    },

    async sendMessage(params: SendMessageParams): Promise<TelegramResult<SendMessageResponse>> {
      const result = await callTelegramApi<TelegramMessageApiResult>(
        params.botToken,
        'sendMessage',
        {
          chat_id: params.chatId,
          text: params.text,
          parse_mode: params.parseMode ?? 'HTML',
        },
        fetchImpl,
        timeoutMs,
      );

      if (!result.ok) return result;
      return {
        ok: true,
        data: {
          messageId: result.data.message_id,
          chatId: String(result.data.chat.id),
        },
      };
    },

    async editMessageText(
      params: EditMessageTextParams,
    ): Promise<TelegramResult<SendMessageResponse>> {
      const result = await callTelegramApi<TelegramMessageApiResult>(
        params.botToken,
        'editMessageText',
        {
          chat_id: params.chatId,
          message_id: params.messageId,
          text: params.text,
          parse_mode: params.parseMode ?? 'HTML',
        },
        fetchImpl,
        timeoutMs,
      );

      if (!result.ok) return result;
      return {
        ok: true,
        data: {
          messageId: result.data.message_id,
          chatId: String(result.data.chat.id),
        },
      };
    },
  };
}
