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
  { level: 1, name: 'Bronze I', target: 1000, bonus: 10, rakeback: 1, frame: '#cd7f32' },
  { level: 2, name: 'Bronze II', target: 1500, bonus: 10, rakeback: 1.5, frame: '#cd7f32' },
  { level: 3, name: 'Silver I', target: 2000, bonus: 10, rakeback: 2, frame: '#c0c0c0' },
  { level: 4, name: 'Silver II', target: 2600, bonus: 10, rakeback: 2.5, frame: '#c0c0c0' },
  { level: 5, name: 'Gold I', target: 3200, bonus: 10, rakeback: 3, frame: '#ffd700' },
  { level: 6, name: 'Gold II', target: 3800, bonus: 10, rakeback: 3.5, frame: '#ffd700' },
  { level: 7, name: 'Platinum I', target: 4500, bonus: 10, rakeback: 4, frame: '#38bdf8' },
  { level: 8, name: 'Platinum II', target: 5200, bonus: 10, rakeback: 4.5, frame: '#38bdf8' },
  { level: 9, name: 'Diamond I', target: 6000, bonus: 10, rakeback: 5, frame: '#818cf8' },
  { level: 10, name: 'Diamond II', target: 6800, bonus: 10, rakeback: 5.5, frame: '#818cf8' },
  { level: 11, name: 'Master I', target: 7600, bonus: 10, rakeback: 6, frame: '#f43f5e' },
  { level: 12, name: 'Master II', target: 8400, bonus: 10, rakeback: 6.5, frame: '#f43f5e' },
  { level: 13, name: 'Grandmaster', target: 9000, bonus: 10, rakeback: 7, frame: '#a855f7' },
  { level: 14, name: 'Legend', target: 9500, bonus: 10, rakeback: 8, frame: '#eab308' },
  { level: 15, name: 'Obsidian', target: 10000, bonus: 41, rakeback: 10, frame: '#22c55e' }
];
function buildVipPayload(turnover, claimedLevels = []) {
  const safeTurnover = Number(turnover) || 0;
  let currentLevel = 0;
  let currentName = 'Без рівня';
  let frame = '#22c55e';
  let nextTier = VIP_TIERS[0];

  for (let i = 0; i < VIP_TIERS.length; i++) {
    if (safeTurnover >= VIP_TIERS[i].target) {
      currentLevel = VIP_TIERS[i].level;
      currentName = VIP_TIERS[i].name;
      frame = VIP_TIERS[i].frame;
      nextTier = VIP_TIERS[i + 1] || null;
    }
  }

  let percent = 100;
  if (nextTier) {
    const prevTarget = currentLevel > 0 ? VIP_TIERS[currentLevel - 1].target : 0;
    const span = Math.max(1, nextTier.target - prevTarget);
    percent = Math.min(100, Math.max(0, ((safeTurnover - prevTarget) / span) * 100));
  }

  return {
    turnover: safeTurnover,
    level: currentLevel,
    currentName,
    nextName: nextTier ? nextTier.name : 'MAX',
    nextTarget: nextTier ? nextTier.target : 10000,
    percent,
    frame,
    claimedLevels,
    tiers: VIP_TIERS
  };
}

if (pool) {
  pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      user_id TEXT PRIMARY KEY,
      name TEXT,
      balance INTEGER DEFAULT 0,
      frozen INTEGER DEFAULT 0,
      vip_turnover INTEGER DEFAULT 0,
      vip_claimed TEXT DEFAULT '[]',
      avatar TEXT DEFAULT 'preset_0',
      has_premium_avatar BOOLEAN DEFAULT FALSE,
      owned_decks TEXT DEFAULT '[1]',
      active_deck INTEGER DEFAULT 1
    )
  `).then(async () => {
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS frozen INTEGER DEFAULT 0');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS vip_turnover INTEGER DEFAULT 0');
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS vip_claimed TEXT DEFAULT '[]'");
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT DEFAULT 'preset_0'");
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS has_premium_avatar BOOLEAN DEFAULT FALSE');
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS owned_decks TEXT DEFAULT '[1]'");
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS active_deck INTEGER DEFAULT 1');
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
    const res = await pool.query('UPDATE users SET balance = balance + $1 WHERE user_id = $2 RETURNING balance', [amount, targetId]);
    if (res.rowCount > 0) {
      const bal = res.rows[0].balance;
      bot.sendMessage(msg.chat.id, '✅ Баланс ID ' + targetId + ' поповнено на +' + amount + ' ₴. Новий: ' + bal + ' ₴');
      io.to('user_' + targetId).emit('balanceUpdated', bal);
    } else {
      bot.sendMessage(msg.chat.id, '❌ ID ' + targetId + ' не знайдено.');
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

    if (action === 'vipApprove') {
      await pool.query("UPDATE transactions SET status = 'approved' WHERE id = $1", [txId]);
      const uRes = await pool.query('UPDATE users SET balance = balance + $1 WHERE user_id = $2 RETURNING balance', [tx.amount, tx.user_id]);
      const newBal = uRes.rows[0]?.balance || 0;
      io.to('user_' + tx.user_id).emit('balanceUpdated', newBal);
      bot.sendMessage(tx.user_id, `🏆 Ваш VIP-бонус #${tx.id} (${tx.amount} ₴) зараховано! Баланс: ${newBal} ₴`).catch(() => {});
      updateMsg(`✅ VIP-бонус #${tx.id} на ${tx.amount} ₴ (ID: ${tx.user_id}) ЗАРАХОВАНО.`);
    }

    bot.answerCallbackQuery(query.id);
  });
}

app.use(express.static(__dirname));
app.use((req, res) => res.sendFile(path.join(__dirname, 'index.html')));
// 4 РЕЖИМИ: Сека 41, Тринька 36, Скоростріл 36, Тринька в темну
const rooms = {
  seka41: [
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
  trinka36: [
    { id: 't1', name: 'Пітьорік', suit: '🔥', players: 0, maxPlayers: 11, min: 5, max: 50 },
    { id: 't2', name: 'Двацуня', suit: '🔥', players: 0, maxPlayers: 11, min: 20, max: 200 },
    { id: 't3', name: 'Школота', suit: '🔥', players: 0, maxPlayers: 11, min: 2, max: 20 },
    { id: 't4', name: 'Чірік', suit: '🔥', players: 0, maxPlayers: 11, min: 10, max: 100 },
    { id: 't5', name: 'Мажорка', suit: '🔥', players: 0, maxPlayers: 11, min: 50, max: 500 },
    { id: 't6', name: 'Сотня', suit: '🔥', players: 0, maxPlayers: 11, min: 100, max: 1000 },
    { id: 't7', name: 'Леська', suit: '🔥', players: 0, maxPlayers: 11, min: 200, max: 2000 },
    { id: 't8', name: 'Сало', suit: '🔥', players: 0, maxPlayers: 11, min: 500, max: 5000 }
  ],
  skorostrel36: [
    { id: 'sk1', name: 'Скоростріл #1', suit: '⚡', players: 0, maxPlayers: 11, min: 100, max: 100 },
    { id: 'sk2', name: 'Скоростріл #2', suit: '⚡', players: 0, maxPlayers: 11, min: 100, max: 100 }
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
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  return deck;
}

// Старі правила для "Сека 41"
function calcSeka41Points(cards) {
  if (!cards || cards.length < 3) return 0;
  const isJoker = (c) => c.rank === '6' && c.suit === '♠';
  const hasJoker = cards.some(isJoker);
  const nonJokers = cards.filter(c => !isJoker(c));
  const trinyaPower = { '7': 32, '8': 33, '9': 34, '10': 35, 'J': 36, 'Q': 37, 'K': 38, 'A': 39 };

  const sixesCount = cards.filter(c => c.rank === '6').length;
  if (sixesCount === 3) return 41;
  if (!hasJoker && cards[0].rank === cards[1].rank && cards[1].rank === cards[2].rank) return trinyaPower[cards[0].rank] || 30;
  if (hasJoker && nonJokers.length === 2 && nonJokers[0].rank === nonJokers[1].rank) return trinyaPower[nonJokers[0].rank] || 30;
  if (sixesCount === 2) return 24;

  const acesAndJokersCount = nonJokers.filter(c => c.rank === 'A').length + (hasJoker ? 1 : 0);
  if (acesAndJokersCount === 2) return 22;

  let maxSuitScore = 0;
  for (const s of SUITS) {
    let score = 0;
    for (const c of nonJokers) {
      if (c.suit === s) score += c.val;
    }
    if (score > maxSuitScore) maxSuitScore = score;
  }
  if (hasJoker) maxSuitScore += 11;
  return maxSuitScore;
}

// Нові правила для "Тринька 36", "Скоростріл 36" і "Тринька в темну"
function calcNewTrinkaPoints(cards) {
  if (!cards || cards.length < 3) return 0;
  const isJoker = (c) => c.rank === '6' && c.suit === '♠';
  const hasJoker = cards.some(isJoker);
  const nonJokers = cards.filter(c => !isJoker(c));
  const ranks = nonJokers.map(c => c.rank);

  // 1. Тріньки (666 = 36, ААА = 33, інші три однакові = сума номіналів)
  if (ranks.length === 3 && ranks[0] === ranks[1] && ranks[1] === ranks[2]) {
    if (ranks[0] === '6') return 36;
    if (ranks[0] === 'A') return 33;
    return nonJokers[0].val * 3;
  }
  if (hasJoker && ranks.length === 2 && ranks[0] === ranks[1]) {
    if (ranks[0] === '6') return 36;
    if (ranks[0] === 'A') return 33;
    return nonJokers[0].val * 3;
  }

  // 2. Підрахунок по мастях (включно з 3 карти в масть або 2 в масть + 6♠)
  let maxSuitScore = 0;
  for (const s of SUITS) {
    let score = 0;
    for (const c of nonJokers) {
      if (c.suit === s) score += c.val;
    }
    if (score > maxSuitScore) maxSuitScore = score;
  }
  const totalWithJoker = hasJoker ? maxSuitScore + 11 : maxSuitScore;

  // 3. Спеціальні пари: 66 = 24, АА = 22, А + 6♠ = 22
  let specialPairScore = 0;
  const sixesCount = cards.filter(c => c.rank === '6').length;
  if (sixesCount === 2) specialPairScore = Math.max(specialPairScore, 24);

  const acesCount = nonJokers.filter(c => c.rank === 'A').length;
  if (acesCount === 2 || (acesCount === 1 && hasJoker)) {
    specialPairScore = Math.max(specialPairScore, 22);
  }

  return Math.max(totalWithJoker, specialPairScore);
}

function calcPointsByCategory(cards, category) {
  if (category === 'seka41') return calcSeka41Points(cards);
  return calcNewTrinkaPoints(cards); // trinka36, skorostrel36, blind
}

async function chargePlayer(player, amount) {
  if (amount <= 0) return true;
  if (!pool || !player.userId) return true;

  const res = await pool.query(
    'UPDATE users SET balance = balance - $1 WHERE user_id = $2 AND balance >= $1 RETURNING balance',
    [amount, String(player.userId)]
  ).catch(() => null);

  if (!res || !res.rowCount) return false;
  io.to('user_' + player.userId).emit('balanceUpdated', res.rows[0].balance);
  return true;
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
      game: r.game || 'Trinka',
      multi: r.multi || 'X1.9',
      name: r.name,
      prize: Number(r.prize),
      wonAt: Number(r.won_at)
    }));

    const topRes = await pool.query(`
      SELECT user_id, MAX(name) AS name, MAX(avatar) AS avatar, SUM(prize) AS total_prize
      FROM wins WHERE created_at >= CURRENT_DATE
      GROUP BY user_id ORDER BY total_prize DESC LIMIT 5
    `);
    dailyTopWinners = topRes.rows.map((r, idx) => ({
      rank: idx + 1,
      game: 'Trinka',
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
  table.readyCountdown = 7;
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
      activePlayer.badge = 'FOLD';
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
      const canSeeCards = (isMe && !p.isBlind) || table.phase === 'winner';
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

async function removePoorPlayersFromTable(table) {
  if (!pool) return;
  const toKick = [];
  for (const p of table.players) {
    if (!p.userId) continue;
    const uRes = await pool.query('SELECT balance FROM users WHERE user_id = $1', [String(p.userId)]).catch(() => null);
    const bal = uRes && uRes.rows[0] ? Number(uRes.rows[0].balance) : 0;
    if (bal < table.minBet || bal <= 0) {
      toKick.push(p);
    }
  }
  for (const p of toKick) {
    table.players = table.players.filter(pl => pl.id !== p.id);
    const sock = io.sockets.sockets.get(p.id);
    if (sock) {
      sock.leave(table.roomId);
      sock.data.roomId = null;
      sock.emit('kickedNoBalance', 'Недостатньо монет для гри! Ви повернулися в меню.');
    }
  }
  const roomMeta = rooms[table.category] && rooms[table.category].find(r => r.id === table.roomId);
  if (roomMeta) roomMeta.players = table.players.length;
  io.emit('updateRooms', rooms);
}

async function updateRoomPhaseOnJoin(table) {
  clearTableTimer(table);
  clearReadyTimer(table);
  await removePoorPlayersFromTable(table);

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

async function startNewHand(table) {
  const readyPlayers = table.players.filter(p => p.isReady);
  if (readyPlayers.length < 2) {
    await updateRoomPhaseOnJoin(table);
    return broadcastTable(table.roomId);
  }

  const deck = createDeck();
  table.phase = 'betting';
  table.currentBlindBet = table.minBet;
  table.turnsMade = 0;
  table.pot = 0;
  table.winner = null;

  let firstTurnAssigned = false;
  let activeInHand = 0;

  for (let idx = 0; idx < table.players.length; idx++) {
    const p = table.players[idx];
    if (p.isReady) {
      const paid = await chargePlayer(p, table.minBet);
      if (!paid) {
        p.bet = 0;
        p.badge = 'НЕМАЄ КОШТІВ';
        p.status = 'fold';
        p.cards = [];
        p.points = 0;
        continue;
      }

      activeInHand += 1;
      p.bet = table.minBet;
      table.pot += table.minBet;
      p.badge = '';
      p.isBlind = (table.category === 'blind');
      p.cards = [deck.pop(), deck.pop(), deck.pop()];
      p.points = calcPointsByCategory(p.cards, table.category);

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

  if (activeInHand < 2) {
    const single = table.players.find(p => p.status !== 'fold');
    if (single) return finishTableRound(table, single);
    await updateRoomPhaseOnJoin(table);
    return broadcastTable(table.roomId);
  }

  // РЕЖИМ "СКОРОСТРІЛ 36": миттєве визначення переможця без торгів!
  if (table.category === 'skorostrel36') {
    const alive = table.players.filter(p => p.status !== 'fold');
    const topScore = Math.max(...alive.map(p => p.points));
    const leaders = alive.filter(p => p.points === topScore);
    const chosenWinner = leaders[Math.floor(Math.random() * leaders.length)];
    return finishTableRound(table, chosenWinner);
  }

  startTurnTimer(table);
  broadcastTable(table.roomId);
}

async function finishTableRound(table, winner) {
  clearTableTimer(table);
  clearReadyTimer(table);
  table.phase = 'winner';
  const prize = Math.floor(table.pot * 0.95);
  table.winner = {
    id: winner.id,
    name: winner.name,
    avatar: winner.avatar || 'preset_0',
    amount: prize,
    points: winner.points,
    cards: winner.cards
  };

  table.players.forEach(p => {
    p.isReady = false;
  });

  const mult = (prize / Math.max(1, table.minBet)).toFixed(2);
  if (pool && winner.userId) {
    try {
      const uid = String(winner.userId);
      const upd = await pool.query(
        'UPDATE users SET balance = balance + $1, vip_turnover = COALESCE(vip_turnover, 0) + $2 WHERE user_id = $3 RETURNING balance, vip_turnover, vip_claimed',
        [prize, table.pot, uid]
      );
      if (upd.rowCount) {
        const row = upd.rows[0];
        io.to('user_' + uid).emit('balanceUpdated', row.balance);
        const claimed = JSON.parse(row.vip_claimed || '[]');
        io.to('user_' + uid).emit('vipUpdated', buildVipPayload(row.vip_turnover, claimed));
      }

      await pool.query(
        'INSERT INTO wins (user_id, name, avatar, game, multi, prize) VALUES ($1, $2, $3, $4, $5, $6)',
        [uid, winner.name, winner.avatar || 'preset_0', 'Trinka', 'X' + mult, prize]
      );
      await loadWinnersFromDB();
      io.emit('recentWinnersUpdated', recentWinners);
      io.emit('topWinnersUpdated', dailyTopWinners);
    } catch (err) {
      console.error('Помилка запису перемоги в БД:', err);
    }
  }

  broadcastTable(table.roomId);

  setTimeout(async () => {
    if (liveTables[table.roomId] && table.phase === 'winner') {
      await updateRoomPhaseOnJoin(table);
      broadcastTable(table.roomId);
    }
  }, 6000);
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
    socket.join('user_' + uid);
    if (!pool) return socket.emit('balanceUpdated', 0);

    const res = await pool.query(
      `INSERT INTO users (user_id, name, balance, frozen, vip_turnover, vip_claimed, avatar, has_premium_avatar, owned_decks, active_deck)
       VALUES ($1, $2, 0, 0, 0, '[]', 'preset_0', FALSE, '[1]', 1)
       ON CONFLICT (user_id) DO UPDATE SET name = $2
       RETURNING balance, vip_turnover, vip_claimed, avatar, has_premium_avatar, owned_decks, active_deck`,
      [uid, userName || 'Гравець']
    );

    const row = res.rows[0];
    socket.emit('balanceUpdated', row.balance);
    socket.emit('vipUpdated', buildVipPayload(row.vip_turnover, JSON.parse(row.vip_claimed || '[]')));
    socket.emit('profileLoaded', {
      avatar: row.avatar || 'preset_0',
      hasPremiumAvatar: Boolean(row.has_premium_avatar),
      ownedDecks: JSON.parse(row.owned_decks || '[1]'),
      activeDeck: row.active_deck || 1
    });
  });

  socket.on('claimVipBonus', async ({ userId, level }) => {
    if (!userId || !pool) return;
    const uid = String(userId);
    const tier = VIP_TIERS.find(t => t.level === Number(level));
    if (!tier) return;

    const uRes = await pool.query('SELECT name, vip_turnover, vip_claimed FROM users WHERE user_id = $1', [uid]);
    if (!uRes.rowCount) return;

    const row = uRes.rows[0];
    if (Number(row.vip_turnover) < tier.target) return;

    const claimed = JSON.parse(row.vip_claimed || '[]');
    if (claimed.includes(tier.level)) return;

    claimed.push(tier.level);
    await pool.query('UPDATE users SET vip_claimed = $1 WHERE user_id = $2', [JSON.stringify(claimed), uid]);

    const txRes = await pool.query(
      "INSERT INTO transactions (user_id, type, amount, card, status) VALUES ($1, 'vip_bonus', $2, $3, 'pending') RETURNING id",
      [uid, tier.bonus, tier.name]
    );
    const txId = txRes.rows[0].id;

    socket.emit('vipUpdated', buildVipPayload(row.vip_turnover, claimed));
    socket.emit('vipBonusClaimed', { amount: tier.bonus, tierName: tier.name });

    if (bot && process.env.ADMIN_ID) {
      bot.sendMessage(
        process.env.ADMIN_ID,
        `🏆 *Заявка на VIP-бонус #${txId}*\nГравець: ${row.name} (\`${uid}\`)\nРівень: *${tier.name}*\nБонус: *${tier.bonus} ₴*`,
        {
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: [[{ text: `✅ Нарахувати ${tier.bonus} ₴`, callback_data: `vipApprove_${txId}` }]]
          }
        }
      ).catch(console.error);
    }
  });

  socket.on('getTransactions', async ({ userId }) => {
    if (!userId || !pool) return;
    const res = await pool.query(
      'SELECT id, type, amount, status, created_at FROM transactions WHERE user_id = $1 ORDER BY id DESC LIMIT 30',
      [String(userId)]
    );
    socket.emit('transactionsLoaded', res.rows);
  });

  socket.on('updateAvatar', async ({ userId, avatar }) => {
    if (!userId || !pool) return;
    await pool.query('UPDATE users SET avatar = $1 WHERE user_id = $2', [avatar, String(userId)]).catch(console.error);
  });

  socket.on('buyPremiumAvatar', async ({ userId }) => {
    if (!userId || !pool) return;
    const uid = String(userId);
    const res = await pool.query(
      'UPDATE users SET balance = balance - 100, has_premium_avatar = TRUE WHERE user_id = $1 AND balance >= 100 RETURNING balance',
      [uid]
    );
    if (res.rowCount) {
      io.to('user_' + uid).emit('balanceUpdated', res.rows[0].balance);
      socket.emit('premiumAvatarUnlocked');
    }
  });

  socket.on('buyOrSelectDeck', async ({ userId, deckId, price }) => {
    if (!userId || !pool) return;
    const uid = String(userId);
    const uRes = await pool.query('SELECT balance, owned_decks FROM users WHERE user_id = $1', [uid]);
    if (!uRes.rowCount) return;
    let owned = JSON.parse(uRes.rows[0].owned_decks || '[1]');
    let bal = uRes.rows[0].balance;
    if (!owned.includes(deckId)) {
      if (bal < price) return;
      bal -= price;
      owned.push(deckId);
    }
    await pool.query(
      'UPDATE users SET balance = $1, owned_decks = $2, active_deck = $3 WHERE user_id = $4',
      [bal, JSON.stringify(owned), deckId, uid]
    );
    io.to('user_' + uid).emit('balanceUpdated', bal);
    socket.emit('decksUpdated', { ownedDecks: owned, activeDeck: deckId });
  });

  // КОЛЕСО ФОРТУНИ: зупинка строго по центру 0X (315° або 90° для 8 секторів)
  socket.on('spinWheel', async ({ userId, bet }) => {
    const stake = parseInt(bet, 10);
    if (!userId || !pool || stake <= 0) return;
    const uid = String(userId);
    const res = await pool.query(
      'UPDATE users SET balance = balance - $1, vip_turnover = COALESCE(vip_turnover, 0) + $1 WHERE user_id = $2 AND balance >= $1 RETURNING balance, vip_turnover, vip_claimed',
      [stake, uid]
    );
    if (!res.rowCount) {
      return socket.emit('wheelError', 'Недостатньо коштів на балансі!');
    }
    const row = res.rows[0];
    io.to('user_' + uid).emit('balanceUpdated', row.balance);
    io.to('user_' + uid).emit('vipUpdated', buildVipPayload(row.vip_turnover, JSON.parse(row.vip_claimed || '[]')));

    const zeroAngles =;
    const targetAngle = zeroAngles[Math.floor(Math.random() * zeroAngles.length)];
    socket.emit('wheelResult', { targetAngle });
  });

  socket.on('changeBalance', async ({ userId, delta }) => {
    if (!userId || !pool) return;
    const uid = String(userId);
    const d = Number(delta);
    const turnoverAdd = d < 0 ? Math.abs(d) : 0;
    const res = await pool.query(
      'UPDATE users SET balance = GREATEST(0, balance + $1), vip_turnover = COALESCE(vip_turnover, 0) + $2 WHERE user_id = $3 RETURNING balance, vip_turnover, vip_claimed',
      [d, turnoverAdd, uid]
    );
    if (res.rowCount) {
      const row = res.rows[0];
      io.to('user_' + uid).emit('balanceUpdated', row.balance);
      if (turnoverAdd > 0) {
        io.to('user_' + uid).emit('vipUpdated', buildVipPayload(row.vip_turnover, JSON.parse(row.vip_claimed || '[]')));
      }
    }
  });

  socket.on('chatMessage', (msg) => {
    chatHistory.push(msg);
    if (chatHistory.length > 50) chatHistory.shift();
    io.emit('newChatMessage', msg);
  });

  socket.on('requestDeposit', async ({ userId, amount }) => {
    const sum = parseInt(amount, 10);
    if (!userId || !pool || sum < 100 || sum % 100 !== 0) return;
    const uid = String(userId);
    const txRes = await pool.query(
      "INSERT INTO transactions (user_id, type, amount, status) VALUES ($1, 'deposit', $2, 'pending') RETURNING id",
      [uid, sum]
    );
    const txId = txRes.rows[0].id;
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    socket.emit('depositCreated', {
      txId,
      amount: sum,
      card: process.env.ADMIN_CARD || '4441 1144 0000 0000',
      expiresAt
    });
  });

  socket.on('confirmDeposit', async ({ txId, userId, userName, amount, fileName, receiptBase64 }) => {
    const rawData = receiptBase64;
    if (!txId || !rawData) return;
    try {
      const base64Data = rawData.replace(/^data:[^;]+;base64,/, '');
      const fileBuffer = Buffer.from(base64Data, 'base64');
      const isPdf = rawData.startsWith('data:application/pdf') || (fileName && fileName.toLowerCase().endsWith('.pdf'));
      if (bot && process.env.ADMIN_ID) {
        const caption = `💳 *Оплата заявки #${txId}*\nГравець: ${userName || 'Гравець'} (\`${userId}\`)\nСума: ${amount} ₴\n📎 Квитанцію прикріплено`;
        const options = {
          caption,
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: [[
              { text: `✅ Зарахувати ${amount} ₴`, callback_data: `depApprove_${txId}` },
              { text: '❌ Відхилити', callback_data: `depReject_${txId}` }
            ]]
          }
        };
        if (isPdf) {
          await bot.sendDocument(process.env.ADMIN_ID, fileBuffer, options, { filename: fileName || `receipt_${txId}.pdf`, contentType: 'application/pdf' });
        } else {
          await bot.sendPhoto(process.env.ADMIN_ID, fileBuffer, options, { filename: fileName || `receipt_${txId}.jpg`, contentType: 'image/jpeg' });
        }
      }
      socket.emit('depositPaidSent');
    } catch (err) {
      console.error('Помилка відправки квитанції:', err);
      socket.emit('depositError', 'Помилка завантаження квитанції.');
    }
  });

  socket.on('cancelDeposit', async ({ txId }) => {
    if (!txId || !pool) return;
    await pool.query("UPDATE transactions SET status = 'cancelled' WHERE id = $1 AND status = 'pending'", [txId]).catch(console.error);
  });

  socket.on('requestWithdraw', async ({ userId, userName, amount, card }) => {
    const sum = parseInt(amount, 10);
    const cleanCard = String(card || '').trim();
    if (!userId || !pool || sum <= 0 || cleanCard.length < 16) return;
    const uid = String(userId);
    const uRes = await pool.query(
      'UPDATE users SET balance = balance - $1, frozen = frozen + $1 WHERE user_id = $2 AND balance >= $1 RETURNING balance',
      [sum, uid]
    );
    if (!uRes.rowCount) {
      return socket.emit('withdrawError', 'Недостатньо коштів на балансі!');
    }
    const newBalance = uRes.rows[0].balance;
    io.to('user_' + uid).emit('balanceUpdated', newBalance);
    const txRes = await pool.query(
      "INSERT INTO transactions (user_id, type, amount, card, status) VALUES ($1, 'withdraw', $2, $3, 'pending') RETURNING id",
      [uid, sum, cleanCard]
    );
    const txId = txRes.rows[0].id;
    socket.emit('withdrawCreated', { txId, amount: sum, card: cleanCard });
    if (bot && process.env.ADMIN_ID) {
      bot.sendMessage(
        process.env.ADMIN_ID,
        `💸 *Заявка на виведення #${txId}*\nГравець: ${userName || 'Гравець'} (\`${uid}\`)\nСума: ${sum} ₴ (заморожено)\nКартка: \`${cleanCard}\``,
        {
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: [[
              { text: `✅ Виплачено (Списати ${sum} ₴)`, callback_data: `wdApprove_${txId}` },
              { text: '❌ Відхилити (Повернути)', callback_data: `wdReject_${txId}` }
            ]]
          }
        }
      ).catch(console.error);
    }
  });

  socket.on('joinRoom', async ({ category, roomId, userName, avatar }) => {
    const roomMeta = rooms[category] && rooms[category].find(r => r.id === roomId);
    const table = getOrCreateTable(category, roomId);
    if (!roomMeta || !table || table.players.length >= roomMeta.maxPlayers) return;

    if (pool && socket.data.userId) {
      const uRes = await pool.query('SELECT balance FROM users WHERE user_id = $1', [String(socket.data.userId)]).catch(() => null);
      const bal = uRes && uRes.rows[0] ? Number(uRes.rows[0].balance) : 0;
      if (bal < roomMeta.min || bal <= 0) {
        return socket.emit('kickedNoBalance', 'Недостатньо монет для входу! Мінімум: ' + roomMeta.min + ' ₴');
      }
    }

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
        cards: [],
        points: 0
      });
    }
    roomMeta.players = table.players.length;
    io.emit('updateRooms', rooms);
    if (table.phase === 'waiting' || table.phase === 'ready_check') {
      await updateRoomPhaseOnJoin(table);
    }
    broadcastTable(roomId);
  });

  socket.on('playerReady', async () => {
    const table = liveTables[socket.data.roomId];
    if (!table || (table.phase !== 'ready_check' && table.phase !== 'winner')) return;

    if (table.phase === 'winner') {
      await updateRoomPhaseOnJoin(table);
    }

    const player = table.players.find(p => p.id === socket.id);
    if (player && !player.isReady) {
      player.isReady = true;
      player.status = 'ready';
    }
    const readyCount = table.players.filter(p => p.isReady).length;
    if (readyCount >= 2 && !table.readyTimer) {
      startReadyCountdown(table);
    } else {
      broadcastTable(socket.data.roomId);
    }
  });

  socket.on('lookAtCards', () => {
    const roomId = socket.data.roomId;
    const table = liveTables[roomId];
    if (!table || table.phase !== 'betting') return;
    const player = table.players.find(p => p.id === socket.id);
    if (!player || !player.isBlind) return;
    player.isBlind = false;
    player.badge = 'ДИВИТЬСЯ';
    broadcastTable(roomId);
  });

  socket.on('playerAction', async ({ action }) => {
    const roomId = socket.data.roomId;
    const table = liveTables[roomId];
    if (!table || table.phase !== 'betting') return;

    const activePlayer = table.players[table.turnIndex];
    if (!activePlayer || activePlayer.id !== socket.id) return socket.emit('notYourTurn');

    const unitBet = activePlayer.isBlind ? table.currentBlindBet : table.currentBlindBet * 2;
    const activePlayersCount = table.players.filter(p => p.status !== 'fold').length;

    if (action === 'fold') {
      activePlayer.status = 'fold';
      activePlayer.badge = 'FOLD';
      table.turnsMade += 1;
      advanceTurnOrFinish(table);
      return broadcastTable(roomId);
    }

    if (action === 'call') {
      const ok = await chargePlayer(activePlayer, unitBet);
      if (!ok) {
        activePlayer.status = 'fold';
        activePlayer.badge = 'FOLD';
        socket.emit('kickedNoBalance', 'Закінчилися монети! Ви повернулися в меню.');
        advanceTurnOrFinish(table);
        return broadcastTable(roomId);
      }
      activePlayer.bet += unitBet;
      table.pot += unitBet;
      table.turnsMade += 1;
      activePlayer.badge = (activePlayer.isBlind ? 'ТЕМНА +' : 'CALL +') + unitBet;
      advanceTurnOrFinish(table);
      return broadcastTable(roomId);
    }

    if (action === 'raise') {
      const raiseAdd = unitBet * 2;
      const ok = await chargePlayer(activePlayer, raiseAdd);
      if (!ok) return socket.emit('insufficientBalance', 'Недостатньо коштів для підвищення!');
      activePlayer.bet += raiseAdd;
      table.pot += raiseAdd;
      table.turnsMade += 1;
      table.currentBlindBet = Math.min(table.maxBet / 2, table.currentBlindBet * 2);
      activePlayer.badge = 'ПІДВИЩИВ +' + raiseAdd;
      advanceTurnOrFinish(table);
      return broadcastTable(roomId);
    }

    if (action === 'allin') {
      const addAmount = table.maxBet;
      const ok = await chargePlayer(activePlayer, addAmount);
      if (!ok) return socket.emit('insufficientBalance', 'Недостатньо коштів для Ва-банку!');
      activePlayer.bet += addAmount;
      table.pot += addAmount;
      table.turnsMade += 1;
      table.currentBlindBet = Math.max(table.currentBlindBet, Math.floor(addAmount / 2));
      activePlayer.badge = 'ВА-БАНК +' + addAmount;
      advanceTurnOrFinish(table);
      return broadcastTable(roomId);
    }

    if (action === 'showdown') {
      const canShowdown = table.turnsMade >= activePlayersCount && activePlayersCount >= 2;
      if (!canShowdown) return;
      const canAfford = await chargePlayer(activePlayer, unitBet);
      if (!canAfford) {

        activePlayer.status = 'fold';
        activePlayer.badge = 'FOLD';
        advanceTurnOrFinish(table);
        return broadcastTable(roomId);
      }
      activePlayer.bet += unitBet;
      table.pot += unitBet;
      activePlayer.badge = 'ВСКРИВ';

      const alive = table.players.filter(p => p.status !== 'fold');
      const topScore = Math.max(...alive.map(p => p.points));
      const leaders = alive.filter(p => p.points === topScore);

      if (leaders.length > 1) {
        clearTableTimer(table);
        table.phase = 'svara';
        table.svaraEntry = Math.round(table.pot / 2);
      } else {
        finishTableRound(table, leaders[0]);
      }
      return broadcastTable(roomId);
    }
  });

  socket.on('joinSvara', async () => {
    const roomId = socket.data.roomId;
    const table = liveTables[roomId];
    if (!table || table.phase !== 'svara') return;
    const player = table.players.find(p => p.id === socket.id);
    if (!player) return;

    const entryCost = table.svaraEntry || table.minBet;
    const ok = await chargePlayer(player, entryCost);
    if (!ok) {
      player.status = 'fold';
      player.badge = 'FOLD';
    } else {
      table.pot += entryCost;
      const deck = createDeck();
      player.cards = [deck.pop(), deck.pop(), deck.pop()];
      player.points = calcPointsByCategory(player.cards, table.category);
      player.status = 'ready';
    }

    const active = table.players.filter(p => p.status !== 'fold');
    if (active.length <= 1) {
      finishTableRound(table, active[0] || table.players[0]);
    } else {
      const sorted = active.sort((a, b) => b.points - a.points);
      finishTableRound(table, sorted[0]);
    }
    broadcastTable(roomId);
  });

  async function handleLeaveRoom() {
    const data = socket.data || {};
    const roomId = data.roomId;
    const category = data.category;
    if (!roomId || !liveTables[roomId]) return;
    const table = liveTables[roomId];
    table.players = table.players.filter(p => p.id !== socket.id);
    const roomMeta = rooms[category] && rooms[category].find(r => r.id === roomId);
    if (roomMeta) roomMeta.players = table.players.length;
    io.emit('updateRooms', rooms);
    await updateRoomPhaseOnJoin(table);
    broadcastTable(roomId);
    socket.data.roomId = null;
  }

  socket.on('leaveRoom', handleLeaveRoom);
  socket.on('disconnect', () => {
    handleLeaveRoom();
    broadcastOnlineCount();
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('TrineOnline running on port ' + PORT));
