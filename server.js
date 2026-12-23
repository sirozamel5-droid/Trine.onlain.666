const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');const { Pool } = require('pg');
const TelegramBot = require('node-telegram-bot-api');

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
  : null;

if (pool) {
  pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      user_id TEXT PRIMARY KEY,
      name TEXT,
      balance INTEGER DEFAULT 0
    );
  `).catch(console.error);
}

if (process.env.BOT_TOKEN) {
  const bot = new TelegramBot(process.env.BOT_TOKEN, { polling: true });
  bot.onText(/\/add (\S+) (\d+)/, async (msg, match) => {
    if (String(msg.from.id) !== String(process.env.ADMIN_ID)) return;
    const targetId = match[1];
    const amount = parseInt(match[2], 10);
    if (!pool) return bot.sendMessage(msg.chat.id, '❌ База даних не підключена.');
    const res = await pool.query(
      'UPDATE users SET balance = balance + $1 WHERE user_id = $2 RETURNING balance',
      [amount, targetId]
    );
    if (res.rowCount > 0) {
      const newBal = res.rows[0].balance;
      bot.sendMessage(msg.chat.id, `✅ Баланс ID ${targetId} поповнено на +${amount} ₴. Новий баланс: ${newBal} ₴`);
      io.to(`user_${targetId}`).emit('balanceUpdated', newBal);
    } else {
      bot.sendMessage(msg.chat.id, `❌ ID ${targetId} не знайдено. Гравець має спочатку відкрити гру.`);
    }
  });
}


const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(__dirname));

app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const rooms = {
  trinka: [
    { id: 't1', name: 'Пітьорік', suit: '❤️', players: 0, maxPlayers: 6, min: 5, max: 50 },
    { id: 't2', name: 'Двацуня', suit: '♦️', players: 0, maxPlayers: 6, min: 20, max: 200 },
    { id: 't3', name: 'Школота', suit: '♠️', players: 0, maxPlayers: 6, min: 2, max: 20 },
    { id: 't4', name: 'Пітьорік 2', suit: '♠️', players: 0, maxPlayers: 6, min: 5, max: 50 },
    { id: 't5', name: 'Чірік', suit: '♠️', players: 0, maxPlayers: 6, min: 10, max: 100 },
    { id: 't6', name: 'Мажорка', suit: '♦️', players: 0, maxPlayers: 6, min: 50, max: 500 },
    { id: 't7', name: 'Леська', suit: '♠️', players: 0, maxPlayers: 6, min: 200, max: 2000 },
    { id: 't8', name: 'Сало', suit: '♠️', players: 0, maxPlayers: 6, min: 500, max: 5000 },
    { id: 't9', name: 'Сотня', suit: '♠️', players: 0, maxPlayers: 6, min: 100, max: 1000 }
  ],
  blind: [
    { id: 'b1', name: 'Пітьорік', suit: '👁️', players: 0, maxPlayers: 6, min: 5, max: 50 },
    { id: 'b2', name: 'Чірік', suit: '👁️', players: 0, maxPlayers: 6, min: 10, max: 100 },
    { id: 'b3', name: 'Мажорка', suit: '👁️', players: 0, maxPlayers: 6, min: 50, max: 500 },
    { id: 'b4', name: 'Двацуня', suit: '👁️', players: 0, maxPlayers: 6, min: 20, max: 200 },
    { id: 'b5', name: 'Леська', suit: '👁️', players: 0, maxPlayers: 6, min: 200, max: 2000 },
    { id: 'b6', name: 'Школота', suit: '👁️', players: 0, maxPlayers: 6, min: 2, max: 20 }
  ],
  blackjack: [
    { id: 'bj1', name: "BJ П'ятірка", suit: '🃏', players: 0, maxPlayers: 6, min: 5, max: 200 },
    { id: 'bj2', name: 'BJ VIP', suit: '🃏', players: 0, maxPlayers: 6, min: 500, max: 5000 },
    { id: 'bj3', name: 'BJ Десятка', suit: '🃏', players: 0, maxPlayers: 6, min: 10, max: 1000 },
    { id: 'bj4', name: 'BJ Двадцятка', suit: '🃏', players: 0, maxPlayers: 6, min: 20, max: 800 },
    { id: 'bj5', name: 'BJ Мажорка', suit: '🃏', players: 0, maxPlayers: 6, min: 50, max: 1500 },
    { id: 'bj6', name: 'BJ Сотня', suit: '🃏', players: 0, maxPlayers: 6, min: 100, max: 2000 }
  ]
};

const SUITS = ['♣', '♦', '♥', '♠'];
const RANKS = [
  { r: '6', v: 6 }, { r: '7', v: 7 }, { r: '8', v: 8 }, { r: '9', v: 9 },
  { r: '10', v: 10 }, { r: 'J', v: 10 }, { r: 'Q', v: 10 }, { r: 'K', v: 10 }, { r: 'A', v: 11 }
];

function createDeck() {
  const deck = [];
  for (const s of SUITS) {
    for (const rank of RANKS) {
      deck.push({ rank: rank.r, suit: s, val: rank.v });
    }
  }
  return deck.sort(() => Math.random() - 0.5);
}

function calcTrinkaPoints(cards) {
  if (!cards || cards.length < 3) return 0;
  if (cards.every(c => c.rank === 'A')) return 33;
  if (cards[0].rank === cards[1].rank && cards[1].rank === cards[2].rank) {
    return cards[0].rank === '6' ? 36 : cards[0].val * 3;
  }
  const hasJoker = cards.some(c => c.rank === '6' && c.suit === '♣');
  let maxScore = 0;
  for (const s of SUITS) {
    let score = 0;
    for (const c of cards) {
      if (c.rank === '6' && c.suit === '♣') continue;
      if (c.suit === s) score += c.val;
    }
    if (hasJoker) score += 11;
    if (score > maxScore) maxScore = score;
  }
  if (cards.filter(c => c.rank === 'A').length === 2 && maxScore < 22) maxScore = 22;
  return maxScore;
}

const chatHistory = [{ user: 'Система', text: 'Ласкаво просимо до TrineOnline!' }];
const liveTables = {};
const SEATS_ORDER = ['bottom', 'left-bot', 'left-top', 'top', 'right-top', 'right-bot'];

function getOrCreateTable(category, roomId) {
  const roomMeta = rooms[category] && rooms[category].find(r => r.id === roomId);
  if (!roomMeta) return null;
  if (!liveTables[roomId]) {
    liveTables[roomId] = {
      roomId,
      category,
      roomName: roomMeta.name,
      minBet: roomMeta.min,
      maxBet: roomMeta.max,
      pot: 0,
      currentBet: roomMeta.min,
      phase: 'waiting',
      turnIndex: 0,
      players: [],
      winner: null
    };
  }
  return liveTables[roomId];
}

function broadcastTable(roomId) {
  const table = liveTables[roomId];
  if (!table) return;

  table.players.forEach((viewer, viewerIdx) => {
    const mappedPlayers = table.players.map((p, idx) => {
      const relativeIndex = (idx - viewerIdx + table.players.length) % table.players.length;
      const isMe = p.id === viewer.id;
      return {
        id: p.id,
        name: p.name,
        seat: SEATS_ORDER[relativeIndex] || 'top',
        bet: p.bet,
        status: p.status,
        badge: p.badge,
        avatar: p.avatar,
        isMe,
        cards: isMe || table.phase === 'winner' ? p.cards : [],
        points: isMe || table.phase === 'winner' ? p.points : 0
      };
    });

    io.to(viewer.id).emit('tableState', {
      roomId: table.roomId,
      roomName: table.roomName,
      minBet: table.minBet,
      pot: table.pot,
      currentBet: table.currentBet,
      phase: table.phase === 'waiting' ? 'betting' : table.phase,
      svaraEntry: table.svaraEntry || table.minBet * 2,
      players: mappedPlayers,
      winner: table.winner
        ? Object.assign({}, table.winner, { isMe: table.winner.id === viewer.id })
        : null
    });
  });
}

function startNewHand(table) {
  if (table.players.length === 0) return;
  const deck = createDeck();
  table.phase = table.players.length >= 2 ? 'betting' : 'waiting';
  table.pot = table.minBet * table.players.length;
  table.currentBet = table.minBet;
  table.turnIndex = 0;
  table.winner = null;

  table.players.forEach((p, idx) => {
    p.bet = table.minBet;
    p.badge = '';
    p.cards = [deck.pop(), deck.pop(), deck.pop()];
    p.points = calcTrinkaPoints(p.cards);
    p.status = idx === 0 && table.players.length >= 2 ? 'turn' : 'ready';
  });
}

function finishTableRound(table, winner) {
  const netWin = Math.floor(table.pot * 0.95);
  table.phase = 'winner';
  table.winner = {
    id: winner.id,
    name: winner.name,
    avatar: winner.avatar,
    amount: netWin,
    points: winner.points,
    cards: winner.cards
  };
}

function advanceTurnOrFinish(table) {
  const active = table.players.filter(p => p.status !== 'fold');
  if (active.length <= 1) {
    finishTableRound(table, active[0] || table.players[0]);
    return;
  }
  table.turnIndex = (table.turnIndex + 1) % table.players.length;
  if (table.turnIndex === 0) {
    const topScore = Math.max(...active.map(p => p.points));
    const leaders = active.filter(p => p.points === topScore);
    if (leaders.length > 1 && table.phase === 'betting') {
      table.phase = 'svara';
      table.svaraEntry = Math.round(table.pot / 2);
    } else {
      finishTableRound(table, leaders[0]);
    }
  } else {
    table.players.forEach((p, idx) => {
      if (p.status !== 'fold') p.status = idx === table.turnIndex ? 'turn' : 'ready';
    });
  }
}

io.on('connection', (socket) => {
  socket.emit('initData', { rooms, chatHistory, online: io.engine.clientsCount });
  socket.on('authUser', async ({ userId, userName }) => {
    if (!userId) return;
    const uid = String(userId);
    socket.join(`user_${uid}`);
    if (!pool) return socket.emit('balanceUpdated', 0);
    const res = await pool.query(
      `INSERT INTO users (user_id, name, balance) VALUES ($1, $2, 0)
       ON CONFLICT (user_id) DO UPDATE SET name = $2 RETURNING balance`,
      [uid, userName || 'Гравець']
    );
    socket.emit('balanceUpdated', res.rows[0].balance);
  });

  socket.on('changeBalance', async ({ userId, delta }) => {
    if (!userId || !pool) return;
    const uid = String(userId);
    const res = await pool.query(
      'UPDATE users SET balance = GREATEST(0, balance + $1) WHERE user_id = $2 RETURNING balance',
      [Math.round(delta), uid]
    );
    if (res.rowCount > 0) {
      io.to(`user_${uid}`).emit('balanceUpdated', res.rows[0].balance);
    }
  });

  socket.on('chatMessage', (msg) => {
    const entry = { user: msg.user || 'Гравець', text: String(msg.text).slice(0, 120) };
    chatHistory.push(entry);
    if (chatHistory.length > 30) chatHistory.shift();
    io.emit('newChatMessage', entry);
  });

  socket.on('joinRoom', ({ category, roomId, userName }) => {
    const roomMeta = rooms[category] && rooms[category].find(r => r.id === roomId);
    const table = getOrCreateTable(category, roomId);
    if (!roomMeta || !table) return;

    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.category = category;

    if (!table.players.some(p => p.id === socket.id)) {
      table.players.push({
        id: socket.id,
        name: userName || 'Гравець',
        bet: table.minBet,
        status: 'ready',
        badge: '',
        avatar: '😎',
        cards: [],
        points: 0
      });
    }

    roomMeta.players = table.players.length;
    io.emit('updateRooms', rooms);

    startNewHand(table);
    broadcastTable(roomId);
  });

  socket.on('playerAction', ({ action, amount }) => {
    const roomId = socket.data.roomId;
    const table = liveTables[roomId];
    if (!table) return;

    const player = table.players.find(p => p.id === socket.id);
    if (!player) return;

    if (action === 'fold') {
      player.status = 'fold';
      player.badge = 'FOLD';
    } else if (action === 'call' || action === 'raise' || action === 'allin') {
      const add = amount || table.currentBet;
      player.bet += add;
      table.pot += add;
      table.currentBet = Math.max(table.currentBet, add);
      player.badge = action === 'raise' ? `RAISE +${add}` : `CALL +${add}`;
      player.status = 'ready';
    }

    advanceTurnOrFinish(table);
    broadcastTable(roomId);
  });

  socket.on('joinSvara', () => {
    const roomId = socket.data.roomId;
    const table = liveTables[roomId];
    if (!table) return;
    const player = table.players.find(p => p.id === socket.id);
    if (player) {
      table.pot += table.svaraEntry || table.minBet;
      const deck = createDeck();
      player.cards = [deck.pop(), deck.pop(), deck.pop()];
      player.points = calcTrinkaPoints(player.cards);
      player.status = 'ready';
    }
    const active = table.players.filter(p => p.status !== 'fold');
    const winner = active.sort((a, b) => b.points - a.points)[0];
    finishTableRound(table, winner);
    broadcastTable(roomId);
  });

  socket.on('nextRound', () => {
    const roomId = socket.data.roomId;
    const table = liveTables[roomId];
    if (!table) return;
    startNewHand(table);
    broadcastTable(roomId);
  });

  function handleDisconnect() {
    const data = socket.data || {};
    const roomId = data.roomId;
    const category = data.category;
    if (!roomId || !liveTables[roomId]) return;
    const table = liveTables[roomId];
    table.players = table.players.filter(p => p.id !== socket.id);
    const roomMeta = rooms[category] && rooms[category].find(r => r.id === roomId);
    if (roomMeta) roomMeta.players = table.players.length;
    io.emit('updateRooms', rooms);
    broadcastTable(roomId);
  }

  socket.on('leaveRoom', handleDisconnect);
  socket.on('disconnect', handleDisconnect);
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`TrineOnline running on port ${PORT}`));

