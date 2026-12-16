export interface FallbackOptionVoterDisplay {
  playerId: string;
  name: string;
  username?: string;
}

export interface FallbackOptionDisplay {
  optionIndex: number;
  text: string;
  voters: readonly FallbackOptionVoterDisplay[];
}

export interface FallbackOptionCardProps {
  option: FallbackOptionDisplay;
}

export function FallbackOptionCard({ option }: FallbackOptionCardProps) {
  return (
    <div className="rounded-xl border border-neutral-200 bg-neutral-50/70 p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-neutral-600">{option.text}</span>
        <span className="text-[11px] font-semibold text-neutral-500 bg-white border border-neutral-200 px-2 py-0.5 rounded-md">
          {option.voters.length} {option.voters.length === 1 ? 'voter' : 'voters'}
        </span>
      </div>
      {option.voters.length === 0 ? (
        <p className="text-xs text-neutral-400 italic">No voters.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {option.voters.map((voter) => (
            <span
              key={voter.playerId}
              className="text-xs border px-2 py-0.5 rounded-lg inline-flex items-center gap-1 bg-white border-neutral-200 text-neutral-600"
            >
              <span className="font-medium">{voter.name}</span>
              {voter.username && <span className="opacity-70">@{voter.username}</span>}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export interface FallbackOptionSectionProps {
  fallbackOptions: readonly FallbackOptionDisplay[];
  description?: string;
  headingLevel?: 'h3' | 'h4';
}

export function FallbackOptionSection({
  fallbackOptions,
  description,
  headingLevel = 'h3',
}: FallbackOptionSectionProps) {
  if (fallbackOptions.length === 0) return null;

  const Heading = headingLevel;

  return (
    <div data-testid="fallback-option-context" className="space-y-2.5">
      <div className="flex items-center gap-2">
        <span className="w-1.5 h-4 bg-neutral-300 rounded-full" />
        <Heading className="text-xs font-bold text-neutral-700 uppercase tracking-wider">
          Fallback Option (Informational Only)
        </Heading>
      </div>

      {description && <p className="text-xs text-neutral-500">{description}</p>}

      <div className="space-y-2.5">
        {fallbackOptions.map((option) => (
          <FallbackOptionCard key={option.optionIndex} option={option} />
        ))}
      </div>
    </div>
  );
}
