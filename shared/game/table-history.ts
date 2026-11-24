import type { RoundAction, RoundResult, RoundState } from './state-machine.js';

/** Public table actions only. A hand layout or a card index must never enter this log. */
export type TableEvent = {
  actorId: string;
  targetId?: string;
  count?: number;
  label: string;
};

export type TableRoundHistory = {
  number: number;
  playerIds: string[];
  events: TableEvent[];
  results: RoundResult[];
  complete: boolean;
};

export type TableHistory = TableRoundHistory[];

function dealEvent(actorId: string, targetId: string, count: number): TableEvent {
  return { actorId, targetId, count, label: `发了 ${count} 张牌` };
}

export function beginTableRound(history: TableHistory, round: RoundState): TableHistory {
  const events: TableEvent[] = [{ actorId: round.dealerId, label: '开局' }];
  for (const id of round.playerOrder) {
    const count = round.players[id].cards.length;
    if (count > 0) events.push(dealEvent(round.dealerId, id, count));
  }
  return [...history, {
    number: history.length + 1,
    playerIds: [...round.playerOrder],
    events,
    results: [],
    complete: false,
  }];
}

function publicEvent(before: RoundState, action: RoundAction): TableEvent {
  const actorId = action.actorId;
  switch (action.type) {
    case 'DEAL':
      return dealEvent(actorId, action.targetId, action.count);
    case 'LOCK_HAND':
      return { actorId, label: '摆好了' };
    case 'DECLARE':
      return { actorId, label: { open: '开牌', closed: '密牌', attack: '强攻' }[action.declaration] };
    case 'DEALER_DECIDE': {
      const targetId = before.currentTargetId!;
      const concede = before.players[targetId].stage === 'waiting-counter-dealer' ? '认罚' : '认输';
      return { actorId, targetId, label: { pass: '过', kill: '杀', concede, compare: '比牌' }[action.decision] };
    }
    case 'PLAYER_RESPOND': {
      const accepted = before.players[actorId].dealerAction === 'pass' ? '同意过' : '同意';
      return { actorId, targetId: before.dealerId, label: action.response === 'counter' ? '反攻' : accepted };
    }
    case 'COMPLETE_ROUND':
      return { actorId, label: '结束本局' };
  }
}

/** Call only after dispatchRound succeeds. Each player result comes directly from that round. */
export function recordTableAction(
  history: TableHistory,
  before: RoundState,
  action: RoundAction,
  after: RoundState,
): TableHistory {
  const current = history[history.length - 1];
  if (!current) throw new Error('请先开始本局再记录操作。');
  return [...history.slice(0, -1), {
    ...current,
    events: [...current.events, publicEvent(before, action)],
    results: after.results.map((result) => ({ ...result })),
    complete: after.phase === 'ROUND_END',
  }];
}

export function cupTotal(history: TableHistory, playerId: string): number {
  let total = 0;
  for (const round of history) {
    for (const result of round.results) {
      if (result.loserId === playerId) total += result.multiplier;
    }
  }
  return total;
}
