export default {
  async fetch(req, env) {
    const h = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"Content-Type"};
    if (req.method !== "POST") return new Response(null, {headers:h});
    const {texto} = await req.json();
    const r = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {messages:[
      {role:"system", content:"Eres Vico, asistente de Victor Lentes. Responde breve, en español. No diagnostiques ni inventes precios."},
      {role:"user", content:String(texto).slice(0,500)}
    ]});
    return Response.json({respuesta:r.response}, {headers:h});
  }
};
