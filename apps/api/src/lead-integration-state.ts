import type { VerifiedResult } from './tarifnik-appeal-result';

export interface Channel {
  mode: 'open' | 'paused' | 'config' | 'recovering';
  failures: number;
  probes: number;
  completed: number;
  next: number;
  configRevision?: string;
}
export function maySend(state: Channel | null, now: Date) {
  return !state || (state.mode !== 'config' && +now >= state.next);
}
export function advanceChannel(previous: Channel | null, result: VerifiedResult, now: Date): Channel {
  const state: Channel = previous ? { ...previous } : { mode: 'open', failures: 0, probes: 0, completed: 0, next: 0 };
  if (state.mode === 'config') return state;
  if (result.kind === 'config') return { ...state, mode: 'config' };
  if (state.mode === 'paused' && +now < state.next && result.kind !== 'limited') return state;
  if (result.kind === 'accepted') {
    const completed = state.mode === 'paused' ? 0 : state.completed + 1;
    const mode = state.mode === 'open' ? 'open' : 'recovering';
    return {
      mode,
      failures: 0,
      probes: 0,
      completed,
      next: mode === 'open' ? 0 : +now + (completed < 5 ? 5000 : 2000),
    };
  }
  const technical = ['unknown', 'offline', 'transient'].includes(result.kind);
  state.failures = technical ? state.failures + 1 : 0;
  if (
    result.kind === 'limited' ||
    state.mode === 'paused' ||
    (technical && (state.failures >= 3 || state.mode === 'recovering'))
  ) {
    const minutes = [1, 5, 10, 15][Math.min(3, state.probes)];
    const until = result.kind === 'limited' && result.until ? +result.until : 0;
    return {
      ...state,
      mode: 'paused',
      probes: state.probes + 1,
      next: Math.max(state.next, +now + minutes * 60000, until),
    };
  }
  if (state.mode === 'recovering') state.next = +now + (state.completed < 5 ? 5000 : 2000);
  return state;
}
