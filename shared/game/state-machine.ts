import {
  arrangeHand,
  resolveSettlement,
  type SettlementContext,
} from './rules.js';
import type { Card, Grouping, HandEvaluation, Settlement } from './types.js';

export type RoundPhase =
  | 'DEALING'
  | 'PAIRING'
  | 'DECLARING'
  | 'DEALER_ACTION'
  | 'PLAYER_RESPONSE'
  | 'SHOWDOWN'
  | 'SETTLEMENT'
  | 'ROUND_END';

export type Declaration = 'open' | 'closed' | 'attack';

type InteractionStage =
  | 'waiting-dealer'
  | 'waiting-player'
  | 'waiting-counter-dealer'
  | 'pending-showdown'
  | 'resolved';

export type PlayerRoundState = {
  id: string;
  seat: number;
  cards: Card[];
  hand?: HandEvaluation;
  declaration?: Declaration;
  revealCardIndex?: number;
  dealerAction?: 'pass' | 'kill';
  stage?: InteractionStage;
  counterPair?: 'big' | 'small';
  counterRevealCardIndex?: number;
};

export type RoundResult = Settlement & {
  playerId: string;
  loserId: string | null;
};

export type RoundState = {
  phase: RoundPhase;
  dealerId: string;
  playerOrder: string[];
  players: Record<string, PlayerRoundState>;
  deck: Card[];
  deckIndex: number;
  currentTargetId: string | null;
  processingQueue: string[];
  results: RoundResult[];
  closedMultiplier: number;
};

export type RoundAction =
  | { type: 'DEAL'; actorId: string; targetId: string; count: number }
  | { type: 'LOCK_HAND'; actorId: string; grouping: Grouping }
  | {
      type: 'DECLARE';
      actorId: string;
      declaration: Declaration;
      revealCardIndex?: number;
    }
  | {
      type: 'DEALER_DECIDE';
      actorId: string;
      decision: 'pass' | 'kill' | 'concede' | 'compare';
    }
  | {
      type: 'PLAYER_RESPOND';
      actorId: string;
      response: 'accept' | 'counter';
      pair?: 'big' | 'small';
      revealCardIndex?: number;
    }
  | { type: 'SHOWDOWN'; actorId: string }
  | { type: 'COMPLETE_ROUND'; actorId: string };

export function createRound(options: {
  dealerId: string;
  playerIds: string[];
  deck: Card[];
  closedMultiplier?: number;
}): RoundState {
  const ids = [options.dealerId, ...options.playerIds];
  if (new Set(ids).size !== ids.length) throw new Error('玩家 ID 不能重复。');
  if (options.playerIds.length === 0) throw new Error('至少需要一名闲家。');

  const players = Object.fromEntries(
    ids.map((id, seat) => [id, { id, seat, cards: [] } satisfies PlayerRoundState])
  );

  return {
    phase: 'DEALING',
    dealerId: options.dealerId,
    playerOrder: ids,
    players,
    deck: [...options.deck],
    deckIndex: 0,
    currentTargetId: null,
    processingQueue: [],
    results: [],
    closedMultiplier: options.closedMultiplier ?? 2,
  };
}

export function dispatchRound(state: RoundState, action: RoundAction): RoundState {
  const next = structuredClone(state) as RoundState;

  switch (action.type) {
    case 'DEAL':
      requirePhase(next, 'DEALING');
      requireDealer(next, action.actorId);
      deal(next, action.targetId, action.count);
      if (next.playerOrder.every((id) => next.players[id].cards.length === 4)) {
        next.phase = 'PAIRING';
      }
      return next;

    case 'LOCK_HAND': {
      requirePhase(next, 'PAIRING');
      const player = requirePlayer(next, action.actorId);
      if (player.hand) throw new Error('本局已经锁定组牌，不能修改。');
      if (player.cards.length !== 4) throw new Error('必须拿满四张牌后才能组牌。');
      player.hand = arrangeHand(asFourCards(player.cards), action.grouping);

      if (next.playerOrder.every((id) => Boolean(next.players[id].hand))) {
        enterDeclarationsOrSettlement(next);
      }
      return next;
    }

    case 'DECLARE': {
      requirePhase(next, 'DECLARING');
      if (action.actorId === next.dealerId) throw new Error('庄家不选择开牌、密牌或强攻。');
      const player = requirePlayer(next, action.actorId);
      if (player.hand?.isWaterFish) throw new Error('水鱼已进入特殊结算，不需要声明玩法。');
      if (player.declaration) throw new Error('玩法已经确认，不能修改。');

      if (action.declaration === 'attack') {
        if (
          action.revealCardIndex === undefined ||
          !Number.isInteger(action.revealCardIndex) ||
          action.revealCardIndex < 0 ||
          action.revealCardIndex > 3
        ) {
          throw new Error('强攻必须选择一张公开牌。');
        }
        player.revealCardIndex = action.revealCardIndex;
      }
      player.declaration = action.declaration;

      const declarable = nonDealerPlayers(next).filter((item) => !item.hand?.isWaterFish);
      if (declarable.every((item) => Boolean(item.declaration))) {
        startInteractionQueue(next);
      }
      return next;
    }

    case 'DEALER_DECIDE':
      requirePhase(next, 'DEALER_ACTION');
      requireDealer(next, action.actorId);
      handleDealerDecision(next, action.decision);
      return next;

    case 'PLAYER_RESPOND':
      requirePhase(next, 'PLAYER_RESPONSE');
      if (action.actorId !== next.currentTargetId) throw new Error('只能由当前闲家响应。');
      handlePlayerResponse(next, action.response, action.pair, action.revealCardIndex);
      return next;

    case 'SHOWDOWN':
      requirePhase(next, 'SHOWDOWN');
      requireDealer(next, action.actorId);
      resolveShowdown(next);
      next.phase = 'SETTLEMENT';
      return next;

    case 'COMPLETE_ROUND':
      requirePhase(next, 'SETTLEMENT');
      requireDealer(next, action.actorId);
      next.phase = 'ROUND_END';
      return next;
  }
}

function deal(state: RoundState, targetId: string, count: number): void {
  const target = requirePlayer(state, targetId);
  if (!Number.isInteger(count) || count < 1) throw new Error('发牌张数必须是正整数。');
  if (target.cards.length + count > 4) throw new Error('任何玩家都不能超过四张牌。');
  if (state.deckIndex + count > state.deck.length) throw new Error('牌堆剩余牌数不足。');

  target.cards.push(...state.deck.slice(state.deckIndex, state.deckIndex + count));
  state.deckIndex += count;
}

function enterDeclarationsOrSettlement(state: RoundState): void {
  const dealerHand = requireHand(state.players[state.dealerId]);

  if (dealerHand.isWaterFish) {
    for (const player of nonDealerPlayers(state)) {
      addResult(state, player.id, resolveSettlement({
        type: 'water-fish',
        dealer: dealerHand,
        player: requireHand(player),
      }));
    }
    state.phase = 'SETTLEMENT';
    return;
  }

  for (const player of nonDealerPlayers(state)) {
    if (player.hand?.isWaterFish) {
      addResult(state, player.id, resolveSettlement({
        type: 'water-fish',
        dealer: dealerHand,
        player: requireHand(player),
      }));
      player.stage = 'resolved';
    }
  }

  const remaining = nonDealerPlayers(state).filter((player) => !player.hand?.isWaterFish);
  state.phase = remaining.length === 0 ? 'SETTLEMENT' : 'DECLARING';
}

function startInteractionQueue(state: RoundState): void {
  const players = nonDealerPlayers(state).filter((player) => !player.hand?.isWaterFish);
  const open = players.filter((player) => player.declaration === 'open');
  const others = players.filter((player) => player.declaration !== 'open');
  state.processingQueue = [...open, ...others].map((player) => player.id);
  advanceTarget(state);
}

function advanceTarget(state: RoundState): void {
  while (state.processingQueue.length > 0) {
    const playerId = state.processingQueue.shift()!;
    const player = state.players[playerId];

    if (player.declaration === 'attack') {
      player.stage = 'pending-showdown';
      continue;
    }

    player.stage = 'waiting-dealer';
    state.currentTargetId = playerId;
    state.phase = 'DEALER_ACTION';
    return;
  }

  state.currentTargetId = null;
  const hasShowdown = nonDealerPlayers(state).some(
    (player) => player.stage === 'pending-showdown'
  );
  state.phase = hasShowdown ? 'SHOWDOWN' : 'SETTLEMENT';
}

function handleDealerDecision(
  state: RoundState,
  decision: 'pass' | 'kill' | 'concede' | 'compare'
): void {
  const player = currentPlayer(state);

  if (player.stage === 'waiting-counter-dealer') {
    if (decision === 'concede') {
      addResult(state, player.id, resolveSettlement({ type: 'open-pass-counter-concede' }));
      player.stage = 'resolved';
      advanceTarget(state);
      return;
    }
    if (decision === 'compare') {
      player.stage = 'pending-showdown';
      advanceTarget(state);
      return;
    }
    throw new Error('开牌过后被反攻时，庄家只能认罚或比牌。');
  }

  if (player.stage !== 'waiting-dealer') throw new Error('当前不是庄家的决策节点。');

  if (player.declaration === 'open') {
    if (decision !== 'pass' && decision !== 'kill') throw new Error('面对开牌只能过或杀。');
    player.dealerAction = decision;
    player.stage = 'waiting-player';
    state.phase = 'PLAYER_RESPONSE';
    return;
  }

  if (player.declaration === 'closed') {
    if (decision === 'concede') {
      addResult(state, player.id, resolveSettlement({
        type: 'closed-concede',
        closedMultiplier: state.closedMultiplier,
      }));
      player.stage = 'resolved';
      advanceTarget(state);
      return;
    }
    if (decision === 'kill') {
      player.dealerAction = 'kill';
      player.stage = 'waiting-player';
      state.phase = 'PLAYER_RESPONSE';
      return;
    }
    throw new Error('面对密牌只能认输或杀。');
  }

  throw new Error('当前闲家不需要庄家做此决策。');
}

function handlePlayerResponse(
  state: RoundState,
  response: 'accept' | 'counter',
  pair?: 'big' | 'small',
  revealCardIndex?: number
): void {
  const player = currentPlayer(state);
  if (player.stage !== 'waiting-player') throw new Error('当前不是闲家的响应节点。');

  if (response === 'accept') {
    const context: SettlementContext = player.declaration === 'open'
      ? player.dealerAction === 'pass'
        ? { type: 'open-pass-accept' }
        : { type: 'open-kill-accept' }
      : { type: 'closed-kill-accept', closedMultiplier: state.closedMultiplier };
    addResult(state, player.id, resolveSettlement(context));
    player.stage = 'resolved';
    advanceTarget(state);
    return;
  }

  if (player.declaration === 'open' && player.dealerAction === 'pass') {
    player.stage = 'waiting-counter-dealer';
    state.phase = 'DEALER_ACTION';
    return;
  }

  if (player.declaration === 'open' && player.dealerAction === 'kill') {
    if (!pair) throw new Error('开牌被杀后反攻必须选择大扑或小扑。');
    if (
      revealCardIndex === undefined ||
      !Number.isInteger(revealCardIndex) ||
      revealCardIndex < 0 ||
      revealCardIndex > 3
    ) {
      throw new Error('单扑反攻必须选择该扑中的一张牌作为公开标记。');
    }

    const hand = requireHand(player);
    const selectedPair = pair === 'big' ? hand.bigPair : hand.smallPair;
    const revealCard = player.cards[revealCardIndex];
    if (!selectedPair.cards.some((card) => sameCard(card, revealCard))) {
      throw new Error('反攻标记牌必须来自所选的大扑或小扑。');
    }

    player.counterPair = pair;
    player.counterRevealCardIndex = revealCardIndex;
    player.stage = 'pending-showdown';
    advanceTarget(state);
    return;
  }

  if (player.declaration === 'closed' && player.dealerAction === 'kill') {
    player.stage = 'pending-showdown';
    advanceTarget(state);
    return;
  }

  throw new Error('当前状态不能反攻。');
}

function resolveShowdown(state: RoundState): void {
  const dealerHand = requireHand(state.players[state.dealerId]);

  for (const player of nonDealerPlayers(state)) {
    if (player.stage !== 'pending-showdown') continue;
    const playerHand = requireHand(player);
    let context: SettlementContext;

    if (player.declaration === 'attack') {
      context = { type: 'attack', dealer: dealerHand, player: playerHand };
    } else if (player.declaration === 'closed') {
      context = { type: 'closed-kill-counter', dealer: dealerHand, player: playerHand };
    } else if (player.dealerAction === 'pass') {
      context = { type: 'open-pass-counter-showdown', dealer: dealerHand, player: playerHand };
    } else {
      context = {
        type: 'open-kill-counter',
        dealer: dealerHand,
        player: playerHand,
        pair: player.counterPair!,
      };
    }

    addResult(state, player.id, resolveSettlement(context));
    player.stage = 'resolved';
  }
}

function addResult(state: RoundState, playerId: string, settlement: Settlement): void {
  const loserId = settlement.loser === 'dealer'
    ? state.dealerId
    : settlement.loser === 'player'
      ? playerId
      : null;
  state.results.push({ ...settlement, playerId, loserId });
}

function currentPlayer(state: RoundState): PlayerRoundState {
  if (!state.currentTargetId) throw new Error('当前没有待处理闲家。');
  return requirePlayer(state, state.currentTargetId);
}

function nonDealerPlayers(state: RoundState): PlayerRoundState[] {
  return state.playerOrder
    .filter((id) => id !== state.dealerId)
    .map((id) => state.players[id]);
}

function requirePlayer(state: RoundState, playerId: string): PlayerRoundState {
  const player = state.players[playerId];
  if (!player) throw new Error(`玩家不存在：${playerId}`);
  return player;
}

function requireDealer(state: RoundState, actorId: string): void {
  if (actorId !== state.dealerId) throw new Error('该动作只能由庄家执行。');
}

function requirePhase(state: RoundState, phase: RoundPhase): void {
  if (state.phase !== phase) throw new Error(`当前阶段为 ${state.phase}，不能执行 ${phase} 阶段动作。`);
}

function requireHand(player: PlayerRoundState): HandEvaluation {
  if (!player.hand) throw new Error(`玩家 ${player.id} 尚未锁定组牌。`);
  return player.hand;
}

function asFourCards(cards: Card[]): [Card, Card, Card, Card] {
  if (cards.length !== 4) throw new Error('必须正好四张牌。');
  return [cards[0], cards[1], cards[2], cards[3]];
}

function sameCard(first: Card, second: Card): boolean {
  return first.rank === second.rank && first.suit === second.suit;
}
