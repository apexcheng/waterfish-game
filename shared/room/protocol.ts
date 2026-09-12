import type { RoundAction } from '../game/state-machine.js';
import type { ClientRoundState } from '../game/view.js';

export type RoomPlayerView = {
  id: string;
  name: string;
  isDealer: boolean;
  connected: boolean;
};

export type RoomView = {
  id: string;
  name: string;
  status: 'waiting' | 'playing';
  selfId: string;
  players: RoomPlayerView[];
  round?: ClientRoundState;
};

export type RoomSession = {
  roomId: string;
  playerId: string;
  token: string;
};

export type RoomSuccess = { ok: true; session: RoomSession; room: RoomView };
export type RoomFailure = { ok: false; error: string };
export type RoomReply = RoomSuccess | RoomFailure;
export type ActionReply = { ok: true } | RoomFailure;

export type ClientToServerEvents = {
  'room:create': (input: { roomName: string; playerName: string }, reply: (result: RoomReply) => void) => void;
  'room:join': (input: { roomId: string; playerName: string }, reply: (result: RoomReply) => void) => void;
  'room:resume': (session: RoomSession, reply: (result: RoomReply) => void) => void;
  'room:start': (reply: (result: ActionReply) => void) => void;
  'room:action': (action: RoundAction, reply: (result: ActionReply) => void) => void;
};

export type ServerToClientEvents = {
  'room:update': (room: RoomView) => void;
  'room:error': (message: string) => void;
};
