const express = require('express');
const axios = require('axios');
const app = express();
app.use(express.json());

const TOKEN = process.env.WHATSAPP_TOKEN;
const PHONE_ID = process.env.PHONE_ID;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN;
const GEMINI_KEY = process.env.GEMINI_API_KEY;

console.log('ENV check - TOKEN existe?', !!TOKEN, 'PHONE_ID:', PHONE_ID, 'VERIFY:', !!VERIFY_TOKEN, 'GEMINI:', !!GEMINI_KEY);

// 1. Verificación del webhook
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    console.log('WEBHOOK VERIFICADO');
    res.status(200).send(challenge);
  } else {
    res.sendStatus(403);
  }
});

// 2. Recibir mensajes
app.post('/webhook', async (req, res) => {
  console.log('LLEGÓ MENSAJE:', JSON.stringify(req.body));

  try {
    const entry = req.body.entry?.[0]?.changes?.[0]?.value;
    const msg = entry?.messages?.[0];

    if (msg && msg.type === 'text') {
      const from = msg.from;
      const texto = msg.text.body;
      console.log('De:', from, 'Texto:', texto);

      // --- LÍNEA CORREGIDA: modelo nuevo ---
      const geminiRes = await axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_KEY}`,
        {
          contents: [{ parts: [{ text: `Eres un asistente de WhatsApp útil y amigable. Responde corto. Usuario dice: ${texto}` }] }]
        }
      );

      const respuesta = geminiRes.data.candidates?.[0]?.content?.parts?.[0]?.text || 'No te entendí, ¿me repites?';
      console.log('Gemini respuesta:', respuesta);

      console.log('Intentando enviar a', from, 'con PHONE_ID', PHONE_ID);
      const send = await axios.post(
        `https://graph.facebook.com/v21.0/${PHONE_ID}/messages`,
        {
          messaging_product: 'whatsapp',
          to: from,
          type: 'text',
          text: { body: respuesta }
        },
        { headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' } }
      );
      console.log('Respuesta Meta al enviar:', JSON.stringify(send.data));
    }
  } catch (e) {
    console.log('ERROR:', e.response?.data || e.message);
  }

  res.sendStatus(200);
});

app.get('/', (req, res) => res.send('Bot activo'));

const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log('Server en', PORT));
