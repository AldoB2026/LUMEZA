/* Lumeza · punto de venta (piloto) — app de caja, dueños y administración.
   Habla solo con funciones pos_* de Supabase. */
'use strict';

// ====== Configuración (se llena al instalar) ======
const CFG = {
  url: 'https://sdhmsrhnuxnhsuchozim.supabase.co',
  key: 'sb_publishable_8T08zsa9bztEYcL3eqojsg_2PK8fcfs',
};

// ====== Utilidades ======
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mxn = (n) => {
  const v = Number(n || 0);
  return (v < 0 ? '−' : '') + '$' + Math.abs(v).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const mxnSigno = (n) => (Number(n) > 0 ? '+' : '') + mxn(n);
// Precio de compra en la lista de Productos: vacío si no está capturado, en rojo si se vende en lo mismo o menos.
const celdaCompra = (p) => { const c = Number(p.costo); if (!(c > 0)) return '<span class="small muted">Sin capturar</span>'; return c >= Number(p.precio) ? `<span style="color:var(--red);font-weight:700">${mxn(c)}</span>` : mxn(c); };
// Utilidad por pieza (venta menos compra) y su porcentaje sobre la venta; vacía si no hay precio de compra.
const celdaUtilidad = (p) => { const c = Number(p.costo), v = Number(p.precio); if (!(c > 0)) return '<span class="small muted">—</span>'; const u = Math.round((v - c) * 100) / 100, pct = v > 0 ? Math.round((u / v) * 100) : 0; return `<span style="${u <= 0 ? 'color:var(--red);font-weight:700' : ''}">${mxn(u)}</span><br><span class="small muted">${pct}%</span>`; };
const hora = (t) => (t ? new Date(t).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' }) : '');
const fechaHora = (t) => (t ? new Date(t).toLocaleString('es-MX', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = (Math.random() * 16) | 0; return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
}));
const store = {
  get(k, d = null) { try { const v = localStorage.getItem('pos.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('pos.' + k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem('pos.' + k); } catch {} },
};
const DENOMS = [
  { v: '1000', l: '$1,000', b: true }, { v: '500', l: '$500', b: true }, { v: '200', l: '$200', b: true },
  { v: '100', l: '$100', b: true }, { v: '50', l: '$50', b: true }, { v: '20', l: '$20', b: true },
  { v: '10', l: '$10' }, { v: '5', l: '$5' }, { v: '2', l: '$2' }, { v: '1', l: '$1' }, { v: '0.5', l: '$0.50' },
];

class ApiError extends Error {
  constructor(raw) {
    const [code, msg] = String(raw || '').includes('|') ? String(raw).split('|') : ['ERROR', raw || 'Error desconocido'];
    super(msg); this.code = code;
  }
}
class SinRed extends Error {}

async function api(fn, args = {}, reintento = false) {
  let res;
  try {
    res = await fetch(`${CFG.url}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      // Las claves nuevas de Supabase (sb_publishable_…) van solo en "apikey"; las antiguas (JWT) también en Authorization
      headers: CFG.key.startsWith('sb_') ? { apikey: CFG.key, 'Content-Type': 'application/json' }
        : { apikey: CFG.key, Authorization: `Bearer ${CFG.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
  } catch (e) {
    setOnline(false); throw new SinRed('Sin conexión a internet');
  }
  setOnline(true);
  const txt = await res.text();
  const data = txt ? JSON.parse(txt) : null;
  if (!res.ok) {
    const err = new ApiError(data && (data.message || data.error) || res.statusText);
    if (err.code === 'SESION_INVALIDA') { salir(true); }
    if (err.code === 'UBICACION' && !reintento && S.sesion) {
      const ok = await verificarUbicacion();
      if (ok) return api(fn, args, true);
      err.silencioso = true;
    }
    throw err;
  }
  if (data && typeof data === 'object' && !Array.isArray(data) && typeof data.error === 'string') throw new ApiError(data.error);
  return data;
}


// ====== Ubicación (empleados solo dentro del negocio) ======
function leerGps() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve({ error: 'Este equipo no tiene ubicación.' });
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, precision: p.coords.accuracy }),
      (e) => resolve({ error: e.code === 1 ? 'Diste "no permitir". Activa el permiso de ubicación para este sitio en los ajustes del navegador.' : 'No se pudo obtener la ubicación. Revisa que el GPS esté encendido.' }),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  });
}
let verificando = null;
function verificarUbicacion() {
  if (verificando) return verificando;
  verificando = (async () => {
    const g = await leerGps();
    try {
      const r = await api('pos_ubicacion', { p_token: S.sesion.token, p_lat: g.lat ?? null, p_lng: g.lng ?? null, p_precision: g.precision ?? null }, true);
      S.requiereUbic = r.requiere;
      S.ubicBloqueo = r.ok ? null : { mensaje: g.error || r.mensaje, distancia: r.distancia, motivo: r.motivo };
    } catch (e) { if (e instanceof SinRed) return false; S.ubicBloqueo = { mensaje: e.message }; }
    render();
    return !S.ubicBloqueo;
  })();
  verificando.finally(() => { verificando = null; });
  return verificando;
}
function vistaFuera() {
  const b = S.ubicBloqueo; const u = S.sesion.usuario;
  const d = b.distancia != null ? (b.distancia >= 1000 ? (b.distancia / 1000).toFixed(1) + ' km' : Math.round(b.distancia) + ' m') : '';
  return `<div class="tfs" style="background:var(--coral)"><div class="tfs-in">
    <div style="margin:0 auto;width:84px;height:84px;border-radius:26px;background:rgba(255,255,255,.55);display:grid;place-items:center"><svg viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg></div>
    <div class="tfs-saludo">${esc(u.nombre.split(' ')[0])}</div>
    <div class="tfs-prod" style="font-size:clamp(30px,8vw,52px)">${b.motivo === 'fuera' ? 'Estás fuera del Modelorama' : 'Necesitamos tu ubicación'}</div>
    <p class="tfs-sub">${b.motivo === 'fuera' ? `${d ? `Estás a ${d}. ` : ''}La app de empleado solo funciona dentro del negocio.` : esc(b.mensaje || '')}</p>
    <button class="btn dark big block" data-act="ubic-reintentar" style="white-space:normal;line-height:1.2">Ya llegué, revisar otra vez</button>
    <button class="tfs-luego" data-act="salir">Salir</button>
  </div></div>`;
}

// ====== Estado ======
const S = {
  llave: store.get('llave'),
  sesion: store.get('sesion'),       // {token, usuario, negocio}
  vista: 'caja',
  estado: null,                       // pos_estado
  productos: store.get('productos', []),
  promos: store.get('promos', []),      // promociones por grupo activas (cubetas)
  ticket: [],                          // [{tipo, producto_id, nombre, precio, cantidad} | {tipo:'descuento', solicitud_id, monto, motivo}]
  precioEsp: null,                     // cliente con precio mayorista elegido en la caja {id, nombre, pct}
  fiel: null,                          // cliente frecuente del ticket {telefono, nombre, sellos, meta, premio, premios, minimo}
  filtro: '', categoria: '__rapidos',
  online: true,
  tablero: null, admin: null, adminTab: 'usuarios',
  ex: { q: '', filtro: 'todos', cat: '' },   // Administración › Existencias
  ultimaAccion: Date.now(),
};

function setOnline(v) {
  if (S.online !== v) { S.online = v; const d = $('#net'); if (d) render(); }
}

// ====== Avisos y modales ======
let toastT;
function toast(msg, err = false) {
  const el = $('#toast');
  el.innerHTML = `<div class="toast ${err ? 'err' : ''}" role="status">${esc(msg)}</div>`;
  clearTimeout(toastT); toastT = setTimeout(() => (el.innerHTML = ''), err ? 5000 : 2600);
}
function showErr(e) { if (e && e.silencioso) return; toast(e instanceof SinRed ? 'Sin conexión. Revisa el internet.' : e.message, true); }
function modal(html) { $('#modal').innerHTML = html ? `<div class="overlay"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>` : ''; }
function cerrarModal() { modal(''); }

// PIN en modal: devuelve el PIN o null
function pedirPin(titulo, detalle = '') {
  return new Promise((resolve) => {
    let pin = '';
    const pintar = () => {
      modal(`<h2>${esc(titulo)}</h2>${detalle ? `<p class="muted" style="margin:0">${detalle}</p>` : ''}
        <div class="pindots">${[0, 1, 2, 3, 4, 5].slice(0, Math.max(4, pin.length)).map((i) => `<i class="${i < pin.length ? 'f' : ''}"></i>`).join('')}</div>
        <div class="pinpad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => `<button data-pin="${d}">${d}</button>`).join('')}
          <button class="k2" data-pin="x">Cancelar</button><button data-pin="0">0</button><button class="k2" data-pin="b">Borrar</button></div>
        <button class="btn primary big block" data-pin="ok" ${pin.length < 4 ? 'disabled' : ''}>Confirmar</button>`);
    };
    const onKey = (ev) => {
      const k = /^[0-9]$/.test(ev.key) ? ev.key : { Backspace: 'b', Enter: 'ok', Escape: 'x' }[ev.key];
      if (!k) return;
      ev.preventDefault(); ev.stopPropagation(); tecla(k);
    };
    const tecla = (k) => {
      if (k === 'x') return fin(null);
      if (k === 'ok') return pin.length >= 4 ? fin(pin) : null;
      if (k === 'b') pin = pin.slice(0, -1); else if (pin.length < 6) pin += k;
      pintar();
    };
    const onClick = (ev) => { const b = ev.target.closest('[data-pin]'); if (b) tecla(b.dataset.pin); };
    const fin = (v) => { document.removeEventListener('keydown', onKey, true); $('#modal').removeEventListener('click', onClick); cerrarModal(); resolve(v); };
    document.addEventListener('keydown', onKey, true);
    $('#modal').addEventListener('click', onClick);
    pintar();
  });
}

function pedirTexto(titulo, etiqueta, { monto = false, detalle = '' } = {}) {
  return new Promise((resolve) => {
    modal(`<h2>${esc(titulo)}</h2>${detalle ? `<p class="muted" style="margin:0">${detalle}</p>` : ''}
      ${monto ? `<label class="field">Monto<input id="m-monto" type="number" min="0" step="0.5" inputmode="decimal"></label>` : ''}
      <label class="field">${esc(etiqueta)}<input id="m-texto" type="text" maxlength="200"></label>
      <div class="row"><button class="btn" id="m-no">Cancelar</button><button class="btn primary" id="m-si" style="flex-grow:1">Enviar</button></div>`);
    const f = monto ? $('#m-monto') : $('#m-texto'); f.focus();
    $('#m-no').onclick = () => { cerrarModal(); resolve(null); };
    $('#m-si').onclick = () => {
      const t = $('#m-texto').value.trim(); const m = monto ? Number($('#m-monto').value) : null;
      if (!t || (monto && !(m > 0))) return toast(monto ? 'Escribe el monto y el motivo.' : 'Escribe el motivo.', true);
      cerrarModal(); resolve({ texto: t, monto: m });
    };
  });
}

// ====== Conteo de dinero por denominación ======
function htmlConteo(id) {
  const fila = (d) => `<tr><th scope="row">${d.l}</th><td><input class="n" type="number" min="0" step="1" inputmode="numeric" value="0" data-den="${d.v}" aria-label="Piezas de ${d.l}"></td><td class="r" data-sub="${d.v}">$0</td></tr>`;
  return `<div id="${id}" class="row" style="align-items:flex-start;gap:0">
    <div style="flex:1 1 260px;min-width:0"><table class="t"><thead><tr><th scope="col" style="width:40%">Billete</th><th scope="col" style="width:30%">Piezas</th><th scope="col" class="r" style="width:30%">Subtotal</th></tr></thead>
    <tbody>${DENOMS.filter((d) => d.b).map(fila).join('')}</tbody></table></div>
    <div style="flex:1 1 260px;min-width:0"><table class="t"><thead><tr><th scope="col" style="width:40%">Moneda</th><th scope="col" style="width:30%">Piezas</th><th scope="col" class="r" style="width:30%">Subtotal</th></tr></thead>
    <tbody>${DENOMS.filter((d) => !d.b).map(fila).join('')}</tbody></table></div></div>`;
}
function leerConteo(id) {
  const out = {}; let total = 0;
  document.querySelectorAll(`#${id} [data-den]`).forEach((i) => {
    const n = Math.max(0, Math.floor(Number(i.value) || 0));
    out[i.dataset.den] = n; total += n * Number(i.dataset.den);
    const s = document.querySelector(`#${id} [data-sub="${i.dataset.den}"]`); if (s) s.textContent = mxn(n * Number(i.dataset.den));
  });
  return { conteo: out, total: Math.round(total * 100) / 100 };
}

// ====== Arranque / sesión ======
function leerLlaveDeUrl() {
  const h = new URLSearchParams(location.hash.slice(1));
  const k = h.get('llave');
  if (k) { store.set('llave', k); S.llave = k; history.replaceState(null, '', location.pathname); toast('Dispositivo autorizado'); }
}

function salir(silencioso = false) {
  const tok = S.sesion && S.sesion.token;
  G.tarea = null; G.visible = false; S.ubicBloqueo = null; S.requiereUbic = false; pintarTarea();
  S.sesion = null; S.estado = null; S.ticket = []; S.precioEsp = null; S.tablero = null; S.admin = null; store.del('sesion');
  if (tok && !silencioso) api('pos_logout', { p_token: tok }).catch(() => {});
  cerrarModal(); render();
}

async function entrar(pin) {
  try {
    const r = await api('pos_login', { p_llave: S.llave, p_pin: pin });
    S.sesion = r; store.set('sesion', r); store.set('negocio_nombre', r.negocio.nombre); S.ultimaAccion = Date.now();
    // En el celular, los dueños entran directo al tablero; en la computadora, a la caja
    S.vista = r.usuario.es_cajero && !(r.usuario.es_dueno && esCel()) ? 'caja' : 'tablero';
    await refrescar(true);
    buscarTarea(true);
    // Un dueño que entra mientras otra persona tiene el turno va directo al tablero
    const t = S.estado && S.estado.turno;
    if (r.usuario.es_dueno && t && !t.es_mio && t.estado === 'abierto') { S.vista = 'tablero'; render(); }
  } catch (e) {
    if (e.code === 'DISPOSITIVO_INVALIDO') { store.del('llave'); S.llave = null; }
    S.pinError = true; showErr(e); render(); setTimeout(() => { S.pinError = false; }, 500);
  }
}

async function refrescar(conProductos = false) {
  if (!S.sesion) return render();
  try {
    S.estado = await api('pos_estado', { p_token: S.sesion.token });
    if (conProductos || !S.productos.length) {
      S.productos = await api('pos_productos', { p_token: S.sesion.token }); store.set('productos', S.productos);
      try { S.promos = await api('pos_promos', { p_token: S.sesion.token }); store.set('promos', S.promos); } catch {}
    }
  } catch (e) { if (!(e instanceof SinRed)) showErr(e); }
  render();
}

// ====== Cola sin internet (ventas) ======
const cola = {
  items: () => store.get('cola', []),
  agregar(v) { const c = this.items(); c.push(v); store.set('cola', c); },
  async enviar() {
    if (!S.sesion) return;
    let c = this.items(); if (!c.length) return;
    const quedan = [];
    for (const v of c) {
      try { await api('pos_registrar_venta', { ...v, p_token: S.sesion.token }); }
      catch (e) {
        if (e instanceof SinRed) { quedan.push(v); continue; }
        // error de negocio: se guarda para revisión, no se pierde
        const rech = store.get('rechazadas', []); rech.push({ ...v, error: e.message }); store.set('rechazadas', rech);
        toast('Una venta guardada sin internet no se pudo registrar: ' + e.message, true);
      }
    }
    store.set('cola', quedan); render();
  },
};
setInterval(() => cola.enviar(), 15000);
window.addEventListener('online', () => cola.enviar());

// ====== Bloqueo por inactividad ======
['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, () => (S.ultimaAccion = Date.now()), true));
setInterval(() => {
  if (!S.sesion || !S.sesion.usuario.es_cajero || S.vista !== 'caja') return;
  const min = Number(S.sesion.negocio?.config?.minutos_bloqueo || 5);
  if (Date.now() - S.ultimaAccion > min * 60000 && !S.ticket.length) { salir(); toast('Caja bloqueada por inactividad'); }
}, 20000);

// Refresco periódico
setInterval(() => {
  if (!S.sesion) return;
  if (S.vista === 'tablero') { cargarTablero(); cargarMetas(true); } else if (S.vista === 'metas' && !$('#modal').innerHTML) cargarMetas(true); else if (S.vista === 'caja' && !$('#modal').innerHTML) refrescar();
  else if (S.vista === 'inventario') conteoLigero();
  else if (S.vista === 'tareas' && !$('#modal').innerHTML) cargarTareas();
}, 10000);

// ====== Vistas ======
// ====== Iconos (trazo, heredan el color del texto) ======
const IC = {
  scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 8v8M10.5 8v8M14 8v8M17 8v8"/>',
  envase: '<path d="M10 2h4M10.5 2v4.5L8 10v10a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2V10l-2.5-3.5V2"/><path d="M8 14h8"/>',
  retiro: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 10v4M18 10v4"/>',
  cajon: '<path d="M3 9h18v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 9l2-5h14l2 5"/><path d="M9 14h6"/>',
  recibo: '<path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  swap: '<path d="M7 4L3 8l4 4"/><path d="M3 8h14"/><path d="M17 20l4-4-4-4"/><path d="M21 16H7"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  cash: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/>',
  caja: '<path d="M3 10l2-6h14l2 6"/><path d="M4 10v10h16V10"/><path d="M9 20v-6h6v6"/>',
  grafica: '<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>',
  ajustes: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  reloj: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  caja2: '<path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
};
const ico = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${IC[n] || ''}</svg>`;
const iniciales = (n) => String(n || '?').trim().split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase();
function navMovil() {
  const u = S.sesion && S.sesion.usuario; if (!u) return '';
  const it = [];
  if (u.es_cajero) it.push(['caja', 'Caja', 'caja']);
  it.push(['inventario', 'Inventario', 'caja2'], ['tareas', 'Tareas', 'check']);
  if (u.es_dueno) it.push(['tablero', 'Tablero', 'grafica'], ['admin', 'Administrar', 'ajustes']);
  if (it.length < 2) return '';
  return `<nav class="nav-movil" aria-label="Secciones">${it.map(([v, l, i]) => `<button class="${S.vista === v ? 'on' : ''}" data-vista="${v}">${ico(i)}${l}</button>`).join('')}</nav>`;
}

function render() {
  const app = $('#app');
  if (!CFG.url.startsWith('http')) { app.innerHTML = `<div class="center"><div class="card pad" style="max-width:460px"><h1>Falta configurar</h1><p class="muted">Este archivo todavía no tiene la conexión a la base de datos.</p></div></div>`; return; }
  document.body.classList.remove('con-nav');
  setTimeout(pintarTarea, 0);
  if (!S.llave) return (app.innerHTML = vistaSinLlave());
  if (!S.sesion) return (app.innerHTML = vistaLogin());
  if (S.ubicBloqueo) return (app.innerHTML = vistaFuera());
  let html;
  if (S.vista === 'tablero') html = vistaTablero();
  else if (S.vista === 'metas') html = vistaMetas();
  else if (S.vista === 'admin') html = vistaAdmin();
  else if (S.vista === 'cambio') html = vistaCambio();
  else if (S.vista === 'inventario') html = vistaInventario();
  else if (S.vista === 'entrada') html = vistaEntrada();
  else if (S.vista === 'tareas') html = vistaTareas();
  else html = vistaCaja();
  const nav = S.vista === 'cambio' ? '' : navMovil();
  document.body.classList.toggle('con-nav', !!nav);
  // Lo que se lleva capturado en un conteo de dinero (abrir o entregar turno) no se borra cuando la pantalla se actualiza sola
  const guardado = {};
  document.querySelectorAll('#app [id^="c-"] [data-den]').forEach((i) => { const id = i.closest('[id^="c-"]').id; (guardado[id] = guardado[id] || {})[i.dataset.den] = i.value; });
  const ae = document.activeElement; const foco = ae && ae.matches && ae.matches('#app [data-den]') ? { id: ae.closest('[id^="c-"]').id, den: ae.dataset.den } : null;
  app.innerHTML = html + nav;
  for (const [id, vals] of Object.entries(guardado)) {
    const box = document.getElementById(id); if (!box) continue;
    box.querySelectorAll('[data-den]').forEach((i) => { if (vals[i.dataset.den] != null) i.value = vals[i.dataset.den]; });
    const t = $('#tot-' + id); if (t) t.textContent = mxn(leerConteo(id).total);
  }
  if (foco) { const i = document.querySelector(`#${foco.id} [data-den="${foco.den}"]`); if (i) i.focus({ preventScroll: true }); }
  const s = $('#buscar'); if (s && !$('#modal').innerHTML && window.innerWidth > 900) s.focus({ preventScroll: true });
}

function vistaSinLlave() {
  return `<div class="center"><div class="card pad stack" style="max-width:480px;width:100%">
    <h1>Dispositivo no autorizado</h1>
    <p class="muted" style="margin:0">Para usar el punto de venta en este dispositivo, un dueño debe crear un enlace de acceso en <b>Administración › Dispositivos</b> y abrirlo aquí.</p>
    <label class="field">O pega aquí el enlace o la llave<input id="llave-in" type="text" autocomplete="off"></label>
    <button class="btn primary big" data-act="guardar-llave">Autorizar este dispositivo</button></div></div>`;
}

let pinLogin = '';
function vistaLogin() {
  const nombre = (S.estado && S.estado.negocio?.nombre) || store.get('negocio_nombre', '');
  return `<div class="center"><div class="entrada-card">
    <img class="logo-entrada" src="logo.png" alt="Lumeza, punto de venta" width="230" height="90">
    <div class="franja" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
    ${nombre ? `<p style="margin:6px 0 0;font-weight:800;font-size:17px">${esc(nombre)}</p>` : ''}
    <p class="muted" style="margin:0;font-weight:600">Escribe tu PIN</p>
    <div class="pindots ${S.pinError ? 'error' : ''}">${[0, 1, 2, 3, 4, 5].slice(0, Math.max(4, pinLogin.length)).map((i) => `<i class="${i < pinLogin.length ? 'f' : ''}"></i>`).join('')}</div>
    <div class="pinpad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => `<button data-lpin="${d}">${d}</button>`).join('')}
      <button class="k2" data-lpin="b">Borrar</button><button data-lpin="0">0</button><button class="k2" data-lpin="ok" ${pinLogin.length < 4 ? 'disabled' : ''}>Entrar</button></div>
    <p class="small muted" style="margin:4px 0 0;display:flex;align-items:center;justify-content:center;gap:7px;font-weight:700"><span class="dot ${S.online ? '' : 'off'}" id="net"></span>${S.online ? 'En línea' : 'Sin conexión'}</p>
  </div></div>`;
}

function barraSuperior(extra = '') {
  const u = S.sesion.usuario; const t = S.estado && S.estado.turno; const pend = cola.items().length;
  const tabs = [];
  if (u.es_cajero) tabs.push(['caja', 'Caja']);
  tabs.push(['inventario', 'Inventario'], ['tareas', 'Tareas']);
  if (u.es_dueno) tabs.push(['tablero', 'Tablero'], ['metas', 'Metas'], ['admin', 'Administración']);
  return `<header class="top">
    <div class="brand"><img src="logo.png" alt="Lumeza" height="38"><small class="hide-md">${esc(S.sesion.negocio?.nombre || '')}</small></div>
    <div class="meta">
      <span class="pill" id="net" title="${S.online ? 'En línea' : 'Sin conexión'}"><span class="dot ${S.online ? '' : 'off'}"></span><span class="hide-sm">${S.online ? 'En línea' : 'Sin conexión'}</span>${pend ? ` · <b>${pend} por enviar</b>` : ''}</span>
      <button class="pill" data-act="cambiar-pin" title="Cambiar mi PIN" style="border:0;cursor:pointer"><span class="avatar">${esc(iniciales(u.nombre))}</span><b>${esc(u.nombre)}</b></button>
      ${G.tarea ? `<button class="pill" data-act="tarea-abrir" style="border:0;cursor:pointer;background:var(--amarillo);color:var(--ink)">${ico('caja2')}<b>Conteo pendiente</b></button>` : ''}
      ${t ? `<span class="pill hide-md">${ico('reloj')}Turno de <b>${esc(t.cajero)}</b> · ${hora(t.abierto_en)}</span>` : ''}
    </div>
    ${tabs.length > 1 ? `<div class="seg">${tabs.map(([v, l]) => `<button class="${S.vista === v ? 'on' : ''}" data-vista="${v}">${l}</button>`).join('')}</div>` : ''}
    ${extra}
    <button class="iconbtn" data-act="salir" aria-label="${u.es_cajero ? 'Bloquear caja' : 'Salir'}" title="${u.es_cajero ? 'Bloquear caja' : 'Salir'}">${ico('lock')}</button>
  </header>`;
}

// ---------- Caja ----------
function vistaCaja() {
  const t = S.estado && S.estado.turno; const u = S.sesion.usuario;
  if (!S.estado) return barraSuperior() + `<div class="empty">Cargando…</div>`;
  if (!t) return barraSuperior() + vistaAbrirTurno();
  if (t.estado === 'entregando') return barraSuperior() + vistaRecibir(t);
  if (!t.es_mio) {
    return barraSuperior() + `<div class="wrap"><div class="card pad stack" style="max-width:560px;margin:0 auto">
      <span class="label">Caja ocupada</span>
      <h1 style="font-size:26px">El turno está a nombre de ${esc(t.cajero)}</h1>
      <p class="muted" style="margin:0;font-weight:600">Para vender, ${esc(t.cajero)} debe entrar con su PIN y hacer <b>Cambio de turno</b>. Así cada peso queda a nombre de quien lo cobró.</p>
      ${u.es_dueno ? `<button class="btn dark" data-vista="tablero">Ver tablero</button>` : ''}
      <button class="btn" data-act="salir">Cambiar de usuario</button></div></div>`;
  }
  const av = avisosSolicitudes();
  const tot = totalTicket(); const hay = S.ticket.length > 0;
  const piezas = S.ticket.filter((l) => l.tipo !== 'descuento').reduce((a, l) => a + l.cantidad, 0);
  return barraSuperior(`<button class="btn" data-act="ir-cambio">${ico('swap')}<span class="hide-sm">Cambio de turno</span></button>`) + `<main class="caja">
    <section class="display" aria-label="Total de la venta">
      <div class="ult"><span class="label">Último agregado</span><b>${S.ultimo ? `${esc(S.ultimo.nombre)} · ${mxn(S.ultimo.precio)}` : '—'}</b></div>
      <div class="tot"><span class="label">${tot < 0 ? 'A devolver' : 'Total'} · ${piezas} ${piezas === 1 ? 'artículo' : 'artículos'}</span><b class="${S.flash != null ? 'bump' : ''}">${mxn(Math.abs(tot))}</b></div>
      <button class="cobrar" data-pagar="efectivo" ${hay ? '' : 'disabled'}>${ico('cash')}${tot < 0 ? 'Entregar efectivo' : 'Cobrar efectivo'}</button>
    </section>
    <div class="cuerpo">
      <section class="izq">
        <div class="search-wrap">${ico('scan')}<input id="buscar" class="search" type="text" placeholder="Escanea o busca un producto…" aria-label="Escanea o busca un producto" value="${esc(S.filtro)}" autocomplete="off" style="padding-right:118px">
          <button class="btn" data-act="caja-camara" style="position:absolute;right:8px;top:50%;transform:translateY(-50%);min-height:40px;padding:0 12px">${ico('scan')}Cámara</button></div>
        ${av ? `<div class="avisos">${av}</div>` : ''}
        <div class="izq-scroll">
          <div class="bloques" role="group" aria-label="Categorías">${bloquesCategorias()}</div>
          <div class="grid-q" id="productos">${botonesProductos()}</div>
        </div>
        <div class="acciones">
          <button class="accion" data-act="devolver-envase">${ico('envase')}Devolver envase</button>
          <button class="accion" data-act="retiro">${ico('retiro')}Retiro o gasto</button>
          <button class="accion" data-act="cajon">${ico('cajon')}Abrir cajón</button>
          <button class="accion" data-act="mis-ventas">${ico('recibo')}Ventas del turno</button>
          <button class="accion" data-act="abono-cliente">${ico('cash')}Abono de cliente</button>
        </div>
      </section>
      <aside class="ticket" aria-label="Venta actual">${panelTicket()}</aside>
    </div>
  </main>`;
}

function avisosSolicitudes() {
  const s = (S.estado.solicitudes || []).filter((x) => ['pendiente', 'aprobada'].includes(x.estado) || (x.estado === 'rechazada' && Date.now() - new Date(x.creado_en) < 30 * 60000));
  if (!s.length) return '';
  const nombre = { cancelacion: 'Cancelación', descuento: 'Descuento', retiro: 'Retiro', gasto: 'Gasto', devolucion: 'Devolución' };
  return s.map((x) => {
    const que = `${nombre[x.tipo]} ${x.tipo === 'cancelacion' ? 'del ticket #' + x.datos.venta_id : x.tipo === 'devolucion' ? 'del ticket #' + x.datos.venta_id + ' por ' + mxn(x.datos.monto) : 'de ' + mxn(x.datos.monto)}`;
    if (x.estado === 'pendiente') return `<div class="alert aviso"><b>Esperando autorización: ${que}</b><span>${esc(x.motivo)}</span>
      <div class="row" style="margin-top:8px"><button class="btn" data-act="autorizar-pin" data-id="${x.id}">Dueño presente: autorizar con PIN</button></div></div>`;
    if (x.estado === 'aprobada') return `<div class="alert ok"><b>Autorizado: ${que}</b>${x.tipo === 'descuento' ? `<span>Se aplicará en la venta actual.</span>
      <div class="row" style="margin-top:8px"><button class="btn" data-act="usar-descuento" data-id="${x.id}" data-monto="${x.datos.monto}" data-motivo="${esc(x.motivo)}">Aplicar al ticket</button></div>` : ''}</div>`;
    return `<div class="alert urgente"><b>Rechazado: ${que}</b>${x.nota ? `<span>${esc(x.nota)}</span>` : ''}</div>`;
  }).join('');
}

function categorias() { return [...new Set(S.productos.map((p) => p.categoria))]; }
// Colores de bloque tomados del logo (texto en tinta en todos)
const PALETA = ['#FDD308', '#FDA304', '#FD6D29', '#F9B4D7', '#FFE58A', '#FFCB80', '#FFB59A', '#FCD3E7'];
function colorCat(c) { const i = categorias().indexOf(c); return PALETA[(i < 0 ? 0 : i) % PALETA.length]; }
function tituloZona() {
  return S.filtro ? `Resultados para “${S.filtro}”` : S.categoria === '__rapidos' ? 'Más vendidos' : S.categoria === '__todos' ? 'Todos los productos' : S.categoria;
}
function bloquesCategorias() {
  const on = (v) => (S.categoria === v && !S.filtro ? 'on' : '');
  const cuenta = (c) => S.productos.filter((p) => p.categoria === c).length;
  const rapidos = S.productos.filter((p) => p.rapido).length;
  return `<button class="blk ${on('__rapidos')}" data-cat="__rapidos" style="background:#fff">Frecuentes<span>${rapidos || '—'}</span></button>`
    + categorias().map((c) => `<button class="blk ${on(c)}" data-cat="${esc(c)}" style="background:${colorCat(c)}">${esc(c)}<span>${cuenta(c)}</span></button>`).join('')
    + `<button class="blk ${on('__todos')}" data-cat="__todos" style="background:var(--ink);color:#fff">Todo<span style="color:#fff">${S.productos.length}</span></button>`;
}
function productosFiltrados() {
  const f = S.filtro.trim().toLowerCase();
  if (f) return S.productos.filter((p) => p.nombre.toLowerCase().includes(f) || (p.codigo_barras || '').includes(f)).slice(0, 40);
  if (S.categoria === '__rapidos') { const r = S.productos.filter((p) => p.rapido); return r.length ? r : S.productos.slice(0, 16); }
  if (S.categoria === '__todos') return S.productos;
  return S.productos.filter((p) => p.categoria === S.categoria);
}
function botonesProductos() {
  const l = productosFiltrados();
  if (!S.productos.length) return `<div class="empty card" style="grid-column:1/-1">Todavía no hay productos. Un dueño los carga en Administración › Productos.</div>`;
  if (!l.length) return `<div class="empty" style="grid-column:1/-1">Sin resultados</div>`;
  return l.map((p) => {
    const n = S.ticket.filter((x) => x.producto_id === p.id && x.tipo === 'producto').reduce((a, x) => a + x.cantidad, 0);
    const c = colorCat(p.categoria);
    const tier = (p.precios || [])[0];
    return `<button class="qb" data-add="${p.id}" style="${n ? `box-shadow:inset 0 0 0 3px ${c}` : ''}">${p.foto_url ? `<img src="${esc(p.foto_url)}" alt="" loading="lazy" style="width:100%;height:82px;object-fit:contain;border-radius:12px;background:var(--soft)">` : ''}<b>${esc(p.nombre)}</b>
      <div class="pie"><span class="precio">${mxn(p.precio)}</span>${n ? `<em style="background:${c}">×${n}</em>` : ''}</div>${tier ? `<span class="small muted" style="font-weight:700">${Number(tier.desde)} o más: ${mxn(tier.precio)} c/u</span>` : ''}</button>`;
  }).join('');
}
// Precio de una pieza según la cantidad (igual que en la base)
function precioDe(l) {
  if (l.tipo === 'canje_envase') return 0;
  if (l.tipo !== 'producto') return Number(l.precio);
  const p = S.productos.find((x) => x.id === l.producto_id);
  const t = ((p && p.precios) || []).filter((x) => Number(x.desde) <= l.cantidad).sort((a, b) => b.desde - a.desde)[0];
  const base = t ? Number(t.precio) : Number(l.precio);
  // Precio mayorista del cliente elegido: mismo redondeo que la base
  const pct = S.precioEsp ? Number(S.precioEsp.pct) : 0;
  return pct > 0 ? Math.round(base * (1 - pct / 100) * 100 + 1e-6) / 100 : base;
}
function importeDe(l) { return Math.round((l.tipo === 'devolucion_envase' ? -1 : 1) * precioDe(l) * l.cantidad * 100) / 100; }
// Promociones por grupo (cubetas): mismas reglas que la base, usa primero las piezas más caras
function promosTicket() {
  const promos = (S.promos || []).filter((x) => x.activo !== false && x.donde !== 'dingo').slice().sort((a, b) => b.cantidad - a.cantidad || a.precio - b.precio);
  const usados = {}; const out = [];
  const prod = S.ticket.map((l, i) => ({ l, i })).filter((x) => x.l.tipo === 'producto');
  for (const pr of promos) {
    const set = new Set(pr.productos || []);
    const el = prod.filter((x) => set.has(x.l.producto_id));
    const libres = el.reduce((a, x) => a + x.l.cantidad - (usados[x.i] || 0), 0);
    const k = Math.floor(libres / pr.cantidad); if (k < 1) continue;
    let quedan = k * pr.cantidad; let regular = 0;
    for (const x of el.slice().sort((a, b) => precioDe(b.l) - precioDe(a.l) || a.i - b.i)) {
      if (quedan <= 0) break;
      const toma = Math.min(x.l.cantidad - (usados[x.i] || 0), quedan); if (toma <= 0) continue;
      regular += toma * precioDe(x.l); usados[x.i] = (usados[x.i] || 0) + toma; quedan -= toma;
    }
    const d = Math.round((regular - k * Number(pr.precio)) * 100) / 100;
    if (d > 0) out.push({ nombre: pr.nombre, k, monto: d });
  }
  return out;
}
function totalTicket() {
  const base = S.ticket.reduce((s, l) => s + (l.tipo === 'descuento' ? -l.monto : importeDe(l)), 0);
  return Math.round((base - promosTicket().reduce((a, x) => a + x.monto, 0)) * 100) / 100;
}
function panelTicket() {
  const tot = totalTicket(); const hay = S.ticket.length > 0;
  const lineas = S.ticket.map((l, i) => {
    if (l.tipo === 'descuento') return `<div class="linea"><div><div class="nom">Descuento autorizado</div><div class="sub">${esc(l.motivo)}</div></div><div class="imp">${mxn(-l.monto)}</div>
      <div class="ctl"><span></span><button class="quitar" data-quitar="${i}">${ico('x')}Quitar</button></div></div>`;
    if (l.tipo === 'premio_fidelidad') return `<div class="linea"><div><div class="nom">${esc(l.nombre)}</div><div class="sub">Premio cliente frecuente · gratis</div></div><div class="imp">${mxn(0)}</div>
      <div class="ctl"><span></span><button class="quitar" data-quitar="${i}">${ico('x')}Quitar</button></div></div>`;
    const dev = l.tipo === 'devolucion_envase';
    const etq = l.tipo === 'devolucion_envase' && l.ticketDeposito ? `Devolución del depósito del ticket #${l.ticketDeposito} · `
      : { devolucion_envase: 'Devolución de envase · ', deposito_envase: 'Depósito de envase · ', canje_envase: 'Trae envase vacío · ' }[l.tipo] || '';
    const pu = precioDe(l);
    return `<div class="linea ${S.flash === i ? 'flash' : ''}"><div><div class="nom">${esc(l.nombre)}</div><div class="sub ${dev ? 'dev' : ''}">${etq}${mxn(pu)} c/u${l.tipo === 'producto' && S.precioEsp ? ' · precio mayorista' : l.tipo === 'producto' && pu < Number(l.precio) ? ' · precio por cantidad' : ''}</div></div>
      <div class="imp">${mxn(importeDe(l))}</div>
      <div class="ctl"><span class="qty"><button data-menos="${i}" aria-label="Uno menos">−</button><b>${l.cantidad}</b><button data-mas="${i}" aria-label="Uno más">+</button></span>
      <button class="quitar" data-quitar="${i}" aria-label="Quitar ${esc(l.nombre)}">${ico('x')}Quitar</button></div></div>`;
  }).join('') + promosTicket().map((x) => `<div class="linea"><div><div class="nom">Promo: ${esc(x.nombre)}${x.k > 1 ? ` ×${x.k}` : ''}</div><div class="sub">Se aplica sola</div></div><div class="imp">${mxn(-x.monto)}</div><div class="ctl"><span></span><span></span></div></div>`).join('');
  const pe = S.precioEsp ? `<div class="linea"><div><div class="nom">Precio mayorista: ${esc(S.precioEsp.nombre)}</div><div class="sub">${pct2(S.precioEsp.pct)} % menos en todo · los dueños reciben aviso</div></div><div class="imp"></div>
      <div class="ctl"><span></span><button class="quitar" data-act="quitar-precio-esp">${ico('x')}Quitar</button></div></div>` : '';
  const fl = lineaFiel(tot);
  return `<div class="ticket-h"><h2>Ticket</h2>${hay ? `<button class="vaciar" data-act="vaciar">Vaciar</button>` : `<span class="small muted" style="font-weight:700">${esc(S.sesion.usuario.nombre)}</span>`}</div>
    ${pe}${fl}${hay ? `<div class="lineas">${lineas}</div>` : `<div class="ticket-vacio"><div class="marco">${ico('scan')}</div><b style="color:var(--ink);font-size:16px">Listo para vender</b><span class="small">Escanea un código o toca un producto.</span>${S.ultimaVenta ? `<button class="btn" data-act="ticket-ultima" style="margin-top:10px">${ico('recibo')}Ticket de la venta #${S.ultimaVenta.folio}</button>` : ''}</div>`}
    <div class="ticket-f">
      <div class="pagos"><button data-pagar="tarjeta" ${hay && tot > 0 ? '' : 'disabled'}>Tarjeta</button><button data-pagar="transferencia" ${hay && tot > 0 ? '' : 'disabled'}>Transferencia</button>
        <button data-pagar="mixto" ${hay && tot > 0 ? '' : 'disabled'}>Pago mixto</button><button data-pagar="fiado" ${hay && tot > 0 ? '' : 'disabled'}>Fiado</button></div>
      <div class="extras"><button data-act="pedir-cancelacion">Cancelar ticket</button><button data-act="devolver-producto">Devolver producto</button><button data-act="pedir-descuento">Pedir descuento</button><button class="pm" data-act="precio-mayorista">Precio mayorista</button>${fielActivo() ? '<button class="pm" data-act="cliente-frecuente">Cliente frecuente</button>' : ''}</div>
    </div>`;
}

// ¿Se puede vender alcohol a esta hora? (la base lo vuelve a revisar al cobrar)
function alcoholBloqueado(p) {
  const a = S.estado && S.estado.negocio && S.estado.negocio.config && S.estado.negocio.config.alcohol;
  if (!a || !a.activo || !a.desde || !a.hasta || a.desde === a.hasta) return null;
  if (!(a.categorias || ['Cerveza', 'Vinos y licores', 'Coolers y preparados']).includes(p.categoria)) return null;
  const n = new Date(); const h = String(n.getHours()).padStart(2, '0') + ':' + String(n.getMinutes()).padStart(2, '0');
  const ok = a.desde < a.hasta ? h >= a.desde && h < a.hasta : h >= a.desde || h < a.hasta;
  return ok ? null : `No se puede vender alcohol a esta hora. El horario es de ${a.desde} a ${a.hasta}.`;
}
function agregar(id, tipo = 'producto') {
  const p = S.productos.find((x) => x.id === id); if (!p) return;
  if (tipo === 'producto') { const b = alcoholBloqueado(p); if (b) return toast(b, true); }
  const l = S.ticket.find((x) => x.producto_id === id && x.tipo === tipo);
  const nueva = !l;
  if (l) l.cantidad += 1; else S.ticket.push({ tipo, producto_id: id, nombre: p.nombre, precio: Number(p.precio), cantidad: 1 });
  if (tipo === 'producto' && p.envase_id && nueva) setTimeout(() => preguntarEnvase(p), 0);
  S.flash = S.ticket.findIndex((x) => x.producto_id === id && x.tipo === tipo);
  S.ultimo = { nombre: p.nombre, precio: Number(p.precio) * (tipo === 'devolucion_envase' ? -1 : 1) };
  S.filtro = ''; render(); S.flash = null;
}

async function pagar(metodo) {
  const falta = S.ticket.find((l) => {
    if (l.tipo !== 'producto' || l.envaseVisto) return false;
    const p = S.productos.find((x) => x.id === l.producto_id); if (!p || !p.envase_id) return false;
    const e = S.productos.find((x) => x.id === p.envase_id);
    const ids = [p.envase_id, e && e.envase_id].filter(Boolean);
    return !S.ticket.some((x) => (x.tipo === 'deposito_envase' || x.tipo === 'canje_envase') && ids.includes(x.producto_id));
  });
  if (falta) { toast('Antes de cobrar: ¿el cliente trae el envase?'); return preguntarEnvase(S.productos.find((x) => x.id === falta.producto_id)); }
  const tot = Math.round(totalTicket() * 100) / 100;
  let pagos = null; let cliente = null;
  if (metodo === 'efectivo' && tot > 0) {
    const recibido = await pedirRecibido(tot); if (recibido == null) return;
  }
  if (metodo === 'mixto') { pagos = await pedirMixto(tot); if (!pagos) return; }
  if (metodo === 'fiado') { cliente = await elegirCliente(tot); if (!cliente) return; }
  const venta = {
    p_client_uuid: uuid(), p_metodo: metodo, p_creado_cliente: new Date().toISOString(),
    p_lineas: S.ticket.map((l) => (l.tipo === 'descuento' ? { tipo: 'descuento', solicitud_id: l.solicitud_id } : { tipo: l.tipo, producto_id: l.producto_id, cantidad: l.cantidad })),
  };
  // Depósito de envase: un código por ticket (se hace aquí para que salga aunque no haya internet)
  const hayDep = S.ticket.some((l) => l.tipo === 'deposito_envase');
  const envCod = hayDep ? codigoDeposito() : null;
  venta.p_lineas.forEach((x, i) => {
    const l = S.ticket[i]; if (!l) return;
    if (l.tipo === 'deposito_envase') { x.codigo = envCod; if (S.envNombre) x.nombre = S.envNombre; }
    if (l.tipo === 'devolucion_envase') x.codigo = l.codigo;
  });
  if (S.precioEsp) venta.p_lineas.push({ tipo: 'precio_especial', cliente_id: S.precioEsp.id });
  if (S.fiel) venta.p_lineas.push({ tipo: 'fidelidad', telefono: S.fiel.telefono, nombre: S.fiel.nombreNuevo || null });
  const hayPremio = S.ticket.some((l) => l.tipo === 'premio_fidelidad');
  if (hayPremio && !navigator.onLine) return toast('Sin internet no se puede dar el premio. Quítalo del ticket o espera la señal.', true);
  if (pagos) venta.p_pagos = pagos;
  if (cliente) venta.p_cliente = cliente.id;
  // Para volver a mostrar el ticket después
  const copia = {
    creado_en: venta.p_creado_cliente, metodo, pagos, cliente: cliente && cliente.nombre, precio_esp: S.precioEsp && S.precioEsp.nombre,
    fiel_tel: S.fiel && S.fiel.telefono,
    lineas: S.ticket.map((l) => (l.tipo === 'descuento' ? { descripcion: 'Descuento: ' + l.motivo, cantidad: 1, importe: -l.monto }
      : { descripcion: l.nombre, cantidad: l.cantidad, importe: importeDe(l), tipo: l.tipo }))
      .concat(promosTicket().map((x) => ({ descripcion: 'Promo: ' + x.nombre, cantidad: x.k, importe: -x.monto }))),
    envase: hayDep ? { codigo: envCod, vence: new Date(Date.now() + diasEnvase() * 86400000).toISOString(),
      monto: S.ticket.filter((l) => l.tipo === 'deposito_envase').reduce((a, l) => a + importeDe(l), 0) } : null,
  };
  if (S.ticket.some((l) => l.tipo === 'devolucion_envase') && !navigator.onLine) return toast('Sin internet no se puede devolver un depósito. Espera la señal.', true);
  try {
    const r = await api('pos_registrar_venta', { ...venta, p_token: S.sesion.token });
    toast(`Venta registrada · Ticket #${r.folio} · ${mxn(r.total)}`);
    if (copia.envase && r.envase_codigo) { copia.envase.codigo = r.envase_codigo; if (r.envase_vence) copia.envase.vence = r.envase_vence; }
    S.ultimaVenta = { ...copia, folio: r.folio, total: r.total, fidelidad: r.fidelidad || null };
    if (r.fidelidad) avisoSellos(r.fidelidad, hayPremio);
  } catch (e) {
    if (e instanceof SinRed && hayPremio) return toast('Sin internet no se puede dar el premio. Quítalo del ticket o espera la señal.', true);
    if (e instanceof SinRed && metodo === 'fiado') return toast('Sin internet no se puede fiar. Cobra de otra forma o espera la señal.', true);
    if (e instanceof SinRed && venta.p_lineas.some((l) => l.tipo === 'devolucion_envase')) return toast('Sin internet no se puede devolver un depósito. Espera la señal.', true);
    if (e instanceof SinRed && !venta.p_lineas.some((l) => l.tipo === 'descuento')) {  // con precio mayorista sí se guarda; el aviso llega al enviarse
      cola.agregar(venta); toast('Sin internet: la venta se guardó y se enviará sola.');
      // Con depósito el cliente se lleva su ticket con el código aunque la venta se envíe después
      S.ultimaVenta = copia.envase ? { ...copia, folio: 'sin enviar', total: tot } : null;
    } else return showErr(e);
  }
  S.ticket = []; S.precioEsp = null; S.fiel = null; S.ultimo = null; S.envNombre = ''; refrescar();
  if (copia.envase && S.ultimaVenta) verTicket(S.ultimaVenta);
}

// Pago mixto: parte en efectivo, parte con tarjeta o transferencia
function pedirMixto(total) {
  return new Promise((resolve) => {
    modal(`<h2>Pago mixto</h2><div class="row between"><span class="muted">Total</span><span class="disp" style="font-size:28px;font-weight:700">${mxn(total)}</span></div>
      <label class="field">Efectivo<input id="mx-ef" type="number" min="0" step="0.5" inputmode="decimal" value=""></label>
      <label class="field">Tarjeta<input id="mx-ta" type="number" min="0" step="0.5" inputmode="decimal" value=""></label>
      <label class="field">Transferencia<input id="mx-tr" type="number" min="0" step="0.5" inputmode="decimal" value=""></label>
      <div class="row between"><span class="muted">Falta</span><span id="mx-falta" class="disp" style="font-size:24px;font-weight:700">${mxn(total)}</span></div>
      <div class="row"><button class="btn" id="mx-no">Regresar</button><button class="btn primary big" id="mx-si" style="flex-grow:1" disabled>Confirmar cobro</button></div>`);
    const v = (id) => Math.max(0, Number($(id).value) || 0);
    const upd = () => { const f = Math.round((total - v('#mx-ef') - v('#mx-ta') - v('#mx-tr')) * 100) / 100; $('#mx-falta').textContent = f < 0 ? 'Sobra ' + mxn(-f) : mxn(f); $('#mx-si').disabled = f !== 0; };
    ['#mx-ef', '#mx-ta', '#mx-tr'].forEach((id) => ($(id).oninput = upd)); $('#mx-ef').focus();
    $('#mx-no').onclick = () => { cerrarModal(); resolve(null); };
    $('#mx-si').onclick = () => { const r = { efectivo: v('#mx-ef'), tarjeta: v('#mx-ta'), transferencia: v('#mx-tr') }; cerrarModal(); resolve(r); };
  });
}

// Fiado: elegir el cliente (debe tener crédito disponible)
async function elegirCliente(total, { abono = false } = {}) {
  let L;
  try { L = await api('pos_clientes', { p_token: S.sesion.token }); } catch (e) { showErr(e); return null; }
  L = L.filter((c) => c.activo && (abono ? Number(c.saldo) > 0 : true));
  if (!L.length) { toast(abono ? 'Nadie tiene saldo por pagar.' : 'No hay clientes con crédito. Un dueño los da de alta en Administración › Clientes.', true); return null; }
  return new Promise((resolve) => {
    modal(`<h2>${abono ? 'Abono de cliente' : 'Fiar ' + mxn(total)}</h2>
      <div class="stack" style="gap:6px;max-height:55vh;overflow:auto">${L.map((c) => {
        const alcanza = abono || Number(c.disponible) >= total;
        return `<button class="btn" data-cli="${c.id}" ${alcanza ? '' : 'disabled'} style="justify-content:space-between;min-height:56px"><b>${esc(c.nombre)}</b>
          <span class="small" style="font-weight:700">${abono ? 'Debe ' + mxn(c.saldo) : 'Le quedan ' + mxn(c.disponible)}</span></button>`;
      }).join('')}</div>
      <button class="btn" id="cli-no">Regresar</button>`);
    $('#modal').querySelectorAll('[data-cli]').forEach((b) => (b.onclick = () => { cerrarModal(); resolve(L.find((c) => c.id === b.dataset.cli)); }));
    $('#cli-no').onclick = () => { cerrarModal(); resolve(null); };
  });
}

// Precio mayorista: la cajera elige a un cliente al que los dueños le pusieron descuento
function pct2(n) { return Number(n).toLocaleString('es-MX', { maximumFractionDigits: 2 }); }
async function elegirPrecioEsp() {
  let L;
  try { L = await api('pos_clientes', { p_token: S.sesion.token }); } catch (e) { return showErr(e); }
  L = L.filter((c) => c.activo && Number(c.descuento_pct) > 0);
  if (!L.length) return toast('Ningún cliente tiene precio mayorista. Un dueño lo pone en Administración › Clientes.', true);
  modal(`<h2>Precio mayorista</h2><p class="muted" style="margin:0">Elige al cliente. Los dueños reciben un aviso con el ticket.</p>
    <div class="stack" style="gap:6px;max-height:55vh;overflow:auto">${L.map((c) => `<button class="btn" data-pe="${c.id}" style="justify-content:space-between;min-height:56px"><b>${esc(c.nombre)}</b>
      <span class="small" style="font-weight:700">${pct2(c.descuento_pct)} % menos</span></button>`).join('')}</div>
    <button class="btn" id="pe-no">Regresar</button>`);
  $('#modal').querySelectorAll('[data-pe]').forEach((b) => (b.onclick = () => {
    const c = L.find((x) => x.id === b.dataset.pe); cerrarModal();
    S.precioEsp = { id: c.id, nombre: c.nombre, pct: Number(c.descuento_pct) }; render();
  }));
  $('#pe-no').onclick = () => cerrarModal();
}

// Al agregar una retornable: ¿trae el envase vacío o se cobra el depósito?
function diasEnvase() { const c = S.estado && S.estado.negocio && S.estado.negocio.config; return Number(c && c.envases && c.envases.dias) || 3; }
function preguntarEnvase(p) {
  const e = S.productos.find((x) => x.id === p.envase_id); if (!e) return;
  S.ticket.filter((x) => x.tipo === 'producto' && x.producto_id === p.id).forEach((x) => (x.envaseVisto = true));
  // El envase puede tener su cartón (ej. cartón de 12 Megas con todo y botellas)
  const car = e.envase_id ? S.productos.find((x) => x.id === e.envase_id && x.es_envase) : null;
  const nCar = car && (/\((\d+)/.exec(car.nombre) || [])[1];   // piezas del cartón, del nombre (ej. "Cartón Media (24 con botellas)")
  const envBtn = 'white-space:normal;line-height:1.2;text-align:center;min-width:0';
  modal(`<h2>${esc(p.nombre)}</h2><p class="muted" style="margin:0;font-weight:600">Es retornable. ¿El cliente trae el envase vacío?</p>
    <div class="row" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr))">
      <button class="btn big" id="env-si" style="${envBtn}">Sí, trae envase</button><button class="btn big" id="env-no" style="${envBtn}">No, cobrar depósito ${mxn(e.precio)}</button>
      ${car ? `<button class="btn big" id="env-csi" style="${envBtn}">Sí, trae cartón${nCar ? ' de ' + nCar : ''}</button><button class="btn big" id="env-cno" style="${envBtn}">No, cobrar cartón ${mxn(car.precio)}</button>` : ''}</div>
    <label class="field">Nombre del cliente (opcional, para el depósito)<input id="env-nom" maxlength="60" autocomplete="off" value="${esc(S.envNombre || '')}"></label>
    <p class="small muted" style="margin:0;font-weight:600">Si se cobra depósito, el ticket sale con un código de barras. Tiene ${diasEnvase()} días para regresar el envase con ese ticket; después ya no se le devuelve.</p>
    <button class="btn" data-act="cerrar">Ninguno</button>`);
  const dep = (id) => { S.envNombre = $('#env-nom').value.trim(); cerrarModal(); agregar(id, 'deposito_envase'); };
  $('#env-si').onclick = () => { cerrarModal(); agregar(e.id, 'canje_envase'); };
  $('#env-no').onclick = () => dep(e.id);
  if (car) { $('#env-csi').onclick = () => { cerrarModal(); agregar(car.id, 'canje_envase'); }; $('#env-cno').onclick = () => dep(car.id); }
}

// ---------- Depósito de envase: código único en el ticket, se devuelve solo escaneándolo ----------
function codigoDeposito() {
  const n = new Uint32Array(2); crypto.getRandomValues(n);
  return 'DEP' + String((n[0] % 100000) * 100000 + (n[1] % 100000)).padStart(10, '0');
}
const esCodigoDeposito = (x) => /^DEP\s*\d{10}$/i.test(String(x || '').trim());
const fechaHoraLarga = (t) => new Date(t).toLocaleString('es-MX', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
// Code 128: "DEP" en el juego B y los 10 dígitos en el juego C (más corto, se lee bien en papel de 58 mm y en pantalla)
const C128 = ['212222','222122','222221','121223','121322','131222','122213','122312','132212','221213','221312','231212','112232','122132','122231','113222','123122','123221','223211','221132','221231','213212','223112','312131','311222','321122','321221','312212','322112','322211','212123','212321','232121','111323','131123','131321','112313','132113','132311','211313','231113','231311','112133','112331','132131','113123','113321','133121','313121','211331','231131','213113','213311','213131','311123','311321','331121','312113','312311','332111','314111','221411','431111','111224','111422','121124','121421','141122','141221','112214','112412','122114','122411','142112','142211','241211','221114','413111','241112','134111','111242','121142','121241','114212','124112','124211','411212','421112','421211','212141','214121','412121','111143','111341','131141','114113','114311','411113','411311','113141','114131','311141','411131','211412','211214','211232','2331112'];
function code128(txt) {
  const m = /^([A-Z]+)(\d+)$/.exec(txt); if (!m || m[2].length % 2) return null;
  const v = [104, ...[...m[1]].map((ch) => ch.charCodeAt(0) - 32), 99];
  for (let i = 0; i < m[2].length; i += 2) v.push(Number(m[2].slice(i, i + 2)));
  let suma = v[0]; for (let i = 1; i < v.length; i++) suma += v[i] * i;
  v.push(suma % 103, 106);
  return v.map((x) => C128[x]).join('');
}
// Barras como lista de [x, ancho] en módulos, con 10 módulos de margen a cada lado
function barras(cod) {
  const pat = code128(cod); if (!pat) return null;
  const out = []; let x = 10;
  [...pat].forEach((w, i) => { const n = Number(w); if (i % 2 === 0) out.push([x, n]); x += n; });
  return { barras: out, ancho: x + 10 };
}
function barrasSVG(cod, alto = 56) {
  const b = barras(cod); if (!b) return '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${b.ancho} ${alto}" preserveAspectRatio="none" shape-rendering="crispEdges" style="display:block;width:100%;max-width:${b.ancho * 3}px;height:${alto}px;background:#fff;margin:0 auto">${b.barras.map(([x, w]) => `<rect x="${x}" y="0" width="${w}" height="${alto}" fill="#000"/>`).join('')}</svg>`;
}
// Imagen del ticket (texto + código de barras) para mandarla por WhatsApp y que el cliente la enseñe en su celular
function imagenTicket(t, cod) {
  const lineas = []; t.split('\n').forEach((l) => { let r = l; while (r.length > 40) { lineas.push(r.slice(0, 40)); r = r.slice(40); } lineas.push(r); });
  const b = cod ? barras(cod) : null; const k = b ? Math.max(2, Math.floor(456 / b.ancho)) : 0;
  const W = Math.max(480, b ? b.ancho * k + 24 : 0); const lh = 24; const altoB = 130;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = 24 + lineas.length * lh + (b ? altoB + 56 : 0) + 16;
  const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, cv.width, cv.height); x.fillStyle = '#000';
  x.font = '600 17px ui-monospace, Menlo, Consolas, monospace';
  lineas.forEach((l, i) => x.fillText(l, 12, 30 + i * lh));
  if (b) {
    const y0 = 24 + lineas.length * lh + 16; const x0 = Math.floor((W - b.ancho * k) / 2);
    b.barras.forEach(([bx, w]) => x.fillRect(x0 + bx * k, y0, w * k, altoB));
    x.font = '700 20px ui-monospace, Menlo, Consolas, monospace'; x.textAlign = 'center'; x.fillText(cod, W / 2, y0 + altoB + 30);
  }
  return new Promise((res) => cv.toBlob(res, 'image/png'));
}
async function compartirTicket(t, cod, folio) {
  try {
    const blob = await imagenTicket(t, cod);
    const f = new File([blob], `ticket-${folio || 'deposito'}.png`, { type: 'image/png' });
    if (blob && navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], text: t }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  // Si el teléfono no deja mandar imagen, se manda el texto con el código (la cajera lo puede escribir)
  window.open('https://wa.me/?text=' + encodeURIComponent(t), '_blank', 'noopener');
}
// Devolver el depósito: solo con el código del ticket (escaneado o escrito), una vez y dentro del plazo
async function devolverEnvase(codigo) {
  if (!codigo) {
    modal(`<h2>Devolver depósito de envase</h2><p class="muted" style="margin:0">Escanea el código de barras del ticket del depósito, en papel o en el celular del cliente. Sin el ticket no se devuelve. Quédate con el ticket de papel.</p>
      <button class="btn dark big block" id="de-cam" style="gap:10px">${ico('scan')} Escanear el ticket</button>
      <label class="field">O escribe el código<input id="de-cod" autocomplete="off" autocapitalize="characters" placeholder="DEP0000000000"></label>
      <div class="row"><button class="btn" data-act="cerrar">Cancelar</button><button class="btn primary" id="de-buscar" style="flex-grow:1">Buscar</button></div>`);
    $('#de-cam').onclick = async () => { cerrarModal(); const c = await escanear('Escanea el código del ticket del depósito'); if (c) devolverEnvase(c); };
    $('#de-buscar').onclick = () => { const c = $('#de-cod').value.trim(); if (!c) return toast('Escribe el código del ticket.', true); devolverEnvase(c); };
    $('#de-cod').onkeydown = (e) => { if (e.key === 'Enter') $('#de-buscar').click(); };
    return;
  }
  let r;
  try { r = await api('pos_envases', { p_token: S.sesion.token, p_codigo: String(codigo).trim() }); } catch (e) { return showErr(e); }
  const D = r.depositos || [];
  const filas = D.map((d, i) => {
    const yaEn = S.ticket.filter((l) => l.tipo === 'devolucion_envase' && l.codigo === r.codigo && l.producto_id === d.producto_id).reduce((a, l) => a + l.cantidad, 0);
    const quedan = Number(d.pendientes) - yaEn;
    const vencido = d.estado === 'vencido' || (d.estado === 'pendiente' && new Date(d.vence_en) < new Date());
    const que = `${Number(d.cantidad)} × ${esc(d.envase)} · ${mxn(d.deposito)} c/u`;
    let der;
    if (d.estado === 'regresado') der = `<span class="small muted" style="font-weight:700">Ya se devolvió el ${esc(fechaHoraLarga(d.regresado_en))}</span>`;
    else if (d.estado === 'cancelado') der = '<span class="small muted" style="font-weight:700">Ese ticket se canceló</span>';
    else if (vencido) der = `<span class="small" style="color:var(--red);font-weight:800">Venció el ${esc(fechaHoraLarga(d.vence_en))}. Ya no se devuelve.</span>`;
    else if (quedan <= 0) der = '<span class="small muted" style="font-weight:700">Ya está en el ticket</span>';
    else der = `<button class="btn primary" data-dep="${i}">Devolver ${mxn(quedan * Number(d.deposito))}</button>`;
    return `<div class="card pad row between" style="gap:10px;box-shadow:none;background:var(--soft)"><div><b>${que}</b>${Number(d.regresados) > 0 && d.estado === 'pendiente' ? `<br><span class="small muted">Ya regresó ${Number(d.regresados)}</span>` : ''}${d.estado === 'pendiente' && !vencido ? `<br><span class="small muted">Vence el ${esc(fechaHoraLarga(d.vence_en))}</span>` : ''}</div>${der}</div>`;
  }).join('');
  const d0 = D[0] || {};
  modal(`<h2>Depósito del ticket #${d0.ticket}</h2><p class="muted" style="margin:0">Código ${esc(r.codigo)}${d0.nombre ? ' · ' + esc(d0.nombre) : ''} · cobrado el ${esc(fechaHoraLarga(d0.creado_en))}</p>
    <div class="stack" style="gap:6px">${filas}</div>
    <p class="small muted" style="margin:0;font-weight:600">Recibe los envases vacíos, cobra el ticket en efectivo (te pide entregar el dinero) y quédate con el ticket de papel. A los dueños les llega un aviso con tu nombre.</p>
    <button class="btn" data-act="cerrar">Cerrar</button>`);
  $('#modal').querySelectorAll('[data-dep]').forEach((b) => (b.onclick = () => {
    const d = D[+b.dataset.dep];
    const yaEn = S.ticket.filter((l) => l.tipo === 'devolucion_envase' && l.codigo === r.codigo && l.producto_id === d.producto_id).reduce((a, l) => a + l.cantidad, 0);
    const n = Number(d.pendientes) - yaEn; if (n <= 0) return;
    cerrarModal();
    S.ticket.push({ tipo: 'devolucion_envase', producto_id: d.producto_id, nombre: d.envase, precio: Number(d.deposito), cantidad: n, max: n + 0, codigo: r.codigo, ticketDeposito: d.ticket });
    S.flash = S.ticket.length - 1; render(); S.flash = null;
  }));
}

// Ticket para el cliente: por WhatsApp o impreso
function textoTicket(v) {
  const neg = (S.sesion.negocio && S.sesion.negocio.nombre) || 'Lumeza';
  const metodo = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', mixto: 'Pago mixto', fiado: 'Fiado' }[v.metodo] || v.metodo;
  const l = (v.lineas || []).filter((x) => Number(x.importe) !== 0 || x.tipo === 'canje_envase')
    .map((x) => `${Number(x.cantidad)} x ${x.descripcion}  ${mxn(x.importe)}`);
  const pag = v.metodo === 'mixto' && v.pagos ? Object.entries(v.pagos).filter(([, m]) => Number(m) > 0).map(([k, m]) => `  ${k}: ${mxn(m)}`) : [];
  return [neg, `Ticket #${v.folio} · ${new Date(v.creado_en).toLocaleString('es-MX', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}`, '',
    ...l, ...(v.precio_esp ? ['', `Precio mayorista: ${v.precio_esp}`] : []), '', `TOTAL ${mxn(v.total)}`, `Pago: ${metodo}${v.cliente ? ' · ' + v.cliente : ''}`, ...pag,
    ...(Number(v.devuelto) > 0 ? [`Devuelto: ${mxn(v.devuelto)}`] : []),
    ...(v.fidelidad ? ['', `CLIENTE FRECUENTE (cel. terminación ${String(v.fiel_tel || '').slice(-4)})`,
      v.fidelidad.premio ? `¡Ya tiene ${v.fidelidad.meta} sellos! En su próxima visita elige su premio.` : `Lleva ${v.fidelidad.sellos} de ${v.fidelidad.meta} sellos.`,
      `1 sello por compra de ${mxn(v.fidelidad.minimo)} o más.`] : []),
    ...(v.envase && v.envase.codigo ? ['', `DEPÓSITO DE ENVASE: ${mxn(v.envase.monto)}`, 'Regresa el envase con este ticket', `antes del ${fechaHoraLarga(v.envase.vence)}`, 'Después ya no se devuelve el depósito.', `Código: ${v.envase.codigo}`] : []),
    '', '¡Gracias por su compra!'].join('\n');
}
// Si el ticket lleva depósito y no trae el código (reimpresión), se pide a la base
async function conCodigoEnvase(v) {
  if (v.envase || !v.folio || !Number(v.folio)) return v;
  const dep = (v.lineas || []).filter((x) => x.tipo === 'deposito_envase' || String(x.descripcion || '').startsWith('Depósito:'));
  if (!dep.length) return v;
  try {
    const r = await api('pos_envases', { p_token: S.sesion.token, p_folio: Number(v.folio) });
    if (r && r.codigo) return { ...v, envase: { codigo: r.codigo, vence: r.vence_en, monto: dep.reduce((a, x) => a + Number(x.importe), 0) } };
  } catch (e) { /* sin código: se muestra el ticket normal */ }
  return v;
}
async function verTicket(v0) {
  const v = await conCodigoEnvase(v0);
  const t = textoTicket(v); const cod = v.envase && v.envase.codigo;
  modal(`<h2>Ticket #${v.folio}</h2><pre style="white-space:pre-wrap;font:600 14px/1.5 ui-monospace,Menlo,monospace;background:var(--soft);border-radius:14px;padding:14px;margin:0;max-height:50vh;overflow:auto">${esc(t)}</pre>
    ${cod ? `<div style="background:#fff;border-radius:12px;padding:10px">${barrasSVG(cod)}<div style="text-align:center;font:700 14px ui-monospace,Menlo,monospace;margin-top:4px">${esc(cod)}</div></div>` : ''}
    <div class="row" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr))">${cod ? '<button class="btn" id="tk-wa">Enviar por WhatsApp</button>' : `<a class="btn" href="https://wa.me/?text=${encodeURIComponent(t)}" target="_blank" rel="noopener">Enviar por WhatsApp</a>`}<button class="btn" id="tk-imp">Imprimir</button></div>
    <button class="btn" data-act="cerrar">Cerrar</button>`);
  if (cod) $('#tk-wa').onclick = () => compartirTicket(t, cod, v.folio);
  $('#tk-imp').onclick = () => {
    const w = window.open('', '_blank', 'width=380,height=600'); if (!w) return toast('Permite ventanas emergentes para imprimir.', true);
    w.document.write(`<html><head><title>Ticket ${v.folio}</title><style>@page{size:58mm auto;margin:3mm}body{font:12px/1.4 monospace;margin:0;white-space:pre-wrap}.cb{margin:8px 0 0;text-align:center;white-space:normal}</style></head><body>${esc(t)}${cod ? `<div class="cb">${barrasSVG(cod, 60)}<div>${esc(cod)}</div></div>` : ''}</body></html>`);
    w.document.close(); w.focus(); setTimeout(() => { w.print(); }, 250);
  };
}


function pedirRecibido(total) {
  return new Promise((resolve) => {
    const sug = [...new Set([total, Math.ceil(total / 50) * 50, Math.ceil(total / 100) * 100, Math.ceil(total / 200) * 200, 500, 1000].filter((v) => v >= total))].slice(0, 5);
    modal(`<h2>Cobro en efectivo</h2><div class="row between"><span class="muted">Total</span><span class="disp" style="font-size:28px;font-weight:700">${mxn(total)}</span></div>
      <label class="field">El cliente entrega<input id="rec" type="number" min="0" step="0.5" inputmode="decimal" value="${total}"></label>
      <div class="chips">${sug.map((v) => `<button class="chip" data-sug="${v}">${mxn(v)}</button>`).join('')}</div>
      <div class="row between"><span class="muted">Cambio</span><span id="cambio" class="disp" style="font-size:28px;font-weight:700">${mxn(0)}</span></div>
      <div class="row"><button class="btn" id="rec-no">Regresar</button><button class="btn primary big" id="rec-si" style="flex-grow:1">Confirmar cobro</button></div>`);
    const inp = $('#rec');
    const upd = () => { const v = Number(inp.value) || 0; $('#cambio').textContent = mxn(Math.max(0, v - total)); $('#rec-si').disabled = v < total; };
    inp.oninput = upd; inp.select(); upd();
    $('#modal').querySelectorAll('[data-sug]').forEach((b) => (b.onclick = () => { inp.value = b.dataset.sug; upd(); }));
    inp.onkeydown = (e) => { if (e.key === 'Enter' && !$('#rec-si').disabled) $('#rec-si').click(); };
    $('#rec-no').onclick = () => { cerrarModal(); resolve(null); };
    $('#rec-si').onclick = () => { cerrarModal(); resolve(Number(inp.value)); };
  });
}

async function verVentasTurno(paraCancelar = false) {
  try {
    const v = await api('pos_ventas_turno', { p_token: S.sesion.token });
    const filas = v.map((x) => `<tr><th scope="row">#${x.folio}</th><td>${hora(x.creado_en)}</td><td>${esc(x.metodo)}</td>
      <td class="r">${x.estado === 'cancelada' ? `<s>${mxn(x.total)}</s>` : mxn(x.total)}</td>
      <td class="r">${paraCancelar && x.estado === 'pagada' ? `<button class="btn danger" style="min-height:36px;padding:6px 10px" data-cancelar="${x.folio}">Cancelar</button>` : (x.estado === 'cancelada' ? '<span class="small muted">Cancelada</span>'
        : `<div class="row" style="gap:6px;justify-content:flex-end"><button class="btn" style="min-height:36px;padding:6px 10px" data-ticket="${x.folio}">Ticket</button><button class="btn" style="min-height:36px;padding:6px 10px" data-devolver="${x.folio}">Devolver</button></div>`)}</td></tr>
      <tr><td colspan="5" class="small muted" style="padding-top:0">${x.lineas.map((l) => `${Number(l.cantidad)} × ${esc(l.descripcion)}`).join(' · ')}${Number(x.devuelto) > 0 ? ` · <b>devuelto ${mxn(x.devuelto)}</b>` : ''}${x.cliente ? ` · fiado a ${esc(x.cliente)}` : ''}</td></tr>`).join('');
    S.ventasTurno = v;
    modal(`<h2>${paraCancelar ? '¿Qué ticket quieres cancelar?' : 'Ventas de tu turno'}</h2>${paraCancelar ? '<p class="muted" style="margin:0">Solo tickets de tu turno. Para una venta anterior usa Devolver producto.</p>' : ''}
      ${v.length ? `<table class="t"><thead><tr><th scope="col">Ticket</th><th scope="col">Hora</th><th scope="col">Pago</th><th scope="col" class="r">Total</th><th scope="col"><br></th></tr></thead><tbody>${filas}</tbody></table>` : '<div class="empty">Aún no hay ventas en este turno.</div>'}
      <button class="btn" data-act="cerrar">Cerrar</button>`);
  } catch (e) { showErr(e); }
}

// ---------- Devolver un producto de un ticket (sin esperar al dueño; queda registrado y se avisa) ----------
async function devolverProducto() {
  let v = [];
  try { v = await api('pos_ventas_turno', { p_token: S.sesion.token }); } catch (e) { return showErr(e); }
  const pagadas = v.filter((x) => x.estado === 'pagada').slice(0, 8);
  modal(`<h2>Devolver producto</h2><p class="muted" style="margin:0">Elige el ticket de la compra. Queda registrado con tu nombre y los dueños reciben un aviso.</p>
    ${pagadas.length ? `<div class="stack" style="gap:6px">${pagadas.map((x) => `<button class="btn" style="justify-content:space-between" data-devticket="${x.folio}"><span>#${x.folio} · ${hora(x.creado_en)}</span><span>${mxn(x.total)}</span></button>`).join('')}</div>` : ''}
    <label class="field">¿Es de otro turno? Número de ticket<input id="dv-folio" type="number" min="1" inputmode="numeric"></label>
    <div class="row"><button class="btn" data-act="cerrar">Cancelar</button><button class="btn primary" id="dv-buscar" style="flex-grow:1">Buscar ticket</button></div>`);
  $('#dv-buscar').onclick = () => { const n = Number($('#dv-folio').value); if (!(n > 0)) return toast('Escribe el número de ticket.', true); elegirDevolucion(n); };
  $('#modal').querySelectorAll('[data-devticket]').forEach((b) => (b.onclick = () => elegirDevolucion(Number(b.dataset.devticket))));
}
async function elegirDevolucion(folio) {
  let t;
  try { t = await api('pos_ticket', { p_token: S.sesion.token, p_folio: folio }); } catch (e) { return showErr(e); }
  const lineas = t.lineas.filter((l) => Number(l.quedan) > 0);
  if (!lineas.length) return toast(`Del ticket #${folio} ya no queda nada por devolver.`, true);
  modal(`<h2>Ticket #${t.folio}</h2><p class="muted" style="margin:0">${fechaHora(t.creado_en)} · pagado con ${esc(t.metodo)}. ¿Qué regresa el cliente?</p>
    <table class="t"><thead><tr><th scope="col">Producto</th><th scope="col" class="r">Precio</th><th scope="col" class="r">Devuelve</th></tr></thead><tbody>
    ${lineas.map((l, i) => `<tr><th scope="row" style="font-weight:600">${esc(l.nombre)}<div class="small muted">Compró ${Number(l.vendidas)}${Number(l.devueltas) ? `, ya devolvió ${Number(l.devueltas)}` : ''}</div></th><td class="r">${mxn(l.precio)}</td>
      <td class="r"><input class="n" type="number" min="0" max="${Number(l.quedan)}" step="1" value="0" data-dvi="${i}" aria-label="Piezas que devuelve de ${esc(l.nombre)}" style="width:72px"></td></tr>`).join('')}
    </tbody></table>
    <label class="field">Motivo de la devolución<input id="dv-motivo" type="text" maxlength="200"></label>
    <div class="row"><button class="btn" data-act="cerrar">Cancelar</button><button class="btn primary" id="dv-ok" style="flex-grow:1">Registrar devolución</button></div>`);
  $('#dv-ok').onclick = async () => {
    const motivo = $('#dv-motivo').value.trim();
    const elegidas = [...$('#modal').querySelectorAll('[data-dvi]')].map((i) => ({ l: lineas[+i.dataset.dvi], n: Number(i.value) })).filter((x) => x.n > 0);
    if (!elegidas.length) return toast('Pon cuántas piezas regresa el cliente.', true);
    if (elegidas.some((x) => x.n > Number(x.l.quedan) || !Number.isInteger(x.n))) return toast('Revisa las cantidades.', true);
    if (!motivo) return toast('Escribe el motivo.', true);
    cerrarModal();
    let total = 0;
    for (const x of elegidas) {
      try { const r = await api('pos_devolver_producto', { p_token: S.sesion.token, p_venta: t.folio, p_producto: x.l.producto_id, p_cantidad: x.n, p_motivo: motivo }); total += Number(r.importe); }
      catch (e) { showErr(e); break; }
    }
    // Mixto se regresa en efectivo; fiado se descuenta de la cuenta del cliente
    const met = t.metodo === 'mixto' ? 'efectivo' : t.metodo;
    if (total > 0) toast(met === 'efectivo' ? `Devolución registrada. Regresa ${mxn(total)} al cliente.` : met === 'fiado' ? `Devolución registrada: se descontaron ${mxn(total)} de la cuenta del cliente.` : `Devolución registrada por ${mxn(total)}. Regrésalo por ${met}.`);
    refrescar();
  };
}

async function solicitar(tipo, datos, motivo) {
  try {
    const r = await api('pos_solicitar', { p_token: S.sesion.token, p_tipo: tipo, p_datos: datos, p_motivo: motivo });
    if (r && r.cancelada) toast(Number(r.efectivo ?? (r.metodo === 'efectivo' ? r.total : 0)) > 0 ? `Ticket cancelado. Regresa ${mxn(r.efectivo ?? r.total)} en efectivo al cliente.` : r.metodo === 'fiado' ? 'Ticket cancelado: salió de la cuenta del cliente.' : 'Ticket cancelado. Los dueños reciben un aviso.');
    else toast('Solicitud enviada a los dueños');
    await refrescar();
  } catch (e) { showErr(e); }
}

// ---------- Abrir / cambio / recibir turno ----------
function vistaAbrirTurno() {
  return `<main class="wrap"><section class="card" style="flex:1 1 640px;max-width:900px;margin:0 auto;overflow:hidden">
    <div class="pad" style="border-bottom:1px solid var(--line)"><h1 style="font-size:22px">Abrir turno: cuenta el fondo de caja</h1>
    <p class="muted" style="margin:4px 0 0">Captura cuántas piezas hay de cada billete y moneda. Si no coincide con lo que se dejó en el último cierre, los dueños reciben un aviso.</p></div>
    ${htmlConteo('c-abrir')}
    <div class="pad row between" style="border-top:1px solid var(--line)"><div>Fondo: <b class="disp" style="font-size:24px" id="tot-c-abrir">$0.00</b></div>
    <button class="btn primary big" data-act="abrir-turno">Abrir turno</button></div></section></main>`;
}

let CAMBIO = null; // {paso:1|2|3, tipo, resultado}
function vistaCambio() {
  const p = CAMBIO || { paso: 1, tipo: 'cambio' };
  const pasos = ['Cuenta a ciegas', 'Resultado', p.tipo === 'cierre_dia' ? 'Listo' : 'Recibe el que entra'];
  const steps = `<ol class="steps">${pasos.map((l, i) => `<li class="${i + 1 === p.paso ? 'on' : i + 1 < p.paso ? 'done' : ''}"><i>${i + 1}</i>${l}</li>`).join('')}</ol>`;
  const head = `<header class="top"><div class="brand">${p.tipo === 'cierre_dia' ? 'Cierre del día' : 'Cambio de turno'}</div><div class="meta"><span>Entrega: <b>${esc(S.sesion.usuario.nombre)}</b></span></div>
    ${p.paso === 1 ? `<button class="btn ghost-dark" data-act="cambio-salir">Regresar a la caja</button>` : ''}</header>`;
  if (p.paso === 1) {
    return head + steps + `<main class="wrap"><section class="card" style="flex:1 1 640px;max-width:900px;margin:0 auto;overflow:hidden">
      <div class="pad stack" style="border-bottom:1px solid var(--line);gap:10px"><h1 style="font-size:22px">Cuenta todo el dinero de la caja</h1>
      <p class="muted" style="margin:0">No se muestra cuánto debería haber. Cuenta con calma: después de enviar no se puede corregir.</p>
      <div class="chips"><button class="chip ${p.tipo === 'cambio' ? 'on' : ''}" data-tipo-cierre="cambio">Cambio de turno (entra alguien)</button>
      <button class="chip ${p.tipo === 'cierre_dia' ? 'on' : ''}" data-tipo-cierre="cierre_dia">Cierre del día</button></div></div>
      ${htmlConteo('c-entrega')}
      <div class="pad row between" style="border-top:1px solid var(--line)"><div>Contaste: <b class="disp" style="font-size:24px" id="tot-c-entrega">$0.00</b></div>
      <button class="btn primary big" data-act="entregar">Enviar conteo y firmar</button></div></section></main>`;
  }
  const r = p.resultado; const d = Number(r.diferencia);
  const caja = d === 0 ? `<div class="alert ok"><b class="disp" style="font-size:24px">Caja cuadrada</b><span>No hay diferencia.</span></div>`
    : `<div class="alert ${d < 0 ? 'urgente' : 'aviso'}"><b class="disp" style="font-size:24px">${d < 0 ? 'Faltan ' + mxn(-d) : 'Sobran ' + mxn(d)}</b><span>Queda registrado a nombre de <b>${esc(S.sesion.usuario.nombre)}</b> y se avisa a los dueños.</span></div>`;
  return head + steps + `<main class="wrap"><section class="card pad stack" style="flex:1 1 420px;max-width:560px;margin:0 auto">
    <h1 style="font-size:22px">Resultado del turno</h1>
    <div class="kv"><span class="muted">Fondo inicial</span><span class="r">${mxn(r.fondo_inicial)}</span>
      <span class="muted">+ Ventas en efectivo</span><span class="r">${mxn(r.ventas_efectivo)}</span>
      ${Number(r.abonos) > 0 ? `<span class="muted">+ Abonos de clientes</span><span class="r">${mxn(r.abonos)}</span>` : ''}
      <span class="muted">− Retiros y gastos</span><span class="r">${mxn(r.retiros_gastos)}</span>
      ${Number(r.devoluciones) ? `<span class="muted">− Devoluciones en efectivo</span><span class="r">${mxn(r.devoluciones)}</span>` : ''}
      <b>Debería haber</b><b class="r">${mxn(r.esperado)}</b><b>Se contó</b><b class="r">${mxn(r.contado)}</b></div>
    ${caja}
    ${r.pedidos_vimo && Number(r.pedidos_vimo.pedidos) > 0 ? `<p class="small muted" style="margin:0;font-weight:600">Pedidos de Vimo en este turno: ${r.pedidos_vimo.pedidos} por ${mxn(r.pedidos_vimo.total)}. Salieron del inventario, pero su dinero no entra a esta caja.</p>` : ''}
    ${p.tipo === 'cierre_dia'
      ? `<p class="muted" style="margin:0">El día quedó cerrado. Deja en la caja los ${mxn(r.contado)} contados: el siguiente turno los contará al abrir.</p><button class="btn dark big" data-act="cambio-fin">Terminar</button>`
      : `<p class="muted" style="margin:0">Ahora quien entra cuenta junto contigo y confirma con su PIN que recibe <b>${mxn(r.contado)}</b>.</p><button class="btn dark big" data-act="recibir">Recibe: PIN de quien entra</button>`}
  </section></main>`;
}

function vistaRecibir(t) {
  return `<main class="wrap"><section class="card pad stack" style="max-width:560px;margin:0 auto">
    <span class="label">Turno por recibir</span>
    <h1 style="font-size:22px">${esc(t.cajero)} entregó la caja con ${mxn(t.efectivo_contado)}</h1>
    <p class="muted" style="margin:0">Cuenten juntos el dinero. Si estás de acuerdo, confirma con tu PIN: desde ese momento el dinero queda a tu cargo.</p>
    <button class="btn primary big" data-act="recibir">Recibir turno con mi PIN</button>
    ${S.sesion.usuario.es_dueno ? `<button class="btn" data-vista="tablero">Ver tablero</button>` : ''}
  </section></main>`;
}

async function recibirTurno() {
  const pin = await pedirPin('Quien entra: escribe tu PIN', 'Confirmas que recibes el dinero contado.'); if (!pin) return;
  try {
    const r = await api('pos_recibir_turno', { p_token: S.sesion.token, p_pin_entrante: pin });
    S.sesion = { token: r.token, usuario: r.usuario, negocio: r.negocio }; store.set('sesion', S.sesion);
    CAMBIO = null; S.vista = 'caja'; S.ticket = []; S.precioEsp = null;
    toast(`Turno recibido por ${r.usuario.nombre} con ${mxn(r.fondo)}`); await refrescar();
  } catch (e) { showErr(e); }
}

// ---------- Tablero ----------
async function cargarTablero() {
  try { S.tablero = await api('pos_tablero', { p_token: S.sesion.token }); } catch (e) { if (!(e instanceof SinRed)) showErr(e); }
  if (S.vista === 'tablero' && !$('#modal').innerHTML) render();
}
function vistaTablero() {
  const T = S.tablero;
  if (!T) { cargarTablero(); return barraSuperior() + `<div class="empty">Cargando tablero…</div>`; }
  const t = T.turno;
  const nombreTipo = { cancelacion: 'Cancelación', descuento: 'Descuento', retiro: 'Retiro', gasto: 'Gasto', devolucion: 'Devolución' };
  const pend = T.pendientes.map((s) => `<div class="solic">
      <div class="row" style="gap:8px"><span class="badge" style="background:var(--coral)">Por autorizar</span><span class="small muted" style="font-weight:700">${hora(s.creado_en)}</span></div>
      <div class="stack" style="gap:2px"><b style="font-size:16px">${nombreTipo[s.tipo]} ${s.tipo === 'cancelacion' ? `del ticket #${s.datos.venta_id} · ${mxn(s.datos.total)}` : s.tipo === 'devolucion' ? `del ticket #${s.datos.venta_id} · ${mxn(s.datos.monto)}${(s.datos.lineas || []).length ? ' · ' + s.datos.lineas.map((l) => `${Number(l.cantidad)} × ${esc(l.descripcion || '')}`).join(', ') : ''}` : 'de ' + mxn(s.datos.monto)}</b>
      <span class="small muted" style="font-weight:600">${esc(s.solicito)} · “${esc(s.motivo)}”</span></div>
      ${s.puedo_aprobar ? `<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px"><button class="btn outline" data-resolver="${s.id}" data-ok="0">Rechazar</button><button class="btn dark" data-resolver="${s.id}" data-ok="1">Aprobar</button></div>`
        : `<span class="small muted" style="font-weight:600">La pediste tú: la debe aprobar el otro dueño.</span>`}</div>`).join('');
  const alertas = T.alertas.slice(0, 14).map((a) => `<div class="ev ${a.nivel}"><i></i><div class="stack" style="gap:2px"><b>${esc(a.titulo)}</b><span>${esc(a.detalle || '')}</span><span>${fechaHora(a.creado_en)}</span></div></div>`).join('');
  const faltMes = T.diferencias_mes.reduce((a, d) => a + Number(d.faltante), 0);
  const dif = T.diferencias_mes.map((d) => `<tr><th scope="row" style="font-weight:800">${esc(d.nombre)}</th><td class="r">${d.turnos}</td><td class="r" style="font-weight:800;color:${d.faltante > 0 ? 'var(--red)' : 'inherit'}">${mxn(d.faltante)}</td><td class="r">${mxn(d.sobrante)}</td></tr>`).join('');
  const turnos = T.turnos_recientes.map((x) => `<tr><th scope="row" style="font-weight:800">${esc(x.cajero)}</th><td>${fechaHora(x.entregado_en)}</td><td>${x.tipo === 'cierre_dia' ? 'Cierre del día' : 'Pasó a ' + esc(x.recibio || '…')}</td><td class="r">${mxn(x.contado)}</td><td class="r" style="font-weight:800;color:${Number(x.diferencia) < 0 ? 'var(--red)' : Number(x.diferencia) > 0 ? 'var(--amber)' : 'var(--green)'}">${Number(x.diferencia) === 0 ? 'Cuadró' : mxnSigno(x.diferencia)}</td></tr>`).join('');
  return barraSuperior() + `<main class="wrap">
    <section class="sec stack">
      <div class="hero">
        ${t ? `<span class="label" style="color:var(--ink)">Efectivo esperado en caja</span>
          <div class="big">${mxn(t.efectivo_esperado)}</div>
          <span style="font-weight:700">${esc(t.cajero)} · desde ${hora(t.abierto_en)}${t.estado === 'entregando' ? ' · entregando turno' : ''}</span>
          <div class="mini"><div>Fondo<b>${mxn(t.fondo_inicial)}</b></div><div>Efectivo<b>+${mxn(Number(t.ventas_efectivo) + Number(t.abonos || 0))}</b></div><div>Retiros y devol.<b>−${mxn(Number(t.retiros_gastos) + Number(t.devoluciones || 0))}</b></div></div>`
        : `<span class="label" style="color:var(--ink)">Caja</span><div class="big" style="font-size:38px">Cerrada</div><span style="font-weight:700">El siguiente turno contará el fondo al abrir.</span>`}
      </div>
      ${pend ? `<div class="stack" style="gap:10px">${pend}</div>` : ''}
      <div class="tiles">
        <div class="tile"><span class="small muted">Ventas de hoy</span><span class="v">${mxn(T.hoy.total)}</span><span class="small muted">${T.hoy.tickets} tickets</span></div>
        <div class="tile"><span class="small muted">En efectivo</span><span class="v">${mxn(T.hoy.efectivo)}</span></div>
        <div class="tile"><span class="small muted">Tarjeta y transferencia</span><span class="v">${mxn(Number(T.hoy.tarjeta) + Number(T.hoy.transferencia))}</span></div>
        ${Number(T.hoy.fiado) > 0 || Number(T.fiado_saldo) > 0 ? `<div class="tile"><span class="small muted">Fiado</span><span class="v">${mxn(Math.max(0, Number(T.fiado_saldo)))}</span><span class="small muted">te deben · hoy se fió ${mxn(T.hoy.fiado)}</span></div>` : ''}
        ${T.vimo_hoy ? `<div class="tile"><span class="small muted">Pedidos de Vimo</span><span class="v">${mxn(T.vimo_hoy.total)}</span><span class="small muted">${T.vimo_hoy.pedidos} ${Number(T.vimo_hoy.pedidos) === 1 ? 'pedido' : 'pedidos'} · no entran a la caja</span></div>` : ''}
        ${tileMetaTablero(T)}
        <div class="tile" style="background:var(--rosa)"><span class="small">Faltante del mes</span><span class="v">${faltMes ? '−' + mxn(faltMes) : mxn(0)}</span><span class="small">${T.hoy.canceladas} ${Number(T.hoy.canceladas) === 1 ? 'cancelación' : 'cancelaciones'} hoy</span></div>
      </div>
      <div class="stack" style="gap:8px"><span class="label">Diferencias de caja del mes</span>
        <div class="card" style="overflow-x:auto">${dif ? `<table class="t"><thead><tr><th scope="col" style="width:40%">Persona</th><th scope="col" class="r" style="width:16%">Turnos</th><th scope="col" class="r" style="width:22%">Faltante</th><th scope="col" class="r" style="width:22%">Sobrante</th></tr></thead><tbody>${dif}</tbody></table>` : '<div class="empty">Sin turnos entregados este mes.</div>'}</div></div>
      <div class="stack" style="gap:8px"><span class="label">Últimos turnos</span>
        <div class="card" style="overflow-x:auto">${turnos ? `<table class="t" style="min-width:560px"><thead><tr><th scope="col" style="width:20%">Cajero</th><th scope="col" style="width:22%">Entregó</th><th scope="col" style="width:24%">Tipo</th><th scope="col" class="r" style="width:17%">Contado</th><th scope="col" class="r" style="width:17%">Resultado</th></tr></thead><tbody>${turnos}</tbody></table>` : '<div class="empty">Todavía no hay turnos entregados.</div>'}</div></div>
    </section>
    <aside class="side stack">
      <div class="card pad stack" style="gap:4px"><div class="row between"><span class="label">Actividad</span><span class="small muted" style="font-weight:700">Actualizado ${hora(T.actualizado)}</span></div>
        <div class="timeline">${alertas || '<div class="empty">Sin alertas.</div>'}</div></div>
      ${T.top_hoy.length ? `<div class="card pad stack" style="gap:4px"><span class="label">Más vendidos hoy</span>${T.top_hoy.map((x, i) => `<div class="row between" style="padding:9px 0;${i ? 'border-top:1px solid var(--line)' : ''}"><span style="font-weight:700">${esc(x.nombre)}</span><span class="muted" style="font-weight:700">${Number(x.cantidad)} · ${mxn(x.importe)}</span></div>`).join('')}</div>` : ''}
    </aside></main>`;
}

// ---------- Metas de venta (solo dueño) ----------
// Metas diarias del plan de negocios del Modelorama ("Metas mes a mes", 10 dic 2026). El dueño las cambia en "Ajustar metas".
const METAS_PLAN = [2500, 2800, 3600, 4000, 4400, 4800, 5100, 5400, 5600, 5800, 6000, 6500];
const DIAS_SEM = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const MT = { data: null, dias: {}, mes: null, cargando: false, error: null };
const pesos = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-MX');
const fUTC = (iso) => new Date(iso + 'T00:00:00Z');
const isoUTC = (d) => d.toISOString().slice(0, 10);
const sumarDias = (iso, n) => { const d = fUTC(iso); d.setUTCDate(d.getUTCDate() + n); return isoUTC(d); };
function sumarMeses(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const ult = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return isoUTC(new Date(Date.UTC(y, m - 1 + n, Math.min(d, ult))));
}
const fechaCorta = (iso) => fUTC(iso).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fechaDia = (iso) => fUTC(iso).toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const hoyLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function mesDelPlan(cfg, f) { if (!cfg || f < cfg.inicio) return 0; let n = 1; while (sumarMeses(cfg.inicio, n) <= f && n < 600) n++; return n; }
// Meta de cada día del mes n del plan. El reparto por día de la semana mueve la meta entre días sin cambiar la del mes.
function metasDelMes(cfg, n) {
  const ini = sumarMeses(cfg.inicio, n - 1), fin = sumarDias(sumarMeses(cfg.inicio, n), -1);
  const base = cfg.diarias && cfg.diarias[n - 1] != null ? Number(cfg.diarias[n - 1]) : null;
  const sem = Array.isArray(cfg.semana) && cfg.semana.length === 7 ? cfg.semana.map(Number) : [100, 100, 100, 100, 100, 100, 100];
  const dias = []; for (let f = ini; f <= fin; f = sumarDias(f, 1)) dias.push(f);
  const peso = (f) => sem[(fUTC(f).getUTCDay() + 6) % 7];
  const sp = dias.reduce((a, f) => a + peso(f), 0);
  const metas = {}; dias.forEach((f) => { metas[f] = base == null ? null : Math.round((base * dias.length * peso(f)) / sp); });
  const total = base == null ? null : dias.reduce((a, f) => a + metas[f], 0);
  return { n, ini, fin, dias, metas, base, total };
}
function metaDeHoy(cfg, hoy) { const n = mesDelPlan(cfg, hoy); return n ? metasDelMes(cfg, n).metas[hoy] : null; }
async function cargarMetas(silencioso) {
  if (MT.cargando) return; MT.cargando = true;
  try {
    let hoy = hoyLocal();
    let r = await api('pos_metas', { p_token: S.sesion.token, p_desde: hoy, p_hasta: hoy });
    hoy = r.hoy; const cfg = r.metas;
    if (cfg && cfg.inicio) {
      const nHoy = mesDelPlan(cfg, hoy);
      const n = MT.mes || Math.max(1, nHoy);
      const M = metasDelMes(cfg, n);
      const hasta = M.fin < hoy ? M.fin : hoy;
      const desde = sumarDias(M.ini, -1);
      if (hasta >= desde) r = await api('pos_metas', { p_token: S.sesion.token, p_desde: desde, p_hasta: hasta });
    }
    MT.data = r; MT.dias = {}; (r.dias || []).forEach((x) => { MT.dias[x.fecha] = x; }); MT.error = null;
  } catch (e) { MT.error = e; if (!silencioso && !(e instanceof SinRed)) showErr(e); }
  MT.cargando = false;
  if ((S.vista === 'metas' || S.vista === 'tablero') && !$('#modal').innerHTML) render();
}
const ventaDia = (f) => { const x = MT.dias[f]; return x ? Number(x.caja) + Number(x.vimo) : 0; };
// Diferencia contra la meta, en pesos y porcentaje, con su color
function contraMeta(venta, meta) {
  const dif = venta - meta, pct = meta > 0 ? Math.round((venta / meta) * 100) : 0;
  const abajo = meta > 0 ? Math.round((-dif / meta) * 100) : 0;
  return { dif, pct, abajo, ok: dif >= 0, color: dif >= 0 ? 'var(--green)' : 'var(--red)' };
}
const barraMeta = (pct, color = 'var(--ink)') => `<div style="height:10px;border-radius:99px;background:rgba(31,28,36,.12);overflow:hidden"><div style="height:100%;width:${Math.max(0, Math.min(100, pct))}%;background:${color};border-radius:99px"></div></div>`;

function tileMetaTablero(T) {
  const cfg = MT.data && MT.data.metas;
  if (!MT.data && !MT.error) { cargarMetas(true); return ''; }
  if (!cfg || !cfg.inicio) return `<button class="tile" data-vista="metas" style="border:0;text-align:left;background:var(--crema)"><span class="small muted">Metas de venta</span><span class="v" style="font-size:20px">Fijar metas ›</span><span class="small muted">Meta diaria y cuánto faltó</span></button>`;
  const meta = metaDeHoy(cfg, MT.data.hoy);
  if (meta == null) return `<button class="tile" data-vista="metas" style="border:0;text-align:left;background:var(--crema)"><span class="small muted">Metas de venta</span><span class="v" style="font-size:20px">Ver metas ›</span><span class="small muted">${MT.data.hoy < cfg.inicio ? 'El plan arranca el ' + fechaCorta(cfg.inicio) : 'Sin meta para este mes'}</span></button>`;
  const v = Number(T.hoy.total) + Number((T.vimo_hoy && T.vimo_hoy.total) || 0); const c = contraMeta(v, meta);
  return `<button class="tile" data-vista="metas" style="border:0;text-align:left;background:var(--crema)"><span class="small muted">Meta de hoy ${pesos(meta)}</span><span class="v">${c.pct}%</span>${barraMeta(c.pct, c.ok ? 'var(--green)' : 'var(--sol)')}<span class="small muted">${c.ok ? 'Meta cumplida' : 'Faltan ' + pesos(-c.dif)} · ver metas ›</span></button>`;
}

function vistaMetas() {
  if (!MT.data) { if (!MT.cargando) cargarMetas(); return barraSuperior() + `<div class="empty">Cargando metas…</div>`; }
  const D = MT.data, cfg = D.metas, hoy = D.hoy;
  const ajustar = `<button class="btn" data-act="metas-ajustar">Ajustar metas</button>`;
  if (!cfg || !cfg.inicio) {
    return barraSuperior() + `<main class="wrap"><section class="sec stack" style="max-width:760px;margin:0 auto">
      <div class="hero"><span class="label" style="color:var(--ink)">Metas de venta</span><div class="big" style="font-size:34px">Todavía no hay metas</div>
      <span style="font-weight:700">Fija el día en que empieza el mes 1 del plan. Las metas diarias ya vienen del plan de negocios: ${pesos(METAS_PLAN[0])} diarios el mes 1, ${pesos(METAS_PLAN[1])} el mes 2 y así hasta ${pesos(METAS_PLAN[11])} el mes 12.</span>
      <div><button class="btn dark" data-act="metas-ajustar">Fijar metas</button></div></div></section></main>`;
  }
  const nHoy = mesDelPlan(cfg, hoy);
  const n = MT.mes || Math.max(1, nHoy);
  const M = metasDelMes(cfg, n);
  const nMax = Math.max((cfg.diarias || []).length, nHoy, 1);
  const nav = `<div class="row" style="gap:6px"><button class="btn" data-act="metas-ant" ${n <= 1 ? 'disabled' : ''} aria-label="Mes anterior">‹</button><button class="btn" data-act="metas-sig" ${n >= nMax ? 'disabled' : ''} aria-label="Mes siguiente">›</button>${ajustar}</div>`;
  const cab = `<div class="row between"><div class="stack" style="gap:2px"><h1 style="font-size:24px">Metas de venta</h1><span class="muted" style="font-weight:700">Mes ${n} del plan · ${fechaCorta(M.ini)} al ${fechaCorta(M.fin)}</span></div>${nav}</div>`;
  if (nHoy === 0 && !MT.mes) {
    return barraSuperior() + `<main class="wrap"><section class="sec stack">${cab}
      <div class="hero"><span class="label" style="color:var(--ink)">Todavía no arranca</span><div class="big" style="font-size:34px">El plan empieza el ${fechaCorta(cfg.inicio)}</div>
      <span style="font-weight:700">Ese día la meta es de ${M.base != null ? pesos(M.metas[cfg.inicio]) : 'sin definir'}, y la del mes 1 suma ${M.total != null ? pesos(M.total) : 'sin definir'}.</span></div></section></main>`;
  }
  if (M.base == null) {
    return barraSuperior() + `<main class="wrap"><section class="sec stack">${cab}<div class="card pad"><div class="empty">El mes ${n} no tiene meta. Agrégala en Ajustar metas.</div></div></section></main>`;
  }
  const hasta = M.fin < hoy ? M.fin : hoy;
  const pasados = M.dias.filter((f) => f <= hasta);
  const cerrados = pasados.filter((f) => f < hoy);
  const vendidoMes = pasados.reduce((a, f) => a + ventaDia(f), 0);
  const metaCerrados = cerrados.reduce((a, f) => a + M.metas[f], 0), ventaCerrados = cerrados.reduce((a, f) => a + ventaDia(f), 0);
  const cumplidos = cerrados.filter((f) => ventaDia(f) >= M.metas[f]).length;
  const mesC = contraMeta(vendidoMes, M.total);
  const bloques = [];
  // Ayer
  const ayer = sumarDias(hoy, -1);
  if (n === nHoy && ayer >= cfg.inicio) {
    const mAyer = metaDeHoy(cfg, ayer);
    if (mAyer != null) {
      const v = ventaDia(ayer), c = contraMeta(v, mAyer);
      bloques.push(`<div class="hero" style="background:${c.ok ? 'var(--green-bg)' : 'var(--rosa)'}"><span class="label" style="color:var(--ink)">Ayer, ${fechaDia(ayer)}</span>
        <div class="big" style="font-size:42px">${pesos(v)}</div>
        <span style="font-weight:800;font-size:17px">${c.ok ? `Pasamos la meta de ${pesos(mAyer)} por ${pesos(c.dif)}, ${c.pct - 100}% arriba.` : `La meta era ${pesos(mAyer)}. Faltaron ${pesos(-c.dif)}, ${c.abajo}% abajo.`}</span>
        <div class="mini"><div>Meta<b>${pesos(mAyer)}</b></div><div>Cierre<b>${pesos(v)}</b></div><div>${c.ok ? 'Arriba' : 'Faltó'}<b style="color:${c.color}">${c.ok ? '+' : '−'}${pesos(Math.abs(c.dif))}</b></div></div></div>`);
    }
  }
  // Hoy
  if (n === nHoy) {
    const mHoy = M.metas[hoy], v = ventaDia(hoy), c = contraMeta(v, mHoy);
    bloques.push(`<div class="card pad stack" style="gap:8px"><div class="row between"><span class="label">Hoy, ${fechaDia(hoy)} · en curso</span><span class="small muted" style="font-weight:700">Actualizado ${hora(D.actualizado)}</span></div>
      <div class="row between" style="align-items:baseline"><span class="disp" style="font-size:34px">${pesos(v)}</span><span class="muted" style="font-weight:800">de ${pesos(mHoy)} · ${c.pct}%</span></div>
      ${barraMeta(c.pct, c.ok ? 'var(--green)' : 'var(--sol)')}
      <span style="font-weight:700">${c.ok ? `Meta cumplida, vamos ${pesos(c.dif)} arriba.` : `Faltan ${pesos(-c.dif)} para la meta de hoy.`}</span></div>`);
  }
  // Mes
  const restantes = M.dias.filter((f) => f >= hoy).length;
  const falta = Math.max(0, M.total - vendidoMes);
  const porDia = restantes ? falta / restantes : 0;
  const ritmo = contraMeta(ventaCerrados, metaCerrados);
  const terminado = M.fin < hoy;
  bloques.push(`<div class="card pad stack" style="gap:10px"><span class="label">${terminado ? `Cómo cerró el mes ${n}` : hoy < M.ini ? `Meta del mes ${n}` : `Mes ${n} hasta hoy`}</span>
    <div class="row between" style="align-items:baseline"><span class="disp" style="font-size:30px">${pesos(vendidoMes)}</span><span class="muted" style="font-weight:800">de ${pesos(M.total)} · ${mesC.pct}%</span></div>
    ${barraMeta(mesC.pct, mesC.ok ? 'var(--green)' : 'var(--ink)')}
    <div class="tiles">
      ${cerrados.length ? `<div class="tile" style="background:var(--soft);box-shadow:none"><span class="small muted">Contra lo que debíamos llevar</span><span class="v" style="color:${ritmo.color}">${ritmo.ok ? '+' : '−'}${pesos(Math.abs(ritmo.dif))}</span><span class="small muted">${ritmo.ok ? `${ritmo.pct - 100}% arriba` : `${ritmo.abajo}% abajo`} de ${pesos(metaCerrados)} en ${cerrados.length} ${cerrados.length === 1 ? 'día' : 'días'}</span></div>` : ''}
      ${cerrados.length ? `<div class="tile" style="background:var(--soft);box-shadow:none"><span class="small muted">Días con meta cumplida</span><span class="v">${cumplidos} de ${cerrados.length}</span></div>` : ''}
      ${!terminado && restantes ? `<div class="tile" style="background:var(--soft);box-shadow:none"><span class="small muted">Para llegar a la meta del mes</span><span class="v">${falta > 0 ? pesos(porDia) : 'Lograda'}</span><span class="small muted">${falta > 0 ? `diarios en los ${restantes} ${restantes === 1 ? 'día que queda' : 'días que quedan'}${hoy >= M.ini ? ', contando hoy' : ''}` : `vamos ${pesos(vendidoMes - M.total)} arriba`}</span></div>` : ''}
    </div></div>`);
  const filas = [...pasados].reverse().map((f) => {
    const v = ventaDia(f), m = M.metas[f], c = contraMeta(v, m), x = MT.dias[f] || {}, enCurso = f === hoy;
    return `<tr><th scope="row" style="font-weight:800;white-space:nowrap">${enCurso ? 'Hoy' : fechaDia(f)}</th><td class="r">${pesos(m)}</td>
      <td class="r" style="font-weight:800">${pesos(v)}${Number(x.vimo) ? `<div class="small muted" style="font-weight:600">Vimo ${pesos(x.vimo)}</div>` : ''}</td>
      <td class="r" style="font-weight:800;color:${enCurso ? 'var(--muted)' : c.color}">${c.dif >= 0 ? '+' : '−'}${pesos(Math.abs(c.dif))}</td>
      <td class="r" style="min-width:96px"><div style="font-weight:800;color:${enCurso ? 'var(--muted)' : c.color}">${c.pct}%</div>${barraMeta(c.pct, enCurso ? 'var(--line2)' : c.ok ? 'var(--green)' : 'var(--coral)')}</td></tr>`;
  }).join('');
  const tabla = `<div class="stack" style="gap:8px"><span class="label">Día por día</span><div class="card" style="overflow-x:auto">${filas ? `<table class="t" style="min-width:520px"><thead><tr><th scope="col">Día</th><th scope="col" class="r">Meta</th><th scope="col" class="r">Cierre</th><th scope="col" class="r">Diferencia</th><th scope="col" class="r">De la meta</th></tr></thead><tbody>${filas}</tbody></table>` : '<div class="empty">Este mes todavía no empieza.</div>'}</div>
    <p class="small muted" style="margin:0;font-weight:600">El cierre de cada día suma lo cobrado en caja y los pedidos de Vimo que salieron, de las 12 am a las 11:59 pm. Las ventas canceladas no cuentan y las devoluciones se restan.</p></div>`;
  return barraSuperior() + `<main class="wrap"><section class="sec stack">${cab}${bloques.join('')}${graficasMetas(M, hoy)}${tabla}</section></main>`;
}

// Gráficas del mes: cierre de cada día contra su meta, y lo acumulado contra la meta acumulada.
const ticksPesos = (max) => { const paso = [500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000, 100000].find((p) => max / p <= 5) || 200000; const t = []; for (let v = 0; v <= max + paso * 0.001; v += paso) t.push(v); if (t[t.length - 1] < max) t.push(t[t.length - 1] + paso); return t; };
const ejePesos = (v) => (v >= 10000 ? Math.round(v / 1000) + 'k' : v.toLocaleString('es-MX'));
function graficasMetas(M, hoy) {
  const W = 680, H = 230, L = 46, R = 58, T = 14, B = 26, pw = W - L - R, ph = H - T - B;
  const dias = M.dias, nd = dias.length, band = pw / nd, bw = Math.min(18, band * 0.62);
  const ventas = dias.map((f) => (f <= hoy ? ventaDia(f) : null));
  const max1 = Math.max(1, ...dias.map((f) => M.metas[f]), ...ventas.map((v) => v || 0));
  const t1 = ticksPesos(max1), y1max = t1[t1.length - 1], y1 = (v) => T + ph - (v / y1max) * ph;
  const xc = (i) => L + band * i + band / 2;
  const grid = (t, y) => t.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)" stroke-width="1"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="var(--muted)">${ejePesos(v)}</text>`).join('');
  const ejeX = dias.map((f, i) => (i === 0 || i === nd - 1 || ((i + 1) % 5 === 0 && nd - 1 - i >= 3) ? `<text x="${xc(i)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="var(--muted)">${Number(f.slice(8))}</text>` : '')).join('');
  const barra = (x, yTop, yBase, w) => { const r = Math.min(4, (yBase - yTop) / 2, w / 2); return `M${x - w / 2},${yBase}V${yTop + r}Q${x - w / 2},${yTop} ${x - w / 2 + r},${yTop}H${x + w / 2 - r}Q${x + w / 2},${yTop} ${x + w / 2},${yTop + r}V${yBase}Z`; };
  const barras = dias.map((f, i) => {
    const v = ventas[i]; const m = M.metas[f];
    const det = `${fechaDia(f)}: ${f === hoy ? 'va en' : 'cerró en'} ${pesos(v || 0)}, meta ${pesos(m)}${v != null ? `, ${v >= m ? 'arriba ' + pesos(v - m) : 'faltó ' + pesos(m - v)}` : ''}`;
    const hit = `<rect x="${L + band * i}" y="${T}" width="${band}" height="${ph}" fill="transparent" data-mdet="${esc(f > hoy ? `${fechaDia(f)}: meta ${pesos(m)}` : det)}"><title>${esc(f > hoy ? `${fechaDia(f)}: meta ${pesos(m)}` : det)}</title></rect>`;
    if (v == null || v <= 0) return hit;
    const color = f === hoy ? 'var(--line2)' : v >= m ? 'var(--green)' : 'var(--coral)';
    return `<path d="${barra(xc(i), y1(v), y1(0), bw)}" fill="${color}"/>` + hit;
  }).join('');
  let paso = ''; dias.forEach((f, i) => { const x0 = L + band * i, x1 = x0 + band, y = y1(M.metas[f]); paso += (i ? `L${x0},${y}` : `M${x0},${y}`) + `L${x1},${y}`; });
  const ultMeta = M.metas[dias[nd - 1]];
  const g1 = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Cierre de cada día contra su meta" style="display:block;font-family:inherit">${grid(t1, y1)}<line x1="${L}" x2="${W - R}" y1="${y1(0)}" y2="${y1(0)}" stroke="var(--line2)" stroke-width="1"/>${barras}<path d="${paso}" fill="none" stroke="var(--muted)" stroke-width="1.5" stroke-dasharray="6 4" pointer-events="none"/><text x="${W - R + 6}" y="${y1(ultMeta) + 4}" font-size="11" font-weight="800" fill="var(--muted)">Meta</text>${ejeX}</svg>`;
  // Diferencia acumulada contra la meta (solo días ya cerrados)
  let acV = 0, acM = 0; const dif = [];
  dias.forEach((f) => { if (f < hoy) { acV += ventaDia(f); acM += M.metas[f]; dif.push(acV - acM); } });
  const nv = dif.length, ult = nv ? dif[nv - 1] : 0, okAc = ult >= 0;
  const lo = Math.min(0, ...dif), hi = Math.max(0, ...dif), span = Math.max(500, hi - lo);
  const paso2 = [100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 50000].find((p) => span / p <= 4) || 100000;
  const y2lo = Math.floor(lo / paso2) * paso2, y2hi = Math.max(paso2, Math.ceil(hi / paso2) * paso2) ;
  const t2 = []; for (let v = y2lo; v <= y2hi; v += paso2) t2.push(v);
  const y2 = (v) => T + ph - ((v - y2lo) / (y2hi - y2lo)) * ph;
  const xr = (i) => L + band * (i + 1);
  const signo = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + ejePesos(Math.abs(Math.round(v)));
  const grid2 = t2.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y2(v)}" y2="${y2(v)}" stroke="var(--line)" stroke-width="1"/><text x="${L - 6}" y="${y2(v) + 4}" text-anchor="end" font-size="11" fill="var(--muted)">${signo(v)}</text>`).join('');
  const puntos = dif.map((v, i) => `<rect x="${L + band * i}" y="${T}" width="${band}" height="${ph}" fill="transparent" data-mdet="${esc(`Al cierre del ${fechaCorta(dias[i])}: ${v >= 0 ? 'arriba' : 'abajo'} de la meta por ${pesos(Math.abs(v))}`)}"><title>${esc(`Al cierre del ${fechaCorta(dias[i])}: ${v >= 0 ? 'arriba' : 'abajo'} de la meta por ${pesos(Math.abs(v))}`)}</title></rect>`).join('');
  const g2 = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Cuánto vamos arriba o abajo de la meta en el mes" style="display:block;font-family:inherit">${grid2}
    <line x1="${L}" x2="${W - R}" y1="${y2(0)}" y2="${y2(0)}" stroke="var(--muted)" stroke-width="1.5" stroke-dasharray="6 4"/><text x="${W - R + 6}" y="${y2(0) + 4}" font-size="11" font-weight="800" fill="var(--muted)">Meta</text>
    ${nv ? `<path d="M${L},${y2(0)}${dif.map((v, i) => `L${xr(i)},${y2(v)}`).join('')}" fill="none" stroke="var(--ink)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${xr(nv - 1)}" cy="${y2(ult)}" r="4.5" fill="var(--ink)" stroke="#fff" stroke-width="2"/><text x="${xr(nv - 1) + 8}" y="${y2(ult) + (Math.abs(y2(ult) - y2(0)) < 14 ? (ult >= 0 ? -8 : 16) : 4)}" font-size="12" font-weight="800" fill="var(--ink)">${signo(ult)}</text>` : ''}
    ${puntos}${ejeX}</svg>`;
  const leyenda = `<div class="row small" style="gap:14px;font-weight:700;color:var(--muted)"><span class="row" style="gap:6px"><i style="width:12px;height:12px;border-radius:3px;background:var(--green)"></i>Llegó a la meta</span><span class="row" style="gap:6px"><i style="width:12px;height:12px;border-radius:3px;background:var(--coral)"></i>No llegó</span><span class="row" style="gap:6px"><i style="width:12px;height:12px;border-radius:3px;background:var(--line2)"></i>Hoy, en curso</span><span class="row" style="gap:6px"><i style="width:16px;border-top:2px dashed var(--muted)"></i>Meta</span></div>`;
  return `<div class="card pad stack" style="gap:10px"><span class="label">Cierre de cada día contra su meta</span>${leyenda}${g1}
      <span class="small muted" id="mt-det" style="font-weight:700;min-height:18px">Toca un día para ver su cierre.</span></div>
    <div class="card pad stack" style="gap:10px"><div class="row between"><span class="label">Arriba o abajo de la meta en el mes</span><span class="small" style="font-weight:800;color:${nv ? (okAc ? 'var(--green)' : 'var(--red)') : 'var(--muted)'}">${nv ? `${okAc ? 'Arriba' : 'Abajo'} ${pesos(Math.abs(ult))} al cierre de ayer` : ''}</span></div>
      <span class="small muted" style="font-weight:600;margin-top:-4px">Suma lo que cada día quedó arriba o abajo de su meta. Si la línea sube, vamos recuperando.</span>${nv ? g2 : '<div class="empty">Todavía no cierra ningún día de este mes.</div>'}</div>`;
}

function modalMetas() {
  const cfg = (MT.data && MT.data.metas) || {};
  const diarias = cfg.diarias && cfg.diarias.length ? cfg.diarias.slice() : METAS_PLAN.slice();
  while (diarias.length < 12) diarias.push(diarias[diarias.length - 1] || 0);
  const sem = Array.isArray(cfg.semana) && cfg.semana.length === 7 ? cfg.semana : [100, 100, 100, 100, 100, 100, 100];
  modal(`<h2>Ajustar metas</h2>
    <label class="field">Día en que empieza el mes 1 del plan<input type="date" id="mt-inicio" value="${esc(cfg.inicio || '')}"></label>
    <div class="stack" style="gap:6px"><div class="row between"><b>Meta diaria de cada mes</b><button class="btn" id="mt-plan" style="min-height:36px;padding:6px 12px">Usar las del plan</button></div>
      <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px">${diarias.map((v, i) => `<label class="field" style="font-size:13px">Mes ${i + 1}<input type="number" inputmode="numeric" min="0" step="50" class="mt-d" value="${Number(v)}"></label>`).join('')}</div></div>
    <div class="stack" style="gap:6px"><b>Reparto por día de la semana</b>
      <span class="small muted" style="font-weight:600">100 es un día normal. Si el sábado vende más, ponle 150; si el lunes vende menos, 70. La meta del mes no cambia, solo se reparte distinto.</span>
      <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px">${DIAS_SEM.map((d, i) => `<label class="field" style="font-size:13px">${d.slice(0, 3)}<input type="number" inputmode="numeric" min="10" max="500" step="10" class="mt-s" value="${Number(sem[i])}"></label>`).join('')}</div></div>
    <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px"><button class="btn" data-act="cerrar">Cancelar</button><button class="btn dark" id="mt-guardar">Guardar metas</button></div>`);
  $('#mt-plan').onclick = () => { document.querySelectorAll('.mt-d').forEach((el, i) => { el.value = METAS_PLAN[i] ?? METAS_PLAN[11]; }); };
  $('#mt-guardar').onclick = async () => {
    const inicio = $('#mt-inicio').value;
    if (!inicio) return toast('Pon el día en que empieza el mes 1', true);
    const d = [...document.querySelectorAll('.mt-d')].map((el) => Math.max(0, Math.round(Number(el.value) || 0)));
    const s = [...document.querySelectorAll('.mt-s')].map((el) => Math.min(500, Math.max(10, Math.round(Number(el.value) || 100))));
    $('#mt-guardar').disabled = true;
    try {
      await api('pos_metas_guardar', { p_token: S.sesion.token, p_metas: { inicio, diarias: d, semana: s } });
      cerrarModal(); toast('Metas guardadas'); MT.data = null; MT.mes = null; render();
    } catch (e) { showErr(e); $('#mt-guardar').disabled = false; }
  };
}



// ---------- Conteo diario guiado (pantalla completa) ----------
const G = { tarea: null, visible: false, hechas: 0, msg: '', enviando: false, codigo: null, fase: null, faltan: 0 };
const esCel = () => window.matchMedia('(max-width: 760px)').matches;
function saludo() { const h = new Date().getHours(); return h < 12 ? 'Buen día' : h < 19 ? 'Buenas tardes' : 'Buenas noches'; }
async function buscarTarea(mostrar) {
  if (!S.sesion || !S.sesion.usuario.es_cajero) return;
  const antes = G.tarea && G.tarea.id;
  try {
    const r = await api('pos_conteo_tarea', { p_token: S.sesion.token });
    G.tarea = r.tarea; G.hechas = r.hechas_hoy; G.fase = r.fase; G.faltan = r.faltan;
  } catch { return; }
  const nueva = G.tarea && G.tarea.id !== antes;
  if (nueva) G.codigo = null;
  // 'auto': se muestra sola en el celular cuando llega la hora del conteo, si no hay una venta en curso
  if (mostrar === true || (mostrar === 'auto' && nueva && esCel() && !S.ticket.length && !$('#modal').innerHTML)) G.visible = !!G.tarea;
  if (!G.tarea) G.visible = false;
  render();
}
// Paso 1: escanear el código para confirmar que tiene el producto en la mano. Paso 2: poner cuántas hay.
function pintarTarea() {
  let el = $('#tarea-fs');
  if (!el) { el = document.createElement('div'); el.id = 'tarea-fs'; document.body.appendChild(el); }
  const clave = !G.visible || !S.sesion || S.ubicBloqueo ? '' : [G.tarea && G.tarea.id, G.tarea && G.tarea.reconteo, G.enviando, G.hechas, G.codigo, G.fase].join('|');
  if (el.dataset.clave === clave && (clave === '' || el.innerHTML)) return;
  el.dataset.clave = clave;
  if (!clave) { el.innerHTML = ''; return; }
  const u = S.sesion.usuario; const t = G.tarea; const nom = esc(u.nombre.split(' ')[0]);
  if (!t) {
    const fin = G.fase === 'terminado';
    el.innerHTML = `<div class="tfs" style="background:var(--green-bg)"><div class="tfs-in">
      <div style="margin:0 auto;width:84px;height:84px;border-radius:26px;background:#fff;display:grid;place-items:center;color:var(--green)"><svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg></div>
      <div class="tfs-saludo">¡Gracias, ${nom}!</div>
      <div class="tfs-prod" style="font-size:clamp(30px,8vw,56px)">${fin ? 'Terminaste el conteo de hoy' : 'Por ahora no hay más conteos'}</div>
      <p class="tfs-sub">Hoy contaste ${G.hechas} ${G.hechas === 1 ? 'producto' : 'productos'}.${fin ? ' Mañana te toca otra lista.' : ''}</p>
      <button class="btn dark big block" data-act="tarea-cerrar">Seguir</button></div></div>`;
    return;
  }
  const p = t.producto;
  const escanear = p.tiene_codigo && G.codigo === null;
  el.innerHTML = `<div class="tfs" role="dialog" aria-modal="true" aria-label="Conteo de inventario"><div class="tfs-in">
    <div class="tfs-saludo">${t.reconteo ? 'Segundo conteo' : `${saludo()}, ${nom}`}</div>
    <div class="tfs-lbl">${t.reconteo ? 'Siempre se cuenta dos veces. Vuelve a contar anaquel, refri y bodega' : escanear ? 'Busca y escanea' : 'Necesitas contar'}</div>
    <div class="tfs-prod">${esc(p.nombre)}</div>
    <p class="tfs-sub">${esc(p.categoria)}${G.faltan ? ` · te faltan ${G.faltan} ${G.faltan === 1 ? 'producto' : 'productos'} hoy` : ''}</p>
    ${escanear ? `
      <button class="btn dark big block" data-act="tarea-escanear" style="height:84px;font-size:22px;gap:12px">${ico('scan')} Escanear código</button>
      <p class="tfs-sub" style="margin-top:-4px">Toma el producto, apunta la cámara al código de barras.</p>
      <button class="tfs-luego" data-act="tarea-sin-codigo">No tiene código o no lo lee</button>`
    : `${G.codigo ? `<p class="tfs-sub" style="color:var(--green);opacity:1">✓ Producto confirmado</p>` : ''}
      <div class="tfs-qty">
        <button data-act="tarea-menos" aria-label="Uno menos">−</button>
        <input id="tarea-n" type="number" inputmode="numeric" min="0" step="1" placeholder="0" aria-label="Piezas contadas" autocomplete="off">
        <button data-act="tarea-mas" aria-label="Uno más">+</button>
      </div>
      <p class="tfs-sub" style="margin-top:-4px">Piezas sueltas, en total. Si no hay ninguna, pon 0. Una vez que das Listo ya no se puede cambiar.</p>
      <button class="btn dark big block" id="tarea-ok" data-act="tarea-listo" ${G.enviando ? 'disabled' : ''}>${G.enviando ? 'Guardando…' : 'Listo'}</button>`}
    ${t.reconteo ? '' : `<button class="tfs-luego" data-act="tarea-cerrar">Ahora no</button>`}
  </div></div>`;
  setTimeout(() => { const i = $('#tarea-n'); if (i && !esCel()) i.focus(); }, 50);
}
async function tareaEscanear() {
  const prod = S.productos.find((x) => x.id === G.tarea.producto.id);
  const leido = await escanear('Escanea: ' + G.tarea.producto.nombre);
  if (!leido) return;
  const norm = (c) => String(c || '').trim().replace(/^0+/, '');
  if (prod && prod.codigo_barras && norm(prod.codigo_barras) !== norm(leido)) {
    const otro = S.productos.find((x) => x.codigo_barras && norm(x.codigo_barras) === norm(leido));
    toast(otro ? `Ese es "${otro.nombre}". Busca ${G.tarea.producto.nombre}.` : 'Ese código no es de este producto. Escanea el correcto.', true);
    return;
  }
  G.codigo = leido; pintarTarea();
}
async function tareaListo() {
  const i = $('#tarea-n'); const v = i ? i.value.trim() : '';
  if (v === '' || !/^\d+(\.\d+)?$/.test(v)) { toast('Escribe cuántas piezas contaste (0 si no hay).', true); if (i) i.focus(); return; }
  if (G.enviando) return; G.enviando = true; pintarTarea();
  try {
    const r = await api('pos_conteo_tarea_registrar', { p_token: S.sesion.token, p_tarea: G.tarea.id, p_cantidad: Number(v), p_codigo: G.codigo || null });
    G.enviando = false;
    if (r.reconteo) { G.tarea = { ...G.tarea, reconteo: true }; G.hechas = r.hechas_hoy; pintarTarea(); return; }
    G.codigo = null; G.fase = r.fase; G.faltan = r.faltan;
    if (!r.tarea) { G.tarea = null; G.hechas = r.hechas_hoy; G.visible = true; return render(); }
    G.tarea = r.tarea; G.hechas = r.hechas_hoy;
    toast('¡Listo! Sigue el siguiente.');
    render();
  } catch (e) {
    G.enviando = false; pintarTarea();
    if (e instanceof SinRed) return toast('Sin internet: el conteo no se guardó. Intenta de nuevo en un momento.', true);
    if (e.code === 'CODIGO') { G.codigo = null; pintarTarea(); }
    showErr(e); if (e.code === 'TAREA') buscarTarea(true);
  }
}

// ---------- Cámara: lector de código de barras y fotos ----------
let libEscaner = null;
function cargarEscaner() {
  if (window.Html5Qrcode) return Promise.resolve();
  if (!libEscaner) libEscaner = new Promise((ok, mal) => { const sc = document.createElement('script'); sc.src = 'escaner.js'; sc.onload = ok; sc.onerror = () => { libEscaner = null; mal(new Error('No se pudo cargar el lector')); }; document.head.appendChild(sc); });
  return libEscaner;
}
function escanear(titulo) {
  return new Promise(async (resolve) => {
    const caja = document.createElement('div');
    caja.className = 'esc-fs';
    caja.innerHTML = `<div class="esc-top"><b>${esc(titulo)}</b><button class="btn" id="esc-x">Cancelar</button></div>
      <div id="esc-lector"></div><p class="esc-ayuda">Acerca el código de barras al recuadro. Se lee solo.</p>`;
    document.body.appendChild(caja);
    let lector = null; let listo = false;
    const fin = async (v) => { if (listo) return; listo = true; try { if (lector) { await lector.stop(); lector.clear(); } } catch {} caja.remove(); resolve(v); };
    $('#esc-x').onclick = () => fin(null);
    try {
      await cargarEscaner();
      const F = window.Html5QrcodeSupportedFormats;
      lector = new window.Html5Qrcode('esc-lector', { verbose: false, formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.ITF], experimentalFeatures: { useBarCodeDetectorIfSupported: true } });
      await lector.start({ facingMode: 'environment' }, { fps: 12, qrbox: (w, h) => ({ width: Math.min(w * 0.85, 340), height: Math.min(h * 0.45, 170) }) },
        (txt) => { if (navigator.vibrate) navigator.vibrate(60); fin(txt); }, () => {});
    } catch (e) {
      toast('No se pudo abrir la cámara. Dale permiso de cámara a este sitio en el navegador.', true); fin(null);
    }
  });
}
// Toma una foto con la cámara y la reduce para que pese poco
function tomarFoto() {
  return new Promise((resolve) => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*'; inp.setAttribute('capture', 'environment');
    inp.onchange = () => {
      const f = inp.files && inp.files[0]; if (!f) return resolve(null);
      const img = new Image(); const url = URL.createObjectURL(f);
      img.onload = () => {
        const max = 1280; const k = Math.min(1, max / Math.max(img.width, img.height));
        const cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height); URL.revokeObjectURL(url);
        let q = 0.7; let d = cv.toDataURL('image/jpeg', q);
        while (d.length > 600000 && q > 0.3) { q -= 0.1; d = cv.toDataURL('image/jpeg', q); }
        resolve(d);
      };
      img.onerror = () => resolve(null); img.src = url;
    };
    inp.click();
  });
}
function verFoto(src, titulo = 'Foto') {
  modal(`<h2>${esc(titulo)}</h2><img src="${src}" alt="${esc(titulo)}" style="width:100%;border-radius:14px;max-height:70vh;object-fit:contain;background:#000"><button class="btn block" data-act="cerrar">Cerrar</button>`);
}


// ---------- Entradas de mercancía ----------
const EN = { lineas: [], proveedor: '', foto: null, enviando: false };
function panelEntradas() {
  const L = CT.entradas || []; const u = S.sesion.usuario;
  const pend = L.filter((e) => e.pendiente);
  const est = (e) => e.estado === 'pendiente' ? '<span class="badge" style="background:var(--amber-bg);color:var(--amber)">Por aprobar</span>'
    : e.estado === 'aprobada' ? '<span class="badge" style="background:var(--green-bg);color:var(--green)">Aprobada</span>' : '<span class="badge" style="background:var(--red-bg);color:var(--red)">Rechazada</span>';
  const fila = (e) => `<div class="lista-item"><div class="check ${e.estado === 'aprobada' ? 'ok' : e.estado === 'rechazada' ? 'mal' : ''}">${ico('caja2')}</div>
      <div style="min-width:0"><b>${esc(e.proveedor || 'Sin proveedor')}</b> ${est(e)}
        <div class="small muted" style="font-weight:600">${esc(e.por)} · ${fechaHora(e.creado_en)} · ${(e.lineas || []).length} productos, ${(e.lineas || []).reduce((a, l) => a + Number(l.cantidad), 0)} piezas${e.nota_revision ? ' · “' + esc(e.nota_revision) + '”' : ''}</div></div>
      ${u.es_dueno && e.pendiente ? `<button class="btn primary" data-entrada="${e.id}">Revisar</button>` : `<button class="btn" data-entrada="${e.id}">Ver</button>`}</div>`;
  return `<div class="card stack" style="gap:0;overflow:hidden"><div class="pad row between" style="padding-bottom:10px"><div><b style="font-size:18px">Entradas de mercancía</b>
      <div class="small muted" style="font-weight:600">${u.es_dueno ? (pend.length ? `${pend.length} por aprobar. El inventario sube hasta que la apruebas.` : 'Nada por aprobar.') : 'Lo que llega del proveedor. Sube al inventario cuando un dueño lo aprueba.'}</div></div>
      <button class="btn sol" data-act="entrada-nueva">Registrar</button></div>
    ${L.slice(0, 8).map(fila).join('')}</div>`;
}
function vistaEntrada() {
  const filas = EN.lineas.map((l, i) => `<div class="lista-item" style="grid-template-columns:minmax(0,1fr) auto auto">
      <div style="min-width:0"><b>${esc(l.nombre)}</b></div>
      <div class="qty"><button data-enmenos="${i}" aria-label="Uno menos">−</button>
        <input data-encant="${i}" type="number" inputmode="numeric" min="1" value="${l.cantidad}" style="width:62px;height:40px;border:0;background:#fff;border-radius:9px;text-align:center;font-weight:800;font-size:18px" aria-label="Cantidad de ${esc(l.nombre)}">
        <button data-enmas="${i}" aria-label="Uno más">+</button></div>
      <button class="iconbtn" data-enquitar="${i}" aria-label="Quitar ${esc(l.nombre)}">×</button></div>`).join('');
  return barraSuperior() + `<main class="wrap"><section class="stack" style="flex:1 1 100%;min-width:0;max-width:720px;margin:0 auto">
    <div class="row between"><h1 style="font-size:24px">Entrada de mercancía</h1><button class="btn" data-act="entrada-salir">Cancelar</button></div>
    <label class="field">Proveedor<input id="en-prov" type="text" list="en-provs" placeholder="Ej. Grupo Modelo, Sabritas" value="${esc(EN.proveedor)}" maxlength="60"></label>
    <datalist id="en-provs"><option value="Grupo Modelo"><option value="Sabritas"><option value="Coca-Cola"><option value="Bimbo"><option value="Barcel"></datalist>
    <div class="row" style="gap:8px"><button class="btn dark big" data-act="entrada-escanear" style="flex:1;gap:10px">${ico('scan')} Escanear producto</button></div>
    <div class="search-wrap">${ico('scan')}<input id="en-buscar" class="search" type="text" placeholder="…o búscalo por nombre" autocomplete="off"></div>
    <div id="en-sug" class="card" style="overflow:hidden;display:none"></div>
    <div class="card" style="overflow:hidden">${filas || '<div class="empty">Escanea cada producto que llegó y pon cuántas piezas.</div>'}</div>
    <div class="card pad stack"><b>Foto del ticket o remisión</b>
      ${EN.foto ? `<img src="${EN.foto}" alt="Foto del ticket" style="width:100%;max-height:260px;object-fit:contain;border-radius:12px;background:var(--soft)">` : ''}
      <button class="btn" data-act="entrada-foto">${EN.foto ? 'Tomar otra foto' : 'Tomar foto del ticket'}</button></div>
    <button class="btn sol big block" data-act="entrada-enviar" ${EN.enviando ? 'disabled' : ''}>${EN.enviando ? 'Enviando…' : 'Enviar para aprobación'}</button>
    <p class="small muted" style="margin:0;text-align:center;font-weight:600">Las piezas suben al inventario cuando un dueño la revisa y aprueba.</p>
  </section></main>`;
}
function enAgregar(p) {
  const l = EN.lineas.find((x) => x.producto_id === p.id);
  if (l) l.cantidad += 1; else EN.lineas.unshift({ producto_id: p.id, nombre: p.nombre, cantidad: 1 });
  toast(`${p.nombre} agregado`); render();
}
async function verEntrada(id) {
  const e = (CT.entradas || []).find((x) => x.id === id); if (!e) return;
  const u = S.sesion.usuario; const revisar = u.es_dueno && e.pendiente;
  const filas = e.lineas.map((l) => `<tr><th scope="row" style="font-weight:600">${esc(l.nombre)}</th>
      <td class="r">${revisar ? `<input data-encorr="${l.producto_id}" type="number" min="0" value="${Number(l.cantidad)}" style="width:76px;height:38px;border:1px solid var(--line2);border-radius:9px;text-align:center;font-weight:800">` : Number(l.cantidad)}</td></tr>`).join('');
  modal(`<h2>${esc(e.proveedor || 'Entrada de mercancía')}</h2>
    <p class="muted" style="margin:0;font-weight:600">${esc(e.por)} · ${fechaHora(e.creado_en)}${e.revisado_por ? ` · revisó ${esc(e.revisado_por)}` : ''}</p>
    <div id="en-fotobox">${e.con_foto ? '<div class="empty">Cargando foto…</div>' : '<div class="alert aviso"><b>Sin foto del ticket</b></div>'}</div>
    <table class="t"><thead><tr><th scope="col">Producto</th><th scope="col" class="r">Piezas</th></tr></thead><tbody>${filas}</tbody></table>
    ${revisar ? `<p class="small muted" style="margin:0">Si algo no coincide con el ticket, corrige la cantidad antes de aprobar (0 lo quita).</p>
      <label class="field">Nota (opcional)<input id="en-nota" type="text" maxlength="120"></label>
      <div class="row"><button class="btn danger" id="en-rech">Rechazar</button><button class="btn primary" id="en-apr" style="flex-grow:1">Aprobar y sumar al inventario</button></div>`
      : '<button class="btn block" data-act="cerrar">Cerrar</button>'}`);
  if (e.con_foto) api('pos_entrada_foto', { p_token: S.sesion.token, p_id: e.id }).then((r) => { const b = $('#en-fotobox'); if (b && r.foto) b.innerHTML = `<img src="${r.foto}" alt="Ticket" data-verfoto="1" style="width:100%;max-height:300px;object-fit:contain;border-radius:12px;background:var(--soft);cursor:zoom-in">`; }).catch(() => {});
  if (!revisar) return;
  const resolver = async (aprobar) => {
    let corr = null;
    if (aprobar) {
      for (const inp of document.querySelectorAll('[data-encorr]')) {
        const l = e.lineas.find((x) => x.producto_id === inp.dataset.encorr);
        if (Number(inp.value) !== Number(l.cantidad)) { corr = corr || {}; corr[inp.dataset.encorr] = Number(inp.value) || 0; }
      }
    }
    const nota = $('#en-nota').value.trim() || null;
    if (!aprobar && !nota) return toast('Escribe por qué la rechazas (la verá el empleado).', true);
    try { const r = await api('pos_entrada_resolver', { p_token: S.sesion.token, p_id: e.id, p_aprobar: aprobar, p_nota: nota, p_lineas: corr });
      cerrarModal(); toast(aprobar ? `Aprobada: +${r.piezas} piezas al inventario` : 'Entrada rechazada'); CT.data = null; render(); } catch (x) { showErr(x); }
  };
  $('#en-apr').onclick = () => resolver(true); $('#en-rech').onclick = () => resolver(false);
}

// ---------- Tareas del trabajador ----------
const TA = { hoy: null, admin: null, cargando: false };
const DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
async function cargarTareas() {
  if (TA.cargando) return; TA.cargando = true;
  try {
    TA.hoy = await api('pos_tareas_hoy', { p_token: S.sesion.token });
    if (S.sesion.usuario.es_dueno) TA.admin = await api('pos_tareas_admin', { p_token: S.sesion.token });
  } catch (e) { if (!(e instanceof SinRed)) showErr(e); }
  TA.cargando = false; if (S.vista === 'tareas') render();
}
function vistaTareas() {
  const u = S.sesion.usuario;
  if (!TA.hoy) { cargarTareas(); return barraSuperior() + '<div class="empty">Cargando…</div>'; }
  const T = TA.hoy.tareas; const hechas = T.filter((t) => t.hecha).length;
  const fila = (t) => `<div class="lista-item"><div class="check ${t.hecha ? 'ok' : t.atrasada ? 'mal' : ''}">${t.hecha ? '✓' : t.hora ? esc(t.hora) : '·'}</div>
      <div style="min-width:0"><b style="${t.hecha ? 'text-decoration:line-through;opacity:.6' : ''}">${esc(t.titulo)}</b>
        <div class="small ${t.atrasada ? '' : 'muted'}" style="font-weight:600;${t.atrasada ? 'color:var(--red)' : ''}">${t.hecha ? `Hecha por ${esc(t.hecha_por)} a las ${hora(t.hecha_en)}` : t.atrasada ? `Atrasada: era antes de las ${esc(t.hora)}` : t.hora ? `Antes de las ${esc(t.hora)}` : 'Durante el día'}${t.detalle ? ' · ' + esc(t.detalle) : ''}</div></div>
      ${t.hecha ? '' : `<button class="btn ${t.atrasada ? 'sol' : 'primary'}" data-tmarcar="${t.id}">${t.requiere_foto ? ico('scan') + ' Foto y listo' : 'Listo'}</button>`}</div>`;
  const semana = TA.hoy.semana.map((d) => `<div class="row between" style="padding:10px 0;border-top:1px solid var(--line);align-items:flex-start"><b style="min-width:90px">${DIAS[new Date(d.dia + 'T12:00').getDay()]} ${Number(d.dia.slice(8))}</b><span class="small" style="font-weight:600;text-align:right">${d.tareas.length ? d.tareas.map(esc).join(' · ') : '<span class="muted">Sin tareas</span>'}</span></div>`).join('');
  return barraSuperior() + `<main class="wrap"><section class="stack" style="flex:1 1 100%;min-width:0;max-width:760px;margin:0 auto">
    <div class="hero" style="background:var(--rosa)"><span class="label" style="color:var(--ink)">Tareas de hoy</span>
      <div class="big" style="font-size:36px">${T.length ? `${hechas} de ${T.length}` : 'Sin tareas hoy'}</div>
      <span style="font-weight:700">${T.length && hechas === T.length ? '¡Todo listo por hoy!' : 'Márcalas cuando las termines. Las que piden foto necesitan una foto de cómo quedó. No se pueden desmarcar.'}</span></div>
    ${T.length ? `<div class="card" style="overflow:hidden">${T.map(fila).join('')}</div>` : ''}
    ${u.es_dueno ? panelTareasDueno() : ''}
    <div class="card pad stack" style="gap:0"><span class="label" style="padding-bottom:6px">Próximos días</span>${semana}</div>
  </section></main>`;
}
function panelTareasDueno() {
  const A = TA.admin; if (!A) return '';
  const dias = []; for (let i = 6; i >= 0; i--) { const d = new Date(A.hoy + 'T12:00'); d.setDate(d.getDate() - i); dias.push(d.toISOString().slice(0, 10)); }
  const H = {}; for (const h of A.historial) H[h.tarea_id + h.dia] = h;
  const activas = A.tareas.filter((t) => t.activo);
  const grid = activas.map((t) => `<div style="min-width:0;font-weight:700;font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t.titulo)}</div>` + dias.map((d) => {
      const h = H[t.id + d]; if (!h || !h.toca) return '<div class="c no">·</div>';
      if (h.hecha) return `<button class="c ${h.a_tiempo ? 'ok' : 'tarde'}" ${h.con_foto ? `data-tfoto="${h.id}"` : ''} title="${esc(h.por)} ${hora(h.en)}">${h.a_tiempo ? '✓' : '⏱'}</button>`;
      return d === A.hoy ? '<div class="c hoy">…</div>' : '<div class="c mal">✗</div>';
    }).join('')).join('');
  const lista = A.tareas.map((t) => `<div class="lista-item" style="${t.activo ? '' : 'opacity:.5'}"><div class="check">${t.hora ? esc(t.hora) : '·'}</div>
      <div style="min-width:0"><b>${esc(t.titulo)}</b><div class="small muted" style="font-weight:600">${t.dias.length === 7 ? 'Diario' : t.dias.slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => DIAS[d]).join(', ')}${t.asignado ? ' · ' + esc(t.asignado) : ''}${t.requiere_foto ? ' · con foto' : ''}${t.activo ? '' : ' · desactivada'}</div></div>
      <button class="btn" data-teditar="${t.id}">Editar</button></div>`).join('');
  return `<div class="card pad stack"><div class="row between"><span class="label">Cumplimiento, últimos 7 días</span><span class="small muted" style="font-weight:700">✓ a tiempo · ⏱ tarde · ✗ no se hizo</span></div>
      ${activas.length ? `<div style="overflow-x:auto"><div class="grid-sem" style="grid-template-columns:minmax(110px,1.6fr) repeat(7,minmax(34px,1fr));min-width:420px">
        <div></div>${dias.map((d) => `<div class="small muted" style="text-align:center;font-weight:800">${DIAS[new Date(d + 'T12:00').getDay()]}<br>${Number(d.slice(8))}</div>`).join('')}${grid}</div></div>` : '<p class="muted" style="margin:0">Todavía no hay tareas.</p>'}
      <p class="small muted" style="margin:0;font-weight:600">Toca una ✓ para ver la foto.</p></div>
    <div class="card" style="overflow:hidden"><div class="pad row between" style="padding-bottom:10px"><b style="font-size:18px">Lista de tareas</b><button class="btn sol" data-act="tarea-nueva">Nueva tarea</button></div>${lista}</div>`;
}
function formTareaDef(t) {
  t = t || { titulo: '', detalle: '', dias: [1, 2, 3, 4, 5, 6, 0], hora: '', requiere_foto: true, asignado_a: null, activo: true };
  const us = (TA.admin && TA.admin.usuarios) || [];
  modal(`<h2>${t.id ? 'Editar tarea' : 'Nueva tarea'}</h2>
    <label class="field">Tarea<input id="td-tit" type="text" maxlength="60" placeholder="Ej. Barrer y trapear" value="${esc(t.titulo)}"></label>
    <label class="field">Indicaciones (opcional)<input id="td-det" type="text" maxlength="160" placeholder="Ej. Incluye bajo los refris" value="${esc(t.detalle || '')}"></label>
    <div class="stack" style="gap:6px"><span style="font-weight:700">Días</span><div class="dias">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label><input type="checkbox" data-tdia="${d}" ${t.dias.includes(d) ? 'checked' : ''}><span>${DIAS[d].slice(0, 2)}</span></label>`).join('')}</div></div>
    <label class="field">Hacerla antes de (opcional)<input id="td-hora" type="time" value="${esc(t.hora || '')}"></label>
    <label class="field">¿Quién?<select id="td-quien"><option value="">Quien esté ese día</option>${us.map((x) => `<option value="${x.id}" ${t.asignado_a === x.id ? 'selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select></label>
    <label class="row" style="font-weight:700"><input type="checkbox" id="td-foto" ${t.requiere_foto ? 'checked' : ''}> Pedir foto de cómo quedó</label>
    ${t.id ? `<label class="row" style="font-weight:700"><input type="checkbox" id="td-activa" ${t.activo ? 'checked' : ''}> Activa</label>` : ''}
    <div class="row"><button class="btn" data-act="cerrar">Cancelar</button><button class="btn primary" id="td-ok" style="flex-grow:1">Guardar</button></div>`);
  $('#td-ok').onclick = async () => {
    const dias = [...document.querySelectorAll('[data-tdia]')].filter((x) => x.checked).map((x) => Number(x.dataset.tdia));
    try {
      await api('pos_tarea_guardar', { p_token: S.sesion.token, p_id: t.id || null, p_titulo: $('#td-tit').value, p_detalle: $('#td-det').value || null,
        p_dias_json: dias, p_hora: $('#td-hora').value || null, p_requiere_foto: $('#td-foto').checked, p_asignado_a: $('#td-quien').value || null,
        p_activo: $('#td-activa') ? $('#td-activa').checked : true });
      cerrarModal(); toast('Tarea guardada'); TA.hoy = null; render();
    } catch (e) { showErr(e); }
  };
}
async function marcarTarea(id) {
  const t = TA.hoy.tareas.find((x) => x.id === id); if (!t) return;
  let foto = null;
  if (t.requiere_foto) { foto = await tomarFoto(); if (!foto) return; }
  modal(`<h2>${esc(t.titulo)}</h2>${foto ? `<img src="${foto}" alt="Foto de la tarea" style="width:100%;max-height:50vh;object-fit:contain;border-radius:12px;background:var(--soft)">` : ''}
    <label class="field">Comentario (opcional)<input id="tm-nota" type="text" maxlength="120"></label>
    <p class="small muted" style="margin:0">Al confirmar ya no se puede desmarcar.</p>
    <div class="row"><button class="btn" data-act="cerrar">Cancelar</button><button class="btn primary" id="tm-ok" style="flex-grow:1">Confirmar, ya quedó</button></div>`);
  $('#tm-ok').onclick = async () => {
    $('#tm-ok').disabled = true;
    try { await api('pos_tarea_marcar', { p_token: S.sesion.token, p_tarea: t.id, p_foto: foto, p_nota: $('#tm-nota').value || null }); cerrarModal(); toast('¡Tarea hecha!'); TA.hoy = null; render(); }
    catch (e) { $('#tm-ok').disabled = false; showErr(e); }
  };
}

// ---------- Inventario: conteo desde el celular ----------
const CT = { data: null, filtro: 'pendientes', cat: '', q: '', reporte: null, historial: null, timers: {}, guardando: new Set() };
async function cargarConteo(conHistorial = false) {
  try {
    CT.data = await api('pos_conteo_actual', { p_token: S.sesion.token });
    CT.entradas = await api('pos_entradas', { p_token: S.sesion.token });
    if (!S.productos.length) { S.productos = await api('pos_productos', { p_token: S.sesion.token }); store.set('productos', S.productos); }
    if (conHistorial && S.sesion.usuario.es_dueno && !CT.data.conteo) {
      CT.historial = await api('pos_conteos_historial', { p_token: S.sesion.token });
      CT.diario = await api('pos_conteo_diario_resumen', { p_token: S.sesion.token });
    }
  } catch (e) { if (!(e instanceof SinRed)) showErr(e); }
  if (S.vista === 'inventario') render();
}
// Actualiza solo el avance, sin redibujar la lista (para no interrumpir a quien escribe)
async function conteoLigero(redibujar = false) {
  if (!CT.data || !CT.data.conteo) return;
  try {
    const d = await api('pos_conteo_actual', { p_token: S.sesion.token });
    if (!d.conteo) { CT.data = d; return render(); }
    CT.data.conteo = d.conteo;
    for (const [pid, l] of Object.entries(d.lineas)) if (!CT.timers[pid] && !CT.guardando.has(pid)) CT.data.lineas[pid] = l;
    if (redibujar) { const box = $('#ct-lista'); if (box && !document.activeElement.classList.contains('cinput')) { const l = productosConteo(); box.innerHTML = l.length ? l.map(filaConteo).join('') : '<div class="empty">¡Todo contado en esta sección!</div>'; } }
    pintarAvance();
  } catch {}
}
function pintarAvance() {
  const k = CT.data.conteo; const el = $('#ct-avance'); if (!el) return;
  const pct = k.total ? Math.round((k.contados / k.total) * 100) : 0;
  el.innerHTML = `<div class="row between"><b style="font-size:20px">${k.contados} de ${k.total} productos</b><span class="muted" style="font-weight:800">${pct}%</span></div>
    <div style="height:12px;border-radius:999px;background:var(--soft);overflow:hidden"><div style="height:100%;width:${pct}%;background:linear-gradient(90deg,var(--amarillo),var(--sol),var(--coral),var(--rosa));transition:width .4s"></div></div>
    <span class="small muted" style="font-weight:600">${k.personas.length ? 'Contando: ' + k.personas.map(esc).join(', ') : 'Nadie ha contado todavía'}</span>`;
}
function productosConteo() {
  const L = (CT.data && CT.data.lineas) || {}; const q = CT.q.trim().toLowerCase();
  let l = S.productos;
  if (q) l = l.filter((p) => p.nombre.toLowerCase().includes(q) || (p.codigo_barras || '') === q || (p.codigo_barras || '').includes(q));
  else {
    if (CT.cat) l = l.filter((p) => p.categoria === CT.cat);
    if (CT.filtro === 'pendientes') l = l.filter((p) => !L[p.id]);
    if (CT.filtro === 'contados') l = l.filter((p) => L[p.id]);
  }
  return l.slice(0, 300);
}
function filaConteo(p) {
  const l = (CT.data.lineas || {})[p.id];
  return `<div class="ct-fila" data-pid="${p.id}" style="display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:center;padding:12px 14px;border-bottom:1px solid var(--line)">
    <div style="min-width:0"><div style="font-weight:700;line-height:1.25">${esc(p.nombre)}</div>
      <div class="small muted" style="font-weight:600">${esc(p.categoria)}${p.codigo_barras ? ' · ' + esc(p.codigo_barras) : ''}</div>
      <div class="small ct-estado" style="font-weight:700;color:var(--green);min-height:16px">${l ? `✓ ${esc(l.por)}` : ''}</div></div>
    <div class="qty" style="background:${l ? 'var(--green-bg)' : 'var(--soft)'}">
      <button data-cmenos="${p.id}" aria-label="Uno menos">−</button>
      <input class="cinput" data-cid="${p.id}" type="number" inputmode="numeric" min="0" step="1" value="${l ? Number(l.contado) : ''}" placeholder="—" aria-label="Cantidad contada de ${esc(p.nombre)}"
        style="width:62px;height:40px;border:0;background:#fff;border-radius:9px;text-align:center;font-weight:800;font-size:18px;outline:none">
      <button data-cmas="${p.id}" aria-label="Uno más">+</button></div></div>`;
}

function panelDiario() {
  const D = CT.diario; if (!D) return '';
  const c = D.cobertura; const pct = c.productos ? Math.round((c.al_dia / c.productos) * 100) : 0;
  const filas = D.diferencias.slice(0, 15).map((d) => `<tr><th scope="row" style="font-weight:700">${esc(d.producto)}<div class="small muted" style="font-weight:600">${esc(d.por)} · ${fechaHora(d.cuando)}${d.reconteo ? ' · recontado' : ''}</div></th>
      <td class="r">${Number(d.sistema)}</td><td class="r">${Number(d.contado)}</td>
      <td class="r" style="font-weight:800;color:${Number(d.diferencia) < 0 ? 'var(--red)' : 'var(--amber)'}">${Number(d.diferencia) > 0 ? '+' : ''}${Number(d.diferencia)}</td><td class="r" style="font-weight:800">${mxnSigno(d.valor)}</td></tr>`).join('');
  const personas = D.por_persona.map((p) => `<div class="row between" style="padding:10px 0;border-top:1px solid var(--line)"><b>${esc(p.nombre)}</b>
      <span class="small" style="font-weight:700">${p.hechas} ${p.hechas === 1 ? 'conteo' : 'conteos'} · ${p.con_diferencia} con diferencia${Number(p.faltante) ? ` · <span style="color:var(--red)">faltante ${mxn(p.faltante)}</span>` : ''}</span></div>`).join('');
  return `<div class="hero" style="background:var(--amarillo)"><span class="label" style="color:var(--ink)">Conteo diario guiado</span>
      <div class="big" style="font-size:36px">${D.hechas} de ${D.meta} hoy</div>
      <span style="font-weight:700">${D.liberadas ? 'La lista de hoy ya se liberó' : `La lista de hoy se libera a las ${hora(D.inicia_en)}`} (${D.modo === 'hora' ? 'hora fija' : 'hora al azar'}). Los productos salen al azar, uno por uno.${D.sin_escanear_hoy ? ` <u>${D.sin_escanear_hoy} sin escanear hoy.</u>` : ''}</span>
      <div class="mini"><div>Al día<b>${pct}%</b></div><div>Atrasados<b>${c.atrasados}</b></div><div>Sin contar nunca<b>${c.nunca}</b></div></div></div>
    ${D.pendientes.length ? `<div class="alert info"><b>Conteo en espera</b><span>${D.pendientes.map((p) => `${esc(p.por)} desde las ${hora(p.desde)}`).join(' · ')}</span></div>` : ''}
    <div class="card pad stack" style="gap:6px"><span class="label">Diferencias encontradas</span>
      ${filas ? `<div style="overflow-x:auto"><table class="t" style="min-width:520px"><thead><tr><th scope="col" style="width:44%">Producto</th><th scope="col" class="r">Sistema</th><th scope="col" class="r">Contado</th><th scope="col" class="r">Dif.</th><th scope="col" class="r">Valor</th></tr></thead><tbody>${filas}</tbody></table></div>` : '<p class="muted" style="margin:0;font-weight:600">Todavía no hay diferencias.</p>'}
      <p class="small muted" style="margin:0;font-weight:600">El inventario de la caja ya se corrigió con cada conteo.</p></div>
    ${personas ? `<div class="card pad stack" style="gap:0"><span class="label" style="padding-bottom:6px">Últimos 7 días por persona</span>${personas}</div>` : ''}
    <details class="card pad"><summary style="font-weight:800;cursor:pointer">Ajustes del conteo del día</summary>
      <div class="stack" style="margin-top:12px">
        <div class="seg" role="radiogroup" aria-label="Cuándo se libera"><button class="${D.config.modo === 'azar' ? 'on' : ''}" data-cmodo="azar">Hora al azar</button><button class="${D.config.modo === 'hora' ? 'on' : ''}" data-cmodo="hora">Hora fija</button></div>
        <label class="field" id="cf-hora-wrap" style="${D.config.modo === 'hora' ? '' : 'display:none'}">Hora del conteo<input id="cf-hora" type="time" value="${String(Math.floor(D.config.hora)).padStart(2, '0')}:${String(Math.round((D.config.hora % 1) * 60)).padStart(2, '0')}"></label>
        <label class="field">Máximo de productos por día<input id="cf-max" type="number" min="5" max="300" value="${D.config.max}"></label>
        <input type="hidden" id="cf-modo" value="${D.config.modo}">
        <button class="btn primary" data-act="conteo-config">Guardar</button>
        <p class="small muted" style="margin:0;font-weight:600">Al azar: cada día a una hora distinta, entre una hora después de abrir y tres antes de cerrar. Nadie sabe cuándo.</p>
      </div></details>`;
}
function vistaInventario() {
  const u = S.sesion.usuario;
  if (!CT.data) { cargarConteo(true); return barraSuperior() + `<div class="empty">Cargando…</div>`; }
  const k = CT.data.conteo;
  if (CT.reporte) return barraSuperior() + vistaReporteConteo();
  if (!k) {
    const hist = (CT.historial || []).map((h) => `<div class="row between" style="padding:12px 0;border-top:1px solid var(--line)">
        <div class="stack" style="gap:2px"><b>${fechaHora(h.creado_en)}${h.nota ? ' · ' + esc(h.nota) : ''}</b>
        <span class="small muted" style="font-weight:600">${h.contados} contados · ${h.estado === 'cancelado' ? 'Cancelado' : h.aplicado ? 'Inventario ajustado' : 'Sin ajustar'}</span></div>
        ${h.estado === 'cerrado' ? `<button class="btn" data-reporte="${h.id}">Ver reporte</button>` : ''}</div>`).join('');
    return barraSuperior() + `<main class="wrap"><section class="stack" style="flex:1 1 100%;min-width:0;max-width:720px;margin:0 auto">
      ${u.es_dueno ? panelDiario() : ''}
      ${u.es_cajero ? `<div class="card pad stack"><b style="font-size:18px">Tu conteo del día</b>
          <span class="muted" style="font-weight:600">${G.tarea ? 'Tienes productos por contar.' : G.fase === 'terminado' ? '✓ Ya se terminó el conteo de hoy.' : G.fase === 'espera' ? 'Todavía no es hora. Cuando toque, la app te avisa.' : 'Por ahora no hay nada que contar.'}${G.hechas ? ` Hoy contaste ${G.hechas}.` : ''}</span>
          ${G.tarea ? `<button class="btn sol big" data-act="tarea-abrir">Contar ahora</button>` : ''}</div>` : ''}
      ${panelEntradas()}
      ${u.es_dueno ? `<div class="card pad stack">
          <span class="label">Conteo completo (cierre)</span>
          <label class="field">Nota (opcional)<input id="ct-nota" type="text" placeholder="Ej. Cierre de diciembre" maxlength="80"></label>
          <button class="btn dark big" data-act="conteo-iniciar">Iniciar conteo</button>
          <p class="small muted" style="margin:0;font-weight:600">Para un cierre: se cuenta todo desde los celulares, a ciegas, y al terminar el inventario se corrige solo. Pueden contar varias personas al mismo tiempo, cada una en su celular autorizado. Las ventas pueden seguir mientras cuentan.</p></div>
        ${hist ? `<div class="card pad stack" style="gap:0"><span class="label" style="padding-bottom:6px">Conteos anteriores</span>${hist}</div>` : ''}`
      : ''}
    </section></main>`;
  }
  const cats = [...new Set(S.productos.map((p) => p.categoria))];
  const lista = productosConteo();
  setTimeout(pintarAvance, 0);
  return barraSuperior() + `<main class="wrap" style="padding-bottom:24px"><section class="stack" style="flex:1 1 100%;min-width:0;max-width:760px;margin:0 auto">
    <div class="card pad stack" style="gap:10px"><span class="label">Conteo en curso${k.nota ? ' · ' + esc(k.nota) : ''}</span><div id="ct-avance" class="stack" style="gap:8px"></div>
      ${u.es_dueno ? `<div class="row" style="gap:8px"><button class="btn dark" data-act="conteo-terminar" style="flex:1">Terminar conteo</button><button class="btn" data-act="conteo-cancelar">Cancelar</button></div>` : ''}</div>
    <div class="search-wrap">${ico('scan')}<input id="ct-buscar" class="search" type="text" placeholder="Escanea o busca un producto…" value="${esc(CT.q)}" autocomplete="off"></div>
    <div class="row" style="gap:6px">${[['pendientes', 'Pendientes'], ['contados', 'Contados'], ['todos', 'Todos']].map(([v, l]) => `<button class="chip ${CT.filtro === v ? 'on' : ''}" data-cfiltro="${v}">${l}</button>`).join('')}</div>
    <div style="display:flex;gap:8px;overflow-x:auto;padding-bottom:4px"><button class="chip ${!CT.cat ? 'on' : ''}" data-ccat="" style="flex-shrink:0">Todas</button>${cats.map((c) => `<button class="chip ${CT.cat === c ? 'on' : ''}" data-ccat="${esc(c)}" style="flex-shrink:0"><i style="width:10px;height:10px;border-radius:3px;background:${colorCat(c)};display:inline-block"></i>${esc(c)}</button>`).join('')}</div>
    <div class="card" id="ct-lista" style="overflow:hidden">${lista.length ? lista.map(filaConteo).join('') : `<div class="empty">${CT.filtro === 'pendientes' && !CT.q ? '¡Todo contado en esta sección!' : 'Sin resultados'}</div>`}</div>
    <p class="small muted" style="margin:0;text-align:center;font-weight:600">Escribe la cantidad y presiona Enter para pasar al siguiente. Se guarda solo.</p>
  </section></main>`;
}
function programarGuardado(pid, valor) {
  clearTimeout(CT.timers[pid]);
  CT.timers[pid] = setTimeout(() => { delete CT.timers[pid]; guardarConteo(pid, valor); }, 500);
}
async function guardarConteo(pid, valor) {
  const n = Number(valor);
  if (valor === '' || !Number.isFinite(n) || n < 0) return;
  const fila = document.querySelector(`.ct-fila[data-pid="${pid}"]`);
  CT.guardando.add(pid);
  if (fila) fila.querySelector('.ct-estado').textContent = 'Guardando…';
  try {
    const r = await api('pos_conteo_guardar', { p_token: S.sesion.token, p_conteo: CT.data.conteo.id, p_producto: pid, p_cantidad: n });
    CT.data.lineas[pid] = { contado: n, por: S.sesion.usuario.nombre, en: new Date().toISOString() };
    CT.data.conteo.contados = r.contados;
    if (!CT.data.conteo.personas.includes(S.sesion.usuario.nombre)) CT.data.conteo.personas.push(S.sesion.usuario.nombre);
    if (fila) { fila.querySelector('.ct-estado').textContent = '✓ ' + S.sesion.usuario.nombre; fila.querySelector('.qty').style.background = 'var(--green-bg)'; }
    pintarAvance();
  } catch (e) {
    if (fila) fila.querySelector('.ct-estado').textContent = '';
    showErr(e);
    if (e.code === 'CONTEO_CERRADO') { CT.data = null; render(); }
  } finally { CT.guardando.delete(pid); }
}
function vistaReporteConteo() {
  const R = CT.reporte; const s = R.resumen;
  const filas = R.diferencias.slice(0, 200).map((d) => `<tr><th scope="row" style="font-weight:700">${esc(d.nombre)}<div class="small muted" style="font-weight:600">${esc(d.categoria)} · ${esc(d.por)}</div></th>
    <td class="r">${Number(d.teorico)}</td><td class="r">${Number(d.contado)}</td>
    <td class="r" style="font-weight:800;color:${Number(d.diferencia) < 0 ? 'var(--red)' : 'var(--amber)'}">${Number(d.diferencia) > 0 ? '+' : ''}${Number(d.diferencia)}</td>
    <td class="r" style="font-weight:800">${mxnSigno(d.valor)}</td></tr>`).join('');
  return `<main class="wrap"><section class="stack" style="flex:1 1 100%;min-width:0;max-width:900px;margin:0 auto">
    <div class="row between"><h1 style="font-size:24px">Reporte del conteo</h1><button class="btn" data-act="reporte-cerrar">Regresar</button></div>
    <div class="hero" style="background:${Number(s.faltante_valor) > 0 ? 'var(--rosa)' : 'var(--amarillo)'}">
      <span class="label" style="color:var(--ink)">${fechaHora(R.conteo.creado_en)}${R.conteo.nota ? ' · ' + esc(R.conteo.nota) : ''} · ${R.conteo.aplicado ? 'Inventario ajustado' : R.conteo.estado === 'abierto' ? 'Vista previa' : 'Sin ajustar'}</span>
      <div class="big" style="font-size:40px">Faltante ${mxn(s.faltante_valor)}</div>
      <span style="font-weight:700">A costo. Sobrante ${mxn(s.sobrante_valor)}.</span>
      <div class="mini"><div>Contados<b>${s.contados}</b></div><div>Con diferencia<b>${s.con_diferencia}</b></div><div>Sin contar<b>${R.sin_contar}</b></div></div></div>
    ${R.sin_contar_con_existencia ? `<div class="alert aviso"><b>${R.sin_contar_con_existencia} productos sin contar tienen existencia en el sistema</b><span>Esos se quedan como estaban. Si ya no los tienes, cuéntalos con 0.</span></div>` : ''}
    <div class="card" style="overflow-x:auto">${filas ? `<table class="t" style="min-width:560px"><thead><tr><th scope="col" style="width:44%">Producto</th><th scope="col" class="r" style="width:12%">Sistema</th><th scope="col" class="r" style="width:12%">Contado</th><th scope="col" class="r" style="width:14%">Diferencia</th><th scope="col" class="r" style="width:18%">Valor</th></tr></thead><tbody>${filas}</tbody></table>` : '<div class="empty">Todo cuadró: no hay diferencias.</div>'}</div>
  </section></main>`;
}
async function terminarConteo() {
  try {
    const R = await api('pos_conteo_reporte', { p_token: S.sesion.token, p_conteo: CT.data.conteo.id });
    const s = R.resumen;
    modal(`<h2>Terminar conteo</h2>
      <div class="kv"><span class="muted" style="font-weight:700">Productos contados</span><b class="r">${s.contados}</b>
        <span class="muted" style="font-weight:700">Con diferencia</span><b class="r">${s.con_diferencia}</b>
        <span class="muted" style="font-weight:700">Faltante (a costo)</span><b class="r" style="color:var(--red)">${mxn(s.faltante_valor)}</b>
        <span class="muted" style="font-weight:700">Sobrante (a costo)</span><b class="r">${mxn(s.sobrante_valor)}</b></div>
      ${R.sin_contar_con_existencia ? `<div class="alert aviso"><b>Faltan ${R.sin_contar_con_existencia} productos con existencia por contar</b><span>Si terminas ahora, esos se quedan con lo que dice el sistema.</span></div>` : ''}
      <label class="row" style="font-weight:700"><input type="checkbox" id="ct-aplicar" checked> Ajustar el inventario de la caja con lo contado</label>
      <p class="small muted" style="margin:0;font-weight:600">El ajuste respeta las ventas que se hicieron mientras contaban. Todo queda en la bitácora.</p>
      <div class="row"><button class="btn" id="ct-prev">Ver diferencias</button><button class="btn" data-act="cerrar">Seguir contando</button><button class="btn dark" id="ct-ok" style="flex-grow:1">Terminar</button></div>`);
    $('#ct-prev').onclick = () => { cerrarModal(); CT.reporte = R; render(); };
    $('#ct-ok').onclick = async () => {
      try {
        const r = await api('pos_conteo_cerrar', { p_token: S.sesion.token, p_conteo: CT.data.conteo.id, p_aplicar: $('#ct-aplicar').checked });
        cerrarModal(); CT.reporte = r; CT.data = { conteo: null, lineas: {} }; CT.historial = null; S.productos = [];
        toast(r.conteo.aplicado ? `Conteo terminado: ${r.productos_ajustados} productos ajustados` : 'Conteo terminado sin ajustar'); render();
      } catch (e) { showErr(e); }
    };
  } catch (e) { showErr(e); }
}

// ---------- Administración ----------
async function cargarAdmin() {
  try { S.admin = await api('pos_admin_datos', { p_token: S.sesion.token }); } catch (e) { showErr(e); }
  if (S.vista === 'admin') render();
}
function vistaAdmin() {
  const A = S.admin;
  if (!A) { cargarAdmin(); return barraSuperior() + `<div class="empty">Cargando…</div>`; }
  const tabs = [['usuarios', 'Usuarios'], ['faltantes', 'Faltantes'], ['existencias', 'Existencias'], ['productos', 'Productos'], ['reportes', 'Reportes'], ['pedido', 'Pedido sugerido'], ['promos', 'Promociones'], ['clientes', 'Clientes'], ['envases', 'Envases'], ['fidelidad', 'Cliente frecuente'], ['dispositivos', 'Dispositivos'], ['ajustes', 'Ajustes'], ['bitacora', 'Bitácora']];
  let cuerpo = '';
  if (S.adminTab === 'usuarios') {
    cuerpo = `<div class="row between"><h2 style="font-size:20px">Usuarios</h2><button class="btn primary" data-act="usuario-nuevo">Agregar usuario</button></div>
      <div class="card" style="overflow-x:auto"><table class="t"><thead><tr><th scope="col" style="width:40%">Nombre</th><th scope="col" style="width:30%">Rol</th><th scope="col" style="width:15%">Estado</th><th scope="col" style="width:15%"><br></th></tr></thead><tbody>
      ${A.usuarios.map((u) => `<tr><th scope="row" style="font-weight:500">${esc(u.nombre)}</th><td>${[u.es_dueno && 'Dueño', u.es_cajero && 'Cajero'].filter(Boolean).join(' + ')}</td><td>${u.activo ? 'Activo' : '<span class="muted">Inactivo</span>'}</td><td class="r"><button class="btn" data-editar-usuario="${u.id}">Editar</button></td></tr>`).join('')}
      </tbody></table></div><p class="small muted">Cada persona entra con su propio PIN. El socio que cubre turnos debe tener los roles Dueño + Cajero.</p>`;
  } else if (S.adminTab === 'faltantes') {
    cuerpo = vistaFaltantes();
  } else if (S.adminTab === 'existencias') {
    cuerpo = vistaExistencias(A);
  } else if (S.adminTab === 'reportes') {
    cuerpo = vistaReportes();
  } else if (S.adminTab === 'pedido') {
    cuerpo = vistaPedido();
  } else if (S.adminTab === 'promos') {
    cuerpo = vistaPromos();
  } else if (S.adminTab === 'clientes') {
    cuerpo = vistaClientes();
  } else if (S.adminTab === 'envases') {
    cuerpo = vistaEnvases();
  } else if (S.adminTab === 'fidelidad') {
    cuerpo = vistaFidelidad();
  } else if (S.adminTab === 'productos') {
    cuerpo = `<div class="row between"><h2 style="font-size:20px">Productos (${A.productos.length})</h2><div class="row"><button class="btn" data-act="importar">Importar de Excel</button><button class="btn primary" data-act="producto-nuevo">Agregar producto</button></div></div>
      <div class="card" style="overflow-x:auto"><table class="t" style="min-width:880px"><thead><tr><th scope="col" style="width:25%">Producto</th><th scope="col" style="width:12%">Categoría</th><th scope="col" style="width:13%">Código</th><th scope="col" class="r" style="width:10%">Compra</th><th scope="col" class="r" style="width:10%">Venta</th><th scope="col" class="r" style="width:11%">Utilidad</th><th scope="col" class="r" style="width:9%">Existencia</th><th scope="col" style="width:10%"><br></th></tr></thead><tbody>
      ${A.productos.map((p) => `<tr style="${p.activo ? '' : 'opacity:.5'}"><th scope="row" style="font-weight:500">${esc(p.nombre)}${p.es_envase ? ' <span class="small muted">(envase)</span>' : ''}${p.rapido ? ' <span class="small" style="color:var(--blue)">★</span>' : ''}${p.pieza_id ? ` <span class="small muted">(paquete de ${Number(p.piezas_por_paquete)})</span>` : ''}</th><td>${esc(p.categoria)}</td><td class="small">${esc(p.codigo_barras || '')}</td><td class="r">${celdaCompra(p)}</td><td class="r">${mxn(p.precio)}</td><td class="r">${celdaUtilidad(p)}</td><td class="r" style="${p.minimo != null && Number(p.existencia) <= Number(p.minimo) ? 'color:var(--red);font-weight:800' : ''}">${Number(p.existencia)}${p.minimo != null ? `<br><span class="small muted">mín. ${Number(p.minimo)}</span>` : ''}</td><td class="r"><button class="btn" data-editar-producto="${p.id}">Editar</button></td></tr>`).join('') || '<tr><td colspan="8"><div class="empty">Sin productos. Usa “Importar de Excel”.</div></td></tr>'}
      </tbody></table></div>${(() => { const sc = A.productos.filter((p) => p.activo && !(Number(p.costo) > 0)).length, ab = A.productos.filter((p) => p.activo && Number(p.costo) > 0 && Number(p.costo) >= Number(p.precio)).length; return sc || ab ? `<p class="small muted" style="margin:0;font-weight:600">${sc ? `${sc} sin precio de compra capturado.` : ''}${sc && ab ? ' ' : ''}${ab ? `${ab} se venden en lo mismo o menos de lo que costaron (en rojo). La utilidad es por pieza: venta menos compra.` : ''}</p>` : ''; })()}`;
  } else if (S.adminTab === 'dispositivos') {
    cuerpo = `<div class="row between"><h2 style="font-size:20px">Dispositivos autorizados</h2><button class="btn primary" data-act="dispositivo-nuevo">Autorizar uno nuevo</button></div>
      <div class="card" style="overflow-x:auto"><table class="t"><thead><tr><th scope="col" style="width:40%">Nombre</th><th scope="col" style="width:16%">Estado</th><th scope="col" style="width:28%">Solo dentro del negocio</th><th scope="col" style="width:16%"><br></th></tr></thead><tbody>
      ${A.dispositivos.map((d) => `<tr><th scope="row" style="font-weight:500">${esc(d.nombre)}${d.actual ? ' <span class="small muted">(este)</span>' : ''}</th><td>${d.activo ? 'Activo' : '<span class="muted">Desactivado</span>'}</td><td>${d.activo ? `<label class="row" style="gap:8px;font-weight:600"><input type="checkbox" data-ubicdisp="${d.id}" ${d.exigir_ubicacion ? 'checked' : ''}> ${d.exigir_ubicacion ? 'Sí' : 'No'}</label>` : ''}</td><td class="r">${d.activo && !d.actual ? `<button class="btn danger" data-desactivar="${d.id}">Desactivar</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div><p class="small muted">Solo los dispositivos de esta lista pueden entrar al sistema. Si se pierde un celular, desactívalo aquí.</p>
      <p class="small muted">"Solo dentro del negocio": ese equipo deja de funcionar para los empleados si no está en el Modelorama. Déjalo en "No" para la computadora de la caja. A los dueños nunca se les limita.</p>`;
  } else if (S.adminTab === 'ajustes') {
    const c = A.config;
    cuerpo = `<h2 style="font-size:20px">Ajustes</h2><div class="card pad stack" style="max-width:520px">
      <label class="field">Avisar diferencias de caja desde (pesos)<input id="cfg-umbral" type="number" min="0" value="${c.umbral_diferencia}"></label>
      <label class="field">Bloquear la caja tras minutos sin uso<input id="cfg-min" type="number" min="1" max="60" value="${c.minutos_bloqueo}"></label>
      <label class="field">Productos a contar en cada cambio de turno (fase 2)<input id="cfg-cont" type="number" min="1" max="30" value="${c.productos_conteo_turno}"></label>
      <button class="btn primary" data-act="guardar-ajustes">Guardar</button></div>
      <div class="card pad stack" style="max-width:520px"><h3>Ubicación del negocio</h3>
        ${c.ubicacion ? `<p style="margin:0;font-weight:600">Fijada, con un radio de <b>${c.ubicacion.radio} m</b>. <a href="https://www.google.com/maps?q=${c.ubicacion.lat},${c.ubicacion.lng}" target="_blank" rel="noopener">Ver en el mapa</a></p>`
          : '<p style="margin:0;font-weight:600" class="muted">Sin fijar. Mientras no la fijes, la app funciona en cualquier lugar.</p>'}
        <label class="field">Radio permitido (metros)<input id="cfg-radio" type="number" min="50" max="1000" step="10" value="${c.ubicacion ? c.ubicacion.radio : 150}"></label>
        <button class="btn primary" data-act="fijar-ubicacion">Fijar la ubicación aquí (estando en el negocio)</button>
        ${c.ubicacion ? '<button class="btn" data-act="quitar-ubicacion">Quitar la restricción</button>' : ''}
        <p class="small muted" style="margin:0">Hazlo desde tu celular, parado dentro del Modelorama. 150 m alcanza para la banqueta y la calle.</p></div>
      ${tarjetaAlcohol(c)}
      <div class="card pad stack" style="max-width:520px"><h3>Mi PIN</h3><button class="btn" data-act="cambiar-pin">Cambiar mi PIN</button></div>`;
  } else {
    cuerpo = `<h2 style="font-size:20px">Bitácora (no se puede borrar)</h2><div id="bitacora" class="card"><div class="empty">Cargando…</div></div>`;
    setTimeout(cargarBitacora, 0);
  }
  return barraSuperior() + `<main class="wrap"><div class="stack" style="flex:1 1 100%;min-width:0">
    <div class="chips">${tabs.map(([v, l]) => `<button class="chip ${S.adminTab === v ? 'on' : ''}" data-admintab="${v}">${l}</button>`).join('')}</div>
    ${cuerpo}</div></main>`;
}

// ---------- Faltantes: cuenta por trabajador (solo dueño) ----------
// Caja: lo que faltó al contar el dinero del turno. Mercancía: lo que faltó en un conteo, a nombre de quien
// atendió entre ese conteo y el anterior; si atendieron varios, queda "a repartir" para que decida el dueño.
// 1a y 2a vez del mes: aviso. 3a en adelante: rojo. Lumeza solo lleva la cuenta: no descuenta nada.
async function cargarFaltantes() {
  try { S.falt = await api('pos_cuenta_trabajadores', { p_token: S.sesion.token, p_mes: S.faltMes || null }); }
  catch (e) { S.falt = { error: e.message }; }
  if (S.vista === 'admin' && S.adminTab === 'faltantes') render();
}
function vistaFaltantes() {
  const F = S.falt;
  if (!F) { cargarFaltantes(); return '<div class="empty">Cargando…</div>'; }
  if (F.error) return `<div class="alert urgente"><b>No se pudo cargar</b><span>${esc(F.error)}</span></div>`;
  const [y, m] = F.mes.split('-').map(Number);
  const nomMes = new Date(y, m - 1, 1).toLocaleDateString('es-MX', { month: 'long', year: 'numeric' });
  const otro = (dy) => { const d = new Date(y, m - 1 + dy, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; };
  const color = { rojo: 'var(--red)', aviso: 'var(--amber)', ok: 'var(--green)', repartir: 'var(--ink)' };
  const etiqueta = { rojo: 'En rojo', aviso: 'Aviso', ok: 'Sin faltantes', repartir: 'A repartir' };
  const personas = F.personas.map((p) => `<div class="card pad" style="gap:2px;display:flex;flex-direction:column;border-left:6px solid ${color[p.nivel]}">
      <b style="font-size:16px">${esc(p.nombre)}</b>
      <span class="disp" style="font-size:26px;color:${p.total > 0 ? 'var(--red)' : 'var(--ink)'}">${mxn(p.total)}</span>
      <span class="small" style="font-weight:700;color:${color[p.nivel]}">${etiqueta[p.nivel]}${p.veces ? ` · ${p.veces} ${p.veces === 1 ? 'vez' : 'veces'} este mes` : ''}</span>
      <span class="small muted">Caja ${mxn(p.caja)} · Mercancía ${mxn(p.mercancia)}</span></div>`).join('');
  const filas = F.incidentes.map((i) => {
    const que = i.tipo === 'caja'
      ? `Caja: debía haber ${mxn(i.esperado)}, se contó ${mxn(i.contado)}`
      : `${esc(i.producto)}: el sistema esperaba ${Number(i.esperado)}, se contaron ${Number(i.contado)}. Faltan ${Number(i.faltan)}`;
    const quien = i.persona ? `${esc(i.persona)}${i.vez ? ` · ${i.vez}ª vez` : ''}` : (i.personas.length ? `A repartir: ${i.personas.map(esc).join(', ')}` : 'A repartir: primer conteo de este producto');
    return `<tr><td class="small">${fechaHora(i.cuando)}</td><th scope="row" style="font-weight:600">${que}</th><td><span style="font-weight:700;color:${color[i.nivel]}">${quien}</span></td><td class="r" style="font-weight:700">${mxn(i.valor)}</td></tr>`;
  }).join('');
  const H = F.hoy; const mov = [
    ...H.cancelaciones.map((x) => ({ c: x.cuando, t: `Canceló el ticket #${x.ticket} (${mxn(x.total)}, ${esc(x.metodo)})`, q: x.quien, mo: x.motivo })),
    ...H.devoluciones.map((x) => ({ c: x.cuando, t: `Devolvió ${Number(x.cantidad)} × ${esc(x.producto)} (${mxn(x.importe)}, ticket #${x.ticket})${x.otro_turno ? ' · ticket de otro turno' : ''}`, q: x.quien, mo: x.motivo })),
    ...H.envases.map((x) => ({ c: x.cuando, t: `Devolución de envase: ${Number(x.cantidad)} × ${esc(x.producto)} (${mxn(x.importe)}, ticket #${x.ticket})`, q: x.quien, mo: '' })),
    ...H.cajon.map((x) => ({ c: x.cuando, t: 'Abrió el cajón sin venta', q: x.quien, mo: x.motivo })),
  ].sort((a, b) => new Date(b.c) - new Date(a.c));
  return `<div class="row between"><h2 style="font-size:20px">Faltantes de ${nomMes}</h2>
      <div class="row"><button class="btn" data-act="faltantes-mes" data-mes="${otro(-1)}">Mes anterior</button><button class="btn" data-act="faltantes-mes" data-mes="${otro(1)}">Mes siguiente</button></div></div>
    <p class="small muted" style="margin:0;font-weight:600">La 1ª y 2ª vez del mes salen como aviso; desde la 3ª, en rojo. Lumeza solo lleva la cuenta: no descuenta nada del sueldo.</p>
    <div class="tiles">${personas || '<div class="empty">No hay cajeros.</div>'}${Number(F.a_repartir) ? `<div class="card pad" style="gap:2px;display:flex;flex-direction:column;border-left:6px solid var(--ink)"><b style="font-size:16px">A repartir</b><span class="disp" style="font-size:26px">${mxn(F.a_repartir)}</span><span class="small muted">Faltantes con varias personas en el turno. Tú decides.</span></div>` : ''}</div>
    <div class="stack" style="gap:8px"><span class="label">Qué no cuadró</span>
      <div class="card" style="overflow-x:auto">${filas ? `<table class="t" style="min-width:640px"><thead><tr><th scope="col" style="width:18%">Cuándo</th><th scope="col" style="width:46%">Qué</th><th scope="col" style="width:24%">Quién</th><th scope="col" class="r" style="width:12%">A costo</th></tr></thead><tbody>${filas}</tbody></table>` : '<div class="empty">Todo cuadró este mes.</div>'}</div></div>
    <div class="stack" style="gap:8px"><span class="label">Cancelaciones y devoluciones de hoy</span>
      <div class="card" style="overflow-x:auto">${mov.length ? `<table class="t" style="min-width:600px"><thead><tr><th scope="col" style="width:14%">Hora</th><th scope="col" style="width:46%">Qué hizo</th><th scope="col" style="width:16%">Quién</th><th scope="col" style="width:24%">Motivo</th></tr></thead><tbody>
        ${mov.map((x) => `<tr><td class="small">${hora(x.c)}</td><th scope="row" style="font-weight:600">${x.t}</th><td>${esc(x.q)}</td><td class="small muted">${esc(x.mo)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Hoy no hubo cancelaciones ni devoluciones.</div>'}</div></div>`;
}

// ---------- Existencias (solo dueño) ----------
// Paquete y pieza: una lata suelta cuenta también las que vienen en paquetes cerrados
// (12 packs, six). Así "en cero" quiere decir que no hay ni sueltas ni paquetes.
function existenciasCalc(A) {
  const todos = A.productos || [];
  const porId = new Map(todos.map((p) => [p.id, p]));
  const paquetesDe = new Map();
  for (const k of todos) if (k.pieza_id) { if (!paquetesDe.has(k.pieza_id)) paquetesDe.set(k.pieza_id, []); paquetesDe.get(k.pieza_id).push(k); }
  return todos.filter((p) => p.activo).map((p) => {
    const sueltas = Number(p.existencia) || 0;
    const paqs = (paquetesDe.get(p.id) || []).map((k) => ({ nombre: k.nombre, cerrados: Number(k.existencia) || 0, piezas: Number(k.piezas_por_paquete) || 0 }));
    const enPaquetes = paqs.reduce((t, k) => t + Math.max(0, k.cerrados) * k.piezas, 0);
    const total = sueltas + enPaquetes;
    const pieza = p.pieza_id ? porId.get(p.pieza_id) : null;
    return { p, sueltas, paqs, enPaquetes, total, pieza };
  });
}
function filtrarExistencias(lista) {
  const q = norm(S.ex.q);
  let l = lista;
  if (S.ex.cat) l = l.filter((x) => x.p.categoria === S.ex.cat);
  if (S.ex.filtro === 'cero') l = l.filter((x) => x.total <= 0);
  if (S.ex.filtro === 'con') l = l.filter((x) => x.total > 0);
  if (q) l = l.filter((x) => norm(x.p.nombre).includes(q) || (x.p.codigo_barras || '').includes(S.ex.q.trim()));
  return l;
}
const fmtN = (n) => Number(n).toLocaleString('es-MX', { maximumFractionDigits: 2 });
function filaExistencia(x) {
  const { p } = x; const cero = x.total <= 0;
  let detalle = '';
  if (p.pieza_id) {
    detalle = `Paquetes cerrados de ${fmtN(p.piezas_por_paquete)}${x.pieza ? ' · ' + esc(x.pieza.nombre) : ''}`;
  } else if (x.paqs.length) {
    detalle = `${fmtN(x.sueltas)} sueltas` + x.paqs.map((k) => ` + ${fmtN(k.cerrados)} ${k.cerrados === 1 ? 'paquete' : 'paquetes'} de ${fmtN(k.piezas)}`).join('');
  }
  const unidad = p.pieza_id ? (x.total === 1 ? 'paquete' : 'paquetes') : (x.paqs.length ? 'piezas en total' : '');
  return `<div style="display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:center;padding:12px 14px;border-bottom:1px solid var(--line)">
    <div style="min-width:0"><div style="font-weight:700;line-height:1.25">${esc(p.nombre)}</div>
      <div class="small muted" style="font-weight:600">${esc(p.categoria)}${p.codigo_barras ? ' · ' + esc(p.codigo_barras) : ''}</div>
      ${detalle ? `<div class="small" style="font-weight:700;color:var(--ink);margin-top:2px">${detalle}</div>` : ''}</div>
    <div style="text-align:right;min-width:86px">
      <div class="num" style="font-size:24px;font-weight:800;line-height:1.1;color:${cero ? 'var(--red)' : 'var(--ink)'}">${fmtN(x.total)}</div>
      <div class="small" style="font-weight:700;color:${cero ? 'var(--red)' : 'var(--muted)'}">${cero ? 'Agotado' : unidad}</div></div></div>`;
}
function pintarExistencias() {
  const A = S.admin; const box = $('#ex-lista'); if (!A || !box) return;
  const todos = existenciasCalc(A); const l = filtrarExistencias(todos);
  box.innerHTML = l.length ? l.map(filaExistencia).join('') : `<div class="empty">${S.ex.filtro === 'cero' && !S.ex.q ? 'Nada en cero aquí.' : 'Sin resultados'}</div>`;
  const c = $('#ex-cuenta'); if (c) c.textContent = `${l.length} de ${todos.length} productos`;
}
function vistaExistencias(A) {
  const todos = existenciasCalc(A);
  const con = todos.filter((x) => x.total > 0).length; const cero = todos.length - con;
  const cats = [...new Set(todos.map((x) => x.p.categoria))];
  setTimeout(pintarExistencias, 0);
  return `<div class="row between"><h2 style="font-size:20px">Existencias</h2><button class="btn" data-act="ex-actualizar">Actualizar</button></div>
    <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px">
      ${[['Productos', todos.length, 'var(--ink)'], ['Con existencia', con, 'var(--green)'], ['En cero', cero, 'var(--red)']].map(([t, n, col]) => `<div class="card pad" style="gap:2px;display:flex;flex-direction:column"><span class="label">${t}</span><b class="num" style="font-size:28px;color:${col}">${n}</b></div>`).join('')}
    </div>
    <div class="search-wrap">${ico('scan')}<input id="ex-buscar" class="search" type="text" placeholder="Busca por nombre o código…" value="${esc(S.ex.q)}" autocomplete="off"></div>
    <div class="row" style="gap:6px;flex-wrap:wrap">${[['todos', 'Todos'], ['cero', `En cero (${cero})`], ['con', `Con existencia (${con})`]].map(([v, l]) => `<button class="chip ${S.ex.filtro === v ? 'on' : ''}" data-exfiltro="${v}">${l}</button>`).join('')}</div>
    <div style="display:flex;gap:8px;overflow-x:auto;padding-bottom:4px"><button class="chip ${!S.ex.cat ? 'on' : ''}" data-excat="" style="flex-shrink:0">Todas</button>${cats.map((c) => `<button class="chip ${S.ex.cat === c ? 'on' : ''}" data-excat="${esc(c)}" style="flex-shrink:0">${esc(c)}</button>`).join('')}</div>
    <span class="small muted" id="ex-cuenta" style="font-weight:700"></span>
    <div class="card" id="ex-lista" style="overflow:hidden"><div class="empty">Cargando…</div></div>
    <p class="small muted" style="margin:0;font-weight:600">Las latas sueltas suman también las que vienen en paquetes cerrados. Para corregir una existencia, usa la pestaña Productos.</p>`;
}

async function cargarBitacora() {
  try {
    const ev = await api('pos_bitacora', { p_token: S.sesion.token, p_limite: 200 });
    const el = $('#bitacora'); if (!el) return;
    el.innerHTML = `<div style="overflow-x:auto"><table class="t"><thead><tr><th scope="col" style="width:20%">Fecha y hora</th><th scope="col" style="width:20%">Evento</th><th scope="col" style="width:18%">Usuario</th><th scope="col" style="width:14%">Dispositivo</th><th scope="col" style="width:28%">Detalle</th></tr></thead><tbody>
      ${ev.map((e) => `<tr><td class="small">${new Date(e.creado_en).toLocaleString('es-MX')}</td><td>${esc(e.tipo.replace(/_/g, ' '))}</td><td>${esc(e.usuario || '')}</td><td class="small">${esc(e.dispositivo || '')}</td><td class="small muted">${esc(resumenEvento(e))}</td></tr>`).join('')}
      </tbody></table></div>`;
  } catch (e) { showErr(e); }
}
function resumenEvento(e) {
  const d = e.datos || {};
  if (e.tipo === 'venta') return `Ticket #${e.ref} · ${mxn(d.total)} · ${d.metodo}`;
  if (e.tipo === 'turno_entregado') return `Esperado ${mxn(d.esperado)} · contado ${mxn(d.contado)} · dif. ${mxnSigno(d.diferencia)}`;
  if (e.tipo === 'turno_abierto' || e.tipo === 'turno_recibido') return `Fondo ${mxn(d.fondo)}`;
  if (e.tipo === 'pedido_vimo') return `Pedido ${d.folio || ''} salió · ${Number(d.piezas)} piezas · ${mxn(d.total)}`;
  if (e.tipo === 'pedido_vimo_regreso') return `Pedido ${d.folio || ''} cancelado: regresó al inventario`;
  if (e.tipo === 'paquete_abierto') return `${d.cantidad} × ${d.paquete} → ${d.piezas} ${d.pieza}`;
  if (e.tipo === 'paquete_definido') return `${d.paquete} trae ${d.piezas} ${d.pieza}`;
  if (e.tipo === 'abono_cliente') return `${d.cliente} abonó ${mxn(d.monto)} (${d.metodo}) · debe ${mxn(d.saldo)}`;
  if (e.tipo === 'cliente_guardado') return `${d.nombre} · límite ${mxn(d.limite)}`;
  if (e.tipo === 'cliente_precio') return Number(d.descuento_pct) > 0 ? `${d.nombre} · precio mayorista ${pct2(d.descuento_pct)} % menos` : `${d.nombre} · sin precio mayorista`;
  if (e.tipo === 'promo_guardada') return `${d.nombre}: ${d.cantidad} por ${mxn(d.precio)}${d.donde && d.donde !== 'tienda' ? ` · ${{ dingo: 'solo Dingo', ambos: 'tienda y Dingo' }[d.donde]}` : ''}${d.activo === false ? ' (apagada)' : ''}`;
  if (e.tipo === 'precios_cantidad') return d.producto ? `${d.producto}` : '';
  if (e.tipo === 'config_cambiada' && d.alcohol) return d.alcohol.activo ? `Alcohol de ${d.alcohol.desde} a ${d.alcohol.hasta}` : 'Horario de alcohol apagado';
  if (d.motivo) return d.motivo;
  if (d.monto) return mxn(d.monto);
  return '';
}

function formUsuario(u) {
  modal(`<h2>${u ? 'Editar usuario' : 'Nuevo usuario'}</h2>
    <label class="field">Nombre<input id="u-nombre" value="${esc(u?.nombre || '')}"></label>
    <label class="field">${u ? 'Nuevo PIN (déjalo vacío para no cambiarlo)' : 'PIN (4 a 6 números)'}<input id="u-pin" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password"></label>
    <label class="row"><input type="checkbox" id="u-dueno" ${u?.es_dueno ? 'checked' : ''}> Dueño (ve el tablero, autoriza y administra)</label>
    <label class="row"><input type="checkbox" id="u-cajero" ${!u || u.es_cajero ? 'checked' : ''}> Cajero (puede atender la caja)</label>
    ${u ? `<label class="row"><input type="checkbox" id="u-activo" ${u.activo ? 'checked' : ''}> Activo</label>` : ''}
    <div class="row"><button class="btn" data-act="cerrar">Cancelar</button><button class="btn primary" id="u-ok" style="flex-grow:1">Guardar</button></div>`);
  $('#u-ok').onclick = async () => {
    try {
      await api('pos_admin_guardar_usuario', { p_token: S.sesion.token, p_id: u?.id || null, p_nombre: $('#u-nombre').value, p_pin: $('#u-pin').value || null,
        p_es_dueno: $('#u-dueno').checked, p_es_cajero: $('#u-cajero').checked, p_activo: u ? $('#u-activo').checked : true });
      cerrarModal(); toast('Usuario guardado'); cargarAdmin();
    } catch (e) { showErr(e); }
  };
}

function formProducto(p) {
  const cats = [...new Set((S.admin?.productos || []).map((x) => x.categoria))];
  modal(`<h2>${p ? 'Editar producto' : 'Nuevo producto'}</h2>
    <label class="field">Nombre<input id="p-nombre" value="${esc(p?.nombre || '')}"></label>
    <div class="row" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr))">
      <label class="field">Precio de venta<input id="p-precio" type="number" min="0" step="0.5" value="${p?.precio ?? ''}"></label>
      <label class="field">Costo (opcional)<input id="p-costo" type="number" min="0" step="0.5" value="${p?.costo ?? ''}"></label>
      <label class="field">Categoría<input id="p-cat" list="cats" value="${esc(p?.categoria || '')}"><datalist id="cats">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></label>
      <label class="field">Código de barras<input id="p-cod" value="${esc(p?.codigo_barras || '')}"></label>
      <label class="field">Existencia actual<input id="p-ex" type="number" step="1" value="${p ? Number(p.existencia) : 0}"></label>
      <label class="field">Riesgo de robo<select id="p-riesgo">${[1, 2, 3].map((r) => `<option value="${r}" ${Number(p?.riesgo || 1) === r ? 'selected' : ''}>${['Bajo', 'Medio', 'Alto'][r - 1]}</option>`).join('')}</select></label>
    </div>
    <label class="row"><input type="checkbox" id="p-rapido" ${p?.rapido ? 'checked' : ''}> Botón de acceso rápido en la caja</label>
    <label class="row"><input type="checkbox" id="p-envase" ${p?.es_envase ? 'checked' : ''}> Es envase retornable (su precio es el depósito)</label>
    ${p ? `<label class="row"><input type="checkbox" id="p-activo" ${p.activo ? 'checked' : ''}> Activo (se vende)</label>` : ''}
    ${p ? bloquePaquete(p) : ''}
    ${p ? bloqueExtra(p) : '<p class="small muted" style="margin:0">Después de guardarlo, edítalo para ponerle mínimo, proveedor, envase o precio por cantidad.</p>'}
    <p class="small muted" style="margin:0">Cambiar la existencia a mano queda registrado como ajuste en la bitácora.</p>
    <div class="row"><button class="btn" data-act="cerrar">Cancelar</button><button class="btn primary" id="p-ok" style="flex-grow:1">Guardar</button></div>`);
  $('#p-ok').onclick = async () => {
    const x = { id: p?.id, nombre: $('#p-nombre').value, precio: $('#p-precio').value, costo: $('#p-costo').value, categoria: $('#p-cat').value,
      codigo_barras: $('#p-cod').value, existencia: $('#p-ex').value, riesgo: Number($('#p-riesgo').value),
      rapido: $('#p-rapido').checked, es_envase: $('#p-envase').checked, activo: p ? $('#p-activo').checked : true };
    if (!x.nombre.trim() || x.precio === '') return toast('Escribe nombre y precio.', true);
    const pzSel = $('#p-pieza'); const pzNum = $('#p-piezas');
    const pieza = pzSel ? pzSel.value || null : undefined; const piezas = pzNum ? Number(pzNum.value) || null : null;
    if (pieza && !(piezas > 1)) return toast('Escribe cuántas piezas trae el paquete.', true);
    const precios = p ? [...document.querySelectorAll('[data-tier]')].map((r) => ({ desde: Number(r.querySelector('.t-desde').value), precio: Number(r.querySelector('.t-precio').value) }))
      .filter((t) => t.desde || t.precio).sort((a, b) => a.desde - b.desde) : [];
    if (precios.some((t) => !(t.desde >= 2) || !(t.precio > 0) || t.precio >= Number(x.precio))) return toast('En precio por cantidad: desde 2 piezas y un precio menor al normal.', true);
    try {
      await api('pos_admin_guardar_productos', { p_token: S.sesion.token, p_lista: [x] });
      if (p && pieza !== undefined && (pieza !== (p.pieza_id || null) || (pieza && piezas !== Number(p.piezas_por_paquete)))) {
        await api('pos_admin_paquete', { p_token: S.sesion.token, p_paquete: p.id, p_pieza: pieza, p_piezas: pieza ? piezas : null });
      }
      if (p) {
        const mn = $('#p-minimo').value; const pv = $('#p-prov').value.trim(); const en = $('#p-envid').value || null;
        if ((mn === '' ? null : Number(mn)) !== (p.minimo == null ? null : Number(p.minimo)) || pv !== (p.proveedor || '') || en !== (p.envase_id || null)) {
          await api('pos_admin_producto_extra', { p_token: S.sesion.token, p_producto: p.id, p_minimo: mn === '' ? null : Number(mn), p_proveedor: pv || null, p_envase: en });
        }
        if (JSON.stringify(precios) !== JSON.stringify((p.precios || []).map((t) => ({ desde: Number(t.desde), precio: Number(t.precio) })))) {
          await api('pos_admin_precios_cantidad', { p_token: S.sesion.token, p_producto: p.id, p_lista: precios });
        }
      }
      cerrarModal(); toast('Producto guardado'); cargarAdmin(); S.productos = [];
    } catch (e) { showErr(e); }
  };
  const addT = $('#p-tier-add');
  if (addT) addT.onclick = () => { $('#p-tiers').insertAdjacentHTML('beforeend', filaTier({ desde: '', precio: '' })); };
  const tiers = $('#p-tiers');
  if (tiers) tiers.onclick = (ev) => { const b = ev.target.closest('[data-tierx]'); if (b) b.closest('[data-tier]').remove(); };
  const ab = $('#p-abrir');
  if (ab) ab.onclick = async () => {
    if (!confirmarSimple(`¿Abrir 1 ${p.nombre}? Pasan ${Number(p.piezas_por_paquete)} piezas sueltas al inventario.`)) return;
    try {
      const r = await api('pos_abrir_paquete', { p_token: S.sesion.token, p_paquete: p.id, p_cantidad: 1 });
      cerrarModal(); toast(`Listo: quedan ${Number(r.quedan_paquetes)} paquetes y ${Number(r.piezas)} ${r.pieza}`); cargarAdmin(); S.productos = [];
    } catch (e) { showErr(e); }
  };
}

// Paquete y pieza: un 12 pack o six que trae piezas sueltas de otro producto.
// Al vender piezas que no alcanzan, la base abre sola los paquetes que hagan falta.
function bloquePaquete(p) {
  const todos = S.admin?.productos || [];
  const surte = todos.filter((x) => x.pieza_id === p.id);
  if (surte.length) {
    return `<div class="card pad stack" style="gap:4px;background:var(--soft);box-shadow:none"><b>Pieza suelta</b>
      <span class="small muted" style="font-weight:600">Viene dentro de: ${surte.map((x) => `${esc(x.nombre)} (${Number(x.piezas_por_paquete)})`).join(', ')}. Si no alcanzan las sueltas al vender, se abre un paquete solo.</span></div>`;
  }
  const opciones = todos.filter((x) => x.id !== p.id && !x.pieza_id && x.activo)
    .sort((a, b) => (a.categoria === p.categoria ? 0 : 1) - (b.categoria === p.categoria ? 0 : 1) || a.nombre.localeCompare(b.nombre, 'es'));
  return `<div class="card pad stack" style="gap:8px;background:var(--soft);box-shadow:none"><b>Paquete</b>
    <span class="small muted" style="font-weight:600">Si es un 12 pack, six o caja, elige la pieza suelta que trae. Al vender piezas que no alcanzan, se abre un paquete solo.</span>
    <div class="row" style="display:grid;grid-template-columns:minmax(0,1fr) 110px">
      <label class="field">Trae piezas de<select id="p-pieza"><option value="">No es paquete</option>${opciones.map((x) => `<option value="${x.id}" ${x.id === p.pieza_id ? 'selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select></label>
      <label class="field">Cuántas<input id="p-piezas" type="number" min="2" max="1000" step="1" inputmode="numeric" value="${p.piezas_por_paquete ? Number(p.piezas_por_paquete) : ''}"></label>
    </div>
    ${p.pieza_id && Number(p.existencia) >= 1 ? `<button class="btn" id="p-abrir" type="button">Abrir 1 paquete ahora</button>` : ''}</div>`;
}

function filaTier(t) {
  return `<div class="row" data-tier style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) 44px;gap:8px;align-items:end">
    <label class="field">Desde (piezas)<input class="t-desde" type="number" min="2" step="1" inputmode="numeric" value="${t.desde === '' ? '' : Number(t.desde)}"></label>
    <label class="field">Precio c/u<input class="t-precio" type="number" min="0" step="0.5" inputmode="decimal" value="${t.precio === '' ? '' : Number(t.precio)}"></label>
    <button class="btn" type="button" data-tierx aria-label="Quitar" style="min-height:44px;padding:0">${ico('x')}</button></div>`;
}
// Mínimo para avisar, proveedor, envase retornable y precio por cantidad (mayoreo)
function bloqueExtra(p) {
  const todos = S.admin?.productos || [];
  const envases = todos.filter((x) => x.es_envase && x.activo && x.id !== p.id);
  const provs = [...new Set(todos.map((x) => x.proveedor).filter(Boolean))];
  return `<div class="card pad stack" style="gap:8px;background:var(--soft);box-shadow:none"><b>Surtido</b>
    <div class="row" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr))">
      <label class="field">Mínimo (avisa al llegar)<input id="p-minimo" type="number" min="0" step="1" inputmode="numeric" value="${p.minimo == null ? '' : Number(p.minimo)}"></label>
      <label class="field">Proveedor<input id="p-prov" list="provs" maxlength="80" value="${esc(p.proveedor || '')}"><datalist id="provs">${provs.map((v) => `<option value="${esc(v)}">`).join('')}</datalist></label></div>
    ${p.es_envase ? `<label class="field">Cartón de este envase (opcional)<select id="p-envid"><option value="">Sin cartón</option>${envases.map((x) => `<option value="${x.id}" ${x.id === p.envase_id ? 'selected' : ''}>${esc(x.nombre)} · depósito ${mxn(x.precio)}</option>`).join('')}</select></label>` : `<label class="field">Envase retornable${envases.length ? '' : ' (primero da de alta el envase como producto)'}<select id="p-envid"><option value="">No usa envase</option>${envases.map((x) => `<option value="${x.id}" ${x.id === p.envase_id ? 'selected' : ''}>${esc(x.nombre)} · depósito ${mxn(x.precio)}</option>`).join('')}</select></label>`}
    </div>
    <div class="card pad stack" style="gap:8px;background:var(--soft);box-shadow:none"><b>Precio por cantidad (mayoreo)</b>
    <span class="small muted" style="font-weight:600">Ej. desde 6 piezas a $20 c/u. Se aplica solo en la caja al llegar a esa cantidad.</span>
    <div id="p-tiers" class="stack" style="gap:6px">${(p.precios || []).map(filaTier).join('')}</div>
    <button class="btn" type="button" id="p-tier-add">Agregar precio por cantidad</button></div>`;
}
function tarjetaAlcohol(c) {
  const a = c.alcohol || { activo: false, desde: '10:00', hasta: '22:00' };
  const cats = [...new Set((S.admin?.productos || []).map((x) => x.categoria))].sort();
  const sel = a.categorias || ['Cerveza', 'Vinos y licores', 'Coolers y preparados'];
  return `<div class="card pad stack" style="max-width:520px"><h3>Horario para vender alcohol</h3>
    <label class="row"><input type="checkbox" id="alc-on" ${a.activo ? 'checked' : ''}> La caja no deja cobrar alcohol fuera de este horario</label>
    <div class="row" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr))">
      <label class="field">Desde<input id="alc-desde" type="time" value="${esc(a.desde || '10:00')}"></label>
      <label class="field">Hasta<input id="alc-hasta" type="time" value="${esc(a.hasta || '22:00')}"></label></div>
    <span class="label">Categorías que cuentan como alcohol</span>
    <div class="row" style="flex-wrap:wrap;gap:6px">${cats.map((k) => `<label class="chip" style="gap:6px"><input type="checkbox" data-alccat="${esc(k)}" ${sel.includes(k) ? 'checked' : ''}> ${esc(k)}</label>`).join('')}</div>
    <p class="small muted" style="margin:0">Revisa el horario que te marca el reglamento de tu municipio. Si el horario pasa de medianoche (por ejemplo 10:00 a 02:00), también funciona.</p>
    <button class="btn primary" data-act="guardar-alcohol">Guardar horario</button></div>`;
}

// ---------- Reportes ----------
const RP = { desde: null, hasta: null, data: null, cargando: false };
const isoDia = (d) => { const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return z.toISOString().slice(0, 10); };
function rangoRapido(k) {
  const h = new Date(); let d = new Date(h);
  if (k === 'ayer') { d.setDate(h.getDate() - 1); return [isoDia(d), isoDia(d)]; }
  if (k === 'semana') { d.setDate(h.getDate() - 6); return [isoDia(d), isoDia(h)]; }
  if (k === 'mes') { d = new Date(h.getFullYear(), h.getMonth(), 1); return [isoDia(d), isoDia(h)]; }
  if (k === 'mespasado') { const a = new Date(h.getFullYear(), h.getMonth() - 1, 1); const b = new Date(h.getFullYear(), h.getMonth(), 0); return [isoDia(a), isoDia(b)]; }
  return [isoDia(h), isoDia(h)];
}
async function cargarReporte() {
  if (!RP.desde) [RP.desde, RP.hasta] = rangoRapido('hoy');
  RP.cargando = true;
  try { RP.data = await api('pos_reporte', { p_token: S.sesion.token, p_desde: RP.desde, p_hasta: RP.hasta }); } catch (e) { showErr(e); }
  RP.cargando = false; if (S.vista === 'admin' && S.adminTab === 'reportes') render();
}
function vistaReportes() {
  if (!RP.desde) [RP.desde, RP.hasta] = rangoRapido('hoy');
  if (!RP.data && !RP.cargando) setTimeout(cargarReporte, 0);
  const R = RP.data; const r = R && R.resumen;
  const tiles = r ? [['Ventas', mxn(r.ventas), `${r.tickets} tickets`], ['Ganancia', mxn(r.utilidad), Number(r.ventas) > 0 ? `${Math.round((Number(r.utilidad) / Number(r.ventas)) * 100)}% de lo vendido` : ''],
    ['Costo de lo vendido', mxn(r.costo), ''], ['Efectivo', mxn(r.efectivo), ''], ['Tarjeta y transferencia', mxn(Number(r.tarjeta) + Number(r.transferencia)), ''],
    ['Fiado', mxn(r.fiado), ''], ['Devoluciones', mxn(r.devoluciones), `${r.canceladas} cancelados`], ['Promos y descuentos', mxn(r.promos_descuentos), ''],
    ...(Number(r.vimo_pedidos) > 0 ? [['Pedidos de Vimo', mxn(r.vimo_total), `${r.vimo_pedidos} pedidos · fuera de caja`]] : [])] : [];
  const tabla = (cab, filas) => `<div class="card" style="overflow-x:auto"><table class="t"><thead><tr>${cab.map((c, i) => `<th scope="col" ${i ? 'class="r"' : ''}>${c}</th>`).join('')}</tr></thead><tbody>${filas || `<tr><td colspan="${cab.length}"><div class="empty">Sin ventas en estas fechas.</div></td></tr>`}</tbody></table></div>`;
  return `<div class="row between"><h2 style="font-size:20px">Reportes</h2>${R ? '<button class="btn" data-act="reporte-excel">Descargar Excel</button>' : ''}</div>
    <div class="row" style="gap:6px;flex-wrap:wrap">${[['hoy', 'Hoy'], ['ayer', 'Ayer'], ['semana', '7 días'], ['mes', 'Este mes'], ['mespasado', 'Mes pasado']].map(([k, l]) => `<button class="chip" data-rprango="${k}">${l}</button>`).join('')}</div>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:end"><label class="field">Desde<input id="rp-desde" type="date" value="${RP.desde}"></label><label class="field">Hasta<input id="rp-hasta" type="date" value="${RP.hasta}"></label><button class="btn primary" data-act="reporte-ver">Ver</button></div>
    ${!R ? '<div class="empty">Cargando…</div>' : `
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px">${tiles.map(([t, v, s]) => `<div class="card pad" style="display:flex;flex-direction:column;gap:2px"><span class="label">${t}</span><b class="num" style="font-size:24px">${v}</b>${s ? `<span class="small muted" style="font-weight:600">${s}</span>` : ''}</div>`).join('')}</div>
    ${Number(r.sin_costo) > 0 ? `<p class="small" style="margin:0;font-weight:700;color:var(--amber)">${r.sin_costo} productos vendidos no tienen costo: su ganancia se cuenta completa. Ponles costo en Productos.</p>` : ''}
    <span class="label">Por día</span>${tabla(['Día', 'Tickets', 'Ventas'], R.por_dia.map((x) => `<tr><th scope="row">${new Date(x.dia + 'T12:00').toLocaleDateString('es-MX', { weekday: 'short', day: '2-digit', month: 'short' })}</th><td class="r">${x.tickets}</td><td class="r">${mxn(x.ventas)}</td></tr>`).join(''))}
    <span class="label">Por categoría</span>${tabla(['Categoría', 'Piezas', 'Vendido', 'Ganancia'], R.por_categoria.map((x) => `<tr><th scope="row">${esc(x.categoria)}</th><td class="r">${fmtN(x.piezas)}</td><td class="r">${mxn(x.importe)}</td><td class="r">${mxn(x.utilidad)}</td></tr>`).join(''))}
    <span class="label">Productos más vendidos</span>${tabla(['Producto', 'Piezas', 'Vendido', 'Ganancia'], R.por_producto.slice(0, 50).map((x) => `<tr><th scope="row" style="font-weight:600">${esc(x.producto)}</th><td class="r">${fmtN(x.piezas)}</td><td class="r">${mxn(x.importe)}</td><td class="r">${x.sin_costo ? '<span class="muted">sin costo</span>' : mxn(x.utilidad)}</td></tr>`).join(''))}
    <span class="label">Por cajero</span>${tabla(['Cajero', 'Tickets', 'Ventas'], R.por_cajero.map((x) => `<tr><th scope="row">${esc(x.cajero)}</th><td class="r">${x.tickets}</td><td class="r">${mxn(x.ventas)}</td></tr>`).join(''))}`}`;
}
async function reporteExcel() {
  const R = RP.data; if (!R) return;
  try { await cargarSheetJS(); } catch (e) { return showErr(e); }
  const X = window.XLSX; const wb = X.utils.book_new(); const r = R.resumen; const n = (v) => Number(v) || 0;
  X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([['Desde', R.desde], ['Hasta', R.hasta], [], ['Ventas', n(r.ventas)], ['Tickets', n(r.tickets)], ['Costo', n(r.costo)], ['Ganancia', n(r.utilidad)],
    ['Efectivo', n(r.efectivo)], ['Tarjeta', n(r.tarjeta)], ['Transferencia', n(r.transferencia)], ['Fiado', n(r.fiado)], ['Devoluciones', n(r.devoluciones)], ['Cancelados', n(r.canceladas)], ['Promos y descuentos', n(r.promos_descuentos)], ['Pedidos de Vimo', n(r.vimo_total)]]), 'Resumen');
  X.utils.book_append_sheet(wb, X.utils.json_to_sheet(R.por_dia.map((x) => ({ Dia: x.dia, Tickets: n(x.tickets), Ventas: n(x.ventas) }))), 'Por día');
  X.utils.book_append_sheet(wb, X.utils.json_to_sheet(R.por_categoria.map((x) => ({ Categoria: x.categoria, Piezas: n(x.piezas), Vendido: n(x.importe), Ganancia: n(x.utilidad) }))), 'Por categoría');
  X.utils.book_append_sheet(wb, X.utils.json_to_sheet(R.por_producto.map((x) => ({ Producto: x.producto, Piezas: n(x.piezas), Vendido: n(x.importe), Ganancia: n(x.utilidad), 'Sin costo': x.sin_costo ? 'sí' : '' }))), 'Productos');
  X.utils.book_append_sheet(wb, X.utils.json_to_sheet(R.por_cajero.map((x) => ({ Cajero: x.cajero, Tickets: n(x.tickets), Ventas: n(x.ventas) }))), 'Por cajero');
  X.writeFile(wb, `lumeza-reporte-${R.desde}-a-${R.hasta}.xlsx`);
}

// ---------- Pedido sugerido ----------
const PS = { dias: 7, data: null, cargando: false };
async function cargarPedido() {
  PS.cargando = true;
  try { PS.data = await api('pos_pedido_sugerido', { p_token: S.sesion.token, p_dias: PS.dias }); } catch (e) { showErr(e); }
  PS.cargando = false; if (S.vista === 'admin' && S.adminTab === 'pedido') render();
}
function pedidoPorProveedor() {
  const g = new Map();
  for (const x of (PS.data || []).filter((y) => Number(y.sugerido) > 0)) { if (!g.has(x.proveedor)) g.set(x.proveedor, []); g.get(x.proveedor).push(x); }
  return g;
}
function textoPedido(prov, l) { return [`Pedido para ${prov}`, ...l.map((x) => `${Number(x.sugerido)} x ${x.nombre}`)].join('\n'); }
function vistaPedido() {
  if (!PS.data && !PS.cargando) setTimeout(cargarPedido, 0);
  const g = pedidoPorProveedor();
  const bloques = [...g.entries()].map(([prov, l], i) => `<div class="card" style="overflow-x:auto"><div class="pad row between" style="border-bottom:1px solid var(--line)"><b>${esc(prov)} · ${l.length} productos</b>
      <div class="row" style="gap:6px"><a class="btn" href="https://wa.me/?text=${encodeURIComponent(textoPedido(prov, l))}" target="_blank" rel="noopener">WhatsApp</a><button class="btn" data-pscopiar="${i}">Copiar</button></div></div>
    <table class="t"><thead><tr><th scope="col">Producto</th><th scope="col" class="r">Hay</th><th scope="col" class="r">Mínimo</th><th scope="col" class="r">Vendido 14 días</th><th scope="col" class="r">Pedir</th></tr></thead><tbody>
    ${l.map((x) => `<tr><th scope="row" style="font-weight:600">${esc(x.nombre)}</th><td class="r" style="${Number(x.disponible) <= 0 ? 'color:var(--red);font-weight:800' : ''}">${fmtN(x.disponible)}</td><td class="r">${x.minimo == null ? '—' : fmtN(x.minimo)}</td><td class="r">${fmtN(x.vendido_14d)}</td><td class="r"><b>${fmtN(x.sugerido)}</b></td></tr>`).join('')}</tbody></table></div>`).join('');
  return `<div class="row between"><h2 style="font-size:20px">Pedido sugerido</h2><button class="btn" data-act="pedido-actualizar">Actualizar</button></div>
    <p class="muted" style="margin:0;font-weight:600">Calcula lo que conviene pedir según lo que se vendió los últimos 14 días, lo que hay (latas en paquetes incluidas) y el mínimo de cada producto.</p>
    <div class="row" style="gap:6px;flex-wrap:wrap"><span class="small muted" style="font-weight:700">Que alcance para</span>${[3, 7, 14].map((d) => `<button class="chip ${PS.dias === d ? 'on' : ''}" data-psdias="${d}">${d} días</button>`).join('')}</div>
    ${!PS.data ? '<div class="empty">Cargando…</div>' : bloques || '<div class="empty">No hace falta pedir nada por ahora. Pon mínimos en Productos para que te avise antes.</div>'}`;
}

// ---------- Promociones ----------
const PR = { data: null, filtro: 'todas' };
const DONDE = { tienda: 'Solo en la tienda', dingo: 'Solo en Dingo', ambos: 'En la tienda y en Dingo' };
async function cargarPromos() {
  try { PR.data = await api('pos_promos', { p_token: S.sesion.token }); S.promos = PR.data.filter((x) => x.activo); store.set('promos', S.promos); } catch (e) { showErr(e); }
  if (S.vista === 'admin' && S.adminTab === 'promos') render();
}
function vistaPromos() {
  if (!PR.data) { setTimeout(cargarPromos, 0); return '<div class="empty">Cargando…</div>'; }
  const prods = new Map((S.admin?.productos || []).map((p) => [p.id, p]));
  const enDingo = (x) => (x.donde || 'tienda') !== 'tienda';
  const enTienda = (x) => (x.donde || 'tienda') !== 'dingo';
  const lista = PR.data.filter((x) => PR.filtro === 'dingo' ? enDingo(x) : PR.filtro === 'tienda' ? enTienda(x) : true);
  const nDingo = PR.data.filter((x) => x.activo && enDingo(x)).length;
  return `<div class="row between"><h2 style="font-size:20px">Promociones</h2><button class="btn primary" data-act="promo-nueva">Agregar promoción</button></div>
    <p class="muted" style="margin:0;font-weight:600">Para cubetas y combos: “6 cervezas de estas por $120”. Se pueden mezclar los productos de la lista. Con 1 pieza es un precio rebajado. Se aplican solas donde elijas: en la caja, en Dingo o en los dos.</p>
    <div class="row" style="gap:6px;flex-wrap:wrap">${[['todas', 'Todas'], ['tienda', 'En la tienda'], ['dingo', `En Dingo (${nDingo})`]].map(([v, l]) => `<button class="chip ${PR.filtro === v ? 'on' : ''}" data-prfiltro="${v}">${l}</button>`).join('')}</div>
    ${PR.filtro === 'dingo' ? '<p class="small muted" style="margin:0">Las promociones de Dingo llegan a la app en menos de un minuto: el cliente ve el precio rebajado o la etiqueta “2 por $40”, y el descuento se resta solo en su pedido. El descuento lo pone la tienda.</p>' : ''}
    <div class="card" style="overflow-x:auto"><table class="t"><thead><tr><th scope="col">Promoción</th><th scope="col" class="r">Piezas</th><th scope="col" class="r">Precio</th><th scope="col">Dónde</th><th scope="col">Estado</th><th scope="col"><br></th></tr></thead><tbody>
    ${lista.map((x) => `<tr style="${x.activo ? '' : 'opacity:.5'}"><th scope="row" style="font-weight:600">${esc(x.nombre)}<br><span class="small muted">${x.productos.map((id) => esc(prods.get(id)?.nombre || '')).filter(Boolean).slice(0, 4).join(', ')}${x.productos.length > 4 ? ` y ${x.productos.length - 4} más` : ''}</span></th>
      <td class="r">${x.cantidad}</td><td class="r">${mxn(x.precio)}</td><td>${{ tienda: 'Tienda', dingo: 'Dingo', ambos: 'Tienda y Dingo' }[x.donde || 'tienda']}</td><td>${x.activo ? 'Activa' : '<span class="muted">Apagada</span>'}</td><td class="r"><button class="btn" data-promo="${x.id}">Editar</button></td></tr>`).join('') || `<tr><td colspan="6"><div class="empty">${PR.filtro === 'dingo' ? 'Sin promociones en Dingo. Agrega una y en “Dónde aplica” elige Dingo.' : 'Sin promociones.'}</div></td></tr>`}
    </tbody></table></div>
    <p class="small muted" style="margin:0">Para un precio de mayoreo de un solo producto (por ejemplo desde 6 piezas), usa “Precio por cantidad” dentro del producto.</p>`;
}
function formPromo(x) {
  const prods = (S.admin?.productos || []).filter((p) => p.activo && !p.es_envase);
  const elegidos = new Set(x ? x.productos : []);
  modal(`<h2>${x ? 'Editar promoción' : 'Nueva promoción'}</h2>
    <label class="field">Nombre<input id="pr-nombre" maxlength="80" value="${esc(x?.nombre || '')}" placeholder="Ej. Cubeta Corona 6 por $120"></label>
    <div class="row" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr))">
      <label class="field">Cuántas piezas<input id="pr-cant" type="number" min="1" max="100" step="1" inputmode="numeric" value="${x?.cantidad ?? 6}"></label>
      <label class="field">Precio de todas<input id="pr-precio" type="number" min="0" step="0.5" inputmode="decimal" value="${x?.precio ?? ''}"></label></div>
    <label class="field">Dónde aplica<select id="pr-donde">${Object.entries(DONDE).map(([v, l]) => `<option value="${v}" ${(x?.donde || (PR.filtro === 'dingo' ? 'dingo' : 'tienda')) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    ${x ? `<label class="row"><input type="checkbox" id="pr-activo" ${x.activo ? 'checked' : ''}> Activa</label>` : ''}
    <span class="label">Productos que entran (<span id="pr-n">${elegidos.size}</span>)</span>
    <input id="pr-buscar" class="search" type="text" placeholder="Filtra por nombre…" autocomplete="off" style="padding-left:14px">
    <div id="pr-lista" class="stack" style="gap:2px;max-height:38vh;overflow:auto">${prods.map((p) => `<label class="row" data-prnom="${esc(norm(p.nombre))}" style="gap:8px;font-weight:600;padding:4px 0"><input type="checkbox" data-prp="${p.id}" ${elegidos.has(p.id) ? 'checked' : ''}> ${esc(p.nombre)} <span class="small muted">${mxn(p.precio)}</span></label>`).join('')}</div>
    <div class="row"><button class="btn" data-act="cerrar">Cancelar</button><button class="btn primary" id="pr-ok" style="flex-grow:1">Guardar</button></div>`);
  $('#pr-buscar').oninput = () => { const q = norm($('#pr-buscar').value); document.querySelectorAll('[data-prnom]').forEach((r) => (r.style.display = !q || r.dataset.prnom.includes(q) ? '' : 'none')); };
  $('#pr-lista').onchange = () => { $('#pr-n').textContent = document.querySelectorAll('[data-prp]:checked').length; };
  $('#pr-ok').onclick = async () => {
    const lista = [...document.querySelectorAll('[data-prp]:checked')].map((i) => i.dataset.prp);
    try {
      await api('pos_admin_promo', { p_token: S.sesion.token, p_id: x?.id || null, p_nombre: $('#pr-nombre').value, p_cantidad: Number($('#pr-cant').value),
        p_precio: Number($('#pr-precio').value), p_activo: x ? $('#pr-activo').checked : true, p_productos: lista, p_donde: $('#pr-donde').value });
      cerrarModal(); toast('Promoción guardada'); PR.data = null; render();
    } catch (e) { showErr(e); }
  };
}

// ---------- Clientes con crédito (fiado) ----------
const CL = { data: null };
async function cargarClientes() {
  try { CL.data = await api('pos_clientes', { p_token: S.sesion.token }); } catch (e) { showErr(e); }
  if (S.vista === 'admin' && S.adminTab === 'clientes') render();
}
// Envases: depósitos por regresar, vencidos (se quedan en la tienda) y devueltos (quién y cuándo)
const EV = { data: null, cargando: false };
async function cargarEnvases() {
  if (EV.cargando) return; EV.cargando = true;
  try { EV.data = await api('pos_envases', { p_token: S.sesion.token }); } catch (e) { showErr(e); EV.data = { pendientes: [], vencidos: [], regresados: [] }; }
  EV.cargando = false; if (S.vista === 'admin' && S.adminTab === 'envases') render();
}
function vistaEnvases() {
  if (!EV.data) { setTimeout(cargarEnvases, 0); return '<div class="empty">Cargando…</div>'; }
  const E = EV.data; const suma = (l) => l.reduce((a, x) => a + Number(x.monto), 0);
  const tarjeta = (t, n, m, rojo) => `<div class="card pad" style="display:flex;flex-direction:column;gap:2px"><span class="label">${t}</span><b class="num" style="font-size:26px;${rojo ? 'color:var(--red)' : ''}">${mxn(m)}</b><span class="small muted" style="font-weight:700">${n} ${n === 1 ? 'depósito' : 'depósitos'}</span></div>`;
  const tabla = (cab, filas, vacio) => `<div class="card" style="overflow-x:auto"><table class="t"><thead><tr>${cab.map((c, i) => `<th scope="col"${i >= cab.length - 2 ? ' class="r"' : ''}>${c}</th>`).join('')}</tr></thead><tbody>${filas || `<tr><td colspan="${cab.length}"><div class="empty">${vacio}</div></td></tr>`}</tbody></table></div>`;
  return `<div class="row between"><h2 style="font-size:20px">Envases</h2><button class="btn" data-act="envases-actualizar">Actualizar</button></div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px">
      ${tarjeta('Por regresar', E.pendientes.length, suma(E.pendientes))}${tarjeta('Vencidos (se quedan en la tienda)', E.vencidos.length, suma(E.vencidos), E.vencidos.length > 0)}${tarjeta('Devueltos a clientes', E.regresados.length, suma(E.regresados))}</div>
    <span class="label">Por regresar</span>
    ${tabla(['Ticket', 'Cliente', 'Envase', 'Vence', 'Depósito'], E.pendientes.map((x) => `<tr><th scope="row">#${x.ticket}<br><span class="small muted">${esc(x.codigo)}</span></th><td>${esc(x.nombre || '')}${x.cobro ? `<br><span class="small muted">cobró ${esc(x.cobro)}</span>` : ''}</td><td>${Number(x.pendientes)} × ${esc(x.envase)}</td><td class="r">${esc(fechaHoraLarga(x.vence_en))}</td><td class="r">${mxn(x.monto)}</td></tr>`).join(''), 'Nadie debe envases.')}
    <span class="label">Vencidos (últimos 60 días)</span>
    ${tabla(['Ticket', 'Cliente', 'Envase', 'Venció', 'Depósito'], E.vencidos.map((x) => `<tr><th scope="row">#${x.ticket}</th><td>${esc(x.nombre || '')}</td><td>${Number(x.pendientes)} × ${esc(x.envase)}</td><td class="r">${esc(fechaHoraLarga(x.vence_en))}</td><td class="r" style="color:var(--red);font-weight:800">${mxn(x.monto)}</td></tr>`).join(''), 'Ningún depósito vencido.')}
    <span class="label">Devueltos (últimos 60 días)</span>
    ${tabla(['Cuándo', 'Quién lo devolvió', 'Depósito', 'Envase', 'Monto'], E.regresados.map((x) => `<tr><th scope="row" style="font-weight:600">${esc(fechaHoraLarga(x.cuando))}<br><span class="small muted">ticket #${x.ticket}</span></th><td>${esc(x.quien || '')}</td><td>ticket #${x.ticket_deposito}${x.nombre ? ' · ' + esc(x.nombre) : ''}<br><span class="small muted">código ${esc(x.codigo)}</span></td><td class="r">${Number(x.cantidad)} × ${esc(x.envase)}</td><td class="r">${mxn(x.monto)}</td></tr>`).join(''), 'Todavía no se devuelve ningún depósito.')}
    <p class="small muted" style="margin:0">El depósito sale en el ticket con un código de barras. La cajera solo lo devuelve escaneando ese código, una vez y dentro de ${Number(E.dias) || 3} días. Cada devolución les llega a ustedes en el Tablero con el nombre de quien la hizo, y cada depósito vencido también. Los envases que regresan suman a la existencia del envase, así el conteo lo cuadra.</p>`;
}
// ---------- Cliente frecuente: sellos por celular y premio del día ----------
// 1 sello por compra desde el mínimo (sin depósitos). Con los sellos completos, el cliente elige 1 de los premios
// del día. La base revisa todo otra vez al cobrar: sellos, tope del premio y que sea premio de hoy.
function fielCfg() { const c = S.estado && S.estado.negocio && S.estado.negocio.config; return (c && c.fidelidad) || {}; }
function fielActivo() { return !!fielCfg().activo; }
const fin4 = (t) => '···' + String(t || '').slice(-4);
function baseSello() {  // lo que cuenta para el sello: productos con promos y descuentos (no depósitos ni devoluciones de envase)
  const prod = S.ticket.reduce((s, l) => s + (l.tipo === 'producto' ? importeDe(l) : l.tipo === 'descuento' ? -l.monto : 0), 0);
  return Math.round((prod - promosTicket().reduce((a, x) => a + x.monto, 0)) * 100) / 100;
}
function lineaFiel() {
  const f = S.fiel; if (!f) return '';
  const base = baseSello(); const min = Number(f.minimo) || 100;
  const tienePremio = S.ticket.some((l) => l.tipo === 'premio_fidelidad');
  const sub = f.premio && !tienePremio ? `Ya juntó ${f.meta} sellos: le toca premio`
    : base >= min ? `Lleva ${f.sellos} de ${f.meta} sellos · esta compra suma 1`
    : `Lleva ${f.sellos} de ${f.meta} sellos · faltan ${mxn(min - base)} para el sello`;
  return `<div class="linea"><div><div class="nom">Cliente frecuente ${esc(fin4(f.telefono))}${f.nombre ? ' · ' + esc(f.nombre) : ''}</div><div class="sub">${sub}</div></div><div class="imp"></div>
    <div class="ctl">${f.premio && !tienePremio && (f.premios || []).length ? '<button class="btn primary" data-act="fiel-premio" style="min-height:36px">Elegir premio</button>' : '<span></span>'}<button class="quitar" data-act="quitar-fiel">${ico('x')}Quitar</button></div></div>`;
}
function clienteFrecuente() {
  modal(`<h2>Cliente frecuente</h2><p class="muted" style="margin:0">Pide el celular del cliente. Cada compra de ${mxn(fielCfg().minimo || 100)} o más le da un sello; con ${Number(fielCfg().sellos) || 10} sellos elige un premio del día.</p>
    <label class="field">Celular (10 números)<input id="fi-tel" type="tel" inputmode="numeric" maxlength="14" autocomplete="off" value="${esc((S.fiel && S.fiel.telefono) || '')}"></label>
    <label class="field">Nombre (opcional)<input id="fi-nom" maxlength="60" autocomplete="off"></label>
    <div class="row"><button class="btn" data-act="cerrar">Cancelar</button><button class="btn primary big" id="fi-buscar" style="flex-grow:1">Buscar</button></div>`);
  const go = async () => {
    const tel = $('#fi-tel').value.replace(/\D/g, '').slice(-10);
    if (tel.length !== 10) return toast('El celular debe tener 10 números.', true);
    let r; try { r = await api('pos_fidelidad', { p_token: S.sesion.token, p_telefono: tel }); } catch (e) { return showErr(e); }
    const nom = $('#fi-nom').value.trim();
    S.fiel = { ...r, nombreNuevo: nom || null, nombre: r.nombre || nom || null };
    cerrarModal(); render();
    if (r.premio && (r.premios || []).length) return elegirPremio();
    toast(r.nuevo ? 'Cliente nuevo: con esta compra empieza a juntar sellos.' : `Lleva ${r.sellos} de ${r.meta} sellos.`);
  };
  $('#fi-buscar').onclick = go; $('#fi-tel').onkeydown = (e) => { if (e.key === 'Enter') go(); }; $('#fi-tel').focus();
}
function elegirPremio() {
  const f = S.fiel; if (!f || !f.premio) return;
  const L = f.premios || [];
  if (!L.length) return toast('Hoy no hay premios con existencia. Que lo cobre en otra visita: sus sellos se guardan.', true);
  modal(`<h2>¡Ya juntó ${f.meta} sellos!</h2><p class="muted" style="margin:0;font-weight:600">Que el cliente elija su premio del día:</p>
    <div class="stack" style="gap:6px">${L.map((p, i) => `<button class="btn big" data-fp="${i}" style="justify-content:space-between;min-height:58px"><b>${esc(p.nombre)}</b><span class="small" style="font-weight:700">Gratis</span></button>`).join('')}</div>
    <p class="small muted" style="margin:0">Si prefiere no llevarlo hoy, sus sellos se guardan.</p>
    <button class="btn" data-act="cerrar">Hoy no</button>`);
  $('#modal').querySelectorAll('[data-fp]').forEach((b) => (b.onclick = () => {
    const p = L[+b.dataset.fp]; cerrarModal();
    S.ticket = S.ticket.filter((l) => l.tipo !== 'premio_fidelidad');
    S.ticket.push({ tipo: 'premio_fidelidad', producto_id: p.id, nombre: p.nombre, precio: 0, cantidad: 1 });
    S.flash = S.ticket.length - 1; render(); S.flash = null;
  }));
}
function avisoSellos(f, conPremio) {
  if (conPremio) return toast(`Premio entregado. Ahora lleva ${f.sellos} de ${f.meta} sellos.`);
  if (f.premio) return toast(`¡Ya juntó ${f.meta} sellos! En su próxima compra elige su premio.`);
  toast(f.sello ? `Sello puesto: lleva ${f.sellos} de ${f.meta}.` : `Sin sello: la compra no llegó a ${mxn(f.minimo)}. Lleva ${f.sellos} de ${f.meta}.`);
}

const FI = { data: null, cargando: false };
const FI_DIAS = [[1, 'Lunes'], [2, 'Martes'], [3, 'Miércoles'], [4, 'Jueves'], [5, 'Viernes'], [6, 'Sábado'], [7, 'Domingo']];
async function cargarFidelidad() {
  if (FI.cargando) return; FI.cargando = true;
  try { FI.data = await api('pos_fidelidad_admin', { p_token: S.sesion.token }); } catch (e) { FI.data = { error: e.message }; }
  FI.cargando = false; if (S.vista === 'admin' && S.adminTab === 'fidelidad') render();
}
function vistaFidelidad() {
  const F = FI.data;
  if (!F) { setTimeout(cargarFidelidad, 0); return '<div class="empty">Cargando…</div>'; }
  if (F.error) return `<div class="alert urgente"><b>No se pudo cargar</b><span>${esc(F.error)}</span></div>`;
  const c = F.config; const R = F.resumen || {};
  const alta = new Set((c.dias_alta || []).map(Number));
  const dia = (d) => new Date(d + 'T12:00:00').toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'short' });
  const fuente = { ventas: 'según las ventas de las últimas 4 semanas', lista: 'de la lista que eligieron', todas: 'de todas las que pueden ser premio' };
  const tarjeta = (t, v, s) => `<div class="card pad" style="display:flex;flex-direction:column;gap:2px"><span class="label">${t}</span><b class="num" style="font-size:24px">${v}</b>${s ? `<span class="small muted" style="font-weight:700">${s}</span>` : ''}</div>`;
  const pct = Number(R.utilidad_con_sello_30) > 0 ? Math.round((Number(R.costo_premios_30) / Number(R.utilidad_con_sello_30)) * 100) : 0;
  const lp = new Set(c.lista_poca || []), la = new Set(c.lista_alta || []);
  const filasEleg = (F.elegibles || []).map((e) => `<tr><th scope="row" style="font-weight:500">${esc(e.nombre)}</th><td class="r">${mxn(e.costo)}</td><td class="r">${Number(e.existencia)}</td><td class="r">${Number(e.vendidas)}</td>
    <td class="r"><input type="checkbox" class="fi-lp" value="${e.id}" ${lp.has(e.id) ? 'checked' : ''} aria-label="Poca venta: ${esc(e.nombre)}"></td><td class="r"><input type="checkbox" class="fi-la" value="${e.id}" ${la.has(e.id) ? 'checked' : ''} aria-label="Más vendidos: ${esc(e.nombre)}"></td></tr>`).join('');
  return `<div class="row between"><h2 style="font-size:20px">Cliente frecuente</h2><button class="btn" data-act="fiel-actualizar">Actualizar</button></div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px">
      ${tarjeta('Clientes', R.clientes || 0)}${tarjeta('Sellos (30 días)', R.sellos_30 || 0, `de ${mxn(R.venta_con_sello_30)} vendidos`)}
      ${tarjeta('Premios (30 días)', R.premios_30 || 0, `costaron ${mxn(R.costo_premios_30)}`)}${tarjeta('Utilidad de esas compras', mxn(R.utilidad_con_sello_30), pct ? `los premios se llevan el ${pct} %` : '')}</div>
    <div class="card pad stack" style="max-width:640px">
      <label class="row" style="gap:10px;font-weight:800"><input type="checkbox" id="fi-activo" ${c.activo ? 'checked' : ''}> Programa prendido (la caja muestra “Cliente frecuente”)</label>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px">
        <label class="field">Sellos para el premio<input id="fi-sellos" type="number" min="3" max="50" value="${Number(c.sellos)}"></label>
        <label class="field">Compra mínima para un sello<input id="fi-minimo" type="number" min="20" step="10" value="${Number(c.minimo)}"></label>
        <label class="field">El premio cuesta máximo ($)<input id="fi-tope" type="number" min="1" step="1" value="${Number(c.tope_costo)}"></label>
        <label class="field">Y máximo este % de la utilidad<input id="fi-pct" type="number" min="1" max="50" value="${Number(c.tope_pct)}"></label>
        <label class="field">Los sellos vencen a los (días)<input id="fi-vence" type="number" min="7" max="365" value="${Number(c.vigencia_dias)}"></label></div>
      <span class="label">Días con premios de los más vendidos (los demás, de poca venta)</span>
      <div class="row" style="flex-wrap:wrap;gap:12px">${FI_DIAS.map(([n, l]) => `<label class="row" style="gap:6px;font-weight:700"><input type="checkbox" class="fi-dia" value="${n}" ${alta.has(n) ? 'checked' : ''}> ${l}</label>`).join('')}</div>
      <button class="btn primary" data-act="fiel-guardar">Guardar</button>
      <p class="small muted" style="margin:0">El premio nunca cuesta más de lo que pongas arriba ni más de ese % de la utilidad que dejaron las compras con sello. Solo entran cervezas sin envase retornable, con costo capturado y con ${Number(c.min_existencia) || 6} piezas o más.</p></div>
    <span class="label">Premios de esta semana</span>
    <div class="card" style="overflow-x:auto"><table class="t"><thead><tr><th scope="col" style="width:22%">Día</th><th scope="col" style="width:18%">Tipo</th><th scope="col">Premios para elegir</th></tr></thead><tbody>
      ${(F.semana || []).map((x) => `<tr><th scope="row" style="font-weight:600">${esc(dia(x.dia))}</th><td>${x.tipo_dia === 'mas_vendidos' ? 'Más vendidos' : 'Poca venta'}</td><td>${(x.opciones || []).map((o) => esc(o.nombre)).join(' · ') || '<span class="muted">Sin premios con existencia</span>'}<br><span class="small muted">${fuente[x.fuente] || ''}</span></td></tr>`).join('')}
    </tbody></table></div>
    <p class="small muted" style="margin:0">${Number(F.dias_con_venta) >= 14 ? 'Lumeza ya elige los premios con las ventas: la mitad que menos se vende va en los días de poca venta y la otra mitad en los de más vendidos.' : `Lumeza elige sola los premios cuando junte 14 días con ventas (lleva ${Number(F.dias_con_venta) || 0}). Mientras, usa la lista de abajo; si la dejan vacía, rota entre todas.`}</p>
    <span class="label">Lista para mientras no hay ventas</span>
    <div class="card" style="overflow-x:auto"><table class="t" style="min-width:560px"><thead><tr><th scope="col" style="width:40%">Producto</th><th scope="col" class="r">Costo</th><th scope="col" class="r">Hay</th><th scope="col" class="r">Vendidas 4 sem.</th><th scope="col" class="r">Poca venta</th><th scope="col" class="r">Más vendidos</th></tr></thead><tbody>
      ${filasEleg || '<tr><td colspan="6"><div class="empty">Ningún producto cumple para ser premio.</div></td></tr>'}</tbody></table></div>
    <span class="label">Últimos premios</span>
    <div class="card" style="overflow-x:auto"><table class="t"><thead><tr><th scope="col">Cuándo</th><th scope="col">Cliente</th><th scope="col">Premio</th><th scope="col" class="r">Costo</th><th scope="col" class="r">Utilidad de sus compras</th></tr></thead><tbody>
      ${(F.canjes || []).map((k) => `<tr><th scope="row" style="font-weight:600">${esc(fechaHoraLarga(k.creado_en))}<br><span class="small muted">ticket #${k.ticket} · ${esc(k.cajera || '')}</span></th><td>${esc(k.telefono)}${k.nombre ? '<br><span class="small muted">' + esc(k.nombre) + '</span>' : ''}</td><td>${esc(k.producto)}</td><td class="r">${mxn(k.costo)}</td><td class="r">${mxn(k.utilidad_sellos)}</td></tr>`).join('') || '<tr><td colspan="5"><div class="empty">Todavía no se da ningún premio.</div></td></tr>'}</tbody></table></div>
    <span class="label">Clientes</span>
    <div class="card" style="overflow-x:auto"><table class="t"><thead><tr><th scope="col">Celular</th><th scope="col">Nombre</th><th scope="col" class="r">Sellos</th><th scope="col" class="r">Premios</th><th scope="col" class="r">Última compra</th></tr></thead><tbody>
      ${(F.clientes || []).map((x) => `<tr><th scope="row" style="font-weight:600">${esc(x.telefono)}</th><td>${esc(x.nombre || '')}</td><td class="r">${Number(x.sellos)}</td><td class="r">${Number(x.premios)}</td><td class="r">${x.ultimo ? esc(fechaHoraLarga(x.ultimo)) : ''}</td></tr>`).join('') || '<tr><td colspan="5"><div class="empty">Todavía no hay clientes frecuentes.</div></td></tr>'}</tbody></table></div>
    <p class="small muted" style="margin:0">Cada premio les llega en el Tablero con quién lo dio y a qué celular. Revisen aquí si un mismo celular junta sellos muy seguido.</p>`;
}
async function guardarFidelidad() {
  const num = (id) => Number($(id).value);
  const marcados = (cls) => [...document.querySelectorAll(cls)].filter((x) => x.checked).map((x) => x.value);
  const cfg = { activo: $('#fi-activo').checked, sellos: num('#fi-sellos'), minimo: num('#fi-minimo'), tope_costo: num('#fi-tope'), tope_pct: num('#fi-pct'),
    vigencia_dias: num('#fi-vence'), dias_alta: marcados('.fi-dia').map(Number), lista_poca: marcados('.fi-lp'), lista_alta: marcados('.fi-la') };
  try {
    const f = await api('pos_fidelidad_guardar', { p_token: S.sesion.token, p_config: cfg });
    if (S.estado && S.estado.negocio && S.estado.negocio.config) S.estado.negocio.config.fidelidad = f;
    toast('Guardado'); FI.data = null; render();
  } catch (e) { showErr(e); }
}

function vistaClientes() {
  if (!CL.data) { setTimeout(cargarClientes, 0); return '<div class="empty">Cargando…</div>'; }
  const debe = CL.data.reduce((a, c) => a + Math.max(0, Number(c.saldo)), 0);
  return `<div class="row between"><h2 style="font-size:20px">Clientes</h2><button class="btn primary" data-act="cliente-nuevo">Agregar cliente</button></div>
    <div class="card pad" style="display:flex;flex-direction:column;gap:2px;max-width:280px"><span class="label">Te deben en total</span><b class="num" style="font-size:28px;color:${debe > 0 ? 'var(--red)' : 'var(--ink)'}">${mxn(debe)}</b></div>
    <div class="card" style="overflow-x:auto"><table class="t"><thead><tr><th scope="col">Cliente</th><th scope="col" class="r">Debe</th><th scope="col" class="r">Límite</th><th scope="col" class="r">Precio mayorista</th><th scope="col"><br></th></tr></thead><tbody>
    ${CL.data.map((c) => `<tr style="${c.activo ? '' : 'opacity:.5'}"><th scope="row" style="font-weight:600">${esc(c.nombre)}${c.telefono ? `<br><span class="small muted">${esc(c.telefono)}</span>` : ''}</th>
      <td class="r" style="${Number(c.saldo) > 0 ? 'color:var(--red);font-weight:800' : ''}">${mxn(c.saldo)}</td><td class="r">${mxn(c.limite)}</td><td class="r">${Number(c.descuento_pct) > 0 ? `<b>${pct2(c.descuento_pct)} % menos</b>` : '<span class="muted">No</span>'}</td>
      <td class="r"><div class="row" style="gap:6px;justify-content:flex-end"><button class="btn" data-clmovs="${c.id}">Movimientos</button><button class="btn" data-cledit="${c.id}">Editar</button></div></td></tr>`).join('') || '<tr><td colspan="5"><div class="empty">Sin clientes. Agrega a quien le fías o le das precio mayorista.</div></td></tr>'}
    </tbody></table></div>
    <p class="small muted" style="margin:0">En la caja se cobra con “Fiado” y se recibe con “Abono de cliente”. La caja no deja pasar del límite. Con “Precio mayorista” la cajera le cobra al cliente su descuento en todo y a ustedes les llega un aviso en el Tablero.</p>`;
}
function formCliente(c) {
  modal(`<h2>${c ? 'Editar cliente' : 'Nuevo cliente'}</h2>
    <label class="field">Nombre<input id="cl-nombre" maxlength="80" value="${esc(c?.nombre || '')}"></label>
    <label class="field">Teléfono (para mandarle su saldo)<input id="cl-tel" type="tel" maxlength="20" value="${esc(c?.telefono || '')}"></label>
    <label class="field">Límite de crédito (0 si no se le fía)<input id="cl-limite" type="number" min="0" step="10" inputmode="decimal" value="${c ? Number(c.limite) : 300}"></label>
    <label class="field">Precio mayorista: % menos en todo (0 = no tiene)<input id="cl-desc" type="number" min="0" max="50" step="0.5" inputmode="decimal" value="${c ? Number(c.descuento_pct || 0) : 0}"></label>
    ${c ? `<label class="row"><input type="checkbox" id="cl-activo" ${c.activo ? 'checked' : ''}> Activo (se le puede fiar)</label>` : ''}
    <div class="row"><button class="btn" data-act="cerrar">Cancelar</button><button class="btn primary" id="cl-ok" style="flex-grow:1">Guardar</button></div>`);
  $('#cl-ok').onclick = async () => {
    try {
      const desc = Number($('#cl-desc').value) || 0;
      if (desc < 0 || desc > 50) return toast('El precio mayorista va de 0 a 50 % menos.', true);
      const r = await api('pos_admin_cliente', { p_token: S.sesion.token, p_id: c?.id || null, p_nombre: $('#cl-nombre').value, p_telefono: $('#cl-tel').value.trim() || null,
        p_limite: Number($('#cl-limite').value), p_activo: c ? $('#cl-activo').checked : true });
      if (desc !== Number(c?.descuento_pct || 0)) await api('pos_admin_cliente_precio', { p_token: S.sesion.token, p_id: r.id || c.id, p_descuento: desc });
      cerrarModal(); toast('Cliente guardado'); CL.data = null; render();
    } catch (e) { showErr(e); }
  };
}
async function verMovsCliente(c) {
  let m; try { m = await api('pos_cliente_movs', { p_token: S.sesion.token, p_cliente: c.id }); } catch (e) { return showErr(e); }
  const neg = (S.sesion.negocio && S.sesion.negocio.nombre) || 'Lumeza';
  const msg = `Hola ${c.nombre}, tu saldo en ${neg} es de ${mxn(c.saldo)}. ¡Gracias!`;
  const tel = (c.telefono || '').replace(/\D/g, '');
  const nombreMov = { cargo: 'Compra fiada', abono: 'Abono', ajuste: 'Ajuste' };
  modal(`<h2>${esc(c.nombre)}</h2><div class="row between"><span class="muted">Debe</span><b class="disp" style="font-size:26px">${mxn(c.saldo)}</b></div>
    <div style="max-height:45vh;overflow:auto"><table class="t"><tbody>${m.map((x) => `<tr><td class="small">${fechaHora(x.creado_en)}</td><td>${nombreMov[x.tipo] || x.tipo}${x.venta_id ? ` · ticket #${x.venta_id}` : ''}${x.nota ? `<br><span class="small muted">${esc(x.nota)}</span>` : ''}</td><td class="r" style="font-weight:700">${x.tipo === 'cargo' ? '+' : '−'}${mxn(Math.abs(Number(x.monto)))}</td></tr>`).join('') || '<tr><td><div class="empty">Sin movimientos.</div></td></tr>'}</tbody></table></div>
    <div class="row" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr))"><a class="btn" href="https://wa.me/${tel.length >= 10 ? (tel.length === 10 ? '52' + tel : tel) : ''}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">Mandar saldo por WhatsApp</a><button class="btn" data-act="cerrar">Cerrar</button></div>`);
}
async function abonoCliente() {
  const c = await elegirCliente(0, { abono: true }); if (!c) return;
  const r = await new Promise((resolve) => {
    modal(`<h2>Abono de ${esc(c.nombre)}</h2><div class="row between"><span class="muted">Debe</span><b class="disp" style="font-size:26px">${mxn(c.saldo)}</b></div>
      <label class="field">Cuánto abona<input id="ab-monto" type="number" min="0" step="0.5" inputmode="decimal" value="${Number(c.saldo)}"></label>
      <div class="chips">${['efectivo', 'tarjeta', 'transferencia'].map((m, i) => `<button class="chip ${i ? '' : 'on'}" data-abm="${m}">${m[0].toUpperCase() + m.slice(1)}</button>`).join('')}</div>
      <div class="row"><button class="btn" id="ab-no">Cancelar</button><button class="btn primary big" id="ab-si" style="flex-grow:1">Recibir abono</button></div>`);
    let met = 'efectivo';
    $('#modal').querySelectorAll('[data-abm]').forEach((b) => (b.onclick = () => { met = b.dataset.abm; $('#modal').querySelectorAll('[data-abm]').forEach((x) => x.classList.toggle('on', x === b)); }));
    $('#ab-no').onclick = () => { cerrarModal(); resolve(null); };
    $('#ab-si').onclick = () => { const v = Number($('#ab-monto').value); if (!(v > 0)) return toast('Escribe el monto.', true); cerrarModal(); resolve({ monto: v, metodo: met }); };
  });
  if (!r) return;
  try {
    const x = await api('pos_abono_cliente', { p_token: S.sesion.token, p_cliente: c.id, p_monto: r.monto, p_metodo: r.metodo });
    toast(`Abono recibido. ${c.nombre} debe ahora ${mxn(x.saldo)}`); refrescar();
  } catch (e) { showErr(e); }
}

// Importar Excel/CSV con SheetJS (se carga solo cuando se usa)
function cargarSheetJS() {
  return new Promise((ok, no) => {
    if (window.XLSX) return ok();
    const s = document.createElement('script'); s.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
    s.onload = ok; s.onerror = () => no(new Error('No se pudo cargar el lector de Excel. Revisa el internet.')); document.head.appendChild(s);
  });
}
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
function mapearFila(f) {
  const m = {}; for (const k of Object.keys(f)) m[norm(k)] = f[k];
  const pick = (...ks) => { for (const k of ks) if (m[k] !== undefined && m[k] !== '') return m[k]; return undefined; };
  const si = (v) => /^(si|sí|s|x|1|true|verdadero)$/i.test(String(v ?? '').trim());
  const num = (v) => (v === undefined ? undefined : Number(String(v).replace(/[$,\s]/g, '')));
  return {
    nombre: pick('nombre', 'producto', 'descripcion', 'articulo'),
    precio: num(pick('precio', 'precioventa', 'pventa', 'venta', 'preciopublico')),
    costo: num(pick('costo', 'preciocompra', 'compra')),
    categoria: pick('categoria', 'tipo', 'familia', 'departamento'),
    codigo_barras: pick('codigo', 'codigobarras', 'codigodebarras', 'ean', 'sku', 'barcode')?.toString(),
    existencia: num(pick('existencia', 'stock', 'inventario', 'cantidad')),
    es_envase: si(pick('envase', 'esenvase', 'retornable')),
    rapido: si(pick('rapido', 'acceso', 'favorito', 'masvendido')),
  };
}
async function importar() {
  modal(`<h2>Importar productos de Excel</h2>
    <p class="muted" style="margin:0">El archivo debe tener una fila de encabezados. Columnas que reconozco: <b>Nombre</b> y <b>Precio</b> (obligatorias), y opcionalmente Categoría, Código de barras, Costo, Existencia, Envase (sí/no), Rápido (sí/no). Si un producto ya existe (mismo código o nombre) se actualiza.</p>
    <input id="imp-file" type="file" accept=".xlsx,.xls,.csv">
    <div id="imp-prev"></div>
    <div class="row"><button class="btn" data-act="cerrar">Cancelar</button><button class="btn primary" id="imp-ok" style="flex-grow:1" disabled>Importar</button></div>`);
  let lista = [];
  $('#imp-file').onchange = async (ev) => {
    try {
      await cargarSheetJS();
      const wb = XLSX.read(await ev.target.files[0].arrayBuffer());
      const filas = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
      lista = filas.map(mapearFila).filter((x) => x.nombre && Number.isFinite(x.precio));
      const malas = filas.length - lista.length;
      $('#imp-prev').innerHTML = `<div class="alert ${lista.length ? 'ok' : 'urgente'}"><b>${lista.length} productos listos para importar</b>${malas ? `<span>${malas} fila(s) sin nombre o precio se omitirán.</span>` : ''}</div>
        <div style="max-height:220px;overflow:auto"><table class="t"><tbody>${lista.slice(0, 50).map((x) => `<tr><td>${esc(x.nombre)}</td><td class="small muted">${esc(x.categoria || '')}</td><td class="r">${mxn(x.precio)}</td></tr>`).join('')}</tbody></table></div>`;
      $('#imp-ok').disabled = !lista.length;
    } catch (e) { showErr(e); }
  };
  $('#imp-ok').onclick = async () => {
    try {
      let n = 0, a = 0;
      for (let i = 0; i < lista.length; i += 200) {
        const r = await api('pos_admin_guardar_productos', { p_token: S.sesion.token, p_lista: lista.slice(i, i + 200) }); n += r.nuevos; a += r.actualizados;
      }
      cerrarModal(); toast(`Importados: ${n} nuevos, ${a} actualizados`); S.productos = []; cargarAdmin();
    } catch (e) { showErr(e); }
  };
}

// ====== Eventos ======
document.addEventListener('click', async (ev) => {
  const el = ev.target.closest('button, [data-verfoto]'); if (!el) return;
  const d = el.dataset;
  // Login
  if (d.lpin) {
    if (d.lpin === 'b') pinLogin = pinLogin.slice(0, -1);
    else if (d.lpin === 'ok') { const p = pinLogin; pinLogin = ''; render(); return entrar(p); }
    else if (pinLogin.length < 6) pinLogin += d.lpin;
    return render();
  }
  if (d.vista) { S.vista = d.vista; if (d.vista === 'inventario') { CT.data = null; CT.reporte = null; } if (d.vista === 'tareas') TA.hoy = null; if (d.vista === 'tablero') S.tablero = null; if (d.vista === 'metas') { MT.data = null; MT.mes = null; } if (d.vista === 'admin') S.admin = null; if (d.vista === 'caja') refrescar(true); return render(); }
  if (d.add) return agregar(d.add);
  if (d.cat) { S.categoria = d.cat; S.filtro = ''; return render(); }
  if (d.mas) { const l = S.ticket[+d.mas]; if (l.max != null && l.cantidad >= l.max) return toast(`Ese depósito solo tiene ${l.max} por regresar.`, true); l.cantidad++; return render(); }
  if (d.menos) { const l = S.ticket[+d.menos]; l.cantidad--; if (l.cantidad <= 0) S.ticket.splice(+d.menos, 1); return render(); }
  if (d.quitar) { S.ticket.splice(+d.quitar, 1); return render(); }
  if (d.pagar) return pagar(d.pagar);
  if (d.cancelar) {
    const r = await pedirTexto(`Cancelar ticket #${d.cancelar}`, 'Motivo de la cancelación', { detalle: 'Se cancela al momento y los dueños reciben un aviso con tu nombre y el motivo.' }); if (!r) return;
    return solicitar('cancelacion', { venta_id: Number(d.cancelar) }, r.texto);
  }
  if (d.tipoCierre) { CAMBIO = { paso: 1, tipo: d.tipoCierre }; return render(); }
  if (d.ticket) {
    try { const v = await api('pos_venta_detalle', { p_token: S.sesion.token, p_folio: Number(d.ticket) }); verTicket({ ...v, cliente: v.cliente, lineas: v.lineas.map((l) => ({ ...l, importe: l.importe })) }); } catch (e) { showErr(e); }
    return;
  }
  if (d.devolver) return elegirDevolucion(Number(d.devolver));
  if (d.rprango) { [RP.desde, RP.hasta] = rangoRapido(d.rprango); RP.data = null; return render(); }
  if (d.psdias) { PS.dias = Number(d.psdias); PS.data = null; return render(); }
  if (d.pscopiar !== undefined) {
    const [prov, l] = [...pedidoPorProveedor().entries()][Number(d.pscopiar)];
    try { await navigator.clipboard.writeText(textoPedido(prov, l)); toast('Pedido copiado'); } catch { toast('No se pudo copiar.', true); } return;
  }
  if (d.promo) return formPromo(PR.data.find((x) => x.id === d.promo));
  if (d.cledit) return formCliente(CL.data.find((x) => x.id === d.cledit));
  if (d.clmovs) return verMovsCliente(CL.data.find((x) => x.id === d.clmovs));
  if (d.admintab) { S.adminTab = d.admintab; if (d.admintab === 'faltantes') { S.falt = null; S.faltMes = null; } return render(); }
  if (d.exfiltro) { S.ex.filtro = d.exfiltro; return render(); }
  if (d.prfiltro) { PR.filtro = d.prfiltro; return render(); }
  if (d.excat !== undefined) { S.ex.cat = d.excat; return render(); }
  if (d.entrada) return verEntrada(d.entrada);
  if (d.verfoto) return verFoto(ev.target.src, 'Ticket');
  if (d.tmarcar) return marcarTarea(d.tmarcar);
  if (d.teditar) return formTareaDef(TA.admin.tareas.find((x) => x.id === d.teditar));
  if (d.tfoto) { try { const r = await api('pos_tarea_foto', { p_token: S.sesion.token, p_id: d.tfoto }); if (r && r.foto) verFoto(r.foto, r.nota || 'Tarea'); } catch (e) { showErr(e); } return; }
  if (d.cmodo) { $('#cf-modo').value = d.cmodo; document.querySelectorAll('[data-cmodo]').forEach((b) => b.classList.toggle('on', b.dataset.cmodo === d.cmodo)); $('#cf-hora-wrap').style.display = d.cmodo === 'hora' ? '' : 'none'; return; }
  if (d.enmas || d.enmenos) { const l = EN.lineas[Number(d.enmas || d.enmenos)]; l.cantidad = Math.max(1, l.cantidad + (d.enmas ? 1 : -1)); return render(); }
  if (d.enquitar) { EN.lineas.splice(Number(d.enquitar), 1); return render(); }
  if (d.ensug) { const p = S.productos.find((x) => x.id === d.ensug); $('#en-buscar').value = ''; $('#en-sug').style.display = 'none'; return enAgregar(p); }
  if (d.cfiltro) { CT.filtro = d.cfiltro; render(); return conteoLigero(true); }
  if (d.ccat !== undefined) { CT.cat = d.ccat; render(); return conteoLigero(true); }
  if (d.cmas || d.cmenos) {
    const pid = d.cmas || d.cmenos; const inp = document.querySelector(`.cinput[data-cid="${pid}"]`);
    const v = Math.max(0, (Number(inp.value) || 0) + (d.cmas ? 1 : -1)); inp.value = v; programarGuardado(pid, String(v)); return;
  }
  if (d.reporte) { try { CT.reporte = await api('pos_conteo_reporte', { p_token: S.sesion.token, p_conteo: d.reporte }); render(); } catch (e) { showErr(e); } return; }
  if (d.editarUsuario) return formUsuario(S.admin.usuarios.find((u) => u.id === d.editarUsuario));
  if (d.editarProducto) return formProducto(S.admin.productos.find((p) => p.id === d.editarProducto));
  if (d.desactivar) {
    if (!confirmarSimple('¿Desactivar este dispositivo? Ya no podrá entrar al sistema.')) return;
    try { await api('pos_admin_desactivar_dispositivo', { p_token: S.sesion.token, p_id: d.desactivar }); cargarAdmin(); } catch (e) { showErr(e); } return;
  }
  if (d.resolver) {
    let nota = null;
    if (d.ok === '0') { const r = await pedirTexto('Rechazar solicitud', 'Motivo (lo verá el cajero)'); if (!r) return; nota = r.texto; }
    try { await api('pos_resolver_solicitud', { p_token: S.sesion.token, p_solicitud: d.resolver, p_aprobar: d.ok === '1', p_nota: nota }); toast(d.ok === '1' ? 'Aprobado' : 'Rechazado'); cargarTablero(); }
    catch (e) { showErr(e); } return;
  }
  switch (d.act) {
    case 'cerrar': return cerrarModal();
    case 'metas-ajustar': return modalMetas();
    case 'metas-ant': case 'metas-sig': { const cfg = MT.data && MT.data.metas; if (!cfg) return; const base = MT.mes || Math.max(1, mesDelPlan(cfg, MT.data.hoy)); MT.mes = Math.max(1, base + (d.act === 'metas-sig' ? 1 : -1)); MT.data = { ...MT.data }; return cargarMetas(); }
    case 'salir': return salir();
    case 'guardar-llave': {
      // Acepta la llave aunque venga con comillas, espacios, saltos de línea o dentro de un enlace
      const crudo = decodeURIComponent($('#llave-in').value || '');
      const m = crudo.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[0-9a-f]{20,}/i);
      if (!m) return toast('No reconozco esa llave. Debe empezar con números y letras, tener un punto en medio y copiarse completa.', true);
      const v = m[0];
      store.set('llave', v); S.llave = v; return render();
    }
    case 'vaciar': S.ticket = []; S.precioEsp = null; S.fiel = null; S.envNombre = ''; return render();
    case 'cliente-frecuente': return clienteFrecuente();
    case 'quitar-fiel': S.ticket = S.ticket.filter((l) => l.tipo !== 'premio_fidelidad'); S.fiel = null; return render();
    case 'fiel-premio': return elegirPremio();
    case 'fiel-guardar': return guardarFidelidad();
    case 'fiel-actualizar': FI.data = null; return render();
    case 'precio-mayorista': return elegirPrecioEsp();
    case 'quitar-precio-esp': S.precioEsp = null; return render();
    case 'devolver-envase': return devolverEnvase();
    case 'retiro': {
      modal(`<h2>Retiro o gasto</h2><p class="muted" style="margin:0">Necesita autorización de un dueño.</p>
        <div class="row" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr))"><button class="btn big" id="t-ret">Retiro de efectivo</button><button class="btn big" id="t-gas">Gasto (hielo, proveedor…)</button></div>
        <button class="btn" data-act="cerrar">Cancelar</button>`);
      const go = async (tipo) => { cerrarModal(); const r = await pedirTexto(tipo === 'retiro' ? 'Retiro de efectivo' : 'Gasto', 'Motivo', { monto: true }); if (r) solicitar(tipo, { monto: r.monto }, r.texto); };
      $('#t-ret').onclick = () => go('retiro'); $('#t-gas').onclick = () => go('gasto'); return;
    }
    case 'cajon': {
      const r = await pedirTexto('Abrir cajón sin venta', 'Motivo', { detalle: 'Se registra y se avisa a los dueños.' }); if (!r) return;
      try { await api('pos_abrir_cajon', { p_token: S.sesion.token, p_motivo: r.texto }); toast('Registrado'); } catch (e) { showErr(e); } return;
    }
    case 'mis-ventas': return verVentasTurno(false);
    case 'abono-cliente': return abonoCliente();
    case 'ticket-ultima': return S.ultimaVenta && verTicket(S.ultimaVenta);
    case 'caja-camara': {
      const c = await escanear('Escanea el producto'); if (!c) return;
      if (esCodigoDeposito(c)) return devolverEnvase(c);
      const limpio = (x) => String(x || '').replace(/^0+/, '');
      const p = S.productos.find((x) => x.activo !== false && x.codigo_barras && (x.codigo_barras === c || limpio(x.codigo_barras) === limpio(c)));
      if (!p) return toast(`No encontré el código ${c}.`, true);
      return agregar(p.id);
    }
    case 'envases-actualizar': EV.data = null; return render();
    case 'reporte-ver': RP.desde = $('#rp-desde').value; RP.hasta = $('#rp-hasta').value; RP.data = null; return render();
    case 'reporte-excel': return reporteExcel();
    case 'pedido-actualizar': PS.data = null; return render();
    case 'promo-nueva': return formPromo(null);
    case 'cliente-nuevo': return formCliente(null);
    case 'guardar-alcohol':
      try {
        const cats = [...document.querySelectorAll('[data-alccat]:checked')].map((i) => i.dataset.alccat);
        await api('pos_admin_config', { p_token: S.sesion.token, p_config: { alcohol: { activo: $('#alc-on').checked, desde: $('#alc-desde').value, hasta: $('#alc-hasta').value, categorias: cats } } });
        toast('Horario guardado'); cargarAdmin(); refrescar();
      } catch (e) { showErr(e); } return;
    case 'pedir-cancelacion': return verVentasTurno(true);
    case 'devolver-producto': return devolverProducto();
    case 'faltantes-mes': S.falt = null; S.faltMes = d.mes || null; return render();
    case 'pedir-descuento': {
      const r = await pedirTexto('Pedir descuento', 'Motivo', { monto: true }); if (r) solicitar('descuento', { monto: r.monto }, r.texto); return;
    }
    case 'autorizar-pin': {
      const pin = await pedirPin('PIN del dueño', 'Un dueño presente autoriza esta solicitud.'); if (!pin) return;
      try { await api('pos_autorizar_con_pin', { p_token: S.sesion.token, p_solicitud: d.id, p_pin_dueno: pin }); toast('Autorizado'); refrescar(); } catch (e) { showErr(e); } return;
    }
    case 'usar-descuento':
      if (S.ticket.some((l) => l.solicitud_id === d.id)) return;
      S.ticket.push({ tipo: 'descuento', solicitud_id: d.id, monto: Number(d.monto), motivo: d.motivo }); return render();
    case 'abrir-turno': {
      const c = leerConteo('c-abrir');
      if (!confirmarSimple(`¿Abrir turno con ${mxn(c.total)} de fondo?`)) return;
      try { await api('pos_abrir_turno', { p_token: S.sesion.token, p_conteo: c.conteo }); toast('Turno abierto'); refrescar(true); } catch (e) { showErr(e); } return;
    }
    case 'ir-cambio':
      if (S.ticket.length) return toast('Primero termina o vacía la venta actual.', true);
      if (cola.items().length) return toast('Hay ventas sin enviar. Espera a tener internet para cambiar de turno.', true);
      CAMBIO = { paso: 1, tipo: 'cambio' }; S.vista = 'cambio'; return render();
    case 'cambio-salir': CAMBIO = null; S.vista = 'caja'; return render();
    case 'entregar': {
      const c = leerConteo('c-entrega');
      const pin = await pedirPin('Firma con tu PIN', `Entregas ${mxn(c.total)}. Después de firmar no se puede corregir.`); if (!pin) return;
      try {
        const r = await api('pos_entregar_turno', { p_token: S.sesion.token, p_pin: pin, p_conteo: c.conteo, p_tipo: CAMBIO.tipo });
        CAMBIO = { ...CAMBIO, paso: 2, resultado: r }; render();
      } catch (e) { showErr(e); } return;
    }
    case 'recibir': return recibirTurno();
    case 'cambio-fin': CAMBIO = null; S.vista = 'caja'; S.sesion = null; store.del('sesion'); return render();
    case 'usuario-nuevo': return formUsuario(null);
    case 'producto-nuevo': return formProducto(null);
    case 'importar': return importar();
    case 'ex-actualizar': S.admin = null; return render();
    case 'dispositivo-nuevo': {
      const r = await pedirTexto('Autorizar dispositivo', 'Nombre (ej. "Celular de Socio 2")'); if (!r) return;
      try {
        const x = await api('pos_admin_crear_dispositivo', { p_token: S.sesion.token, p_nombre: r.texto });
        const link = `${location.origin}${location.pathname}#llave=${x.llave}`;
        modal(`<h2>Enlace de acceso</h2><p class="muted" style="margin:0">Abre este enlace <b>una sola vez</b> en el dispositivo nuevo. No lo compartas en grupos: quien lo tenga puede intentar entrar (aún necesita un PIN).</p>
          <textarea readonly style="width:100%;min-height:90px;font-size:13px;padding:10px;border:1px solid #CFCAC0;border-radius:10px">${esc(link)}</textarea>
          <div class="row"><button class="btn primary" id="cp">Copiar enlace</button><button class="btn" data-act="cerrar">Listo</button></div>`);
        $('#cp').onclick = () => navigator.clipboard.writeText(link).then(() => toast('Copiado'));
        cargarAdmin();
      } catch (e) { showErr(e); } return;
    }
    case 'guardar-ajustes':
      try {
        await api('pos_admin_config', { p_token: S.sesion.token, p_config: { umbral_diferencia: Number($('#cfg-umbral').value), minutos_bloqueo: Number($('#cfg-min').value), productos_conteo_turno: Number($('#cfg-cont').value) } });
        toast('Ajustes guardados'); cargarAdmin();
      } catch (e) { showErr(e); } return;
    case 'conteo-iniciar':
      try { await api('pos_conteo_iniciar', { p_token: S.sesion.token, p_nota: ($('#ct-nota') || {}).value || null }); CT.filtro = 'pendientes'; toast('Conteo iniciado. Ya pueden contar desde los celulares.'); cargarConteo(); } catch (e) { showErr(e); } return;
    case 'conteo-terminar': return terminarConteo();
    case 'conteo-config': {
      const [hh, mm] = ($('#cf-hora').value || '09:00').split(':').map(Number);
      try { await api('pos_conteo_config', { p_token: S.sesion.token, p_modo: $('#cf-modo').value, p_hora: hh + mm / 60, p_max: Number($('#cf-max').value) || 60 }); toast('Ajustes del conteo guardados'); CT.data = null; render(); } catch (e) { showErr(e); }
      return;
    }
    case 'entrada-nueva': EN.lineas = []; EN.proveedor = ''; EN.foto = null; S.vista = 'entrada'; return render();
    case 'entrada-salir': if (EN.lineas.length && !confirmarSimple('¿Descartar esta entrada?')) return; S.vista = 'inventario'; CT.data = null; return render();
    case 'entrada-escanear': { EN.proveedor = $('#en-prov').value; const c = await escanear('Escanea un producto que llegó'); if (!c) return;
      const n = (x) => String(x || '').trim().replace(/^0+/, ''); const p = S.productos.find((x) => x.codigo_barras && n(x.codigo_barras) === n(c));
      if (!p) return toast('Ese código no está en el catálogo. Búscalo por nombre o pide al dueño que lo dé de alta.', true);
      return enAgregar(p); }
    case 'entrada-foto': { EN.proveedor = $('#en-prov').value; const f = await tomarFoto(); if (f) { EN.foto = f; render(); } return; }
    case 'entrada-enviar': {
      EN.proveedor = $('#en-prov').value;
      if (!EN.lineas.length) return toast('Agrega al menos un producto.', true);
      if (!EN.foto && !confirmarSimple('No tomaste foto del ticket. ¿Enviar así?')) return;
      EN.enviando = true; render();
      try { await api('pos_entrada_crear', { p_token: S.sesion.token, p_proveedor: EN.proveedor || null, p_nota: null, p_foto: EN.foto, p_lineas: EN.lineas.map((l) => ({ producto_id: l.producto_id, cantidad: l.cantidad })) });
        EN.enviando = false; EN.lineas = []; EN.foto = null; S.vista = 'inventario'; CT.data = null; toast('Entrada enviada. Un dueño la va a revisar.'); render(); }
      catch (e) { EN.enviando = false; render(); showErr(e); }
      return;
    }
    case 'tarea-nueva': return formTareaDef(null);
    case 'ubic-reintentar': toast('Revisando tu ubicación…'); { const ok = await verificarUbicacion(); if (ok) { toast('Listo, estás en el negocio'); refrescar(); buscarTarea(true); } } return;
    case 'fijar-ubicacion': {
      toast('Obteniendo tu ubicación…');
      const g = await leerGps(); if (g.error) return toast(g.error, true);
      if (!confirmarSimple(`¿Fijar aquí la ubicación del negocio? (precisión ±${Math.round(g.precision)} m)`)) return;
      try { const r = await api('pos_admin_fijar_ubicacion', { p_token: S.sesion.token, p_lat: g.lat, p_lng: g.lng, p_precision: g.precision, p_radio: Number($('#cfg-radio').value) || 150 }); toast(`Ubicación fijada, radio ${r.radio} m`); cargarAdmin(); } catch (e) { showErr(e); }
      return;
    }
    case 'quitar-ubicacion':
      if (!confirmarSimple('¿Quitar la restricción? La app de empleado volverá a funcionar en cualquier lugar.')) return;
      try { await api('pos_admin_fijar_ubicacion', { p_token: S.sesion.token, p_lat: null, p_lng: null, p_precision: null, p_radio: null }); toast('Restricción quitada'); cargarAdmin(); } catch (e) { showErr(e); }
      return;
    case 'tarea-abrir': G.visible = true; return buscarTarea(true);
    case 'tarea-cerrar': G.visible = false; return pintarTarea();
    case 'tarea-listo': return tareaListo();
    case 'tarea-escanear': return tareaEscanear();
    case 'tarea-sin-codigo':
      if (!confirmarSimple('¿Seguro que no tiene código o no se puede leer? A los dueños les aparecerá como "sin escanear".')) return;
      G.codigo = ''; return pintarTarea();
    case 'tarea-mas': case 'tarea-menos': { const i = $('#tarea-n'); i.value = Math.max(0, (Number(i.value) || 0) + (d.act === 'tarea-mas' ? 1 : -1)); return; }
    case 'conteo-cancelar':
      if (!confirmarSimple('¿Cancelar el conteo? Lo contado se descarta y el inventario no cambia.')) return;
      try { await api('pos_conteo_cancelar', { p_token: S.sesion.token, p_conteo: CT.data.conteo.id }); CT.data = null; CT.historial = null; toast('Conteo cancelado'); render(); } catch (e) { showErr(e); } return;
    case 'reporte-cerrar': CT.reporte = null; CT.data = null; return render();
    case 'cambiar-pin': {
      const a = await pedirPin('Tu PIN actual'); if (!a) return;
      const n = await pedirPin('Tu PIN nuevo', 'De 4 a 6 números.'); if (!n) return;
      try { await api('pos_cambiar_pin', { p_token: S.sesion.token, p_pin_actual: a, p_pin_nuevo: n }); toast('PIN cambiado'); } catch (e) { showErr(e); } return;
    }
  }
});

function confirmarSimple(msg) { return window.confirm(msg); }

// Metas: tocar un día de la gráfica muestra su detalle
document.addEventListener('click', (ev) => { const r = ev.target.closest && ev.target.closest('[data-mdet]'); const out = $('#mt-det'); if (r && out) out.textContent = r.dataset.mdet; });

document.addEventListener('input', (ev) => {
  if (ev.target.dataset && ev.target.dataset.encant !== undefined) { const l = EN.lineas[Number(ev.target.dataset.encant)]; if (l) l.cantidad = Math.max(1, Number(ev.target.value) || 1); return; }
  if (ev.target.id === 'en-prov') { EN.proveedor = ev.target.value; return; }
  if (ev.target.id === 'en-buscar') {
    const q = ev.target.value.trim().toLowerCase(); const box = $('#en-sug');
    const l = q.length < 2 ? [] : S.productos.filter((p) => p.nombre.toLowerCase().includes(q) || (p.codigo_barras || '').includes(q)).slice(0, 8);
    box.style.display = l.length ? '' : 'none';
    box.innerHTML = l.map((p) => `<button class="lista-item" data-ensug="${p.id}" style="grid-template-columns:minmax(0,1fr) auto;width:100%;background:none;border:0;border-top:1px solid var(--line);text-align:left;font:inherit;cursor:pointer"><b>${esc(p.nombre)}</b><span class="small muted">${esc(p.categoria)}</span></button>`).join('');
    return;
  }
  if (ev.target.classList && ev.target.classList.contains('cinput')) return programarGuardado(ev.target.dataset.cid, ev.target.value);
  if (ev.target.id === 'ex-buscar') { S.ex.q = ev.target.value; return pintarExistencias(); }
  if (ev.target.id === 'ct-buscar') {
    CT.q = ev.target.value; const box = $('#ct-lista'); if (!box) return;
    const l = productosConteo(); box.innerHTML = l.length ? l.map(filaConteo).join('') : '<div class="empty">Sin resultados</div>'; return;
  }
  if (ev.target.id === 'buscar') {
    S.filtro = ev.target.value; const g = $('#productos'); if (g) g.innerHTML = botonesProductos();
    document.querySelectorAll('.bloques [data-cat]').forEach((c) => c.classList.toggle('on', !S.filtro && c.dataset.cat === S.categoria));
    const zt = $('#zona-titulo'); if (zt) zt.textContent = tituloZona();
  }
  if (ev.target.matches('[data-den]')) {
    const box = ev.target.closest('[id^="c-"]'); const r = leerConteo(box.id);
    const t = $('#tot-' + box.id); if (t) t.textContent = mxn(r.total);
  }
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && ev.target.id === 'tarea-n') { ev.preventDefault(); return tareaListo(); }
  if (G.visible && $('#tarea-fs') && $('#tarea-fs').innerHTML) return;
  if (ev.key === 'Enter' && ev.target.classList && ev.target.classList.contains('cinput')) {
    ev.preventDefault(); const pid = ev.target.dataset.cid; clearTimeout(CT.timers[pid]); delete CT.timers[pid]; guardarConteo(pid, ev.target.value);
    const todos = [...document.querySelectorAll('.cinput')]; const sig = todos[todos.indexOf(ev.target) + 1];
    if (sig) { sig.focus(); sig.select(); } else ev.target.blur();
    return;
  }
  if (ev.key === 'Enter' && ev.target.id === 'ct-buscar') {
    const v = ev.target.value.trim(); const p = S.productos.find((x) => x.codigo_barras && x.codigo_barras === v);
    const inp = p ? document.querySelector(`.cinput[data-cid="${p.id}"]`) : document.querySelector('.cinput');
    if (inp) { inp.focus(); inp.select(); } else toast('Producto no encontrado', true);
    return;
  }
  // Lector de código de barras: escribe el código y manda Enter
  if (ev.target.id === 'buscar' && ev.key === 'Enter') {
    const v = ev.target.value.trim(); if (!v) return;
    if (esCodigoDeposito(v)) { ev.target.value = ''; S.filtro = ''; return devolverEnvase(v); }
    const exacto = S.productos.find((p) => p.codigo_barras && p.codigo_barras === v);
    const lista = productosFiltrados();
    if (exacto) agregar(exacto.id); else if (lista.length === 1) agregar(lista[0].id); else toast('Producto no encontrado', true);
  }
  // Teclado en pantalla de PIN
  if (!S.sesion && S.llave && !$('#modal').innerHTML) {
    if (/^[0-9]$/.test(ev.key) && pinLogin.length < 6) { pinLogin += ev.key; render(); }
    else if (ev.key === 'Backspace') { pinLogin = pinLogin.slice(0, -1); render(); }
    else if (ev.key === 'Enter' && pinLogin.length >= 4) { const p = pinLogin; pinLogin = ''; render(); entrar(p); }
  }
});

// ====== Inicio ======
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
leerLlaveDeUrl();
if (S.sesion) { S.vista = S.sesion.usuario.es_cajero && !(S.sesion.usuario.es_dueno && esCel()) ? 'caja' : 'tablero'; refrescar(true).then(() => buscarTarea(true)); } else render();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.sesion) buscarTarea(esCel()); });
setInterval(() => { if (S.sesion) buscarTarea('auto'); }, 90000);
setInterval(() => { if (S.sesion && S.requiereUbic) verificarUbicacion(); }, 4 * 60000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.sesion && (S.requiereUbic || S.ubicBloqueo)) verificarUbicacion(); });

// Interruptor "Solo dentro del negocio" en Dispositivos
document.addEventListener('change', async (ev) => {
  const id = ev.target.dataset && ev.target.dataset.ubicdisp; if (!id) return;
  try { await api('pos_admin_dispositivo_ubicacion', { p_token: S.sesion.token, p_id: id, p_exigir: ev.target.checked }); toast(ev.target.checked ? 'Ese equipo ahora solo funciona dentro del negocio' : 'Ese equipo funciona en cualquier lugar'); cargarAdmin(); }
  catch (e) { ev.target.checked = !ev.target.checked; showErr(e); }
});
