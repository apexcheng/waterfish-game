import { useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { ClientRoundState } from '../../shared/game/view';
import './dealer-deck.css';

type Props = {
  round: ClientRoundState;
  nameOf: (id: string) => string;
  onDeal: (id: string, count: number) => void;
};

export function DealerDeck({ round, nameOf, onDeal }: Props) {
  const [count, setCount] = useState(1);
  const [choosing, setChoosing] = useState(false);
  const [point, setPoint] = useState<{ x: number; y: number; seat?: string } | null>(null);
  const gesture = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const ignoreClick = useRef(false);

  const seatAt = (event: PointerEvent<HTMLButtonElement>) =>
    event.currentTarget.ownerDocument.elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>('[data-deal-seat]')?.dataset.dealSeat;
  const space = (id: string) => 4 - round.players[id].cards.length;

  function deal(id: string) {
    setChoosing(false);
    onDeal(id, count);
  }

  function finish(event: PointerEvent<HTMLButtonElement>, send: boolean) {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId) return;
    gesture.current = null;
    setPoint(null);
    if (send && active.moved) {
      const id = seatAt(event);
      if (id && round.players[id]) deal(id);
    }
  }

  return (
    <div className="dealer-deck">
      <button type="button" data-deck-origin className="deal-packet-button" aria-label="拖牌到座位，或点击选择收牌人"
        aria-expanded={choosing}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0 || gesture.current) return;
          ignoreClick.current = false;
          e.currentTarget.setPointerCapture(e.pointerId);
          gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
        }}
        onPointerMove={(e) => {
          const active = gesture.current;
          if (!active || active.id !== e.pointerId) return;
          if (!active.moved && Math.hypot(e.clientX - active.x, e.clientY - active.y) < 6) return;
          active.moved = true;
          ignoreClick.current = true;
          setPoint({ x: e.clientX, y: e.clientY, seat: seatAt(e) });
        }}
        onPointerUp={(e) => finish(e, true)}
        onPointerCancel={(e) => finish(e, false)}
        onLostPointerCapture={(e) => finish(e, false)}
        onClick={(e) => { if (!e.detail || !ignoreClick.current) setChoosing((open) => !open); }}>
        发牌
      </button>
      <select value={count} aria-label="每次发牌张数" onChange={(e) => setCount(Number(e.target.value))}>
        {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} 张</option>)}
      </select>
      {choosing && <div className="deal-recipients" aria-label="收牌人">
        {round.playerOrder.map((id) => <button type="button" key={id} disabled={space(id) < count}
          onClick={() => deal(id)}>{nameOf(id)}</button>)}
      </div>}
      {point && createPortal(<div aria-hidden="true" className="deal-ghost" style={{ left: point.x, top: point.y }}>
        {point.seat && nameOf(point.seat) + ' · '}{count} 张
      </div>, document.body)}
    </div>
  );
}
