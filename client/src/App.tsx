import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';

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
import { createRoundView, type ClientRoundState } from '../../shared/game/view';
import { beginTableRound, recordTableAction, type TableEvent, type TableHistory } from '../../shared/game/table-history';
import { DealerDeck } from './DealerDeck';
import { TableExperience, HandoffPeek } from './TableExperience';
import { RoomInvite, SeatCoaster, SeatReactions, TableSlip } from './TableExtras';
import { unlockTableSound } from './table-sound';
import { invitedRoom, savedSession, rememberSession, forgetSession, catchupText } from './room-session';
import type {
  ClientToServerEvents,
  RoomReply,
  RoomSession,
  RoomView,
  RoomReaction,
  ReactionKind,
  ServerToClientEvents,
} from '../../shared/room/protocol';
import type { Card, Grouping, PairEvaluation, Rank, Suit } from '../../shared/game/types';

const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(
  import.meta.env.VITE_SERVER_URL || undefined,
  { autoConnect: false }
);

const SUITS: readonly Suit[] = ['spades', 'hearts', 'clubs', 'diamonds'];
const RANKS: readonly Rank[] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUIT_SYMBOL: Record<Suit, string> = {
  spades: '♠',
  hearts: '♥',
  clubs: '♣',
  diamonds: '♦',
};
const SUIT_NAME: Record<Suit, string> = {
  spades: '黑桃',
  hearts: '红桃',
  clubs: '梅花',
  diamonds: '方块',
};
const PHASE_LABEL: Record<RoundState['phase'], string> = {
  DEALING: '发牌',
  PAIRING: '组牌',
  DECLARING: '玩法选择',
  DEALER_ACTION: '庄家处理',
  PLAYER_RESPONSE: '闲家响应',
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

function hasLockedHand(state: RoundState | ClientRoundState, player: PlayerRoundState): boolean {
  return 'lockedPlayerIds' in state
    ? state.lockedPlayerIds.includes(player.id)
    : Boolean(player.hand);
}

function isWaterFish(state: RoundState | ClientRoundState, player: PlayerRoundState): boolean {
  return 'waterFishPlayerIds' in state
    ? state.waterFishPlayerIds.includes(player.id)
    : Boolean(player.hand?.isWaterFish);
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

function cardIndexesForSide(player: PlayerRoundState, side: PairSide): number[] {
  if (!player.hand) return [];
  const selectedPair = player.hand.pairs[side === 'left' ? 0 : 1];
  return player.cards
    .map((card, index) => selectedPair.cards.some((pairCard) => sameCard(card, pairCard)) ? index : -1)
    .filter((index) => index >= 0);
}

function resultWasCompared(result: RoundResult): boolean {
  return result.reason.includes('反攻成功') || result.reason.includes('反攻失败') || result.reason.includes('强攻');
}

function playerWasCompared(state: RoundState, playerId: string): boolean {
  const result = state.results.find((item) => item.playerId === playerId);
  return Boolean(result && resultWasCompared(result));
}

function drinkTotalForPlayer(state: RoundState | ClientRoundState, playerId: string): number {
  return state.results.reduce((total, result) => result.loserId === playerId ? total + result.multiplier : total, 0);
}

function drinkAmountLabel(amount: number): string {
  if (amount === 0.5) return '半杯';
  if (Number.isInteger(amount)) return `${amount}杯`;
  return `${amount}杯`;
}

function shouldRevealCard(
  state: RoundState,
  viewerId: string,
  owner: PlayerRoundState,
  cardIndex: number
): boolean {
  if (viewerId === owner.id) return true;

  if (owner.id === state.dealerId) {
    if (state.results.some(resultWasCompared)) return true;
    return state.phase === 'SETTLEMENT' || state.phase === 'ROUND_END';
  }

  if (owner.declaration === 'open') return true;
  if (owner.declaration === 'attack' && owner.revealCardIndex === cardIndex) return true;
  if (owner.counterRevealCardIndex === cardIndex) return true;

  if (playerWasCompared(state, owner.id)) {
    return true;
  }

  return false;
}

function statusLabel(state: RoundState | ClientRoundState, player: PlayerRoundState): string {
  if (state.phase === 'DEALING') return `已发 ${player.cards.length}/4`;
  if (!hasLockedHand(state, player)) return '等待组牌';
  if (isWaterFish(state, player)) return '水鱼';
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

function isActionable(state: RoundState | ClientRoundState, playerId: string): boolean {
  const player = state.players[playerId];
  if (state.phase === 'DEALING') return playerId === state.dealerId;
  if (state.phase === 'PAIRING') return !hasLockedHand(state, player);
  if (state.phase === 'DECLARING') return playerId !== state.dealerId && !player.declaration && !isWaterFish(state, player);
  if (state.phase === 'DEALER_ACTION') return playerId === state.dealerId;
  if (state.phase === 'PLAYER_RESPONSE') return playerId === state.currentTargetId;
  if (state.phase === 'SETTLEMENT') return playerId === state.dealerId;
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

function PairingHand({ cards, selectedPosition, onSelect, onSwap }: {
  cards: Card[];
  selectedPosition?: number;
  onSelect: (position: number) => void;
  onSwap: (from: number, to: number) => void;
}) {
  type CardPointerEvent = PointerEvent<HTMLButtonElement>;
  const pointer = useRef<{ id: number; from: number; startX: number; startY: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const [drag, setDrag] = useState<{ from: number; x: number; y: number; target?: number } | null>(null);

  function dropPosition(event: CardPointerEvent): number | undefined {
    const source = event.currentTarget;
    const hits = source.ownerDocument.elementsFromPoint(event.clientX, event.clientY);
    for (const hit of hits) {
      const button = hit.closest<HTMLButtonElement>('button[data-pairing-position]');
      if (button && button !== source && button.parentElement === source.parentElement) {
        return Number(button.dataset.pairingPosition);
      }
    }
    return undefined;
  }

  function startPointer(event: CardPointerEvent, from: number) {
    if (!event.isPrimary || event.button !== 0 || pointer.current) return;
    suppressClick.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = { id: event.pointerId, from, startX: event.clientX, startY: event.clientY, moved: false };
  }

  function movePointer(event: CardPointerEvent) {
    const active = pointer.current;
    if (!active || active.id !== event.pointerId) return;
    const x = event.clientX - active.startX;
    const y = event.clientY - active.startY;
    if (!active.moved && Math.hypot(x, y) < 6) return;
    active.moved = true;
    suppressClick.current = true;
    setDrag({ from: active.from, x, y, target: dropPosition(event) });
  }

  function finishPointer(event: CardPointerEvent, commit: boolean) {
    const active = pointer.current;
    if (!active || active.id !== event.pointerId) return;
    pointer.current = null;
    setDrag(null);
    if (commit && active.moved) {
      const target = dropPosition(event);
      if (target !== undefined) onSwap(active.from, target);
    }
  }

  return (
    <>
      <p className="pairing-instruction" id="pairing-instruction">按住牌拖动换位</p>
      <div
        className="fanned-hand pairing-hand"
        role="group"
        aria-label="组牌，也可以依次选择两张牌交换位置"
        aria-describedby="pairing-instruction"
      >
        {cards.map((card, position) => {
          const isDragging = drag?.from === position;
          return (
            <button
              key={`${card.suit}-${card.rank}`}
              type="button"
              data-pairing-position={position}
              data-dragging={isDragging ? '' : undefined}
              data-drop-target={drag?.target === position ? '' : undefined}
              style={isDragging ? { '--drag-x': `${drag.x}px`, '--drag-y': `${drag.y}px` } as CSSProperties : undefined}
              onPointerDown={(event) => startPointer(event, position)}
              onPointerMove={movePointer}
              onPointerUp={(event) => finishPointer(event, true)}
              onPointerCancel={(event) => finishPointer(event, false)}
              onLostPointerCapture={(event) => finishPointer(event, false)}
              onContextMenu={(event) => event.preventDefault()}
              onClick={(event) => {
                if (event.detail > 0 && (suppressClick.current || pointer.current)) return;
                onSelect(position);
              }}
              aria-label={`第${position < 2 ? 1 : 2}组，${SUIT_NAME[card.suit]}${card.rank}`}
              aria-pressed={selectedPosition === position}
            >
              <CardView card={card} />
            </button>
          );
        })}
      </div>
    </>
  );
}

function PairSummary({ title, pair }: { title: string; pair: PairEvaluation }) {
  return (
    <div className="pair-summary">
      <div className="pair-summary-title">
        <strong>{title}</strong>
        <span>{pairLabel(pair)}</span>
      </div>
      <div className="mini-cards">
        {pair.cards.map((card, index) => <CardView key={`${card.suit}-${card.rank}-${index}`} card={card} compact />)}
      </div>
    </div>
  );
}

function LockedGrouping({ player }: { player: PlayerRoundState }) {
  if (!player.hand) return null;

  return (
    <div className="fanned-hand locked-hand" role="group" aria-label="已组好的手牌">
      {player.hand.pairs.flatMap((pair, pairIndex) => pair.cards.map((card) => (
        <div key={`${card.suit}-${card.rank}`} role="img" aria-label={`第${pairIndex + 1}组，${SUIT_NAME[card.suit]}${card.rank}`}>
          <CardView card={card} compact />
        </div>
      )))}
    </div>
  );
}

function PlayerSeat({ state, viewerId, player, seatName, coaster, deck, actionFlash, interactionSeat, dimmed }: {
  state: RoundState | ClientRoundState;
  viewerId: string;
  player: PlayerRoundState;
  seatName: ReactNode;
  coaster: ReactNode;
  deck?: ReactNode;
  actionFlash: TableActionFlash | null;
  interactionSeat: boolean;
  dimmed: boolean;
}) {
  const isDealer = player.id === state.dealerId;
  const isSelf = player.id === viewerId;
  const actionable = isActionable(state, player.id);
  const simultaneousPhase = state.phase === 'PAIRING' || state.phase === 'DECLARING';
  const active = actionable && (!simultaneousPhase || player.id === viewerId);
  const isTarget = state.currentTargetId === player.id;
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
          {seatName}
          {isSelf && <span className="self-badge">我</span>}
          {isDealer && <span className="role-badge">庄</span>}
        </div>
        {active && <span className="turn-dot">待操作</span>}
      </div>
      {coaster}
      {deck}
      <div className="seat-table-state">
        <div className="seat-badges">
          {isWaterFish(state, player) && <span className="seat-state-badge water">水鱼</span>}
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
                key={index}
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

function ComparisonDetail({ state, result, resolveName = playerName }: {
  state: RoundState;
  result: RoundResult;
  resolveName?: (playerId: string) => string;
}) {
  const dealer = state.players[state.dealerId];
  const player = state.players[result.playerId];
  if (!resultWasCompared(result)) {
    return (
      <div className="showdown-card">
        <div className="showdown-title"><strong>{resolveName(player.id)}</strong><span>无需比牌</span></div>
        <p>{result.reason}</p>
      </div>
    );
  }
  if (!dealer.hand || !player.hand) return null;

  try {
    if (player.counterPair) {
      const playerPair = player.counterPair === 'big' ? player.hand.bigPair : player.hand.smallPair;
      const dealerPair = player.counterPair === 'big' ? dealer.hand.bigPair : dealer.hand.smallPair;
      const pairRole = player.counterPair === 'big' ? '大扑' : '小扑';
      const comparison = comparePair(playerPair, dealerPair);
      return (
        <div className="showdown-card">
          <div className="showdown-title">
            <strong>{resolveName(player.id)}</strong>
            <span>单扑反攻 · {pairRole}</span>
          </div>
          <div className="compare-row">
            <span>闲家</span>
            <PairSummary title={resolveName(player.id)} pair={playerPair} />
          </div>
          <div className="compare-row">
            <span>庄家</span>
            <PairSummary title={resolveName(dealer.id)} pair={dealerPair} />
          </div>
          <div className="comparison-result">{compareText(comparison)}</div>
        </div>
      );
    }

    const big = comparePair(player.hand.bigPair, dealer.hand.bigPair);
    const small = comparePair(player.hand.smallPair, dealer.hand.smallPair);
    const shoulderDealer = (big > 0 && small < 0) || (big < 0 && small > 0);

    return (
      <div className="showdown-card">
        <div className="showdown-title">
          <strong>{resolveName(player.id)}</strong>
          <span>{player.declaration === 'attack' ? '强攻' : '两扑总比牌'}</span>
        </div>
        <div className="showdown-side-grid">
          <div className="showdown-side-column">
            <span className="comparison-label">大扑 · {compareText(big)}</span>
            <PairSummary title={resolveName(player.id)} pair={player.hand.bigPair} />
            <PairSummary title={resolveName(dealer.id)} pair={dealer.hand.bigPair} />
          </div>
          <div className="showdown-side-column">
            <span className="comparison-label">小扑 · {compareText(small)}</span>
            <PairSummary title={resolveName(player.id)} pair={player.hand.smallPair} />
            <PairSummary title={resolveName(dealer.id)} pair={dealer.hand.smallPair} />
          </div>
        </div>
        {shoulderDealer && <div className="comparison-result">扁担庄家</div>}
        {(player.hand.isWaterFish || dealer.hand.isWaterFish) && <div className="comparison-result">水鱼特殊结算</div>}
      </div>
    );
  } catch (error) {
    if (error instanceof UnresolvedRuleError) {
      return (
        <div className="showdown-card unresolved-card">
          <strong>{resolveName(player.id)}：该牌局需要补充花色规则</strong>
          <p>{error.message}</p>
        </div>
      );
    }
    throw error;
  }
}

export default function App() {
  const [invite] = useState(invitedRoom);
  const [initialSession] = useState(() => savedSession(invite || undefined));
  const session = useRef<RoomSession | null>(initialSession);
  const [mode, setMode] = useState<'menu' | 'local' | 'online'>(invite || initialSession ? 'online' : 'menu');
  const [playerCount, setPlayerCount] = useState(2);
  const [localRound, setLocalRound] = useState<RoundState | null>(null);
  const [localViewerId, setLocalViewerId] = useState('dealer');
  const [onlineRoom, setOnlineRoom] = useState<RoomView | null>(null);
  const [connectionState, setConnectionState] = useState<'offline' | 'connecting' | 'connected'>('offline');
  const [roomIntent, setRoomIntent] = useState<'create' | 'join'>(invite ? 'join' : 'create');
  const [roomName, setRoomName] = useState('周末水鱼局');
  const [playerNameInput, setPlayerNameInput] = useState('');
  const [roomCode, setRoomCode] = useState(invite);
  const [manualDeal, setManualDeal] = useState(false);
  const [sound, setSound] = useState(false);
  const [localHistory, setLocalHistory] = useState<TableHistory>([]);
  const [returnNotice, setReturnNotice] = useState('');
  const [lanOrigin, setLanOrigin] = useState<string>();
  const [freshDeal, setFreshDeal] = useState(false);
  const [reactions, setReactions] = useState<Record<string, RoomReaction & { sequence: number }>>({});
  const reactionSequence = useRef(0);
  const currentRoom = useRef<RoomView | null>(null);
  const [pairingOrder, setPairingOrder] = useState<Record<string, number[]>>({});
  const [pairingSelectedIndex, setPairingSelectedIndex] = useState<number | undefined>();
  const [handoffTargetId, setHandoffTargetId] = useState<string | null>(null);
  const [attackReveal, setAttackReveal] = useState<Record<string, number>>({});
  const [counterReveal, setCounterReveal] = useState<number | undefined>();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [actionFlash, setActionFlash] = useState<TableActionFlash | null>(null);
  const viewerId = mode === 'online' ? onlineRoom?.selfId ?? '' : localViewerId;
  const round = mode === 'online'
    ? onlineRoom?.round ?? null
    : localRound ? createRoundView(localRound, localViewerId) : null;
  const history = mode === 'online' ? onlineRoom?.history ?? [] : localHistory;
  const players = mode === 'online' ? onlineRoom?.players ?? []
    : [...new Set(localHistory.flatMap((item) => item.playerIds))].map((id) => ({ id, name: playerName(id) }));

  function receiveReaction(reaction: RoomReaction) {
    const latest = { ...reaction, sequence: ++reactionSequence.current };
    setReactions((value) => ({ ...value, [reaction.playerId]: latest }));
  }

  useEffect(() => {
    if (mode !== 'online' || !import.meta.env.DEV || !['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)) return;
    const controller = new AbortController();
    fetch('/__waterfish/invite-origin', { signal: controller.signal }).then((r) => r.json())
      .then((data) => setLanOrigin(data.origin)).catch(() => {});
    return () => controller.abort();
  }, [mode]);

  useEffect(() => {
    if (mode !== 'online') return undefined;
    let awayFrom: RoomView | null = null;
    let resuming = false;

    const onRoomUpdate = (room: RoomView) => {
      const previous = currentRoom.current;
      if (previous?.id !== room.id || previous.history.length !== room.history.length) {
        setFreshDeal(!resuming && !document.hidden && previous?.id === room.id);
        resetRoundUi();
        setReactions({});
      } else if (!resuming && !document.hidden) {
        const events = room.history.at(-1)?.events;
        if (events && events.length > (previous.history.at(-1)?.events.length ?? 0)) showActionFeedback(events.at(-1));
      }
      currentRoom.current = room;
      setOnlineRoom(room);
      setErrorMessage(null);
    };
    const onVisibility = () => {
      if (document.hidden) {
        awayFrom = currentRoom.current;
      } else if (awayFrom && currentRoom.current) {
        setReturnNotice(catchupText(currentRoom.current, awayFrom));
        awayFrom = null;
      }
    };
    const onReaction = (value: RoomReaction) => {
      if (currentRoom.current?.id === value.roomId && !document.hidden) receiveReaction(value);
    };
    const onRoomError = (message: string) => setErrorMessage(message);
    const onDisconnect = () => { awayFrom ??= currentRoom.current; setConnectionState('connecting'); };
    const onConnectError = () => {
      setConnectionState('offline');
      setErrorMessage('无法连接牌局服务，请确认服务端已经启动。');
    };
    const onConnect = () => {
      const saved = session.current;
      if (!saved) {
        setConnectionState('connected');
        return;
      }
      resuming = true;
      setFreshDeal(false);
      socket.emit('room:resume', saved, (result) => {
        setConnectionState('connected');
        if (result.ok) {
          onRoomUpdate(result.room);
          setReturnNotice(catchupText(result.room, awayFrom));
          awayFrom = null;
        } else {
          if (result.code === 'invalid-session') {
            forgetSession(saved.roomId);
            session.current = null;
            currentRoom.current = null;
            setOnlineRoom(null);
          }
          setErrorMessage(result.error);
        }
        resuming = false;
      });
    };

    socket.on('room:update', onRoomUpdate);
    socket.on('room:reaction', onReaction);
    document.addEventListener('visibilitychange', onVisibility);
    socket.on('room:error', onRoomError);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.on('connect', onConnect);
    setConnectionState('connecting');
    socket.connect();

    return () => {
      socket.off('room:update', onRoomUpdate);
      socket.off('room:reaction', onReaction);
      document.removeEventListener('visibilitychange', onVisibility);
      socket.off('room:error', onRoomError);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.off('connect', onConnect);
      socket.disconnect();
      setConnectionState('offline');
    };
  }, [mode]);

  useEffect(() => {
    if (!actionFlash) return undefined;
    const timer = window.setTimeout(() => setActionFlash(null), 1050);
    return () => window.clearTimeout(timer);
  }, [actionFlash]);

  const resetRoundUi = () => {
    setPairingOrder({});
    setPairingSelectedIndex(undefined);
    setHandoffTargetId(null);
    setAttackReveal({});
    setCounterReveal(undefined);
    setErrorMessage(null);
    setActionFlash(null);
  };

  const acceptRoomReply = (result: RoomReply) => {
    if (!result.ok) {
      setErrorMessage(result.error);
      return;
    }
    session.current = result.session;
    rememberSession(result.session);
    const url = new URL(window.location.href);
    if (url.searchParams.has('room') && url.searchParams.get('room') !== result.room.id) {
      url.searchParams.set('room', result.room.id);
      window.history.replaceState(null, '', url);
    }
    currentRoom.current = result.room;
    setOnlineRoom(result.room);
    setReturnNotice('');
    resetRoundUi();
  };

  const submitRoom = (event: FormEvent) => {
    event.preventDefault();
    if (!socket.connected) {
      setErrorMessage('牌局服务仍在连接，请稍后再试。');
      return;
    }
    if (roomIntent === 'create') {
      socket.emit('room:create', { roomName, playerName: playerNameInput }, acceptRoomReply);
    } else {
      const saved = savedSession(roomCode.trim().toUpperCase());
      if (saved) {
        socket.emit('room:resume', saved, (result) => {
          if (!result.ok && result.code === 'invalid-session') forgetSession(saved.roomId);
          acceptRoomReply(result);
          if (result.ok) setReturnNotice(catchupText(result.room, null));
        });
      } else {
        socket.emit('room:join', { roomId: roomCode, playerName: playerNameInput }, acceptRoomReply);
      }
    }
  };

  const startRound = () => {
    if (mode === 'online') {
      if (connectionState !== 'connected') return;
      socket.emit(manualDeal ? 'room:start-manual' : 'room:start', (result) => {
        if (!result.ok) setErrorMessage(result.error);
        else resetRoundUi();
      });
      return;
    }
    const ids = Array.from({ length: playerCount }, (_, index) => `p${index + 1}`);
    let nextRound = createRound({ dealerId: 'dealer', playerIds: ids, deck: createDeck(), closedMultiplier: 2 });
    for (const id of manualDeal ? [] : nextRound.playerOrder) {
      nextRound = dispatchRound(nextRound, {
        type: 'DEAL',
        actorId: 'dealer',
        targetId: id,
        count: 4,
      });
    }
    setLocalHistory((prior) => beginTableRound(prior, nextRound));
    setFreshDeal(true);
    setReactions({});
    setLocalRound(nextRound);
    setLocalViewerId('dealer');
    resetRoundUi();
  };

  function showActionFeedback(event?: TableEvent) {
    if (!event || event.count || ['开局', '结束本局', '摆好了'].includes(event.label)) return;
    setActionFlash((current) => ({
      playerId: event.actorId,
      label: event.label,
      sequence: (current?.sequence ?? 0) + 1,
    }));
  }

  const nextViewerForRound = (state: RoundState, actorId: string): string | null => {
    if (state.phase === 'ROUND_END') return null;
    if (state.phase === 'DEALER_ACTION' || state.phase === 'SETTLEMENT') {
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
    setFreshDeal(false);
    setReactions({});
    setHandoffTargetId(targetId);
  };

  const acceptHandoff = () => {
    if (!handoffTargetId) return;
    setLocalViewerId(handoffTargetId);
    setHandoffTargetId(null);
  };

  const dispatch = (action: RoundAction) => {
    if (!round) return;
    if (mode === 'online') {
      if (connectionState !== 'connected') {
        setErrorMessage('正在重新入座，请连接后再操作。');
        return;
      }
      socket.emit('room:action', action, (result) => {
        if (!result.ok) {
          setErrorMessage(result.error);
          return;
        }
        setErrorMessage(null);
      });
      return;
    }
    if (!localRound) return;
    try {
      const nextRound = dispatchRound(localRound, action);
      const nextHistory = recordTableAction(localHistory, localRound, action, nextRound);
      setLocalHistory(nextHistory);
      setLocalRound(nextRound);
      showActionFeedback(nextHistory.at(-1)?.events.at(-1));
      const nextViewerId = action.type === 'DEAL' ? nextRound.dealerId : nextViewerForRound(nextRound, action.actorId);
      if (nextViewerId && nextViewerId !== viewerId) {
        requestHandoff(nextViewerId);
      }
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : '操作失败。');
    }
  };

  const viewer = round?.players[viewerId];
  const displayName = (playerId: string) => players.find((player) => player.id === playerId)?.name ?? playerName(playerId);
  const sendReaction = (kind: ReactionKind) => {
    if (mode === 'local') {
      receiveReaction({ roomId: 'local', playerId: viewerId, kind });
    } else if (socket.connected && connectionState === 'connected') {
      socket.emit('room:reaction', kind, (reply) => { if (!reply.ok) setErrorMessage(reply.error); });
    }
  };
  const dealChoice = <label>发牌方式
    <select value={manualDeal ? 'manual' : 'auto'} onChange={(e) => setManualDeal(e.target.value === 'manual')}>
      <option value="auto">自动发牌</option><option value="manual">庄家亲自发</option>
    </select>
  </label>;
  const soundToggle = <button type="button" className="secondary-button" aria-pressed={sound} onClick={() => {
    if (!sound) unlockTableSound();
    setSound(!sound);
  }}>{sound ? '音效开' : '音效关'}</button>;
  const slip = <TableSlip roomName={mode === 'online' ? onlineRoom?.name ?? '水鱼牌桌' : '单机水鱼局'} history={history} players={players} />;
  const roundActorId = round?.phase === 'PLAYER_RESPONSE' ? round.currentTargetId
    : round?.phase === 'DEALER_ACTION' || round?.phase === 'SETTLEMENT' ? round.dealerId : undefined;
  const roundError = errorMessage && (
    <div className="error-banner" role="alert">
      <strong>{errorMessage.includes('花色') ? '该牌局需要补充花色规则' : '当前操作无法执行'}</strong>
      <span>{errorMessage}</span>
    </div>
  );

  const renderActionPanel = () => {
    if (!round || !viewer) return null;

    if (round.phase === 'DEALING') return <p className="action-hint">{viewerId === round.dealerId
      ? '把牌堆拖向收牌人的座位，也可以点牌堆选人。' : '等待庄家发牌。'}</p>;

    if (round.phase === 'PAIRING') {
      if (viewer.hand) return <p className="action-hint">你已确认组牌。{mode === 'online' ? '等待其他玩家完成。' : '切换到尚未组牌的玩家继续。'}</p>;
      if (viewer.cards.length !== 4) return <p className="action-hint">当前玩家还没有 4 张牌。</p>;
      const order = pairingOrder[viewer.id] ?? [0, 1, 2, 3];
      const grouping = [[order[0], order[1]], [order[2], order[3]]] as Grouping;
      const leftPreview = evaluatePair(viewer.cards[order[0]], viewer.cards[order[1]]);
      const rightPreview = evaluatePair(viewer.cards[order[2]], viewer.cards[order[3]]);
      const isWaterFish = leftPreview?.type === 'leopard' && rightPreview?.type === 'leopard';
      const swapPositions = (from: number, to: number) => {
        setPairingOrder((value) => {
          const next = [...(value[viewer.id] ?? [0, 1, 2, 3])];
          [next[from], next[to]] = [next[to], next[from]];
          return { ...value, [viewer.id]: next };
        });
        setPairingSelectedIndex(undefined);
      };
      const selectForSwap = (position: number) => {
        if (pairingSelectedIndex === undefined) {
          setPairingSelectedIndex(position);
          return;
        }
        if (pairingSelectedIndex === position) {
          setPairingSelectedIndex(undefined);
          return;
        }
        swapPositions(pairingSelectedIndex, position);
      };
      return (
        <>
          <PairingHand
            key={viewer.id}
            cards={order.map((index) => viewer.cards[index])}
            selectedPosition={pairingSelectedIndex}
            onSelect={selectForSwap}
            onSwap={swapPositions}
          />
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
      if (isWaterFish(round, viewer)) return <p className="action-hint">水鱼已进入特殊结算，无需选择玩法。</p>;
      if (viewer.declaration) return <p className="action-hint">玩法已确认。{mode === 'online' ? '等待其他玩家完成。' : '切换到其他待操作玩家。'}</p>;
      return (
        <>
          <div className="action-title">{displayName(viewer.id)} · 选择玩法</div>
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
      if (viewerId !== round.dealerId) return <p className="action-hint">当前轮到庄家处理 {displayName(target.id)}。</p>;
      if (target.stage === 'waiting-counter-dealer') {
        return (
          <>
            <div className="action-title">{displayName(target.id)} 过后反攻</div>
            <div className="primary-actions">
              <button onClick={() => dispatch({ type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'concede' })}>认罚 1 单位</button>
              <button className="danger-action" onClick={() => dispatch({ type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'compare' })}>坚持比牌</button>
            </div>
          </>
        );
      }
      if (target.declaration === 'attack') {
        return (
          <>
            <div className="action-title">{displayName(target.id)} · 强攻比牌</div>
            <p className="action-hint">当前只处理这一家。比牌后立即显示输家酒杯，再进入下一家。</p>
            <button className="danger-action" onClick={() => dispatch({ type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'compare' })}>开始比牌</button>
          </>
        );
      }
      return (
        <>
          <div className="action-title">庄家处理 {displayName(target.id)} · {target.declaration === 'open' ? '开牌' : '密牌'}</div>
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
      if (viewerId !== target.id) return <p className="action-hint">当前轮到 {displayName(target.id)} 响应。</p>;

      if (target.declaration === 'open' && target.dealerAction === 'kill') {
        const cards = (['left', 'right'] as const).flatMap((side) =>
          cardIndexesForSide(target, side).map((index) => ({ index, role: pairRoleForSide(target, side) })));
        const selected = cards.find((card) => card.index === counterReveal);
        return (
          <>
            <div className="action-title">开牌被杀 · {displayName(target.id)} 响应</div>
            <div className="primary-actions">
                <button onClick={() => dispatch({ type: 'PLAYER_RESPOND', actorId: target.id, response: 'accept' })}>同意 · 记 1 杯</button>
            </div>
            <div className="counter-panel">
              <span>点一张牌，用它所在的扑反攻</span>
              <div className="fanned-hand selectable-cards counter-hand">
                {cards.map(({ index, role }) => (
                  <button key={index} aria-pressed={counterReveal === index}
                    aria-label={`${role === 'big' ? '大扑' : '小扑'}，${SUIT_NAME[target.cards[index].suit]}${target.cards[index].rank}`}
                    className={counterReveal === index ? 'selected-card' : ''} onClick={() => setCounterReveal(index)}>
                    <CardView card={target.cards[index]} compact />
                  </button>
                ))}
              </div>
              <button
                className="danger-action"
                disabled={!selected}
                onClick={() => selected && dispatch({
                  type: 'PLAYER_RESPOND',
                  actorId: target.id,
                  response: 'counter',
                  pair: selected.role,
                  revealCardIndex: selected.index,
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
          <div className="action-title">{displayName(target.id)} 响应</div>
          <div className="primary-actions">
            <button onClick={() => dispatch({ type: 'PLAYER_RESPOND', actorId: target.id, response: 'accept' })}>
              {passOpen ? '同意过' : '同意'}
            </button>
            <button className="danger-action" onClick={() => dispatch({ type: 'PLAYER_RESPOND', actorId: target.id, response: 'counter' })}>反攻</button>
          </div>
        </>
      );
    }

    if (round.phase === 'SETTLEMENT') {
      return viewerId === round.dealerId ? (
        <button className="confirm-button" onClick={() => dispatch({ type: 'COMPLETE_ROUND', actorId: 'dealer' })}>确认结算 · 结束本局</button>
      ) : <p className="action-hint">结算已生成，等待庄家确认结束本局。</p>;
    }

    return mode === 'online' && viewerId !== round.dealerId
      ? <p className="action-hint">等待庄家开始新一局。</p>
      : null;
  };

  if (mode === 'menu') {
    return (
      <main className="app-shell">
        <header className="topbar">
          <h1>水鱼牌桌</h1>
        </header>
        <section className="welcome-panel mode-picker">
          <div className="welcome-icon">♠</div>
          <h2>选择游戏方式</h2>
          <p>联机房间适合多台手机一起玩；单机试玩仍可在一台设备上走完整流程。</p>
          <div className="mode-actions">
            {savedSession() && <button onClick={() => { session.current = savedSession(); setMode('online'); }}>回到上次的房间</button>}
            <button onClick={() => {
              session.current = null;
              currentRoom.current = null;
              setOnlineRoom(null);
              setReturnNotice('');
              setMode('online');
            }}>创建 / 加入联机房间</button>
            <button className="secondary-button" onClick={() => setMode('local')}>{localRound ? '继续单机牌局' : '单机试玩'}</button>
          </div>
        </section>
      </main>
    );
  }

  if (mode === 'online' && !onlineRoom) {
    const hasSeat = roomIntent === 'join' && roomCode.trim().length === 6 && savedSession(roomCode.trim().toUpperCase());
    return (
      <main className="app-shell">
        <header className="topbar">
          <div>
            <span className="eyebrow">多人联机</span>
            <h1>创建或加入房间</h1>
          </div>
          <button className="text-button" onClick={() => setMode('menu')}>返回</button>
        </header>
        <form className="room-form" onSubmit={submitRoom}>
          <div className="room-tabs">
            <button type="button" className={roomIntent === 'create' ? 'selected' : ''} onClick={() => setRoomIntent('create')}>创建房间</button>
            <button type="button" className={roomIntent === 'join' ? 'selected' : ''} onClick={() => setRoomIntent('join')}>加入房间</button>
          </div>
          {!hasSeat && <label>你的昵称<input value={playerNameInput} onChange={(event) => setPlayerNameInput(event.target.value)} maxLength={16} placeholder="输入昵称" required /></label>}
          {roomIntent === 'create' ? (
            <label>房间名称<input value={roomName} onChange={(event) => setRoomName(event.target.value)} maxLength={16} required /></label>
          ) : (
            <label>六位房间号<input value={roomCode} onChange={(event) => setRoomCode(event.target.value.toUpperCase())} maxLength={6} placeholder="例如 A1B2C3" required /></label>
          )}
          <button className="primary-button" disabled={connectionState !== 'connected'}>
            {connectionState === 'connected' ? roomIntent === 'create' ? '创建房间' : hasSeat ? '回到我的座位' : '加入房间' : '正在连接牌局服务…'}
          </button>
          {errorMessage && <div className="error-banner" role="alert"><strong>无法进入房间</strong><span>{errorMessage}</span></div>}
        </form>
      </main>
    );
  }

  if (mode === 'online' && onlineRoom && (!round || !viewer)) {
    const amDealer = onlineRoom.selfId === 'dealer';
    const hasDisconnectedPlayer = onlineRoom.players.some((player) => !player.connected);
    return (
      <main className="app-shell">
        <header className="topbar">
          <div><span className="eyebrow">等待开局</span><h1>{onlineRoom.name}</h1></div>
          <button className="text-button" onClick={() => setMode('menu')}>返回首页</button>
        </header>
        <section className="waiting-room">
          <RoomInvite roomId={onlineRoom.id} lanOrigin={lanOrigin} />
          <div className="room-player-list">
            {onlineRoom.players.map((player) => (
              <div className="room-player" key={player.id}>
                <span className={player.connected ? 'online-dot' : 'offline-dot'} />
                <strong>{player.name}</strong>
                <span>{player.isDealer ? '庄家' : '闲家'}{player.id === onlineRoom.selfId ? ' · 我' : ''}{!player.connected ? ' · 已离线' : ''}</span>
              </div>
            ))}
          </div>
          <div className="table-options">{amDealer && dealChoice}{soundToggle}</div>
          {history.length > 0 && slip}
          {amDealer ? (
            <button className="primary-button" onClick={startRound} disabled={onlineRoom.players.length < 2 || hasDisconnectedPlayer}>
              {onlineRoom.players.length < 2 ? '等待闲家加入' : hasDisconnectedPlayer ? '等待玩家重新连接' : '开始游戏'}
            </button>
          ) : <p className="waiting-hint">等待庄家开始游戏…</p>}
          {errorMessage && <div className="error-banner" role="alert"><strong>暂时无法开始</strong><span>{errorMessage}</span></div>}
        </section>
      </main>
    );
  }

  if (mode === 'local' && handoffTargetId && localRound) {
    return <HandoffPeek key={handoffTargetId} name={playerName(handoffTargetId)}
      cards={localRound.players[handoffTargetId].cards} renderCard={(card) => <CardView card={card} />} onAccept={acceptHandoff} />;
  }

  return (
    <main className="app-shell">
      <header className={`topbar ${round ? 'compact-topbar' : ''}`}>
        <div>
          <span className="eyebrow">{mode === 'online' ? `${onlineRoom?.name} · 房间 ${onlineRoom?.id}` : '单机试玩'}</span>
          <h1>水鱼牌桌</h1>
        </div>
        <div className="round-controls">
          {mode === 'local' ? (
            <>
              {(!round || round.phase === 'ROUND_END') && dealChoice}
              <label>
                闲家
                <select value={playerCount} onChange={(event) => setPlayerCount(Number(event.target.value))} disabled={Boolean(round && round.phase !== 'ROUND_END')}>
                  {[2, 3, 4].map((count) => <option key={count} value={count}>{count} 人</option>)}
                </select>
              </label>
              {round?.phase === 'ROUND_END' && <button onClick={startRound}>开始新一局</button>}
              <button className="text-button" onClick={() => { setFreshDeal(false); setReactions({}); setMode('menu'); }}>返回首页</button>
            </>
          ) : (
            <>
              {round?.phase === 'ROUND_END' && viewerId === 'dealer' && <>{dealChoice}<button onClick={startRound}>开始新一局</button></>}
              <button className="secondary-button" onClick={() => setMode('menu')}>退出牌桌</button>
            </>
          )}
          {soundToggle}
        </div>
      </header>
      {round?.phase === 'ROUND_END' && roundError}
      {mode === 'online' && (connectionState !== 'connected' || returnNotice) && <div className="return-notice" role="status">
        {connectionState !== 'connected' ? '正在重新连接牌桌…' : returnNotice}
        {connectionState === 'connected' && <button aria-label="关闭返桌提示" onClick={() => setReturnNotice('')}>×</button>}
      </div>}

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
            <div className="table-phase" role="status">
              <strong>{PHASE_LABEL[round.phase]}</strong>
              {roundActorId && <span>· {roundActorId === viewerId ? '轮到你' : `轮到 ${displayName(roundActorId)}`}</span>}
            </div>
            <div className="current-holder">
              <strong>{displayName(viewerId)} · 我</strong>
            </div>
          </section>

          <TableExperience key={`${mode}:${onlineRoom?.id ?? 'local'}:${history.length}`} round={round} viewerId={viewerId}
            resolveName={displayName} animateDeal={freshDeal} sound={sound} renderCard={(card) => <CardView card={card} compact />}>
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
                  seatName={<SeatReactions key={viewerId} own={id === viewerId} seatName={displayName(id)} onSend={sendReaction}
                    reaction={reactions[id]} sound={sound} />}
                  coaster={<SeatCoaster playerId={id} players={players} history={history} />}
                  deck={id === viewerId && id === round.dealerId && round.phase === 'DEALING'
                    ? <DealerDeck round={round} nameOf={displayName} onDeal={(targetId, count) =>
                      dispatch({ type: 'DEAL', actorId: viewerId, targetId, count })} /> : undefined}
                  actionFlash={actionFlash}
                  interactionSeat={interactionSeat}
                  dimmed={dimmed}
                />
              );
            })}
          </TableExperience>

          <section className={`player-dock ${round.phase === 'PAIRING' ? 'pairing-dock' : ''}`} aria-label="手牌和操作">
            {viewer && round.phase !== 'PAIRING' && (
              <div className="player-dock-hand">
                <div className="dock-player-label">
                  <strong>我的手牌</strong>
                  <span>{statusLabel(round, viewer)}{drinkTotalForPlayer(round, viewer.id) > 0 ? ` · 🍺 ${drinkAmountLabel(drinkTotalForPlayer(round, viewer.id))}` : ''}</span>
                </div>
                {viewer.hand ? <LockedGrouping player={viewer} /> : <FanHand cards={viewer.cards} compact />}
              </div>
            )}
            <div className="action-panel">
              {renderActionPanel()}
              {round.phase !== 'ROUND_END' && roundError}
            </div>
          </section>

          {round.results.length > 0 && (
            <section className="results-panel">
              <div className="panel-heading">
                <h2>本局酒杯</h2>
                {slip}
              </div>

              <div className="settlement-list">
                {round.results.map((result) => (
                  <div className="settlement-row" key={`settlement-${result.playerId}`}>
                    <div>
                      <strong>{displayName(result.playerId)}</strong>
                      <span>{result.reason}</span>
                    </div>
                    <strong className={result.loserId ? 'drink-result' : ''}>
                      {result.loserId ? `${displayName(result.loserId)} 🍺 ${drinkAmountLabel(result.multiplier)}` : '双方不喝'}
                    </strong>
                  </div>
                ))}
              </div>

              {round.results.some(resultWasCompared) && (
                <details className="showdown-list">
                  <summary>比牌明细</summary>
                  {round.results.filter(resultWasCompared).map((result) => (
                    <ComparisonDetail key={result.playerId} state={round} result={result} resolveName={displayName} />
                  ))}
                </details>
              )}
            </section>
          )}

          {!round.results.length && slip}
          {mode === 'online' && round.phase === 'ROUND_END' && onlineRoom && <RoomInvite roomId={onlineRoom.id} lanOrigin={lanOrigin} />}
        </>
      )}
    </main>
  );
}
