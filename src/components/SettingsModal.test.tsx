import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SettingsModal } from './SettingsModal';

describe('Legacy SettingsModal', () => {
  it('renders dynamic savedChats options and preserves an unknown current tgChatId without hardcoded personal chats', () => {
    const setTgChatId = vi.fn();

    render(
      <SettingsModal
        showSettings={true}
        setShowSettings={vi.fn()}
        tgBotToken="123:token"
        setTgBotToken={vi.fn()}
        tgChatId="-100999888777"
        setTgChatId={setTgChatId}
        defaultHourlyPrice={110}
        setDefaultHourlyPrice={vi.fn()}
        handleSaveSettings={vi.fn()}
        savedChats={[
          { id: '-1001111111111', label: 'Test chat' },
          { id: '-1002222222222', label: 'Main Group' },
        ]}
      />,
    );

    const select = screen.getByLabelText(/chat id/i) as HTMLSelectElement;
    expect(select.tagName).toBe('SELECT');
    const optionValues = Array.from(select.options).map((opt) => opt.value);
    expect(optionValues).toEqual(['', '-1001111111111', '-1002222222222', '-100999888777']);
    expect(screen.getByRole('option', { name: 'Test chat (-1001111111111)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Main Group (-1002222222222)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Current: -100999888777' })).toBeInTheDocument();

    fireEvent.change(select, { target: { value: '-1002222222222' } });
    expect(setTgChatId).toHaveBeenCalledWith('-1002222222222');
  });

  it('renders a text input for Chat ID when savedChats is empty and updates on change', () => {
    const setTgChatId = vi.fn();

    render(
      <SettingsModal
        showSettings={true}
        setShowSettings={vi.fn()}
        tgBotToken=""
        setTgBotToken={vi.fn()}
        tgChatId=""
        setTgChatId={setTgChatId}
        defaultHourlyPrice={110}
        setDefaultHourlyPrice={vi.fn()}
        handleSaveSettings={vi.fn()}
        savedChats={[]}
      />,
    );

    const input = screen.getByLabelText(/chat id/i) as HTMLInputElement;
    expect(input.tagName).toBe('INPUT');
    expect(input).toHaveAttribute('placeholder', 'e.g. -1001234567890');

    fireEvent.change(input, { target: { value: '-1001234567890' } });
    expect(setTgChatId).toHaveBeenCalledWith('-1001234567890');
  });
});
