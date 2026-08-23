export type Suit = 'spades' | 'hearts' | 'clubs' | 'diamonds';

export type Rank =
  | 'A'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | '10'
  | 'J'
  | 'Q'
  | 'K';

export type Card = {
  rank: Rank;
  suit: Suit;
};

export type PairEvaluation = {
  cards: readonly [Card, Card];
  type: 'leopard' | 'point';
  point?: number;
  leopardRank?: Rank;
};

export type Grouping = readonly [
  readonly [0 | 1 | 2 | 3, 0 | 1 | 2 | 3],
  readonly [0 | 1 | 2 | 3, 0 | 1 | 2 | 3]
];

export type HandEvaluation = {
  cards: readonly [Card, Card, Card, Card];
  pairs: readonly [PairEvaluation, PairEvaluation];
  bigPair: PairEvaluation;
  smallPair: PairEvaluation;
  isWaterFish: boolean;
};

export type Comparison = -1 | 0 | 1;

export type PointTieBreaker = (
  first: PairEvaluation,
  second: PairEvaluation
) => Comparison;

export type Settlement = {
  loser: 'dealer' | 'player' | null;
  multiplier: number;
  reason: string;
};

