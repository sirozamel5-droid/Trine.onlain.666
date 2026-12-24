const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { Pool } = require('pg');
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

const app = express();
const server = http.createServer(app);
const io = new Server(server);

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

// Підрахунок очок як у TrineOnline (10♣ + 9♦ + 10♦ = 19, тріньки, джокер 6♣)
function calcTrinkaPoints(cards) {
  if (!cards || cards.length < 3) return 0;
  const hasJoker = cards.some(c => c.rank === '6' && c.suit === '♣');
  const nonJokers = cards.filter(c => !(c.rank === '6' && c.suit === '♣'));

  if (hasJoker) {
    const [c1, c2] = nonJokers;
    if (c1.rank === 'A' && c2.rank === 'A') return 41;
    if (c1.rank === c2.rank) return c1.rank === '6' ? 36 : 30;
    if (c1.suit === c2.suit) return c1.val + c2.val + 11;
    return Math.max(c1.val, c2.val) + 11;
  }

  if (cards[0].rank === cards[1].rank && cards[1].rank === cards[2].rank) {
    if (cards[0].rank === 'A') return 33;
    if (cards[0].rank === '6') return 36;
    return 30;
  }

  if (cards.filter(c => c.rank === 'A').length === 2) return 22;

  let maxScore = 0;
  for (const s of SUITS) {
    let score = 0;
    for (const c of cards) {
      if (c.suit === s) score += c.val;
    }
    if (score > maxScore) maxScore = score;
  }
  return maxScore;
}

// Чат на 40 повідомлень (при 41-му найстаріше видаляється)
const chatHistory = [{ user: 'Система', text: 'Ласкаво просимо до TrineOnline!' }];
const MAX_CHAT_MESSAGES = 40;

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
      currentBlindBet: roomMeta.min,
      phase: 'waiting', // 'waiting' | 'ready_check' | 'betting' | 'svara' | 'winner'
      turnIndex: 0,
      turnTimer: null,
      timeLeft: 10,
      players: [],
      winner: null
    };
  }
  return liveTables[roomId];
}

function clearTableTimer(table) {
  if (table.turnTimer) {
    clearInterval(table.turnTimer);
    table.turnTimer = null;
  }
}

function startTurnTimer(table) {
  clearTableTimer(table);
  table.timeLeft = 10;
  const activePlayer = table.players[table.turnIndex];
  if (!activePlayer) return;

  io.to(table.roomId).emit('turnTimerTick', {
    activePlayerId: activePlayer.id,
    timeLeft: table.timeLeft
  });

  table.turnTimer = setInterval(() => {
    table.timeLeft -= 1;
    io.to(table.roomId).emit('turnTimerTick', {
      activePlayerId: activePlayer.id,
      timeLeft: table.timeLeft
    });

    if (table.timeLeft <= 0) {
      clearTableTimer(table);
      // Якщо за 10 секунд не натиснув — програв (автопас)
      activePlayer.status = 'fold';
      activePlayer.badge = 'ЧАС ВИЙШОВ';
      advanceTurnOrFinish(table);
      broadcastTable(table.roomId);
    }
  }, 1000);
}

function broadcastTable(roomId) {
  const table = liveTables[roomId];
  if (!table) return;

  table.players.forEach((viewer, viewerIdx) => {
    const mappedPlayers = table.players.map((p, idx) => {
      const relativeIndex = (idx - viewerIdx + table.players.length) % table.players.length;
      const isMe = p.id === viewer.id;
      const canSeeCards = (isMe && !p.isBlind) || table.phase === 'winner';
      return {
        id: p.id,
        name: p.name,
        seat: SEATS_ORDER[relativeIndex] || 'top',
        bet: p.bet,
        status: p.status,
        isReady: p.isReady,
        isBlind: p.isBlind,
        badge: p.badge,
        avatar: p.avatar,
        isMe,
        cards: canSeeCards ? p.cards : [],
        points: canSeeCards ? p.points : 0
      };
    });

    const activePlayer = table.players[table.turnIndex];
    io.to(viewer.id).emit('tableState', {
      roomId: table.roomId,
      category: table.category,
      roomName: table.roomName,
      minBet: table.minBet,
      maxBet: table.maxBet,
      pot: table.pot,
      blindBet: table.currentBlindBet,
      openBet: table.currentBlindBet * 2,
      phase: table.phase,
      activePlayerId: activePlayer ? activePlayer.id : null,
      timeLeft: table.timeLeft,
      svaraEntry: table.svaraEntry || table.minBet * 2,
      players: mappedPlayers,
      winner: table.winner
        ? Object.assign({}, table.winner, { isMe: table.winner.id === viewer.id })
        : null
    });
  });
}

function updateRoomPhaseOnJoin(table) {
  clearTableTimer(table);
  if (table.players.length < 2) {
    table.phase = 'waiting';
    table.pot = 0;
    table.players.forEach(p => { p.isReady = false; p.status = 'waiting'; p.cards = []; p.badge = ''; });
  } else if (table.phase === 'waiting') {
    table.phase = 'ready_check';
    table.players.forEach(p => { p.isReady = false; p.status = 'not-ready'; p.cards = []; p.badge = ''; });
  }
}

function startNewHand(table) {
  if (table.players.length < 2) {
    updateRoomPhaseOnJoin(table);
    return;
  }
  const deck = createDeck();
  table.phase = 'betting';
  table.currentBlindBet = table.minBet;
  table.pot = table.minBet * table.players.length;
  table.turnIndex = 0;
  table.winner = null;

  table.players.forEach((p, idx) => {
    p.bet = table.minBet;
    p.badge = '';
    p.isBlind = (table.category === 'blind'); // У сліпому режимі карти закриті
    p.cards = [deck.pop(), deck.pop(), deck.pop()];
    p.points = calcTrinkaPoints(p.cards);
    p.status = idx === 0 ? 'turn' : 'ready';
  });

  startTurnTimer(table);
}

function finishTableRound(table, winner) {
  clearTableTimer(table);
  const netWin = Math.floor(table.pot * 0.95); // Комісія 5%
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
function advanceTurnOrFinish(table) {
  const active = table.players.filter(p => p.status !== 'fold');
  if (active.length <= 1) {
    finishTableRound(table, active[0] || table.players[0]);
    return;
  }

  let nextIdx = (table.turnIndex + 1) % table.players.length;
  while (table.players[nextIdx].status === 'fold') {
    nextIdx = (nextIdx + 1) % table.players.length;
  }
  table.turnIndex = nextIdx;

  table.players.forEach((p, idx) => {
    if (p.status !== 'fold') p.status = idx === table.turnIndex ? 'turn' : 'ready';
  });

  startTurnTimer(table);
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

  // Колесо фортуни: ЗАВЖДИ випадає 0X (без виграшу)
  socket.on('spinWheel', async ({ userId, bet }) => {
    const stake = Math.max(5, parseInt(bet, 10) || 5);
    const uid = String(userId);

    if (pool) {
      const check = await pool.query('SELECT balance FROM users WHERE user_id = $1', [uid]);
      if (!check.rowCount || check.rows[0].balance < stake) {
        return socket.emit('wheelError', 'Недостатньо коштів на балансі!');
      }
      const upd = await pool.query(
        'UPDATE users SET balance = balance - $1 WHERE user_id = $2 RETURNING balance',
        [stake, uid]
      );
      io.to(`user_${uid}`).emit('balanceUpdated', upd.rows[0].balance);
    }

    const targetRotation = 1800 + 90; // 5 повних обертів + зупинка строго на секторі 0X
    socket.emit('wheelResult', {
      rotation: targetRotation,
      multiplier: '0X',
      winAmount: 0
    });
  });

  // Чат: максимум 40 повідомлень, 41-ше видаляє найстаріше
  socket.on('chatMessage', (msg) => {
    const entry = { user: msg.user || 'Гравець', text: String(msg.text).slice(0, 120) };
    chatHistory.push(entry);
    if (chatHistory.length > MAX_CHAT_MESSAGES) {
      chatHistory.shift();
    }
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
        bet: 0,
        status: 'waiting',
        isReady: false,
        isBlind: category === 'blind',
        badge: '',
        avatar: '😎',
        cards: [],
        points: 0
      });
    }

    roomMeta.players = table.players.length;
    io.emit('updateRooms', rooms);

    updateRoomPhaseOnJoin(table);
    broadcastTable(roomId);
  });

  // Натискання кнопки "Готово" коли в кімнаті 2+ гравців
  socket.on('playerReady', () => {
    const roomId = socket.data.roomId;
    const table = liveTables[roomId];
    if (!table || table.phase !== 'ready_check') return;

    const player = table.players.find(p => p.id === socket.id);
    if (player) {
      player.isReady = true;
      player.status = 'ready';
    }

    if (table.players.length >= 2 && table.players.every(p => p.isReady)) {
      startNewHand(table);
    }
    broadcastTable(roomId);
  });

  socket.on('playerAction', ({ action, amount }) => {
    const roomId = socket.data.roomId;
    const table = liveTables[roomId];
    if (!table || table.phase !== 'betting') return;

    const player = table.players.find(p => p.id === socket.id);
    if (!player) return;

    // Гравець натиснув "Дивлюсь" — відкриває свої карти, після чого ставка для нього x2
    if (action === 'look') {
      player.isBlind = false;
      player.badge = 'ДИВИТЬСЯ';
      broadcastTable(roomId);
      return;
    }

    // Гравець натиснув "В темну" (платить 20 замість 40)
    if (action === 'blind_bet') {
      const add = table.currentBlindBet;
      player.bet += add;
      table.pot += add;
      player.badge = `ТЕМНА +${add}`;
      advanceTurnOrFinish(table);
      broadcastTable(roomId);
      return;
    }

    if (action === 'fold') {
      player.status = 'fold';
      player.badge = 'ПАС';
      advanceTurnOrFinish(table);
    } else if (action === 'call' || action === 'raise' || action === 'allin') {
      const add = amount || (player.isBlind ? table.currentBlindBet : table.currentBlindBet * 2);
      player.bet += add;
      table.pot += add;
      if (action === 'raise') {
        table.currentBlindBet = Math.min(table.maxBet / 2, table.currentBlindBet * 2);
      }
      player.badge = action === 'raise' ? `ПІДВИЩИВ +${add}` : `CALL +${add}`;
      advanceTurnOrFinish(table);
    } else if (action === 'open_cards') {
      const active = table.players.filter(p => p.status !== 'fold');
      const topScore = Math.max(...active.map(p => p.points));
      const leaders = active.filter(p => p.points === topScore);
      if (leaders.length > 1) {
        clearTableTimer(table);
        table.phase = 'svara';
        table.svaraEntry = Math.round(table.pot / 2);
      } else {
        finishTableRound(table, leaders[0]);
      }
    }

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
    updateRoomPhaseOnJoin(table);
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
    updateRoomPhaseOnJoin(table);
    broadcastTable(roomId);
  }

  socket.on('leaveRoom', handleDisconnect);
  socket.on('disconnect', handleDisconnect);
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`TrineOnline running on port ${PORT}`));
