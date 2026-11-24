import {
  Children, Fragment, useEffect, useLayoutEffect, useRef, useState,
  type CSSProperties, type ReactNode,
} from 'react';
import type { RoundResult } from '../../shared/game/state-machine';
import type { Card } from '../../shared/game/types';
import type { ClientRoundState } from '../../shared/game/view';
import { playTableSound } from './table-sound';
import './table-experience.css';

type Point = { x: number; y: number };
type Flight = { player: string; card: number; delay: number };
type RenderCard = (card: Card) => ReactNode;

// Clockwise from the bottom seat, from the perspective of the person holding the phone.
const places: Record<number, string[]> = {
  2: ['self', 'north'],
  3: ['self', 'northwest', 'northeast'],
  4: ['self', 'west', 'north', 'east'],
  5: ['self', 'west', 'northwest', 'northeast', 'east'],
};

function makeFlights(ids: string[], previous: number[], current: number[]) {
  const flights: Flight[] = [];
  for (const [i, player] of ids.entries()) {
    for (let card = previous[i] ?? 0; card < current[i]; card++) {
      flights.push({ player, card, delay: flights.length * 58 });
    }
  }
  return flights;
}

/** Both hands must already be visible in the server-filtered view. */
export function TableShowdown({ round, result, resolveName, renderCard }: {
  round: ClientRoundState;
  result: RoundResult;
  resolveName: (id: string) => string;
  renderCard: RenderCard;
}) {
  const guest = round.players[result.playerId];
  const dealer = round.players[round.dealerId];
  const guestHand = guest?.hand;
  const dealerHand = dealer?.hand;
  if (!guestHand || !dealerHand || !/反攻成功|反攻失败|强攻/.test(result.reason)) return null;
  const roles: ('big' | 'small')[] = guest.counterPair ? [guest.counterPair] : ['big', 'small'];
  const winner = result.loserId === dealer.id ? guest.id : dealer.id;
  return (
    <div className="center-showdown" aria-label="本次比牌">
      <div className="duel-names"><strong>{resolveName(guest.id)}</strong><strong>{resolveName(dealer.id)}</strong></div>
      {roles.map((role) => {
        const pair = role === 'big' ? 'bigPair' : 'smallPair';
        return (
          <div className="duel-row" key={role}>
            <div className="duel-cards">{guestHand[pair].cards.map((card) => <Fragment key={card.suit + card.rank}>{renderCard(card)}</Fragment>)}</div>
            <span>{role === 'big' ? '大扑' : '小扑'}</span>
            <div className="duel-cards">{dealerHand[pair].cards.map((card) => <Fragment key={card.suit + card.rank}>{renderCard(card)}</Fragment>)}</div>
          </div>
        );
      })}
      <p>{result.loserId ? `${resolveName(winner)}赢 · ${resolveName(result.loserId)}记${result.multiplier === 0.5 ? '半' : result.multiplier}杯` : '双方不喝'}</p>
    </div>
  );
}

export function TableExperience({ round, viewerId, resolveName, children, animateDeal, sound = false, renderCard }: {
  round: ClientRoundState;
  viewerId: string;
  resolveName: (id: string) => string;
  children: ReactNode;
  animateDeal: boolean;
  sound?: boolean;
  renderCard: RenderCard;
}) {
  const table = useRef<HTMLElement>(null);
  const [points, setPoints] = useState<Record<string, Point>>({});
  const ids = round.playerOrder;
  const counts = ids.map((id) => round.players[id].cards.length);
  const previousCounts = useRef(counts);
  const [reduced, setReduced] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
  const [flights, setFlights] = useState<Flight[]>(() =>
    animateDeal && !reduced && (round.phase === 'PAIRING' || round.phase === 'DEALING') ? makeFlights(ids, [], counts) : []);
  const latestResult = round.results.at(-1);
  const interacting = round.phase === 'DEALER_ACTION' || round.phase === 'PLAYER_RESPONSE';
  const killed = round.phase === 'PLAYER_RESPONSE' && round.currentTargetId === viewerId && round.players[viewerId]?.dealerAction === 'kill';
  const lastKilled = useRef(killed);
  const seats = Children.toArray(children);
  const viewerIndex = ids.indexOf(viewerId);
  const countsKey = counts.join(',');
  const idsKey = ids.join(',');

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query?.matches ?? false);
    query?.addEventListener('change', update);
    return () => query?.removeEventListener('change', update);
  }, []);

  useLayoutEffect(() => {
    const board = table.current!;
    function measure() {
      const bounds = board.getBoundingClientRect();
      const next: Record<string, Point> = {};
      for (const seat of board.querySelectorAll<HTMLElement>('[data-deal-seat]')) {
        const box = seat.getBoundingClientRect();
        next[seat.dataset.dealSeat!] = {
          x: box.left + box.width / 2 - bounds.left - board.clientLeft,
          y: box.top + box.height / 2 - bounds.top - board.clientTop,
        };
      }
      const marker = board.querySelector('[data-deck-origin]');
      if (marker) {
        const box = marker.getBoundingClientRect();
        next.deck = { x: box.left + box.width / 2 - bounds.left - board.clientLeft, y: box.top + box.height / 2 - bounds.top - board.clientTop };
      }
      setPoints(next);
    }
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    for (const element of [board, ...board.querySelectorAll('[data-deal-seat], [data-deck-origin]')]) observer?.observe(element);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [idsKey, viewerId, round.phase === 'DEALING', latestResult?.playerId]);

  useLayoutEffect(() => {
    const added = makeFlights(ids, previousCounts.current, counts);
    previousCounts.current = counts;
    if (reduced) { setFlights([]); return; }
    if (added.length && !document.hidden) setFlights((current) => [...current, ...added]);
  }, [countsKey, reduced]);

  // A hidden tab or cancelled CSS animation must never keep the player's hand concealed.
  useEffect(() => {
    if (!flights.length) return;
    const clear = () => setFlights([]);
    const onVisibility = () => { if (document.hidden) clear(); };
    const timer = window.setTimeout(clear, Math.max(...flights.map((f) => f.delay)) + 440);
    document.addEventListener('visibilitychange', onVisibility);
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', onVisibility); };
  }, [flights]);

  useEffect(() => {
    if (killed && !lastKilled.current && !document.hidden) navigator.vibrate?.(55);
    lastKilled.current = killed;
  }, [killed]);

  function land(flight: Flight) {
    if (sound && !document.hidden) playTableSound('deal');
    setFlights((current) => current.filter((f) => f !== flight));
  }

  const source = points[round.dealerId];
  const target = interacting && round.currentTargetId ? points[round.currentTargetId] : undefined;
  const lineStyle: CSSProperties | undefined = source && target ? {
    left: source.x, top: source.y,
    width: Math.hypot(target.x - source.x, target.y - source.y),
    transform: `rotate(${Math.atan2(target.y - source.y, target.x - source.x)}rad)`,
  } : undefined;
  const origin = points.deck ?? (source && { x: source.x + 18, y: source.y + (round.dealerId === viewerId ? -22 : 22) });
  return (
    <section ref={table} className={`game-table experience-table table-for-${ids.length}`} aria-label="牌桌座位" data-dealing={flights.length ? '' : undefined}>
      {lineStyle && <span className="turn-path" style={lineStyle} aria-hidden="true" />}
      {ids.map((id, index) => {
        const position = places[ids.length][(index - viewerIndex + ids.length) % ids.length];
        return (
          <div key={id} className="seat-position" style={{ gridArea: position }} data-deal-seat={id}
            data-inflight={flights.filter((f) => f.player === id).map((f) => f.card).join(' ')}>
            {seats[index]}
          </div>
        );
      })}
      {latestResult && <TableShowdown key={latestResult.playerId} result={latestResult} round={round} resolveName={resolveName} renderCard={renderCard} />}
      {origin && flights.length > 0 && !points.deck && <span className="deal-stack" style={{ left: origin.x, top: origin.y }} aria-hidden="true" />}
      {origin && flights.map((flight) => {
        const end = points[flight.player];
        if (!end) return null;
        return <span key={flight.player + '-' + flight.card} aria-hidden="true" className="flying-card" onAnimationEnd={() => land(flight)}
          style={{ left: origin.x, top: origin.y, '--dx': `${end.x - origin.x}px`, '--dy': `${end.y - origin.y}px`, animationDelay: `${flight.delay}ms` } as CSSProperties} />;
      })}
    </section>
  );
}

export function HandoffPeek({ name, cards, renderCard, onAccept }: {
  name: string;
  cards: Card[];
  renderCard: RenderCard;
  onAccept: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [show, setShow] = useState(false);
  useLayoutEffect(() => {
    const node = dialog.current!;
    if (typeof node.showModal === 'function') node.showModal();
    else node.setAttribute('open', '');
    return () => { if (node.open) node.close?.(); };
  }, []);
  useEffect(() => {
    const hide = () => setShow(false);
    window.addEventListener('blur', hide);
    document.addEventListener('visibilitychange', hide);
    return () => { window.removeEventListener('blur', hide); document.removeEventListener('visibilitychange', hide); };
  }, []);
  return (
    <dialog ref={dialog} className="handoff-screen peek-dialog" aria-labelledby="handoff-title" onCancel={(e) => e.preventDefault()}>
      <div className="handoff-card">
        <h2 id="handoff-title">把手机交给 {name}</h2>
        <button type="button" className="peek-hand" aria-label={show ? '盖上手牌' : '按住看牌'} aria-pressed={show}
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            setShow(true);
          }}
          onPointerUp={() => setShow(false)} onPointerCancel={() => setShow(false)} onLostPointerCapture={() => setShow(false)}
          onContextMenu={(e) => e.preventDefault()} onBlur={() => setShow(false)}
          onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); setShow(true); } }}
          onKeyUp={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); setShow(false); } }}
          onClick={(e) => { if (e.detail === 0) setShow((open) => !open); }}>
          {cards.map((card, i) => <span className="peek-card" key={i} style={{ '--n': i } as CSSProperties}>
            {show ? renderCard(card) : <span className="playing-card card-back" aria-hidden="true" />}
          </span>)}
        </button>
        <p>按住牌面看牌，松手盖回</p>
        <span className="peek-private-description" aria-live="polite">{show && cards.map((c) => `${({ spades: '黑桃', hearts: '红桃', clubs: '梅花', diamonds: '方块' })[c.suit]}${c.rank}`).join('、')}</span>
        <button type="button" className="handoff-accept" onClick={onAccept}>接牌继续</button>
      </div>
    </dialog>
  );
}
