import type { Card } from './types.js';
import type { PlayerRoundState, RoundResult, RoundState } from './state-machine.js';

export type ClientRoundState = RoundState & {
  lockedPlayerIds: string[];
  waterFishPlayerIds: string[];
};

const HIDDEN_CARD: Card = { rank: 'A', suit: 'spades' };

function wasCompared(result: RoundResult): boolean {
  return result.reason.includes('反攻成功')
    || result.reason.includes('反攻失败')
    || result.reason.includes('强攻');
}

function cardIsPublic(state: RoundState, player: PlayerRoundState, cardIndex: number): boolean {
  const comparedResult = state.results.find((item) => item.playerId === player.id && wasCompared(item));
  const dealerHasCompared = state.results.some(wasCompared);

  if (player.id === state.dealerId && dealerHasCompared) return true;
  if (comparedResult) return true;
  if (player.declaration === 'open') return true;
  if (player.declaration === 'attack' && player.revealCardIndex === cardIndex) return true;
  if (player.counterRevealCardIndex === cardIndex) return true;

  if (state.phase === 'SETTLEMENT' || state.phase === 'ROUND_END') {
    if (player.id === state.dealerId) return true;
    const result = state.results.find((item) => item.playerId === player.id);
    return Boolean(result && wasCompared(result));
  }

  return false;
}

/**
 * Build the only round shape that may leave the server. Hidden cards are replaced,
 * the deck is removed, and a hand evaluation is sent only when all four cards are visible.
 */
export function createRoundView(state: RoundState, viewerId: string): ClientRoundState {
  const players = Object.fromEntries(state.playerOrder.map((playerId) => {
    const player = state.players[playerId];
    const ownCards = playerId === viewerId;
    const visibility = player.cards.map((_, index) => ownCards || cardIsPublic(state, player, index));
    const allCardsVisible = visibility.length === 4 && visibility.every(Boolean);

    return [playerId, {
      ...structuredClone(player),
      cards: player.cards.map((card, index) => visibility[index] ? card : HIDDEN_CARD),
      hand: allCardsVisible ? structuredClone(player.hand) : undefined,
    } satisfies PlayerRoundState];
  }));

  return {
    ...structuredClone(state),
    deck: [],
    players,
    lockedPlayerIds: state.playerOrder.filter((id) => Boolean(state.players[id].hand)),
    waterFishPlayerIds: state.phase === 'PAIRING'
      ? state.playerOrder.filter((id) => id === viewerId && state.players[id].hand?.isWaterFish)
      : state.playerOrder.filter((id) => state.players[id].hand?.isWaterFish),
  };
}
