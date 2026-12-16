// Función de Vercel. La clave vive en las variables de entorno, nunca en la página.
const hits = new Map();

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).end();
  try {
    // Solo usuarios con sesión iniciada en tu Firebase
    const u = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + process.env.FIREBASE_API_KEY, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ idToken: String(req.headers.authorization || "").replace("Bearer ", "") })
    });
    if (!u.ok) return res.status(401).end();
    const id = (await u.json()).users[0].localId;

    // Freno básico: 15 mensajes por minuto por persona
    const now = Date.now(), list = (hits.get(id) || []).filter(t => now - t < 60000);
    if (list.length >= 15) return res.status(429).end();
    hits.set(id, [...list, now]);

    const { mensaje, contexto } = req.body || {};
    if (!mensaje || JSON.stringify(req.body).length > 6000) return res.status(400).end();

    const system = `Eres Vico, el asistente de citas de Óptica Víctor Lentes. Hablas español dominicano claro, amable y breve.
Entiendes faltas de ortografía, jerga y frases desordenadas.
Usa solo los datos del contexto: no inventes precios, horarios, dirección ni servicios. No diagnostiques; ante síntomas graves en los ojos, manda a emergencias.
No preguntes el siguiente dato de la cita ni digas que quedó confirmada: la aplicación lo hace.
Responde SOLO con un JSON: {"respuesta":"texto corto o vacío","servicio":"nombre exacto de la lista o vacío","montura":"nombre exacto, 'ninguna' o vacío","fecha":"AAAA-MM-DD o vacío","hora":"HH:MM en 24 h o vacío","motivo":"o vacío","cambiar":["servicio"|"montura"|"fecha"|"hora"]}
Llena solo lo que el cliente haya dicho.
Contexto: ${JSON.stringify(contexto)}`;

    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: String(mensaje).slice(0, 300) }] }],
        generationConfig: { responseMimeType: "application/json" }
      })
    });
    if (!r.ok) { console.error(await r.text()); return res.status(502).end(); }
    const text = (await r.json()).candidates[0].content.parts.map(p => p.text || "").join("");
    res.status(200).json(JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)));
  } catch (e) {
    console.error(e);
    res.status(500).end();
  }
};
