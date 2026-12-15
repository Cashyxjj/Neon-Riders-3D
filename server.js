const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const Core = require('./public/core.js');
const Bots = require('./public/bots.js');
const store = require('./store.js');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e5 });
app.use(express.static(path.join(__dirname, 'public')));

const STEP_MS = 60;
const MODES = ['casual', 'ranked'];
const DROPS = Object.keys(Core.DROPS);
const palette = ['#35eaff', '#ff3c91', '#a7ff4f', '#b58cff', '#ffb347', '#48a7ff', '#ff5e5e', '#5dffca', '#f5f76b', '#ff78e8'];
const rooms = new Map();

function makeRoom(id, mode, drops, botLevel) {
  const room = {
    id, mode, botLevel: botLevel || null, ranked: mode === 'ranked',
    board: botLevel ? 'bots-' + botLevel : 'players',
    game: Core.createGame('large', drops), timer: null, step: 0,
    pending: new Map() // ranked round entrants still undecided: player id -> account
  };
  rooms.set(id, room);
  return room;
}
// Four public queues, so players only meet others who picked the same mode and item amount.
for (const m of MODES) for (const d of DROPS) makeRoom(`${m}-${d}`, m, d);

app.get('/health', (_, res) => res.json({ ok: true, players: [...rooms.values()].reduce((n, r) => n + humans(r).length, 0) }));

const humans = room => [...room.game.players.values()].filter(p => !p.isBot);
const cleanName = v => String(v || 'Rider').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 16) || 'Rider';
const arenaInfo = g => ({ key: g.sizeKey, w: g.W, h: g.H });
const queueCounts = () => Object.fromEntries([...rooms.values()].filter(r => !r.botLevel).map(r => [r.id, humans(r).length]));

function snapshot(room, delta) {
  const s = room.game.snapshot(delta);
  if (room.botLevel) s.difficulty = room.botLevel;
  if (room.ranked) for (const p of s.players) {
    const seat = room.game.players.get(p.id);
    if (seat.account) p.streak = store.streakOf(seat.account, room.board);
  }
  return s;
}
const emit = (room, event, data) => io.to(room.id).emit(event, data);
// Full state (every trail) only when something big changed; ticks send just the new/removed cells.
const emitState = room => { emit(room, 'state', snapshot(room)); room.game.clearDirty(); };
const emitDelta = room => emit(room, 'state', snapshot(room, true));
const publishLobby = () => io.emit('lobby', { queues: queueCounts() });

function decide(room, id, won) {
  const account = room.pending.get(id);
  if (!account) return;
  room.pending.delete(id);
  store.record(account, room.board, won);
  io.emit('ranksChanged');
}
function stopTimer(room) { clearInterval(room.timer); room.timer = null; }
function finishRound(room, winner, eliminated) {
  const g = room.game;
  if (!room.timer) return; // not g.running: the game core clears that itself when a round ends
  g.finish(winner); stopTimer(room);
  for (const id of [...room.pending.keys()]) decide(room, id, !!winner && winner.id === id);
  emit(room, 'roundOver', {
    winner: winner ? winner.name : null,
    eliminated: !!eliminated,
    scores: [...g.players.values()].map(p => ({ id: p.id, name: p.name, score: g.scores.get(p.id) || 0 }))
  });
  emitState(room);
}
function serverTick(room) {
  const g = room.game;
  room.step++;
  const think = list => { if (room.botLevel) for (const p of list) if (p.isBot && p.alive) Bots.botThink(g, p, room.step, Bots.BOT_CFG[room.botLevel]); };
  think(g.players.values());
  const r = g.tick(think); // bots also get to steer between the two cells of a nitro move
  // A crash is a loss straight away, so the streak updates while others race on.
  for (const id of [...room.pending.keys()]) if (!g.players.get(id)?.alive && !(r && r.over)) decide(room, id, false);
  if (r && r.over) finishRound(room, r.winner);
  // Your ranked bot result is settled once you crash, so don't make you watch the bots.
  else if (room.botLevel && humans(room).every(p => !p.alive)) finishRound(room, null, true);
  else emitDelta(room);
}
function resetRound(room) {
  const g = room.game;
  stopTimer(room); room.step = 0; room.pending.clear();
  const running = g.reset();
  if (running && room.ranked) for (const p of g.players.values()) if (p.alive && p.account) room.pending.set(p.id, p.account);
  emitState(room);
  if (running) { emit(room, 'roundStart'); room.timer = setInterval(serverTick, STEP_MS, room); }
  else if (g.players.size) emit(room, 'waiting', 'Waiting for at least two riders with clear space to start.');
}

// Leaving or disconnecting during a ranked round counts as a loss.
function dropPlayer(socket) {
  const room = rooms.get(socket.data.seat);
  socket.data.seat = null;
  if (!room) return;
  const g = room.game, p = g.players.get(socket.id);
  if (!p) return;
  decide(room, socket.id, false);
  if (room.botLevel) { stopTimer(room); rooms.delete(room.id); return; }
  g.removePlayer(socket.id);
  publishLobby();
  socket.to(room.id).emit('opponentLeft', `${p.name} left the arena.`);
  if (g.running) {
    const alive = [...g.players.values()].filter(v => v.alive);
    if (alive.length <= 1) finishRound(room, alive[0] || null); else emitState(room);
  } else {
    emitState(room);
    if (g.players.size < 2) { g.roundOver = false; emit(room, 'waiting', 'Waiting for more riders…'); }
  }
}

function watch(socket, room) {
  if (socket.data.view === room.id) return;
  if (socket.data.view) socket.leave(socket.data.view);
  socket.data.view = room.id;
  socket.join(room.id);
}
const sendRoom = (socket, room) => { socket.emit('arena', arenaInfo(room.game)); socket.emit('state', snapshot(room)); };

// Slows down password guessing and mass signups from one address.
const attempts = new Map();
setInterval(() => attempts.clear(), 10 * 60 * 1000).unref();
function tooMany(socket) {
  const fwd = process.env.TRUST_PROXY && socket.handshake.headers['x-forwarded-for'];
  const ip = fwd ? fwd.split(',').pop().trim() : socket.handshake.address;
  const n = (attempts.get(ip) || 0) + 1;
  attempts.set(ip, n);
  return n > 30;
}

io.on('connection', socket => {
  const reply = ack => (typeof ack === 'function' ? ack : () => {});
  const seated = () => rooms.get(socket.data.seat);
  socket.emit('lobby', { queues: queueCounts() });

  function signedIn(result) {
    if (result.ok) { socket.data.account = result.key; socket.data.username = result.username; socket.data.token = result.token; }
    return result.ok ? { ok: true, username: result.username, token: result.token } : result;
  }
  for (const action of ['signup', 'login']) socket.on(action, async (d, ack) => {
    if (seated()) return reply(ack)({ error: 'Leave the arena first.' });
    if (tooMany(socket)) return reply(ack)({ error: 'Too many attempts. Try again in a few minutes.' });
    try {
      const result = await store[action](d?.username, d?.password);
      if (seated()) return reply(ack)({ error: 'Leave the arena first.' });
      reply(ack)(signedIn(result));
    } catch (e) { console.error(e); reply(ack)({ error: 'The server could not save that. Try again.' }); }
  });
  socket.on('resume', (token, ack) => reply(ack)(seated() ? { error: 'Leave the arena first.' } : signedIn(store.resume(token))));
  socket.on('logout', () => {
    dropPlayer(socket); store.logout(socket.data.token);
    socket.data.account = socket.data.username = socket.data.token = null;
  });
  socket.on('leaderboard', (board, ack) => reply(ack)(store.leaderboard(board, socket.data.account)));

  socket.on('watch', d => {
    if (seated()) return;
    const room = rooms.get(`${d?.mode}-${d?.drops}`);
    if (room) { watch(socket, room); sendRoom(socket, room); }
  });

  // A client that missed a full state (or got out of step) asks for a fresh one.
  socket.on('sync', () => {
    const room = seated() || rooms.get(socket.data.view);
    if (room) sendRoom(socket, room);
  });

  socket.on('setArena', k => {
    const room = seated() || rooms.get(socket.data.view);
    if (!room) return;
    const g = room.game;
    if (room.ranked || room.botLevel || g.running || !Object.prototype.hasOwnProperty.call(Core.SIZES, k)) { socket.emit('arena', arenaInfo(g)); return; }
    stopTimer(room); g.setSize(k);
    emit(room, 'arena', arenaInfo(g)); emitState(room);
    if (g.players.size >= 2) resetRound(room);
  });

  socket.on('join', d => {
    if (seated()) return;
    const room = rooms.get(`${d?.mode}-${d?.drops}`);
    if (!room || room.botLevel) return;
    const account = socket.data.account || null;
    let name = socket.data.username;
    if (room.ranked) {
      if (!account) return socket.emit('joinError', 'Sign up or log in to play ranked.');
      if ([...io.sockets.sockets.values()].some(s => s !== socket && s.data.account === account && rooms.get(s.data.seat)?.ranked))
        return socket.emit('joinError', 'This account is already in a ranked arena.');
    }
    if (!name) {
      name = cleanName(d.name);
      if (store.isRegistered(name)) return socket.emit('joinError', 'That name belongs to an account. Log in or pick another.');
    }
    watch(socket, room);
    const g = room.game;
    const used = new Set([...g.players.values()].map(v => v.color));
    const color = palette.find(c => !used.has(c)) || `hsl(${Math.floor(Math.random() * 360)} 100% 65%)`;
    const p = g.addPlayer(socket.id, name, color, { account });
    socket.data.seat = room.id;
    socket.emit('joined', { id: socket.id, color });
    sendRoom(socket, room);
    publishLobby();
    if (g.running) {
      // Ranked late joiners wait for the next round so everyone starts evenly.
      if (room.ranked) { socket.emit('notice', 'YOU RACE FROM THE NEXT ROUND'); emitState(room); }
      else if (g.placePlayer(p)) { emit(room, 'riderJoined', { name: p.name }); emitState(room); }
      else { g.removePlayer(socket.id); socket.data.seat = null; socket.emit('joinError', 'The arena is full of trails. Wait for the next round.'); publishLobby(); }
    } else if (g.players.size >= 2) resetRound(room);
    else { socket.emit('waiting', 'You are in. Waiting for more riders…'); emitState(room); }
  });

  socket.on('startRankedBots', d => {
    if (seated()) return;
    if (!socket.data.account) return socket.emit('joinError', 'Sign up or log in to play ranked.');
    const level = ['easy', 'normal', 'hard', 'impossible'].includes(d?.difficulty) ? d.difficulty : 'normal';
    const room = makeRoom('bot:' + socket.id, 'ranked', DROPS.includes(d?.drops) ? d.drops : 'medium', level);
    watch(socket, room);
    room.game.addPlayer(socket.id, socket.data.username, palette[0], { account: socket.data.account });
    ['NEON-01', 'NEON-02', 'NEON-03'].forEach((n, i) => room.game.addPlayer('bot-' + (i + 1), n, palette[i + 1], { isBot: true }));
    socket.data.seat = room.id;
    socket.emit('joined', { id: socket.id, color: palette[0] });
    socket.emit('arena', arenaInfo(room.game));
    resetRound(room);
  });

  socket.on('turn', dir => seated()?.game.turn(socket.id, dir));
  socket.on('boost', on => seated()?.game.setBoost(socket.id, !!on));
  socket.on('playAgain', () => { const room = seated(); if (room && room.game.players.size >= 2 && !room.game.running) resetRound(room); });
  socket.on('leaveQueue', () => {
    if (!seated()) return;
    dropPlayer(socket);
    socket.data.view && socket.leave(socket.data.view);
    socket.data.view = null;
    socket.emit('left');
  });
  socket.on('disconnect', () => dropPlayer(socket));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`TRON Online 3D running on port ${PORT}`));
