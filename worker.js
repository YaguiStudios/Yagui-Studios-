import { DurableObject } from "cloudflare:workers";

const H = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"Content-Type, Authorization"};
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2,"0")).join("");
const azar = () => hex(crypto.getRandomValues(new Uint8Array(24)));
async function cifrar(clave, sal) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(clave), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({name:"PBKDF2", hash:"SHA-256", salt:new TextEncoder().encode(sal), iterations:100000}, k, 256));
}

export default {
  async fetch(req, env) {
    if (req.method !== "POST") return new Response(null, {headers:H});
    try {
      const datos = await req.json();
      const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
      const r = await env.DATOS.get(env.DATOS.idFromName("optica")).atender(datos, token);
      return Response.json(r, {headers:H});
    } catch (e) {
      return Response.json({error:"No se pudo completar. Inténtalo de nuevo."}, {status:500, headers:H});
    }
  }
};

export class Datos extends DurableObject {
  async bloqueado(id) {
    const f = await this.ctx.storage.get("f:" + id);
    return !!f && f.n >= 5 && Date.now() - f.t < 900000;
  }
  async fallo(id) {
    const f = await this.ctx.storage.get("f:" + id);
    const n = f && Date.now() - f.t < 900000 ? f.n + 1 : 1;
    await this.ctx.storage.put("f:" + id, {n, t:Date.now()});
  }
  async sesion(u) {
    const token = azar();
    await this.ctx.storage.put("t:" + token, {user:u.user, exp:Date.now() + 30*864e5});
    return {token, user:u.user, nombre:u.nombre, rol:u.rol};
  }

  async atender(d, token) {
    const db = this.ctx.storage;
    const user = String(d.user || "").trim().toLowerCase();
    const clave = String(d.clave || "");

    if (d.accion === "registro") {
      const nombre = String(d.nombre || "").trim().slice(0,40);
      if (!/^[a-z0-9_.]{3,20}$/.test(user)) return {error:"Usuario: 3 a 20 letras, números, punto o guion bajo."};
      if (!nombre || clave.length < 8 || clave.length > 100) return {error:"Escribe tu nombre y una contraseña de 8 caracteres o más."};
      if (await db.get("u:" + user)) return {error:"Ese usuario ya existe."};
      let rol = "cliente";
      if (d.codigo) {
        if (await this.bloqueado("codigo")) return {error:"Demasiados intentos. Espera 15 minutos."};
        if (!this.env.CODIGO_DUENO || d.codigo !== this.env.CODIGO_DUENO) { await this.fallo("codigo"); return {error:"Código de dueño incorrecto."}; }
        rol = "dueño";
      }
      const sal = azar();
      const u = {user, nombre, rol, sal, hash:await cifrar(clave, sal)};
      await db.put("u:" + user, u);
      return this.sesion(u);
    }

    if (d.accion === "entrar") {
      if (await this.bloqueado(user)) return {error:"Demasiados intentos. Espera 15 minutos."};
      const u = await db.get("u:" + user);
      if (!u || u.hash !== await cifrar(clave.slice(0,100), u.sal)) { await this.fallo(user); return {error:"Usuario o contraseña incorrectos."}; }
      await db.delete("f:" + user);
      return this.sesion(u);
    }

    const s = token ? await db.get("t:" + token) : null;
    const yo = s && s.exp > Date.now() ? await db.get("u:" + s.user) : null;
    if (d.accion === "salir") { if (token) await db.delete("t:" + token); return {ok:true}; }

    const jefazo = yo && (yo.rol === "dueño" || yo.rol === "admin");
    const hoy = new Date(Date.now() - 4*36e5).toISOString().slice(0,10);
    const citas = async () => [...(await db.list({prefix:"c:"})).values()];
    const pendientes = async () => (await citas()).filter(c => c.estado === "pendiente" && c.dia >= hoy).map(({clave, ...c}) => c);

    if (d.accion === "cita") {
      const c = {serv:String(d.serv), dia:String(d.dia), hora:String(d.hora), n:String(d.n || "").trim().slice(0,60), tel:String(d.tel || "").trim().slice(0,20)};
      if (!["Examen visual","Lentes de contacto","Ajuste o reparación"].includes(c.serv) || !/^\d{4}-\d\d-\d\d$/.test(c.dia) || c.dia < hoy || !["09:00","10:00","11:00","14:00","15:00","16:00"].includes(c.hora) || !c.n || c.tel.replace(/\D/g,"").length < 10) return {error:"Datos de la cita incompletos."};
      const todas = await citas(), vivas = todas.filter(x => x.dia >= hoy && (x.estado === "pendiente" || x.estado === "aprobada"));
      if (vivas.some(x => x.dia === c.dia && x.hora === c.hora)) return {error:"Esa hora ya está ocupada. Elige otra."};
      const num = x => x.replace(/\D/g,"");
      if (vivas.filter(x => num(x.tel) === num(c.tel)).length >= 3 || vivas.length >= 200) return {error:"Hay demasiadas citas activas. Comunícate con la óptica."};
      let id; do { id = String(crypto.getRandomValues(new Uint32Array(1))[0] % 900000 + 100000); } while (await db.get("c:" + id));
      const nueva = {...c, id, clave:azar(), estado:"pendiente"};
      await db.put("c:" + id, nueva);
      return nueva;
    }
    if (d.accion === "estado") {
      const r = [];
      for (const q of (Array.isArray(d.lista) ? d.lista : []).slice(0,20)) {
        const c = await db.get("c:" + q.id);
        if (c && c.clave === q.clave) r.push({id:c.id, estado:c.estado});
      }
      return {citas:r};
    }
    if (d.accion === "cancelar") {
      const c = await db.get("c:" + d.id);
      if (!c || c.clave !== d.clave) return {error:"No encontré esa cita."};
      c.estado = "cancelada"; await db.put("c:" + c.id, c);
      return {ok:true};
    }
    const decidir = async (id, si) => {
      const c = await db.get("c:" + id);
      if (!c || c.estado !== "pendiente") return {error:"El ticket " + id + " no está pendiente."};
      c.estado = si ? "aprobada" : "rechazada"; await db.put("c:" + id, c);
      return {ok:true, estado:c.estado};
    };
    if (d.accion === "pendientes" || d.accion === "decidir") {
      if (!jefazo) return {error:"Sin permiso."};
      return d.accion === "pendientes" ? {citas:await pendientes()} : decidir(String(d.id), d.aprobar === true);
    }

    const texto = String(d.texto || "").trim().slice(0,500);
    let info = (await db.get("info")) || [];
    const jefe = yo && (yo.rol === "dueño" || yo.rol === "admin");

    if (d.instruccion && !jefe) return {error:"Tu sesión no tiene permiso. Inicia sesión otra vez."};
    if (d.instruccion) {
      let m;
      if (/^ver citas$/i.test(texto)) { const l = await pendientes(); return {respuesta:l.length ? l.map(c => `Ticket ${c.id}: ${c.serv}, ${c.dia} ${c.hora}, ${c.n}, ${c.tel}`).join("\n") : "No hay citas pendientes."}; }
      if ((m = texto.match(/^(aprobar|rechazar) #?(\d{6})$/i))) { const r = await decidir(m[2], /^a/i.test(m[1])); return {respuesta:r.error || "Ticket " + m[2] + " " + r.estado + "."}; }
      if (/^ver memoria$/i.test(texto)) return {respuesta:info.length ? info.map((x,i) => (i+1) + ". " + x).join("\n") : "Todavía no he memorizado nada."};
      if ((m = texto.match(/^olvida (\d+)$/i))) {
        const [x] = info.splice(m[1] - 1, 1);
        if (!x) return {respuesta:"No existe ese número. Escribe: ver memoria"};
        await db.put("info", info);
        return {respuesta:"Olvidado: " + x};
      }
      if ((m = texto.match(/^(quitar )?admin @?([a-z0-9_.]+)$/i))) {
        if (yo.rol !== "dueño") return {respuesta:"Solo el dueño puede cambiar administradores."};
        const u = await db.get("u:" + m[2].toLowerCase());
        if (!u || u.rol === "dueño") return {respuesta:"No encontré una cuenta que pueda cambiar con ese usuario."};
        u.rol = m[1] ? "cliente" : "admin";
        await db.put("u:" + u.user, u);
        return {respuesta:"@" + u.user + " ahora es " + u.rol + "."};
      }
      const pregunta = /[?¿]|^(qu[eé]|cu[aá]l|cu[aá]ndo|cu[aá]nto|d[oó]nde|c[oó]mo|a qu[eé]|tienen|hay|hola|buen[oa]s|gracias)(\s|$)/i.test(texto);
      if (!pregunta) {
        if (info.length >= 60) return {respuesta:"Mi memoria está llena. Usa: olvida 1 (o el número que quieras)."};
        info.push(texto);
        await db.put("info", info);
        return {respuesta:"Anotado como dato " + info.length + ": " + texto};
      }
    }

    const r = await this.env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {messages:[
      {role:"system", content:"Eres Vico, asistente de Victor Lentes. Responde breve, en español. No diagnostiques. Sobre horarios, precios, dirección, redes sociales, pagos y ofertas usa solo los DATOS DE LA ÓPTICA; si el dato no está, di que la óptica todavía no lo ha publicado.\nDATOS DE LA ÓPTICA:\n" + (info.join("\n") || "(ninguno)")},
      {role:"user", content:texto}
    ]});
    return {respuesta:r.response};
  }
}
