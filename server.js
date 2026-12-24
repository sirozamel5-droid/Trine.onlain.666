const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(__dirname));

const rooms = {};
let onlineCount = 0;

const SUITS = new Array('♠', '♥', '♦', '♣');
const RANKS = new Array(
    { name: '6', val: 6 }, { name: '7', val: 7 }, { name: '8', val: 8 },
    { name: '9', val: 9 }, { name: '10', val: 10 }, { name: 'J', val: 10 },
    { name: 'Q', val: 10 }, { name: 'K', val: 10 }, { name: 'A', val: 11 }
);

function createDeck() {
    let deck = new Array();
    for (let s of SUITS) {
        for (let r of RANKS) {
            deck.push({ suit: s, rank: r.name, val: r.val });
        }
    }
    return deck.sort(() => Math.random() - 0.5);
}

function calculatePoints(cards) {
    if (cards[0].rank === cards[1].rank && cards[1].rank === cards[2].rank) {
        return cards[0].rank === 'A' ? 33 : 30 + cards[0].val;
    }
    const aces = cards.filter(c => c.rank === 'A').length;
    if (aces === 2) return 22;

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
            ante: Number(ante) || 5,
            pot: 0,
            state: 'waiting',
            players: new Array(),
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

    if (activePlayers.length <= 1) {
        clearInterval(room.timer);
        finishRound(roomId, activePlayers[0] || room.players[0]);
        return;
    }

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

function leaveCurrentRoom(socket) {
    for (const roomId in rooms) {
        const room = rooms[roomId];
        const idx = room.players.findIndex(p => p.id === socket.id);
        if (idx !== -1) {
            socket.leave(roomId);
            room.players.splice(idx, 1);
            if (room.players.length < 2 && room.state === 'playing') {
                finishRound(roomId, room.players[0]);
            }
            io.to(roomId).emit('updateRoom', sanitizeRoom(room));
        }
    }
}

io.on('connection', (socket) => {
    onlineCount++;
    io.emit('onlineUpdate', onlineCount);

    socket.on('joinRoom', ({ roomId, name, balance, ante }) => {
        leaveCurrentRoom(socket);
        socket.join(roomId);
        const room = getOrCreateRoom(roomId, ante || 5);

        room.players.push({
            id: socket.id,
            name: name || 'Гравець',
            balance: Number(balance) || 140,
            isReady: false,
            inGame: false,
            status: 'ОЧІКУЄ',
            cards: new Array(),
            points: 0
        });
        io.to(roomId).emit('updateRoom', sanitizeRoom(room));
    });

    socket.on('leaveRoom', () => {
        leaveCurrentRoom(socket);
    });

    socket.on('playerReady', ({ roomId }) => {
        const room = rooms[roomId];
        if (!room || room.state === 'playing') return;

        const player = room.players.find(p => p.id === socket.id);
        if (!player || player.balance < room.ante) return;

        player.isReady = true;
        player.status = 'ГОТОВИЙ';

        const readyPlayers = room.players.filter(p => p.isReady);
        if (room.players.length >= 2 && readyPlayers.length === room.players.length) {
            room.state = 'playing';
            room.pot = 0;
            room.winner = null;
            const deck = createDeck();

            room.players.forEach(p => {
                p.balance -= room.ante;
                room.pot += room.ante;
                p.inGame = true;
                p.status = 'У ГРІ';
                p.cards = new Array(deck.pop(), deck.pop(), deck.pop());
                p.points = calculatePoints(p.cards);
            });

            room.turnIndex = 0;
            io.to(roomId).emit('updateRoom', sanitizeRoom(room));
            startTurnTimer(roomId);
        } else {
            io.to(roomId).emit('updateRoom', sanitizeRoom(room));
        }
    });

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
            finishRound(roomId);
        }
    });

    socket.on('lobbyChat', ({ name, text }) => {
        if (text && text.trim()) {
            io.emit('lobbyChatMsg', { name, text: text.trim().slice(0, 120) });
        }
    });

    socket.on('disconnect', () => {
        onlineCount = Math.max(0, onlineCount - 1);
        io.emit('onlineUpdate', onlineCount);
        leaveCurrentRoom(socket);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
