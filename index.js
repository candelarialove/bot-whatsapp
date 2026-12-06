const http = require('http');
http.createServer((req, res) => { res.end('Bot activo'); }).listen(process.env.PORT || 3000);

const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const pino = require('pino');

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_baileys');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        browser: ['Bot Render', 'Chrome', '1.0.0'],
        syncFullHistory: false,
        markOnlineOnConnect: false
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
            console.log('ESCANEA ESTE QR:');
            qrcode.generate(qr, { small: true });
        }
        if (connection === 'open') {
            console.log('¡Ya está conectado el bot en la nube!');
        }
        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log('Se desconectó, reconectando:', shouldReconnect);
            if (shouldReconnect) startBot();
            else console.log('Te deslogueaste, escanea QR de nuevo');
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        const msg = messages[0];
        if (!msg.message || msg.key.fromMe) return;

        const texto = (msg.message.conversation || msg.message.extendedTextMessage?.text || '').toLowerCase().trim();
        const from = msg.key.remoteJid;

        console.log('LLEGÓ MENSAJE:', texto, 'DE:', from);

        if (texto === 'hola') {
            await sock.sendMessage(from, { text: 'Hola wey, soy tu bot, ya jalo 🤖 ¿en qué te ayudo?' });
        }
        if (texto === 'ping') {
            await sock.sendMessage(from, { text: 'pong 🏓' });
        }
    });
}

startBot();
