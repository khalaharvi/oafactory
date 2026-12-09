import type { FactoryConfig } from './config.js';
import type { Ledger, PauseRecord, Stored } from './ledger.js';

export interface PauseState {
  paused: boolean;
  /** Why, in words that fit after "the factory is paused". Set only when paused. */
  why?: string;
  /** Paused by `autonomy.pause` in the config. Resuming means changing the config. */
  by_config: boolean;
  /** The Ledger's latest pause record, when it is a pause. */
  record?: Stored<PauseRecord>;
}

/**
 * Spec v0.2 section 9: the factory is paused "while `autonomy.pause` is true,
 * or a pause record is the latest of its kind in the Ledger".
 */
export function pauseState(ledger: Ledger, config: FactoryConfig, repo: string): PauseState {
  const last = ledger.pauses(repo).at(-1);
  const record = last?.record.action === 'pause' ? last : undefined;
  const by_config = config.autonomy.pause;
  if (!by_config && !record) return { paused: false, by_config };
  const why = record ? `by ${record.record.by} on ${record.record.at.slice(0, 10)}: ${record.record.reason}` : 'autonomy.pause is true in the config';
  return { paused: true, why, by_config, ...(record ? { record } : {}) };
}

/** "Any person authorized for the repository can pause." Pausing an already paused factory records nothing new. */
export function pause(ledger: Ledger, repo: string, by: string, reason: string, at: Date): string | null {
  if (!by.trim()) throw new Error('say who is pausing the factory: pass --confirm <your name>');
  if (ledger.pauses(repo).at(-1)?.record.action === 'pause') return null;
  return ledger.writePause({ repo, action: 'pause', by: by.trim(), reason: reason.trim() || 'no reason given', at: at.toISOString() });
}

/** "Only a person can resume." */
export function resume(ledger: Ledger, config: FactoryConfig, repo: string, by: string, reason: string, at: Date): string | null {
  const name = by.trim();
  if (!name) throw new Error('a person must resume the factory: pass --confirm <your name>');
  if (name.toLowerCase() === 'factory') throw new Error('only a person can resume the factory; "factory" is the name the factory itself records under');
  const state = pauseState(ledger, config, repo);
  const id = state.record ? ledger.writePause({ repo, action: 'resume', by: name, reason: reason.trim() || 'no reason given', at: at.toISOString() }) : null;
  // The config is the other switch, and no command here can change it.
  if (state.by_config) throw new Error(`${id ? 'the pause in the Ledger is lifted, but ' : ''}autonomy.pause is true in the factory config, so the factory stays paused. Set it to false in a reviewed change to the config`);
  return id;
}

/**
 * "Two demotions within one watch window pause the factory." A demotion is one
 * event that removed standing: a revert that takes standing from two tiers at
 * once is one demotion, not two. Returns the pause record's id when it pauses.
 */
export function autoPause(ledger: Ledger, config: FactoryConfig, repo: string, now: Date): string | null {
  const last = ledger.pauses(repo).at(-1);
  if (last?.record.action === 'pause') return null;
  const since = now.getTime() - config.watch.window_hours * 3_600_000;
  // Demotions a person has already answered by resuming do not pause the factory a second time.
  const after = last ? last.seq : -1;
  const demotions = new Set(ledger.standings(repo)
    .filter((s) => !s.record.standing && s.seq > after && Date.parse(s.record.at) >= since)
    .map((s) => s.record.reason));
  if (demotions.size < 2) return null;
  return ledger.writePause({ repo, action: 'pause', by: 'factory', reason: `${demotions.size} demotions within ${config.watch.window_hours} hours`, at: now.toISOString() });
}
