const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const express = require('express');
const app = express();
app.get('/', (req,res) => res.send('Bot con IA activo'));
app.listen(process.env.PORT || 10000, () => console.log('Web activa'));

const GEMINI_KEY = process.env.GEMINI_API_KEY;

const catalogo = [
  { nombre: 'Llavero Personalizado', precio: '$80', foto: 'https://i.postimg.cc/xxxx/llavero.jpg', desc: 'Con nombre y foto, varios modelos' },
  { nombre: 'Llavero Acrílico', precio: '$60', foto: 'https://i.postimg.cc/xxxx/acrilico.jpg', desc: 'Diseño a elegir' }
];

async function preguntarIA(texto) {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${GEMINI_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: `Eres un asistente virtual formal de una tienda de llaveros. Habla de usted, educado, cordial, breve y profesional. Si te preguntan por llaveros, ofrece el catálogo. Si no sabes algo, dilo con cortesía. Pregunta del cliente: ${texto}` }] }] })
    });
    const data = await res.json();
    console.log('RESPUESTA IA:', JSON.stringify(data).slice(0,500));
    return data.candidates?.[0]?.content?.parts?.[0]?.text || 'Disculpe, ¿podría repetir su pregunta por favor?';
  } catch (e) {
    console.log('ERROR IA:', e);
    return 'Disculpe, en este momento presentamos una falla técnica. ¿Podría intentarlo nuevamente, por favor?';
  }
}

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('auth');
  const sock = makeWASocket({ auth: state, printQRInTerminal: false });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', (u) => {
    const { connection, qr } = u;
    if (qr) qrcode.generate(qr, { small: true });
    if (connection === 'open') console.log('¡Bot con IA conectado!');
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    const m = messages[0];
    if (!m.message || m.key.fromMe) return;
    const from = m.key.remoteJid;
    const texto = m.message.conversation || m.message.extendedTextMessage?.text || '';
    if (!texto) return;
    console.log('LLEGÓ:', texto);
    const t = texto.toLowerCase();

    if (t === 'catalogo' || t === 'catálogo' || t.includes('llavero') && t.includes('catalogo')) {
      await sock.sendMessage(from, { text: 'Con gusto le comparto nuestro catálogo de llaveros:' });
      for (let p of catalogo) {
        await sock.sendMessage(from, { image: { url: p.foto }, caption: `*${p.nombre}*\nPrecio: ${p.precio}\n${p.desc}\n\nPara pedir escriba: quiero ${p.nombre}` });
      }
      return;
    }

    if (t.startsWith('quiero')) {
      await sock.sendMessage(from, { text: `Excelente elección. Con gusto le ayudo con su pedido de ${texto}. ¿Me podría compartir su nombre y ciudad para continuar con su pedido, por favor?` });
      return;
    }

    const respuesta = await preguntarIA(texto);
    await sock.sendMessage(from, { text: respuesta });
  });
}
start();
