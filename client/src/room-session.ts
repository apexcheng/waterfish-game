import type { RoomSession, RoomView } from '../../shared/room/protocol';

const sessionKey = 'waterfish-room-session';

export function invitedRoom(): string {
  const id = new URLSearchParams(window.location.search).get('room')?.trim().toUpperCase();
  return id && /^[0-9A-F]{6}$/.test(id) ? id : '';
}

export function savedSession(roomId?: string): RoomSession | null {
  try {
    const storage = window.localStorage;
    const raw = (roomId && storage.getItem(`${sessionKey}:${roomId}`)) || storage.getItem(sessionKey);
    const value = raw && JSON.parse(raw);
    return value?.playerId && value.token && value.roomId && (!roomId || roomId === value.roomId) ? value : null;
  } catch {
    return null;
  }
}

export function rememberSession(session: RoomSession) {
  const raw = JSON.stringify(session);
  window.localStorage.setItem(sessionKey, raw);
  window.localStorage.setItem(`${sessionKey}:${session.roomId}`, raw);
}

export function forgetSession(roomId: string) {
  if (savedSession()?.roomId === roomId) window.localStorage.removeItem(sessionKey);
  window.localStorage.removeItem(`${sessionKey}:${roomId}`);
}

export function catchupText(room: RoomView, previous: RoomView | null): string {
  const { round, selfId } = room;
  if (!round) return '已回到房间，等待开局。';
  const name = (id: string) => id === selfId ? '你' : room.players.find((player) => player.id === id)?.name ?? '玩家';
  const me = round.players[selfId];
  if (!me) return '本局已结束。';
  const current = room.history.at(-1);
  const seen = previous?.id === room.id ? previous.history.at(-1) : undefined;
  const recent = current?.events.slice(seen?.number === current.number ? seen.events.length : 0) ?? [];
  const event = recent.slice().reverse().find((item) => item.actorId === selfId || item.targetId === selfId) ?? recent.at(-1);
  const actor = round.phase === 'PLAYER_RESPONSE' ? round.currentTargetId : round.dealerId;
  const phases = {
    DEALING: selfId === round.dealerId ? '可以继续发牌' : '庄家正在发牌',
    PAIRING: round.lockedPlayerIds.includes(selfId) ? '等其他玩家组牌' : '请组牌',
    DECLARING: selfId === round.dealerId || me.declaration || round.waterFishPlayerIds.includes(selfId) ? '等闲家选玩法' : '请选择玩法',
    DEALER_ACTION: `现在轮到${name(round.dealerId)}处理`,
    PLAYER_RESPONSE: `现在轮到${name(actor ?? selfId)}回应`,
    SETTLEMENT: '本局杯数已结算',
    ROUND_END: '本局已结束',
  };
  return (event ? `${name(event.actorId)}：${event.label}。` : '') + phases[round.phase] + '。';
}
