const http = require('http');
http.createServer((req, res) => { res.end('Bot activo'); }).listen(process.env.PORT || 3000);
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

const client = new Client({
    authStrategy: new LocalAuth(),
    puppeteer: {
        headless: true,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--single-process',
            '--no-zygote',
            '--disable-extensions',
            '--disable-background-networking',
            '--disable-sync',
            '--disable-translate',
            '--metrics-recording-only',
            '--mute-audio',
            '--no-first-run',
            '--safebrowsing-disable-auto-update'
        ]
    }
});

client.on('qr', (qr) => {
    console.log('ESCANEA ESTE QR:');
    qrcode.generate(qr, { small: true });
});

client.on('ready', () => {
    console.log('¡Ya está conectado el bot en la nube!');
});

client.on('disconnected', (reason) => {
    console.log('Se desconectó:', reason);
});

client.on('message', async (msg) => {
    console.log('LLEGÓ MENSAJE:', msg.body, 'DE:', msg.from);
    try {
        const texto = (msg.body || '').toLowerCase().trim();
        if (texto === 'hola') {
            await msg.reply('Hola wey, soy tu bot, ya jalo 🤖 ¿en qué te ayudo?');
        }
        if (texto === 'ping') {
            await msg.reply('pong 🏓');
        }
    } catch (e) {
        console.log('Error en mensaje:', e.message);
    }
});

client.initialize();
