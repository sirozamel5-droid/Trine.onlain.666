const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(__dirname));

const rooms = {};

// Колода карт для Тріньки (від 6 до Туза + 6 хрести як джокер за бажанням)
const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = [
    { name: '6', val: 6 }, { name: '7', val: 7 }, { name: '8', val: 8 },
    { name: '9', val: 9 }, { name: '10', val: 10 }, { name: 'J', val: 10 },
    { name: 'Q', val: 10 }, { name: 'K', val: 10 }, { name: 'A', val: 11 }
];

function createDeck() {
    let deck = [];
    for (let s of SUITS) {
        for (let r of RANKS) {
            deck.push({ suit: s, rank: r.name, val: r.val });
        }
    }
    return deck.sort(() => Math.random() - 0.5);
}

function calculatePoints(cards) {
    // Трінька (три однакові)
    if (cards[0].rank === cards[1].rank && cards[1].rank === cards[2].rank) {
        return cards[0].rank === 'A' ? 33 : 30 + cards[0].val;
    }
    // Два тузи
    const aces = cards.filter(c => c.rank === 'A').length;
    if (aces === 2) return 22;

    // Сума по мастях
    let maxSuitSum = 0;
    for (let s of SUITS) {
        let sum = cards.filter(c => c.suit === s).reduce((acc, c) => acc + c.val, 0);
        if (sum > maxSuitSum) maxSuitSum = sum;
    }
    return maxSuitSum;
}

function getOrCreateRoom(roomId, ante = 5) {
    if (!rooms[roomId]) {
        rooms[roomId] = {
            id: roomId,
            ante: ante,
            pot: 0,
            state: 'waiting', // waiting | playing | finished
            players: [],
            turnIndex: 0,
            timeLeft: 10,
            timer: null,
            winner: null
        };
    }
    return rooms[roomId];
}

function startTurnTimer(roomId) {
    const room = rooms[roomId];
    if (!room) return;
    if (room.timer) clearInterval(room.timer);

    room.timeLeft = 10;
    const activePlayer = room.players[room.turnIndex];
    if (!activePlayer) return;

    io.to(roomId).emit('timerTick', {
        activeId: activePlayer.id,
        timeLeft: room.timeLeft
    });

    room.timer = setInterval(() => {
        room.timeLeft--;

        if (room.timeLeft <= 0) {
            clearInterval(room.timer);
            // Час вийшов -> гравець автоматично пасує
            activePlayer.inGame = false;
            activePlayer.status = 'ЧАС ВИЙШОВ';
            checkGameOrNextTurn(roomId);
        } else {
            io.to(roomId).emit('timerTick', {
                activeId: activePlayer.id,
                timeLeft: room.timeLeft
            });
        }
    }, 1000);
}

function checkGameOrNextTurn(roomId) {
    const room = rooms[roomId];
    if (!room) return;

    const activePlayers = room.players.filter(p => p.inGame);

    // Якщо залишився 1 гравець — він переміг
    if (activePlayers.length <= 1) {
        clearInterval(room.timer);
        finishRound(roomId, activePlayers[0] || room.players[0]);
        return;
    }

    // Передаємо слово наступному активному гравцю по черзі
    let loops = 0;
    do {
        room.turnIndex = (room.turnIndex + 1) % room.players.length;
        loops++;
    } while (!room.players[room.turnIndex].inGame && loops < room.players.length);

    io.to(roomId).emit('updateRoom', sanitizeRoom(room));
    startTurnTimer(roomId);
}

function finishRound(roomId, forcedWinner = null) {
    const room = rooms[roomId];
    if (!room) return;
    clearInterval(room.timer);

    room.state = 'finished';
    let winner = forcedWinner;

    if (!winner) {
        let bestPoints = -1;
        room.players.filter(p => p.inGame).forEach(p => {
            if (p.points > bestPoints) {
                bestPoints = p.points;
                winner = p;
            }
        });
    }

    if (winner) {
        winner.balance += room.pot;
        room.winner = {
            id: winner.id,
            name: winner.name,
            winAmount: room.pot,
            cards: winner.cards,
            points: winner.points
        };
    }

    // Скидаємо готовність для наступної роздачі
    room.players.forEach(p => {
        p.isReady = false;
        p.inGame = false;
    });

    io.to(roomId).emit('updateRoom', sanitizeRoom(room));
}

function sanitizeRoom(room) {
    return {
        id: room.id,
        ante: room.ante,
        pot: room.pot,
        state: room.state,
        turnIndex: room.turnIndex,
        activePlayerId: room.players[room.turnIndex]?.id || null,
        winner: room.winner,
        players: room.players.map(p => ({
            id: p.id,
            name: p.name,
            balance: p.balance,
            isReady: p.isReady,
            inGame: p.inGame,
            status: p.status,
            cards: p.cards,
            points: p.points
        }))
    };
}

io.on('connection', (socket) => {
    // 1. Вхід у кімнату (БАЛАНС НЕ ЗНІМАЄТЬСЯ!)
    socket.on('joinRoom', ({ roomId, name, balance, ante }) => {
        socket.join(roomId);
        const room = getOrCreateRoom(roomId, ante || 5);

        let existing = room.players.find(p => p.id === socket.id);
        if (!existing) {
            room.players.push({
                id: socket.id,
                name: name || 'Гравець',
                balance: balance ?? 140,
                isReady: false,
                inGame: false,
                status: 'ОЧІКУЄ',
                cards: [],
                points: 0
            });
        }
        io.to(roomId).emit('updateRoom', sanitizeRoom(room));
    });

    // 2. Гравець натиснув кнопку "ГОТОВИЙ"
    socket.on('playerReady', ({ roomId }) => {
        const room = rooms[roomId];
        if (!room || room.state === 'playing') return;

        const player = room.players.find(p => p.id === socket.id);
        if (!player) return;

        if (player.balance < room.ante) {
            socket.emit('errorMsg', 'Недостатньо коштів!');
            return;
        }

        player.isReady = true;
        player.status = 'ГОТОВИЙ';

        // Перевіряємо: чи є мінімум 2 гравці і чи всі натиснули кнопку
        const readyPlayers = room.players.filter(p => p.isReady);
        if (room.players.length >= 2 && readyPlayers.length === room.players.length) {
            room.state = 'playing';
            room.pot = 0;
            room.winner = null;

            const deck = createDeck();

            // ЗНІМАЄМО КОШТИ ТІЛЬКИ ЗАРАЗ, коли 2+ гравці підтвердили готовність
            room.players.forEach(p => {
                p.balance -= room.ante;
                room.pot += room.ante;
                p.inGame = true;
                p.status = 'У ГРІ';
                p.cards = [deck.pop(), deck.pop(), deck.pop()];
                p.points = calculatePoints(p.cards);
            });

            room.turnIndex = 0;
            io.to(roomId).emit('updateRoom', sanitizeRoom(room));
            startTurnTimer(roomId);
        } else {
            io.to(roomId).emit('updateRoom', sanitizeRoom(room));
        }
    });

    // 3. Дії гравця під час його ходу (Підтримати ставку / Пас / Відкритись)
    socket.on('playerAction', ({ roomId, action }) => {
        const room = rooms[roomId];
        if (!room || room.state !== 'playing') return;

        const activePlayer = room.players[room.turnIndex];
        if (!activePlayer || activePlayer.id !== socket.id) return;

        if (action === 'fold') {
            activePlayer.inGame = false;
            activePlayer.status = 'ПАС';
            checkGameOrNextTurn(roomId);
        } else if (action === 'bet') {
            if (activePlayer.balance >= room.ante) {
                activePlayer.balance -= room.ante;
                room.pot += room.ante;
                activePlayer.status = `+${room.ante} ₴`;
                checkGameOrNextTurn(roomId);
            }
        } else if (action === 'showdown') {
            // Відкриваємо карти і визначаємо переможця
            finishRound(roomId);
        }
    });

    socket.on('disconnect', () => {
        for (const roomId in rooms) {
            const room = rooms[roomId];
            const idx = room.players.findIndex(p => p.id === socket.id);
            if (idx !== -1) {
                room.players.splice(idx, 1);
                if (room.players.length < 2 && room.state === 'playing') {
                    finishRound(roomId, room.players[0]);
                }
                io.to(roomId).emit('updateRoom', sanitizeRoom(room));
            }
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
