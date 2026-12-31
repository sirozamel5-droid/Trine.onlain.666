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


