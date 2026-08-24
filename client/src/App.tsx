import { useEffect, useState, type CSSProperties } from 'react';

import {
  UnresolvedRuleError,
  comparePair,
  evaluatePair,
} from '../../shared/game/rules';
import {
  createRound,
  dispatchRound,
  type PlayerRoundState,
  type RoundAction,
  type RoundResult,
  type RoundState,
} from '../../shared/game/state-machine';
import type { Card, Grouping, PairEvaluation, Rank, Suit } from '../../shared/game/types';

const SUITS: readonly Suit[] = ['spades', 'hearts', 'clubs', 'diamonds'];
const RANKS: readonly Rank[] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUIT_SYMBOL: Record<Suit, string> = {
  spades: '♠',
  hearts: '♥',
  clubs: '♣',
  diamonds: '♦',
};
const PHASE_LABEL: Record<RoundState['phase'], string> = {
  DEALING: '发牌',
  PAIRING: '组牌',
  DECLARING: '玩法选择',
  DEALER_ACTION: '庄家处理',
  PLAYER_RESPONSE: '闲家响应',
  SHOWDOWN: '最终比牌',
  SETTLEMENT: '结算',
  ROUND_END: '本局结束',
};

function createDeck(): Card[] {
  const deck = SUITS.flatMap((suit) => RANKS.map((rank) => ({ rank, suit })));
  for (let index = deck.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [deck[index], deck[swapIndex]] = [deck[swapIndex], deck[index]];
  }
  return deck;
}

function playerName(playerId: string): string {
  if (playerId === 'dealer') return '庄家';
  return `闲家${playerId.slice(1)}`;
}

function pairLabel(pair: PairEvaluation): string {
  return pair.type === 'leopard' ? `豹 ${pair.leopardRank}` : `${pair.point} 点`;
}

function isRed(card: Card): boolean {
  return card.suit === 'hearts' || card.suit === 'diamonds';
}

function sameCard(first: Card, second: Card): boolean {
  return first.rank === second.rank && first.suit === second.suit;
}

type PairSide = 'left' | 'right';

type TableActionFlash = {
  playerId: string;
  label: string;
  sequence: number;
};

function samePair(first: PairEvaluation, second: PairEvaluation): boolean {
  return first.cards.every((card) => second.cards.some((other) => sameCard(card, other)));
}

function pairRoleForSide(player: PlayerRoundState, side: PairSide): 'big' | 'small' {
  if (!player.hand) throw new Error('玩家尚未锁定组牌。');
  const pair = player.hand.pairs[side === 'left' ? 0 : 1];
  return samePair(pair, player.hand.bigPair) ? 'big' : 'small';
}

function sideForPairRole(player: PlayerRoundState, pair: 'big' | 'small'): PairSide {
  if (!player.hand) throw new Error('玩家尚未锁定组牌。');
  const selectedPair = pair === 'big' ? player.hand.bigPair : player.hand.smallPair;
  return samePair(player.hand.pairs[0], selectedPair) ? 'left' : 'right';
}

function cardIndexesForSide(player: PlayerRoundState, side: PairSide): number[] {
  if (!player.hand) return [];
  const selectedPair = player.hand.pairs[side === 'left' ? 0 : 1];
  return player.cards
    .map((card, index) => selectedPair.cards.some((pairCard) => sameCard(card, pairCard)) ? index : -1)
    .filter((index) => index >= 0);
}

function resultNeedsShowdown(result: RoundResult): boolean {
  return result.reason.includes('反攻成功') || result.reason.includes('反攻失败') || result.reason.includes('强攻');
}

function playerWasShowdown(state: RoundState, playerId: string): boolean {
  const result = state.results.find((item) => item.playerId === playerId);
  return Boolean(result && resultNeedsShowdown(result));
}

function shouldRevealCard(
  state: RoundState,
  viewerId: string,
  owner: PlayerRoundState,
  cardIndex: number
): boolean {
  if (viewerId === owner.id) return true;

  if (owner.id === state.dealerId) {
    return state.phase === 'SETTLEMENT' || state.phase === 'ROUND_END';
  }

  if (owner.declaration === 'open') return true;
  if (owner.declaration === 'attack' && owner.revealCardIndex === cardIndex) return true;
  if (owner.counterRevealCardIndex === cardIndex) return true;

  if ((state.phase === 'SETTLEMENT' || state.phase === 'ROUND_END') && playerWasShowdown(state, owner.id)) {
    return true;
  }

  return false;
}

function statusLabel(state: RoundState, player: PlayerRoundState): string {
  if (state.phase === 'DEALING') return `已发 ${player.cards.length}/4`;
  if (!player.hand) return '等待组牌';
  if (player.hand.isWaterFish) return '水鱼';
  if (player.stage === 'pending-showdown') return '等待 Showdown';
  if (player.stage === 'resolved') return '已结算';
  if (player.stage === 'waiting-dealer') return '等待庄家处理';
  if (player.stage === 'waiting-counter-dealer') return '反攻 · 等待庄家';
  if (player.stage === 'waiting-player') {
    return player.dealerAction === 'kill' ? '被杀 · 等待响应' : '庄家已过 · 等待响应';
  }
  if (player.declaration === 'open') return '已开牌';
  if (player.declaration === 'closed') return '密牌';
  if (player.declaration === 'attack') return '强攻';
  if (state.phase === 'DECLARING') return player.id === state.dealerId ? '庄家已组牌' : '等待玩法选择';
  return '已组牌';
}

function isActionable(state: RoundState, playerId: string): boolean {
  const player = state.players[playerId];
  if (state.phase === 'DEALING') return playerId === state.dealerId;
  if (state.phase === 'PAIRING') return !player.hand;
  if (state.phase === 'DECLARING') return playerId !== state.dealerId && !player.declaration && !player.hand?.isWaterFish;
  if (state.phase === 'DEALER_ACTION') return playerId === state.dealerId;
  if (state.phase === 'PLAYER_RESPONSE') return playerId === state.currentTargetId;
  if (state.phase === 'SHOWDOWN' || state.phase === 'SETTLEMENT') return playerId === state.dealerId;
  return false;
}

function CardView({ card, hidden = false, compact = false, marker }: {
  card?: Card;
  hidden?: boolean;
  compact?: boolean;
  marker?: string;
}) {
  if (!card || hidden) {
    return <div className={`playing-card card-back ${compact ? 'compact' : ''}`} aria-label="牌背" />;
  }

  return (
    <div className={`playing-card ${isRed(card) ? 'red' : ''} ${compact ? 'compact' : ''}`}>
      {marker && <span className="card-marker">{marker}</span>}
      <span className="card-rank">{card.rank}</span>
      <span className="card-suit">{SUIT_SYMBOL[card.suit]}</span>
    </div>
  );
}

function FanHand({ cards, compact = false }: { cards: Card[]; compact?: boolean }) {
  return (
    <div className={`fan-hand ${compact ? 'compact-fan' : ''}`} aria-label="四张手牌">
      {cards.map((card, index) => (
        <div
          className="fan-card"
          key={`${card.suit}-${card.rank}`}
          style={{ '--fan-index': index } as CSSProperties}
        >
          <CardView card={card} />
        </div>
      ))}
    </div>
  );
}

function PairSummary({ title, pair, showValue = true }: { title: string; pair: PairEvaluation; showValue?: boolean }) {
  return (
    <div className="pair-summary">
      <div className="pair-summary-title">
        <strong>{title}</strong>
        <span>{showValue ? pairLabel(pair) : pair.type === 'leopard' ? '豹' : ''}</span>
      </div>
      <div className="mini-cards">
        {pair.cards.map((card, index) => <CardView key={`${card.suit}-${card.rank}-${index}`} card={card} compact />)}
      </div>
    </div>
  );
}

function LockedGrouping({
  player,
  showSystemRole = false,
  showValue = false,
}: {
  player: PlayerRoundState;
  showSystemRole?: boolean;
  showValue?: boolean;
}) {
  if (!player.hand) return null;
  const leftRole = pairRoleForSide(player, 'left');
  const rightRole = pairRoleForSide(player, 'right');
  const roleLabel = (role: 'big' | 'small') => role === 'big' ? '大扑' : '小扑';

  return (
    <div className="locked-pairs">
      <PairSummary
        title={`左扑${showSystemRole ? `（系统判定：${roleLabel(leftRole)}）` : ''}`}
        pair={player.hand.pairs[0]}
        showValue={showValue}
      />
      <PairSummary
        title={`右扑${showSystemRole ? `（系统判定：${roleLabel(rightRole)}）` : ''}`}
        pair={player.hand.pairs[1]}
        showValue={showValue}
      />
    </div>
  );
}

function PlayerSeat({ state, viewerId, player, actionFlash, interactionSeat, dimmed }: {
  state: RoundState;
  viewerId: string;
  player: PlayerRoundState;
  actionFlash: TableActionFlash | null;
  interactionSeat: boolean;
  dimmed: boolean;
}) {
  const isDealer = player.id === state.dealerId;
  const actionable = isActionable(state, player.id);
  const simultaneousPhase = state.phase === 'PAIRING' || state.phase === 'DECLARING';
  const active = actionable && (!simultaneousPhase || player.id === viewerId);
  const isTarget = state.currentTargetId === player.id;
  const status = statusLabel(state, player);
  const showStatus = active;
  const declarationBadge = player.declaration === 'open'
    ? '开'
    : player.declaration === 'closed'
      ? '密'
      : player.declaration === 'attack'
        ? '强攻'
        : undefined;
  const pairs = player.hand
    ? (['left', 'right'] as const).map((side) => cardIndexesForSide(player, side))
    : undefined;

  return (
    <section className={`player-seat seat-${player.id} ${active ? 'active-seat' : ''} ${isTarget ? 'target-seat' : ''} ${interactionSeat ? 'interaction-seat' : ''} ${dimmed ? 'interaction-muted' : ''} ${isDealer ? 'dealer-seat' : ''}`}>
      {actionFlash?.playerId === player.id && (
        <div className="table-action-flash" key={actionFlash.sequence}>{actionFlash.label}</div>
      )}
      <div className="seat-heading">
        <div>
          <strong>{playerName(player.id)}</strong>
          {isDealer && <span className="role-badge">庄</span>}
        </div>
        {active && <span className="turn-dot">待操作</span>}
      </div>
      {showStatus && <div className="seat-status">{status}</div>}
      <div className="seat-table-state">
        <div className="seat-badges">
          {player.hand?.isWaterFish && <span className="seat-state-badge water">水鱼</span>}
          {declarationBadge && <span className={`seat-state-badge declaration-${player.declaration}`}>{declarationBadge}</span>}
          {player.dealerAction === 'kill' && <span className="seat-state-badge killed">杀</span>}
          {player.counterRevealCardIndex !== undefined && <span className="seat-state-badge countered">反攻</span>}
        </div>
        {pairs ? (
          <div className="seat-pairs">
            {pairs.map((indexes, pairIndex) => (
              <div className="seat-pair" key={pairIndex === 0 ? 'left' : 'right'}>
                {indexes.map((index) => (
                  <CardView
                    key={`${player.cards[index].suit}-${player.cards[index].rank}`}
                    card={player.cards[index]}
                    hidden={!shouldRevealCard(state, viewerId, player, index)}
                    compact
                    marker={player.counterRevealCardIndex === index ? '反攻' : player.revealCardIndex === index ? '强攻' : undefined}
                  />
                ))}
              </div>
            ))}
          </div>
        ) : (
          <div className="seat-cards">
            {player.cards.map((card, index) => (
              <CardView
                key={`${card.suit}-${card.rank}`}
                card={card}
                hidden={!shouldRevealCard(state, viewerId, player, index)}
                compact
              />
            ))}
            {Array.from({ length: 4 - player.cards.length }, (_, index) => (
              <div className="card-placeholder" key={`empty-${index}`} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function compareText(value: -1 | 0 | 1): string {
  if (value > 0) return '闲家赢';
  if (value < 0) return '闲家输';
  return '同级豹';
}

function ShowdownDetail({ state, result }: { state: RoundState; result: RoundResult }) {
  const dealer = state.players[state.dealerId];
  const player = state.players[result.playerId];
  if (!dealer.hand || !player.hand) return null;

  if (!resultNeedsShowdown(result)) {
    return (
      <div className="showdown-card">
        <div className="showdown-title"><strong>{playerName(player.id)}</strong><span>无需比牌</span></div>
        <p>{result.reason}</p>
      </div>
    );
  }

  try {
    if (player.counterPair) {
      const playerPair = player.counterPair === 'big' ? player.hand.bigPair : player.hand.smallPair;
      const dealerPair = player.counterPair === 'big' ? dealer.hand.bigPair : dealer.hand.smallPair;
      const playerSide = sideForPairRole(player, player.counterPair);
      const dealerSide = sideForPairRole(dealer, player.counterPair);
      const pairRole = player.counterPair === 'big' ? '大扑' : '小扑';
      const comparison = comparePair(playerPair, dealerPair);
      return (
        <div className="showdown-card">
          <div className="showdown-title">
            <strong>{playerName(player.id)}</strong>
            <span>单扑反攻 · {playerSide === 'left' ? '左扑' : '右扑'}</span>
          </div>
          <div className="compare-row">
            <span>闲家</span>
            <PairSummary title={`${playerSide === 'left' ? '左扑' : '右扑'}（${pairRole}）`} pair={playerPair} />
          </div>
          <div className="compare-row">
            <span>庄家</span>
            <PairSummary title={`${dealerSide === 'left' ? '左扑' : '右扑'}（${pairRole}）`} pair={dealerPair} />
          </div>
          <div className="comparison-result">系统实际比较：{pairRole} vs {pairRole} · {compareText(comparison)} · 不触发扁担庄家</div>
        </div>
      );
    }

    const big = comparePair(player.hand.bigPair, dealer.hand.bigPair);
    const small = comparePair(player.hand.smallPair, dealer.hand.smallPair);
    const shoulderDealer = (big > 0 && small < 0) || (big < 0 && small > 0);

    return (
      <div className="showdown-card">
        <div className="showdown-title">
          <strong>{playerName(player.id)}</strong>
          <span>{player.declaration === 'attack' ? '强攻' : '两扑总比牌'}</span>
        </div>
        <div className="showdown-side-grid">
          <div className="showdown-side-column">
            <span className="comparison-label">左扑</span>
            <PairSummary title={`闲家左扑（${pairRoleForSide(player, 'left') === 'big' ? '大扑' : '小扑'}）`} pair={player.hand.pairs[0]} />
            <PairSummary title={`庄家左扑（${pairRoleForSide(dealer, 'left') === 'big' ? '大扑' : '小扑'}）`} pair={dealer.hand.pairs[0]} />
          </div>
          <div className="showdown-side-column">
            <span className="comparison-label">右扑</span>
            <PairSummary title={`闲家右扑（${pairRoleForSide(player, 'right') === 'big' ? '大扑' : '小扑'}）`} pair={player.hand.pairs[1]} />
            <PairSummary title={`庄家右扑（${pairRoleForSide(dealer, 'right') === 'big' ? '大扑' : '小扑'}）`} pair={dealer.hand.pairs[1]} />
          </div>
        </div>
        <div className="system-comparison">
          <div><span>系统实际比较 · 大扑 vs 大扑</span><strong>{compareText(big)}</strong></div>
          <div><span>系统实际比较 · 小扑 vs 小扑</span><strong>{compareText(small)}</strong></div>
        </div>
        <div className="comparison-result">
          {shoulderDealer ? '触发扁担庄家' : '未触发扁担庄家'}
          {player.hand.isWaterFish || dealer.hand.isWaterFish ? ' · 水鱼特殊结算' : ''}
        </div>
      </div>
    );
  } catch (error) {
    if (error instanceof UnresolvedRuleError) {
      return (
        <div className="showdown-card unresolved-card">
          <strong>{playerName(player.id)}：该牌局需要补充花色规则</strong>
          <p>{error.message}</p>
        </div>
      );
    }
    throw error;
  }
}

export default function App() {
  const [playerCount, setPlayerCount] = useState(2);
  const [round, setRound] = useState<RoundState | null>(null);
  const [viewerId, setViewerId] = useState('dealer');
  const [pairingOrder, setPairingOrder] = useState<Record<string, number[]>>({});
  const [pairingSelectedIndex, setPairingSelectedIndex] = useState<number | undefined>();
  const [handoffTargetId, setHandoffTargetId] = useState<string | null>(null);
  const [attackReveal, setAttackReveal] = useState<Record<string, number>>({});
  const [counterSide, setCounterSide] = useState<PairSide>('left');
  const [counterReveal, setCounterReveal] = useState<number | undefined>();
  const [showdownRevealCount, setShowdownRevealCount] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [actionFlash, setActionFlash] = useState<TableActionFlash | null>(null);

  useEffect(() => {
    if (!actionFlash) return undefined;
    const timer = window.setTimeout(() => setActionFlash(null), 1050);
    return () => window.clearTimeout(timer);
  }, [actionFlash]);

  const startRound = () => {
    const ids = Array.from({ length: playerCount }, (_, index) => `p${index + 1}`);
    let nextRound = createRound({ dealerId: 'dealer', playerIds: ids, deck: createDeck(), closedMultiplier: 2 });
    for (const id of nextRound.playerOrder) {
      nextRound = dispatchRound(nextRound, {
        type: 'DEAL',
        actorId: 'dealer',
        targetId: id,
        count: 4,
      });
    }
    setRound(nextRound);
    setViewerId('dealer');
    setPairingOrder({});
    setPairingSelectedIndex(undefined);
    setHandoffTargetId(null);
    setAttackReveal({});
    setCounterSide('left');
    setCounterReveal(undefined);
    setShowdownRevealCount(0);
    setErrorMessage(null);
    setActionFlash(null);
  };

  const showActionFlash = (playerId: string, label: string) => {
    setActionFlash((current) => ({
      playerId,
      label,
      sequence: (current?.sequence ?? 0) + 1,
    }));
  };

  const nextViewerForRound = (state: RoundState, actorId: string): string | null => {
    if (state.phase === 'ROUND_END') return null;
    if (state.phase === 'DEALER_ACTION' || state.phase === 'SHOWDOWN' || state.phase === 'SETTLEMENT') {
      return state.dealerId;
    }
    if (state.phase === 'PLAYER_RESPONSE' && state.currentTargetId) {
      return state.currentTargetId;
    }

    const actorIndex = state.playerOrder.indexOf(actorId);
    const orderedIds = actorIndex >= 0
      ? [...state.playerOrder.slice(actorIndex + 1), ...state.playerOrder.slice(0, actorIndex + 1)]
      : state.playerOrder;
    return orderedIds.find((id) => isActionable(state, id)) ?? null;
  };

  const requestHandoff = (targetId: string) => {
    if (targetId === viewerId) return;
    setPairingSelectedIndex(undefined);
    setCounterReveal(undefined);
    setHandoffTargetId(targetId);
  };

  const acceptHandoff = () => {
    if (!handoffTargetId) return;
    setViewerId(handoffTargetId);
    setHandoffTargetId(null);
  };

  const dispatch = (action: RoundAction) => {
    if (!round) return;
    try {
      const nextRound = dispatchRound(round, action);
      setRound(nextRound);
      if (action.type === 'DECLARE') {
        showActionFlash(
          action.actorId,
          action.declaration === 'open' ? '开牌' : action.declaration === 'closed' ? '密牌' : '强攻'
        );
      } else if (action.type === 'DEALER_DECIDE') {
        const target = round.currentTargetId ? round.players[round.currentTargetId] : undefined;
        const label = action.decision === 'pass'
          ? '过'
          : action.decision === 'kill'
            ? '杀'
            : action.decision === 'compare'
              ? '比牌'
              : target?.stage === 'waiting-counter-dealer'
                ? '认罚'
                : '认输';
        showActionFlash(action.actorId, label);
      } else if (action.type === 'PLAYER_RESPOND') {
        const target = round.players[action.actorId];
        const label = action.response === 'counter'
          ? '反攻'
          : target.dealerAction === 'pass'
            ? '同意过'
            : '同意';
        showActionFlash(action.actorId, label);
      }
      if (action.type === 'SHOWDOWN') {
        const showdownCount = nextRound.results.filter(resultNeedsShowdown).length;
        setShowdownRevealCount(Math.min(1, showdownCount));
      }
      const nextViewerId = nextViewerForRound(nextRound, action.actorId);
      if (nextViewerId && nextViewerId !== viewerId) {
        requestHandoff(nextViewerId);
      }
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : '操作失败。');
    }
  };

  const viewer = round?.players[viewerId];

  const renderActionPanel = () => {
    if (!round || !viewer) return null;

    if (round.phase === 'DEALING') return <p className="action-hint">系统正在自动发牌。</p>;

    if (round.phase === 'PAIRING') {
      if (viewer.hand) return <p className="action-hint">你已确认组牌。切换到尚未组牌的玩家继续。</p>;
      if (viewer.cards.length !== 4) return <p className="action-hint">当前玩家还没有 4 张牌。</p>;
      const order = pairingOrder[viewer.id] ?? [0, 1, 2, 3];
      const grouping = [[order[0], order[1]], [order[2], order[3]]] as Grouping;
      const leftPreview = evaluatePair(viewer.cards[order[0]], viewer.cards[order[1]]);
      const rightPreview = evaluatePair(viewer.cards[order[2]], viewer.cards[order[3]]);
      const isWaterFish = leftPreview?.type === 'leopard' && rightPreview?.type === 'leopard';
      const selectForSwap = (position: number) => {
        if (pairingSelectedIndex === undefined) {
          setPairingSelectedIndex(position);
          return;
        }
        if (pairingSelectedIndex === position) {
          setPairingSelectedIndex(undefined);
          return;
        }
        setPairingOrder((value) => {
          const next = [...(value[viewer.id] ?? [0, 1, 2, 3])];
          [next[pairingSelectedIndex], next[position]] = [next[position], next[pairingSelectedIndex]];
          return { ...value, [viewer.id]: next };
        });
        setPairingSelectedIndex(undefined);
      };
      return (
        <>
          <div className="action-title">{playerName(viewer.id)} · 摆两扑</div>
          <p className="pairing-instruction">左边两张一扑，右边两张一扑。点两张牌即可交换位置。</p>
          <div className="direct-pairing-hand" aria-label="调整四张牌的分扑位置">
            {order.map((cardIndex, position) => (
              <button
                key={`${viewer.cards[cardIndex].suit}-${viewer.cards[cardIndex].rank}`}
                className={pairingSelectedIndex === position ? 'selected' : ''}
                onClick={() => selectForSwap(position)}
                aria-label={`第${position + 1}张牌 ${viewer.cards[cardIndex].rank}，点击交换位置`}
              >
                <CardView card={viewer.cards[cardIndex]} />
              </button>
            ))}
          </div>
          <div className="direct-pairing-labels" aria-hidden="true">
            <span>左扑{leftPreview.type === 'leopard' ? ' · 豹' : ''}</span>
            <span>右扑{rightPreview.type === 'leopard' ? ' · 豹' : ''}</span>
          </div>
          {isWaterFish && <span className="water-fish-badge">水鱼</span>}
          <button
            className="confirm-button"
            onClick={() => dispatch({ type: 'LOCK_HAND', actorId: viewer.id, grouping })}
          >
            摆好了
          </button>
        </>
      );
    }

    if (round.phase === 'DECLARING') {
      if (viewerId === round.dealerId) return <p className="action-hint">等待闲家完成玩法选择。</p>;
      if (viewer.hand?.isWaterFish) return <p className="action-hint">水鱼已进入特殊结算，无需选择玩法。</p>;
      if (viewer.declaration) return <p className="action-hint">玩法已确认。切换到其他待操作玩家。</p>;
      return (
        <>
          <div className="action-title">{playerName(viewer.id)} · 选择玩法</div>
          <div className="primary-actions three-actions">
            <button onClick={() => dispatch({ type: 'DECLARE', actorId: viewer.id, declaration: 'open' })}>开牌</button>
            <button onClick={() => dispatch({ type: 'DECLARE', actorId: viewer.id, declaration: 'closed' })}>密牌</button>
          </div>
          <div className="attack-picker">
            <span>强攻公开牌：</span>
            <div className="selectable-cards">
              {viewer.cards.map((card, index) => (
                <button key={`${card.suit}-${card.rank}`} className={attackReveal[viewer.id] === index ? 'selected-card' : ''} onClick={() => setAttackReveal((value) => ({ ...value, [viewer.id]: index }))}>
                  <CardView card={card} compact />
                </button>
              ))}
            </div>
            <button
              className="danger-action"
              disabled={attackReveal[viewer.id] === undefined}
              onClick={() => dispatch({
                type: 'DECLARE',
                actorId: viewer.id,
                declaration: 'attack',
                revealCardIndex: attackReveal[viewer.id],
              })}
            >
              强攻
            </button>
          </div>
        </>
      );
    }

    if (round.phase === 'DEALER_ACTION') {
      const target = round.currentTargetId ? round.players[round.currentTargetId] : null;
      if (!target) return null;
      if (viewerId !== round.dealerId) return <p className="action-hint">当前轮到庄家处理 {playerName(target.id)}。</p>;
      if (target.stage === 'waiting-counter-dealer') {
        return (
          <>
            <div className="action-title">{playerName(target.id)} 过后反攻</div>
            <div className="primary-actions">
              <button onClick={() => dispatch({ type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'concede' })}>认罚 1 单位</button>
              <button className="danger-action" onClick={() => dispatch({ type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'compare' })}>坚持比牌</button>
            </div>
          </>
        );
      }
      return (
        <>
          <div className="action-title">庄家处理 {playerName(target.id)} · {target.declaration === 'open' ? '开牌' : '密牌'}</div>
          <div className="primary-actions">
            {target.declaration === 'open' ? (
              <>
                <button onClick={() => dispatch({ type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'pass' })}>过</button>
                <button className="danger-action" onClick={() => dispatch({ type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'kill' })}>杀</button>
              </>
            ) : (
              <>
                <button onClick={() => dispatch({ type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'concede' })}>认输</button>
                <button className="danger-action" onClick={() => dispatch({ type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'kill' })}>杀</button>
              </>
            )}
          </div>
        </>
      );
    }

    if (round.phase === 'PLAYER_RESPONSE') {
      const target = round.currentTargetId ? round.players[round.currentTargetId] : null;
      if (!target) return null;
      if (viewerId !== target.id) return <p className="action-hint">当前轮到 {playerName(target.id)} 响应。</p>;

      if (target.declaration === 'open' && target.dealerAction === 'kill') {
        const indexes = cardIndexesForSide(target, counterSide);
        const internalPair = pairRoleForSide(target, counterSide);
        return (
          <>
            <div className="action-title">开牌被杀 · {playerName(target.id)} 响应</div>
            <div className="primary-actions">
              <button onClick={() => dispatch({ type: 'PLAYER_RESPOND', actorId: target.id, response: 'accept' })}>同意 · -1</button>
            </div>
            <div className="counter-panel">
              <span>或选择单扑反攻：</span>
              <div className="target-tabs">
                <button className={counterSide === 'left' ? 'selected' : ''} onClick={() => { setCounterSide('left'); setCounterReveal(undefined); }}>反攻左扑</button>
                <button className={counterSide === 'right' ? 'selected' : ''} onClick={() => { setCounterSide('right'); setCounterReveal(undefined); }}>反攻右扑</button>
              </div>
              <div className="selectable-cards">
                {indexes.map((index) => (
                  <button key={index} className={counterReveal === index ? 'selected-card' : ''} onClick={() => setCounterReveal(index)}>
                    <CardView card={target.cards[index]} compact marker={counterReveal === index ? '反攻标记' : undefined} />
                  </button>
                ))}
              </div>
              <button
                className="danger-action"
                disabled={counterReveal === undefined}
                onClick={() => dispatch({
                  type: 'PLAYER_RESPOND',
                  actorId: target.id,
                  response: 'counter',
                  pair: internalPair,
                  revealCardIndex: counterReveal,
                })}
              >
                确认反攻 · 4 倍
              </button>
            </div>
          </>
        );
      }

      const passOpen = target.declaration === 'open' && target.dealerAction === 'pass';
      return (
        <>
          <div className="action-title">{playerName(target.id)} 响应</div>
          <div className="primary-actions">
            <button onClick={() => dispatch({ type: 'PLAYER_RESPOND', actorId: target.id, response: 'accept' })}>
              {passOpen ? '同意过' : '同意'}
            </button>
            <button className="danger-action" onClick={() => dispatch({ type: 'PLAYER_RESPOND', actorId: target.id, response: 'counter' })}>反攻</button>
          </div>
        </>
      );
    }

    if (round.phase === 'SHOWDOWN') {
      return viewerId === round.dealerId ? (
        <>
          <div className="action-title">所有决策完成</div>
          <p className="action-hint">现在统一翻开庄家牌并完成所有待比牌对局。</p>
          <button className="confirm-button" onClick={() => dispatch({ type: 'SHOWDOWN', actorId: 'dealer' })}>开始最终 Showdown</button>
        </>
      ) : <p className="action-hint">请切换到庄家身份开始最终 Showdown。</p>;
    }

    if (round.phase === 'SETTLEMENT') {
      const showdownResults = round.results.filter(resultNeedsShowdown);
      if (viewerId === round.dealerId && showdownRevealCount < showdownResults.length) {
        const nextResult = showdownResults[showdownRevealCount];
        return (
          <>
            <div className="action-title">Showdown · 逐家翻牌</div>
            <p className="action-hint">庄家牌已经公开。按顺序翻开待比牌闲家，查看两扑结果后再进入最终结算。</p>
            <button className="confirm-button" onClick={() => setShowdownRevealCount((value) => value + 1)}>
              翻开 {playerName(nextResult.playerId)}
            </button>
          </>
        );
      }
      return viewerId === round.dealerId ? (
        <button className="confirm-button" onClick={() => dispatch({ type: 'COMPLETE_ROUND', actorId: 'dealer' })}>确认结算 · 结束本局</button>
      ) : <p className="action-hint">结算已生成，可切换庄家确认结束本局。</p>;
    }

    return <p className="action-hint">本局已结束。点击顶部“开始新一局”继续。</p>;
  };

  return (
    <main className="app-shell">
      <header className={`topbar ${round ? 'compact-topbar' : ''}`}>
        <div>
          {!round && <span className="eyebrow">单机试玩 MVP</span>}
          <h1>水鱼牌桌</h1>
        </div>
        <div className="round-controls">
          <label>
            闲家
            <select value={playerCount} onChange={(event) => setPlayerCount(Number(event.target.value))} disabled={Boolean(round && round.phase !== 'ROUND_END')}>
              {[2, 3, 4].map((count) => <option key={count} value={count}>{count} 人</option>)}
            </select>
          </label>
          <button onClick={startRound}>{round ? '开始新一局' : '创建模拟游戏'}</button>
        </div>
      </header>

      {!round ? (
        <section className="welcome-panel">
          <div className="welcome-icon">♠</div>
          <h2>一台浏览器，模拟一庄多闲</h2>
          <p>先选择 2～4 名闲家，然后创建模拟游戏。通过身份切换完成一整局。</p>
          <button onClick={startRound}>创建模拟游戏</button>
        </section>
      ) : (
        <>
          <section className="table-toolbar">
            <div className="table-phase">
              <strong>{PHASE_LABEL[round.phase]}</strong>
              {round.currentTargetId && <span>· {playerName(round.currentTargetId)}</span>}
            </div>
            <div className="current-holder">
              <span>当前拿手机</span>
              <strong>{playerName(viewerId)}</strong>
            </div>
          </section>

          {errorMessage && (
            <div className="error-banner">
              <strong>{errorMessage.includes('花色') ? '该牌局需要补充花色规则' : '当前操作无法执行'}</strong>
              <span>{errorMessage}</span>
            </div>
          )}

          <section className={`game-table player-count-${round.playerOrder.length - 1}`}>
            <div className="table-logo">
              <span>水鱼</span>
            </div>
            {round.playerOrder.map((id) => {
              const interactionFocused = (
                round.phase === 'DEALER_ACTION' || round.phase === 'PLAYER_RESPONSE'
              ) && Boolean(round.currentTargetId);
              const interactionSeat = interactionFocused && (
                id === round.dealerId || id === round.currentTargetId
              );
              const dimmed = interactionFocused
                && !interactionSeat
                && actionFlash?.playerId !== id;

              return (
                <PlayerSeat
                  key={id}
                  state={round}
                  viewerId={viewerId}
                  player={round.players[id]}
                  actionFlash={actionFlash}
                  interactionSeat={interactionSeat}
                  dimmed={dimmed}
                />
              );
            })}
          </section>

          {(round.phase === 'SETTLEMENT' || round.phase === 'ROUND_END') && (
            <section className="results-panel">
              <div className="panel-heading">
                <div>
                  <span className="eyebrow">Showdown / Settlement</span>
                  <h2>{round.results.some(resultNeedsShowdown) && showdownRevealCount < round.results.filter(resultNeedsShowdown).length ? '最终翻牌' : '本局结算'}</h2>
                </div>
              </div>

              {round.players[round.dealerId].hand && round.results.some(resultNeedsShowdown) && (
                <div className="showdown-dealer">
                  <span className="eyebrow">庄家已开牌</span>
                  <FanHand cards={round.players[round.dealerId].cards} compact />
                  <LockedGrouping player={round.players[round.dealerId]} showSystemRole showValue />
                </div>
              )}

              {round.results.some(resultNeedsShowdown) && (
                <div className="showdown-list">
                  {round.results.filter(resultNeedsShowdown).slice(0, showdownRevealCount).map((result) => (
                    <ShowdownDetail key={result.playerId} state={round} result={result} />
                  ))}
                </div>
              )}

              {(round.phase === 'ROUND_END' || showdownRevealCount >= round.results.filter(resultNeedsShowdown).length) && (
                <>
                  <div className="settlement-list">
                    {round.results.map((result) => {
                      const score = result.loserId === null ? 0 : result.loserId === result.playerId ? -result.multiplier : result.multiplier;
                      return (
                        <div className="settlement-row" key={`settlement-${result.playerId}`}>
                          <div>
                            <strong>{playerName(result.playerId)}</strong>
                            <span>{result.reason}</span>
                          </div>
                          <strong className={score > 0 ? 'positive' : score < 0 ? 'negative' : ''}>{score > 0 ? '+' : ''}{score}</strong>
                        </div>
                      );
                    })}
                  </div>
                  <p className="unit-note">以上数值均为“惩罚单位”，不绑定真实饮酒量。</p>
                </>
              )}
            </section>
          )}

          <section className={`player-dock ${round.phase === 'PAIRING' ? 'pairing-dock' : ''}`}>
            {viewer && round.phase !== 'PAIRING' && (
              <div className="player-dock-hand">
                <div className="dock-player-label">
                  <strong>{playerName(viewer.id)}</strong>
                  <span>{statusLabel(round, viewer)}</span>
                </div>
                {viewer.hand ? <LockedGrouping player={viewer} /> : <FanHand cards={viewer.cards} compact />}
                {viewer.hand?.isWaterFish && <span className="water-fish-badge">水鱼</span>}
              </div>
            )}
            <div className="action-panel">
              {renderActionPanel()}
            </div>
          </section>

          {handoffTargetId && (
            <section className="handoff-screen" aria-modal="true" role="dialog" aria-labelledby="handoff-title">
              <div className="handoff-card">
                <span className="handoff-kicker">轮到下一位</span>
                <h2 id="handoff-title">把手机交给 {playerName(handoffTargetId)}</h2>
                <p>牌面已遮住。其他人不要看屏幕。</p>
                <button onClick={acceptHandoff}>我是 {playerName(handoffTargetId)} · 查看手牌</button>
              </div>
            </section>
          )}
        </>
      )}
    </main>
  );
}
