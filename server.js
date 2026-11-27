// server.js
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
app.get('/ping', (req, res) => res.status(200).send('pong'));

const POKEMON_DB = JSON.parse(fs.readFileSync('./pokemon_db.json', 'utf-8'));
const ALL_TYPES = [
  'normal','fire','water','grass','electric','ice',
  'fighting','poison','ground','flying','psychic','bug',
  'rock','ghost','dragon','dark','steel','fairy'
];
const MAX_PLAYERS = 10;
const rooms = new Map();

const SPECIAL_CANDIDATES = [
  { id: 'mega', check: p => p.is_mega },
  { id: 'regional', check: p => p.is_regional },
  { id: 'legendary', check: p => p.is_legendary },
  { id: 'gen1_3', check: p => p.gen >= 1 && p.gen <= 3 },
  { id: 'gen4_6', check: p => p.gen >= 4 && p.gen <= 6 },
  { id: 'gen7_9', check: p => p.gen >= 7 && p.gen <= 9 }
];

function normalizeInput(str) {
  return (str || '')
    .toLowerCase()
    .replace(/[\u3041-\u3096]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60))
    .replace(/[\s\-'.:]/g, '');
}

function filterByTypes(typeA, typeB) {
  const isSingle = typeA === typeB;
  return POKEMON_DB.filter(p => {
    if (isSingle) return p.is_single && p.types[0] === typeA;
    return !p.is_single && p.types.includes(typeA) && p.types.includes(typeB);
  });
}

function getPublicRoomList() {
  const list = [];
  rooms.forEach((r, code) => {
    list.push({
      code,
      title: r.title,
      playerCount: r.players.length,
      maxPlayers: MAX_PLAYERS,
      maxRounds: r.maxRounds,
      state: r.state
    });
  });
  return list;
}

function broadcastRoomState(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return;
  io.to(roomCode).emit('room_update', {
    code: room.code,
    title: room.title,
    hostId: room.hostId,
    maxRounds: room.maxRounds,
    currentRound: room.currentRound,
    state: room.state,
    players: room.players,
    pickers: room.pickers,
    selectedTypes: room.selectedTypes,
    specialId: room.specialCondition ? room.specialCondition.id : null
  });
}

function startNextRound(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return;
  clearTimeout(room.timer);

  if (room.currentRound >= room.maxRounds) {
    room.state = 'FINISHED';
    const sorted = [...room.players].sort((a, b) => b.score - a.score);
    io.to(roomCode).emit('game_over', { rankings: sorted });
    broadcastRoomState(roomCode);
    return;
  }

  room.currentRound += 1;
  room.state = 'PICKING';
  room.selectedTypes = {};
  room.specialCondition = null;
  room.validPool = [];

  const shuffled = [...room.players].sort(() => Math.random() - 0.5);
  room.pickers = shuffled.length >= 2 ? [shuffled[0].id, shuffled[1].id] : [shuffled[0].id, shuffled[0].id];

  broadcastRoomState(roomCode);
  io.to(roomCode).emit('system_event', {
    type: 'picking_start',
    round: room.currentRound,
    maxRounds: room.maxRounds
  });

  room.timer = setTimeout(() => {
    room.pickers.forEach((_, idx) => {
      const slot = idx === 0 ? 'A' : 'B';
      if (!room.selectedTypes[slot]) {
        room.selectedTypes[slot] = ALL_TYPES[Math.floor(Math.random() * ALL_TYPES.length)];
      }
    });
    evaluateTypesAndStartQuiz(roomCode);
  }, 15000);
}

function evaluateTypesAndStartQuiz(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return;
  clearTimeout(room.timer);

  const typeA = room.selectedTypes.A;
  const typeB = room.selectedTypes.B;
  const basePool = filterByTypes(typeA, typeB);

  if (basePool.length === 0) {
    io.to(roomCode).emit('system_event', { type: 'invalid_combo', typeA, typeB });
    room.currentRound -= 1;
    setTimeout(() => startNextRound(roomCode), 2000);
    return;
  }

  let chosenSpecial = null;
  if (Math.random() < 0.20) {
    const possible = SPECIAL_CANDIDATES.filter(cond => basePool.some(cond.check));
    if (possible.length > 0) {
      chosenSpecial = possible[Math.floor(Math.random() * possible.length)];
    }
  }

  room.specialCondition = chosenSpecial;
  room.validPool = chosenSpecial ? basePool.filter(chosenSpecial.check) : basePool;
  room.state = 'BATTLING';

  broadcastRoomState(roomCode);
  io.to(roomCode).emit('quiz_start', {
    round: room.currentRound,
    typeA,
    typeB,
    isSingle: typeA === typeB,
    specialId: chosenSpecial ? chosenSpecial.id : null,
    totalCount: room.validPool.length
  });

  room.hintTimer = setTimeout(() => {
    if (room.state !== 'BATTLING') return;
    const sample = room.validPool[Math.floor(Math.random() * room.validPool.length)];
    io.to(roomCode).emit('quiz_hint', {
      names: sample.names,
      silhouetteImg: sample.img
    });
  }, 12000);

  room.timer = setTimeout(() => {
    if (room.state !== 'BATTLING') return;
    endRound(roomCode, null, null);
  }, 25000);
}

function endRound(roomCode, winnerPlayer, matchedPokemon) {
  const room = rooms.get(roomCode);
  if (!room || room.state === 'ROUND_END') return;
  clearTimeout(room.timer);
  clearTimeout(room.hintTimer);

  room.state = 'ROUND_END';
  const points = room.specialCondition ? 2 : 1;
  if (winnerPlayer) winnerPlayer.score += points;

  io.to(roomCode).emit('round_result', {
    winnerName: winnerPlayer ? winnerPlayer.nickname : null,
    pointsEarned: winnerPlayer ? points : 0,
    matchedPokemon: matchedPokemon ? { id: matchedPokemon.id, names: matchedPokemon.names, img: matchedPokemon.img } : null,
    allAnswers: room.validPool.slice(0, 24).map(p => ({ id: p.id, names: p.names, img: p.img })),
    totalAnswerCount: room.validPool.length
  });

  broadcastRoomState(roomCode);
  room.timer = setTimeout(() => startNextRound(roomCode), 5000);
}

io.on('connection', (socket) => {
  socket.nickname = 'Trainer';
  socket.currentRoom = null;

  socket.emit('room_list', getPublicRoomList());

  socket.on('set_nickname', (name) => {
    socket.nickname = (name || 'Trainer').trim().slice(0, 12);
    socket.emit('nickname_ok', socket.nickname);
  });

  socket.on('create_room', ({ title, maxRounds }) => {
    const code = Math.random().toString(36).substring(2, 6).toUpperCase();
    const rounds = Math.min(Math.max(parseInt(maxRounds) || 10, 3), 50);

    rooms.set(code, {
      code,
      title: (title || `${socket.nickname}'s Room`).slice(0, 20),
      hostId: socket.id,
      maxRounds: rounds,
      currentRound: 0,
      state: 'WAITING',
      players: [{ id: socket.id, nickname: socket.nickname, score: 0 }],
      pickers: [],
      selectedTypes: {},
      specialCondition: null,
      validPool: [],
      timer: null,
      hintTimer: null
    });

    socket.join(code);
    socket.currentRoom = code;
    broadcastRoomState(code);
    io.emit('room_list', getPublicRoomList());
  });

  socket.on('join_room', (code) => {
    const cleanCode = (code || '').toUpperCase().trim();
    const room = rooms.get(cleanCode);

    if (!room) return socket.emit('error_code', 'room_not_found');
    if (room.players.length >= MAX_PLAYERS) return socket.emit('error_code', 'room_full');
    if (room.state !== 'WAITING' && room.state !== 'FINISHED') return socket.emit('error_code', 'room_playing');

    room.players.push({ id: socket.id, nickname: socket.nickname, score: 0 });
    socket.join(cleanCode);
    socket.currentRoom = cleanCode;

    broadcastRoomState(cleanCode);
    io.to(cleanCode).emit('system_event', {
      type: 'player_joined',
      nickname: socket.nickname,
      count: room.players.length,
      max: MAX_PLAYERS
    });
    io.emit('room_list', getPublicRoomList());
  });

  socket.on('start_game', () => {
    const room = rooms.get(socket.currentRoom);
    if (!room || room.hostId !== socket.id) return;
    room.players.forEach(p => p.score = 0);
    room.currentRound = 0;
    io.emit('room_list', getPublicRoomList());
    startNextRound(room.code);
  });

  socket.on('pick_type', ({ slot, type }) => {
    const room = rooms.get(socket.currentRoom);
    if (!room || room.state !== 'PICKING') return;
    if (!ALL_TYPES.includes(type)) return;

    const expectedPickerId = slot === 'A' ? room.pickers[0] : room.pickers[1];
    if (socket.id !== expectedPickerId) return;

    room.selectedTypes[slot] = type;
    broadcastRoomState(room.code);

    if (room.selectedTypes.A && room.selectedTypes.B) {
      evaluateTypesAndStartQuiz(room.code);
    }
  });

  socket.on('chat_or_answer', (rawText) => {
    const room = rooms.get(socket.currentRoom);
    if (!room) return;
    const text = (rawText || '').trim();
    if (!text) return;

    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;

    io.to(room.code).emit('chat_msg', { nickname: player.nickname, text });

    if (room.state === 'BATTLING') {
      const normalized = normalizeInput(text);
      const matched = room.validPool.find(p => p.accepted_answers.includes(normalized));
      if (matched) endRound(room.code, player, matched);
    }
  });

  socket.on('disconnect', () => {
    const code = socket.currentRoom;
    if (!code || !rooms.has(code)) return;

    const room = rooms.get(code);
    room.players = room.players.filter(p => p.id !== socket.id);

    if (room.players.length === 0) {
      clearTimeout(room.timer);
      clearTimeout(room.hintTimer);
      rooms.delete(code);
    } else {
      if (room.hostId === socket.id) {
        room.hostId = room.players[0].id;
        io.to(code).emit('system_event', { type: 'host_changed', nickname: room.players[0].nickname });
      }
      broadcastRoomState(code);
    }
    io.emit('room_list', getPublicRoomList());
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 포켓몬 멀티플레이 퀴즈 서버 가동 중: http://localhost:${PORT}`);
});