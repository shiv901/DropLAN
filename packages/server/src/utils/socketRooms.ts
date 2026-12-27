import type { Server as SocketIOServer, Socket } from 'socket.io';

export const RENDERER_ROOM = 'renderer';
export const AUTH_PHONES_ROOM = 'phones-auth';

const peerServers = new WeakMap<SocketIOServer, Set<SocketIOServer>>();

/** Link a secondary Socket.IO instance (HTTPS Android) to the primary HTTP Socket.IO instance. */
export function registerPeerSocketServer(
  primaryIo: SocketIOServer,
  secondaryIo: SocketIOServer
): void {
  let set = peerServers.get(primaryIo);
  if (!set) {
    set = new Set<SocketIOServer>();
    peerServers.set(primaryIo, set);
  }
  set.add(secondaryIo);
}

function getAllTargets(io: SocketIOServer): SocketIOServer[] {
  const peers = peerServers.get(io);
  return peers ? [io, ...Array.from(peers)] : [io];
}

/**
 * Emit to specific room(s) when Socket.IO room routing is present,
 * falling back to `io.emit` for minimal unit-test mocks.
 * - `'renderer'` emits strictly on `primaryIo`.
 * - `'phones-auth'` fans out across primary (browser) and linked peer (Android HTTPS) servers.
 */
export function emitToRooms(
  io: SocketIOServer,
  rooms: string | string[],
  event: string,
  payload: unknown
): void {
  if (typeof (io as { to?: unknown }).to !== 'function') {
    io.emit(event, payload);
    return;
  }

  const roomList = Array.isArray(rooms) ? rooms : [rooms];
  const hasRenderer = roomList.includes(RENDERER_ROOM);
  const hasPhones = roomList.includes(AUTH_PHONES_ROOM);

  if (hasRenderer) {
    io.to(RENDERER_ROOM).emit(event, payload);
  }
  if (hasPhones) {
    for (const target of getAllTargets(io)) {
      target.to(AUTH_PHONES_ROOM).emit(event, payload);
    }
  }
  for (const room of roomList) {
    if (room !== RENDERER_ROOM && room !== AUTH_PHONES_ROOM) {
      for (const target of getAllTargets(io)) {
        target.to(room).emit(event, payload);
      }
    }
  }
}

/** Emit an event to a specific socket ID across primary and linked peer Socket.IO servers. */
export function emitToSocketId(
  io: SocketIOServer,
  socketId: string,
  event: string,
  payload: unknown
): void {
  for (const target of getAllTargets(io)) {
    if (target.sockets?.sockets?.has(socketId)) {
      target.to(socketId).emit(event, payload);
      return;
    }
  }
  io.to(socketId).emit(event, payload);
}

/** Broadcast an event to every connected socket on primary and linked peer Socket.IO servers. */
export function broadcastAllSockets(io: SocketIOServer, event: string, payload: unknown): void {
  for (const target of getAllTargets(io)) {
    target.emit(event, payload);
  }
}

/** Locate an active socket instance by ID across primary and linked peer Socket.IO servers. */
export function findConnectedSocket(io: SocketIOServer, socketId: string): Socket | undefined {
  for (const target of getAllTargets(io)) {
    const sock = target.sockets?.sockets?.get(socketId);
    if (sock) return sock;
  }
  return undefined;
}
