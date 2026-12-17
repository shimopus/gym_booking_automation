import { FALLBACK_OPTION_TEXT } from '../constants';
import type { PollOption } from '../types';

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export const DEFAULT_SESSION_START_TIME = '20:00';
export const DEFAULT_SESSION_DURATION_HOURS = 2;
export const SESSION_DURATION_OPTIONS = [1, 1.5, 2, 2.5, 3, 3.5, 4] as const;
export const MAX_POLL_SESSIONS = 10;
export const TELEGRAM_POLL_QUESTION_MAX_LENGTH = 300;
export const TELEGRAM_POLL_OPTION_MAX_LENGTH = 100;

export interface SessionFormattingInput {
  date: string;
  startTime: string;
  durationHours: number;
  courtName: string;
}

export interface SessionDraft extends SessionFormattingInput {
  id: string;
  /**
   * When `null`, Court Price auto-calculates from `durationHours * defaultHourlyRate`.
   * When a string, represents the organizer's manual input for that Session.
   */
  courtPriceOverride: string | null;
}

export interface BuiltPollPayload {
  botToken: string;
  chatId: string;
  question: string;
  options: PollOption[];
  hasFallbackOption: boolean;
}

export type PollValidationResult =
  | { ok: true; payload: BuiltPollPayload }
  | { ok: false; error: string };

export interface ValidatePollPayloadInput {
  botToken: string;
  activeChatId: string;
  question: string;
  sessions: readonly SessionDraft[];
  defaultHourlyRate: number;
}

function parseIsoDate(dateStr: string): { year: number; month: number; day: number; weekday: string } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dateObj = new Date(year, month - 1, day);

  if (
    dateObj.getFullYear() !== year ||
    dateObj.getMonth() !== month - 1 ||
    dateObj.getDate() !== day
  ) {
    return null;
  }

  return {
    year,
    month,
    day,
    weekday: WEEKDAY_NAMES[dateObj.getDay()],
  };
}

function parseTimeToMinutes(timeStr: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(timeStr.trim());
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return null;
  }

  return hours * 60 + minutes;
}

function formatCompactTime(totalMinutes: number): string {
  const wrapped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const hours24 = Math.floor(wrapped / 60);
  const minutes = wrapped % 60;
  const period = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;

  if (minutes === 0) {
    return `${hours12}${period}`;
  }
  return `${hours12}:${String(minutes).padStart(2, '0')}${period}`;
}

export function formatSessionOptionText(input: SessionFormattingInput): string {
  const court = input.courtName.trim();
  if (!court || !Number.isFinite(input.durationHours) || input.durationHours <= 0) {
    return '';
  }

  const parsedDate = parseIsoDate(input.date);
  if (!parsedDate) return '';

  const startMinutes = parseTimeToMinutes(input.startTime);
  if (startMinutes === null) return '';

  const endMinutes = startMinutes + input.durationHours * 60;
  const mm = String(parsedDate.month).padStart(2, '0');
  const dd = String(parsedDate.day).padStart(2, '0');

  return `${parsedDate.weekday} ${mm}/${dd} | ${formatCompactTime(startMinutes)} - ${formatCompactTime(endMinutes)} | ${court}`;
}

export function calculateDefaultCourtPrice(durationHours: number, defaultHourlyRate: number): number {
  if (!Number.isFinite(durationHours) || !Number.isFinite(defaultHourlyRate)) {
    return 0;
  }
  return Math.round(durationHours * defaultHourlyRate * 100) / 100;
}

export function createEmptySessionDraft(id: string): SessionDraft {
  return {
    id,
    date: '',
    startTime: DEFAULT_SESSION_START_TIME,
    durationHours: DEFAULT_SESSION_DURATION_HOURS,
    courtName: '',
    courtPriceOverride: null,
  };
}

export function createNextSessionDraft(
  id: string,
  previous: SessionDraft | undefined,
): SessionDraft {
  if (!previous) {
    return createEmptySessionDraft(id);
  }
  return {
    id,
    date: previous.date,
    startTime: previous.startTime || DEFAULT_SESSION_START_TIME,
    durationHours: previous.durationHours || DEFAULT_SESSION_DURATION_HOURS,
    courtName: '',
    courtPriceOverride: null,
  };
}

export function getSessionCourtPriceInputValue(
  draft: SessionDraft,
  defaultHourlyRate: number,
): string {
  if (draft.courtPriceOverride !== null) {
    return draft.courtPriceOverride;
  }
  return String(calculateDefaultCourtPrice(draft.durationHours, defaultHourlyRate));
}

export function validateAndBuildPollPayload(
  input: ValidatePollPayloadInput,
): PollValidationResult {
  const trimmedToken = input.botToken.trim();
  if (!trimmedToken) {
    return {
      ok: false,
      error: 'Telegram Bot Token is missing. Configure it in Settings before creating a poll.',
    };
  }

  const trimmedChatId = input.activeChatId.trim();
  if (!trimmedChatId) {
    return {
      ok: false,
      error: 'Active Target Chat is missing. Select or add a target chat in Settings first.',
    };
  }

  const trimmedQuestion = input.question.trim();
  if (!trimmedQuestion) {
    return {
      ok: false,
      error: 'Enter a poll question before sending.',
    };
  }

  if (trimmedQuestion.length > TELEGRAM_POLL_QUESTION_MAX_LENGTH) {
    return {
      ok: false,
      error: `Poll question must be ${TELEGRAM_POLL_QUESTION_MAX_LENGTH} characters or fewer (currently ${trimmedQuestion.length}).`,
    };
  }

  if (input.sessions.length === 0) {
    return {
      ok: false,
      error: 'Add at least one Session before sending.',
    };
  }

  if (input.sessions.length > MAX_POLL_SESSIONS) {
    return {
      ok: false,
      error: `Telegram polls support at most ${MAX_POLL_SESSIONS} Sessions.`,
    };
  }

  const builtSessions: PollOption[] = [];

  for (let i = 0; i < input.sessions.length; i += 1) {
    const session = input.sessions[i];
    const rowNumber = i + 1;
    const formattedText = formatSessionOptionText(session);
    if (!formattedText) {
      return {
        ok: false,
        error: `Complete Session ${rowNumber} (date, start time, duration, and court) or remove the row.`,
      };
    }

    if (formattedText.length > TELEGRAM_POLL_OPTION_MAX_LENGTH) {
      return {
        ok: false,
        error: `Session ${rowNumber} option text must be ${TELEGRAM_POLL_OPTION_MAX_LENGTH} characters or fewer (currently ${formattedText.length}).`,
      };
    }

    let courtPrice: number | undefined;
    if (session.courtPriceOverride === null) {
      courtPrice = calculateDefaultCourtPrice(session.durationHours, input.defaultHourlyRate);
    } else {
      const trimmedPrice = session.courtPriceOverride.trim();
      if (trimmedPrice === '') {
        courtPrice = undefined;
      } else {
        const parsed = Number(trimmedPrice);
        if (!Number.isFinite(parsed) || parsed < 0) {
          return {
            ok: false,
            error: `Session ${rowNumber} Court Price must be a non-negative number.`,
          };
        }
        courtPrice = Math.round(parsed * 100) / 100;
      }
    }

    const option: PollOption = {
      text: formattedText,
      isFallback: false,
    };
    if (courtPrice !== undefined) {
      option.courtPrice = courtPrice;
    }
    builtSessions.push(option);
  }

  const hasFallbackOption = builtSessions.length === 1;
  const options: PollOption[] = hasFallbackOption
    ? [
        ...builtSessions,
        {
          text: FALLBACK_OPTION_TEXT,
          isFallback: true,
        },
      ]
    : builtSessions;

  return {
    ok: true,
    payload: {
      botToken: trimmedToken,
      chatId: trimmedChatId,
      question: trimmedQuestion,
      options,
      hasFallbackOption,
    },
  };
}
