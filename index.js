const http = require('http');
http.createServer((req, res) => { res.end('Bot activo'); }).listen(process.env.PORT || 3000);
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

const client = new Client({
    authStrategy: new LocalAuth(),
    puppeteer: {
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
    }
});

client.on('qr', (qr) => {
    console.log('ESCANEA ESTE QR:');
    qrcode.generate(qr, { small: true });
});

client.on('ready', () => {
    console.log('¡Ya está conectado el bot en la nube!');
});

client.on('message', async (msg) => {
    if (msg.body.toLowerCase() === 'hola') {
        msg.reply('Hola wey, soy tu bot, ya jalo 🤖 ¿en qué te ayudo?');
    }
    if (msg.body.toLowerCase() === 'ping') {
        msg.reply('pong 🏓');
    }
});

client.initialize();
