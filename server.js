const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { Pool } = require('pg');
const TelegramBot = require('node-telegram-bot-api');

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
  : null;

// 15 VIP-рівнів: оборот виграшів від 1 000 ₴ до 10 000 ₴; бонус 10 ₴ (1-14 рівні) та 41 ₴ (15 рівень); рейкбек від 1%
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
  const currentTier = VIP_TIERS[currentLevelIdx] || VIP_TIERS[0];
  const nextTier = VIP_TIERS[currentLevelIdx + 1] || null;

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

const rooms = {
  trinka: [
    { id: 't1', name: 'Пітьорік', suit: '❤️', players: 0, maxPlayers: 11, min: 5, max: 50 },
    { id: 't2', name: 'Двацуня', suit: '♦️', players: 0, maxPlayers: 11, min: 20, max: 200 },
    { id: 't3', name: 'Школота', suit: '♠️', players: 0, maxPlayers: 11, min: 2, max: 20 },
    { id: 't4', name: 'Пітьорік 2', suit: '♠️', players: 0, maxPlayers: 11, min: 5, max: 50 },
    { id: 't5', name: 'Чірік', suit: '♠️', players: 0, maxPlayers: 11, min: 10, max: 100 },
    { id: 't6', name: 'Мажорка', suit: '♦️', players: 0, maxPlayers: 11, min: 50, max: 500 },
    { id: 't7', name: 'Леська', suit: '♠️', players: 0, maxPlayers: 11, min: 200, max: 2000 },
    { id: 't8', name: 'Сало', suit: '♠️', players: 0, maxPlayers: 11, min: 500, max: 5000 },
    { id: 't9', name: 'Сотня', suit: '♠️', players: 0, maxPlayers: 11, min: 100, max: 1000 }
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

function calcTrinkaPoints(cards) {
  if (!cards || cards.length < 3) return 0;
  const hasJoker = cards.some(c => c.rank === '6' && c.suit === '♣');
  const nonJokers = cards.filter(c => !(c.rank === '6' && c.suit === '♣'));
  if (hasJoker) {
    const c1 = nonJokers[0];
    const c2 = nonJokers[1];
    if (c1.rank === 'A' && c2.rank === 'A') return 41;
    if (c1.rank === c2.rank) return c1.rank === '6' ? 36 : 30;
    return c1.suit === c2.suit ? c1.val + c2.val + 11 : Math.max(c1.val, c2.val) + 11;
  }
  if (cards[0].rank === cards[1].rank && cards[1].rank === cards[2].rank) {
    return cards[0].rank === 'A' ? 33 : (cards[0].rank === '6' ? 36 : 30);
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
      game: r.game || 'Trinka',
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
        SUM(prize) AS total_prize
      FROM wins
      WHERE created_at >= CURRENT_DATE
      GROUP BY user_id
      ORDER BY total_prize DESC
      LIMIT 5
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
  table.readyCountdown = 5;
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

async function startNewHand(table) {
  const readyPlayers = table.players.filter(p => p.isReady);
  if (readyPlayers.length < 2) return updateRoomPhaseOnJoin(table);

  const deck = createDeck();
  table.phase = 'betting';
  table.currentBlindBet = table.minBet;
  table.turnsMade = 0;
  table.pot = table.minBet * readyPlayers.length;
  table.winner = null;

  let firstTurnAssigned = false;
  for (let idx = 0; idx < table.players.length; idx++) {
    const p = table.players[idx];
    if (p.isReady) {
      p.bet = table.minBet;
      p.badge = '';
      p.isBlind = (table.category === 'blind');
      p.cards = [deck.pop(), deck.pop(), deck.pop()];
      p.points = calcTrinkaPoints(p.cards);
      if (!firstTurnAssigned) {
        p.status = 'turn';
        table.turnIndex = idx;
        firstTurnAssigned = true;
      } else {
        p.status = 'ready';
      }
      if (pool && p.userId) {
        const res = await pool.query(
          'UPDATE users SET balance = GREATEST(0, balance - $1) WHERE user_id = $2 RETURNING balance',
          [table.minBet, String(p.userId)]
        ).catch(() => null);
        if (res && res.rowCount) {
          io.to('user_' + p.userId).emit('balanceUpdated', res.rows[0].balance);
        }
      }
    } else {
      p.bet = 0;
      p.badge = 'ОЧІКУЄ';
      p.status = 'fold';
      p.cards = [];
      p.points = 0;
    }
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
  let rakeback = 0;

  if (pool && winner.userId) {
    try {
      const uid = String(winner.userId);
      const uInfo = await pool.query('SELECT vip_level FROM users WHERE user_id = $1', [uid]);
      const curLvl = uInfo.rows[0]?.vip_level || 0;
      const rbPct = VIP_TIERS[curLvl]?.rakeback || 0;
      rakeback = Math.floor(commission * (rbPct / 100));

      const totalPrize = basePrize + rakeback;

      // Нараховуємо виграш на баланс + виграш у VIP-оборот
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
        [uid, winner.name, winner.avatar || 'preset_0', 'Trinka', 'X' + mult, totalPrize]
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

  // Заявка на отримання бонусу за VIP-рівень (10 ₴ для 1-14 рівнів, 41 ₴ для 15 рівня Obsidian)
  socket.on('claimVipBonus', async ({ userId, level }) => {
    const uid = String(userId || socket.data.userId || '');
    const lvl = parseInt(level, 10);
    const tier = VIP_TIERS.find(t => t.level === lvl);
    if (!uid || !pool || !tier || tier.bonus <= 0) return;

    const res = await pool.query(
      'SELECT name, turnover, vip_level, claimed_vip_levels FROM users WHERE user_id = $1',
      [uid]
    );
    if (!res.rowCount) return;

    const { name, turnover, vip_level, claimed_vip_levels } = res.rows[0];
    const claimed = JSON.parse(claimed_vip_levels || '[]');

    if (vip_level < lvl || claimed.includes(lvl)) return;

    claimed.push(lvl);
    await pool.query(
      'UPDATE users SET claimed_vip_levels = $1 WHERE user_id = $2',
      [JSON.stringify(claimed), uid]
    );

    const txRes = await pool.query(
      "INSERT INTO transactions (user_id, type, amount, status) VALUES ($1, $2, $3, 'pending') RETURNING id",
      [uid, `VIP Бонус (${tier.name})`, tier.bonus]
    );
    const txId = txRes.rows[0].id;

    if (bot && process.env.ADMIN_ID) {
      bot.sendMessage(
        process.env.ADMIN_ID,
        `🏆 *Заявка на VIP-бонус #${txId}*\nГравець: ${name || socket.data.userName || 'Гравець'} (\`${uid}\`)\nРівень: *${tier.name}*\nСума бонусу: *${tier.bonus} ₴*`,
        {
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: [[
              { text: `✅ Нарахувати ${tier.bonus} ₴`, callback_data: `vipApprove_${txId}` },
              { text: '❌ Відхилити', callback_data: `vipReject_${txId}` }
            ]]
          }
        }
      ).catch(console.error);
    }

    socket.emit('vipBonusClaimed', { level: lvl, amount: tier.bonus, tierName: tier.name });
    socket.emit('vipUpdated', getVipStatus(turnover, vip_level, claimed));
  });

  // === ІГРОВІ ПОДІЇ ЗА СТОЛОМ ===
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
        cards: [],
        points: 0
      });
    }

    roomMeta.players = table.players.length;
    io.emit('updateRooms', rooms);

    if (table.phase === 'waiting' || table.phase === 'ready_check') {
      updateRoomPhaseOnJoin(table);
    }
    broadcastTable(roomId);
  });

  socket.on('playerReady', () => {
    const table = liveTables[socket.data.roomId];
    if (!table || table.phase !== 'ready_check') return;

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

  socket.on('playerAction', ({ action }) => {
    const roomId = socket.data.roomId;
    const table = liveTables[roomId];
    if (!table || table.phase !== 'betting') return;

    const activePlayer = table.players[table.turnIndex];
    if (!activePlayer || activePlayer.id !== socket.id) {
      return socket.emit('notYourTurn');
    }

    const unitBet = activePlayer.isBlind ? table.currentBlindBet : table.currentBlindBet * 2;

    if (action === 'fold') {
      activePlayer.status = 'fold';
      activePlayer.badge = 'ПАС';
      advanceTurnOrFinish(table);
    } else if (action === 'call') {
      activePlayer.bet += unitBet;
      table.pot += unitBet;
      activePlayer.badge = (activePlayer.isBlind ? 'ТЕМНА +' : 'CALL +') + unitBet;
      advanceTurnOrFinish(table);
    } else if (action === 'raise') {
      const raiseAdd = unitBet * 2;
      activePlayer.bet += raiseAdd;
      table.pot += raiseAdd;
      table.currentBlindBet = Math.min(table.maxBet / 2, table.currentBlindBet * 2);
      activePlayer.badge = 'ПІДВИЩИВ +' + raiseAdd;
      advanceTurnOrFinish(table);
    } else if (action === 'allin') {
      const allinAdd = table.maxBet;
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
    const sorted = active.sort((a, b) => b.points - a.points);
    finishTableRound(table, sorted[0]);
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

// === ЗАПУСК СЕРВЕРА ===
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('TrineOnline running on port ' + PORT));
