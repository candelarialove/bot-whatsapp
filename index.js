const http = require('http');
http.createServer((req,res)=>res.end('Bot con IA activo')).listen(process.env.PORT||3000);

const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const pino = require('pino');

const GEMINI_KEY = process.env.GEMINI_API_KEY;

async function preguntarIA(texto) {
    try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${GEMINI_KEY}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ parts: [{ text: `Eres un bot de WhatsApp chido, mexicano, hablas como compa, responde corto y divertido. Pregunta: ${texto}` }] }]
            })
        });
        const data = await res.json();
        return data.candidates?.[0]?.content?.parts?.[0]?.text || 'No te entendí wey, repítemelo';
    } catch (e) {
        console.log('Error IA:', e);
        return 'Se me fue la señal un toque, inténtalo de nuevo';
    }
}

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
        if (connection === 'open') console.log('¡Bot con IA conectado!');
        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) startBot();
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        const msg = messages[0];
        if (!msg.message || msg.key.fromMe) return;

        const texto = (msg.message.conversation || msg.message.extendedTextMessage?.text || '').trim();
        const from = msg.key.remoteJid;
        if (!texto) return;

        console.log('LLEGÓ:', texto);

        if (texto.toLowerCase() === 'hola') {
            await sock.sendMessage(from, { text: 'Hola wey, soy tu bot con IA 🤖 pregúntame lo que quieras' });
            return;
        }
        if (texto.toLowerCase() === 'ping') {
            await sock.sendMessage(from, { text: 'pong 🏓' });
            return;
        }

        // TODO LO DEMÁS SE LO PREGUNTA A GEMINI
        const respuesta = await preguntarIA(texto);
        await sock.sendMessage(from, { text: respuesta });
    });
}

startBot();
