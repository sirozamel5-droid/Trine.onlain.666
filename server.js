const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { Pool } = require('pg');
const TelegramBot = require('node-telegram-bot-api');

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
  : null;

const VIP_TIERS = [
  { level: 0,  name: 'Без рівня',    target: 0,     bonus: 0,  rakeback: 0,    frame: '#22c55e' },
  { level: 1,  name: 'Bronze',       target: 1000,  bonus: 10, rakeback: 1.0,  frame: '#cd7f32' },
  { level: 2,  name: 'Silver',       target: 1500,  bonus: 10, rakeback: 1.5,  frame: '#c0c0c0' },
  { level: 3,  name: 'Gold',         target: 2000,  bonus: 10, rakeback: 2.0,  frame: '#ffd700' },
  { level: 4,  name: 'Platinum I',   target: 2600,  bonus: 10, rakeback: 2.5,  frame: '#7fd8be' },
  { level: 5,  name: 'Platinum II',  target: 3200,  bonus: 10, rakeback: 3.0,  frame: '#6bcbb0' },
  { level: 6,  name: 'Platinum III', target: 3800,  bonus: 10, rakeback: 3.5,  frame: '#57bea2' },
  { level: 7,  name: 'Platinum IV',  target: 4500,  bonus: 10, rakeback: 4.0,  frame: '#43b194' },
  { level: 8,  name: 'Platinum V',   target: 5200,  bonus: 10, rakeback: 4.5,  frame: '#2fa486' },
  { level: 9,  name: 'Platinum VI',  target: 6000,  bonus: 10, rakeback: 5.0,  frame: '#1b9778' },
  { level: 10, name: 'Diamond I',    target: 6800,  bonus: 10, rakeback: 6.0,  frame: '#63b3ed' },
  { level: 11, name: 'Diamond II',   target: 7600,  bonus: 10, rakeback: 7.0,  frame: '#4299e1' },
  { level: 12, name: 'Diamond III',  target: 8400,  bonus: 10, rakeback: 8.0,  frame: '#3182ce' },
  { level: 13, name: 'Diamond IV',   target: 9200,  bonus: 10, rakeback: 9.0,  frame: '#2b6cb0' },
  { level: 14, name: 'Diamond V',    target: 9600,  bonus: 10, rakeback: 10.0, frame: '#5a67d8' },
  { level: 15, name: 'Obsidian',     target: 10000, bonus: 41, rakeback: 12.0, frame: '#f5c542' }
];
function getVipStatus(turnover = 0, currentLevelIdx = 0, claimedLevels = []) {
  const safeIdx = Math.max(0, currentLevelIdx);
  const currentTier = VIP_TIERS[safeIdx] || VIP_TIERS[0];
  const nextTier = VIP_TIERS[safeIdx + 1] || null;

  if (!nextTier) {
    return {
      level: currentTier.level,
      currentName: currentTier.name,
      nextName: 'MAX',
      percent: 100,
      turnover,
      nextTarget: currentTier.target,
      rakeback: currentTier.rakeback,
      frame: currentTier.frame,
      claimedLevels,
      tiers: VIP_TIERS.slice(1)
    };
  }

  const prevTarget = currentTier.target;
  const span = nextTier.target - prevTarget;
  const gained = Math.max(0, turnover - prevTarget);
  const percent = Math.min(100, Number(((gained / span) * 100).toFixed(2)));

  return {
    level: currentTier.level,
    currentName: currentTier.name,
    nextName: nextTier.name,
    percent,
    turnover,
    nextTarget: nextTier.target,
    rakeback: currentTier.rakeback,
    frame: currentTier.frame,
    claimedLevels,
    tiers: VIP_TIERS.slice(1)
  };
}
if (pool) {
  pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      user_id TEXT PRIMARY KEY,
      name TEXT,
      balance INTEGER DEFAULT 0,
      frozen INTEGER DEFAULT 0,
      avatar TEXT DEFAULT 'preset_0',
      has_premium_avatar BOOLEAN DEFAULT FALSE,
      owned_decks TEXT DEFAULT '[1]',
      active_deck INTEGER DEFAULT 1,
      turnover INTEGER DEFAULT 0,
      vip_level INTEGER DEFAULT 0,
      claimed_vip_levels TEXT DEFAULT '[]'
    )
  `).then(async () => {
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS frozen INTEGER DEFAULT 0');
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT DEFAULT 'preset_0'");
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS has_premium_avatar BOOLEAN DEFAULT FALSE');
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS owned_decks TEXT DEFAULT '[1]'");
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS active_deck INTEGER DEFAULT 1');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS turnover INTEGER DEFAULT 0');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS vip_level INTEGER DEFAULT 0');
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS claimed_vip_levels TEXT DEFAULT '[]'");
  }).catch(console.error);

  pool.query(`
    CREATE TABLE IF NOT EXISTS transactions (
      id SERIAL PRIMARY KEY,
      user_id TEXT,
      type TEXT,
      amount INTEGER,
      card TEXT,
      status TEXT DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT NOW()
    )
  `).catch(console.error);

  pool.query(`
    CREATE TABLE IF NOT EXISTS wins (
      id SERIAL PRIMARY KEY,
      user_id TEXT,
      name TEXT,
      avatar TEXT,
      game TEXT,
      multi TEXT,
      prize INTEGER,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `).catch(console.error);
}
const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e7 });

let bot = null;
if (process.env.BOT_TOKEN) {
  bot = new TelegramBot(process.env.BOT_TOKEN, { polling: true });

  bot.onText(/\/add (\S+) (\d+)/, async (msg, match) => {
    if (String(msg.from.id) !== String(process.env.ADMIN_ID)) return;
    const targetId = match[1];
    const amount = parseInt(match[2], 10);
    if (!pool) return bot.sendMessage(msg.chat.id, '❌ База даних не підключена.');
    try {
      const res = await pool.query('UPDATE users SET balance = balance + $1 WHERE user_id = $2 RETURNING balance', [amount, targetId]);
      if (res.rowCount > 0) {
        const bal = res.rows[0].balance;
        bot.sendMessage(msg.chat.id, '✅ Баланс ID ' + targetId + ' поповнено на +' + amount + ' ₴. Новий: ' + bal + ' ₴');
        io.to('user_' + targetId).emit('balanceUpdated', bal);
      } else {
        bot.sendMessage(msg.chat.id, '❌ ID ' + targetId + ' не знайдено.');
      }
    } catch (err) {
      console.error(err);
    }
  });
  bot.on('callback_query', async (query) => {
    if (String(query.from.id) !== String(process.env.ADMIN_ID)) return;
    if (!pool) return;

    const [action, txId] = query.data.split('_');
    const txRes = await pool.query('SELECT * FROM transactions WHERE id = $1', [txId]);
    if (!txRes.rowCount) return bot.answerCallbackQuery(query.id, { text: 'Заявку не знайдено' });

    const tx = txRes.rows[0];
    if (tx.status !== 'pending') {
      return bot.answerCallbackQuery(query.id, { text: 'Ця заявка вже оброблена!' });
    }

    const updateMsg = (text) => {
      if (query.message.photo || query.message.document) {
        return bot.editMessageCaption(text, { chat_id: query.message.chat.id, message_id: query.message.message_id });
      }
      return bot.editMessageText(text, { chat_id: query.message.chat.id, message_id: query.message.message_id });
    };

    if (action === 'depApprove') {
      await pool.query("UPDATE transactions SET status = 'approved' WHERE id = $1", [txId]);
      const uRes = await pool.query('UPDATE users SET balance = balance + $1 WHERE user_id = $2 RETURNING balance', [tx.amount, tx.user_id]);
      const newBal = uRes.rows[0]?.balance || 0;
      io.to('user_' + tx.user_id).emit('balanceUpdated', newBal);
      bot.sendMessage(tx.user_id, `✅ Ваше поповнення #${tx.id} на ${tx.amount} ₴ підтверджено! Баланс: ${newBal} ₴`).catch(() => {});
      updateMsg(`✅ Поповнення #${tx.id} на ${tx.amount} ₴ (ID: ${tx.user_id}) ЗАРАХОВАНО.`);
    }

    if (action === 'depReject') {
      await pool.query("UPDATE transactions SET status = 'rejected' WHERE id = $1", [txId]);
      bot.sendMessage(tx.user_id, `❌ Заявку на поповнення #${tx.id} (${tx.amount} ₴) відхилено.`).catch(() => {});
      updateMsg(`❌ Поповнення #${tx.id} на ${tx.amount} ₴ (ID: ${tx.user_id}) ВІДХИЛЕНО.`);
    }

    if (action === 'vipApprove') {
      await pool.query("UPDATE transactions SET status = 'approved' WHERE id = $1", [txId]);
      const uRes = await pool.query('UPDATE users SET balance = balance + $1 WHERE user_id = $2 RETURNING balance', [tx.amount, tx.user_id]);
      const newBal = uRes.rows[0]?.balance || 0;
      io.to('user_' + tx.user_id).emit('balanceUpdated', newBal);
      bot.sendMessage(tx.user_id, `🏆 Ваш VIP-бонус #${tx.id} на ${tx.amount} ₴ підтверджено! Баланс: ${newBal} ₴`).catch(() => {});
      updateMsg(`✅ VIP-бонус #${tx.id} на ${tx.amount} ₴ (ID: ${tx.user_id}) ЗАРАХОВАНО.`);
    }

    if (action === 'vipReject') {
      await pool.query("UPDATE transactions SET status = 'rejected' WHERE id = $1", [txId]);
      bot.sendMessage(tx.user_id, `❌ Заявку на VIP-бонус #${tx.id} (${tx.amount} ₴) відхилено.`).catch(() => {});
      updateMsg(`❌ VIP-бонус #${tx.id} на ${tx.amount} ₴ (ID: ${tx.user_id}) ВІДХИЛЕНО.`);
    }

    if (action === 'wdApprove') {
      await pool.query("UPDATE transactions SET status = 'approved' WHERE id = $1", [txId]);
      await pool.query('UPDATE users SET frozen = GREATEST(0, frozen - $1) WHERE user_id = $2', [tx.amount, tx.user_id]);
      bot.sendMessage(tx.user_id, `💸 Виплату #${tx.id} (${tx.amount} ₴) на карту ${tx.card} виконано!`).catch(() => {});
      updateMsg(`✅ Виплата #${tx.id} на ${tx.amount} ₴ (карта: ${tx.card}) ВИКОНАНА.`);
    }

    if (action === 'wdReject') {
      await pool.query("UPDATE transactions SET status = 'rejected' WHERE id = $1", [txId]);
      const uRes = await pool.query(
        'UPDATE users SET frozen = GREATEST(0, frozen - $1), balance = balance + $1 WHERE user_id = $2 RETURNING balance',
        [tx.amount, tx.user_id]
      );
      const newBal = uRes.rows[0]?.balance || 0;
      io.to('user_' + tx.user_id).emit('balanceUpdated', newBal);
      bot.sendMessage(tx.user_id, `⚠️ Заявку на вивід #${tx.id} (${tx.amount} ₴) відхилено. Кошти повернуто (${newBal} ₴).`).catch(() => {});
      updateMsg(`❌ Виплата #${tx.id} на ${tx.amount} ₴ ВІДХИЛЕНА. Кошти повернуто.`);
    }

    bot.answerCallbackQuery(query.id);
  });
}

app.use(express.static(__dirname));
app.use((req, res) => res.sendFile(path.join(__dirname, 'index.html')));
const GAME_NAMES = {
  seka: 'Сека',
  trinka: 'Тринька',
  skorostrel: 'Скорострєл',
  blind: 'В темну'
};

const rooms = {
  seka: [
    { id: 's1', name: 'Пітьорік', suit: '❤️', players: 0, maxPlayers: 11, min: 5, max: 50 },
    { id: 's2', name: 'Двацуня', suit: '♦️', players: 0, maxPlayers: 11, min: 20, max: 200 },
    { id: 's3', name: 'Школота', suit: '♠️', players: 0, maxPlayers: 11, min: 2, max: 20 },
    { id: 's4', name: 'Пітьорік 2', suit: '♠️', players: 0, maxPlayers: 11, min: 5, max: 50 },
    { id: 's5', name: 'Чірік', suit: '♠️', players: 0, maxPlayers: 11, min: 10, max: 100 },
    { id: 's6', name: 'Мажорка', suit: '♦️', players: 0, maxPlayers: 11, min: 50, max: 500 },
    { id: 's7', name: 'Леська', suit: '♠️', players: 0, maxPlayers: 11, min: 200, max: 2000 },
    { id: 's8', name: 'Сало', suit: '♠️', players: 0, maxPlayers: 11, min: 500, max: 5000 },
    { id: 's9', name: 'Сотня', suit: '♠️', players: 0, maxPlayers: 11, min: 100, max: 1000 }
  ],
  trinka: [
    { id: 't1', name: 'Пітьорік', suit: '🃏', players: 0, maxPlayers: 11, min: 5, max: 50 },
    { id: 't2', name: 'Чірік', suit: '🃏', players: 0, maxPlayers: 11, min: 10, max: 100 },
    { id: 't3', name: 'Двацуня', suit: '🃏', players: 0, maxPlayers: 11, min: 20, max: 200 },
    { id: 't4', name: 'Мажорка', suit: '🃏', players: 0, maxPlayers: 11, min: 50, max: 500 },
    { id: 't5', name: 'Сотня', suit: '🃏', players: 0, maxPlayers: 11, min: 100, max: 1000 },
    { id: 't6', name: 'Леська', suit: '🃏', players: 0, maxPlayers: 11, min: 200, max: 2000 }
  ],
  skorostrel: [
    { id: 'sk1', name: 'Бліц 20', suit: '⚡', players: 0, maxPlayers: 11, min: 20, max: 20 },
    { id: 'sk2', name: 'Бліц 50', suit: '⚡', players: 0, maxPlayers: 11, min: 50, max: 50 },
    { id: 'sk3', name: 'Бліц 100', suit: '⚡', players: 0, maxPlayers: 11, min: 100, max: 100 },
    { id: 'sk4', name: 'Бліц 200', suit: '⚡', players: 0, maxPlayers: 11, min: 200, max: 200 },
    { id: 'sk5', name: 'Бліц 500', suit: '⚡', players: 0, maxPlayers: 11, min: 500, max: 500 },
    { id: 'sk6', name: 'Бліц 1000', suit: '⚡', players: 0, maxPlayers: 11, min: 1000, max: 1000 }
  ],
  blind: [
    { id: 'b1', name: 'Пітьорік', suit: '👁️', players: 0, maxPlayers: 11, min: 5, max: 50 },
    { id: 'b2', name: 'Чірік', suit: '👁️', players: 0, maxPlayers: 11, min: 10, max: 100 },
    { id: 'b3', name: 'Мажорка', suit: '👁️', players: 0, maxPlayers: 11, min: 50, max: 500 },
    { id: 'b4', name: 'Двацуня', suit: '👁️', players: 0, maxPlayers: 11, min: 20, max: 200 },
    { id: 'b5', name: 'Леська', suit: '👁️', players: 0, maxPlayers: 11, min: 200, max: 2000 },
    { id: 'b6', name: 'Школота', suit: '👁️', players: 0, maxPlayers: 11, min: 2, max: 20 }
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

function calcTrinkaPoints(cards, category = 'seka') {
  if (!cards || cards.length < 3) return 0;
  const hasJoker = cards.some(c => c.rank === '6' && c.suit === '♣');
  const nonJokers = cards.filter(c => !(c.rank === '6' && c.suit === '♣'));

  if (hasJoker) {
    const c1 = nonJokers[0];
    const c2 = nonJokers[1];
    if (c1.rank === 'A' && c2.rank === 'A') return category === 'trinka' ? 35 : 41;
    if (c1.rank === c2.rank) {
      if (category === 'trinka' && c1.rank === '6') return 36;
      return 30;
    }
    return c1.suit === c2.suit ? c1.val + c2.val + 11 : Math.max(c1.val, c2.val) + 11;
  }

  if (cards[0].rank === cards[1].rank && cards[1].rank === cards[2].rank) {
    if (category === 'trinka' && cards[0].rank === '6') return 36;
    return cards[0].rank === 'A' ? 33 : 30;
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
const chatHistory = [{ user: 'Система', text: 'Ласкаво просимо до TrineOnline!' }];
let recentWinners = [];
let dailyTopWinners = [];
const liveTables = {};

async function loadWinnersFromDB() {
  if (!pool) return;
  try {
    const recRes = await pool.query(
      'SELECT game, multi, name, prize, EXTRACT(EPOCH FROM created_at) * 1000 AS won_at FROM wins ORDER BY id DESC LIMIT 2'
    );
    recentWinners = recRes.rows.map(r => ({
      game: r.game || 'Сека',
      multi: r.multi || 'X1.9',
      name: r.name,
      prize: Number(r.prize),
      wonAt: Number(r.won_at)
    }));

    const topRes = await pool.query(`
      SELECT
        user_id,
        MAX(name) AS name,
        MAX(avatar) AS avatar,
        MAX(game) AS game,
        SUM(prize) AS total_prize
      FROM wins
      WHERE created_at >= CURRENT_DATE
      GROUP BY user_id
      ORDER BY total_prize DESC
      LIMIT 5
    `);
    dailyTopWinners = topRes.rows.map((r, idx) => ({
      rank: idx + 1,
      game: r.game || 'Сека',
      name: r.name,
      prize: Number(r.total_prize),
      avatar: r.avatar || 'preset_0'
    }));
  } catch (err) {
    console.error('Помилка завантаження переможців:', err);
  }
}

setTimeout(loadWinnersFromDB, 1500);

function broadcastOnlineCount() {
  io.emit('onlineCount', io.engine.clientsCount);
}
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
      turnsMade: 0,
      phase: 'waiting',
      turnIndex: 0,
      turnTimer: null,
      readyTimer: null,
      skorostrelTimer: null,
      readyCountdown: 0,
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
  if (table.skorostrelTimer) {
    clearTimeout(table.skorostrelTimer);
    table.skorostrelTimer = null;
  }
}

function clearReadyTimer(table) {
  if (table.readyTimer) {
    clearInterval(table.readyTimer);
    table.readyTimer = null;
  }
  table.readyCountdown = 0;
}

function startReadyCountdown(table) {
  if (table.readyTimer) return;
  table.readyCountdown = table.category === 'skorostrel' ? 3 : 5;
  broadcastTable(table.roomId);
  table.readyTimer = setInterval(() => {
    table.readyCountdown -= 1;
    if (table.readyCountdown <= 0) {
      clearReadyTimer(table);
      const readyCount = table.players.filter(p => p.isReady).length;
      if (readyCount >= 2) {
        startNewHand(table);
      }
      broadcastTable(table.roomId);
    } else {
      broadcastTable(table.roomId);
    }
  }, 1000);
}
function startTurnTimer(table) {
  clearTableTimer(table);
  table.timeLeft = 10;
  const activePlayer = table.players[table.turnIndex];
  if (!activePlayer) return;
  io.to(table.roomId).emit('turnTimerTick', { activePlayerId: activePlayer.id, timeLeft: table.timeLeft });
  table.turnTimer = setInterval(() => {
    table.timeLeft -= 1;
    io.to(table.roomId).emit('turnTimerTick', { activePlayerId: activePlayer.id, timeLeft: table.timeLeft });
    if (table.timeLeft <= 0) {
      clearTableTimer(table);
      activePlayer.status = 'fold';
      activePlayer.badge = 'ПАС (ЧАС)';
      advanceTurnOrFinish(table);
      broadcastTable(table.roomId);
    }
  }, 1000);
}

function broadcastTable(roomId) {
  const table = liveTables[roomId];
  if (!table) return;
  const activePlayer = table.players[table.turnIndex];
  const activePlayersCount = table.players.filter(p => p.status !== 'fold').length;

  table.players.forEach((viewer, viewerIdx) => {
    const mappedPlayers = table.players.map((p, idx) => {
      const relativeIndex = (idx - viewerIdx + table.players.length) % table.players.length;
      const isMe = p.id === viewer.id;
      const canSeeCards = (isMe && !p.isBlind) || table.phase === 'winner' || table.category === 'skorostrel';
      return {
        id: p.id,
        name: p.name,
        seatIndex: relativeIndex,
        totalSeats: table.players.length,
        bet: p.bet,
        status: p.status,
        isReady: p.isReady,
        isBlind: p.isBlind,
        badge: p.badge,
        avatar: p.avatar || 'preset_0',
        isMe,
        cards: canSeeCards ? p.cards : [],
        points: canSeeCards ? p.points : 0
      };
    });

    io.to(viewer.id).emit('tableState', {
      roomId: table.roomId,
      category: table.category,
      roomName: table.roomName,
      minBet: table.minBet,
      maxBet: table.maxBet,
      pot: table.pot,
      blindBet: table.currentBlindBet,
      openBet: table.currentBlindBet * 2,
      canShowdown: table.turnsMade >= activePlayersCount && activePlayersCount >= 2,
      phase: table.phase,
      readyCountdown: table.readyCountdown,
      activePlayerId: activePlayer ? activePlayer.id : null,
      timeLeft: table.timeLeft,
      svaraEntry: table.svaraEntry || table.minBet * 2,
      players: mappedPlayers,
      winner: table.winner ? Object.assign({}, table.winner, { isMe: table.winner.id === viewer.id }) : null
    });
  });
}
function updateRoomPhaseOnJoin(table) {
  clearTableTimer(table);
  clearReadyTimer(table);
  if (table.players.length < 2) {
    table.phase = 'waiting';
    table.pot = 0;
    table.players.forEach(p => {
      p.isReady = false;
      p.status = 'waiting';
      p.cards = [];
      p.badge = '';
    });
  } else {
    table.phase = 'ready_check';
    table.pot = 0;
    table.players.forEach(p => {
      p.isReady = false;
      p.status = 'not-ready';
      p.cards = [];
      p.badge = '';
    });
  }
}

async function deductPlayerBalance(player, amount) {
  if (!pool || !player.userId || amount <= 0) return true;
  const uid = String(player.userId);
  const chk = await pool.query('SELECT balance FROM users WHERE user_id = $1', [uid]).catch(() => null);
  if (!chk || !chk.rowCount || chk.rows[0].balance < amount) return false;

  const res = await pool.query(
    'UPDATE users SET balance = GREATEST(0, balance - $1) WHERE user_id = $2 RETURNING balance',
    [amount, uid]
  ).catch(() => null);
  if (res && res.rowCount) {
    io.to('user_' + uid).emit('balanceUpdated', res.rows[0].balance);
    return true;
  }
  return false;
}

async function startNewHand(table) {
  const readyPlayers = table.players.filter(p => p.isReady);
  if (readyPlayers.length < 2) return updateRoomPhaseOnJoin(table);

  const deck = createDeck();
  table.phase = 'betting';
  table.currentBlindBet = table.minBet;
  table.turnsMade = 0;
  table.pot = 0;
  table.winner = null;

  let firstTurnAssigned = false;
  let activeCount = 0;

  for (let idx = 0; idx < table.players.length; idx++) {
    const p = table.players[idx];
    if (p.isReady) {
      const paid = await deductPlayerBalance(p, table.minBet);
      if (!paid) {
        p.bet = 0;
        p.badge = 'МАЛО МОНЕТ';
        p.status = 'fold';
        p.isReady = false;
        p.cards = [];
        p.points = 0;
        io.to(p.id).emit('kickedNoBalance', 'Недостатньо монет для ставки!');
        continue;
      }

      activeCount += 1;
      table.pot += table.minBet;
      p.bet = table.minBet;
      p.badge = '';
      p.isBlind = (table.category === 'blind');
      p.cards = [deck.pop(), deck.pop(), deck.pop()];
      p.points = calcTrinkaPoints(p.cards, table.category);

      if (!firstTurnAssigned) {
        p.status = 'turn';
        table.turnIndex = idx;
        firstTurnAssigned = true;
      } else {
        p.status = 'ready';
      }
    } else {
      p.bet = 0;
      p.badge = 'ОЧІКУЄ';
      p.status = 'fold';
      p.cards = [];
      p.points = 0;
    }
  }

  if (activeCount < 2) {
    return updateRoomPhaseOnJoin(table);
  }

  if (table.category === 'skorostrel') {
    table.timeLeft = 5;
    broadcastTable(table.roomId);
    table.skorostrelTimer = setTimeout(() => {
      if (!liveTables[table.roomId] || table.phase !== 'betting') return;
      const active = table.players.filter(p => p.status !== 'fold');
      if (active.length <= 1) {
        return finishTableRound(table, active[0] || table.players[0]);
      }
      const topScore = Math.max(...active.map(p => p.points));
      const leaders = active.filter(p => p.points === topScore);
      if (leaders.length > 1) {
        table.phase = 'svara';
        table.svaraEntry = table.minBet;
        broadcastTable(table.roomId);
      } else {
        finishTableRound(table, leaders[0]);
        broadcastTable(table.roomId);
      }
    }, 5000);
    return;
  }

  startTurnTimer(table);
  broadcastTable(table.roomId);
}

async function finishTableRound(table, winner) {
  clearTableTimer(table);
  clearReadyTimer(table);
  table.phase = 'winner';

  const commission = Math.floor(table.pot * 0.05);
  const basePrize = table.pot - commission;
  const gameTitle = GAME_NAMES[table.category] || 'Сека';
  let rakeback = 0;

  if (pool && winner.userId) {
    try {
      const uid = String(winner.userId);
      const uInfo = await pool.query('SELECT vip_level FROM users WHERE user_id = $1', [uid]);
      const curLvl = uInfo.rows[0]?.vip_level || 0;
      const rbPct = VIP_TIERS[curLvl]?.rakeback || 0;
      rakeback = Math.floor(commission * (rbPct / 100));

      const totalPrize = basePrize + rakeback;

      const updRes = await pool.query(
        'UPDATE users SET balance = balance + $1, turnover = COALESCE(turnover, 0) + $2 WHERE user_id = $3 RETURNING balance, turnover, vip_level, claimed_vip_levels',
        [totalPrize, totalPrize, uid]
      );

      if (updRes.rowCount) {
        let { balance, turnover, vip_level, claimed_vip_levels } = updRes.rows[0];
        let leveledUp = false;

        while (vip_level + 1 < VIP_TIERS.length && turnover >= VIP_TIERS[vip_level + 1].target) {
          vip_level += 1;
          leveledUp = true;
        }

        if (leveledUp) {
          await pool.query('UPDATE users SET vip_level = $1 WHERE user_id = $2', [vip_level, uid]);
        }

        const claimed = JSON.parse(claimed_vip_levels || '[]');
        io.to('user_' + uid).emit('balanceUpdated', balance);
        io.to('user_' + uid).emit('vipUpdated', getVipStatus(turnover, vip_level, claimed));
      }

      table.winner = {
        id: winner.id,
        name: winner.name,
        avatar: winner.avatar || 'preset_0',
        amount: totalPrize,
        points: winner.points,
        cards: winner.cards
      };

      const mult = (totalPrize / Math.max(1, table.minBet)).toFixed(2);
      await pool.query(
        'INSERT INTO wins (user_id, name, avatar, game, multi, prize) VALUES ($1, $2, $3, $4, $5, $6)',
        [uid, winner.name, winner.avatar || 'preset_0', gameTitle, 'X' + mult, totalPrize]
      );
      await loadWinnersFromDB();
      io.emit('recentWinnersUpdated', recentWinners);
      io.emit('topWinnersUpdated', dailyTopWinners);
    } catch (err) {
      console.error('Помилка завершення раунду в БД:', err);
    }
  } else {
    table.winner = {
      id: winner.id,
      name: winner.name,
      avatar: winner.avatar || 'preset_0',
      amount: basePrize,
      points: winner.points,
      cards: winner.cards
    };
  }

  broadcastTable(table.roomId);

  setTimeout(() => {
    if (liveTables[table.roomId] && table.phase === 'winner') {
      updateRoomPhaseOnJoin(table);
      broadcastTable(table.roomId);
    }
  }, 4000);
}

function advanceTurnOrFinish(table) {
  const active = table.players.filter(p => p.status !== 'fold');
  if (active.length <= 1) {
    return finishTableRound(table, active[0] || table.players[0]);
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
  broadcastOnlineCount();
  socket.emit('initData', {
    rooms,
    chatHistory,
    online: io.engine.clientsCount,
    recentWinners,
    dailyTopWinners
  });

  socket.on('authUser', async ({ userId, userName }) => {
    if (!userId) return;
    const uid = String(userId);
    socket.data.userId = uid;
    socket.data.userName = userName || 'Гравець';
    socket.join('user_' + uid);

    if (!pool) {
      socket.emit('balanceUpdated', 0);
      socket.emit('vipUpdated', getVipStatus(0, 0, []));
      return;
    }

    const res = await pool.query(
      `INSERT INTO users (user_id, name, balance, frozen, avatar, has_premium_avatar, owned_decks, active_deck, turnover, vip_level, claimed_vip_levels)
       VALUES ($1, $2, 0, 0, 'preset_0', FALSE, '[1]', 1, 0, 0, '[]')
       ON CONFLICT (user_id) DO UPDATE SET name = $2
       RETURNING balance, avatar, has_premium_avatar, owned_decks, active_deck, turnover, vip_level, claimed_vip_levels`,
      [uid, userName || 'Гравець']
    );

    const row = res.rows[0];
    const claimed = JSON.parse(row.claimed_vip_levels || '[]');
    socket.emit('balanceUpdated', row.balance);
    socket.emit('vipUpdated', getVipStatus(row.turnover || 0, row.vip_level || 0, claimed));
    socket.emit('profileLoaded', {
      avatar: row.avatar || 'preset_0',
      hasPremiumAvatar: Boolean(row.has_premium_avatar),
      ownedDecks: JSON.parse(row.owned_decks || '[1]'),
      activeDeck: row.active_deck || 1
    });
  });
io.on('connection', (socket) => {
  broadcastOnlineCount();
  socket.emit('initData', {
    rooms,
    chatHistory,
    online: io.engine.clientsCount,
    recentWinners,
    dailyTopWinners
  });

  socket.on('authUser', async ({ userId, userName }) => {
    if (!userId) return;
    const uid = String(userId);
    socket.data.userId = uid;
    socket.data.userName = userName || 'Гравець';
    socket.join('user_' + uid);

    if (!pool) {
      socket.emit('balanceUpdated', 0);
      socket.emit('vipUpdated', getVipStatus(0, 0, new Array()));
      return;
    }

    const res = await pool.query(
      `INSERT INTO users (user_id, name, balance, frozen, avatar, has_premium_avatar, owned_decks, active_deck, turnover, vip_level, claimed_vip_levels)
       VALUES ($1, $2, 0, 0, 'preset_0', FALSE, '[1]', 1, 0, 0, '[]')
       ON CONFLICT (user_id) DO UPDATE SET name = $2
       RETURNING balance, avatar, has_premium_avatar, owned_decks, active_deck, turnover, vip_level, claimed_vip_levels`,
      Array.of(uid, userName || 'Гравець')
    );

    const row = res.rows.at(0);
    const claimed = JSON.parse(row.claimed_vip_levels || '[]');
    socket.emit('balanceUpdated', row.balance);
    socket.emit('vipUpdated', getVipStatus(row.turnover || 0, row.vip_level || 0, claimed));
    socket.emit('profileLoaded', {
      avatar: row.avatar || 'preset_0',
      hasPremiumAvatar: Boolean(row.has_premium_avatar),
      ownedDecks: JSON.parse(row.owned_decks || '[1]'),
      activeDeck: row.active_deck || 1
    });
  });
  socket.on('claimVipBonus', async ({ userId, level }) => {
    const uid = String(userId || socket.data.userId || '');
    const lvl = parseInt(level, 10);
    const tier = VIP_TIERS.find(t => t.level === lvl);
    if (!uid || !pool || !tier || tier.bonus <= 0) return;

    const res = await pool.query(
      'SELECT name, turnover, vip_level, claimed_vip_levels FROM users WHERE user_id = $1',
      Array.of(uid)
    );
    if (!res.rowCount) return;

    const { name, turnover, vip_level, claimed_vip_levels } = res.rows.at(0);
    const claimed = JSON.parse(claimed_vip_levels || '[]');

    if (vip_level < lvl || claimed.includes(lvl)) return;

    claimed.push(lvl);
    await pool.query(
      'UPDATE users SET claimed_vip_levels = $1 WHERE user_id = $2',
      Array.of(JSON.stringify(claimed), uid)
    );

    const txRes = await pool.query(
      "INSERT INTO transactions (user_id, type, amount, status) VALUES ($1, $2, $3, 'pending') RETURNING id",
      Array.of(uid, `VIP Бонус (${tier.name})`, tier.bonus)
    );
    const txId = txRes.rows.at(0).id;

    if (bot && process.env.ADMIN_ID) {
      bot.sendMessage(
        process.env.ADMIN_ID,
        `🏆 *Заявка на VIP-бонус #${txId}*\nГравець: ${name || socket.data.userName || 'Гравець'} (\`${uid}\`)\nРівень: *${tier.name}*\nСума бонусу: *${tier.bonus} ₴*`,
        {
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: Array.of(Array.of(
              { text: `✅ Нарахувати ${tier.bonus} ₴`, callback_data: `vipApprove_${txId}` },
              { text: '❌ Відхилити', callback_data: `vipReject_${txId}` }
            ))
          }
        }
      ).catch(console.error);
    }

    socket.emit('vipBonusClaimed', { level: lvl, amount: tier.bonus, tierName: tier.name });
    socket.emit('vipUpdated', getVipStatus(turnover, vip_level, claimed));
  });

  socket.on('spinWheel', async ({ userId, bet }) => {
    const uid = String(userId || socket.data.userId || '');
    const amount = Number(bet) || 0;
    if (!uid || amount <= 0) return socket.emit('wheelError', 'Некоректна ставка!');

    if (pool) {
      const uRes = await pool.query('SELECT balance FROM users WHERE user_id = $1', Array.of(uid)).catch(() => null);
      if (!uRes || !uRes.rowCount || uRes.rows.at(0).balance < amount) {
        return socket.emit('wheelError', 'Недостатньо монет на балансі!');
      }
      const upd = await pool.query(
        'UPDATE users SET balance = balance - $1 WHERE user_id = $2 RETURNING balance',
        Array.of(amount, uid)
      ).catch(() => null);
      if (upd && upd.rowCount) {
        io.to('user_' + uid).emit('balanceUpdated', upd.rows.at(0).balance);
      }
    }

    const zeroAngles = Array.of(315, 90);
    const targetAngle = zeroAngles.at(Math.floor(Math.random() * zeroAngles.length));
    socket.emit('wheelResult', { targetAngle, multiplier: 0, prize: 0 });
  });
  socket.on('updateAvatar', async ({ userId, avatar }) => {
    const uid = String(userId || socket.data.userId || '');
    if (!uid || !pool || !avatar) return;
    await pool.query('UPDATE users SET avatar = $1 WHERE user_id = $2', Array.of(avatar, uid)).catch(console.error);
  });

  socket.on('buyPremiumAvatar', async ({ userId }) => {
    const uid = String(userId || socket.data.userId || '');
    if (!uid || !pool) return;
    const res = await pool.query(
      'UPDATE users SET balance = balance - 100, has_premium_avatar = TRUE WHERE user_id = $1 AND balance >= 100 RETURNING balance',
      Array.of(uid)
    ).catch(() => null);
    if (res && res.rowCount) {
      socket.emit('balanceUpdated', res.rows.at(0).balance);
      socket.emit('premiumAvatarUnlocked');
    }
  });

  socket.on('buyOrSelectDeck', async ({ userId, deckId, price }) => {
    const uid = String(userId || socket.data.userId || '');
    const id = Number(deckId) || 1;
    const cost = Number(price) || 0;
    if (!uid || !pool) return;

    const res = await pool.query('SELECT balance, owned_decks FROM users WHERE user_id = $1', Array.of(uid)).catch(() => null);
    if (!res || !res.rowCount) return;

    let owned = JSON.parse(res.rows.at(0).owned_decks || '[1]');
    let bal = res.rows.at(0).balance;

    if (!owned.includes(id)) {
      if (bal < cost) return;
      bal -= cost;
      owned.push(id);
      await pool.query(
        'UPDATE users SET balance = $1, owned_decks = $2, active_deck = $3 WHERE user_id = $4',
        Array.of(bal, JSON.stringify(owned), id, uid)
      );
      socket.emit('balanceUpdated', bal);
    } else {
      await pool.query('UPDATE users SET active_deck = $1 WHERE user_id = $2', Array.of(id, uid));
    }
    socket.emit('decksUpdated', { ownedDecks: owned, activeDeck: id });
  });

  socket.on('getTransactions', async ({ userId }) => {
    const uid = String(userId || socket.data.userId || '');
    if (!uid || !pool) return;
    const res = await pool.query('SELECT * FROM transactions WHERE user_id = $1 ORDER BY id DESC LIMIT 30', Array.of(uid)).catch(() => null);
    socket.emit('transactionsLoaded', res ? res.rows : new Array());
  });

  socket.on('chatMessage', ({ user, text }) => {
    if (!text) return;
    const msg = { user: String(user || 'Гравець').slice(0, 24), text: String(text).slice(0, 200) };
    chatHistory.push(msg);
    if (chatHistory.length > 40) chatHistory.shift();
    io.emit('newChatMessage', msg);
  });
  socket.on('requestDeposit', async ({ userId, userName, amount }) => {
    const uid = String(userId || socket.data.userId || '');
    const sum = Number(amount) || 0;
    if (!uid || sum < 100 || !pool) return;

    const txRes = await pool.query(
      "INSERT INTO transactions (user_id, type, amount, status) VALUES ($1, 'deposit', $2, 'pending') RETURNING id",
      Array.of(uid, sum)
    );
    const txId = txRes.rows.at(0).id;
    const card = process.env.DEPOSIT_CARD || '5375 4112 0000 0000';
    socket.emit('depositCreated', { txId, amount: sum, card });
  });

  socket.on('confirmDeposit', async ({ txId, userId, userName, amount, fileName, receiptBase64 }) => {
    const uid = String(userId || socket.data.userId || '');
    if (!bot || !process.env.ADMIN_ID) return;

    const caption = `💳 *Нове поповнення #${txId}*\nГравець: ${userName || 'Гравець'} (\`${uid}\`)\nСума: *${amount} ₴*\nФайл: ${fileName || 'квитанція'}`;
    const markup = {
      inline_keyboard: Array.of(Array.of(
        { text: `✅ Зарахувати ${amount} ₴`, callback_data: `depApprove_${txId}` },
        { text: '❌ Відхилити', callback_data: `depReject_${txId}` }
      ))
    };

    try {
      if (receiptBase64 && receiptBase64.includes(',')) {
        const base64Data = receiptBase64.split(',').at(1);
        const buffer = Buffer.from(base64Data, 'base64');
        await bot.sendPhoto(process.env.ADMIN_ID, buffer, { caption, parse_mode: 'Markdown', reply_markup: markup });
      } else {
        await bot.sendMessage(process.env.ADMIN_ID, caption, { parse_mode: 'Markdown', reply_markup: markup });
      }
    } catch (e) {
      bot.sendMessage(process.env.ADMIN_ID, caption, { parse_mode: 'Markdown', reply_markup: markup }).catch(console.error);
    }
  });

  socket.on('cancelDeposit', async ({ txId }) => {
    if (!pool || !txId) return;
    await pool.query("UPDATE transactions SET status = 'rejected' WHERE id = $1 AND status = 'pending'", Array.of(txId)).catch(() => {});
  });

  socket.on('requestWithdraw', async ({ userId, userName, amount, card }) => {
    const uid = String(userId || socket.data.userId || '');
    const sum = Number(amount) || 0;
    if (!uid || sum < 100 || !pool) return;

    const upd = await pool.query(
      'UPDATE users SET balance = balance - $1, frozen = COALESCE(frozen, 0) + $1 WHERE user_id = $2 AND balance >= $1 RETURNING balance',
      Array.of(sum, uid)
    ).catch(() => null);
    if (!upd || !upd.rowCount) return;

    io.to('user_' + uid).emit('balanceUpdated', upd.rows.at(0).balance);

    const txRes = await pool.query(
      "INSERT INTO transactions (user_id, type, amount, card, status) VALUES ($1, 'withdraw', $2, $3, 'pending') RETURNING id",
      Array.of(uid, sum, card)
    );
    const txId = txRes.rows.at(0).id;
    socket.emit('withdrawCreated', { txId, amount: sum });

    if (bot && process.env.ADMIN_ID) {
      bot.sendMessage(
        process.env.ADMIN_ID,
        `💸 *Заявка на виведення #${txId}*\nГравець: ${userName || 'Гравець'} (\`${uid}\`)\nСума: *${sum} ₴*\nКартка: \`${card}\``,
        {
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: Array.of(Array.of(
              { text: `✅ Виплачено ${sum} ₴`, callback_data: `wdApprove_${txId}` },
              { text: '❌ Відхилити', callback_data: `wdReject_${txId}` }
            ))
          }
        }
      ).catch(console.error);
    }
  });
  socket.on('joinRoom', ({ category, roomId, userName, avatar }) => {
    const roomMeta = rooms[category] && rooms[category].find(r => r.id === roomId);
    const table = getOrCreateTable(category, roomId);
    if (!roomMeta || !table || table.players.length >= roomMeta.maxPlayers) return;

    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.category = category;

    if (!table.players.some(p => p.id === socket.id)) {
      table.players.push({
        id: socket.id,
        userId: socket.data.userId || null,
        name: userName || 'Гравець',
        bet: 0,
        status: 'waiting',
        isReady: false,
        isBlind: category === 'blind',
        badge: '',
        avatar: avatar || 'preset_0',
        cards: new Array(),
        points: 0
      });
    }

    roomMeta.players = table.players.length;
    io.emit('updateRooms', rooms);
    updateRoomPhaseOnJoin(table);
    broadcastTable(roomId);
  });

  socket.on('toggleReady', () => {
    const roomId = socket.data.roomId;
    const table = liveTables[roomId];
    if (!table || (table.phase !== 'waiting' && table.phase !== 'ready_check')) return;

    const player = table.players.find(p => p.id === socket.id);
    if (!player) return;

    player.isReady = !player.isReady;
    player.status = player.isReady ? 'ready' : 'not-ready';

    const readyCount = table.players.filter(p => p.isReady).length;
    if (readyCount >= 2) {
      startReadyCountdown(table);
    } else {
      clearReadyTimer(table);
    }
    broadcastTable(roomId);
  });

  socket.on('lookCards', () => {
    const roomId = socket.data.roomId;
    const table = liveTables[roomId];
    if (!table || table.phase !== 'betting') return;

    const player = table.players.find(p => p.id === socket.id);
    if (player && player.isBlind) {
      player.isBlind = false;
      player.badge = 'ДИВИТЬСЯ';
      broadcastTable(roomId);
    }
  });

  socket.on('playerAction', async ({ action }) => {
    const roomId = socket.data.roomId;
    const table = liveTables[roomId];
    if (!table || table.phase !== 'betting') return;

    const activePlayer = table.players.at(table.turnIndex);
    if (!activePlayer || activePlayer.id !== socket.id) return;

    if (action === 'fold') {
      clearTableTimer(table);
      activePlayer.status = 'fold';
      activePlayer.badge = 'ПАС';
      advanceTurnOrFinish(table);
    } else if (action === 'call') {
      const callCost = activePlayer.isBlind ? table.currentBlindBet : table.currentBlindBet * 2;
      const paid = await deductPlayerBalance(activePlayer, callCost);
      if (!paid) return socket.emit('insufficientBalance', 'Недостатньо монет для підтримки ставки!');

      clearTableTimer(table);
      activePlayer.bet += callCost;
      table.pot += callCost;
      table.turnsMade += 1;
      activePlayer.badge = 'ПІДТРИМАВ ' + callCost;
      advanceTurnOrFinish(table);
    } else if (action === 'showdown') {
      const activePlayersCount = table.players.filter(p => p.status !== 'fold').length;
      if (table.turnsMade < activePlayersCount || activePlayersCount < 2) return;

      const showCost = activePlayer.isBlind ? table.currentBlindBet : table.currentBlindBet * 2;
      const paid = await deductPlayerBalance(activePlayer, showCost);
      if (!paid) return socket.emit('insufficientBalance', 'Недостатньо монет для вскриття!');

      clearTableTimer(table);
      activePlayer.bet += showCost;
      table.pot += showCost;

      const active = table.players.filter(p => p.status !== 'fold');
      const topScore = Math.max(...active.map(p => p.points));
      const leaders = active.filter(p => p.points === topScore);

      if (leaders.length > 1) {
        table.phase = 'svara';
        table.svaraEntry = Math.round(table.pot / 2);
      } else {
        await finishTableRound(table, leaders.at(0));
      }
    } else if (action === 'raise') {
      const baseCost = activePlayer.isBlind ? table.currentBlindBet : table.currentBlindBet * 2;
      const raiseAdd = Math.min(table.maxBet, baseCost * 2);
      const paid = await deductPlayerBalance(activePlayer, raiseAdd);
      if (!paid) return socket.emit('insufficientBalance', 'Недостатньо монет для підвищення!');

      clearTableTimer(table);
      activePlayer.bet += raiseAdd;
      table.pot += raiseAdd;
      table.turnsMade += 1;
      table.currentBlindBet = Math.min(table.maxBet / 2, table.currentBlindBet * 2);
      activePlayer.badge = 'ПІДВИЩИВ +' + raiseAdd;
      advanceTurnOrFinish(table);
    } else if (action === 'allin') {
      const allinAdd = table.maxBet;
      const paid = await deductPlayerBalance(activePlayer, allinAdd);
      if (!paid) return socket.emit('insufficientBalance', 'Недостатньо монет для ва-банку!');

      activePlayer.bet += allinAdd;
      table.pot += allinAdd;
      activePlayer.badge = 'ВА-БАНК +' + allinAdd;

      const active = table.players.filter(p => p.status !== 'fold');
      const topScore = Math.max(...active.map(p => p.points));
      const leaders = active.filter(p => p.points === topScore);

      if (leaders.length > 1) {
        clearTableTimer(table);
        table.phase = 'svara';
        table.svaraEntry = Math.round(table.pot / 2);
      } else {
        await finishTableRound(table, leaders.at(0));
      }
    }

    broadcastTable(roomId);
  });

  socket.on('joinSvara', async () => {
    const roomId = socket.data.roomId;
    const table = liveTables[roomId];
    if (!table) return;

    const player = table.players.find(p => p.id === socket.id);
    if (player) {
      const entryCost = table.svaraEntry || table.minBet;
      const paid = await deductPlayerBalance(player, entryCost);
      if (!paid) return socket.emit('insufficientBalance', 'Недостатньо монет для входу у свару!');

      table.pot += entryCost;
      const deck = createDeck();
      player.cards = Array.of(deck.pop(), deck.pop(), deck.pop());
      player.points = calcTrinkaPoints(player.cards, table.category);
      player.status = 'ready';
    }

    const active = table.players.filter(p => p.status !== 'fold');
    const sorted = active.sort((a, b) => b.points - a.points);
    await finishTableRound(table, sorted.at(0));
    broadcastTable(roomId);
  });

  socket.on('nextRound', () => {
    const roomId = socket.data.roomId;
    const table = liveTables[roomId];
    if (!table) return;
    updateRoomPhaseOnJoin(table);
    broadcastTable(roomId);
  });

  function handleLeaveRoom() {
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
    socket.data.roomId = null;
  }

  socket.on('leaveRoom', handleLeaveRoom);

  socket.on('disconnect', () => {
    handleLeaveRoom();
    if (typeof broadcastOnlineCount === 'function') {
      broadcastOnlineCount();
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('TrineOnline running on port ' + PORT));
