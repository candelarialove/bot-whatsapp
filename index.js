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
app.get('/webhook', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === VERIFY_TOKEN) {
    return res.status(200).send(req.query['hub.challenge']);
  }
  return res.sendStatus(403);
});
async function preguntarIA(texto) {
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${GEMINI_KEY}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: `Eres un bot de WhatsApp chido, mexicano, responde corto. Pregunta: ${texto}` }] }] })
    });
    const d = await r.json();
    return d.candidates?.[0]?.content?.parts?.[0]?.text || 'No te entendí wey';
  } catch(e){ return 'Se me fue la señal, inténtalo de nuevo'; }
}
async function enviarMensaje(to, text) {
  await fetch(`https://graph.facebook.com/v21.0/${PHONE_ID}/messages`, {
    method: 'POST', headers: { 'Authorization': `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: to, type: 'text', text: { body: text } })
  });
}
async function enviarImagen(to, imageUrl, caption) {
  await fetch(`https://graph.facebook.com/v21.0/${PHONE_ID}/messages`, {
    method: 'POST', headers: { 'Authorization': `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: to, type: 'image', image: { link: imageUrl, caption: caption } })
  });
}
app.post('/webhook', async (req, res) => {
  try {
    const msg = req.body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    if (!msg || msg.type !== 'text') return res.sendStatus(200);
    const from = msg.from; const texto = msg.text.body; const t = texto.toLowerCase().trim();
    if (t === 'catalogo' || t === 'catálogo') {
      const { data } = await supabase.from('productos').select('*');
      await enviarMensaje(from, 'Con gusto le comparto nuestro catálogo de llaveros:');
      for (let p of (data || [])) { await enviarImagen(from, p.foto, `*${p.nombre}*\nPrecio: $${p.precio}\n${p.descripcion}\nStock: ${p.stock}\n\nPara pedir escriba: quiero ${p.nombre}`); }
      return res.sendStatus(200);
    }
    if (t.startsWith('quiero')) {
      await supabase.from('clientes').upsert({ telefono: from }, { onConflict: 'telefono' });
      await supabase.from('pedidos').insert({ telefono: from, producto: texto, mensaje: texto });
      await enviarMensaje(from, `Excelente elección. Ya registré su pedido de ${texto}. ¿Me podría compartir su nombre y ciudad para continuar, por favor?`);
      return res.sendStatus(200);
    }
    const respuesta = await preguntarIA(texto);
    await enviarMensaje(from, respuesta);
    res.sendStatus(200);
  } catch(e){ res.sendStatus(200); }
});
app.get('/', (req,res)=>res.send('Bot oficial activo'));
app.listen(process.env.PORT || 10000, ()=>console.log('Server en '+(process.env.PORT || 10000)));
