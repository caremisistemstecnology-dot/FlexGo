'use strict';
/* FlexGo — CityFit · v1.0.6 · Caremi Sistems Technology */
const VERSION = '1.0.6';
const CAREMI_WHATSAPP = '525647923693';
const DEMO = new URLSearchParams(location.search).get('demo') === '1';

const store = {
  get(k, fallback = null) { try { const v = localStorage.getItem('flexgo_' + k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(k, v) { localStorage.setItem('flexgo_' + k, JSON.stringify(v)); },
  remove(k) { localStorage.removeItem('flexgo_' + k); }
};

let connection = store.get('connection', null); // {url, token} | {demo:true}
let session = store.get('session', null);
let operator = store.get('operator', null);
let data = store.get('data', null);
let queue = store.get('queue', []);
let deviceId = store.get('deviceId', null);
if (!deviceId) { deviceId = uuid(); store.set('deviceId', deviceId); }
let view = 'entradas';
let sessionDate = todayLocal();
let syncing = false;
let boutiqueCart = [];
let boutiqueDate = todayLocal();
let cobrarClientId = null;
let photoCache = store.get('photoCache', {});
let photoLoading = new Set();

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}
function todayLocal() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function fmtMoney(cents) {
  const n = (Number(cents || 0) / 100);
  return '$' + n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function cents(v) { return Math.round(Number(String(v || '').replace(/[^0-9.]/g, '')) * 100) || 0; }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function norm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim(); }
function $(sel) { return document.querySelector(sel); }
function saveAll() { store.set('operator', operator); store.set('data', data); store.set('queue', queue); store.set('session', session); store.set('photoCache', photoCache); }
function toast(msg, bad = false) {
  const t = $('#toast'); t.textContent = msg; t.classList.toggle('bad', bad); t.classList.remove('hidden');
  setTimeout(() => t.classList.add('hidden'), 3200);
}
function isAdmin() { return !!(operator && operator.admin); }
function licenseBlocked() { return !!(data && data.license && !data.license.allowed); }

function setStatus() {
  const bar = $('#statusBar');
  if (!operator) { bar.classList.add('hidden'); return; }
  const parts = [];
  let cls = '';
  if (licenseBlocked()) { parts.push('Consulta sin movimientos: ' + licenseText()); cls = 'bad'; }
  else if (data && data.license && data.license.inGrace) { parts.push('Servicio en días de gracia: renueva con Caremi.'); cls = 'warn'; }
  if (!navigator.onLine) parts.push('Sin internet: los movimientos se guardan y sincronizan al volver.');
  if (queue.length) parts.push(queue.length + ' movimiento(s) por sincronizar.');
  if (syncing) parts.push('Sincronizando...');
  if (!parts.length) { bar.classList.add('hidden'); return; }
  bar.textContent = parts.join(' ');
  bar.className = cls;
}
function licenseText() {
  const lic = data && data.license;
  if (!lic) return 'registro pendiente';
  if (lic.status === 'vencida') return 'servicio vencido, renueva con Caremi';
  if (lic.status === 'suspendida') return 'servicio suspendido';
  return 'registro pendiente del dispositivo';
}

function clientPhotoSrc(c) {
  if (!c) return '';
  if (c.photoData) return c.photoData;
  const cached = photoCache[c.id];
  if (cached && cached.dataUrl && (!c.photoId || cached.photoId === c.photoId)) return cached.dataUrl;
  if (c.photoUrl && /^(data:image\/|https?:)/.test(c.photoUrl)) return c.photoUrl;
  return '';
}
function avatarHtml(c, cls = '') {
  const src = clientPhotoSrc(c);
  const initial = esc(String(c && c.name || '?').slice(0, 1));
  return `<div class="avatar ${cls}" data-photo-client="${esc(c && c.id || '')}" data-photo-id="${esc(c && c.photoId || '')}">${src ? `<img src="${esc(src)}" alt="Foto de ${esc(c.name)}">` : initial}</div>`;
}
function mergePhotoCache() {
  if (!data || !data.clients) return;
  data.clients.forEach(c => { const src = clientPhotoSrc(c); if (src) c.photoData = src; });
}
async function loadClientPhotos(root = document) {
  if (!data || !session || !navigator.onLine) return;
  const els = [...root.querySelectorAll('[data-photo-client]')];
  for (const el of els) {
    const id = el.dataset.photoClient; const photoId = el.dataset.photoId || '';
    if (!id || !photoId || el.querySelector('img') || photoLoading.has(id)) continue;
    const cached = photoCache[id];
    if (cached && cached.photoId === photoId && cached.dataUrl) continue;
    photoLoading.add(id);
    try {
      const res = await api('clientPhoto', { clientId: id });
      if (res.photoData) {
        photoCache[id] = { photoId, dataUrl: res.photoData };
        const c = clientById(id); if (c) c.photoData = res.photoData;
        document.querySelectorAll(`[data-photo-client="${CSS.escape(id)}"]`).forEach(x => { x.innerHTML = `<img src="${res.photoData}" alt="Foto del cliente">`; });
        saveAll();
      }
    } catch (e) { /* la foto se reintenta al volver a abrir */ }
    photoLoading.delete(id);
  }
}
/* ---------------- API ---------------- */
async function api(action, payload = {}) {
  if (connection && connection.demo) return DemoBackend.handle(action, payload);
  const res = await fetch(connection.url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(Object.assign({ token: connection.token, action, deviceId, session }, payload))
  });
  const out = await res.json();
  if (!out.ok) throw new Error(out.error || 'Error del servidor');
  return out;
}

function queueOperation(type, payload, optimistic) {
  const op = { uuid: uuid(), type, operatorId: operator.id, createdAt: new Date().toISOString(), payload };
  queue.push(op);
  if (optimistic) optimistic(op);
  saveAll(); setStatus(); render();
  syncQueue();
  return op;
}

let syncPromise = null;
function syncQueue() {
  if (syncPromise) return syncPromise;
  if (!queue.length || !navigator.onLine || !session) return Promise.resolve([]);
  syncing = true; setStatus();
  syncPromise = (async () => {
    try {
      const ops = [...queue];
      const res = await api('sync', { operations: ops, lite: true });
      const done = new Set();
      const failed = [];
      (res.results || []).forEach(r => { if (r.ok) done.add(r.uuid); else failed.push(r); });
      queue = queue.filter(op => !done.has(op.uuid));
      if (failed.length) {
        // Operaciones rechazadas por el servidor: se quitan de la cola y se reconcilia.
        const failedIds = new Set(failed.map(r => r.uuid));
        queue = queue.filter(op => !failedIds.has(op.uuid));
        toast(failed[0].error || 'Un movimiento fue rechazado', true);
      }
      if (res.license && data) data.license = res.license;
      saveAll();
      await refresh();
      return res.results || [];
    } catch (err) {
      return [];
    } finally {
      syncing = false; syncPromise = null; setStatus();
    }
  })();
  return syncPromise;
}

async function refresh(forceLicenseRefresh = false) {
  if (!session) return;
  try {
    const res = await api('bootstrap', { forceLicenseRefresh });
    data = res.data;
    if (data.sessionDate) sessionDate = data.sessionDate;
    mergePhotoCache(); saveAll(); render(); setStatus(); loadClientPhotos();
    if (openTicketUuid) {
      const p = (data.payments || []).find(x => x.uuid === openTicketUuid);
      if (p && p.folio) openTicket(p);
    }
  } catch (err) { /* se conserva la caché local */ }
}

/* ---------------- Demo local (solo ?demo=1, para pruebas) ---------------- */
const DEMO_CLASSES = [{"id": "cla-001", "day": "Lunes", "start": "07:00", "end": "08:00", "instructorId": "ins-aileth-bazan", "instructorName": "Aileth Bazán", "name": "Combate", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-002", "day": "Martes", "start": "07:00", "end": "08:00", "instructorId": "ins-luis-alvarez", "instructorName": "Luis Álvarez", "name": "Reductiva", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-003", "day": "Miércoles", "start": "07:00", "end": "08:00", "instructorId": "ins-jesus-olvera", "instructorName": "Jesús Olvera", "name": "Jumping", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-004", "day": "Jueves", "start": "07:00", "end": "08:00", "instructorId": "ins-ivan-jacinto", "instructorName": "Iván Jacinto", "name": "Pilates", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-005", "day": "Viernes", "start": "07:00", "end": "08:00", "instructorId": "ins-ismael", "instructorName": "Ismael", "name": "GAP", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-006", "day": "Lunes", "start": "08:00", "end": "09:00", "instructorId": "ins-aileth-bazan", "instructorName": "Aileth Bazán", "name": "Spinning", "requiresCapacity": true, "capacityType": "spinning", "saturday": false, "active": true}, {"id": "cla-007", "day": "Martes", "start": "08:00", "end": "09:00", "instructorId": "ins-luis-avila", "instructorName": "Luis Ávila", "name": "Spinning", "requiresCapacity": true, "capacityType": "spinning", "saturday": false, "active": true}, {"id": "cla-008", "day": "Miércoles", "start": "08:00", "end": "09:00", "instructorId": "ins-jesus-olvera", "instructorName": "Jesús Olvera", "name": "Spinning", "requiresCapacity": true, "capacityType": "spinning", "saturday": false, "active": true}, {"id": "cla-009", "day": "Jueves", "start": "08:00", "end": "09:00", "instructorId": "ins-ivan-jacinto", "instructorName": "Iván Jacinto", "name": "Spinning", "requiresCapacity": true, "capacityType": "spinning", "saturday": false, "active": true}, {"id": "cla-010", "day": "Viernes", "start": "08:00", "end": "09:00", "instructorId": "ins-ismael", "instructorName": "Ismael", "name": "Spinning", "requiresCapacity": true, "capacityType": "spinning", "saturday": false, "active": true}, {"id": "cla-011", "day": "Lunes", "start": "08:00", "end": "09:00", "instructorId": "ins-jesus-olvera", "instructorName": "Jesús Olvera", "name": "Entrenamiento Reductivo", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-012", "day": "Martes", "start": "08:00", "end": "09:00", "instructorId": "ins-luis-alvarez", "instructorName": "Luis Álvarez", "name": "Jumping", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-013", "day": "Miércoles", "start": "08:00", "end": "09:00", "instructorId": "ins-aileth-bazan", "instructorName": "Aileth Bazán", "name": "Clínica de Abdomen", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-014", "day": "Jueves", "start": "08:00", "end": "09:00", "instructorId": "ins-luis-alvarez", "instructorName": "Luis Álvarez", "name": "Jumping", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-015", "day": "Viernes", "start": "08:00", "end": "09:00", "instructorId": "ins-ivan-jacinto", "instructorName": "Iván Jacinto", "name": "Funcional", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-016", "day": "Lunes", "start": "09:00", "end": "10:00", "instructorId": "ins-jesus-olvera", "instructorName": "Jesús Olvera", "name": "Body Barra", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-017", "day": "Martes", "start": "09:00", "end": "10:00", "instructorId": "ins-luis-avila", "instructorName": "Luis Ávila", "name": "Funcional", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-018", "day": "Miércoles", "start": "09:00", "end": "10:00", "instructorId": "ins-jesus-olvera", "instructorName": "Jesús Olvera", "name": "Combate", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-019", "day": "Jueves", "start": "09:00", "end": "10:00", "instructorId": "ins-luis-alvarez", "instructorName": "Luis Álvarez", "name": "Entrenamiento Reductivo", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-020", "day": "Viernes", "start": "09:00", "end": "10:00", "instructorId": "ins-ivan-jacinto", "instructorName": "Iván Jacinto", "name": "Pilates", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-021", "day": "Lunes", "start": "18:00", "end": "19:00", "instructorId": "ins-luis-alvarez", "instructorName": "Luis Álvarez", "name": "Zumba Strong", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-022", "day": "Martes", "start": "18:00", "end": "19:00", "instructorId": "ins-luis-avila", "instructorName": "Luis Ávila", "name": "Funcional", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-023", "day": "Miércoles", "start": "18:00", "end": "19:00", "instructorId": "ins-ari-velazquez", "instructorName": "Ari Velázquez", "name": "Jumping", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-024", "day": "Jueves", "start": "18:00", "end": "19:00", "instructorId": "ins-luis-alvarez", "instructorName": "Luis Álvarez", "name": "Reductiva", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-025", "day": "Viernes", "start": "18:00", "end": "19:00", "instructorId": "ins-aileth-bazan", "instructorName": "Aileth Bazán", "name": "Funcional", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-026", "day": "Lunes", "start": "18:00", "end": "19:00", "instructorId": "ins-luis-avila", "instructorName": "Luis Ávila", "name": "Spinning", "requiresCapacity": true, "capacityType": "spinning", "saturday": false, "active": true}, {"id": "cla-027", "day": "Martes", "start": "18:00", "end": "19:00", "instructorId": "ins-jesus-olvera", "instructorName": "Jesús Olvera", "name": "Spinning", "requiresCapacity": true, "capacityType": "spinning", "saturday": false, "active": true}, {"id": "cla-028", "day": "Miércoles", "start": "18:00", "end": "19:00", "instructorId": "ins-ivan-jacinto", "instructorName": "Iván Jacinto", "name": "Spinning", "requiresCapacity": true, "capacityType": "spinning", "saturday": false, "active": true}, {"id": "cla-029", "day": "Jueves", "start": "18:00", "end": "19:00", "instructorId": "ins-luis-avila", "instructorName": "Luis Ávila", "name": "Spinning", "requiresCapacity": true, "capacityType": "spinning", "saturday": false, "active": true}, {"id": "cla-030", "day": "Lunes", "start": "19:00", "end": "20:00", "instructorId": "ins-luis-avila", "instructorName": "Luis Ávila", "name": "Spinning", "requiresCapacity": true, "capacityType": "spinning", "saturday": false, "active": true}, {"id": "cla-031", "day": "Martes", "start": "19:00", "end": "20:00", "instructorId": "ins-jesus-olvera", "instructorName": "Jesús Olvera", "name": "Spinning", "requiresCapacity": true, "capacityType": "spinning", "saturday": false, "active": true}, {"id": "cla-032", "day": "Miércoles", "start": "19:00", "end": "20:00", "instructorId": "ins-ivan-jacinto", "instructorName": "Iván Jacinto", "name": "Spinning", "requiresCapacity": true, "capacityType": "spinning", "saturday": false, "active": true}, {"id": "cla-033", "day": "Jueves", "start": "19:00", "end": "20:00", "instructorId": "ins-luis-avila", "instructorName": "Luis Ávila", "name": "Spinning", "requiresCapacity": true, "capacityType": "spinning", "saturday": false, "active": true}, {"id": "cla-034", "day": "Viernes", "start": "19:00", "end": "20:00", "instructorId": "ins-ivan-jacinto", "instructorName": "Iván Jacinto", "name": "Spinning", "requiresCapacity": true, "capacityType": "spinning", "saturday": false, "active": true}, {"id": "cla-035", "day": "Lunes", "start": "19:00", "end": "20:00", "instructorId": "ins-cesar-gutierrez", "instructorName": "Cesar Gutiérrez", "name": "Step Básico", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-036", "day": "Martes", "start": "19:00", "end": "20:00", "instructorId": "ins-luis-avila", "instructorName": "Luis Ávila", "name": "GAP", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-037", "day": "Miércoles", "start": "19:00", "end": "20:00", "instructorId": "ins-aileth-bazan", "instructorName": "Aileth Bazán", "name": "Funcional", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-038", "day": "Jueves", "start": "19:00", "end": "20:00", "instructorId": "ins-luis-alvarez", "instructorName": "Luis Álvarez", "name": "Jumping", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-039", "day": "Viernes", "start": "19:00", "end": "20:00", "instructorId": "ins-alex-rodriguez", "instructorName": "Alex Rodríguez", "name": "Zumba", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-040", "day": "Lunes", "start": "20:00", "end": "21:00", "instructorId": "ins-luis-alvarez", "instructorName": "Luis Álvarez", "name": "Jumping", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-041", "day": "Martes", "start": "20:00", "end": "21:00", "instructorId": "ins-jesus-olvera", "instructorName": "Jesús Olvera", "name": "Combate", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-042", "day": "Miércoles", "start": "20:00", "end": "21:00", "instructorId": "ins-aileth-bazan", "instructorName": "Aileth Bazán", "name": "Reductiva", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-043", "day": "Jueves", "start": "20:00", "end": "21:00", "instructorId": "ins-luis-avila", "instructorName": "Luis Ávila", "name": "PEC", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-044", "day": "Viernes", "start": "20:00", "end": "21:00", "instructorId": "ins-ivan-jacinto", "instructorName": "Iván Jacinto", "name": "Pilates", "requiresCapacity": false, "capacityType": "", "saturday": false, "active": true}, {"id": "cla-045", "day": "Sábado", "start": "08:00", "end": "09:00", "instructorId": "", "instructorName": "Invitado especial (Mariana captura cada sábado)", "name": "Especial sabatina", "requiresCapacity": true, "capacityType": "sabatina", "saturday": true, "active": true}];
const DemoBackend = {
  state: null,
  seed() {
    const today = todayLocal();
    this.state = {
      folio: 2,
      config: {
        businessName: 'CityFit', address: 'Av. Ilhuicamina (Calle 24) #79, Col. Maravillas, Cd. Neza', whatsapp: '5571326374',
        prices: { diaCents: 6000, semanaCents: 20000, mesCents: 45000, anualCents: 450000, sabatinaZumbaCents: 7000, sabatinaEspecialCents: 9000 },
        bicycles: 12, releaseMinutes: 10, promoAlertDays: 3, expiryWarningDays: 3, boutiqueNextCode: '0340', pushVapidPublicKey: '', pushConfigured: false
      },
      operators: [
        { id: 'op-mariana', name: 'Mariana', admin: true },
        { id: 'op-recepcion1', name: 'Recepción 1', admin: false },
        { id: 'op-recepcion2', name: 'Recepción 2', admin: false }
      ],
      clients: [
        { id: 'cli-demo1', name: 'Cliente Demo Uno', phone: '5500000001', birthDate: '1992-03-04', emergencyContact: 'Contacto 5500000002', key4: '0123', photoUrl: '', active: true },
        { id: 'cli-demo2', name: 'Cliente Demo Dos', phone: '5500000003', birthDate: '1988-07-09', emergencyContact: '', key4: '7777', photoUrl: '', active: true }
      ],
      instructors: [
        { id: 'ins-aileth-bazan', name: 'Aileth Bazán', active: true, payType: 'clase', payAmountCents: 15000, fixedWeeklyCents: null, notes: '' },
        { id: 'ins-luis-avila', name: 'Luis Ávila', active: true, payType: 'hora', payAmountCents: 18000, fixedWeeklyCents: null, notes: '' },
        { id: 'ins-luis-alvarez', name: 'Luis Álvarez', active: true, payType: 'fijo', payAmountCents: null, fixedWeeklyCents: 120000, notes: '' }
      ],
      classes: JSON.parse(JSON.stringify(DEMO_CLASSES)),
      saturdays: {},
      subscriptions: [
        { id: 'sub-demo1', clientId: 'cli-demo1', clientName: 'Cliente Demo Uno', type: 'mes', months: 1, start: today, end: addDays(today, 29), status: 'activa', baseCents: 45000, promoId: 'promo-navidad-2026', promoName: 'Membresía Navidad', discountCents: 7100, totalCents: 37900, gift: '', paymentUuid: 'demo-pay0' }
      ],
      payments: [
        { uuid: 'demo-pay0', folio: 1, date: today, createdAt: new Date().toISOString(), clientId: 'cli-demo1', clientName: 'Cliente Demo Uno', conceptType: 'suscripcion', conceptId: '', description: 'Suscripción 1 mes', baseCents: 45000, promoId: 'promo-navidad-2026', promoName: 'Membresía Navidad', discountCents: 7100, totalCents: 37900, paymentMethod: 'tarjeta', operatorName: 'Recepción 1', status: 'activo', items: [] }
      ],
      entries: [], corrections: [], reservations: [],
      promotions: [
        { id: 'promo-navidad-2026', name: 'Membresía Navidad', type: 'membresia_paquete', start: '2026-11-27', end: '2026-12-19', active: true, appliesTo: 'todos', conditions: 'Válido 27 noviembre al 19 diciembre 2026. Regalo a los primeros 50 trimestres.', benefitType: 'precio_paquete', price1Cents: 37900, price2Cents: 69900, price3Cents: 89900, percent: null, amountCents: null, firstNLimit: 50, usedCount: 1, giftDescription: 'Regalo especial (Mariana lo define)', categories: '', combinable: false },
        { id: 'promo-boutique-2026', name: 'City Boutique 20%', type: 'boutique_porcentaje', start: '2026-12-14', end: '2026-12-19', active: true, appliesTo: 'boutique', conditions: '20% del 14 al 19 de diciembre.', benefitType: 'porcentaje', price1Cents: null, price2Cents: null, price3Cents: null, percent: 20, amountCents: null, firstNLimit: null, usedCount: 0, giftDescription: '', categories: 'Gorras,Pans,Lociones,Perfumes,Bolsas,Mochilas,Petacas,Tenis,Accesorios', combinable: false }
      ],
      products: [
        { code: 'GOR-1', name: 'Gorra CityFit', category: 'Gorras', priceCents: 20000, stock: 8, active: true },
        { code: 'TER-1', name: 'Termo CityFit', category: 'Accesorios', priceCents: 15000, stock: 5, active: true },
        { code: 'PAN-1', name: 'Pans CityFit', category: 'Pans', priceCents: 35000, stock: 3, active: true }
      ],
      alerts: [], cuts: [], processed: {}
    };
  },
  license() { return { status: 'prueba', rawStatus: 'prueba', allowed: true, inGrace: false, expiresAt: addDays(todayLocal(), 14), graceUntil: addDays(todayLocal(), 17), deviceId, source: 'demo', reason: '' }; },
  sessionsFor(date) {
    if (!this.state) this.seed();
    const day = weekdayName(date);
    return this.state.classes.filter(c => c.active && c.day === day).map(c => {
      const s = { sessionId: date + '|' + c.id, date, day, classId: c.id, className: c.name, instructorId: c.instructorId, instructorName: c.instructorName, start: c.start, end: c.end, requiresCapacity: c.requiresCapacity, capacityType: c.capacityType, saturday: c.saturday, capacity: c.capacityType === 'spinning' ? this.state.config.bicycles : null, costCents: 0, captured: true };
      if (c.saturday) {
        const sab = this.state.saturdays[date];
        if (sab) { s.instructorName = sab.instructorName; s.className = sab.className; s.costCents = sab.costCents; s.capacity = sab.capacity; }
        else { s.captured = false; s.costCents = this.state.config.prices.sabatinaEspecialCents; }
      }
      s.reserved = this.state.reservations.filter(r => r.sessionId === s.sessionId && ['activo', 'convertido'].includes(r.status)).length;
      s.entries = this.state.entries.filter(e => e.sessionId === s.sessionId && e.status === 'activa').length;
      s.available = s.capacity == null ? null : Math.max(0, s.capacity - Math.max(s.reserved, s.entries));
      return s;
    }).sort((a, b) => (a.start + a.className).localeCompare(b.start + b.className));
  },
  bootstrap(op) {
    const today = todayLocal();
    this.ensureAlerts();
    return JSON.parse(JSON.stringify({
      version: VERSION, serverTime: new Date().toISOString(), restricted: false,
      operator: op, operators: this.state.operators, config: this.state.config, license: this.license(),
      clients: this.state.clients, instructors: this.state.instructors, classes: this.state.classes,
      sessions: this.sessionsFor(today), sessionDate: today,
      subscriptions: this.state.subscriptions, payments: this.state.payments,
      entries: this.state.entries, corrections: this.state.corrections,
      reservations: this.state.reservations, promotions: this.state.promotions,
      products: this.state.products,
      alerts: this.state.alerts.filter(a => a.status === 'pendiente' && a.recipientId === op.id),
      cuts: this.state.cuts, admin: op.admin
    }));
  },
  ensureAlerts() {
    const today = todayLocal(); const limit = addDays(today, this.state.config.promoAlertDays);
    this.state.promotions.forEach(p => {
      if (p.active && p.end >= today && p.end <= limit && !this.state.alerts.some(a => a.type === 'promo_por_caducar' && a.data.promoId === p.id && a.data.end === p.end && a.status === 'pendiente')) {
        this.state.alerts.push({ id: 'al-' + uuid(), date: today, createdAt: new Date().toISOString(), type: 'promo_por_caducar', recipientId: 'op-mariana', title: 'Promoción por caducar', message: 'La promoción "' + p.name + '" vence el ' + p.end + '. Renueva o reemplaza.', status: 'pendiente', readAt: '', data: { promoId: p.id, end: p.end } });
      }
    });
  },
  async handle(action, payload) {
    if (!this.state) this.seed();
    if (action === 'clientPhoto') { const c = this.state.clients.find(x => x.id === payload.clientId); return { ok: true, photoData: c ? (c.photoData || '') : '' }; }
    if (action === 'operators') return { ok: true, operators: this.state.operators, license: this.license() };
    if (action === 'login') {
      const op = this.state.operators.find(o => o.id === payload.operatorId);
      if (!op || String(payload.pin || '') !== '1234') throw new Error('Clave incorrecta');
      return { ok: true, session: 'demo-session', operator: op, license: this.license(), data: this.bootstrap(op) };
    }
    const op = operator;
    if (action === 'bootstrap') return { ok: true, data: this.bootstrap(op) };
    if (action === 'tickets') return { ok: true, tickets: this.state.payments };
    if (action === 'instructorReport') {
      if (!op.admin) throw new Error('No disponible en esta sesión');
      return { ok: true, report: this.instructorReport(payload.from, payload.to) };
    }
    if (action === 'sync') {
      const results = (payload.operations || []).map(o => {
        if (this.state.processed[o.uuid]) return Object.assign({}, this.state.processed[o.uuid], { duplicate: true });
        try {
          const r = this.applyOp(op, o);
          r.ok = true; r.uuid = o.uuid;
          this.state.processed[o.uuid] = r;
          return r;
        } catch (err) { return { uuid: o.uuid, ok: false, error: err.message }; }
      });
      if (payload.lite) return { ok: true, results, license: this.license(), serverTime: new Date().toISOString() };
      return { ok: true, results, data: this.bootstrap(op) };
    }
    throw new Error('Acción no válida');
  },
  promoFor(date, months, isRenewal) {
    return this.state.promotions.find(p => p.active && p.type === 'membresia_paquete' && p.start <= date && date <= p.end && (p.appliesTo === 'todos' || (p.appliesTo === 'nuevos' && !isRenewal) || (p.appliesTo === 'renovaciones' && isRenewal))) || null;
  },
  applyOp(op, o) {
    const p = o.payload || {}; const st = this.state; const today = todayLocal();
    const findClient = id => st.clients.find(c => c.id === id);
    if (o.type === 'createClient') {
      if (st.clients.some(c => c.key4 === p.key4 && c.active)) throw new Error('Esa clave de 4 dígitos ya está asignada');
      const id = 'cli-' + uuid();
      st.clients.push({ id, name: p.name, phone: p.phone || '', birthDate: p.birthDate || '', emergencyContact: p.emergencyContact || '', key4: p.key4, photoUrl: '', photoId: p.photoData ? 'demo-photo-' + id : '', hasPhoto: !!p.photoData, photoData: p.photoData || '', active: true });
      return { clientId: id, key4: p.key4 };
    }
    if (o.type === 'updateClient') {
      const c = findClient(p.clientId); if (!c) throw new Error('Cliente no encontrado');
      Object.assign(c, { name: p.name ?? c.name, phone: p.phone ?? c.phone, birthDate: p.birthDate ?? c.birthDate, emergencyContact: p.emergencyContact ?? c.emergencyContact, key4: p.key4 ?? c.key4, active: p.active ?? c.active }); if (p.photoData !== undefined) { c.photoData = p.photoData || ''; c.hasPhoto = !!p.photoData; c.photoId = p.photoData ? 'demo-photo-' + c.id : ''; }
      return { clientId: c.id };
    }
    if (o.type === 'subscriptionPayment') {
      const client = findClient(p.clientId); if (!client) throw new Error('Cliente no encontrado');
      const date = p.date || today;
      const plans = { dia: [0, 1, st.config.prices.diaCents, 'Día por clase'], semana: [0, 7, st.config.prices.semanaCents, 'Semana'], mes: [1, 0, st.config.prices.mesCents, '1 mes'], paquete2: [2, 0, st.config.prices.mesCents * 2, '2 meses'], paquete3: [3, 0, st.config.prices.mesCents * 3, '3 meses'], anual: [12, 0, st.config.prices.anualCents, 'Anualidad'] };
      const [months, days, base, label] = plans[p.type];
      const prior = [...st.subscriptions].reverse().find(s => s.clientId === client.id && s.status === 'activa');
      let promo = null, discount = 0, gift = '';
      if (months >= 1 && months <= 3) {
        promo = this.promoFor(date, months, !!prior);
        if (promo) {
          const pp = months === 1 ? promo.price1Cents : months === 2 ? promo.price2Cents : promo.price3Cents;
          if (pp != null) { discount = Math.max(0, base - pp); if (months === 3 && promo.firstNLimit != null && promo.usedCount < promo.firstNLimit) gift = promo.giftDescription; }
        }
      }
      const start = prior && prior.end >= date ? addDays(prior.end, 1) : date;
      const end = months > 0 ? addDays(addMonths(start, months), -1) : addDays(start, days - 1);
      const folio = st.folio++;
      const total = base - discount;
      st.payments.push({ uuid: o.uuid, folio, date, createdAt: o.createdAt, clientId: client.id, clientName: client.name, conceptType: 'suscripcion', conceptId: '', description: 'Suscripción ' + label, baseCents: base, promoId: promo ? promo.id : '', promoName: promo ? promo.name : '', discountCents: discount, totalCents: total, paymentMethod: p.paymentMethod, operatorName: op.name, status: 'activo', items: [] });
      const subId = 'sub-' + uuid();
      st.subscriptions.push({ id: subId, clientId: client.id, clientName: client.name, type: p.type, months, start, end, status: 'activa', baseCents: base, promoId: promo ? promo.id : '', promoName: promo ? promo.name : '', discountCents: discount, totalCents: total, gift, paymentUuid: o.uuid });
      if (promo && months === 3 && promo.firstNLimit != null) promo.usedCount++;
      return { folio, subscriptionId: subId, start, end, totalCents: total, baseCents: base, discountCents: discount, gift, promoName: promo ? promo.name : '' };
    }
    if (o.type === 'registerEntry' || o.type === 'classPayment') {
      const client = p.clientId ? findClient(p.clientId) : st.clients.find(c => c.key4 === p.key4 && c.active);
      if (!client) throw new Error('Cliente no encontrado con esa clave');
      const date = (p.sessionId || '').split('|')[0];
      const session = this.sessionsFor(date).find(s => s.sessionId === p.sessionId);
      if (!session) throw new Error('Clase no encontrada');
      let paymentUuid = p.paymentUuid || '';
      const charge = () => {
        const base = session.saturday ? session.costCents : st.config.prices.diaCents;
        const folio = st.folio++;
        paymentUuid = o.uuid + '-pago';
        st.payments.push({ uuid: paymentUuid, folio, date: session.date, createdAt: o.createdAt, clientId: client.id, clientName: client.name, conceptType: session.saturday ? 'sabatina' : 'clase', conceptId: session.sessionId, description: session.className, baseCents: base, promoId: '', promoName: '', discountCents: 0, totalCents: base, paymentMethod: p.paymentMethod || 'efectivo', operatorName: op.name, status: 'activo', items: [] });
        return folio;
      };
      if (o.type === 'classPayment') { const folio = charge(); return { folio, totalCents: session.saturday ? session.costCents : st.config.prices.diaCents, sessionId: session.sessionId }; }
      if (st.entries.some(e => e.clientId === client.id && e.sessionId === session.sessionId && e.status === 'activa')) throw new Error('Esa entrada ya está registrada');
      let accessType = '';
      const sub = st.subscriptions.find(s => s.clientId === client.id && s.status === 'activa' && s.start <= session.date && session.date <= s.end);
      if (session.saturday) { if (!session.captured) throw new Error('Mariana aún no captura la sabatina'); if (!paymentUuid) charge(); accessType = 'sabatina'; }
      else if (sub) accessType = 'suscripcion';
      else if (paymentUuid) accessType = 'dia';
      else if (p.paymentMethod) { charge(); accessType = 'dia'; }
      else throw new Error('Sin suscripción activa: cobra por clase o renueva');
      const own = st.reservations.find(r => r.sessionId === session.sessionId && r.clientId === client.id && r.status === 'activo');
      if (session.requiresCapacity && session.capacity != null && !own && Math.max(session.entries, session.reserved) >= session.capacity) throw new Error('Cupo lleno en esta clase');
      if (own) own.status = 'convertido';
      const id = 'ent-' + uuid();
      st.entries.push({ id, uuid: o.uuid, date: session.date, createdAt: o.createdAt, clientId: client.id, clientName: client.name, key4: client.key4, sessionId: session.sessionId, classId: session.classId, className: session.className, instructorId: session.instructorId, instructorName: session.instructorName, start: session.start, end: session.end, accessType, paymentUuid, status: 'activa', correctionOfId: '', operatorName: op.name });
      return { entryId: id, accessType, clientName: client.name, className: session.className };
    }
    if (o.type === 'correctEntry') {
      if (!String(p.reason || '').trim()) throw new Error('La corrección necesita la razón');
      const original = st.entries.find(e => e.id === p.entryId);
      if (!original) throw new Error('Entrada no encontrada');
      original.status = 'corregida';
      let newEntryId = '';
      if (p.newSessionId) {
        const date = p.newSessionId.split('|')[0];
        const session = this.sessionsFor(date).find(s => s.sessionId === p.newSessionId);
        newEntryId = 'ent-' + uuid();
        st.entries.push(Object.assign({}, original, { id: newEntryId, uuid: o.uuid, date: session.date, sessionId: session.sessionId, classId: session.classId, className: session.className, instructorId: session.instructorId, instructorName: session.instructorName, start: session.start, end: session.end, status: 'activa', correctionOfId: original.id }));
      }
      const corrId = 'cor-' + uuid();
      st.corrections.push({ id: corrId, originalEntryId: original.id, newEntryId, date: today, createdAt: o.createdAt, operatorName: op.name, reason: p.reason });
      return { correctionId: corrId, newEntryId };
    }
    if (o.type === 'createReservation') {
      const client = p.clientId ? findClient(p.clientId) : st.clients.find(c => c.key4 === p.key4);
      if (!client) throw new Error('Cliente no encontrado');
      const date = (p.sessionId || '').split('|')[0];
      const session = this.sessionsFor(date).find(s => s.sessionId === p.sessionId);
      if (!session || !session.requiresCapacity) throw new Error('Esta clase no requiere apartado');
      if (session.capacityType === 'spinning' && session.capacity == null) throw new Error('Falta cargar el número de bicicletas en Ajustes (Mariana)');
      if (session.capacity != null && Math.max(session.entries, session.reserved) >= session.capacity) throw new Error('Cupo lleno en esta clase');
      const id = 'apa-' + uuid();
      const releasesAt = new Date(new Date(session.date + 'T' + session.start + ':00').getTime() + st.config.releaseMinutes * 60000).toISOString();
      st.reservations.push({ id, uuid: o.uuid, date: session.date, sessionId: session.sessionId, classId: session.classId, className: session.className, instructorName: session.instructorName, start: session.start, clientId: client.id, clientName: client.name, channel: p.channel || 'llegada', status: 'activo', createdAt: o.createdAt, releasesAt });
      return { reservationId: id, releasesAt };
    }
    if (o.type === 'cancelReservation') {
      const r = st.reservations.find(x => x.id === p.reservationId); if (r) r.status = 'cancelado';
      return { reservationId: p.reservationId };
    }
    if (o.type === 'upsertSaturday') {
      if (!op.admin) throw new Error('No disponible en esta sesión');
      st.saturdays[p.date] = { instructorName: p.instructorName, className: p.className || 'Especial sabatina', costCents: p.costCents, capacity: p.capacity ?? null };
      return { date: p.date };
    }
    if (o.type === 'upsertPromotion') {
      if (!op.admin) throw new Error('No disponible en esta sesión');
      const id = p.id || ('promo-' + uuid());
      const existing = st.promotions.find(x => x.id === id);
      const data = { id, name: p.name, type: p.type, start: p.start, end: p.end, active: p.active !== false, appliesTo: p.appliesTo, conditions: p.conditions, benefitType: p.benefitType, price1Cents: p.price1Cents ?? null, price2Cents: p.price2Cents ?? null, price3Cents: p.price3Cents ?? null, percent: p.percent ?? null, amountCents: p.amountCents ?? null, firstNLimit: p.firstNLimit ?? null, usedCount: existing ? existing.usedCount : 0, giftDescription: p.giftDescription || '', categories: p.categories || '', combinable: !!p.combinable };
      if (existing) Object.assign(existing, data); else st.promotions.push(data);
      return { promoId: id };
    }
    if (o.type === 'deactivatePromotion') {
      if (!op.admin) throw new Error('No disponible en esta sesión');
      const pr = st.promotions.find(x => x.id === p.promoId); if (pr) pr.active = false;
      return { promoId: p.promoId };
    }
    if (o.type === 'upsertProduct') {
      if (!op.admin) throw new Error('No disponible en esta sesión');
      const existing = p.code ? st.products.find(x => x.code === p.code) : null;
      if (existing) { Object.assign(existing, { name: p.name, category: p.category, priceCents: p.priceCents, active: p.active !== false }); return { code: existing.code }; }
      const code = nextProductCode(st.products, st.config.boutiqueNextCode);
      st.products.push({ code, name: p.name, category: p.category, priceCents: p.priceCents, stock: p.stock || 0, active: true });
      st.config.boutiqueNextCode = String(Number(code) + 1).padStart(4, '0');
      return { code };
    }
    if (o.type === 'adjustStock') {
      if (!op.admin) throw new Error('No disponible en esta sesión');
      const pr = st.products.find(x => x.code === p.code); if (!pr) throw new Error('Producto no encontrado');
      pr.stock += Number(p.quantity || 0); if (pr.stock < 0) throw new Error('Existencias negativas');
      return { code: pr.code, stock: pr.stock };
    }
    if (o.type === 'boutiqueSale') {
      const date = p.date || today;
      const promo = st.promotions.find(x => x.active && x.type === 'boutique_porcentaje' && x.start <= date && date <= x.end) || null;
      let base = 0, discount = 0; const lines = [];
      (p.items || []).forEach(it => {
        const pr = st.products.find(x => x.code === it.code);
        if (!pr) throw new Error('Producto no encontrado: ' + it.code);
        if (pr.stock < it.quantity) throw new Error('Sin existencias: ' + pr.name);
        const lb = pr.priceCents * it.quantity;
        const cats = promo ? promo.categories.split(',').map(norm) : [];
        const ld = promo && promo.percent && (!cats.length || cats.includes(norm(pr.category))) ? Math.round(lb * promo.percent / 100) : 0;
        base += lb; discount += ld; lines.push({ pr, qty: it.quantity, lb, ld });
      });
      const folio = st.folio++;
      st.payments.push({ uuid: o.uuid, folio, date, createdAt: o.createdAt, clientId: p.clientId || '', clientName: p.clientName || '', conceptType: 'boutique', conceptId: '', description: 'City Boutique', baseCents: base, promoId: promo ? promo.id : '', promoName: promo ? promo.name : '', discountCents: discount, totalCents: base - discount, paymentMethod: p.paymentMethod, operatorName: op.name, status: 'activo', items: lines.map(l => ({ type: 'boutique', refId: l.pr.code, description: l.pr.name, quantity: l.qty, baseCents: l.lb, discountCents: l.ld, amountCents: l.lb - l.ld })) });
      lines.forEach(l => { l.pr.stock -= l.qty; });
      return { folio, totalCents: base - discount, baseCents: base, discountCents: discount, promoName: promo ? promo.name : '' };
    }
    if (o.type === 'saveCut') {
      const report = cutReportFromPayments(st.payments, p.date || today);
      st.cuts.push({ uuid: o.uuid, date: p.date || today, createdAt: o.createdAt, operatorName: op.name, expectedCashCents: report.expectedCashCents, countedCashCents: p.countedCashCents, differenceCents: p.countedCashCents - report.expectedCashCents, gym: report.gym, boutique: report.boutique, note: p.note || '' });
      return { date: p.date || today, expectedCashCents: report.expectedCashCents, differenceCents: p.countedCashCents - report.expectedCashCents };
    }
    if (o.type === 'updateSettings') {
      if (!op.admin) throw new Error('No disponible en esta sesión');
      const c = st.config;
      if (p.diaCents !== undefined) c.prices.diaCents = p.diaCents;
      if (p.semanaCents !== undefined) c.prices.semanaCents = p.semanaCents;
      if (p.mesCents !== undefined) c.prices.mesCents = p.mesCents;
      if (p.anualCents !== undefined) c.prices.anualCents = p.anualCents;
      if (p.sabatinaZumbaCents !== undefined) c.prices.sabatinaZumbaCents = p.sabatinaZumbaCents;
      if (p.sabatinaEspecialCents !== undefined) c.prices.sabatinaEspecialCents = p.sabatinaEspecialCents;
      if (p.bicycles !== undefined) c.bicycles = p.bicycles;
      if (p.releaseMinutes !== undefined) c.releaseMinutes = p.releaseMinutes;
      if (p.promoAlertDays !== undefined) c.promoAlertDays = p.promoAlertDays;
      if (p.expiryWarningDays !== undefined) c.expiryWarningDays = p.expiryWarningDays;
      if (p.pushVapidPublicKey !== undefined) c.pushVapidPublicKey = p.pushVapidPublicKey;
      if (p.pushSenderUrl !== undefined) c.pushConfigured = !!p.pushSenderUrl;
      return { config: c };
    }
    if (o.type === 'upsertInstructor') {
      if (!op.admin) throw new Error('No disponible en esta sesión');
      const existing = st.instructors.find(x => x.id === p.id);
      const data = { id: p.id || ('ins-' + uuid()), name: p.name, active: p.active !== false, payType: p.payType, payAmountCents: p.payAmountCents ?? null, fixedWeeklyCents: p.fixedWeeklyCents ?? null, notes: p.notes || '' };
      if (existing) Object.assign(existing, data); else st.instructors.push(data);
      return { instructorId: data.id };
    }
    if (o.type === 'upsertClass') {
      if (!op.admin) throw new Error('No disponible en esta sesión');
      const existing = st.classes.find(x => x.id === p.id);
      const data = { id: p.id || ('cla-' + uuid()), day: p.day, start: p.start, end: p.end, instructorId: p.instructorId, instructorName: p.instructorName, name: p.name, requiresCapacity: !!p.requiresCapacity, capacityType: p.capacityType, saturday: !!p.saturday, active: p.active !== false };
      if (existing) Object.assign(existing, data); else st.classes.push(data);
      return { classId: data.id };
    }
    if (o.type === 'changePin' || o.type === 'resetPin' || o.type === 'savePushSubscription') return {};
    if (o.type === 'markAlertRead') { const a = st.alerts.find(x => x.id === p.alertId); if (a) { a.status = 'leida'; a.readAt = new Date().toISOString(); } return { alertId: p.alertId }; }
    if (o.type === 'resetTestData') {
      if (!op.admin) throw new Error('No disponible en esta sesión');
      if (p.confirmation !== 'BORRAR PRUEBAS') throw new Error('Escribe BORRAR PRUEBAS para confirmar');
      st.clients = []; st.subscriptions = []; st.payments = []; st.entries = []; st.corrections = []; st.reservations = []; st.products = []; st.cuts = []; st.folio = 1;
      return { counts: {} };
    }
    throw new Error('Tipo de operación no válido');
  },
  instructorReport(from, to) {
    const sessions = {};
    this.state.entries.filter(e => e.status === 'activa' && e.date >= from && e.date <= to).forEach(e => {
      if (!sessions[e.sessionId]) sessions[e.sessionId] = { instructorId: e.instructorId, instructorName: e.instructorName, start: e.start, end: e.end, entries: 0 };
      sessions[e.sessionId].entries++;
    });
    const by = {};
    Object.values(sessions).forEach(s => {
      const k = s.instructorId || s.instructorName;
      by[k] = by[k] || { instructorId: s.instructorId, instructorName: s.instructorName, classes: 0, hours: 0, entries: 0 };
      by[k].classes++; by[k].hours += 1; by[k].entries += s.entries;
    });
    const rows = Object.values(by).map(r => {
      const ins = this.state.instructors.find(i => i.id === r.instructorId);
      let pay = null;
      if (ins) { if (ins.payType === 'clase' && ins.payAmountCents != null) pay = r.classes * ins.payAmountCents; else if (ins.payType === 'hora' && ins.payAmountCents != null) pay = Math.round(r.hours * ins.payAmountCents); else if (ins.payType === 'fijo' && ins.fixedWeeklyCents != null) pay = ins.fixedWeeklyCents; }
      return Object.assign({}, r, { payType: ins ? ins.payType : 'clase', payCents: pay });
    }).sort((a, b) => b.classes - a.classes);
    return { from, to, rows };
  }
};

function addDays(ymd, days) { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }
function addMonths(ymd, months) { const d = new Date(ymd + 'T12:00:00Z'); const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + months); const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); d.setUTCDate(Math.min(day, last)); return d.toISOString().slice(0, 10); }
function weekdayName(ymd) { return ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'][new Date(ymd + 'T12:00:00Z').getUTCDay()]; }
function cutReportFromPayments(payments, date) {
  const gym = { efectivo: 0, tarjeta: 0, transferencia: 0 };
  const boutique = { efectivo: 0, tarjeta: 0, transferencia: 0 };
  (payments || []).forEach(p => {
    if (p.date !== date || p.status !== 'activo') return;
    const bucket = p.conceptType === 'boutique' ? boutique : gym;
    bucket[p.paymentMethod] = (bucket[p.paymentMethod] || 0) + p.totalCents;
  });
  const gymTotal = gym.efectivo + gym.tarjeta + gym.transferencia;
  const boutiqueTotal = boutique.efectivo + boutique.tarjeta + boutique.transferencia;
  return { date, gym, boutique, gymTotalCents: gymTotal, boutiqueTotalCents: boutiqueTotal, totalCents: gymTotal + boutiqueTotal, expectedCashCents: gym.efectivo + boutique.efectivo };
}

/* ---------------- Helpers de dominio (frontend) ---------------- */
function clientById(id) { return (data.clients || []).find(c => c.id === id); }
function activeSub(clientId, date) {
  return (data.subscriptions || []).find(s => s.clientId === clientId && s.status === 'activa' && s.start <= date && date <= s.end) || null;
}
function latestSub(clientId) {
  return [...(data.subscriptions || [])].reverse().find(s => s.clientId === clientId && s.status === 'activa') || null;
}
function subStatus(client, date) {
  const sub = activeSub(client.id, date);
  if (sub) {
    const daysLeft = Math.round((new Date(sub.end + 'T12:00:00Z') - new Date(date + 'T12:00:00Z')) / 86400000);
    if (daysLeft <= (data.config.expiryWarningDays || 3)) return { cls: 'warn', text: 'Vence en ' + daysLeft + ' día(s) · ' + sub.end, sub };
    return { cls: 'ok', text: 'Activa hasta ' + sub.end, sub };
  }
  const last = latestSub(client.id);
  if (last) return { cls: 'bad', text: 'Venció el ' + last.end, sub: null };
  return { cls: 'bad', text: 'Sin suscripción', sub: null };
}
function sessionsForDate(date) {
  if (!data) return [];
  if (connection && connection.demo) return DemoBackend.sessionsFor(date);
  if (date === data.sessionDate && data.sessions) return data.sessions;
  // Fuera de la fecha del bootstrap: se calculan del catálogo local.
  const day = weekdayName(date);
  return (data.classes || []).filter(c => c.active && c.day === day).map(c => {
    const s = { sessionId: date + '|' + c.id, date, day, classId: c.id, className: c.name, instructorId: c.instructorId, instructorName: c.instructorName, start: c.start, end: c.end, requiresCapacity: c.requiresCapacity, capacityType: c.capacityType, saturday: c.saturday, capacity: c.capacityType === 'spinning' ? data.config.bicycles : null, costCents: c.saturday ? data.config.prices.sabatinaEspecialCents : 0, captured: !c.saturday };
    s.reserved = (data.reservations || []).filter(r => r.sessionId === s.sessionId && ['activo', 'convertido'].includes(r.status)).length;
    s.entries = (data.entries || []).filter(e => e.sessionId === s.sessionId && e.status === 'activa').length;
    s.available = s.capacity == null ? null : Math.max(0, s.capacity - Math.max(s.reserved, s.entries));
    return s;
  }).sort((a, b) => (a.start + a.className).localeCompare(b.start + b.className));
}
function promoPreview(clientId, type, date) {
  const prices = data.config.prices;
  const plans = { dia: [0, prices.diaCents, 'Día por clase'], semana: [0, prices.semanaCents, 'Semana'], mes: [1, prices.mesCents, '1 mes'], paquete2: [2, prices.mesCents * 2, '2 meses'], paquete3: [3, prices.mesCents * 3, '3 meses'], anual: [12, prices.anualCents, 'Anualidad'] };
  const [months, base, label] = plans[type];
  let promo = null, discount = 0, gift = '', giftLeft = null;
  if (months >= 1 && months <= 3) {
    const isRenewal = !!latestSub(clientId);
    promo = (data.promotions || []).find(p => p.active && p.type === 'membresia_paquete' && p.start <= date && date <= p.end && (p.appliesTo === 'todos' || (p.appliesTo === 'nuevos' && !isRenewal) || (p.appliesTo === 'renovaciones' && isRenewal))) || null;
    if (promo) {
      const pp = months === 1 ? promo.price1Cents : months === 2 ? promo.price2Cents : promo.price3Cents;
      if (pp != null) {
        discount = Math.max(0, base - pp);
        if (months === 3 && promo.firstNLimit != null) {
          giftLeft = Math.max(0, promo.firstNLimit - promo.usedCount);
          if (giftLeft > 0) gift = promo.giftDescription;
        }
      }
    }
  }
  return { months, base, label, promo, discount, total: base - discount, gift, giftLeft };
}
function boutiquePromo(date) {
  return (data.promotions || []).find(p => p.active && p.type === 'boutique_porcentaje' && p.start <= date && date <= p.end) || null;
}

/* ---------------- Render principal ---------------- */
function render() {
  const app = $('#app');
  app.classList.remove('hidden');
  if (!connection) return renderSetup();
  if (!session || !operator) return renderLogin();
  if (!data) return renderLoading();
  $('#topbar').classList.remove('hidden');
  $('#bottomNav').classList.remove('hidden');
  $('#carsusBtn').classList.remove('hidden');
  $('#operatorName').textContent = operator.name;
  const alerts = data.alerts || [];
  $('#alertsBtn').classList.toggle('hidden', !alerts.length);
  $('#alertsBadge').textContent = alerts.length;
  $('#alertsBadge').classList.toggle('hidden', !alerts.length);
  document.querySelectorAll('#bottomNav button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  setStatus();
  if (licenseBlocked() && !['entradas', 'clientes', 'corte', 'mas'].includes(view)) view = 'clientes';
  const main = $('#main');
  if (view === 'entradas') main.innerHTML = viewEntradas();
  else if (view === 'clientes') main.innerHTML = viewClientes();
  else if (view === 'cobrar') main.innerHTML = viewCobrar();
  else if (view === 'boutique') main.innerHTML = viewBoutique();
  else if (view === 'corte') main.innerHTML = viewCorte();
  else if (view === 'mas') main.innerHTML = viewMas();
  bindView();
  loadClientPhotos();
}

function renderLoading() {
  $('#main').innerHTML = '<div class="card">Cargando datos de CityFit...</div>';
}

function renderSetup() {
  $('#topbar').classList.add('hidden');
  $('#bottomNav').classList.add('hidden');
  $('#carsusBtn').classList.add('hidden');
  $('#main').innerHTML = `
    <div class="login-wrap">
      <div class="login-logos">
        <img class="flexgo" src="assets/flexgo-logo-wide.png" alt="FlexGo — Tu acceso en un toque">
        <img class="cityfit" src="assets/cityfit-logo.png" alt="CityFit">
      </div>
      <div class="card neon">
        <h1>Conectar FlexGo</h1>
        <p class="muted small">Pega la URL del backend de CityFit (termina en /exec) y el token que generó setupLibro(). Quedan guardados solo en este celular.</p>
        <label class="field">URL del backend<input type="text" id="setupUrl" placeholder="https://script.google.com/macros/s/.../exec"></label>
        <label class="field">Token<input type="password" id="setupToken" placeholder="Token API"></label>
        <button class="btn primary block" id="connectBtn">Conectar</button>
        ${DEMO ? '<button class="btn block" id="demoBtn" style="margin-top:8px">Usar modo demo local</button>' : ''}
        <p class="credit">Con tecnología de Caremi Sistems Technology</p>
      </div>
    </div>`;
  $('#connectBtn').onclick = async () => {
    const url = $('#setupUrl').value.trim();
    const token = $('#setupToken').value.trim();
    if (!url || !token) return toast('Pega URL y token', true);
    connection = { url, token };
    store.set('connection', connection);
    try {
      await api('operators');
      render();
    } catch (err) {
      connection = null; store.remove('connection');
      toast('No conectó: ' + err.message, true);
    }
  };
  const demoBtn = $('#demoBtn');
  if (demoBtn) demoBtn.onclick = () => { connection = { demo: true }; store.set('connection', connection); DemoBackend.seed(); render(); };
}

async function renderLogin() {
  $('#topbar').classList.add('hidden');
  $('#bottomNav').classList.add('hidden');
  $('#carsusBtn').classList.add('hidden');
  let operators = [];
  let license = null;
  try {
    const res = await api('operators');
    operators = res.operators || [];
    license = res.license;
  } catch (err) { operators = []; }
  const blocked = license && !license.allowed;
  $('#main').innerHTML = `
    <div class="login-wrap">
      <div class="login-logos">
        <img class="flexgo" src="assets/flexgo-logo-wide.png" alt="FlexGo — Tu acceso en un toque">
        <img class="cityfit" src="assets/cityfit-logo.png" alt="CityFit">
      </div>
      <div class="card neon">
        <h1>Entrar a FlexGo</h1>
        ${blocked ? `<div class="card" style="background:#2a0d0d">
          <strong>Registro pendiente</strong>
          <p class="small muted">Este dispositivo aún no tiene licencia activa. Envía el ID a Caremi para registrarlo; no necesitas ningún código.</p>
          <div class="device-id">${esc(deviceId)}</div>
          <div class="row" style="margin-top:10px">
            <button class="btn small" id="copyDevice">Copiar ID</button>
            <a class="btn small primary" target="_blank" rel="noopener" href="https://wa.me/${CAREMI_WHATSAPP}?text=${encodeURIComponent('Hola Caremi, registro de dispositivo FlexGo CityFit: ' + deviceId)}">Enviar a Caremi</a>
          </div>
        </div>` : ''}
        <label class="field">Usuario
          <select id="loginOperator">${operators.map(o => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('')}</select>
        </label>
        <label class="field">Clave<input type="password" id="loginPin" inputmode="numeric" placeholder="Clave de acceso"></label>
        <button class="btn primary block" id="loginBtn">Entrar</button>
        <button class="btn ghost block" id="changeConn" style="margin-top:8px">Cambiar conexión</button>
        <p class="credit">FlexGo · CityFit · Con tecnología de Caremi Sistems Technology</p>
      </div>
    </div>`;
  const copyBtn = $('#copyDevice');
  if (copyBtn) copyBtn.onclick = async () => { await navigator.clipboard.writeText(deviceId).catch(() => {}); toast('ID copiado'); };
  $('#changeConn').onclick = () => { connection = null; store.remove('connection'); render(); };
  $('#loginBtn').onclick = async () => {
    try {
      const res = await api('login', { operatorId: $('#loginOperator').value, pin: $('#loginPin').value });
      session = res.session; operator = res.operator; data = res.data;
      if (data.sessionDate) sessionDate = data.sessionDate;
      saveAll(); view = licenseBlocked() ? 'clientes' : 'entradas';
      render(); syncQueue();
    } catch (err) { toast(err.message, true); }
  };
}

/* ---------------- Entradas ---------------- */
function viewEntradas() {
  const sessions = sessionsForDate(sessionDate);
  const entries = (data.entries || []).filter(e => e.date === sessionDate).slice().reverse();
  const reservations = (data.reservations || []).filter(r => r.date === sessionDate && r.status === 'activo');
  const byStart = {};
  sessions.forEach(s => { (byStart[s.start] = byStart[s.start] || []).push(s); });
  return `
    <h1>Entradas a clase</h1>
    <div class="card">
      <div class="row between">
        <label class="field grow" style="margin:0">Fecha<input type="date" id="sessionDate" value="${sessionDate}"></label>
        <span class="pill info">${esc(weekdayName(sessionDate))}</span>
      </div>
      <p class="small muted">En clases simultáneas el cliente elige a cuál entra. Spinning y sabatina llevan cupo y apartado.</p>
    </div>
    ${sessions.length ? sessions.map(s => {
      const simul = byStart[s.start].length > 1;
      const full = s.capacity != null && Math.max(s.entries, s.reserved) >= s.capacity;
      const pct = s.capacity ? Math.min(100, Math.round(Math.max(s.entries, s.reserved) / s.capacity * 100)) : 0;
      return `<div class="card session-card ${full ? 'full' : simul ? 'simul' : ''}">
        <div class="row between">
          <div><div class="session-time">${esc(s.start)}–${esc(s.end)}</div>
          <div class="session-name">${esc(s.className)}</div>
          <div class="muted small">${esc(s.instructorName || 'Sin instructor')} ${simul ? '· simultánea' : ''}</div></div>
          <div style="text-align:right">
            <span class="pill ${full ? 'bad' : 'ok'}">${s.entries} entrada(s)</span>
            ${s.requiresCapacity ? `<div class="small muted" style="margin-top:6px">${s.capacity == null ? (s.capacityType === 'spinning' ? 'Bicicletas sin cargar' : 'Sin límite') : 'Cupo ' + Math.max(s.entries, s.reserved) + '/' + s.capacity + ' · quedan ' + s.available}</div>` : ''}
          </div>
        </div>
        ${s.requiresCapacity && s.capacity != null ? `<div class="progress" style="margin-top:10px"><div class="${full ? 'full' : ''}" style="width:${pct}%"></div></div>` : ''}
        ${s.saturday && !s.captured ? '<p class="small" style="color:var(--warn)">Mariana aún no captura instructor y costo de esta sabatina.</p>' : ''}
        ${s.saturday && s.captured ? `<p class="small muted">Costo sabatino: ${fmtMoney(s.costCents)} · todos pagan adicional</p>` : ''}
        <div class="row" style="margin-top:10px">
          <button class="btn primary" data-entry="${esc(s.sessionId)}" ${licenseBlocked() ? 'disabled' : ''}>Registrar entrada</button>
          ${s.requiresCapacity ? `<button class="btn" data-reserve="${esc(s.sessionId)}" ${licenseBlocked() ? 'disabled' : ''}>Apartar lugar</button>` : ''}
          <button class="btn ghost" data-session-entries="${esc(s.sessionId)}">Ver entradas</button>
        </div>
      </div>`;
    }).join('') : '<div class="card">No hay clases este día.</div>'}
    ${reservations.length ? `<h2>Apartados activos</h2><div class="card">${reservations.map(r => `
      <div class="list-item">${avatarHtml(clientById(r.clientId) || { id: r.clientId, name: r.clientName })}<div class="grow"><strong>${esc(r.clientName)}</strong><div class="small muted">${esc(r.className)} ${esc(r.start)} · ${r.channel === 'whatsapp' ? 'WhatsApp' : 'Al llegar'} · se libera ${new Date(r.releasesAt).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}</div></div>
      <button class="btn small" data-cancel-res="${esc(r.id)}">Cancelar</button></div>`).join('')}</div>` : ''}
    <h2>Entradas de hoy</h2>
    <div class="card">${entries.length ? entries.map(e => `
      <div class="list-item">${avatarHtml(clientById(e.clientId) || { id: e.clientId, name: e.clientName })}
      <div class="grow"><strong>${esc(e.clientName)}</strong> <span class="pill ${e.status === 'activa' ? 'ok' : 'warn'}">${esc(e.status)}</span>
      <div class="small muted">${esc(e.className)} · ${esc(e.instructorName)} · ${esc(e.start)} · acceso: ${esc(e.accessType)} · clave ${esc(e.key4)}</div></div>
      ${e.status === 'activa' && !licenseBlocked() ? `<button class="btn small" data-correct="${esc(e.id)}">Corregir</button>` : ''}
      </div>`).join('') : '<p class="muted">Aún no hay entradas.</p>'}</div>`;
}

function openEntryModal(sessionId) {
  const session = sessionsForDate(sessionDate).find(s => s.sessionId === sessionId);
  if (!session) return;
  openModal(`
    <h2>Registrar entrada</h2>
    <p><strong>${esc(session.className)}</strong> · ${esc(session.instructorName)} · ${esc(session.start)}–${esc(session.end)}</p>
    <label class="field">Clave del cliente (4 dígitos)<input type="text" id="entryKey" class="keypad-input" inputmode="numeric" maxlength="4" placeholder="0000"></label>
    <label class="field">O busca por nombre / teléfono<input type="text" id="entrySearch" placeholder="Nombre o teléfono"></label>
    <div id="entryClientBox"></div>
    <div id="entryPayBox"></div>
    <div class="row" style="margin-top:12px">
      <button class="btn primary grow" id="entrySave">Registrar entrada</button>
      <button class="btn" data-close>Cancelar</button>
    </div>`);
  let selected = null;
  const box = $('#entryClientBox'); const payBox = $('#entryPayBox');
  function showClient(client) {
    selected = client;
    if (!client) { box.innerHTML = '<p class="small" style="color:var(--bad)">Cliente no encontrado.</p>'; payBox.innerHTML = ''; return; }
    const st = subStatus(client, session.date);
    const needsPay = session.saturday || !st.sub;
    box.innerHTML = `<div class="card neon"><div class="client-head">${avatarHtml(client)}<div><strong>${esc(client.name)}</strong> · clave ${esc(client.key4)}</div></div>
      <div style="margin-top:6px"><span class="pill ${st.cls}">${esc(st.text)}</span></div>
      ${session.saturday ? `<p class="small muted">Sabatina: todos pagan ${fmtMoney(session.costCents)} adicional.</p>` : ''}
      ${!session.saturday && !st.sub ? `<p class="small muted">Sin suscripción activa: se cobra por clase (${fmtMoney(data.config.prices.diaCents)}) o renueva en Cobrar.</p>` : ''}<p class="small muted">Verifica que la foto coincida con la persona antes de registrar la entrada.</p></div>`;
    loadClientPhotos(box);
    payBox.innerHTML = needsPay ? `<label class="field">Forma de pago<select id="entryMethod"><option value="efectivo">Efectivo</option><option value="tarjeta">Tarjeta</option><option value="transferencia">Transferencia</option></select></label>` : '';
  }
  $('#entryKey').addEventListener('input', e => {
    const k = e.target.value.trim();
    if (k.length === 4) showClient((data.clients || []).find(c => c.key4 === k && c.active) || null);
  });
  $('#entrySearch').addEventListener('input', e => {
    const q = norm(e.target.value);
    if (q.length < 2) return;
    const found = (data.clients || []).filter(c => c.active && (norm(c.name).includes(q) || norm(c.phone).includes(q)));
    box.innerHTML = found.length ? found.map(c => `<button class="btn block pick-client" data-pick="${esc(c.id)}" style="margin-bottom:6px">${avatarHtml(c)}<span>${esc(c.name)} · clave ${esc(c.key4)}</span></button>`).join('') : '<p class="small muted">Sin resultados.</p>';
    loadClientPhotos(box);
    box.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => showClient(clientById(b.dataset.pick)));
  });
  $('#entrySave').onclick = () => {
    if (!selected) return toast('Busca al cliente por clave o nombre', true);
    const methodEl = $('#entryMethod');
    const payload = { clientId: selected.id, sessionId };
    if (methodEl) payload.paymentMethod = methodEl.value;
    queueOperation('registerEntry', payload, op => {
      data.entries.push({ id: 'local-' + op.uuid, uuid: op.uuid, date: session.date, createdAt: op.createdAt, clientId: selected.id, clientName: selected.name, key4: selected.key4, sessionId, classId: session.classId, className: session.className, instructorId: session.instructorId, instructorName: session.instructorName, start: session.start, end: session.end, accessType: session.saturday ? 'sabatina' : (activeSub(selected.id, session.date) ? 'suscripcion' : 'dia'), paymentUuid: '', status: 'activa', correctionOfId: '', operatorName: operator.name });
    });
    closeModal(); toast('Entrada registrada');
  };
}

function openReserveModal(sessionId) {
  const session = sessionsForDate(sessionDate).find(s => s.sessionId === sessionId);
  if (!session) return;
  if (session.capacityType === 'spinning' && session.capacity == null) {
    return openModal(`<h2>Faltan las bicicletas</h2><p>Mariana debe cargar el número de bicicletas en Ajustes para apartar spinning.</p><button class="btn primary block" data-close>Entendido</button>`);
  }
  openModal(`
    <h2>Apartar lugar</h2>
    <p><strong>${esc(session.className)}</strong> · ${esc(session.start)} · quedan ${session.available == null ? '—' : session.available}</p>
    <label class="field">Clave del cliente<input type="text" id="resKey" class="keypad-input" inputmode="numeric" maxlength="4" placeholder="0000"></label>
    <label class="field">Canal<select id="resChannel"><option value="whatsapp">WhatsApp</option><option value="llegada">Al llegar</option></select></label>
    <div id="resClient"></div>
    <div class="row" style="margin-top:12px"><button class="btn primary grow" id="resSave">Apartar</button><button class="btn" data-close>Cancelar</button></div>`);
  let selected = null;
  $('#resKey').addEventListener('input', e => {
    const k = e.target.value.trim();
    if (k.length === 4) {
      selected = (data.clients || []).find(c => c.key4 === k && c.active) || null;
      $('#resClient').innerHTML = selected ? `<div class="card neon"><strong>${esc(selected.name)}</strong></div>` : '<p class="small" style="color:var(--bad)">Cliente no encontrado.</p>';
    }
  });
  $('#resSave').onclick = () => {
    if (!selected) return toast('Busca al cliente por su clave', true);
    queueOperation('createReservation', { clientId: selected.id, sessionId, channel: $('#resChannel').value }, op => {
      data.reservations.push({ id: 'local-' + op.uuid, uuid: op.uuid, date: session.date, sessionId, classId: session.classId, className: session.className, instructorName: session.instructorName, start: session.start, clientId: selected.id, clientName: selected.name, channel: $('#resChannel').value, status: 'activo', createdAt: op.createdAt, releasesAt: new Date(new Date(session.date + 'T' + session.start + ':00').getTime() + data.config.releaseMinutes * 60000).toISOString() });
    });
    closeModal(); toast('Lugar apartado');
  };
}

function openCorrectModal(entryId) {
  const entry = (data.entries || []).find(e => e.id === entryId);
  if (!entry) return;
  const sessions = sessionsForDate(entry.date).filter(s => s.sessionId !== entry.sessionId);
  openModal(`
    <h2>Corregir entrada</h2>
    <p class="small muted">El registro original <strong>no se borra</strong>: queda como corregida y la corrección lleva la razón en el historial.</p>
    <p><strong>${esc(entry.clientName)}</strong> · ${esc(entry.className)} ${esc(entry.start)}</p>
    <label class="field">Razón de la corrección<textarea id="corrReason" placeholder="Ej. Entró a spinning, no a funcional"></textarea></label>
    <label class="field">Mover a la clase<select id="corrSession"><option value="">Solo anular esta entrada</option>${sessions.map(s => `<option value="${esc(s.sessionId)}">${esc(s.start)} ${esc(s.className)} · ${esc(s.instructorName)}</option>`).join('')}</select></label>
    <div class="row"><button class="btn primary grow" id="corrSave">Guardar corrección</button><button class="btn" data-close>Cancelar</button></div>`);
  $('#corrSave').onclick = () => {
    const reason = $('#corrReason').value.trim();
    if (!reason) return toast('La corrección necesita la razón', true);
    const newSessionId = $('#corrSession').value;
    queueOperation('correctEntry', { entryId, newSessionId: newSessionId || undefined, reason }, op => {
      entry.status = 'corregida';
      if (newSessionId) {
        const s = sessionsForDate(entry.date).find(x => x.sessionId === newSessionId);
        data.entries.push(Object.assign({}, entry, { id: 'local-' + op.uuid, uuid: op.uuid, sessionId: s.sessionId, classId: s.classId, className: s.className, instructorId: s.instructorId, instructorName: s.instructorName, start: s.start, end: s.end, status: 'activa', correctionOfId: entry.id }));
      }
      data.corrections.push({ id: 'local-' + op.uuid, originalEntryId: entry.id, newEntryId: '', date: todayLocal(), createdAt: op.createdAt, operatorName: operator.name, reason });
    });
    closeModal(); toast('Corrección guardada');
  };
}

/* ---------------- Clientes ---------------- */
function viewClientes() {
  const today = todayLocal();
  const expiring = (data.clients || []).filter(c => c.active && subStatus(c, today).cls === 'warn');
  return `
    <h1>Clientes</h1>
    ${expiring.length ? `<div class="card" style="border-color:var(--warn)"><strong>Por vencer (${expiring.length})</strong>${expiring.map(c => {
      const st = subStatus(c, today);
      const msg = encodeURIComponent('Hola ' + c.name + ', tu membresía CityFit vence el ' + st.sub.end + '. Puedes renovar en recepción. ¡Gracias!');
      return `<div class="list-item"><div class="grow"><strong>${esc(c.name)}</strong><div class="small muted">${esc(st.text)}</div></div>
        ${c.phone ? `<a class="btn small" target="_blank" rel="noopener" href="https://wa.me/52${esc(c.phone.replace(/\D/g, ''))}?text=${msg}">WhatsApp</a>` : ''}</div>`;
    }).join('')}</div>` : ''}
    <div class="card">
      <div class="row between"><label class="field grow" style="margin:0">Buscar por nombre, teléfono o clave<input type="text" id="clientSearch" placeholder="Buscar cliente"></label>
      ${!licenseBlocked() ? '<button class="btn primary" id="newClientBtn">Nuevo cliente</button>' : ''}</div>
    </div>
    <div class="card" id="clientList">${clientListHtml('')}</div>`;
}
function clientListHtml(q) {
  const today = todayLocal();
  const list = (data.clients || []).filter(c => c.active && (!q || norm(c.name).includes(q) || norm(c.phone).includes(q) || c.key4.includes(q)));
  if (!list.length) return '<p class="muted">Sin clientes.</p>';
  return list.map(c => {
    const st = subStatus(c, today);
    return `<div class="list-item">${avatarHtml(c)}
      <div class="grow"><strong>${esc(c.name)}</strong> <span class="pill ${st.cls}">${esc(st.text)}</span>
      <div class="small muted">Clave ${esc(c.key4)} · ${esc(c.phone || 'sin teléfono')}</div></div>
      <button class="btn small" data-client="${esc(c.id)}">Ver</button></div>`;
  }).join('');
}
function openClientModal(clientId) {
  const c = clientById(clientId);
  if (!c) return;
  const subs = (data.subscriptions || []).filter(s => s.clientId === c.id).slice().reverse();
  const pays = (data.payments || []).filter(p => p.clientId === c.id).slice().reverse();
  const entries = (data.entries || []).filter(e => e.clientId === c.id).slice(-8).reverse();
  openModal(`
    <div class="client-head">${avatarHtml(c, 'large')}<div><h2>${esc(c.name)}</h2><p class="small muted" style="margin:2px 0 0">Foto del cliente</p></div></div>
    <p class="small muted">Clave <strong style="color:var(--neon);font-size:18px">${esc(c.key4)}</strong> · ${esc(c.phone || '')}<br>
    Nacimiento: ${esc(c.birthDate || '—')} · Emergencia: ${esc(c.emergencyContact || '—')}</p>
    <div class="row">
      ${!licenseBlocked() ? `<button class="btn primary" id="clientCharge">Cobrar / renovar</button><button class="btn" id="clientEdit">Editar</button>` : ''}
      ${c.phone ? `<a class="btn" target="_blank" rel="noopener" href="https://wa.me/52${esc(c.phone.replace(/\D/g, ''))}">WhatsApp</a>` : ''}
    </div>
    <h3>Suscripciones</h3>
    ${subs.length ? subs.map(s => `<div class="list-item"><div class="grow"><strong>${esc(s.type)}</strong> ${esc(s.start)} → ${esc(s.end)}<div class="small muted">${esc(s.promoName || 'Sin promoción')} · ${fmtMoney(s.totalCents)}${s.gift ? ' · Regalo: ' + esc(s.gift) : ''}</div></div></div>`).join('') : '<p class="muted small">Sin suscripciones.</p>'}
    <h3>Pagos</h3>
    ${pays.length ? pays.map(p => `<div class="list-item"><div class="grow"><strong>#${String(p.folio).padStart(4, '0')}</strong> ${esc(p.description)}<div class="small muted">${esc(p.date)} · ${esc(p.paymentMethod)} · ${fmtMoney(p.totalCents)}</div></div><button class="btn small" data-ticket="${esc(p.uuid)}">Ticket</button></div>`).join('') : '<p class="muted small">Sin pagos.</p>'}
    <h3>Últimas entradas</h3>
    ${entries.length ? entries.map(e => `<div class="list-item"><div class="grow">${esc(e.className)}<div class="small muted">${esc(e.date)} ${esc(e.start)} · ${esc(e.status)}</div></div></div>`).join('') : '<p class="muted small">Sin entradas.</p>'}
    <button class="btn block" data-close style="margin-top:10px">Cerrar</button>`);
  const charge = $('#clientCharge');
  if (charge) charge.onclick = () => { cobrarClientId = c.id; closeModal(); view = 'cobrar'; render(); };
  const edit = $('#clientEdit');
  if (edit) edit.onclick = () => openClientForm(c);
  document.querySelectorAll('[data-ticket]').forEach(b => b.onclick = () => openTicket((data.payments || []).find(p => p.uuid === b.dataset.ticket)));
}
function openClientForm(existing) {
  const c = existing || { name: '', phone: '', birthDate: '', emergencyContact: '', key4: '', photoData: '', photoId: '', hasPhoto: false };
  let photoData = clientPhotoSrc(c) || '';
  let photoChanged = false;
  openModal(`
    <h2>${existing ? 'Editar cliente' : 'Nuevo cliente'}</h2>
    <div class="photo-picker">
      <div class="avatar large" id="cfPhotoPreview">${photoData ? `<img src="${esc(photoData)}" alt="Foto del cliente">` : esc(String(c.name || '?').slice(0, 1))}</div>
      <div class="grow">
        <strong>Foto del cliente</strong>
        <p class="small muted">Opcional. Sirve para reconocerlo en recepción y al registrar su entrada.</p>
        <div class="row"><label class="btn small primary" for="cfPhotoInput">Tomar / elegir foto</label><button class="btn small" type="button" id="cfPhotoRemove">Quitar</button></div>
        <input type="file" id="cfPhotoInput" accept="image/*" capture="user" hidden>
      </div>
    </div>
    <label class="field">Nombre completo<input type="text" id="cfName" value="${esc(c.name)}"></label>
    <label class="field">Teléfono<input type="tel" id="cfPhone" value="${esc(c.phone)}"></label>
    <label class="field">Fecha de nacimiento<input type="date" id="cfBirth" value="${esc(c.birthDate)}"></label>
    <label class="field">Contacto de emergencia<input type="text" id="cfEmergency" value="${esc(c.emergencyContact)}"></label>
    <label class="field">Clave de 4 dígitos (la asigna el gimnasio)<input type="text" id="cfKey" class="keypad-input" inputmode="numeric" maxlength="4" value="${esc(c.key4)}"></label>
    <div class="row"><button class="btn primary grow" id="cfSave">Guardar</button><button class="btn" data-close>Cancelar</button></div>`);
  const preview = $('#cfPhotoPreview');
  const drawPreview = () => { preview.innerHTML = photoData ? `<img src="${esc(photoData)}" alt="Foto del cliente">` : esc(String($('#cfName').value || c.name || '?').slice(0, 1)); };
  $('#cfPhotoInput').addEventListener('change', async e => {
    const file = e.target.files && e.target.files[0]; if (!file) return;
    try { photoData = await processClientPhoto(file); photoChanged = true; drawPreview(); }
    catch (err) { toast('No pude procesar esa foto', true); }
  });
  $('#cfPhotoRemove').onclick = () => { photoData = ''; photoChanged = true; drawPreview(); };
  $('#cfSave').onclick = () => {
    const payload = { name: $('#cfName').value.trim(), phone: $('#cfPhone').value.trim(), birthDate: $('#cfBirth').value, emergencyContact: $('#cfEmergency').value.trim(), key4: $('#cfKey').value.trim() };
    if (!payload.name) return toast('Falta el nombre', true);
    if (!/^\d{4}$/.test(payload.key4)) return toast('La clave debe ser de 4 dígitos', true);
    if ((data.clients || []).some(x => x.key4 === payload.key4 && x.active && (!existing || x.id !== existing.id))) return toast('Esa clave ya está asignada', true);
    if (!existing || photoChanged) payload.photoData = photoData || '';
    if (existing) {
      queueOperation('updateClient', Object.assign({ clientId: existing.id }, payload), () => {
        Object.assign(existing, payload);
        if (photoChanged) { existing.photoData = photoData || ''; existing.hasPhoto = !!photoData; existing.photoId = photoData ? (existing.photoId || 'local-photo') : ''; photoCache[existing.id] = { photoId: existing.photoId, dataUrl: photoData || '' }; }
      });
    } else {
      queueOperation('createClient', payload, op => {
        const local = Object.assign({ id: 'local-' + op.uuid, photoUrl: '', photoId: photoData ? 'local-photo' : '', hasPhoto: !!photoData, photoData: photoData || '', active: true }, payload);
        data.clients.push(local);
        if (photoData) photoCache[local.id] = { photoId: 'local-photo', dataUrl: photoData };
      });
    }
    closeModal(); toast('Cliente guardado');
  };
}
async function processClientPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url; });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const sx = Math.floor((img.naturalWidth - side) / 2), sy = Math.floor((img.naturalHeight - side) / 2);
    for (const [size, quality] of [[480, 0.8], [400, 0.74], [320, 0.68], [256, 0.62]]) {
      const cv = document.createElement('canvas'); cv.width = size; cv.height = size;
      cv.getContext('2d').drawImage(img, sx, sy, side, side, 0, 0, size, size);
      const out = cv.toDataURL('image/jpeg', quality);
      if (out.length <= 180000) return out;
    }
    throw new Error('foto grande');
  } finally { URL.revokeObjectURL(url); }
}

/* ---------------- Cobrar ---------------- */
function viewCobrar() {
  const client = cobrarClientId ? clientById(cobrarClientId) : null;
  const date = todayLocal();
  return `
    <h1>Cobrar suscripción</h1>
    <div class="card">
      <label class="field">Cliente (nombre, teléfono o clave)<input type="text" id="cobrarSearch" placeholder="Buscar cliente" value="${client ? esc(client.name) : ''}"></label>
      <div id="cobrarResults"></div>
      <div id="cobrarBox">${client ? cobrarBoxHtml(client, date) : '<p class="muted small">Elige un cliente para ver precio, promoción vigente y total.</p>'}</div>
    </div>`;
}
function cobrarBoxHtml(client, date) {
  const st = subStatus(client, date);
  return `
    <div class="card neon"><div class="client-head">${avatarHtml(client)}<div><strong>${esc(client.name)}</strong> · clave ${esc(client.key4)} <span class="pill ${st.cls}">${esc(st.text)}</span></div></div></div>
    <label class="field">Tipo de suscripción
      <select id="cobrarType">
        <option value="dia">Día por clase</option>
        <option value="semana">Semana</option>
        <option value="mes" selected>1 mes</option>
        <option value="paquete2">2 meses</option>
        <option value="paquete3">3 meses</option>
        <option value="anual">Anualidad</option>
      </select></label>
    <label class="field">Fecha de captura<input type="date" id="cobrarDate" value="${date}"></label>
    <div id="cobrarPreview"></div>
    <label class="field">Forma de pago<select id="cobrarMethod"><option value="efectivo">Efectivo</option><option value="tarjeta">Tarjeta</option><option value="transferencia">Transferencia</option></select></label>
    <button class="btn primary block" id="cobrarSave">Cobrar y generar ticket</button>`;
}
function bindCobrar() {
  const search = $('#cobrarSearch');
  if (!search) return;
  search.addEventListener('input', () => {
    const q = norm(search.value);
    const box = $('#cobrarResults');
    if (q.length < 2) { box.innerHTML = ''; return; }
    const found = (data.clients || []).filter(c => c.active && (norm(c.name).includes(q) || norm(c.phone).includes(q) || c.key4.includes(q)));
    box.innerHTML = found.map(c => `<button class="btn block pick-client" data-cobrar-pick="${esc(c.id)}" style="margin-bottom:6px">${avatarHtml(c)}<span>${esc(c.name)} · clave ${esc(c.key4)}</span></button>`).join('') || '<p class="small muted">Sin resultados.</p>';
    box.querySelectorAll('[data-cobrar-pick]').forEach(b => b.onclick = () => { cobrarClientId = b.dataset.cobrarPick; render(); });
  });
  const typeEl = $('#cobrarType'); const dateEl = $('#cobrarDate');
  if (!typeEl) return;
  function preview() {
    const client = clientById(cobrarClientId);
    const pv = promoPreview(client.id, typeEl.value, dateEl.value);
    $('#cobrarPreview').innerHTML = `<div class="card">
      <div class="row between"><span>Precio base</span><span class="${pv.discount ? 'strike' : ''}">${fmtMoney(pv.base)}</span></div>
      ${pv.promo ? `<div class="row between"><span>Promoción: ${esc(pv.promo.name)}</span><span style="color:var(--neon)">−${fmtMoney(pv.discount)}</span></div>
      <p class="small muted">${esc(pv.promo.conditions)}</p>
      ${pv.giftLeft != null ? `<p class="small">Regalo primeros ${pv.promo.firstNLimit}: quedan <strong>${pv.giftLeft}</strong>${pv.gift ? ' · ' + esc(pv.gift) : ''}</p>` : ''}` : '<p class="small muted">Sin promoción vigente para este paquete en la fecha de captura.</p>'}
      <div class="row between" style="margin-top:8px"><span>Total a cobrar</span><span class="total-big">${fmtMoney(pv.total)}</span></div>
    </div>`;
    return pv;
  }
  typeEl.onchange = preview; dateEl.onchange = preview; preview();
  $('#cobrarSave').onclick = async () => {
    const client = clientById(cobrarClientId);
    const pv = preview();
    const op = queueOperation('subscriptionPayment', { clientId: client.id, type: typeEl.value, paymentMethod: $('#cobrarMethod').value, date: dateEl.value }, queued => {
      const months = pv.months;
      const prior = latestSub(client.id);
      const start = prior && prior.end >= dateEl.value ? addDays(prior.end, 1) : dateEl.value;
      const end = months > 0 ? addDays(addMonths(start, months), -1) : addDays(start, typeEl.value === 'semana' ? 6 : 0);
      data.payments.push({ uuid: queued.uuid, folio: 0, date: dateEl.value, createdAt: queued.createdAt, clientId: client.id, clientName: client.name, conceptType: 'suscripcion', conceptId: '', description: 'Suscripción ' + pv.label, baseCents: pv.base, promoId: pv.promo ? pv.promo.id : '', promoName: pv.promo ? pv.promo.name : '', discountCents: pv.discount, totalCents: pv.total, paymentMethod: $('#cobrarMethod').value, operatorName: operator.name, status: 'activo', items: [] });
      data.subscriptions.push({ id: 'local-' + queued.uuid, clientId: client.id, clientName: client.name, type: typeEl.value, months, start, end, status: 'activa', baseCents: pv.base, promoId: pv.promo ? pv.promo.id : '', promoName: pv.promo ? pv.promo.name : '', discountCents: pv.discount, totalCents: pv.total, gift: pv.gift, paymentUuid: queued.uuid });
      if (pv.promo && months === 3 && pv.promo.firstNLimit != null) pv.promo.usedCount++;
    });
    await syncQueue();
    const payment = (data.payments || []).find(p => p.uuid === op.uuid);
    if (payment) openTicket(payment);
  };
}

/* ---------------- Boutique ---------------- */
function nextProductCode(products, configuredNext) {
  let next = Number(configuredNext || 340);
  if (isNaN(next) || next < 340) next = 340;
  (products || []).forEach(p => { const n = /^\d+$/.test(String(p.code || '').trim()) ? Number(p.code) : 0; if (n >= next) next = n + 1; });
  return String(next).padStart(4, '0');
}
function queuedProductCodes() {
  return (queue || []).filter(op => op.type === 'upsertProduct' && op.payload && op.payload.code).map(op => ({ code: op.payload.code }));
}
function viewBoutique() {
  const date = boutiqueDate;
  const promo = boutiquePromo(date);
  const cartTotal = boutiqueCart.reduce((sum, it) => {
    const p = (data.products || []).find(x => x.code === it.code);
    return sum + (p ? p.priceCents * it.quantity : 0);
  }, 0);
  const discount = boutiqueCart.reduce((sum, it) => {
    const p = (data.products || []).find(x => x.code === it.code);
    if (!p || !promo || !promo.percent) return sum;
    const cats = (promo.categories || '').split(',').map(norm).filter(Boolean);
    return sum + (!cats.length || cats.includes(norm(p.category)) ? Math.round(p.priceCents * it.quantity * promo.percent / 100) : 0);
  }, 0);
  return `
    <h1>City Boutique</h1>
    ${promo ? `<div class="card neon"><strong>${esc(promo.name)}</strong> vigente hasta ${esc(promo.end)}<div class="small muted">${esc(promo.conditions)}</div></div>` : ''}
    <div class="row between"><label class="field grow" style="margin:0">Buscar producto<input type="text" id="bouSearch" placeholder="Nombre, categoría o código"></label>
    ${isAdmin() && !licenseBlocked() ? '<button class="btn primary" id="newProductBtn">Producto</button>' : ''}</div>
    <div class="grid" id="bouGrid" style="margin-top:12px">${productGridHtml('')}</div>
    <div class="card">
      <h2 style="margin-top:0">Cuenta</h2>
      ${boutiqueCart.length ? boutiqueCart.map(it => {
        const p = (data.products || []).find(x => x.code === it.code);
        return `<div class="list-item"><div class="grow"><strong>${esc(p ? p.name : it.code)}</strong><div class="small muted">${fmtMoney(p ? p.priceCents : 0)} × ${it.quantity}</div></div>
        <button class="btn small" data-cart-dec="${esc(it.code)}">−</button><strong>${it.quantity}</strong><button class="btn small" data-cart-inc="${esc(it.code)}">+</button></div>`;
      }).join('') : '<p class="muted">Toca un producto para agregarlo.</p>'}
      <div class="row between"><span>Subtotal</span><span>${fmtMoney(cartTotal)}</span></div>
      ${discount ? `<div class="row between"><span>Promoción</span><span style="color:var(--neon)">−${fmtMoney(discount)}</span></div>` : ''}
      <div class="row between"><span>Total</span><span class="total-big">${fmtMoney(cartTotal - discount)}</span></div>
      <label class="field">Fecha de captura<input type="date" id="bouDate" value="${boutiqueDate}" max="${todayLocal()}"></label>
      ${boutiqueDate !== todayLocal() ? `<p class="small" style="color:var(--neon)">Capturando venta del ${esc(boutiqueDate)}: cae en el corte de ese día.</p>` : ''}
      <label class="field">Forma de pago<select id="bouMethod"><option value="efectivo">Efectivo</option><option value="tarjeta">Tarjeta</option><option value="transferencia">Transferencia</option></select></label>
      <button class="btn primary block" id="bouSell" ${!boutiqueCart.length || licenseBlocked() ? 'disabled' : ''}>Vender y generar ticket</button>
    </div>`;
}
function productGridHtml(q) {
  const list = (data.products || []).filter(p => p.active && (!q || norm(p.name).includes(q) || norm(p.category).includes(q) || norm(p.code).includes(q)));
  if (!list.length) return '<div class="card">Sin productos. Mariana carga el catálogo en Producto.</div>';
  return list.map(p => `<div class="card">
    <div class="row between"><strong>${esc(p.name)}</strong><span class="pill ${p.stock > 0 ? 'ok' : 'bad'}">${p.stock} en existencia</span></div>
    <div class="small muted">${esc(p.category)} · ${esc(p.code)}</div>
    <div class="row between" style="margin-top:8px"><span class="total-big" style="font-size:20px">${fmtMoney(p.priceCents)}</span>
    <button class="btn small primary" data-add-cart="${esc(p.code)}" ${p.stock <= 0 || licenseBlocked() ? 'disabled' : ''}>Agregar</button></div>
    ${isAdmin() && !licenseBlocked() ? `<div class="row" style="margin-top:8px"><button class="btn small" data-stock="${esc(p.code)}">Existencias</button><button class="btn small" data-edit-product="${esc(p.code)}">Editar</button></div>` : ''}
  </div>`).join('');
}
function openProductForm(existing) {
  const p = existing || { code: '', name: '', category: 'Accesorios', priceCents: 0, stock: 0 };
  const cats = ['Gorras', 'Pans', 'Lociones', 'Perfumes', 'Bolsas', 'Mochilas', 'Petacas', 'Tenis', 'Accesorios', 'Bebidas'];
  openModal(`
    <h2>${existing ? 'Editar producto' : 'Nuevo producto'}</h2>
    ${existing ? `<label class="field">Código<input type="text" id="pfCode" value="${esc(p.code)}" readonly></label>` : `<label class="field">Código<input type="text" id="pfCode" value="Automático · siguiente ${esc(nextProductCode([...(data.products || []), ...queuedProductCodes()], data.config && data.config.boutiqueNextCode))}" readonly></label>`}
    <label class="field">Nombre<input type="text" id="pfName" value="${esc(p.name)}"></label>
    <label class="field">Categoría<select id="pfCat">${cats.map(c => `<option ${c === p.category ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    <label class="field">Precio ($)<input type="number" id="pfPrice" step="0.01" value="${(p.priceCents / 100).toFixed(2)}"></label>
    ${existing ? '' : '<label class="field">Existencias iniciales<input type="number" id="pfStock" value="0"></label>'}
    <div class="row"><button class="btn primary grow" id="pfSave">Guardar</button><button class="btn" data-close>Cancelar</button></div>`);
  $('#pfSave').onclick = () => {
    const autoCode = existing ? existing.code : nextProductCode([...(data.products || []), ...queuedProductCodes()], data.config && data.config.boutiqueNextCode);
    const payload = { code: autoCode, autoCode: !existing, name: $('#pfName').value.trim(), category: $('#pfCat').value, priceCents: cents($('#pfPrice').value), stock: existing ? undefined : Number($('#pfStock').value || 0) };
    if (!payload.name) return toast('Falta el nombre', true);
    queueOperation('upsertProduct', payload, () => {
      const found = (data.products || []).find(x => x.code === payload.code);
      if (found) Object.assign(found, payload); else { data.products.push(Object.assign({ active: true }, payload)); if (data.config) data.config.boutiqueNextCode = String(Number(payload.code) + 1).padStart(4, '0'); }
    });
    closeModal(); toast('Producto guardado');
  };
}
function openStockModal(code) {
  const p = (data.products || []).find(x => x.code === code);
  if (!p) return;
  openModal(`
    <h2>Existencias · ${esc(p.name)}</h2>
    <p>Existencias actuales: <strong>${p.stock}</strong></p>
    <label class="field">Ajuste (+ entrada / − salida)<input type="number" id="stockQty" value="0"></label>
    <label class="field">Motivo<input type="text" id="stockReason" placeholder="Entrada de mercancía"></label>
    <div class="row"><button class="btn primary grow" id="stockSave">Guardar ajuste</button><button class="btn" data-close>Cancelar</button></div>`);
  $('#stockSave').onclick = () => {
    const qty = Number($('#stockQty').value || 0);
    if (!qty) return toast('Pon una cantidad distinta de cero', true);
    queueOperation('adjustStock', { code, quantity: qty, reason: $('#stockReason').value.trim() || 'Ajuste de existencias' }, () => { p.stock += qty; });
    closeModal(); toast('Existencias ajustadas');
  };
}

/* ---------------- Corte ---------------- */
function viewCorte() {
  const date = sessionDate;
  const report = cutReportFromPayments(data.payments || [], date);
  const saved = (data.cuts || []).filter(c => c.date === date).slice().reverse()[0];
  return `
    <h1>Corte de caja</h1>
    <div class="card">
      <label class="field">Fecha<input type="date" id="cutDate" value="${date}"></label>
      <table>
        <tr><th></th><th class="num">Efectivo</th><th class="num">Tarjeta</th><th class="num">Transferencia</th><th class="num">Total</th></tr>
        <tr><td><strong>Gimnasio</strong></td><td class="num">${fmtMoney(report.gym.efectivo)}</td><td class="num">${fmtMoney(report.gym.tarjeta)}</td><td class="num">${fmtMoney(report.gym.transferencia)}</td><td class="num"><strong>${fmtMoney(report.gymTotalCents)}</strong></td></tr>
        <tr><td><strong>City Boutique</strong></td><td class="num">${fmtMoney(report.boutique.efectivo)}</td><td class="num">${fmtMoney(report.boutique.tarjeta)}</td><td class="num">${fmtMoney(report.boutique.transferencia)}</td><td class="num"><strong>${fmtMoney(report.boutiqueTotalCents)}</strong></td></tr>
        <tr><td><strong>Total</strong></td><td class="num">${fmtMoney(report.gym.efectivo + report.boutique.efectivo)}</td><td class="num">${fmtMoney(report.gym.tarjeta + report.boutique.tarjeta)}</td><td class="num">${fmtMoney(report.gym.transferencia + report.boutique.transferencia)}</td><td class="num"><strong>${fmtMoney(report.totalCents)}</strong></td></tr>
      </table>
      <p>Efectivo esperado: <strong>${fmtMoney(report.expectedCashCents)}</strong></p>
      ${saved ? `<p class="small muted">Corte guardado por ${esc(saved.operatorName)} · contado ${fmtMoney(saved.countedCashCents)} · diferencia ${fmtMoney(saved.differenceCents)}</p>` : ''}
      <label class="field">Efectivo contado ($)<input type="number" id="cutCounted" step="0.01" value="${saved ? (saved.countedCashCents / 100).toFixed(2) : ''}"></label>
      <div id="cutDiff"></div>
      <label class="field">Nota<input type="text" id="cutNote" value="${saved ? esc(saved.note) : ''}"></label>
      <button class="btn primary block" id="cutSave" ${licenseBlocked() ? 'disabled' : ''}>Contar y guardar corte</button>
    </div>
    ${isAdmin() ? `<div class="card"><h2 style="margin-top:0">Reporte de instructores</h2>
      <div class="row"><label class="field grow">Desde<input type="date" id="insFrom" value="${addDays(todayLocal(), -6)}"></label>
      <label class="field grow">Hasta<input type="date" id="insTo" value="${todayLocal()}"></label>
      <button class="btn" id="insReportBtn">Ver reporte</button></div>
      <div id="insReportBox"><p class="muted small">Clases impartidas, horas y pago según la forma configurada por instructor.</p></div></div>` : ''}
    <div class="card"><h2 style="margin-top:0">Pagos del día</h2>
      ${(data.payments || []).filter(p => p.date === date).slice().reverse().map(p => `<div class="list-item"><div class="grow"><strong>#${String(p.folio).padStart(4, '0')}</strong> ${esc(p.description)}<div class="small muted">${esc(p.clientName || '')} · ${esc(p.paymentMethod)} · ${fmtMoney(p.totalCents)}${p.promoName ? ' · ' + esc(p.promoName) : ''}</div></div><button class="btn small" data-ticket="${esc(p.uuid)}">Ticket</button></div>`).join('') || '<p class="muted">Sin pagos este día.</p>'}
    </div>`;
}

/* ---------------- Más: Promos, Horario, Ajustes ---------------- */
function viewMas() {
  return `
    <h1>Más</h1>
    <div class="menu-grid">
      <button class="card menu-tile" data-goto="promos"><div class="t">Promociones</div><div class="d">${isAdmin() ? 'Mariana crea, renueva y reemplaza' : 'Vigentes aplicadas en automático'}</div></button>
      <button class="card menu-tile" data-goto="horario"><div class="t">Horario</div><div class="d">Clases, instructores y sabatina</div></button>
      <button class="card menu-tile" data-goto="ajustes"><div class="t">Ajustes</div><div class="d">${isAdmin() ? 'Precios, bicicletas, alertas y claves' : 'Tu clave y conexión'}</div></button>
      <button class="card menu-tile" data-goto="pagos"><div class="t">Pagos y tickets</div><div class="d">Buscar por cliente o fecha</div></button>
    </div>
    <div id="masBox"></div>`;
}
function promosHtml() {
  const today = todayLocal();
  const list = (data.promotions || []).slice().sort((a, b) => a.end.localeCompare(b.end));
  return `<h2>Promociones</h2>
    ${isAdmin() && !licenseBlocked() ? '<button class="btn primary" id="newPromoBtn">Nueva promoción</button>' : ''}
    ${list.map(p => {
      const vigente = p.active && p.start <= today && today <= p.end;
      const left = p.firstNLimit != null ? Math.max(0, p.firstNLimit - p.usedCount) : null;
      return `<div class="card ${vigente ? 'neon' : ''}">
        <div class="row between"><strong>${esc(p.name)}</strong><span class="pill ${vigente ? 'ok' : 'bad'}">${vigente ? 'VIGENTE' : (p.active ? 'Fuera de vigencia' : 'Desactivada')}</span></div>
        <div class="small muted">${esc(p.start)} → ${esc(p.end)} · ${esc(p.type)} · aplica: ${esc(p.appliesTo)}</div>
        <p class="small">${esc(p.conditions)}</p>
        ${p.type === 'membresia_paquete' ? `<div class="small">1 mes ${fmtMoney(p.price1Cents)} · 2 meses ${fmtMoney(p.price2Cents)} · 3 meses ${fmtMoney(p.price3Cents)}</div>` : ''}
        ${p.percent != null ? `<div class="small">${p.percent}% en: ${esc((p.categories || '').split(',').map(s => s.trim()).filter(Boolean).join(', '))}</div>` : ''}
        ${left != null ? `<div class="small">Primeros ${p.firstNLimit}: usados ${p.usedCount} · <strong>quedan ${left}</strong>${p.giftDescription ? ' · ' + esc(p.giftDescription) : ''}</div>` : ''}
        ${isAdmin() && !licenseBlocked() ? `<div class="row" style="margin-top:8px">
          <button class="btn small" data-promo-edit="${esc(p.id)}">Editar</button>
          <button class="btn small" data-promo-renew="${esc(p.id)}">Renovar</button>
          <button class="btn small" data-promo-replace="${esc(p.id)}">Reemplazar</button>
          ${p.active ? `<button class="btn small danger" data-promo-off="${esc(p.id)}">Desactivar</button>` : ''}
        </div>` : ''}
      </div>`;
    }).join('') || '<div class="card">Sin promociones.</div>'}`;
}
function openPromoForm(existing, replaceFrom) {
  const p = existing || { name: '', type: 'membresia_paquete', start: todayLocal(), end: addDays(todayLocal(), 30), appliesTo: 'todos', conditions: '', benefitType: 'precio_paquete', price1Cents: null, price2Cents: null, price3Cents: null, percent: null, firstNLimit: null, giftDescription: '', categories: '', combinable: false, active: true };
  openModal(`
    <h2>${existing ? 'Editar promoción' : 'Nueva promoción'}</h2>
    <label class="field">Nombre<input type="text" id="prName" value="${esc(p.name)}"></label>
    <label class="field">Tipo<select id="prType">
      <option value="membresia_paquete" ${p.type === 'membresia_paquete' ? 'selected' : ''}>Membresía por paquete</option>
      <option value="boutique_porcentaje" ${p.type === 'boutique_porcentaje' ? 'selected' : ''}>Boutique porcentaje</option></select></label>
    <div class="row"><label class="field grow">Inicio<input type="date" id="prStart" value="${esc(p.start)}"></label>
    <label class="field grow">Fin<input type="date" id="prEnd" value="${esc(p.end)}"></label></div>
    <label class="field">Aplica a<select id="prApplies">
      <option value="todos" ${p.appliesTo === 'todos' ? 'selected' : ''}>Todos</option>
      <option value="nuevos" ${p.appliesTo === 'nuevos' ? 'selected' : ''}>Clientes nuevos</option>
      <option value="renovaciones" ${p.appliesTo === 'renovaciones' ? 'selected' : ''}>Renovaciones</option>
      <option value="boutique" ${p.appliesTo === 'boutique' ? 'selected' : ''}>Boutique</option></select></label>
    <label class="field">Condicionantes<textarea id="prConditions">${esc(p.conditions)}</textarea></label>
    <div id="prMembership">
      <div class="row"><label class="field grow">1 mes ($)<input type="number" step="0.01" id="prP1" value="${p.price1Cents != null ? (p.price1Cents / 100).toFixed(2) : ''}"></label>
      <label class="field grow">2 meses ($)<input type="number" step="0.01" id="prP2" value="${p.price2Cents != null ? (p.price2Cents / 100).toFixed(2) : ''}"></label>
      <label class="field grow">3 meses ($)<input type="number" step="0.01" id="prP3" value="${p.price3Cents != null ? (p.price3Cents / 100).toFixed(2) : ''}"></label></div>
      <div class="row"><label class="field grow">Primeros N (opcional)<input type="number" id="prFirstN" value="${p.firstNLimit ?? ''}"></label>
      <label class="field grow">Regalo / beneficio<input type="text" id="prGift" value="${esc(p.giftDescription)}"></label></div>
    </div>
    <div id="prBoutique">
      <div class="row"><label class="field grow">Porcentaje %<input type="number" id="prPercent" value="${p.percent ?? ''}"></label>
      <label class="field grow">Categorías (separadas por coma)<input type="text" id="prCats" value="${esc(p.categories)}"></label></div>
    </div>
    <label class="row small"><input type="checkbox" id="prCombinable" ${p.combinable ? 'checked' : ''}> Combinable con otras promociones</label>
    <div class="row" style="margin-top:12px"><button class="btn primary grow" id="prSave">Guardar promoción</button><button class="btn" data-close>Cancelar</button></div>`);
  const typeEl = $('#prType');
  function toggle() {
    $('#prMembership').classList.toggle('hidden', typeEl.value !== 'membresia_paquete');
    $('#prBoutique').classList.toggle('hidden', typeEl.value !== 'boutique_porcentaje');
  }
  typeEl.onchange = toggle; toggle();
  $('#prSave').onclick = () => {
    const payload = {
      id: existing ? existing.id : undefined, name: $('#prName').value.trim(), type: typeEl.value,
      start: $('#prStart').value, end: $('#prEnd').value, appliesTo: $('#prApplies').value,
      conditions: $('#prConditions').value.trim(), benefitType: typeEl.value === 'membresia_paquete' ? 'precio_paquete' : 'porcentaje',
      price1Cents: $('#prP1').value === '' ? null : cents($('#prP1').value),
      price2Cents: $('#prP2').value === '' ? null : cents($('#prP2').value),
      price3Cents: $('#prP3').value === '' ? null : cents($('#prP3').value),
      percent: $('#prPercent').value === '' ? null : Number($('#prPercent').value),
      firstNLimit: $('#prFirstN').value === '' ? null : Number($('#prFirstN').value),
      giftDescription: $('#prGift').value.trim(), categories: $('#prCats').value.trim(),
      combinable: $('#prCombinable').checked, active: true
    };
    if (!payload.name || !payload.start || !payload.end) return toast('La promoción necesita nombre, inicio y fin', true);
    queueOperation('upsertPromotion', payload, op => {
      const found = (data.promotions || []).find(x => x.id === payload.id);
      const record = Object.assign({}, payload, { id: payload.id || ('local-' + op.uuid), usedCount: found ? found.usedCount : 0, amountCents: null });
      if (found) Object.assign(found, record); else data.promotions.push(record);
    });
    if (replaceFrom) queueOperation('deactivatePromotion', { promoId: replaceFrom }, () => {
      const old = (data.promotions || []).find(x => x.id === replaceFrom); if (old) old.active = false;
    });
    closeModal(); toast('Promoción guardada');
  };
}
function horarioHtml() {
  const days = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  const nextSat = nextSaturday(todayLocal());
  const satSession = sessionsForDate(nextSat).find(s => s.saturday);
  return `<h2>Horario de clases</h2>
    ${isAdmin() && !licenseBlocked() ? `<div class="card neon"><strong>Sabatina del ${esc(nextSat)}</strong>
      ${satSession && satSession.captured ? `<div class="small muted">${esc(satSession.className)} · ${esc(satSession.instructorName)} · ${fmtMoney(satSession.costCents)}</div>` : '<div class="small" style="color:var(--warn)">Sin capturar esta semana.</div>'}
      <label class="field">Instructor invitado<input type="text" id="satInstructor" value="${satSession ? esc(satSession.instructorName) : ''}"></label>
      <label class="field">Clase<input type="text" id="satClass" value="${satSession ? esc(satSession.className) : 'Especial sabatina'}"></label>
      <div class="row"><label class="field grow">Costo ($)<input type="number" step="0.01" id="satCost" value="${satSession ? (satSession.costCents / 100).toFixed(2) : '90.00'}"></label>
      <label class="field grow">Cupo<input type="number" id="satCapacity" value="${satSession && satSession.capacity != null ? satSession.capacity : ''}"></label></div>
      <button class="btn primary" id="satSave">Guardar sabatina</button></div>` : ''}
    ${days.map(day => {
      const list = (data.classes || []).filter(c => c.active && c.day === day).sort((a, b) => a.start.localeCompare(b.start));
      if (!list.length) return '';
      return `<div class="card"><strong>${day}</strong>${list.map(c => `<div class="list-item"><div class="grow"><strong>${esc(c.start)}–${esc(c.end)}</strong> ${esc(c.name)}<div class="small muted">${esc(c.instructorName)}${c.requiresCapacity ? ' · cupo ' + esc(c.capacityType) : ''}</div></div>${isAdmin() && !licenseBlocked() ? `<button class="btn small" data-class-edit="${esc(c.id)}">Editar</button>` : ''}</div>`).join('')}</div>`;
    }).join('')}
    ${isAdmin() && !licenseBlocked() ? '<button class="btn primary" id="newClassBtn">Agregar clase</button>' : ''}
    <h2>Instructores</h2>
    <div class="card">${(data.instructors || []).map(i => `<div class="list-item"><div class="grow"><strong>${esc(i.name)}</strong><div class="small muted">Pago: ${esc(i.payType)}${i.payAmountCents != null ? ' · ' + fmtMoney(i.payAmountCents) : ''}${i.fixedWeeklyCents != null ? ' · fijo ' + fmtMoney(i.fixedWeeklyCents) : ''}</div></div>${isAdmin() && !licenseBlocked() ? `<button class="btn small" data-ins-edit="${esc(i.id)}">Pago</button>` : ''}</div>`).join('')}
    ${isAdmin() && !licenseBlocked() ? '<button class="btn" id="newInstructorBtn" style="margin-top:8px">Agregar instructor</button>' : ''}</div>`;
}
function nextSaturday(ymd) {
  let d = ymd;
  while (weekdayName(d) !== 'Sábado') d = addDays(d, 1);
  return d;
}
function openClassForm(existing) {
  const c = existing || { day: 'Lunes', start: '07:00', end: '08:00', instructorId: '', instructorName: '', name: '', requiresCapacity: false, capacityType: '', saturday: false, active: true };
  openModal(`
    <h2>${existing ? 'Editar clase' : 'Nueva clase'}</h2>
    <label class="field">Día<select id="clDay">${['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'].map(d => `<option ${d === c.day ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
    <div class="row"><label class="field grow">Inicio<input type="text" id="clStart" value="${esc(c.start)}" placeholder="07:00"></label>
    <label class="field grow">Fin<input type="text" id="clEnd" value="${esc(c.end)}" placeholder="08:00"></label></div>
    <label class="field">Clase<input type="text" id="clName" value="${esc(c.name)}"></label>
    <label class="field">Instructor<select id="clInstructor">${(data.instructors || []).map(i => `<option value="${esc(i.id)}" ${i.id === c.instructorId ? 'selected' : ''}>${esc(i.name)}</option>`).join('')}</select></label>
    <label class="row small"><input type="checkbox" id="clCapacity" ${c.requiresCapacity ? 'checked' : ''}> Requiere cupo / apartado</label>
    <label class="field">Tipo de cupo<select id="clCapacityType"><option value="">—</option><option value="spinning" ${c.capacityType === 'spinning' ? 'selected' : ''}>Spinning (bicicletas)</option><option value="sabatina" ${c.capacityType === 'sabatina' ? 'selected' : ''}>Sabatina</option></select></label>
    <div class="row" style="margin-top:10px"><button class="btn primary grow" id="clSave">Guardar</button><button class="btn" data-close>Cancelar</button></div>`);
  $('#clSave').onclick = () => {
    const ins = (data.instructors || []).find(i => i.id === $('#clInstructor').value);
    const payload = { id: existing ? existing.id : undefined, day: $('#clDay').value, start: $('#clStart').value.trim(), end: $('#clEnd').value.trim(), name: $('#clName').value.trim(), instructorId: ins ? ins.id : '', instructorName: ins ? ins.name : '', requiresCapacity: $('#clCapacity').checked, capacityType: $('#clCapacityType').value, saturday: $('#clDay').value === 'Sábado', active: true };
    queueOperation('upsertClass', payload, op => {
      const found = (data.classes || []).find(x => x.id === payload.id);
      if (found) Object.assign(found, payload); else data.classes.push(Object.assign({ id: 'local-' + op.uuid }, payload));
    });
    closeModal(); toast('Clase guardada');
  };
}
function openInstructorForm(existing) {
  const i = existing || { name: '', payType: 'clase', payAmountCents: null, fixedWeeklyCents: null, notes: '' };
  openModal(`
    <h2>${existing ? 'Instructor' : 'Nuevo instructor'}</h2>
    <label class="field">Nombre completo<input type="text" id="insName" value="${esc(i.name)}"></label>
    <label class="field">Forma de pago<select id="insPayType">
      <option value="clase" ${i.payType === 'clase' ? 'selected' : ''}>Por clase impartida</option>
      <option value="hora" ${i.payType === 'hora' ? 'selected' : ''}>Por hora impartida</option>
      <option value="fijo" ${i.payType === 'fijo' ? 'selected' : ''}>Fijo semanal</option></select></label>
    <label class="field">Monto por clase / hora ($)<input type="number" step="0.01" id="insAmount" value="${i.payAmountCents != null ? (i.payAmountCents / 100).toFixed(2) : ''}"></label>
    <label class="field">Fijo semanal ($)<input type="number" step="0.01" id="insFixed" value="${i.fixedWeeklyCents != null ? (i.fixedWeeklyCents / 100).toFixed(2) : ''}"></label>
    <div class="row"><button class="btn primary grow" id="insSave">Guardar</button><button class="btn" data-close>Cancelar</button></div>`);
  $('#insSave').onclick = () => {
    const payload = { id: existing ? existing.id : undefined, name: $('#insName').value.trim(), payType: $('#insPayType').value, payAmountCents: $('#insAmount').value === '' ? null : cents($('#insAmount').value), fixedWeeklyCents: $('#insFixed').value === '' ? null : cents($('#insFixed').value), notes: i.notes || '', active: true };
    if (!payload.name) return toast('Falta el nombre', true);
    queueOperation('upsertInstructor', payload, op => {
      const found = (data.instructors || []).find(x => x.id === payload.id);
      if (found) Object.assign(found, payload); else data.instructors.push(Object.assign({ id: 'local-' + op.uuid }, payload));
    });
    closeModal(); toast('Instructor guardado');
  };
}
function ajustesHtml() {
  const c = data.config;
  return `<h2>Ajustes</h2>
  ${isAdmin() ? `<div class="card">
    <h3 style="margin-top:0">Precios base (editables)</h3>
    <p class="small muted">Los valores de arranque son propuesta editable; Mariana pone los reales de CityFit.</p>
    <div class="row"><label class="field grow">Día por clase ($)<input type="number" step="0.01" id="setDia" value="${(c.prices.diaCents / 100).toFixed(2)}"></label>
    <label class="field grow">Semana ($)<input type="number" step="0.01" id="setSemana" value="${(c.prices.semanaCents / 100).toFixed(2)}"></label></div>
    <div class="row"><label class="field grow">Mes ($)<input type="number" step="0.01" id="setMes" value="${(c.prices.mesCents / 100).toFixed(2)}"></label>
    <label class="field grow">Anualidad ($)<input type="number" step="0.01" id="setAnual" value="${(c.prices.anualCents / 100).toFixed(2)}"></label></div>
    <div class="row"><label class="field grow">Sabatina Zumba ($)<input type="number" step="0.01" id="setZumba" value="${(c.prices.sabatinaZumbaCents / 100).toFixed(2)}"></label>
    <label class="field grow">Sabatina especial ($)<input type="number" step="0.01" id="setEspecial" value="${(c.prices.sabatinaEspecialCents / 100).toFixed(2)}"></label></div>
    <h3>Cupo y alertas</h3>
    <div class="row"><label class="field grow">Bicicletas<input type="number" id="setBikes" value="${c.bicycles == null ? '' : c.bicycles}" placeholder="Sin cargar"></label>
    <label class="field grow">Liberar apartado (min)<input type="number" id="setRelease" value="${c.releaseMinutes}"></label></div>
    <div class="row"><label class="field grow">Alerta promo (días antes)<input type="number" id="setPromoDays" value="${c.promoAlertDays}"></label>
    <label class="field grow">Aviso vencimiento (días)<input type="number" id="setExpiryDays" value="${c.expiryWarningDays}"></label></div>
    <h3>Notificaciones push</h3>
    <label class="field">Clave pública VAPID<input type="text" id="setVapid" value="${esc(c.pushVapidPublicKey)}"></label>
    <label class="field">URL servicio push<input type="text" id="setPushUrl" placeholder="Vacío = solo alerta interna"></label>
    <button class="btn primary block" id="settingsSave">Guardar ajustes</button>
    <button class="btn block" id="pushEnable" style="margin-top:8px">Activar notificaciones en este celular</button>
  </div>` : ''}
  <div class="card">
    <h3 style="margin-top:0">Mi clave</h3>
    <label class="field">Clave actual<input type="password" id="pinCurrent" inputmode="numeric"></label>
    <label class="field">Clave nueva<input type="password" id="pinNew" inputmode="numeric"></label>
    <button class="btn" id="pinSave">Cambiar mi clave</button>
    ${isAdmin() ? `<h3>Restablecer clave</h3>
    <label class="field">Usuario<select id="resetOp">${(data.operators || []).map(o => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('')}</select></label>
    <label class="field">Clave nueva<input type="password" id="resetPin" inputmode="numeric"></label>
    <button class="btn" id="resetPinBtn">Restablecer</button>` : ''}
  </div>
  <div class="card">
    <h3 style="margin-top:0">Conexión y sincronización</h3>
    <p class="small muted">Movimientos por sincronizar: <strong>${queue.length}</strong></p>
    <div class="row"><button class="btn" id="syncNow">Sincronizar ahora</button><button class="btn" id="recheckLicense">Revisar licencia</button></div>
    <p class="small muted">ID de dispositivo:</p><div class="device-id">${esc(deviceId)}</div>
    ${isAdmin() && !licenseBlocked() ? '<button class="btn danger" id="resetDataBtn" style="margin-top:10px">Borrar datos de prueba</button>' : ''}
  </div>`;
}
function pagosHtml() {
  return `<h2>Pagos y tickets</h2>
    <div class="card"><div class="row">
      <label class="field grow">Mes<input type="text" id="payMonth" placeholder="2026-12" value="${todayLocal().slice(0, 7)}"></label>
      <label class="field grow">Cliente<input type="text" id="payClient" placeholder="Nombre"></label>
      <button class="btn" id="paySearch">Buscar</button></div>
      <div id="payList">${payListHtml(todayLocal().slice(0, 7), '')}</div></div>`;
}
function payListHtml(month, q) {
  const list = (data.payments || []).filter(p => (!month || p.date.slice(0, 7) === month) && (!q || norm(p.clientName).includes(q) || norm(p.description).includes(q))).slice().reverse();
  if (!list.length) return '<p class="muted">Sin pagos.</p>';
  return list.map(p => `<div class="list-item"><div class="grow"><strong>#${String(p.folio).padStart(4, '0')}</strong> ${esc(p.description)}<div class="small muted">${esc(p.date)} · ${esc(p.clientName || '')} · ${esc(p.paymentMethod)} · ${fmtMoney(p.totalCents)}${p.promoName ? ' · ' + esc(p.promoName) : ''}</div></div><button class="btn small" data-ticket="${esc(p.uuid)}">Ticket</button></div>`).join('');
}

/* ---------------- Ticket PNG ---------------- */
function loadImage(src) {
  return new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = src; });
}
function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    try { canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Sin imagen')), 'image/png'); }
    catch (err) { reject(err); }
  });
}
async function ticketPng(payment) {
  try { return await canvasToBlob(await drawTicketCanvas(payment, true)); }
  catch (err) { return canvasToBlob(await drawTicketCanvas(payment, false)); }
}
async function drawTicketCanvas(payment, withLogos) {
  const W = 720;
  const items = payment.items && payment.items.length ? payment.items : [{ description: payment.description, quantity: 1, baseCents: payment.baseCents, discountCents: payment.discountCents, amountCents: payment.totalCents }];
  const H = 560 + items.length * 54;
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#050505'; ctx.fillRect(0, 0, W, 170);
  if (withLogos) {
    try {
      const city = await loadImage('assets/cityfit-logo.png');
      const cw = 430; const ch = cw * city.height / city.width;
      ctx.drawImage(city, (W - cw) / 2, 18, cw, Math.min(ch, 110));
      const flex = await loadImage('assets/flexgo-logo-wide.png');
      const fw = 230; const fh = fw * flex.height / flex.width;
      ctx.drawImage(flex, (W - fw) / 2, 118, fw, Math.min(fh, 44));
    } catch (err) { /* logos opcionales en el ticket */ }
  }
  ctx.fillStyle = '#111'; ctx.textAlign = 'center';
  ctx.font = '700 30px Arial'; ctx.fillText('CityFit', W / 2, 205);
  ctx.font = '18px Arial'; ctx.fillStyle = '#444';
  ctx.fillText(data.config.address || '', W / 2, 232);
  ctx.fillText('WhatsApp ' + (data.config.whatsapp || ''), W / 2, 256);
  ctx.fillStyle = '#111'; ctx.font = '700 24px Arial';
  ctx.fillText(payment.folio ? 'Ticket #' + String(payment.folio).padStart(4, '0') : 'Ticket · folio al sincronizar', W / 2, 296);
  ctx.font = '18px Arial'; ctx.fillStyle = '#333';
  ctx.fillText(payment.date + ' · ' + (payment.clientName || ''), W / 2, 324);
  let y = 366;
  ctx.textAlign = 'left'; ctx.font = '19px Arial';
  items.forEach(it => {
    ctx.fillStyle = '#111';
    ctx.fillText(String(it.description).slice(0, 34), 44, y);
    ctx.textAlign = 'right'; ctx.fillText(fmtMoney(it.amountCents), W - 44, y); ctx.textAlign = 'left';
    y += 30;
    ctx.fillStyle = '#666'; ctx.font = '16px Arial';
    ctx.fillText('Base ' + fmtMoney(it.baseCents) + (it.discountCents ? ' · desc. −' + fmtMoney(it.discountCents) : ''), 44, y);
    ctx.font = '19px Arial'; y += 24;
  });
  y += 6;
  ctx.strokeStyle = '#bbb'; ctx.beginPath(); ctx.moveTo(44, y); ctx.lineTo(W - 44, y); ctx.stroke(); y += 34;
  ctx.fillStyle = '#111'; ctx.font = '19px Arial';
  ctx.fillText('Precio base', 44, y); ctx.textAlign = 'right'; ctx.fillText(fmtMoney(payment.baseCents), W - 44, y); ctx.textAlign = 'left'; y += 30;
  if (payment.discountCents) {
    ctx.fillText('Promoción: ' + (payment.promoName || ''), 44, y);
    ctx.textAlign = 'right'; ctx.fillText('−' + fmtMoney(payment.discountCents), W - 44, y); ctx.textAlign = 'left'; y += 30;
  }
  ctx.font = '900 30px Arial';
  ctx.fillText('TOTAL', 44, y); ctx.textAlign = 'right'; ctx.fillText(fmtMoney(payment.totalCents), W - 44, y); ctx.textAlign = 'left'; y += 36;
  ctx.font = '18px Arial'; ctx.fillStyle = '#333';
  ctx.fillText('Forma de pago: ' + payment.paymentMethod, 44, y); y += 28;
  ctx.textAlign = 'center'; ctx.fillStyle = '#666'; ctx.font = '15px Arial';
  ctx.fillText('FlexGo · Con tecnología de Caremi Sistems Technology', W / 2, H - 26);
  return canvas;
}
async function sharePng(blob, filename) {
  const file = new File([blob], filename, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    await navigator.share({ files: [file], title: 'Ticket CityFit' });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast('Ticket descargado como imagen PNG');
}
let openTicketUuid = '';
async function openTicket(payment) {
  if (!payment) return;
  openTicketUuid = payment.uuid || '';
  openModal(`<h2>${payment.folio ? 'Ticket #' + String(payment.folio).padStart(4, '0') : 'Ticket · folio al sincronizar'}</h2>
    <div id="ticketBox"><p class="muted">Generando imagen...</p></div>
    <div class="row" style="margin-top:12px"><button class="btn primary grow" id="shareTicket">Compartir por WhatsApp</button><button class="btn" data-close>Cerrar</button></div>`);
  try {
    const blob = await ticketPng(payment);
    if (!$('#ticketBox')) return;
    const url = URL.createObjectURL(blob);
    $('#ticketBox').innerHTML = `<img class="ticket-img" src="${url}" alt="Ticket CityFit">`;
    $('#shareTicket').onclick = () => sharePng(blob, 'ticket-cityfit-' + String(payment.folio || 0).padStart(4, '0') + '.png');
  } catch (err) {
    if ($('#ticketBox')) $('#ticketBox').innerHTML = '<p class="muted">No se pudo generar la imagen. Cierra y vuelve a abrir el ticket desde Pagos.</p>';
  }
}

/* ---------------- Modales y binds ---------------- */
function openModal(html) {
  $('#modalRoot').innerHTML = `<div class="modal-backdrop"><div class="modal">${html}</div></div>`;
  document.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
  $('.modal-backdrop').addEventListener('click', e => { if (e.target.classList.contains('modal-backdrop')) closeModal(); });
}
function closeModal() { openTicketUuid = ''; $('#modalRoot').innerHTML = ''; }

function carsusViewName() {
  return { entradas: 'Entradas', clientes: 'Clientes', cobrar: 'Cobrar', boutique: 'Boutique', corte: 'Corte', mas: 'Más' }[view] || view;
}
function openCarsusHelp() {
  const tips = {
    'Entradas y claves': 'Busca al cliente por nombre o teléfono para ver su clave. En clases simultáneas elige la clase correcta antes de registrar.',
    'Cobros y promociones': 'La promoción vigente se aplica sola al capturar. Revisa precio base, promoción y total antes de cobrar.',
    'Apartados y spinning': 'El apartado puede ser por WhatsApp o al llegar. Si spinning no deja apartar, Mariana debe cargar el número de bicicletas.',
    'Boutique': 'La venta baja existencias al momento y entra al corte separada del gimnasio.',
    'Corte de caja': 'El corte separa efectivo, tarjeta y transferencia. Cuenta el efectivo físico y confirma contra lo esperado.',
    'Licencia o conexión': 'Sin licencia válida FlexGo deja consultar, pero bloquea movimientos. Revisa internet y toca Sincronizar.',
    'Otro problema': 'Describe qué estabas haciendo, qué tocaste y qué mensaje apareció.'
  };
  openModal(`
    <div class="carsus-hero">
      <img src="assets/carsus-flexgo.webp" alt="Carsus, mascota de ayuda de FlexGo">
      <div><h2>Soy Carsus</h2><p class="muted">Te ayudo con FlexGo. Elige el tema, cuéntame el problema y te preparo el WhatsApp para Caremi.</p><span class="pill ok">${esc(carsusViewName())}</span></div>
    </div>
    <label class="field">Tema<select id="carsusTopic">${Object.keys(tips).map(t => `<option>${esc(t)}</option>`).join('')}</select></label>
    <div class="card neon" id="carsusTip">${esc(tips['Entradas y claves'])}</div>
    <label class="field">Problema en breve<textarea id="carsusProblem" placeholder="Ej. No me deja registrar una entrada de spinning"></textarea></label>
    <div class="row"><button class="btn primary grow" id="carsusSend">Enviar a Caremi por WhatsApp</button><button class="btn" data-close>Cerrar</button></div>
  `);
  const topicEl = $('#carsusTopic');
  topicEl.onchange = () => { $('#carsusTip').textContent = tips[topicEl.value] || tips['Otro problema']; };
  $('#carsusSend').onclick = () => {
    const problem = $('#carsusProblem').value.trim() || 'Necesito ayuda con FlexGo.';
    const msg = ['Hola Caremi, soy ' + (operator ? operator.name : 'Recepción') + ' de CityFit.', 'App: FlexGo · Sección: ' + carsusViewName(), 'Tema: ' + topicEl.value, 'Problema: ' + problem].join('\n');
    window.open('https://wa.me/' + CAREMI_WHATSAPP + '?text=' + encodeURIComponent(msg), '_blank', 'noopener');
  };
}

function bindView() {
  document.querySelectorAll('[data-ticket]').forEach(b => b.onclick = () => openTicket((data.payments || []).find(p => p.uuid === b.dataset.ticket)));
  if (view === 'entradas') {
    $('#sessionDate').onchange = e => { sessionDate = e.target.value; render(); };
    document.querySelectorAll('[data-entry]').forEach(b => b.onclick = () => openEntryModal(b.dataset.entry));
    document.querySelectorAll('[data-reserve]').forEach(b => b.onclick = () => openReserveModal(b.dataset.reserve));
    document.querySelectorAll('[data-correct]').forEach(b => b.onclick = () => openCorrectModal(b.dataset.correct));
    document.querySelectorAll('[data-cancel-res]').forEach(b => b.onclick = () => {
      queueOperation('cancelReservation', { reservationId: b.dataset.cancelRes }, () => {
        const r = (data.reservations || []).find(x => x.id === b.dataset.cancelRes); if (r) r.status = 'cancelado';
      });
      toast('Apartado cancelado');
    });
    document.querySelectorAll('[data-session-entries]').forEach(b => b.onclick = () => {
      const list = (data.entries || []).filter(e => e.sessionId === b.dataset.sessionEntries && e.status === 'activa');
      openModal(`<h2>Entradas de la clase</h2>${list.length ? list.map(e => `<div class="list-item">${avatarHtml(clientById(e.clientId) || { id: e.clientId, name: e.clientName })}<div class="grow"><strong>${esc(e.clientName)}</strong><div class="small muted">clave ${esc(e.key4)} · ${esc(e.accessType)}</div></div></div>`).join('') : '<p class="muted">Sin entradas.</p>'}<button class="btn block" data-close style="margin-top:10px">Cerrar</button>`);
    });
  }
  if (view === 'clientes') {
    const search = $('#clientSearch');
    if (search) search.addEventListener('input', () => { $('#clientList').innerHTML = clientListHtml(norm(search.value)); bindClientButtons(); });
    const nb = $('#newClientBtn'); if (nb) nb.onclick = () => openClientForm(null);
    bindClientButtons();
  }
  if (view === 'cobrar') bindCobrar();
  if (view === 'boutique') {
    const search = $('#bouSearch');
    if (search) search.addEventListener('input', () => { $('#bouGrid').innerHTML = productGridHtml(norm(search.value)); bindBoutiqueButtons(); });
    const np = $('#newProductBtn'); if (np) np.onclick = () => openProductForm(null);
    bindBoutiqueButtons();
    document.querySelectorAll('[data-cart-inc]').forEach(b => b.onclick = () => { const it = boutiqueCart.find(x => x.code === b.dataset.cartInc); if (it) it.quantity++; render(); });
    document.querySelectorAll('[data-cart-dec]').forEach(b => b.onclick = () => { const it = boutiqueCart.find(x => x.code === b.dataset.cartDec); if (it) { it.quantity--; if (it.quantity <= 0) boutiqueCart = boutiqueCart.filter(x => x.code !== it.code); } render(); });
    const bouDate = $('#bouDate');
    if (bouDate) bouDate.onchange = e => { boutiqueDate = e.target.value && e.target.value <= todayLocal() ? e.target.value : todayLocal(); render(); };
    const sell = $('#bouSell');
    if (sell) sell.onclick = async () => {
      const items = boutiqueCart.map(it => ({ code: it.code, quantity: it.quantity }));
      const method = $('#bouMethod').value;
      const saleDate = boutiqueDate <= todayLocal() ? boutiqueDate : todayLocal();
      const op = queueOperation('boutiqueSale', { date: saleDate, paymentMethod: method, items }, queued => {
        const promo = boutiquePromo(saleDate);
        let base = 0, discount = 0; const lines = [];
        items.forEach(it => {
          const p = (data.products || []).find(x => x.code === it.code);
          const lb = p.priceCents * it.quantity;
          const cats = promo ? (promo.categories || '').split(',').map(norm).filter(Boolean) : [];
          const ld = promo && promo.percent && (!cats.length || cats.includes(norm(p.category))) ? Math.round(lb * promo.percent / 100) : 0;
          base += lb; discount += ld; p.stock -= it.quantity;
          lines.push({ type: 'boutique', refId: p.code, description: p.name, quantity: it.quantity, baseCents: lb, discountCents: ld, amountCents: lb - ld });
        });
        data.payments.push({ uuid: queued.uuid, folio: 0, date: saleDate, createdAt: queued.createdAt, clientId: '', clientName: '', conceptType: 'boutique', conceptId: '', description: 'City Boutique', baseCents: base, promoId: promo ? promo.id : '', promoName: promo ? promo.name : '', discountCents: discount, totalCents: base - discount, paymentMethod: method, operatorName: operator.name, status: 'activo', items: lines });
      });
      boutiqueCart = [];
      boutiqueDate = todayLocal();
      await syncQueue();
      const payment = (data.payments || []).find(p => p.uuid === op.uuid);
      if (payment) openTicket(payment);
    };
  }
  if (view === 'corte') {
    $('#cutDate').onchange = e => { sessionDate = e.target.value; render(); };
    const counted = $('#cutCounted');
    const diff = () => {
      const report = cutReportFromPayments(data.payments || [], sessionDate);
      const d = cents(counted.value) - report.expectedCashCents;
      $('#cutDiff').innerHTML = counted.value === '' ? '' : `<p class="small" style="color:${d === 0 ? 'var(--neon)' : 'var(--bad)'}">${d === 0 ? 'Caja cuadrada' : (d < 0 ? 'Faltan ' + fmtMoney(-d) : 'Sobran ' + fmtMoney(d))}</p>`;
    };
    if (counted) { counted.addEventListener('input', diff); diff(); }
    const save = $('#cutSave');
    if (save) save.onclick = () => {
      queueOperation('saveCut', { date: sessionDate, countedCashCents: cents(counted.value), note: $('#cutNote').value.trim() }, op => {
        const report = cutReportFromPayments(data.payments || [], sessionDate);
        data.cuts.push({ uuid: op.uuid, date: sessionDate, createdAt: op.createdAt, operatorName: operator.name, expectedCashCents: report.expectedCashCents, countedCashCents: cents(counted.value), differenceCents: cents(counted.value) - report.expectedCashCents, gym: report.gym, boutique: report.boutique, note: $('#cutNote').value.trim() });
      });
      toast('Corte guardado');
    };
    const insBtn = $('#insReportBtn');
    if (insBtn) insBtn.onclick = async () => {
      try {
        const res = await api('instructorReport', { from: $('#insFrom').value, to: $('#insTo').value });
        const rows = res.report.rows || [];
        $('#insReportBox').innerHTML = rows.length ? `<table><tr><th>Instructor</th><th class="num">Clases</th><th class="num">Horas</th><th class="num">Entradas</th><th class="num">Pago</th></tr>${rows.map(r => `<tr><td>${esc(r.instructorName)}</td><td class="num">${r.classes}</td><td class="num">${r.hours}</td><td class="num">${r.entries}</td><td class="num">${r.payCents == null ? 'sin monto' : fmtMoney(r.payCents)}</td></tr>`).join('')}</table>` : '<p class="muted">Sin clases impartidas en el rango.</p>';
      } catch (err) { toast(err.message, true); }
    };
  }
  if (view === 'mas') bindMas();
}
function bindClientButtons() {
  document.querySelectorAll('[data-client]').forEach(b => b.onclick = () => openClientModal(b.dataset.client));
}
function bindBoutiqueButtons() {
  document.querySelectorAll('[data-add-cart]').forEach(b => b.onclick = () => {
    const code = b.dataset.addCart;
    const found = boutiqueCart.find(x => x.code === code);
    if (found) found.quantity++; else boutiqueCart.push({ code, quantity: 1 });
    render();
  });
  document.querySelectorAll('[data-stock]').forEach(b => b.onclick = () => openStockModal(b.dataset.stock));
  document.querySelectorAll('[data-edit-product]').forEach(b => b.onclick = () => openProductForm((data.products || []).find(p => p.code === b.dataset.editProduct)));
}
function bindMas() {
  const box = $('#masBox');
  function show(section) {
    if (section === 'promos') box.innerHTML = promosHtml();
    else if (section === 'horario') box.innerHTML = horarioHtml();
    else if (section === 'ajustes') box.innerHTML = ajustesHtml();
    else if (section === 'pagos') box.innerHTML = pagosHtml();
    bindMasSection(section);
  }
  document.querySelectorAll('[data-goto]').forEach(b => b.onclick = () => show(b.dataset.goto));
  show('promos');
}
function bindMasSection(section) {
  document.querySelectorAll('[data-ticket]').forEach(b => b.onclick = () => openTicket((data.payments || []).find(p => p.uuid === b.dataset.ticket)));
  if (section === 'promos') {
    const nb = $('#newPromoBtn'); if (nb) nb.onclick = () => openPromoForm(null);
    document.querySelectorAll('[data-promo-edit]').forEach(b => b.onclick = () => openPromoForm((data.promotions || []).find(p => p.id === b.dataset.promoEdit)));
    document.querySelectorAll('[data-promo-renew]').forEach(b => b.onclick = () => {
      const p = (data.promotions || []).find(x => x.id === b.dataset.promoRenew);
      openModal(`<h2>Renovar promoción</h2><p><strong>${esc(p.name)}</strong> vence el ${esc(p.end)}.</p>
        <label class="field">Nueva fecha de fin<input type="date" id="renewEnd" value="${addDays(p.end, 30)}"></label>
        <div class="row"><button class="btn primary grow" id="renewSave">Renovar</button><button class="btn" data-close>Cancelar</button></div>`);
      $('#renewSave').onclick = () => {
        const payload = { id: p.id, name: p.name, type: p.type, start: p.start, end: $('#renewEnd').value, appliesTo: p.appliesTo, conditions: p.conditions, benefitType: p.benefitType, price1Cents: p.price1Cents, price2Cents: p.price2Cents, price3Cents: p.price3Cents, percent: p.percent, firstNLimit: p.firstNLimit, giftDescription: p.giftDescription, categories: p.categories, combinable: p.combinable, active: true };
        queueOperation('upsertPromotion', payload, () => { p.end = payload.end; p.active = true; });
        closeModal(); toast('Promoción renovada');
      };
    });
    document.querySelectorAll('[data-promo-replace]').forEach(b => b.onclick = () => openPromoForm(null, b.dataset.promoReplace));
    document.querySelectorAll('[data-promo-off]').forEach(b => b.onclick = () => {
      queueOperation('deactivatePromotion', { promoId: b.dataset.promoOff }, () => {
        const p = (data.promotions || []).find(x => x.id === b.dataset.promoOff); if (p) p.active = false;
      });
      toast('Promoción desactivada');
    });
  }
  if (section === 'horario') {
    const satSave = $('#satSave');
    if (satSave) satSave.onclick = () => {
      const date = nextSaturday(todayLocal());
      queueOperation('upsertSaturday', { date, instructorName: $('#satInstructor').value.trim(), className: $('#satClass').value.trim(), costCents: cents($('#satCost').value), capacity: $('#satCapacity').value === '' ? null : Number($('#satCapacity').value) });
      toast('Sabatina guardada');
    };
    const nc = $('#newClassBtn'); if (nc) nc.onclick = () => openClassForm(null);
    document.querySelectorAll('[data-class-edit]').forEach(b => b.onclick = () => openClassForm((data.classes || []).find(c => c.id === b.dataset.classEdit)));
    const ni = $('#newInstructorBtn'); if (ni) ni.onclick = () => openInstructorForm(null);
    document.querySelectorAll('[data-ins-edit]').forEach(b => b.onclick = () => openInstructorForm((data.instructors || []).find(i => i.id === b.dataset.insEdit)));
  }
  if (section === 'ajustes') {
    const save = $('#settingsSave');
    if (save) save.onclick = () => {
      const payload = {
        diaCents: cents($('#setDia').value), semanaCents: cents($('#setSemana').value),
        mesCents: cents($('#setMes').value), anualCents: cents($('#setAnual').value),
        sabatinaZumbaCents: cents($('#setZumba').value), sabatinaEspecialCents: cents($('#setEspecial').value),
        bicycles: $('#setBikes').value === '' ? null : Number($('#setBikes').value),
        releaseMinutes: Number($('#setRelease').value || 10), promoAlertDays: Number($('#setPromoDays').value || 3),
        expiryWarningDays: Number($('#setExpiryDays').value || 3),
        pushVapidPublicKey: $('#setVapid').value.trim(), pushSenderUrl: $('#setPushUrl').value.trim()
      };
      queueOperation('updateSettings', payload, () => {
        Object.assign(data.config.prices, { diaCents: payload.diaCents, semanaCents: payload.semanaCents, mesCents: payload.mesCents, anualCents: payload.anualCents, sabatinaZumbaCents: payload.sabatinaZumbaCents, sabatinaEspecialCents: payload.sabatinaEspecialCents });
        data.config.bicycles = payload.bicycles; data.config.releaseMinutes = payload.releaseMinutes;
        data.config.promoAlertDays = payload.promoAlertDays; data.config.expiryWarningDays = payload.expiryWarningDays;
        data.config.pushVapidPublicKey = payload.pushVapidPublicKey; data.config.pushConfigured = !!payload.pushSenderUrl;
      });
      toast('Ajustes guardados');
    };
    const pushBtn = $('#pushEnable');
    if (pushBtn) pushBtn.onclick = enablePush;
    const pinSave = $('#pinSave');
    if (pinSave) pinSave.onclick = () => {
      queueOperation('changePin', { currentPin: $('#pinCurrent').value, newPin: $('#pinNew').value });
      toast('Clave actualizada al sincronizar');
    };
    const resetBtn = $('#resetPinBtn');
    if (resetBtn) resetBtn.onclick = () => {
      queueOperation('resetPin', { operatorId: $('#resetOp').value, newPin: $('#resetPin').value });
      toast('Clave restablecida al sincronizar');
    };
    const syncNow = $('#syncNow'); if (syncNow) syncNow.onclick = async () => { await syncQueue(); toast('Sincronización terminada'); };
    const recheck = $('#recheckLicense'); if (recheck) recheck.onclick = async () => { await refresh(true); toast('Licencia revisada'); };
    const resetData = $('#resetDataBtn');
    if (resetData) resetData.onclick = () => {
      openModal(`<h2>Borrar datos de prueba</h2><p class="small muted">Borra clientes, pagos, entradas, apartados, productos y cortes de prueba. Conserva operadores, horario, instructores y promociones (contador en cero). Haz copia del Sheet antes.</p>
        <label class="field">Escribe BORRAR PRUEBAS<input type="text" id="resetConfirm"></label>
        <label class="field">Tu clave de Mariana<input type="password" id="resetPin2" inputmode="numeric"></label>
        <div class="row"><button class="btn danger grow" id="resetDo">Borrar</button><button class="btn" data-close>Cancelar</button></div>`);
      $('#resetDo').onclick = async () => {
        queueOperation('resetTestData', { confirmation: $('#resetConfirm').value.trim(), pin: $('#resetPin2').value });
        closeModal(); await syncQueue(); toast('Datos de prueba borrados');
      };
    };
  }
  if (section === 'pagos') {
    const btn = $('#paySearch');
    if (btn) btn.onclick = () => { $('#payList').innerHTML = payListHtml($('#payMonth').value.trim(), norm($('#payClient').value)); bindMasSection('pagos'); };
  }
}

async function enablePush() {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return toast('Este navegador no soporta push', true);
    const key = data.config.pushVapidPublicKey;
    if (!key) return toast('Falta la clave pública VAPID en Ajustes', true);
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return toast('Permiso de notificaciones no concedido', true);
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) });
    queueOperation('savePushSubscription', { subscription: sub.toJSON() });
    toast('Notificaciones activadas en este celular');
  } catch (err) { toast('Push: ' + err.message, true); }
}
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/* ---------------- Init ---------------- */
document.querySelectorAll('#bottomNav button').forEach(b => {
  b.onclick = () => { view = b.dataset.view; render(); };
});
$('#carsusBtn').onclick = openCarsusHelp;
$('#syncBtn').onclick = async () => { await syncQueue(); await refresh(); toast('Actualizado'); };
$('#logoutBtn').onclick = () => {
  session = null; operator = null; store.remove('session'); store.remove('operator');
  render();
};
$('#alertsBtn').onclick = () => {
  const alerts = data.alerts || [];
  openModal(`<h2>Alertas</h2>${alerts.map(a => `<div class="card"><strong>${esc(a.title)}</strong><p class="small">${esc(a.message)}</p><button class="btn small" data-alert-read="${esc(a.id)}">Marcar leída</button></div>`).join('') || '<p class="muted">Sin alertas.</p>'}<button class="btn block" data-close>Cerrar</button>`);
  document.querySelectorAll('[data-alert-read]').forEach(b => b.onclick = () => {
    queueOperation('markAlertRead', { alertId: b.dataset.alertRead }, () => {
      data.alerts = data.alerts.filter(a => a.id !== b.dataset.alertRead);
    });
    closeModal();
  });
};
window.addEventListener('online', () => { setStatus(); syncQueue(); });
window.addEventListener('offline', setStatus);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
setTimeout(() => {
  $('#splash').classList.add('hidden');
  render();
  if (session && operator) { refresh(); syncQueue(); }
}, 1400);
