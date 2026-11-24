import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import qrcode from 'qrcode-generator';
import { cupTotal, type TableHistory } from '../../shared/game/table-history';
import type { ReactionKind, RoomReaction } from '../../shared/room/protocol';
import { playTableSound } from './table-sound';
import './table-extras.css';

type Participant = { id: string; name: string };
type BookProps = { history: TableHistory; players: Participant[] };

function cups(value: number) {
  return value === 0.5 ? '半杯' : `${value} 杯`;
}

function Sheet({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.open = true;
    return () => {
      if (dialog.open) dialog.close?.();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return createPortal(
    <dialog className="table-sheet" ref={ref} aria-labelledby={titleId} onCancel={onClose}>
      <header><h2 id={titleId}>{title}</h2><button type="button" onClick={onClose}>关闭</button></header>
      {children}
    </dialog>,
    document.body,
  );
}

function isLoopback(host: string) {
  return host === 'localhost' || host.endsWith('.localhost') || host.startsWith('127.')
    || host === '[::1]' || host === '0.0.0.0' || host === '[::]';
}

function joinAddress(roomId: string, lanOrigin?: string) {
  const location = window.location;
  const origin = isLoopback(location.hostname) ? lanOrigin : location.origin;
  if (!origin) return '';
  const url = new URL(location.pathname, origin);
  if (isLoopback(url.hostname)) return '';
  url.searchParams.set('room', roomId);
  return url.href;
}

export function RoomInvite({ roomId, lanOrigin }: { roomId: string; lanOrigin?: string }) {
  const url = joinAddress(roomId, lanOrigin);
  const [copy, setCopy] = useState<'ready' | 'copied' | 'manual'>('ready');
  const image = useMemo(() => {
    if (!url) return '';
    const code = qrcode(0, 'M');
    code.addData(url);
    code.make();
    return code.createDataURL(6);
  }, [url]);
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopy('copied');
    } catch {
      setCopy('manual');
    }
  };
  return (
    <div className="room-invite">
      {image && <img className="invite-qr" src={image} alt={`房间 ${roomId} 的入桌二维码`} />}
      <div className="invite-code"><span>房间号</span><strong>{roomId}</strong></div>
      {url ? <>
        <small>用手机扫码入桌</small>
        {copy === 'manual'
          ? <label>长按复制邀请链接<input aria-label="邀请链接" readOnly value={url} onFocus={(e) => e.currentTarget.select()} /></label>
          : <button type="button" className="extras-link" onClick={copyLink}>{copy === 'copied' ? '已复制' : '复制邀请链接'}</button>}
      </> : <small>用局域网地址打开牌桌即可显示入桌二维码</small>}
    </div>
  );
}

const reactionLabels: Record<ReactionKind, string> = { knock: '敲敲桌', laugh: '哈哈', nudge: '到你啦' };

export function SeatReactions({ own, seatName, onSend, reaction, sound = false }: {
  own: boolean;
  seatName: string;
  onSend: (kind: ReactionKind) => void;
  reaction?: RoomReaction & { sequence?: number };
  sound?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [visible, setVisible] = useState<ReactionKind | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const soundEnabled = useRef(sound);
  useEffect(() => { soundEnabled.current = sound; }, [sound]);
  useEffect(() => {
    setVisible(reaction?.kind ?? null);
    if (!reaction) return;
    if (soundEnabled.current) playTableSound(reaction.kind);
    const timer = window.setTimeout(() => setVisible(null), 2000);
    return () => window.clearTimeout(timer);
  }, [reaction]);
  useEffect(() => {
    if (!open || !own) return;
    const dismiss = (event: globalThis.PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [open, own]);
  return (
    <span className="seat-social" ref={ref}>
      {own ? <button type="button" className="social-trigger" ref={trigger}
        aria-label={`${seatName}，座位互动`} aria-expanded={open} onClick={() => setOpen(!open)}>{seatName}</button>
        : <strong>{seatName}</strong>}
      <span className="reaction-live" role="status">{visible && <span className="reaction-bubble">{reactionLabels[visible]}</span>}</span>
      {open && own && <span className="reaction-tray" role="group" aria-label="座位互动">
        {(Object.keys(reactionLabels) as ReactionKind[]).map((kind) =>
          <button key={kind} type="button" onClick={() => { onSend(kind); setOpen(false); trigger.current?.focus(); }}>{reactionLabels[kind]}</button>)}
      </span>}
    </span>
  );
}

export function SeatCoaster({ playerId, history, players }: BookProps & { playerId: string }) {
  const [open, setOpen] = useState(false);
  const name = (id: string) => players.find((player) => player.id === id)?.name ?? id;
  const total = cupTotal(history, playerId);
  const previous = useRef({ playerId, total });
  const [added, setAdded] = useState(0);
  useEffect(() => {
    const delta = previous.current.playerId === playerId ? total - previous.current.total : 0;
    previous.current = { playerId, total };
    setAdded(Math.max(0, delta));
    if (delta > 0) {
      const timer = window.setTimeout(() => setAdded(0), 1600);
      return () => window.clearTimeout(timer);
    }
  }, [playerId, total]);
  const latest = history.at(-1);
  const entries = history.flatMap((round) => round.results
    .filter((result) => playerId === round.playerIds[0] || result.playerId === playerId)
    .map((result) => ({ round, result }))).reverse();
  return <>
    <button type="button" className="seat-coaster" onClick={() => setOpen(true)}
      aria-label={`查看${name(playerId)}的杯账，累计${cups(total)}`}>
      <span key={total} className={`cup-mark ${total > 0 ? 'cup-filled' : ''} ${total % 1 ? 'cup-half' : ''}`} aria-hidden="true" />
      {cups(total)}
      {added > 0 && <span className="cup-added" aria-hidden="true">+{cups(added)}</span>}
    </button>
    {open && <Sheet title={`${name(playerId)}的杯账`} onClose={() => setOpen(false)}>
      <div className="coaster-totals">
        <div><span>本局</span><strong>{cups(latest ? cupTotal([latest], playerId) : 0)}</strong></div>
        <div><span>本桌累计</span><strong>{cups(total)}</strong></div>
      </div>
      {entries.length === 0 ? <p className="table-empty">有结算后会记在这里。</p> :
        <div className="ledger-entries">{entries.map(({ round, result }) => {
          const actions = round.events.filter((event) => event.actorId === result.playerId || event.targetId === result.playerId);
          return <details key={`${round.number}-${result.playerId}`}>
            <summary><span>第 {round.number} 局 · {name(result.playerId)}</span>
              <strong>{result.loserId ? `${name(result.loserId)} ${cups(result.multiplier)}` : '双方不喝'}</strong></summary>
            <ol>{actions.map((event, index) => <li key={index}>{name(event.actorId)}{event.targetId && event.targetId !== event.actorId ? ` 对 ${name(event.targetId)}` : ''} · {event.label}</li>)}</ol>
            <p>{result.reason}</p>
          </details>;
        })}</div>}
    </Sheet>}
  </>;
}

type SlipRow = { name: string; amount: number };

function saveSlip(name: string, date: string, roundLabel: string, rows: SlipRow[]) {
  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 300 + rows.length * 83;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('图片生成失败');
  const typeface = '"Microsoft YaHei", "PingFang SC", sans-serif';
  const line = (y: number) => {
    ctx.strokeStyle = '#bca572';
    ctx.beginPath(); ctx.moveTo(64, y); ctx.lineTo(836, y); ctx.stroke();
  };
  ctx.fillStyle = '#f6efdf';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#123d32';
  ctx.fillRect(0, 0, canvas.width, 174);
  ctx.fillStyle = '#e5c987';
  ctx.font = `23px ${typeface}`;
  ctx.fillText('水鱼牌桌  /  桌单', 64, 54);
  ctx.fillStyle = '#fff9e9';
  ctx.font = `bold 48px ${typeface}`;
  ctx.fillText(name, 64, 128, 772);
  ctx.fillStyle = '#4d6357';
  ctx.font = `24px ${typeface}`;
  ctx.fillText(roundLabel, 64, 222);
  ctx.textAlign = 'right'; ctx.fillText(date, 836, 222);
  line(246);
  rows.forEach((row, index) => {
    const y = 246 + index * 83;
    ctx.fillStyle = '#193b30';
    ctx.textAlign = 'left'; ctx.font = `32px ${typeface}`; ctx.fillText(row.name, 64, y + 51, 530);
    ctx.textAlign = 'right'; ctx.font = `bold 34px ${typeface}`; ctx.fillText(cups(row.amount), 836, y + 51);
    line(y + 83);
  });
  const download = document.createElement('a');
  download.href = canvas.toDataURL('image/png');
  download.download = `水鱼桌单-${name.replace(/[\\/:*?"<>|]/g, '_')}-${date.replaceAll('/', '-')}.png`;
  document.body.appendChild(download);
  download.click();
  download.remove();
}

export function TableSlip({ roomName, history, players }: BookProps & { roomName: string }) {
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState(false);
  const rows = players.map(({ id, name }) => ({ name, amount: cupTotal(history, id) }));
  const finished = history.filter((round) => round.complete).length;
  const current = history.at(-1);
  const summary = `已完 ${finished} 局${current && !current.complete ? ` · 第 ${current.number} 局进行中` : ''}`;
  const date = new Date().toLocaleDateString('zh-CN');
  return <>
    <button type="button" className="table-slip-trigger" onClick={() => { setFailure(false); setOpen(true); }}>本桌桌单</button>
    {open && <Sheet title="本桌桌单" onClose={() => setOpen(false)}>
      <div className="table-ticket">
        <div className="ticket-head"><span>{date}</span><strong>{roomName}</strong></div>
        <div className="ticket-summary">{summary}</div>
        <ul>{rows.map((row, index) => <li key={players[index].id}><span>{row.name}</span><strong>{cups(row.amount)}</strong></li>)}</ul>
      </div>
      <button className="save-slip" type="button" onClick={() => {
        try { saveSlip(roomName, date, summary, rows); setFailure(false); }
        catch { setFailure(true); }
      }}>保存桌单图片</button>
      {failure && <p role="alert">未能保存图片，可截屏保留桌单。</p>}
    </Sheet>}
  </>;
}
