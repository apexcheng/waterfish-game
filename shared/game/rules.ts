import type {
  Card,
  Comparison,
  Grouping,
  HandEvaluation,
  PairEvaluation,
  PointTieBreaker,
  Rank,
  Settlement,
} from './types.js';

const RANK_POINT: Record<Rank, number> = {
  A: 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  '10': 10,
  J: 0,
  Q: 0,
  K: 0,
};

const LEOPARD_RANK: Record<Rank, number> = {
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  '10': 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
};

export const GROUPINGS: readonly Grouping[] = [
  [[0, 1], [2, 3]],
  [[0, 2], [1, 3]],
  [[0, 3], [1, 2]],
];

export class UnresolvedRuleError extends Error {}

export function cardPoint(card: Card): number {
  return RANK_POINT[card.rank];
}

export function calculatePoint(cardA: Card, cardB: Card): number {
  const sum = cardPoint(cardA) + cardPoint(cardB);
  if (sum === 0) return 0;
  if (sum % 10 === 0) return 10;
  return sum % 10;
}

export function evaluatePair(cardA: Card, cardB: Card): PairEvaluation {
  if (cardA.rank === cardB.rank) {
    return {
      cards: [cardA, cardB],
      type: 'leopard',
      leopardRank: cardA.rank,
    };
  }

  return {
    cards: [cardA, cardB],
    type: 'point',
    point: calculatePoint(cardA, cardB),
  };
}

export function comparePair(
  first: PairEvaluation,
  second: PairEvaluation,
  pointTieBreaker?: PointTieBreaker
): Comparison {
  if (first.type !== second.type) {
    return first.type === 'leopard' ? 1 : -1;
  }

  if (first.type === 'leopard' && second.type === 'leopard') {
    const firstRank = LEOPARD_RANK[first.leopardRank!];
    const secondRank = LEOPARD_RANK[second.leopardRank!];
    return Math.sign(firstRank - secondRank) as Comparison;
  }

  const pointDiff = first.point! - second.point!;
  if (pointDiff !== 0) return Math.sign(pointDiff) as Comparison;

  if (!pointTieBreaker) {
    throw new UnresolvedRuleError(
      '同点点数牌需要比较花色；花色顺序已确认，但一扑两张牌具体如何参与花色比较尚未确认。'
    );
  }

  return pointTieBreaker(first, second);
}

export function arrangeHand(
  cards: readonly [Card, Card, Card, Card],
  grouping: Grouping,
  pointTieBreaker?: PointTieBreaker
): HandEvaluation {
  const indexes = grouping.flat();
  if (new Set(indexes).size !== 4) {
    throw new Error('组牌必须且只能使用四张牌各一次。');
  }

  const first = evaluatePair(cards[grouping[0][0]], cards[grouping[0][1]]);
  const second = evaluatePair(cards[grouping[1][0]], cards[grouping[1][1]]);
  const order = comparePair(first, second, pointTieBreaker);

  return {
    cards,
    pairs: [first, second],
    bigPair: order >= 0 ? first : second,
    smallPair: order >= 0 ? second : first,
    isWaterFish: first.type === 'leopard' && second.type === 'leopard',
  };
}

export function compareWholeHand(
  player: HandEvaluation,
  dealer: HandEvaluation,
  pointTieBreaker?: PointTieBreaker
): 'player' | 'dealer' {
  const big = comparePair(player.bigPair, dealer.bigPair, pointTieBreaker);
  const small = comparePair(player.smallPair, dealer.smallPair, pointTieBreaker);

  // 扁担庄家：一胜一负归庄。相同豹子返回 tie，此时看另一扑；
  // 两扑都 tie 仍归庄。
  if (big < 0 || small < 0) return 'dealer';
  if (big > 0 || small > 0) return 'player';
  return 'dealer';
}

export function compareCounterPair(
  player: HandEvaluation,
  dealer: HandEvaluation,
  pair: 'big' | 'small',
  pointTieBreaker?: PointTieBreaker
): 'player' | 'dealer' {
  const result = comparePair(
    pair === 'big' ? player.bigPair : player.smallPair,
    pair === 'big' ? dealer.bigPair : dealer.smallPair,
    pointTieBreaker
  );

  return result > 0 ? 'player' : 'dealer';
}

export type SettlementContext =
  | { type: 'water-fish'; dealer: HandEvaluation; player: HandEvaluation }
  | { type: 'open-pass-accept' }
  | { type: 'open-pass-counter-concede' }
  | {
      type: 'open-pass-counter-showdown';
      dealer: HandEvaluation;
      player: HandEvaluation;
    }
  | { type: 'open-kill-accept' }
  | {
      type: 'open-kill-counter';
      dealer: HandEvaluation;
      player: HandEvaluation;
      pair: 'big' | 'small';
    }
  | { type: 'closed-concede'; closedMultiplier?: number }
  | { type: 'closed-kill-accept'; closedMultiplier?: number }
  | {
      type: 'closed-kill-counter';
      dealer: HandEvaluation;
      player: HandEvaluation;
    }
  | { type: 'attack'; dealer: HandEvaluation; player: HandEvaluation };

export function resolveSettlement(
  context: SettlementContext,
  pointTieBreaker?: PointTieBreaker
): Settlement {
  switch (context.type) {
    case 'water-fish':
      if (context.dealer.isWaterFish) {
        return { loser: 'player', multiplier: 4, reason: '庄家水鱼' };
      }
      if (context.player.isWaterFish) {
        return { loser: 'dealer', multiplier: 4, reason: '闲家水鱼' };
      }
      throw new Error('water-fish 结算要求至少一方为水鱼。');

    case 'open-pass-accept':
      return { loser: null, multiplier: 0, reason: '开牌过牌，闲家同意' };

    case 'open-pass-counter-concede':
      return { loser: 'dealer', multiplier: 1, reason: '开牌过后反攻，庄家认罚' };

    case 'open-pass-counter-showdown': {
      const winner = compareWholeHand(context.player, context.dealer, pointTieBreaker);
      return winner === 'player'
        ? { loser: 'dealer', multiplier: 1, reason: '开牌过后反攻成功' }
        : { loser: 'player', multiplier: 4, reason: '开牌过后反攻失败' };
    }

    case 'open-kill-accept':
      return { loser: 'player', multiplier: 1, reason: '开牌被杀，闲家同意' };

    case 'open-kill-counter': {
      const winner = compareCounterPair(
        context.player,
        context.dealer,
        context.pair,
        pointTieBreaker
      );
      return {
        loser: winner === 'player' ? 'dealer' : 'player',
        multiplier: 4,
        reason: winner === 'player' ? '开牌单扑反攻成功' : '开牌单扑反攻失败',
      };
    }

    case 'closed-concede':
      return {
        loser: 'dealer',
        multiplier: context.closedMultiplier ?? 2,
        reason: '密牌，庄家认输',
      };

    case 'closed-kill-accept':
      return {
        loser: 'player',
        multiplier: context.closedMultiplier ?? 2,
        reason: '密牌被杀，闲家同意',
      };

    case 'closed-kill-counter': {
      const winner = compareWholeHand(context.player, context.dealer, pointTieBreaker);
      return {
        loser: winner === 'player' ? 'dealer' : 'player',
        multiplier: 4,
        reason: winner === 'player' ? '密牌反攻成功' : '密牌反攻失败',
      };
    }

    case 'attack': {
      const winner = compareWholeHand(context.player, context.dealer, pointTieBreaker);
      return {
        loser: winner === 'player' ? 'dealer' : 'player',
        multiplier: 3,
        reason: winner === 'player' ? '强攻成功' : '强攻失败',
      };
    }
  }
}

