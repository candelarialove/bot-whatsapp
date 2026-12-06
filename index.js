global.WebSocket = require('ws');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(express.json());

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
const TOKEN = process.env.WHATSAPP_TOKEN;
const PHONE_ID = process.env.WHATSAPP_PHONE_NUMBER_ID;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || process.env.WHATSAPP_VERIFY_TOKEN;
const GEMINI_KEY = process.env.GEMINI_API_KEY;

console.log(
  'ENV check - TOKEN existe?', !!TOKEN,
  'PHONE_ID:', PHONE_ID,
  'VERIFY:', !!VERIFY_TOKEN,
  'GEMINI:', !!GEMINI_KEY
);

function normalizarTelefonoMX(num) {
  if (!num) return num;
  return num.startsWith('521') && num.length === 13 ? '52' + num.slice(3) : num;
}

app.get('/webhook', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === VERIFY_TOKEN) {
    return res.status(200).send(req.query['hub.challenge']);
  }
  return res.sendStatus(403);
});

async function preguntarIA(texto) {
  try {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${GEMINI_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: `Eres un bot de WhatsApp chido, mexicano, responde corto. Pregunta: ${texto}` }
              ]
            }
          ]
        })
      }
    );
    const d = await r.json();
    console.log('Gemini respuesta:', JSON.stringify(d).slice(0, 500));
    return d.candidates?.[0]?.content?.parts?.[0]?.text || 'No te entendí wey';
  } catch (e) {
    console.log('Error Gemini:', e);
    return 'Se me fue la señal, inténtalo de nuevo';
  }
}

async function enviarMensaje(to, text) {
  const destino = normalizarTelefonoMX(to);
  console.log('Intentando enviar a', destino, 'con PHONE_ID', PHONE_ID);
  const r = await fetch(`https://graph.facebook.com/v21.0/${PHONE_ID}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: destino,
      type: 'text',
      text: { body: text }
    })
  });
  const d = await r.json();
  console.log('Respuesta Meta al enviar:', JSON.stringify(d));
}

async function enviarImagen(to, imageUrl, caption) {
  const destino = normalizarTelefonoMX(to);
  const r = await fetch(`https://graph.facebook.com/v21.0/${PHONE_ID}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: destino,
      type: 'image',
      image: { link: imageUrl, caption }
    })
  });
  const d = await r.json();
  console.log('Respuesta Meta imagen:', JSON.stringify(d));
}

async function procesarEvento(body) {
  const msg = body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
  if (!msg || msg.type !== 'text') return;

  const from = msg.from;
  const texto = msg.text.body;
  const t = texto.toLowerCase().trim();
  console.log('De:', from, 'Texto:', texto);

  if (t === 'catalogo' || t === 'catálogo') {
    const { data, error } = await supabase.from('productos').select('*');
    console.log('Productos:', data, 'Error supabase:', error);
    await enviarMensaje(from, 'Con gusto le comparto nuestro catálogo de llaveros:');
    for (const p of data || []) {
      await enviarImagen(
        from,
        p.foto,
        `*${p.nombre}*\nPrecio: $${p.precio}\n${p.descripcion}\nStock: ${p.stock}\n\nPara pedir escriba: quiero ${p.nombre}`
      );
    }
    return;
  }

  if (t.startsWith('quiero')) {
    await supabase.from('clientes').upsert({ telefono: from }, { onConflict: 'telefono' });
    await supabase.from('pedidos').insert({ telefono: from, producto: texto, mensaje: texto });
    await enviarMensaje(
      from,
      `Excelente elección. Ya registré su pedido de ${texto}. ¿Me podría compartir su nombre y ciudad para continuar, por favor?`
    );
    return;
  }

  const respuesta = await preguntarIA(texto);
  await enviarMensaje(from, respuesta);
}

app.post('/webhook', (req, res) => {
  console.log('LLEGÓ MENSAJE:', JSON.stringify(req.body).slice(0, 1000));
  res.sendStatus(200);

  procesarEvento(req.body).catch((e) => {
    console.log('ERROR EN PROCESAR EVENTO:', e);
  });
});

app.get('/', (req, res) => res.send('Bot oficial activo'));
app.listen(process.env.PORT || 10000, () => console.log('Server en ' + (process.env.PORT || 10000)));
