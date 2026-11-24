import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Server } from 'socket.io';

import type { Card } from '../shared/game/types.js';
import type { ActionReply, ClientToServerEvents, RoomReply, RoomSession, ServerToClientEvents } from '../shared/room/protocol.js';
import { RoomManager } from './room.js';

type SocketData = { session?: RoomSession };

export function createGameServer(options: { dataDirectory?: string; deckFactory?: () => Card[] } = {}) {
  const httpServer = createServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  const io = new Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>(httpServer, {
    cors: { origin: true, credentials: true },
  });
  const rooms = new RoomManager(options.deckFactory, options.dataDirectory);

  const broadcast = (roomId: string) => {
    for (const session of rooms.sessions(roomId)) {
      io.to(session.token).emit('room:update', rooms.view(roomId, session.playerId));
    }
  };

  io.on('connection', (socket) => {
    const disconnectSeatIfEmpty = (session: RoomSession) => {
      if (io.sockets.adapter.rooms.has(session.token)) return;
      rooms.disconnect(session);
      broadcast(session.roomId);
    };
    const attach = (session: RoomSession) => {
      const previous = socket.data.session;
      if (previous && previous.token !== session.token) {
        socket.leave(previous.token);
        disconnectSeatIfEmpty(previous);
      }
      socket.data.session = session;
      socket.join(session.token);
    };

    const enterRoom = (enter: () => RoomReply, reply: (result: RoomReply) => void) => {
      try {
        const result = enter();
        if (result.ok) {
          attach(result.session);
          broadcast(result.session.roomId);
        }
        reply(result);
      } catch (error) {
        reply({ ok: false, error: error instanceof Error ? error.message : '进入房间失败。' });
      }
    };
    socket.on('room:create', (input, reply) => enterRoom(() => rooms.createRoom(input.roomName, input.playerName), reply));
    socket.on('room:join', (input, reply) => enterRoom(() => rooms.joinRoom(input.roomId, input.playerName), reply));
    socket.on('room:resume', (session, reply) => enterRoom(() => rooms.resume(session), reply));

    const start = (manual: boolean, reply: (result: ActionReply) => void) => {
      try {
        if (!socket.data.session) throw new Error('请先创建或加入房间。');
        rooms.start(socket.data.session, manual);
        broadcast(socket.data.session.roomId);
        reply({ ok: true });
      } catch (error) {
        reply({ ok: false, error: error instanceof Error ? error.message : '开始牌局失败。' });
      }
    };
    socket.on('room:start', (reply) => start(false, reply));
    socket.on('room:start-manual', (reply) => start(true, reply));

    socket.on('room:reaction', (kind, reply) => {
      try {
        if (!socket.data.session) throw new Error('请先创建或加入房间。');
        const reaction = rooms.reaction(socket.data.session, kind);
        const seats = rooms.sessions(reaction.roomId).map((session) => session.token);
        io.to(seats).emit('room:reaction', reaction);
        reply({ ok: true });
      } catch (error) {
        reply({ ok: false, error: error instanceof Error ? error.message : '互动失败。' });
      }
    });

    socket.on('room:action', (action, reply) => {
      try {
        if (!socket.data.session) throw new Error('请先创建或加入房间。');
        rooms.dispatch(socket.data.session, action);
        broadcast(socket.data.session.roomId);
        reply({ ok: true });
      } catch (error) {
        reply({ ok: false, error: error instanceof Error ? error.message : '牌局操作失败。' });
      }
    });

    socket.on('disconnect', () => {
      const session = socket.data.session;
      if (session) disconnectSeatIfEmpty(session);
    });
  });

  return { httpServer, io };
}

const isEntryPoint = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isEntryPoint) {
  const port = Number(process.env.WATERFISH_PORT || 3001);
  const appData = process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
  const { httpServer } = createGameServer({ dataDirectory: join(appData, 'WaterfishGame', 'rooms') });
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Waterfish server listening on http://localhost:${port}`);
  });
}
