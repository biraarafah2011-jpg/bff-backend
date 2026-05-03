const express    = require('express');
const cors       = require('cors');
const midtrans   = require('midtrans-client');
const admin      = require('firebase-admin');
require('dotenv').config();

const app  = express();
const port = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// ── Firebase Admin Init ───────────────────────────────────────────────────────
const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    databaseURL: 'https://born-for-football-default-rtdb.asia-southeast1.firebasedatabase.app/'
});
const db = admin.database();

// ── Midtrans Snap Client ──────────────────────────────────────────────────────
const snap = new midtrans.Snap({
    isProduction: false,   // ganti true saat live
    serverKey: process.env.MIDTRANS_SERVER_KEY,
    clientKey: process.env.MIDTRANS_CLIENT_KEY
});

// ── Health check ──────────────────────────────────────────────────────────────
app.get('/', (req, res) => {
    res.json({ status: 'BFF Backend running!', time: new Date() });
});

// ── Create Transaction ────────────────────────────────────────────────────────
// POST /create-transaction
// Body: { uid, username, coins, priceRp, pkgLabel, orderId }
app.post('/create-transaction', async (req, res) => {
    try {
        const { uid, username, coins, priceRp, pkgLabel, orderId } = req.body;

        if (!uid || !coins || !priceRp || !orderId) {
            return res.status(400).json({ error: 'Missing required fields' });
        }

        const parameter = {
            transaction_details: {
                order_id:    orderId,
                gross_amount: parseInt(priceRp)
            },
            customer_details: {
                first_name: username || 'BFF Player',
                email:      `${uid.substring(0, 8)}@bff.game`
            },
            item_details: [{
                id:       pkgLabel,
                price:    parseInt(priceRp),
                quantity: 1,
                name:     `${pkgLabel} - ${coins} BFF Coins`
            }],
            custom_field1: uid,
            custom_field2: coins.toString()
        };

        const transaction = await snap.createTransaction(parameter);

        res.json({
            success:     true,
            token:       transaction.token,
            redirectUrl: transaction.redirect_url
        });

    } catch (err) {
        console.error('Create transaction error:', err);
        res.status(500).json({ error: err.message });
    }
});

// ── Midtrans Notification (webhook) ──────────────────────────────────────────
// POST /notification
// Midtrans akan call endpoint ini setiap ada update status
app.post('/notification', async (req, res) => {
    try {
        const notification = await snap.transaction.notification(req.body);
        const {
            order_id,
            transaction_status,
            fraud_status,
            custom_field1: uid,
            custom_field2: coinsStr
        } = notification;

        console.log(`Notification: order=${order_id} status=${transaction_status}`);

        const isSuccess =
            (transaction_status === 'settlement') ||
            (transaction_status === 'capture' && fraud_status === 'accept');

        if (isSuccess && uid && coinsStr) {
            const coins = parseInt(coinsStr);
            const playerRef = db.ref(`players/${uid}`);

            // Cek apakah order sudah diproses (idempotent)
            const txRef = db.ref(`transactions/${uid}/${order_id}`);
            const txSnap = await txRef.once('value');

            if (txSnap.exists() && txSnap.val().processed) {
                console.log(`Order ${order_id} already processed, skip`);
                return res.json({ status: 'already processed' });
            }

            // Tambah coins ke player
            await playerRef.transaction(player => {
                if (!player) return player;
                player.bffCoins   = (player.bffCoins || 0) + coins;
                player.totalSpent = (player.totalSpent || 0) + coins;
                // Auto sultan badge jika total spent >= 5000
                if (player.totalSpent >= 5000) {
                    player.hasSultanBadge = true;
                    player.isSultan       = true;
                }
                return player;
            });

            // Tandai transaksi sudah diproses
            await txRef.set({
                orderId:   order_id,
                uid,
                coins,
                status:    'success',
                processed: true,
                timestamp: Date.now()
            });

            console.log(`Added ${coins} coins to ${uid}`);
        }

        res.json({ status: 'ok' });

    } catch (err) {
        console.error('Notification error:', err);
        res.status(500).json({ error: err.message });
    }
});

// ── Check transaction status ──────────────────────────────────────────────────
// GET /check-status/:orderId?uid=xxx
app.get('/check-status/:orderId', async (req, res) => {
    try {
        const { orderId } = req.params;
        const { uid }     = req.query;

        const status = await snap.transaction.status(orderId);

        res.json({
            orderId:     orderId,
            status:      status.transaction_status,
            fraudStatus: status.fraud_status
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.listen(port, () => {
    console.log(`BFF Backend running on port ${port}`);
});
