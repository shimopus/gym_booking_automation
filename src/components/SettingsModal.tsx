import React from 'react';
import { X } from 'lucide-react';
import type { SavedChat } from '../v2/types';

interface SettingsModalProps {
  showSettings: boolean;
  setShowSettings: (show: boolean) => void;
  tgBotToken: string;
  setTgBotToken: (t: string) => void;
  tgChatId: string;
  setTgChatId: (c: string) => void;
  defaultHourlyPrice: number;
  setDefaultHourlyPrice: (p: number) => void;
  savedChats?: SavedChat[];
  isSettingsLoaded?: boolean;
  handleSaveSettings: () => void;
}

export function SettingsModal({
  showSettings,
  setShowSettings,
  tgBotToken,
  setTgBotToken,
  tgChatId,
  setTgChatId,
  defaultHourlyPrice,
  setDefaultHourlyPrice,
  savedChats = [],
  isSettingsLoaded = true,
  handleSaveSettings
}: SettingsModalProps) {
  if (!showSettings) return null;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden">
        <div className="p-6 border-b border-neutral-100 flex items-center justify-between">
          <h3 className="text-lg font-semibold text-neutral-900">Settings</h3>
          <button 
            onClick={() => setShowSettings(false)}
            className="p-2 hover:bg-neutral-100 rounded-full transition-colors"
          >
            <X className="w-5 h-5 text-neutral-500" />
          </button>
        </div>
        <div className="p-6 space-y-6 max-h-[80vh] overflow-y-auto">
          {!isSettingsLoaded && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs font-medium text-amber-800">
              Loading settings from Firestore... Please wait before saving.
            </div>
          )}
          <section className="space-y-4">
            <h4 className="text-sm font-bold text-neutral-400 uppercase tracking-wider">Telegram Notifications</h4>
            <div>
              <label htmlFor="legacy-bot-token" className="block text-sm font-medium text-neutral-700 mb-1">Bot Token</label>
              <input 
                id="legacy-bot-token"
                type="password" 
                value={tgBotToken}
                onChange={e => setTgBotToken(e.target.value)}
                disabled={!isSettingsLoaded}
                className="w-full p-2.5 border border-neutral-300 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none disabled:bg-neutral-100 disabled:text-neutral-500"
                placeholder="123456789:ABCdefGHIjklMNOpqrsTUVwxyz"
              />
            </div>
            <div>
              <label htmlFor="legacy-chat-id" className="block text-sm font-medium text-neutral-700 mb-1">Chat ID</label>
              {savedChats.length > 0 ? (
                <select 
                  id="legacy-chat-id"
                  value={tgChatId}
                  onChange={e => setTgChatId(e.target.value)}
                  disabled={!isSettingsLoaded}
                  className="w-full p-2.5 border border-neutral-300 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none bg-white disabled:bg-neutral-100 disabled:text-neutral-500"
                >
                  <option value="">Select a chat...</option>
                  {savedChats.map((chat) => (
                    <option key={chat.id} value={chat.id}>
                      {chat.label} ({chat.id})
                    </option>
                  ))}
                  {tgChatId && !savedChats.some((chat) => chat.id === tgChatId) && (
                    <option value={tgChatId}>Current: {tgChatId}</option>
                  )}
                </select>
              ) : (
                <input
                  id="legacy-chat-id"
                  type="text"
                  value={tgChatId}
                  onChange={e => setTgChatId(e.target.value)}
                  disabled={!isSettingsLoaded}
                  className="w-full p-2.5 border border-neutral-300 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none bg-white disabled:bg-neutral-100 disabled:text-neutral-500"
                  placeholder="e.g. -1001234567890"
                />
              )}
            </div>
            <div>
              <label htmlFor="legacy-default-hourly-price" className="block text-sm font-medium text-neutral-700 mb-1">Default Price for 1h ($)</label>
              <input 
                id="legacy-default-hourly-price"
                type="number" 
                value={defaultHourlyPrice}
                onChange={e => setDefaultHourlyPrice(parseFloat(e.target.value) || 0)}
                disabled={!isSettingsLoaded}
                className="w-full p-2.5 border border-neutral-300 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none bg-white font-medium disabled:bg-neutral-100 disabled:text-neutral-500"
              />
            </div>
          </section>

          <div className="flex gap-3 pt-2">
            <button
              onClick={handleSaveSettings}
              disabled={!isSettingsLoaded}
              className="flex-1 py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
            >
              Save & Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
