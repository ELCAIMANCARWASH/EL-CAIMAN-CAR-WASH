
const SUPABASE_URL = "https://adsgjmybppdacdndrqsf.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_niEp79PXenQB2MVh7I8zpA_XSDAxIdB";
const VAPID_PUBLIC_KEY = "BKgvzZqkP_yEyQTUkVzDac6I2dZVIai3FTvxbTVjp-thttnSxfk65arLDAmSKZjKwLutlfaZ4oNF7c54pjoJcU4";
const ACCESS_FUNCTION = `${SUPABASE_URL}/functions/v1/gestionar-acceso-lavador`;
let ccwWashersAdminCache = [];

const headers = {
  apikey: SUPABASE_PUBLISHABLE_KEY,
  "Content-Type": "application/json"
};

async function llamarFuncion(body) {
  const response = await fetch(ACCESS_FUNCTION, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "No se pudo completar la operación.");
  return data;
}

async function iniciarSesion(email, password) {
  const response = await fetch(
    `${SUPABASE_URL}/auth/v1/token?grant_type=password`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ email, password })
    }
  );
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.msg || data.message || "No se pudo iniciar sesión.");
  }
  if (!data.access_token || !data.refresh_token) {
    throw new Error("Supabase no devolvió una sesión válida.");
  }

  sessionStorage.setItem("ccw_access_token", data.access_token);
  sessionStorage.setItem("ccw_refresh_token", data.refresh_token);

  try {
    const profile = await comprobarPerfilAdmin(data.access_token);
    programarRenovacionSesionAdmin();
    return { user: data.user, perfil: profile };
  } catch (error) {
    cerrarSesion();
    throw error;
  }
}

async function comprobarPerfilAdmin(token) {
  const userId = JSON.parse(atob(token.split(".")[1])).sub;
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/profiles?select=id,full_name,role,active&id=eq.${encodeURIComponent(userId)}`,
    {
      headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${token}`
      }
    }
  );

  if (!response.ok) throw new Error("No se pudo comprobar el perfil administrativo.");
  const profiles = await response.json();
  const profile = profiles[0];

  if (!profile || profile.role !== "admin" || profile.active !== true) {
    throw new Error("Acceso denegado: se requiere un administrador activo.");
  }
  return profile;
}

let ccwAdminRefreshTimer = null;
let ccwAdminRefreshPromise = null;

function leerExpiracionTokenAdmin(token) {
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(payload));
    return Number(claims.exp || 0) * 1000;
  } catch {
    return 0;
  }
}

function programarRenovacionSesionAdmin() {
  if (ccwAdminRefreshTimer) clearTimeout(ccwAdminRefreshTimer);
  const token = sessionStorage.getItem("ccw_access_token");
  const refreshToken = sessionStorage.getItem("ccw_refresh_token");
  if (!token || !refreshToken) return;

  // Renovar cinco minutos antes del vencimiento, manteniendo la sesión solo en esta pestaña.
  const expiresAt = leerExpiracionTokenAdmin(token);
  const delay = Math.max(15000, expiresAt ? expiresAt - Date.now() - 5 * 60 * 1000 : 15000);
  ccwAdminRefreshTimer = setTimeout(renovarSesionAdmin, delay);
}

async function renovarSesionAdmin() {
  if (ccwAdminRefreshPromise) return ccwAdminRefreshPromise;
  ccwAdminRefreshPromise = (async () => {
    const refreshToken = sessionStorage.getItem("ccw_refresh_token");
    if (!refreshToken) return;
    try {
      const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers,
        body: JSON.stringify({ refresh_token: refreshToken })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.access_token || !data.refresh_token) {
        const detail = String(data.error || data.error_description || data.msg || "");
        // Si Supabase rechaza definitivamente el refresh token, exigir un nuevo inicio de sesión.
        if (/invalid_grant|refresh token.*(invalid|not found|expired|reuse)/i.test(detail)) {
          cerrarSesion();
          return;
        }
        throw new Error(detail || "No se pudo renovar la sesión administrativa.");
      }
      sessionStorage.setItem("ccw_access_token", data.access_token);
      sessionStorage.setItem("ccw_refresh_token", data.refresh_token);
      programarRenovacionSesionAdmin();
    } catch (error) {
      console.warn("Renovación de sesión administrativa aplazada:", error.message);
      if (sessionStorage.getItem("ccw_refresh_token")) {
        if (ccwAdminRefreshTimer) clearTimeout(ccwAdminRefreshTimer);
        ccwAdminRefreshTimer = setTimeout(renovarSesionAdmin, 30000);
      }
    }
  })();
  try { await ccwAdminRefreshPromise; }
  finally { ccwAdminRefreshPromise = null; }
}

function cerrarSesion() {
  if (ccwAdminRefreshTimer) clearTimeout(ccwAdminRefreshTimer);
  ccwAdminRefreshTimer = null;
  sessionStorage.removeItem("ccw_access_token");
  sessionStorage.removeItem("ccw_refresh_token");
}

async function obtenerSesionAdmin() {
  const token = sessionStorage.getItem("ccw_access_token");
  if (!token) return null;

  const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${token}`
    }
  });

  if (!response.ok) {
    await renovarSesionAdmin();
    const renewedToken = sessionStorage.getItem("ccw_access_token");
    if (!renewedToken) return null;
    const retry = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${renewedToken}` }
    });
    if (!retry.ok) { cerrarSesion(); return null; }
    const perfil = await comprobarPerfilAdmin(renewedToken);
    programarRenovacionSesionAdmin();
    return { perfil, accessToken: renewedToken };
  }
  const perfil = await comprobarPerfilAdmin(token);
  programarRenovacionSesionAdmin();
  return { perfil, accessToken: token };
}

async function generarPinLavador(washerId, planDate) {
  const token = sessionStorage.getItem("ccw_access_token");
  if (!token) throw new Error("Inicia sesión como administradora primero.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(planDate || "")) {
    throw new Error("Selecciona una fecha válida para el PIN.");
  }

  const response = await fetch(ACCESS_FUNCTION, {
    method: "POST",
    headers: {
      ...headers,
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ action: "generate_pin", washer_id: washerId, plan_date: planDate })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "No se pudo generar el PIN.");
  return data;
}


async function llamarAdminLavador(body) {
  const token = sessionStorage.getItem("ccw_access_token");
  if (!token) throw new Error("Inicia sesión como administradora primero.");
  const response = await fetch(ACCESS_FUNCTION, { method: "POST", headers: { ...headers, Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "No se pudo completar la operación.");
  return data;
}

function escaparHTML(value) {
  return String(value).replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;",
    '"': "&quot;", "'": "&#39;"
  })[c]);
}

function estiloBase() {
  document.body.style.cssText =
    "margin:0;background-color:#10251d;color:#183126;font-family:Arial,sans-serif;min-height:100vh;background-image:linear-gradient(135deg,rgba(10,35,24,.38),rgba(16,37,29,.46)),url('./fondo-login-carwash.jpg');background-size:contain;background-position:center top;background-attachment:fixed;background-repeat:no-repeat";
  if (!document.getElementById("ccw-responsive-background")) {
    const style = document.createElement("style");
    style.id = "ccw-responsive-background";
    style.textContent = `
      html{min-height:100%;background:#10251d}
      body{min-height:100vh;box-sizing:border-box}
      .ccw-slide-range{-webkit-appearance:none;appearance:none;height:32px;background:transparent;outline:none}
      .ccw-slide-range::-webkit-slider-runnable-track{height:9px;border-radius:99px;background:linear-gradient(to right,#18764e var(--ccw-slide-progress,0%),#cbd9d0 var(--ccw-slide-progress,0%))}
      .ccw-slide-range::-moz-range-track{height:9px;border-radius:99px;background:#cbd9d0}
      .ccw-slide-range::-moz-range-progress{height:9px;border-radius:99px;background:#18764e}
      .ccw-slide-range::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:30px;height:30px;margin-top:-10px;border:4px solid #fff;border-radius:50%;background:#18764e;box-shadow:0 2px 8px rgba(12,50,32,.28)}
      .ccw-slide-range::-moz-range-thumb{width:22px;height:22px;border:4px solid #fff;border-radius:50%;background:#18764e;box-shadow:0 2px 8px rgba(12,50,32,.28)}
      .ccw-slide-range:focus-visible{outline:2px solid #18764e;outline-offset:5px;border-radius:20px}
      @media(max-width:760px){
        body{background-size:100% auto;background-position:center top;background-attachment:scroll;background-color:#10251d}
        .ccw-slide-card{padding:12px!important}
      }
      @media(min-width:761px){
        body{background-size:contain;background-position:center top;background-attachment:fixed;background-color:#10251d}
      }
    `;
    document.head.appendChild(style);
  }
  // Decoración navideña temporal: en los laterales desde el 27/11/2026 hasta el 31/12/2026.
  // En pantallas pequeñas se conserva una franja superior para no cubrir el contenido.
  const panamaDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Panama", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const mostrarNavidad = panamaDate >= "2026-11-27" && panamaDate <= "2026-12-31";
  document.getElementById("ccw-xmas-style")?.remove();
  document.getElementById("ccw-xmas-decor")?.remove();
  if (window.ccwXmasObserver) {
    window.ccwXmasObserver.disconnect();
    window.ccwXmasObserver = null;
  }
  if (mostrarNavidad) {
    const holidayStyle = document.createElement("style");
    holidayStyle.id = "ccw-xmas-style";
    holidayStyle.textContent = `
      #ccw-xmas-decor{position:fixed;z-index:99999;inset:0;pointer-events:none;display:flex;justify-content:space-between;align-items:stretch}
      .ccw-xmas-rail{width:clamp(54px,7.5vw,132px);min-width:54px;display:flex;flex-direction:column;align-items:center;justify-content:space-evenly;gap:14px;padding:16px 5px;background:linear-gradient(180deg,rgba(10,55,35,.92),rgba(23,91,55,.88),rgba(10,55,35,.92));border-color:rgba(215,181,109,.85);border-style:solid;border-width:0 1px;box-shadow:0 0 18px rgba(0,0,0,.2);color:#ffe5a0;text-shadow:0 1px 5px #000}
      .ccw-xmas-rail .ccw-xmas-message{writing-mode:vertical-rl;text-orientation:upright;font-size:clamp(13px,1.5vw,20px);font-weight:900;letter-spacing:2px;color:#ffe6a1;text-shadow:0 0 10px rgba(255,220,130,.45);white-space:nowrap}
      .ccw-xmas-rail .ccw-xmas-icon{font-size:clamp(19px,2.4vw,30px);filter:drop-shadow(0 2px 3px rgba(0,0,0,.45));animation:ccwXmasGlow 2s ease-in-out infinite alternate}
      @keyframes ccwXmasGlow{from{opacity:.65}to{opacity:1;filter:drop-shadow(0 0 8px #ffe39a)}}
      @media(max-width:1100px){
        #ccw-xmas-decor{inset:0 0 auto 0;bottom:auto;justify-content:center;align-items:center}
        .ccw-xmas-rail{width:100%;min-width:0;min-height:52px;height:auto;flex-direction:row;justify-content:center;gap:clamp(8px,3vw,24px);padding:7px 10px;border-width:0 0 2px}
        .ccw-xmas-rail .ccw-xmas-message{writing-mode:horizontal-tb;font-size:clamp(12px,2.5vw,17px);letter-spacing:1px}
        .ccw-xmas-rail .ccw-xmas-icon{font-size:20px}
        .ccw-xmas-rail.right{display:none}
      }
      @media(prefers-reduced-motion:reduce){.ccw-xmas-rail .ccw-xmas-icon{animation:none}}
    `;
    document.head.appendChild(holidayStyle);
    const ponerDecoracion = () => {
      if (!document.body || document.getElementById("ccw-xmas-decor")) return;
      const decor = document.createElement("div");
      decor.id = "ccw-xmas-decor";
      decor.setAttribute("aria-hidden", "true");
      decor.innerHTML = '<div class="ccw-xmas-rail left"><span class="ccw-xmas-icon">🎄</span><span class="ccw-xmas-message">✨ FELICES FIESTAS ✨</span><span class="ccw-xmas-icon">🎁</span><span class="ccw-xmas-icon">❄️</span><span class="ccw-xmas-icon">⭐</span></div><div class="ccw-xmas-rail right"><span class="ccw-xmas-icon">⭐</span><span class="ccw-xmas-message">🎁 FELICES FIESTAS 🎄</span><span class="ccw-xmas-icon">❄️</span><span class="ccw-xmas-icon">✨</span></div>';
      document.body.appendChild(decor);
    };
    ponerDecoracion();
    window.ccwXmasObserver = new MutationObserver(ponerDecoracion);
    window.ccwXmasObserver.observe(document.body, { childList: true });
  }
}

function cabecera(subtitulo) {
  return `
    <header style="
      background:#10251d;
      color:white;
      padding:18px 12px;
      text-align:center;
      width:100%;
      overflow:hidden;
    ">
      <img
        src="./logo.png?v=2"
        alt="Logo de EL CAIMAN CAR WASH"
        width="1200"
        height="800"
        style="
          display:block;
          width:min(85%,260px);
          height:auto;
          max-height:210px;
          object-fit:contain;
          margin:0 auto 12px;
          border:0;
          border-radius:10px;
        "
      >
      <h1 style="
        margin:0 0 8px;
        font-size:clamp(20px,4vw,28px);
        line-height:1.2;
        overflow-wrap:anywhere;
      ">EL CAIMAN CAR WASH</h1>
      <p style="margin:0;line-height:1.4">${subtitulo}</p>
    </header>`;
}

function boton(text, id) {
  return `<button id="${id}" type="button"
    style="padding:14px;background:#18764e;color:white;border:0;border-radius:8px;font-size:16px;cursor:pointer">${text}</button>`;
}

function mostrarInicio(mensaje = "") {
  estiloBase();
  document.body.innerHTML = `
    ${cabecera("Lavado profesional · Reservas y atención")}
    <main style="max-width:520px;margin:32px auto;padding:20px;display:grid;gap:16px">
      <h2 style="text-align:center;color:#fff;text-shadow:0 2px 8px rgba(0,0,0,.85);user-select:none;-webkit-user-select:none">Bienvenido</h2>
      <p style="text-align:center;color:#fff;text-shadow:0 2px 7px rgba(0,0,0,.9);user-select:none;-webkit-user-select:none">Selecciona cómo deseas ingresar.</p>
      ${boton("Soy cliente · Reservar lavado", "ccw-cliente")}
      ${boton("Administración", "ccw-admin")}
      ${boton("Acceso del lavador", "ccw-lavador")}
      ${boton("🎁 Certificado de regalo", "ccw-gift")}
      <p id="ccw-home-message" role="status">${escaparHTML(mensaje)}</p>
    </main>`;

  document.getElementById("ccw-cliente").onclick = () => mostrarCliente();
  document.getElementById("ccw-admin").onclick = async () => {
    try {
      const session = await obtenerSesionAdmin();
      if (session) mostrarPanelAdmin(session.perfil);
      else mostrarLoginAdmin();
    } catch {
      cerrarSesion();
      mostrarLoginAdmin();
    }
  };
  document.getElementById("ccw-lavador").onclick = () => mostrarLoginLavador();
  document.getElementById("ccw-gift").onclick = () => mostrarCompraCertificado();
}

async function cargarCatalogoPublico() {
  const response = await fetch(`${SUPABASE_URL}/functions/v1/gestionar-reservas`, {
    method: "POST",
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "catalogo" })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok !== true) {
    throw new Error(data.error || `No se pudo cargar el catálogo (HTTP ${response.status}).`);
  }
  return Array.isArray(data.catalogo) ? data.catalogo : [];
}

function formatoPrecio(precio) {
  return new Intl.NumberFormat("es-PA", {
    style: "currency", currency: "USD", maximumFractionDigits: 2
  }).format(precio);
}

// Presentación de horas en formato de 12 horas y zona horaria de Panamá.
// Los valores originales (24 horas) se conservan para Supabase y los controles de edición.
function formatearHoraPanama(value) {
  if (value === null || value === undefined || value === "") return "—";
  const raw = String(value).trim();

  // Si el servidor entrega una fecha/hora con zona explícita, convertirla a Panamá.
  const tieneFecha = /[T ]\d{1,2}:\d{2}/.test(raw);
  const tieneZona = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  if (tieneFecha && tieneZona) {
    const date = new Date(raw);
    if (!Number.isNaN(date.getTime())) {
      return new Intl.DateTimeFormat("es-PA", {
        timeZone: "America/Panama",
        hour: "numeric",
        minute: "2-digit",
        hour12: true
      }).format(date);
    }
  }

  // Las horas SQL sin fecha/zona se interpretan como hora local de Panamá.
  const match = raw.match(/(?:T|\s)?(\d{1,2}):(\d{2})/);
  if (!match) return raw;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return raw;
  const suffix = hour < 12 ? "a. m." : "p. m.";
  const hour12 = hour % 12 || 12;
  return `${hour12}:${String(minute).padStart(2, "0")} ${suffix}`;
}

function mostrarTarifasServicio(servicio) {
  const tarifas = Array.isArray(servicio.tarifas) ? servicio.tarifas : [];
  const confirmadas = tarifas.filter(t =>
    t.reservable === true && Number.isFinite(Number(t.precio))
  );
  const lista = confirmadas.length
    ? `<ul style="padding-left:20px;margin:10px 0">${confirmadas.map(t => {
        const variante = t.variante && t.variante !== "estandar" ? `${t.variante} · ` : "";
        const vehiculo = t.tipo_vehiculo && !["no_aplica", "no_definido"].includes(t.tipo_vehiculo)
          ? `${t.tipo_vehiculo.toUpperCase()} · ` : "";
        return `<li>${escaparHTML(variante + vehiculo)}${escaparHTML(formatoPrecio(Number(t.precio)))}</li>`;
      }).join("")}</ul>`
    : `<p style="margin:10px 0"><strong>Consultar a la Administradora</strong></p>`;
  const pendientes = tarifas.some(t => t.reservable !== true);
  const aviso = pendientes && confirmadas.length
    ? `<p style="color:#805500;font-size:14px">Otras variantes: consultar a la Administradora.</p>`
    : "";
  return `${lista}${aviso}`;
}

async function mostrarCliente(clienteRegistrado = null) {
  estiloBase();
  document.body.innerHTML = `
    ${cabecera("Agendar una cita")}
    <main style="max-width:760px;margin:24px auto;padding:16px;display:grid;gap:14px">
      <section style="background:white;border:1px solid #d7e1da;border-radius:12px;padding:20px;display:grid;gap:12px">
        <h2 style="margin:0">Reserva tu lavado</h2>
        <p style="margin:0;color:#52655a">Selecciona una tarifa confirmada y solicita el horario. La cita solo queda confirmada si el sistema encuentra disponibilidad.</p>
        <form id="ccw-booking-form" style="display:grid;gap:12px">
          <section aria-labelledby="ccw-catalog-title" style="display:grid;gap:10px">
            <h3 id="ccw-catalog-title" style="margin:4px 0">Catálogo de servicios</h3>
            <label>1. Categoría del servicio
              <select id="ccw-service-category" required style="display:block;width:100%;padding:12px;margin-top:5px">
                <option value="">Selecciona una categoría</option>
                <option value="colchones">Lavado de colchones</option>
                <option value="autos">Limpieza de autos</option>
                <option value="muebles">Limpieza de muebles</option>
                <option value="motor">Lavado de motor</option>
                <option value="interior">Limpieza de interior</option>
                <option value="lluvia">Tratamiento de lluvia ácida</option>
              </select>
            </label>
            <label id="ccw-car-type-wrap" hidden>2. Tipo de vehículo
              <select id="ccw-car-type" style="display:block;width:100%;padding:12px;margin-top:5px">
                <option value="">Selecciona el tipo de vehículo</option>
                <option value="sedan">Sedán</option>
                <option value="suv">SUV</option>
                <option value="4x4">4x4</option>
                <option value="pickup">Pickup</option>
                <option value="busito">Busito</option>
              </select>
            </label>
            <label>Servicio
              <select id="ccw-service-option" required style="display:block;width:100%;padding:12px;margin-top:5px" disabled>
                <option value="">Selecciona primero la categoría</option>
              </select>
            </label>
            <label>3. Tamaño / tipo de lavado / tarifa
              <select id="ccw-booking-tariff" required style="display:block;width:100%;padding:12px;margin-top:5px" disabled>
                <option value="">Selecciona un servicio primero</option>
              </select>
            </label>
            <p id="ccw-booking-price" style="margin:0;font-weight:bold"></p>
            <p id="ccw-service-help" style="margin:0;color:#52655a" role="status">Elige una categoría para ver sus opciones.</p>
          </section>
          <div id="ccw-vehicle-fields" style="display:grid;gap:12px">
            <label id="ccw-car-plate-wrap">Placa (obligatoria)
              <input id="ccw-car-plate" name="license_plate" maxlength="30" autocomplete="off"
                style="display:block;width:100%;padding:12px;margin-top:5px"
                placeholder="Ej.: ABC123">
            </label>
          </div>
          <label>Fecha solicitada<input id="ccw-booking-date" type="date" required style="display:block;width:100%;padding:12px;margin-top:5px"></label>
          <label>Hora disponible<select id="ccw-booking-time" required style="display:block;width:100%;padding:12px;margin-top:5px"><option value="">Selecciona primero servicio y fecha</option></select></label>
          <p id="ccw-availability-message" class="notice" role="status" aria-live="polite">Selecciona un servicio y una fecha para consultar los cupos reales.</p>
          <label>Notas (opcional)<textarea id="ccw-booking-notes" maxlength="500" rows="3" style="display:block;width:100%;padding:12px;margin-top:5px"></textarea></label>
          <p class="notice">Los horarios se calculan según la jornada publicada, los lavadores disponibles, la duración del servicio y las reservas existentes. La disponibilidad puede cambiar hasta que se confirme la reserva.</p>
          <fieldset id="ccw-customer-details" style="display:grid;border:1px solid #d7e1da;border-radius:10px;padding:14px;gap:12px">
            <legend style="font-weight:700;padding:0 6px">Tus datos para confirmar la reserva</legend>
          <label>Nombre completo<input id="ccw-customer-name" name="customer_name" required minlength="2" maxlength="120" autocomplete="name" style="display:block;width:100%;padding:12px;margin-top:5px"></label>
          <label>Teléfono<input id="ccw-customer-phone" name="customer_phone" required minlength="7" maxlength="30" autocomplete="tel" style="display:block;width:100%;padding:12px;margin-top:5px"></label>
          
<label>Correo electrónico (obligatorio)
  <input
    id="ccw-customer-email"
    name="customer_email"
    type="email"
    required
    maxlength="254"
    autocomplete="email"
    style="display:block;width:100%;padding:12px;margin-top:5px"
  >
</label>
          <label>Número de casa y dirección exacta (obligatorio)
            <input id="ccw-customer-address" name="customer_address" required minlength="2" maxlength="250" autocomplete="street-address"
              style="display:block;width:100%;padding:12px;margin-top:5px"
              placeholder="Ej.: Casa 12, calle principal, portón negro, junto a…">
          </label>
<label for="ccw-payment-method" style="display:block;font-weight:600">
  Método de pago (obligatorio)
  <select
    id="ccw-payment-method"
    name="payment_method"
    required
    style="display:block;width:100%;padding:12px;margin-top:5px"
  >
    <option value="">Selecciona un método de pago</option>
    <option value="yappy">Yappy</option>
    <option value="ach">ACH</option>
    <option value="efectivo">Efectivo</option>
  </select>
</label>
          </fieldset>


          <button id="ccw-submit-booking" class="button" type="submit" style="margin-top:0">Solicitar cita</button>
          <p id="ccw-booking-message" role="status" aria-live="polite"></p>
        </form>
        <div id="ccw-booking-success" hidden style="background:#edf5ef;border-radius:10px;padding:16px"></div>
        <button class="button secondary" id="ccw-client-back" type="button">Volver al inicio</button>
      </section>
    </main>`;

  const backButton = document.getElementById("ccw-client-back");
  backButton.textContent = clienteRegistrado ? "Volver a la agenda de clientes" : "Volver al inicio";
  backButton.onclick = async () => {
    if (!clienteRegistrado) { mostrarInicio(); return; }
    try {
      const session = await obtenerSesionAdmin();
      if (!session) { mostrarLoginAdmin(); return; }
      mostrarPanelAdmin(session.perfil);
      // El selector está dentro del ámbito de mostrarPanelAdmin; activar su botón
      // evita llamar una función local desde fuera y conserva la sesión vigente.
      const agendaButton = document.querySelector('[data-admin-section="clientes"]');
      if (agendaButton) agendaButton.click();
    } catch (error) {
      // No borrar credenciales ante un fallo transitorio de red o de renderizado.
      const token = sessionStorage.getItem("ccw_access_token");
      if (token) {
        const cachedProfile = window.ccwAdminProfileCache;
        if (cachedProfile) {
          mostrarPanelAdmin(cachedProfile);
          document.querySelector('[data-admin-section="clientes"]')?.click();
          return;
        }
      }
      const message = document.getElementById("ccw-booking-message");
      if (message) message.textContent = "No se pudo recuperar la agenda. Tu sesión se conserva; intenta nuevamente.";
    }
  };

  const form = document.getElementById("ccw-booking-form");
  const tariffSelect = document.getElementById("ccw-booking-tariff");
  const priceLabel = document.getElementById("ccw-booking-price");
  const dateInput = document.getElementById("ccw-booking-date");
  const timeSelect = document.getElementById("ccw-booking-time");
  const availabilityMessage = document.getElementById("ccw-availability-message");
  const customerDetails = document.getElementById("ccw-customer-details");
  const message = document.getElementById("ccw-booking-message");
  const submit = document.getElementById("ccw-submit-booking");
  let availabilityRequestId = 0;
  submit.disabled = true;
  const success = document.getElementById("ccw-booking-success");
  const validVehicleTypes = new Set(["sedan", "suv", "4x4", "busito", "pickup"]);
  const vehicleTypeSelect = document.getElementById("ccw-car-type");
  const categorySelect = document.getElementById("ccw-service-category");
  const serviceSelect = document.getElementById("ccw-service-option");
  const vehicleTypeWrap = document.getElementById("ccw-car-type-wrap");
  const plateWrap = document.getElementById("ccw-car-plate-wrap");
  const plateInput = document.getElementById("ccw-car-plate");
  const serviceHelp = document.getElementById("ccw-service-help");

  // Reserva iniciada desde la agenda privada: completar datos sin exponerlos en la URL.
  if (clienteRegistrado) {
    document.getElementById("ccw-customer-name").value = clienteRegistrado.full_name || "";
    document.getElementById("ccw-customer-phone").value = clienteRegistrado.phone || "";
    document.getElementById("ccw-customer-email").value = clienteRegistrado.email || "";
    document.getElementById("ccw-customer-address").value = clienteRegistrado.address || "";
    const vehicles = Array.isArray(clienteRegistrado.customer_vehicles) ? clienteRegistrado.customer_vehicles : [];
    if (vehicles.length) {
      const vehiclePicker = document.createElement("label");
      vehiclePicker.id = "ccw-customer-vehicle-picker";
      vehiclePicker.style.cssText = "display:grid;gap:6px;padding:12px;background:#edf5ef;border:1px solid #d7e1da;border-radius:9px";
      vehiclePicker.innerHTML = '<strong>Vehículo del cliente</strong><select id="ccw-customer-vehicle-choice" style="width:100%;padding:12px;border:1px solid #cbd9d0;border-radius:8px;background:white"></select>';
      document.getElementById("ccw-vehicle-fields").prepend(vehiclePicker);
      const picker = vehiclePicker.querySelector("select");
      vehicles.forEach((vehicle, index) => {
        const label = [vehicle.license_plate, String(vehicle.vehicle_type || "").toUpperCase()].filter(Boolean).join(" · ");
        picker.add(new Option(label || `Vehículo ${index + 1}`, String(index)));
      });
      const applyVehicle = () => {
        const vehicle = vehicles[Number(picker.value)] || vehicles[0];
        if (!vehicle) return;
        const type = String(vehicle.vehicle_type || "").toLowerCase();
        vehicleTypeSelect.value = type === "pick_up" ? "pickup" : type;
        plateInput.value = vehicle.license_plate || "";
        if (categorySelect.value && esCategoriaDeVehiculo(categorySelect.value)) actualizarServiciosPorCategoria();
      };
      picker.addEventListener("change", applyVehicle);
      applyVehicle();
    }
    const intro = document.createElement("p");
    intro.className = "notice";
    intro.textContent = `Reserva administrativa para ${clienteRegistrado.full_name || "cliente registrado"}. Verifica los datos y selecciona el servicio, fecha y hora.`;
    form.prepend(intro);
  }
  let reservableTariffs = [];
  let catalogServices = [];
  let allTariffs = [];
  let selectedService = null;
  let selectedCategory = "";

  // Usa fecha local de Panamá para evitar ofrecer fechas pasadas.
  const panamaToday = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Panama", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(new Date());
  dateInput.min = panamaToday;

  function categoriaDeServicio(service) {
    if (/limpieza express/i.test(String(service.name || ""))) {
  return "interior";
}
    const text = `${service.name || ""} ${service.description || service.descripcion || ""} ${service.category || ""}`
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (/colchon/.test(text)) return "colchones";
    if (/mueble|sillon|sofa|tapizad/.test(text)) return "muebles";
    if (/motor/.test(text)) return "motor";
    if (/lluvia acida|lluvia/.test(text)) return "lluvia";
    const serviceName = String(service.name || "")
      .normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase();
    if (/interior|limpieza express/.test(serviceName)) return "interior";
    if (/auto|vehiculo|car wash|lavado de autos|limpieza de autos/.test(text)) return "autos";
    // El campo category de Supabase puede clasificar servicios de autos con nombres propios.
    const cat = String(service.category || "")
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLowerCase();

if (/auto|vehiculo|car/.test(cat)) return "autos";
if (cat === "vehiculos") return "autos";
    return "";
  }

  function esCategoriaDeVehiculo(category) {
    return ["autos", "motor", "interior", "lluvia"].includes(category);
  }

  function actualizarPrecio() {
    const selected = tariffSelect.value === "" ? null : allTariffs[Number(tariffSelect.value)];
    priceLabel.textContent = selected
      ? `Precio del catálogo: ${formatoPrecio(Number(selected.price))} · ${selected.serviceName}${selected.variant && selected.variant !== "estandar" ? ` · ${selected.variant}` : ""}`
      : "";
  }

  function limpiarSelect(select, placeholder) {
    select.innerHTML = "";
    select.add(new Option(placeholder, ""));
  }

  function actualizarVisibilidadVehiculo() {
    const vehicleCategory = esCategoriaDeVehiculo(categorySelect.value);
    vehicleTypeWrap.hidden = !vehicleCategory;
    plateWrap.hidden = !vehicleCategory;
    vehicleTypeSelect.required = vehicleCategory;
    plateInput.required = vehicleCategory;
    if (!vehicleCategory) {
      vehicleTypeSelect.value = "";
      plateInput.value = "";
    }
  }

  function actualizarServiciosPorCategoria() {
    availabilityRequestId++;
    selectedCategory = categorySelect.value;
    selectedService = null;
    limpiarSelect(serviceSelect, selectedCategory ? "Selecciona un servicio" : "Selecciona primero la categoría");
    limpiarSelect(tariffSelect, "Selecciona un servicio primero");
    serviceSelect.disabled = !selectedCategory;
    tariffSelect.disabled = true;
    priceLabel.textContent = "";
    actualizarVisibilidadVehiculo();
    timeSelect.innerHTML = "";
    timeSelect.add(new Option("Selecciona servicio y fecha", ""));
    timeSelect.disabled = true;
    mostrarDatosCliente(false);
    if (availabilityMessage) availabilityMessage.textContent = "Selecciona una tarifa y una fecha para consultar los cupos reales.";

    if (!selectedCategory) {
      serviceHelp.textContent = "Elige una categoría para ver sus opciones.";
      return;
    }

    const vehicleCategory = esCategoriaDeVehiculo(selectedCategory);
    if (vehicleCategory && !vehicleTypeSelect.value) {
      serviceHelp.textContent = "Selecciona el tipo de vehículo para mostrar las tarifas compatibles.";
    } else {
      serviceHelp.textContent = "";
    }

    // Catálogo público aprobado: no mostrar combos, POLISH ni servicios sin tarifas confirmadas.
    // No se borran registros históricos; el bloqueo se aplica en la web y en el catálogo de la función.
        let matchingServices = catalogServices.filter(s => {
      if (categoriaDeServicio(s) !== selectedCategory) return false;
      const text = `${s.name || ""} ${s.description || s.descripcion || ""}`
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      if (/combo\s*#?\s*\d+|polish|pulimento|encerado/.test(text)) return false;
      const tariffs = Array.isArray(s.tarifas) ? s.tarifas : [];
return tariffs.some(t => {
  const status = String(
    t.estado_precio || t.price_status || ""
  ).toLowerCase();

  const confirmed =
    status === "confirmado" || status === "confirmed";

  const hasValidPrice =
    t.precio !== null &&
    t.precio !== undefined &&
    Number.isFinite(Number(t.precio)) &&
    Number(t.precio) >= 0;

  return hasValidPrice && (t.reservable === true || confirmed);
});
    });
console.log("SERVICIOS MOSTRADOS:", selectedCategory, matchingServices.map(s => s.name));
    matchingServices.forEach(service => {
      const description = String(service.description || service.descripcion || "").trim();
      const label = service.name;
      serviceSelect.add(new Option(label, service.id));
    });

    if (!matchingServices.length) {
      serviceSelect.add(new Option("Opciones pendientes de configurar", ""));
      serviceSelect.disabled = true;
      serviceHelp.textContent = "Esta categoría aparece en las instrucciones de Excel, pero todavía no se encuentra vinculada a un servicio activo del catálogo de Supabase. No hemos inventado precios.";
    }
  }

  function actualizarTarifasServicio() {
    availabilityRequestId++;
    selectedService = catalogServices.find(s => String(s.id) === serviceSelect.value) || null;
    limpiarSelect(tariffSelect, selectedService ? "Selecciona tamaño o tarifa" : "Selecciona un servicio primero");
    tariffSelect.disabled = !selectedService;
    priceLabel.textContent = "";
    timeSelect.innerHTML = "";
    timeSelect.add(new Option("Selecciona una tarifa y fecha", ""));
    timeSelect.disabled = true;
    mostrarDatosCliente(false);
    if (availabilityMessage) availabilityMessage.textContent = "Selecciona una tarifa y una fecha para consultar los cupos reales.";
    if (!selectedService) return;

    const vehicleCategory = esCategoriaDeVehiculo(selectedCategory);
    const vehicleType = vehicleTypeSelect.value;
    const excelExpectedPrice = (category, vehicle) => {
      const vehicleKey = String(vehicle || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      const prices = {
        motor: { sedan: 15, suv: 18, "4x4": 20, pick_up: 20, pickup: 20 },
        interior: { sedan: 60, suv: 70, "4x4": 90, pick_up: 80, pickup: 80 },
        lluvia: { sedan: 15, suv: 15, "4x4": 15, pick_up: 15, pickup: 15, busito: 15, camioneta: 15 }
      };
      return prices[category]?.[vehicleKey];
    };
    const rawTariffs = (selectedService.tarifas || []).filter(t => {
      const valid = t.reservable === true && t.precio !== null &&
        Number.isFinite(Number(t.precio)) && Number(t.precio) >= 0;
      if (!valid) return false;
      // Validar los precios históricos de interior sin bloquear Limpieza Express.
const nombreServicio = String(selectedService.name || "")
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLowerCase();

const validarPrecioExcel =
  ["motor", "lluvia"].includes(selectedCategory) ||
  (
    selectedCategory === "interior" &&
    nombreServicio === "lavado de interior"
  );

if (validarPrecioExcel) {
  const expected = excelExpectedPrice(
    selectedCategory,
    t.tipo_vehiculo || vehicleTypeSelect.value
  );

  return expected !== undefined && Number(t.precio) === expected;
}

return true;
    });
    allTariffs = [];

    const matching = rawTariffs.filter(t => {
      if (vehicleCategory) {
        const catalogVehicleType = String(t.tipo_vehiculo || "").toLowerCase();
        const canonicalCatalogType = catalogVehicleType === "pick_up" ? "pickup" : catalogVehicleType;
        return vehicleType && canonicalCatalogType === vehicleType;
      }
      return !validVehicleTypes.has(t.tipo_vehiculo);
    });

    matching.forEach(t => {
      const index = allTariffs.push({
        serviceId: selectedService.id,
        serviceName: selectedService.name,
        variant: t.variante || "estandar",
        vehicleType: (String(t.tipo_vehiculo || "").toLowerCase() === "pick_up" ? "pickup" : String(t.tipo_vehiculo || "").toLowerCase()),
        price: Number(t.precio),
        isVehicle: vehicleCategory
      }) - 1;
      const vehicleLabel = vehicleCategory ? ` · ${vehicleType.toUpperCase()}` : "";
      const variantLabel = t.variante && t.variante !== "estandar" ? `${t.variante}` : selectedService.name;
      tariffSelect.add(new Option(`${variantLabel}${vehicleLabel} · ${formatoPrecio(Number(t.precio))}`, String(index)));
    });

    if (!matching.length) {
      serviceHelp.textContent = ["motor", "interior", "lluvia"].includes(selectedCategory)
        ? "La tarifa de Supabase todavía no coincide con el Excel o no está confirmada. No mostraremos un precio incorrecto; debe ajustarse el catálogo antes de reservar."
        : vehicleCategory
          ? "No hay tarifa confirmada para este servicio y tipo de vehículo. Consulta a la Administradora."
          : "No hay tarifa reservable confirmada para esta opción en Supabase. Consulta a la Administradora.";
      tariffSelect.add(new Option("Consultar a la Administradora", ""));
      tariffSelect.disabled = true;
      return;
    }

    if (!vehicleCategory) {
      serviceHelp.textContent = "Esta opción no requiere placa ni datos de vehículo. Importante: el sistema de reservas todavía necesita una adaptación en Supabase para confirmar estos servicios; puedes revisar la tarifa, pero no enviar la reserva en línea todavía.";
      return;
    }
    serviceHelp.textContent = "Selecciona la tarifa confirmada para continuar.";
  }

  function mostrarDatosCliente(visible) {
    // Los datos del cliente permanecen visibles en todo momento.
    // Solo se habilita el envío cuando se ha seleccionado un horario disponible.
    customerDetails.hidden = false;
    customerDetails.style.display = "grid";
    customerDetails.disabled = false;
    submit.disabled = !visible;
  }

  async function actualizarHoras() {
    const requestId = ++availabilityRequestId;
    const date = dateInput.value;
    const selectedTariff = tariffSelect.value === "" ? null : allTariffs[Number(tariffSelect.value)];
    timeSelect.innerHTML = "";
    timeSelect.add(new Option("Consultando disponibilidad…", ""));
    timeSelect.disabled = true;
    mostrarDatosCliente(false);
    if (!date || !selectedTariff) {
      timeSelect.innerHTML = "";
      timeSelect.add(new Option("Selecciona servicio y fecha", ""));
      if (availabilityMessage) availabilityMessage.textContent = "Selecciona una tarifa y una fecha para consultar los cupos reales.";
      return;
    }
    if (!selectedTariff.isVehicle) {
      timeSelect.innerHTML = "";
      timeSelect.add(new Option("Servicio no reservable en línea", ""));
      if (availabilityMessage) availabilityMessage.textContent = "Este servicio todavía requiere confirmación de la Administradora y no tiene reserva en línea.";
      return;
    }
    if (date < panamaToday) {
      timeSelect.innerHTML = "";
      timeSelect.add(new Option("Selecciona una fecha válida", ""));
      if (availabilityMessage) availabilityMessage.textContent = "No puedes reservar una fecha pasada.";
      return;
    }
    if (availabilityMessage) availabilityMessage.textContent = "Consultando jornada publicada, lavadores disponibles y reservas existentes…";
    try {
      const response = await fetch(`${SUPABASE_URL}/functions/v1/gestionar-reservas`, {
        method: "POST",
        headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "disponibilidad",
          appointment_date: date,
          service_id: selectedTariff.serviceId,
          vehicle_type: selectedTariff.vehicleType
        })
      });
      const data = await response.json().catch(() => ({}));
      if (requestId !== availabilityRequestId) return;
      if (!response.ok || data.ok !== true) throw new Error(data.error || "No se pudo consultar la disponibilidad real.");
      timeSelect.innerHTML = "";
      timeSelect.add(new Option("Selecciona un horario disponible", ""));
      const slots = Array.isArray(data.slots) ? data.slots : [];
      slots.forEach(slot => {
        const label = slot.capacity > 1 ? `${formatearHoraPanama(slot.time)} · ${slot.capacity} cupos` : `${formatearHoraPanama(slot.time)} · ${slot.capacity} cupo`;
        timeSelect.add(new Option(label, slot.time));
      });
      timeSelect.disabled = slots.length === 0;
      if (availabilityMessage) {
        availabilityMessage.textContent = slots.length
          ? `Disponibilidad consultada para ${date}. Se muestran solo horas con capacidad real para este servicio (${data.duration_minutes || 90} minutos). La reserva se vuelve a validar al enviarla.`
          : (data.message || "No hay cupos disponibles para este servicio en esa fecha. Prueba otra fecha.");
      }
    } catch (error) {
      if (requestId !== availabilityRequestId) return;
      timeSelect.innerHTML = "";
      timeSelect.add(new Option("Disponibilidad no disponible", ""));
      timeSelect.disabled = true;
      if (availabilityMessage) availabilityMessage.textContent = error.message || "No se pudo consultar la disponibilidad.";
    }
  }

  timeSelect.addEventListener("change", () => {
    const validSelection = Boolean(timeSelect.value) && !timeSelect.disabled;
    mostrarDatosCliente(validSelection);
    if (availabilityMessage && validSelection) availabilityMessage.textContent += " Completa tus datos para continuar.";
  });
  dateInput.addEventListener("change", actualizarHoras);
  tariffSelect.addEventListener("change", () => { actualizarPrecio(); actualizarHoras(); });
  categorySelect.addEventListener("change", actualizarServiciosPorCategoria);
  serviceSelect.addEventListener("change", actualizarTarifasServicio);
  vehicleTypeSelect.addEventListener("change", () => {
    if (selectedCategory && esCategoriaDeVehiculo(selectedCategory)) {
      actualizarServiciosPorCategoria();
    }
  });

  try {
    message.textContent = "Cargando servicios y tarifas…";
    catalogServices = await cargarCatalogoPublico();
    console.log(
  "CATÁLOGO RECIBIDO:",
  catalogServices.map(s => ({
    nombre: s.name,
    categoria: s.category,
    tarifas: s.tarifas?.length
  }))
);
    // Guardamos las tarifas confirmadas en un índice estable para las opciones desplegables.
    allTariffs = [];
    message.textContent = catalogServices.length
      ? "Selecciona la categoría y después el servicio y la tarifa."
      : "No hay servicios activos disponibles. Consulta a la Administradora.";
    actualizarVisibilidadVehiculo();
    actualizarHoras();
  } catch (error) {
    message.textContent = error.message || "No se pudo cargar el catálogo.";
    submit.disabled = true;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    success.hidden = true;
    message.textContent = "Enviando solicitud y comprobando disponibilidad…";
    submit.disabled = true;
    try {
      const tariff = tariffSelect.value === "" ? null : allTariffs[Number(tariffSelect.value)];
      if (!tariff) throw new Error("Selecciona un servicio y una tarifa confirmada.");  
const customerEmail = document.getElementById("ccw-customer-email").value.trim();      
const paymentMethod = document
  .getElementById("ccw-payment-method")
  .value
  .trim()
  .toLowerCase();
if (!["yappy", "ach", "efectivo"].includes(paymentMethod)) {
  throw new Error("Selecciona un método de pago válido.");
}
if (!customerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
  throw new Error("Introduce un correo electrónico válido.");
}
      if (!tariff.isVehicle) throw new Error("Este servicio no se puede reservar en línea todavía. Consulta a la Administradora para confirmar la cita.");
      if (!vehicleTypeSelect.value) throw new Error("Selecciona el tipo de vehículo.");
      if (!plateInput.value.trim()) throw new Error("La placa es obligatoria.");
      if (!dateInput.value || !timeSelect.value) throw new Error("Selecciona fecha y hora.");

      const booking = {
        customer_name: document.getElementById("ccw-customer-name").value.trim(),
        customer_phone: document.getElementById("ccw-customer-phone").value.trim(),
        customer_email: customerEmail,
        payment_method: paymentMethod,
        customer_address: document.getElementById("ccw-customer-address").value.trim(),
        appointment_date: dateInput.value,
        requested_start_time: timeSelect.value,
        customer_notes: document.getElementById("ccw-booking-notes").value.trim() || null,
        vehicles: [{
          service_id: tariff.serviceId,
          variant: tariff.variant,
          vehicle_type: tariff.vehicleType,
          // Se conservan las claves antiguas como null por compatibilidad con el backend.
          make: null,
          model: null,
          color: null,
          license_plate: plateInput.value.trim(),
          customer_notes: null
        }]
      };

      const response = await fetch(`${SUPABASE_URL}/functions/v1/gestionar-reservas`, {
        method: "POST",
        headers: {
          apikey: SUPABASE_PUBLISHABLE_KEY,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ action: "crear_reserva", reserva: booking })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok !== true) {
        throw new Error(data.error || "No se pudo confirmar la cita. Prueba otra hora o fecha.");
      }

      // Nunca mostrar ni guardar lookup_secret en la página.
      form.hidden = true;
      success.hidden = false;
      success.innerHTML = `
        <h3 style="margin-top:0">¡Solicitud confirmada!</h3>
        <p>Tu código de reserva es:</p>
        <p style="font-size:24px;font-weight:bold;letter-spacing:1px">${escaparHTML(data.booking_code || "")}</p>
        <p>Fecha: ${escaparHTML(data.appointment_date || booking.appointment_date)}</p>
        <p>Hora solicitada: ${escaparHTML(formatearHoraPanama(booking.requested_start_time))}</p>
        <p>Servicio: ${escaparHTML(tariff.serviceName)}</p>
        <p>Precio confirmado: ${escaparHTML(formatoPrecio(tariff.price))}</p>
        <p>Guarda tu código para futuras consultas.</p>`;
      message.textContent = "";
    } catch (error) {
      message.textContent = error.message || "Ocurrió un error al solicitar la cita.";
    } finally {
      submit.disabled = false;
    }
  });
}

function mostrarLoginAdmin() {
  estiloBase();
  document.body.innerHTML = `
    ${cabecera("Acceso administrativo")}
    <main style="max-width:420px;margin:35px auto;padding:22px">
      <form id="ccw-login" style="display:grid;gap:14px">
        <label for="ccw-email" style="color:#fff;font-weight:700;text-shadow:0 2px 6px rgba(0,0,0,.95)">Correo de administración</label>
        <input id="ccw-email" type="email" autocomplete="username" required style="padding:12px">
        <label for="ccw-password" style="color:#fff;font-weight:700;text-shadow:0 2px 6px rgba(0,0,0,.95)">Contraseña</label>
        <input id="ccw-password" type="password" autocomplete="current-password" required style="padding:12px">
        <button type="submit" style="padding:13px;background:#18764e;color:white;border:0;border-radius:8px">Iniciar sesión</button>
        <p id="ccw-message" role="status"></p>
        <button id="ccw-back" type="button">Volver al inicio</button>
      </form>
    </main>`;

  document.getElementById("ccw-back").onclick = () => mostrarInicio();
  document.getElementById("ccw-login").onsubmit = async event => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    const message = document.getElementById("ccw-message");
    button.disabled = true;
    message.textContent = "Verificando acceso…";
    try {
      const result = await iniciarSesion(
        document.getElementById("ccw-email").value.trim(),
        document.getElementById("ccw-password").value
      );
      mostrarPanelAdmin(result.perfil);
    } catch (error) {
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}

async function cargarReservasAdmin() {
  const token = sessionStorage.getItem("ccw_access_token");
  if (!token) throw new Error("La sesión administrativa venció. Inicia sesión nuevamente.");
  const response = await fetch(`${SUPABASE_URL}/functions/v1/gestionar-reservas`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ action: "listar_reservas" })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok !== true) throw new Error(data.error || "No se pudieron cargar las reservas.");
  return Array.isArray(data.reservas) ? data.reservas : [];
}

let ccwReservasCache = [];
let ccwReservasPagina = 1;

function renderReservasAdmin(reservas) {
  const container = document.getElementById("ccw-reservas-lista");
  if (!container) return;
  if (!reservas.length) {
    container.innerHTML = '<p class="notice">No hay reservas registradas.</p>';
    return;
  }
  const estadoVisible = r => {
    const statuses = (Array.isArray(r.vehicles) ? r.vehicles : [])
      .map(v => String(v.assignment_status || v.status || "").toLowerCase());
    if (statuses.length && statuses.every(s => ["terminada", "terminado", "completada", "completado"].includes(s))) return "terminada";
    if (statuses.some(s => ["en_proceso", "en proceso"].includes(s))) return "en proceso";
    return r.status || "sin estado";
  };
  const metodoPagoVisible = value => ({
    yappy: "Yappy",
    ach: "ACH",
    efectivo: "Efectivo"
  })[String(value || "").trim().toLowerCase()] || "No registrado";
  const estadoPagoVisible = value => ({
    pendiente: "Pendiente",
    confirmado: "Confirmado",
    pagado: "Pagado",
    rechazado: "Rechazado",
    cancelado: "Cancelado",
    reembolsado: "Reembolsado"
  })[String(value || "").trim().toLowerCase()] || (value ? String(value) : "No registrado");
  container.innerHTML = reservas.map(r => {
    const address = r.customer_address || r.house_number || r.address || "No registrado";
    const vehicles = Array.isArray(r.vehicles) ? r.vehicles : [];
    const status = estadoVisible(r);
    const done = status.toLowerCase() === "terminada";
    const paymentMethod = metodoPagoVisible(r.payment_method);
    const paymentStatus = estadoPagoVisible(r.payment_status);
    const paymentAmount = r.payment_amount ?? r.amount;
    return `
      <details style="background:#fff;border:1px solid #d8e2dc;border-radius:8px;padding:0 12px;margin:0 0 8px;overflow-wrap:anywhere;box-shadow:none;font-size:13px;line-height:1.35">
        <summary style="list-style:none;cursor:pointer;padding:10px 0;display:grid;gap:5px">
          <span style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <strong style="font-size:13px;color:#173b2c">${escaparHTML(r.booking_code || "Reserva")}</strong>
            <span style="background:${done ? "#e2f4e8" : "#edf5ef"};color:${done ? "#17633d" : "#24563d"};padding:3px 7px;border-radius:999px;font-size:10px;font-weight:700;white-space:nowrap">${escaparHTML(status)}</span>
          </span>
          <span style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:3px 12px">
            <span><strong>Casa:</strong> ${escaparHTML(address)}</span>
            <span><strong>Hora:</strong> ${escaparHTML(formatearHoraPanama(r.requested_start_time))}</span>
            <span style="grid-column:1/-1"><strong>Cliente:</strong> ${escaparHTML(r.customer_name || "—")}</span>
            <span style="grid-column:1/-1"><strong>Teléfono:</strong> ${escaparHTML(r.customer_phone || "—")}</span>
          </span>
          <span style="font-size:11px;color:#28724f;font-weight:700;padding-top:2px">＋ Ver ficha completa</span>
        </summary>
        <div style="border-top:1px solid #e5ece7;padding:9px 0 11px;display:grid;gap:6px">
          <div><strong>Fecha de la reserva:</strong> ${escaparHTML(r.appointment_date || "—")}</div>
          <div><strong>Dirección completa:</strong> ${escaparHTML(address)}</div>
          <section style="border:1px solid #d8e2dc;background:#f7faf8;border-radius:8px;padding:10px;display:grid;gap:5px;margin:4px 0">
            <strong>Información de pago</strong>
            <div><strong>Método de pago:</strong> ${escaparHTML(paymentMethod)}</div>
            <div><strong>Estado del pago:</strong> ${escaparHTML(paymentStatus)}</div>
            ${paymentAmount != null ? `<div><strong>Importe registrado:</strong> ${escaparHTML(formatoPrecio(Number(paymentAmount)))}</div>` : ""}
            ${String(r.payment_status || "").toLowerCase() === "pendiente" && r.payment_id ? `<button type="button" data-confirm-payment="${escaparHTML(r.payment_id)}" data-payment-booking="${escaparHTML(r.booking_code || "")}" style="margin-top:5px;padding:10px;background:#18764e;color:white;border:0;border-radius:7px;font-weight:700;cursor:pointer">Confirmar recepción del pago</button><p data-payment-message="${escaparHTML(r.payment_id)}" role="status" style="margin:0;font-size:12px"></p>` : ""}
          </section>
          ${vehicles.length ? vehicles.map(v => {
            const assignmentStatus = String(v.assignment_status || "").toLowerCase();
            const serviceDone = ["terminada", "terminado", "completada", "completado"].includes(assignmentStatus);
            const beforeUrl = v.before_photo_url || "";
            const afterUrl = v.after_photo_url || "";
            const photos = `
              <div style="border-top:1px solid #edf1ee;padding-top:8px;margin-top:3px;display:grid;gap:8px">
                <strong>Fotografías del lavado</strong>
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px">
                  <div style="border:1px solid #d8e2dc;border-radius:7px;padding:8px;display:grid;gap:5px">
                    <strong>Antes</strong>
                    ${beforeUrl ? `<a href="${escaparHTML(beforeUrl)}" target="_blank" rel="noopener"><img src="${escaparHTML(beforeUrl)}" alt="Foto antes del lavado" loading="lazy" style="width:100%;max-height:220px;object-fit:contain;border-radius:5px"></a>` : '<span style="color:#65756c">No hay foto guardada.</span>'}
                  </div>
                  <div style="border:1px solid #d8e2dc;border-radius:7px;padding:8px;display:grid;gap:5px">
                    <strong>Después</strong>
                    ${afterUrl ? `<a href="${escaparHTML(afterUrl)}" target="_blank" rel="noopener"><img src="${escaparHTML(afterUrl)}" alt="Foto después del lavado" loading="lazy" style="width:100%;max-height:220px;object-fit:contain;border-radius:5px"></a>` : '<span style="color:#65756c">No hay foto guardada.</span>'}
                  </div>
                </div>
              </div>`;
            return `
            <section style="border-top:1px solid #edf1ee;padding-top:7px;margin-top:2px;display:grid;gap:4px">
              <div><strong>Servicio:</strong> ${escaparHTML(v.service_name || "Servicio")}</div>
              <div><strong>Estado del lavado:</strong> ${escaparHTML(v.assignment_status || "Sin asignación")}</div>
              <div><strong>Horario asignado:</strong> ${escaparHTML(formatearHoraPanama(v.scheduled_start || "Pendiente"))} – ${escaparHTML(formatearHoraPanama(v.scheduled_end || "Pendiente"))}</div>
              ${v.actual_start ? `<div><strong>Inicio real:</strong> ${escaparHTML(formatearHoraPanama(v.actual_start))}</div>` : ""}
              ${v.actual_end ? `<div><strong>Finalizado:</strong> ${escaparHTML(formatearHoraPanama(v.actual_end))}</div>` : ""}
              <div><strong>Lavador asignado:</strong> ${escaparHTML(v.washer_name || "Sin asignar")}</div>
              ${serviceDone ? '<div style="color:#17633d;font-weight:700">✓ Lavado terminado</div>' : `
              <div style="border:1px solid #b9d7c5;background:#f5fbf7;border-radius:7px;padding:9px;display:grid;gap:7px;margin:5px 0">
                <strong>Reprogramar fecha y hora</strong>
                <label style="display:grid;gap:4px">Nueva fecha
                  <input type="date" data-reschedule-date="${escaparHTML(v.vehicle_id || "")}" value="${escaparHTML(r.appointment_date || "")}" min="${new Date().toLocaleDateString("en-CA", {timeZone:"America/Panama"})}" style="width:100%;box-sizing:border-box;padding:9px;border:1px solid #b9c9bf;border-radius:6px">
                </label>
                <label style="display:grid;gap:4px">Nueva hora de inicio
                  <input type="time" data-reschedule-time="${escaparHTML(v.vehicle_id || "")}" value="${escaparHTML(String(v.scheduled_start || r.requested_start_time || "").split(" ").pop().slice(0,5))}" step="1800" style="width:100%;box-sizing:border-box;padding:9px;border:1px solid #b9c9bf;border-radius:6px">
                </label>
                <label style="display:grid;gap:4px">Lavador para la nueva cita
                  <select data-reschedule-washer="${escaparHTML(v.vehicle_id || "")}" style="width:100%;box-sizing:border-box;padding:9px;border:1px solid #b9c9bf;border-radius:6px">
                    <option value="">Selecciona un lavador activo</option>
                    ${ccwWashersAdminCache.filter(w => w.status === "activo").map(w => `<option value="${escaparHTML(w.id)}" ${w.id === v.washer_id ? "selected" : ""}>${escaparHTML(w.full_name)}</option>`).join("")}
                  </select>
                </label>
                <button type="button" data-reschedule="${escaparHTML(v.vehicle_id || "")}" style="padding:9px;background:#245b3e;color:white;border:0;border-radius:6px;font-weight:700">Guardar nueva fecha y hora</button>
                <p data-reschedule-message="${escaparHTML(v.vehicle_id || "")}" role="status" style="margin:0;font-size:12px"></p>
              </div>
              <label style="display:grid;gap:5px;font-weight:700">Cambiar lavador
                <select data-assign-washer="${escaparHTML(v.vehicle_id || "")}" style="width:100%;box-sizing:border-box;padding:9px;border:1px solid #b9c9bf;border-radius:6px">
                  <option value="">Selecciona un lavador activo</option>
                  ${ccwWashersAdminCache.filter(w => w.status === "activo").map(w => `<option value="${escaparHTML(w.id)}" ${w.id === v.washer_id ? "selected" : ""}>${escaparHTML(w.full_name)}</option>`).join("")}
                </select>
              </label>
              <button type="button" data-save-assignment="${escaparHTML(v.vehicle_id || "")}" style="padding:9px;background:#18764e;color:white;border:0;border-radius:6px;font-weight:700">Guardar asignación</button>
              <p data-assignment-message="${escaparHTML(v.vehicle_id || "")}" role="status" style="margin:0;font-size:12px"></p>`}
              <div><strong>Vehículo:</strong> ${escaparHTML([v.vehicle_type, v.make, v.model, v.license_plate].filter(Boolean).join(" · ") || "—")}</div>
              <div><strong>Precio:</strong> ${v.price == null ? "Pendiente" : escaparHTML(formatoPrecio(Number(v.price)))}</div>
              ${photos}
            </section>`;
          }).join("") : '<div>Detalles de servicio no disponibles.</div>'}
          <div style="font-size:11px;color:#28724f;font-weight:700;padding-top:2px">− Cerrar ficha</div>
        </div>
      </details>`;
  }).join("");
  container.querySelectorAll("[data-confirm-payment]").forEach(button => {
    button.onclick = async () => {
      const paymentId = button.dataset.confirmPayment;
      const bookingCode = button.dataset.paymentBooking || "esta reserva";
      const msg = container.querySelector(`[data-payment-message="${paymentId}"]`);
      if (!paymentId) { if (msg) msg.textContent = "No se encontró el identificador del pago."; return; }
      if (!confirm(`¿Confirmas que recibiste el pago de ${bookingCode}? Verifica primero el ingreso en Yappy, ACH o efectivo.`)) return;
      button.disabled = true;
      if (msg) msg.textContent = "Confirmando pago en Supabase…";
      try {
        const token = sessionStorage.getItem("ccw_access_token");
        if (!token) throw new Error("La sesión administrativa venció. Inicia sesión nuevamente.");
        const response = await fetch(`${SUPABASE_URL}/functions/v1/gestionar-reservas`, {
          method: "POST",
          headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "confirmar_pago", payment_id: paymentId })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.ok !== true) throw new Error(data.error || "No se pudo confirmar el pago.");
        if (msg) msg.textContent = "Pago confirmado y guardado en Supabase.";
        await actualizarReservasAdmin();
      } catch (error) {
        if (msg) msg.textContent = error.message || "No se pudo confirmar el pago.";
        button.disabled = false;
      }
    };
  });
  container.querySelectorAll("[data-reschedule]").forEach(button => {
    button.onclick = async () => {
      const vehicleId = button.dataset.reschedule;
      const dateInput = container.querySelector(`[data-reschedule-date="${vehicleId}"]`);
      const timeInput = container.querySelector(`[data-reschedule-time="${vehicleId}"]`);
      const washerInput = container.querySelector(`[data-reschedule-washer="${vehicleId}"]`);
      const msg = container.querySelector(`[data-reschedule-message="${vehicleId}"]`);
      if (!vehicleId || !dateInput?.value || !timeInput?.value || !washerInput?.value) { if (msg) msg.textContent = "Selecciona la nueva fecha, hora y lavador."; return; }
      if (!confirm("¿Confirmas reprogramar la cita completa? Se validará la jornada publicada y los conflictos del nuevo horario y lavador. Se notificará al cliente mediante Supabase. El precio y el pago no se modificarán.")) return;
      button.disabled = true;
      if (msg) msg.textContent = "Validando cupo real y guardando…";
      try {
        const token = sessionStorage.getItem("ccw_access_token");
        if (!token) throw new Error("La sesión administrativa venció. Inicia sesión nuevamente.");
        const response = await fetch(`${SUPABASE_URL}/functions/v1/gestionar-reservas`, {
          method: "POST",
          headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "reprogramar_reserva", vehicle_id: vehicleId, appointment_date: dateInput.value, requested_start_time: timeInput.value, washer_id: washerInput.value })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.ok !== true) throw new Error(data.error || "No se pudo reprogramar el servicio.");
        if (msg) msg.textContent = data.message || "Fecha y hora actualizadas.";
        await actualizarReservasAdmin();
      } catch (error) {
        if (msg) msg.textContent = error.message || "No se pudo reprogramar el servicio.";
        button.disabled = false;
      }
    };
  });
  container.querySelectorAll("[data-save-assignment]").forEach(button => {
    button.onclick = async () => {
      const vehicleId = button.dataset.saveAssignment;
      const select = container.querySelector(`[data-assign-washer="${vehicleId}"]`);
      const msg = container.querySelector(`[data-assignment-message="${vehicleId}"]`);
      if (!vehicleId || !select?.value) { if (msg) msg.textContent = "Selecciona un lavador activo."; return; }
      button.disabled = true;
      if (msg) msg.textContent = "Validando disponibilidad y guardando…";
      try {
        const token = sessionStorage.getItem("ccw_access_token");
        if (!token) throw new Error("La sesión administrativa venció. Inicia sesión nuevamente.");
        const response = await fetch(`${SUPABASE_URL}/functions/v1/gestionar-reservas`, {
          method: "POST",
          headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "reasignar_lavador", vehicle_id: vehicleId, washer_id: select.value })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.ok !== true) throw new Error(data.error || "No se pudo guardar la asignación.");
        if (msg) msg.textContent = data.message || "Asignación guardada.";
        await actualizarReservasAdmin();
      } catch (error) {
        if (msg) msg.textContent = error.message || "No se pudo guardar la asignación.";
      } finally { button.disabled = false; }
    };
  });
}
function mostrarReservasAdmin(reservas) {
  ccwReservasCache = Array.isArray(reservas) ? reservas : [];
  const search = document.getElementById("ccw-reservas-search");
  const status = document.getElementById("ccw-reservas-filter");
  const pageSizeEl = document.getElementById("ccw-reservas-page-size");
  const query = String(search?.value || "").trim().toLowerCase();
  const selectedStatus = String(status?.value || "todos").toLowerCase();
  const pageSize = Math.max(1, Number(pageSizeEl?.value || 10));
  const filtered = ccwReservasCache.filter(r => {
    const vehicles = Array.isArray(r.vehicles) ? r.vehicles : [];
    const text = [r.booking_code, r.customer_name, r.customer_phone, r.customer_email, r.customer_address, r.house_number, ...vehicles.flatMap(v => [v.license_plate, v.service_name, v.washer_name])].filter(Boolean).join(" ").toLowerCase();
    const statuses = vehicles.map(v => String(v.assignment_status || v.status || "").toLowerCase());
    const done = statuses.length && statuses.every(x => ["terminada","terminado","completada","completado"].includes(x));
    const cancelled = /cancel/.test(String(r.status || "").toLowerCase()) || statuses.some(x => /cancel/.test(x));
    const matchesStatus = selectedStatus === "todos" || (selectedStatus === "completadas" && done) || (selectedStatus === "canceladas" && cancelled) || (selectedStatus === "pendientes" && !done && !cancelled);
    return text.includes(query) && matchesStatus;
  });
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  ccwReservasPagina = Math.min(ccwReservasPagina, pages);
  const start = (ccwReservasPagina - 1) * pageSize;
  renderReservasAdmin(filtered.slice(start, start + pageSize));
  const info = document.getElementById("ccw-reservas-pagination-info");
  if (info) info.textContent = filtered.length ? `Mostrando ${start + 1}–${Math.min(start + pageSize, filtered.length)} de ${filtered.length} reservas` : "No hay reservas que coincidan con la búsqueda.";
  const prev = document.getElementById("ccw-reservas-prev");
  const next = document.getElementById("ccw-reservas-next");
  const page = document.getElementById("ccw-reservas-page");
  if (prev) prev.disabled = ccwReservasPagina <= 1;
  if (next) next.disabled = ccwReservasPagina >= pages;
  if (page) page.textContent = `Página ${ccwReservasPagina} de ${pages}`;
}

async function actualizarReservasAdmin() {
  const message = document.getElementById("ccw-reservas-message");
  const button = document.getElementById("ccw-reservas-refresh");
  if (button) button.disabled = true;
  if (message) message.textContent = "Cargando reservas…";
  try {
    const reservas = await cargarReservasAdmin();
    mostrarReservasAdmin(reservas);
    if (message) message.textContent = `Reservas encontradas: ${reservas.length}.`;
  } catch (error) {
    if (message) message.textContent = error.message;
    const container = document.getElementById("ccw-reservas-lista");
    if (container) container.innerHTML = '<p class="notice">No se pudieron mostrar las reservas. Revisa el mensaje anterior.</p>';
  } finally {
    if (button) button.disabled = false;
  }
}

function base64UrlToUint8Array(base64String) {
  const padding = "=".repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from([...raw].map(char => char.charCodeAt(0)));
}

async function cargarComisionesAdmin() {
  const token = sessionStorage.getItem("ccw_access_token");
  if (!token) throw new Error("La sesión administrativa venció. Inicia sesión nuevamente.");
  const response = await fetch(`${SUPABASE_URL}/functions/v1/gestionar-reservas`, {
    method: "POST",
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "listar_comisiones" })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok !== true) throw new Error(data.error || "No se pudieron consultar las comisiones.");
  return Array.isArray(data.commissions) ? data.commissions : [];
}

async function actualizarComisionesAdmin() {
  const msg = document.getElementById("ccw-commissions-message");
  const summary = document.getElementById("ccw-commissions-summary");
  const list = document.getElementById("ccw-commissions-list");
  const button = document.getElementById("ccw-commissions-refresh");
  if (button) button.disabled = true;
  if (msg) msg.textContent = "Consultando comisiones…";
  try {
    const rows = await cargarComisionesAdmin();
    const money = n => formatoPrecio(Number(n) || 0);
    const totalComision = c => Number(c.commission_amount || 0) + Number(c.commission_home_amount || 0);
    const estado = status => ({
      pendiente_revision: "Pendiente de revisión",
      pendiente_pago_cliente: "Pendiente del pago del cliente",
      a_pagar: "Disponible para pagar",
      pagada: "Pagada"
    })[status] || escaparHTML(status || "Sin estado");
    const sum = status => rows.filter(c => c.status === status).reduce((s, c) => s + totalComision(c), 0);

    if (summary) summary.innerHTML = `
      <div style="background:#fff8e8;border:1px solid #f0dfb2;border-radius:8px;padding:10px"><strong>Pendiente del pago del cliente:</strong> ${money(sum("pendiente_pago_cliente"))}</div>
      <div style="background:#edf5ef;border:1px solid #cfe2d5;border-radius:8px;padding:10px"><strong>Disponible para pagar:</strong> ${money(sum("a_pagar"))}</div>
      <div style="background:#f4f7f5;border:1px solid #d8e2dc;border-radius:8px;padding:10px"><strong>Pagado históricamente:</strong> ${money(sum("pagada"))}</div>`;

    // Agrupación visual por lavador: no modifica datos ni estados en Supabase.
    const groups = new Map();
    rows.forEach(c => {
      const key = String(c.washer_id || c.washer_name || "sin-lavador");
      if (!groups.has(key)) groups.set(key, { name: c.washer_name || "Lavador sin nombre", rows: [] });
      groups.get(key).rows.push(c);
    });
    const washers = [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" }));

    if (list) {
      list.innerHTML = washers.map((w, index) => {
        const pendingClient = w.rows.filter(c => c.status === "pendiente_pago_cliente").reduce((s, c) => s + totalComision(c), 0);
        const available = w.rows.filter(c => c.status === "a_pagar").reduce((s, c) => s + totalComision(c), 0);
        const paid = w.rows.filter(c => c.status === "pagada").reduce((s, c) => s + totalComision(c), 0);
        const availableCount = w.rows.filter(c => c.status === "a_pagar").length;
        const details = [...w.rows].sort((a, b) => (Date.parse(b.created_at || "") || 0) - (Date.parse(a.created_at || "") || 0)).map(c => {
          const normal = Number(c.commission_amount || 0);
          const home = Number(c.commission_home_amount || 0);
          const total = normal + home;
          const date = c.created_at ? escaparHTML(new Date(c.created_at).toLocaleString("es-PA", { timeZone: "America/Panama" })) : "Fecha no disponible";
          return `<article style="border:1px solid #d8e2dc;border-radius:8px;padding:12px;display:grid;gap:6px;min-width:0">
            <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><strong>${escaparHTML(c.service_name || "Servicio")}</strong><strong>${money(total)}</strong></div>
            <div style="font-size:13px;color:#52655a">Fecha: ${date}</div>
            <div>Base del servicio: ${money(c.service_price)} · Comisión: ${Number(c.commission_rate) || 0}%</div>
            <div>Comisión normal: ${money(normal)}</div><div>Comisión por domicilio: ${money(home)}</div>
            <div>Estado: <strong>${estado(c.status)}</strong></div>
            ${c.paid_at ? `<div>Pago registrado: ${escaparHTML(new Date(c.paid_at).toLocaleString("es-PA", { timeZone: "America/Panama" }))}</div>` : ""}
            ${c.status === "a_pagar" ? `<label style="display:grid;gap:4px">Nota del pago (opcional)<input data-commission-note="${escaparHTML(c.id)}" maxlength="1000" style="display:block;width:100%;box-sizing:border-box;padding:10px;border:1px solid #b9c9bf;border-radius:7px"></label>
              <button type="button" data-pay-commission="${escaparHTML(c.id)}" style="padding:12px;background:#18764e;color:white;border:0;border-radius:7px;font-weight:bold;cursor:pointer">Pagar esta comisión</button><p data-commission-msg="${escaparHTML(c.id)}" role="status" style="margin:0"></p>` : c.status === "pagada" && c.payment_notes ? `<div>Nota del pago: ${escaparHTML(c.payment_notes)}</div>` : ""}
          </article>`;
        }).join("");
        return `<section data-washer-commission-group="${index}" style="border:1px solid #b9cfc0;border-radius:12px;padding:14px;display:grid;gap:12px;min-width:0;background:#fff">
          <header style="display:grid;gap:8px"><h4 style="font-size:18px;margin:0;overflow-wrap:anywhere">${escaparHTML(w.name)}</h4>
          <div style="font-size:13px;color:#52655a">${w.rows.length} trabajo(s) registrado(s) · ${availableCount} comisión(es) disponible(s) para pagar</div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px">
            <div style="background:#fff8e8;border-radius:8px;padding:10px"><div style="font-size:12px">Pendiente del cliente</div><strong>${money(pendingClient)}</strong></div>
            <div style="background:#edf5ef;border-radius:8px;padding:10px"><div style="font-size:12px">Disponible para pagar</div><strong>${money(available)}</strong></div>
            <div style="background:#f4f7f5;border-radius:8px;padding:10px"><div style="font-size:12px">Ya pagado al lavador</div><strong>${money(paid)}</strong></div>
          </div></header><details><summary style="cursor:pointer;font-weight:700;padding:8px 0">Ver detalle de trabajos y pagos</summary><div style="display:grid;gap:8px;padding-top:8px">${details}</div></details>
        </section>`;
      }).join("") || '<p>No hay comisiones registradas todavía.</p>';

      // Solo se muestra el botón para filas cuyo estado actual es "a_pagar".
      list.querySelectorAll("[data-pay-commission]").forEach(btn => btn.onclick = async () => {
        const id = btn.dataset.payCommission;
        const output = list.querySelector(`[data-commission-msg="${id}"]`);
        const note = list.querySelector(`[data-commission-note="${id}"]`)?.value || "";
        if (!confirm("¿Confirmas que ya pagaste esta comisión al lavador? Esta acción quedará registrada en el historial.")) return;
        btn.disabled = true;
        try {
          const token = sessionStorage.getItem("ccw_access_token");
          if (!token) throw new Error("La sesión administrativa venció. Inicia sesión nuevamente.");
          const response = await fetch(`${SUPABASE_URL}/functions/v1/gestionar-reservas`, {
            method: "POST",
            headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ action: "pagar_comision", commission_id: id, payment_notes: note })
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok || data.ok !== true) throw new Error(data.error || "No se pudo registrar el pago.");
          if (output) output.textContent = "Pago registrado.";
          await actualizarComisionesAdmin();
        } catch (error) {
          if (output) output.textContent = error.message || "Error al registrar el pago.";
          btn.disabled = false;
        }
      });
    }
    if (msg) msg.textContent = `Comisiones consultadas: ${rows.length} en ${washers.length} lavador(es).`;
  } catch (error) {
    if (msg) msg.textContent = error.message || "No se pudieron consultar las comisiones.";
  } finally {
    if (button) button.disabled = false;
  }
}
async function activarNotificacionesAdmin() {
  const output = document.getElementById("ccw-push-message");
  const button = document.getElementById("ccw-push-enable");
  if (!output || !button) return;

  let etapa = "comprobación inicial";
  button.disabled = true;
  output.textContent = "Preparando notificaciones…";

  try {
    const token = sessionStorage.getItem("ccw_access_token");
    if (!token) throw new Error("La sesión caducó. Cierra sesión y vuelve a entrar.");

    const esIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const instaladaEnInicio = window.navigator.standalone === true ||
      window.matchMedia("(display-mode: standalone)").matches;

    if (esIOS && !instaladaEnInicio) {
      throw new Error("En iPhone, abre EL CAIMÁN desde su icono de la pantalla de inicio.");
    }
    if (!window.isSecureContext) throw new Error("Las notificaciones requieren una conexión HTTPS.");
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      throw new Error("Este navegador no ofrece Web Push. Actualiza iOS y abre la aplicación instalada.");
    }

    if (Notification.permission === "denied") {
      throw new Error("Las notificaciones están bloqueadas para esta aplicación. En el iPhone ve a Ajustes > Notificaciones > EL CAIMAN CAR WASH y permite las notificaciones.");
    }

    etapa = "solicitud del permiso del iPhone";
    output.textContent = "Solicitando permiso de notificaciones…";
    let permission = Notification.permission;
    if (permission === "default") permission = await Notification.requestPermission();
    if (permission !== "granted") {
      throw new Error("No se concedió el permiso. Revisa Ajustes > Notificaciones en el iPhone.");
    }

    etapa = "registro del Service Worker";
    output.textContent = "Preparando el servicio de notificaciones…";
    const registration = await navigator.serviceWorker.register(new URL("./sw.js", window.location.href), { scope: "./" });
    await navigator.serviceWorker.ready;
    if (!registration.active && !registration.waiting && !registration.installing) {
      throw new Error("El servicio de notificaciones no pudo activarse. Cierra y vuelve a abrir la aplicación.");
    }

    etapa = "suscripción Push";
    output.textContent = "Registrando este teléfono…";
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToUint8Array(VAPID_PUBLIC_KEY)
      });
    }

    etapa = "registro seguro en Supabase";
    const response = await fetch(SUPABASE_URL + "/functions/v1/notificaciones", {
      method: "POST",
      headers: { ...headers, Authorization: "Bearer " + token },
      body: JSON.stringify({ action: "registrar_dispositivo", subscription: subscription.toJSON() })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || "Supabase rechazó el registro (HTTP " + response.status + ").");
    }

    output.textContent = "Notificaciones activadas en este dispositivo.";
  } catch (error) {
    const detail = error && error.message ? error.message : String(error);
    console.error("Error al activar notificaciones:", etapa, error);
    output.textContent = detail === "Load failed"
      ? "No se pudo conectar durante: " + etapa + ". Comprueba la conexión del iPhone e inténtalo otra vez."
      : detail;
  } finally {
    button.disabled = false;
  }
}

async function cargarLavadoresAdmin() {
  const msg = document.getElementById("ccw-washers-message");
  const list = document.getElementById("ccw-washers-list");
  try {
    const result = await llamarAdminLavador({ action: "list_washers" });
    const washers = result.washers || [];
    ccwWashersAdminCache = washers;
    list.innerHTML = washers.map(w => `<div style="border:1px solid #d8e4dc;border-radius:8px;padding:10px;display:grid;gap:6px"><strong>${escaparHTML(w.full_name)}</strong><span>Estado: ${escaparHTML(w.status)} · Ingreso: ${escaparHTML(w.hired_at || "—")}</span>${w.deactivated_at ? `<span>Desactivado: ${escaparHTML(w.deactivated_at)}</span>` : `<button type="button" data-deactivate-washer="${escaparHTML(w.id)}" style="padding:8px">Desactivar conservando historial</button>`}</div>`).join("") || "No hay lavadores registrados.";
    list.querySelectorAll("[data-deactivate-washer]").forEach(btn => btn.onclick = async () => { if (!confirm("¿Desactivar este lavador? Su historial se conservará.")) return; try { await llamarAdminLavador({ action: "deactivate_washer", washer_id: btn.dataset.deactivateWasher }); msg.textContent = "Lavador desactivado."; await cargarLavadoresAdmin(); } catch(e) { msg.textContent = e.message; } });
    const active = washers.filter(w => w.status === "activo");
    const selector = document.getElementById("ccw-washer");
    const previous = selector.value;
    selector.innerHTML = active.map(w => `<option value="${escaparHTML(w.id)}">${escaparHTML(w.full_name)}</option>`).join("");
    if (active.some(w => w.id === previous)) selector.value = previous;
    const planList = document.getElementById("ccw-plan-washer-list");
    // Renderiza el formulario; luego carga el estado real guardado para la fecha elegida.
    planList.innerHTML = active.map(w => `<div style="border:1px solid #d8e4dc;border-radius:8px;padding:10px;display:grid;gap:8px"><label><input type="checkbox" data-plan-washer="${escaparHTML(w.id)}" checked> ${escaparHTML(w.full_name)} disponible</label><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><label>Desde<input type="time" data-plan-start="${escaparHTML(w.id)}" value="07:00" style="display:block;width:100%;box-sizing:border-box;padding:8px"></label><label>Hasta<input type="time" data-plan-end="${escaparHTML(w.id)}" value="18:00" style="display:block;width:100%;box-sizing:border-box;padding:8px"></label></div></div>`).join("") || "Registra primero un lavador.";
    msg.textContent = `${washers.length} lavador(es) registrados.`;
    await cargarDisponibilidadJornadaAdmin();
    if (document.getElementById("ccw-reservas-lista")) await actualizarReservasAdmin();
  } catch(e) { msg.textContent = e.message; }
}

async function cargarDisponibilidadJornadaAdmin() {
  const msg = document.getElementById("ccw-plan-message");
  const dateInput = document.getElementById("ccw-plan-date");
  const planList = document.getElementById("ccw-plan-washer-list");
  const openingInput = document.getElementById("ccw-plan-open");
  const closingInput = document.getElementById("ccw-plan-close");
  const notesInput = document.getElementById("ccw-plan-notes");
  const planDate = dateInput?.value;
  if (!planDate || !planList) return;

  try {
    const result = await llamarAdminLavador({ action: "get_plan_availability", plan_date: planDate });

    if (!result || result.success !== true) {
      throw new Error(result?.error || "El servidor no confirmó la consulta de disponibilidad.");
    }

    if (!result.plan) {
      // Fecha nueva: no reutilizar el horario ni las notas de otra jornada.
      if (openingInput) openingInput.value = "07:00";
      if (closingInput) closingInput.value = "18:00";
      if (notesInput) notesInput.value = "";
      for (const box of planList.querySelectorAll("[data-plan-washer]")) {
        box.checked = true;
        const washerId = box.dataset.planWasher;
        const start = planList.querySelector(`[data-plan-start="${washerId}"]`);
        const end = planList.querySelector(`[data-plan-end="${washerId}"]`);
        if (start) start.value = "07:00";
        if (end) end.value = "18:00";
      }
      if (msg) msg.textContent = "Fecha sin jornada guardada. Se muestran los valores iniciales; confirma la disponibilidad antes de publicar.";
      return;
    }

    // Recupera también el horario general y las notas de la jornada existente.
    if (openingInput && result.plan.opening_time) {
      openingInput.value = String(result.plan.opening_time).slice(0, 5);
    }
    if (closingInput && result.plan.closing_time) {
      closingInput.value = String(result.plan.closing_time).slice(0, 5);
    }
    if (notesInput) notesInput.value = result.plan.notes || "";

    const saved = new Map((Array.isArray(result.availability) ? result.availability : [])
      .map(row => [row.washer_id, row]));

    for (const box of planList.querySelectorAll("[data-plan-washer]")) {
      const washerId = box.dataset.planWasher;
      const row = saved.get(washerId);
      const start = planList.querySelector(`[data-plan-start="${washerId}"]`);
      const end = planList.querySelector(`[data-plan-end="${washerId}"]`);

      if (!row) {
        box.checked = false;
        // Mantiene horas válidas para que la API pueda validar también a los no disponibles.
        if (start && !start.value) start.value = "07:00";
        if (end && !end.value) end.value = "18:00";
        continue;
      }

      box.checked = row.available === true;
      if (start && row.start_time) start.value = String(row.start_time).slice(0, 5);
      if (end && row.end_time) end.value = String(row.end_time).slice(0, 5);
    }
    if (msg) msg.textContent = `Jornada existente cargada para ${planDate}. Revisa los horarios y la disponibilidad antes de publicar.`;
  } catch (error) {
    if (msg) msg.textContent = `No se pudo cargar la disponibilidad guardada: ${error.message}. No publiques hasta verificarla.`;
    // Evita presentar como confirmados datos que no se pudieron recuperar.
    for (const box of planList.querySelectorAll("[data-plan-washer]")) box.checked = false;
  }
}

async function publicarJornadaAdmin() {
  const msg = document.getElementById("ccw-plan-message");
  const button = document.getElementById("ccw-publish-plan");
  const dateInput = document.getElementById("ccw-plan-date");
  const openingInput = document.getElementById("ccw-plan-open");
  const closingInput = document.getElementById("ccw-plan-close");
  const notesInput = document.getElementById("ccw-plan-notes");
  const planList = document.getElementById("ccw-plan-washer-list");

  if (!msg || !button || !dateInput || !openingInput || !closingInput || !notesInput || !planList) {
    console.error("No se pudo publicar la jornada: faltan elementos del formulario administrativo.");
    return;
  }

  button.disabled = true;
  msg.textContent = "Validando jornada y disponibilidad…";

  try {
    const planDate = dateInput.value;
    const openingTime = openingInput.value;
    const closingTime = closingInput.value;

    if (!/^\d{4}-\d{2}-\d{2}$/.test(planDate || "")) {
      throw new Error("Selecciona una fecha válida para la jornada.");
    }
    if (!openingTime || !closingTime || openingTime >= closingTime) {
      throw new Error("El horario general de apertura y cierre no es válido.");
    }

    const availability = [...planList.querySelectorAll("[data-plan-washer]")].map(box => {
      const washerId = box.dataset.planWasher;
      const startInput = planList.querySelector(`[data-plan-start="${washerId}"]`);
      const endInput = planList.querySelector(`[data-plan-end="${washerId}"]`);

      if (!washerId || !startInput || !endInput) {
        throw new Error("Falta el identificador o el horario de uno de los lavadores. Actualiza la lista e inténtalo de nuevo.");
      }
      if (!startInput.value || !endInput.value || startInput.value >= endInput.value) {
        throw new Error(`Revisa el horario individual del lavador ${washerId}.`);
      }

      return {
        washer_id: washerId,
        available: box.checked,
        start_time: startInput.value,
        end_time: endInput.value,
        absence_reason: box.checked ? null : "No disponible"
      };
    });

    if (!availability.length) {
      throw new Error("No hay lavadores en la lista. Registra o actualiza los lavadores antes de publicar.");
    }
    if (!availability.some(item => item.available)) {
      throw new Error("Selecciona al menos un lavador disponible.");
    }

    const result = await llamarAdminLavador({
      action: "publish_plan",
      plan_date: planDate,
      opening_time: openingTime,
      closing_time: closingTime,
      notes: notesInput.value,
      availability
    });

    // No mostrar éxito si el servidor no confirma que publicó la jornada.
    if (result?.success !== true || !result.plan?.published_at || !result.plan?.published_by) {
      throw new Error(result?.error || "El servidor no confirmó la publicación de la jornada.");
    }

    await cargarJornadasAdmin();
    msg.textContent = `Jornada del ${planDate} publicada correctamente.`;
  } catch (error) {
    msg.textContent = error.message || "No se pudo publicar la jornada.";
  } finally {
    button.disabled = false;
  }
}

async function cargarJornadasAdmin() {
  const list = document.getElementById("ccw-plans-list");
  const msg = document.getElementById("ccw-plan-message");
  const hint = document.getElementById("ccw-plans-hint");
  const selectedDate = document.getElementById("ccw-plan-history-date")?.value || "";
  if (!list) return;

  list.innerHTML = "<p>Consultando jornadas…</p>";
  if (msg) msg.textContent = "";
  try {
    const result = await llamarAdminLavador({ action: "list_plans" });
    if (!result || result.success !== true) {
      throw new Error(result?.error || "El servidor no confirmó la consulta de jornadas.");
    }
    const published = (result.plans || [])
      .filter(p => Boolean(p.published_at))
      .sort((a, b) => String(b.plan_date).localeCompare(String(a.plan_date)));
    let visible;
    if (selectedDate) {
      visible = published.filter(p => String(p.plan_date).slice(0, 10) === selectedDate);
      if (hint) hint.textContent = `Resultado para la fecha ${selectedDate}.`;
    } else {
      visible = published.slice(0, 3);
      if (hint) hint.textContent = "Mostrando las últimas 3 jornadas publicadas. Selecciona una fecha para consultar una jornada anterior.";
    }
    list.innerHTML = visible.map(p => `<article style="border:1px solid #d8e4dc;border-radius:10px;padding:12px;background:white;display:grid;gap:4px">
      <strong>${escaparHTML(p.plan_date)}</strong>
      <div>${escaparHTML(formatearHoraPanama(p.opening_time))}–${escaparHTML(formatearHoraPanama(p.closing_time))}</div>
      <div style="color:#18764e;font-weight:700">Publicada</div>
      ${p.notes ? `<small>${escaparHTML(p.notes)}</small>` : ""}
    </article>`).join("") || (selectedDate
      ? `<p>No hay una jornada publicada para el ${escaparHTML(selectedDate)}.</p>`
      : "<p>No hay jornadas publicadas en el historial.</p>");
  } catch (error) {
    list.innerHTML = "";
    if (msg) msg.textContent = error.message || "No se pudieron consultar las jornadas.";
  }
}

// Directorio privado: requiere JWT de una administradora activa y políticas RLS en Supabase.
async function solicitudDirectorioAdmin(path, options = {}) {
  const token = sessionStorage.getItem("ccw_access_token");
  if (!token) throw new Error("La sesión administrativa venció. Inicia sesión nuevamente.");
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Prefer: options.method === "POST" ? "return=representation" : "return=minimal",
      ...(options.headers || {})
    }
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.message || body?.details || "No se pudo acceder al directorio. Verifica que hayas ejecutado la migración SQL.");
  return body;
}

function limpiarFormularioClienteAdmin() {
  ["ccw-customer-id","ccw-dir-name","ccw-dir-phone","ccw-dir-email","ccw-dir-address","ccw-dir-vehicles"].forEach(id => document.getElementById(id).value = "");
  document.getElementById("ccw-customer-form-title").textContent = "Registrar cliente";
}

function normalizarTelefonoDirectorio(value) {
  const digits = String(value || "").replace(/\\D/g, "");
  return digits || String(value || "").trim().toLowerCase();
}

function normalizarTipoVehiculoDirectorio(value) {
  const raw = String(value || "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").trim().toLowerCase();
  if (["sedan", "sedán", "carro"].includes(raw)) return "sedan";
  if (raw === "suv") return "suv";
  if (raw === "4x4" || raw === "4 x 4") return "4x4";
  if (["pickup", "pick_up", "pick-up", "pick up", "camioneta"].includes(raw)) return "pickup";
  if (["busito", "minivan"].includes(raw)) return "busito";
  return "";
}

async function importarClientesDesdeReservasAdmin() {
  const button = document.getElementById("ccw-customer-import");
  const message = document.getElementById("ccw-customer-import-message");
  if (!button || !message) return;
  button.disabled = true;
  message.textContent = "Consultando reservas históricas…";
  try {
    const reservations = await cargarReservasAdmin();
    const existingRows = await solicitudDirectorioAdmin("customers?select=id,full_name,phone,email,address,customer_vehicles(license_plate,vehicle_type)&limit=5000");
    const byPhone = new Map((existingRows || []).map(c => [normalizarTelefonoDirectorio(c.phone), c]));
    let createdCount = 0, updatedCount = 0, vehicleCount = 0, skippedCount = 0;
    for (const reservation of reservations) {
      const name = String(reservation.customer_name || reservation.full_name || "").trim();
      const phone = String(reservation.customer_phone || reservation.phone || "").trim();
      if (!name || !phone) { skippedCount++; continue; }
      const email = String(reservation.customer_email || reservation.email || "").trim() || null;
      const address = String(reservation.customer_address || reservation.house_number || reservation.address || "").trim() || "Pendiente de completar";
      const phoneKey = normalizarTelefonoDirectorio(phone);
      let customer = byPhone.get(phoneKey);
      if (!customer) {
        const inserted = await solicitudDirectorioAdmin("customers", {
          method: "POST",
          body: JSON.stringify({ full_name: name, phone, email, address })
        });
        customer = inserted?.[0];
        if (!customer?.id) throw new Error("Supabase no devolvió el identificador del cliente importado.");
        customer.customer_vehicles = [];
        byPhone.set(phoneKey, customer);
        createdCount++;
      } else {
        const patch = {};
        if (!customer.email && email) patch.email = email;
        if ((!customer.address || customer.address === "Pendiente de completar") && address !== "Pendiente de completar") patch.address = address;
        if (Object.keys(patch).length) {
          await solicitudDirectorioAdmin(`customers?id=eq.${encodeURIComponent(customer.id)}`, { method: "PATCH", body: JSON.stringify(patch) });
          Object.assign(customer, patch);
          updatedCount++;
        }
      }
      const vehicles = Array.isArray(reservation.vehicles) ? reservation.vehicles : [];
      const existingPlates = new Set((customer.customer_vehicles || []).map(v => String(v.license_plate || "").trim().toUpperCase()).filter(Boolean));
      const newVehicles = [];
      for (const vehicle of vehicles) {
        const plate = String(vehicle.license_plate || vehicle.plate || vehicle.registration || "").trim();
        const type = normalizarTipoVehiculoDirectorio(vehicle.vehicle_type || vehicle.tipo_vehiculo || vehicle.car_type);
        const plateKey = plate.toUpperCase();
        if (!plate || !type || existingPlates.has(plateKey)) continue;
        existingPlates.add(plateKey);
        newVehicles.push({ customer_id: customer.id, license_plate: plate, vehicle_type: type });
      }
      if (newVehicles.length) {
        await solicitudDirectorioAdmin("customer_vehicles", { method: "POST", body: JSON.stringify(newVehicles) });
        customer.customer_vehicles = [...(customer.customer_vehicles || []), ...newVehicles];
        vehicleCount += newVehicles.length;
      }
    }
    message.textContent = `Importación terminada: ${createdCount} clientes nuevos, ${updatedCount} fichas completadas, ${vehicleCount} vehículos añadidos. Reservas sin nombre o teléfono: ${skippedCount}.`;
    await buscarClientesDirectorioAdmin();
  } catch (error) {
    message.textContent = `No se pudo completar la importación: ${error.message}`;
  } finally {
    button.disabled = false;
  }
}

let ccwCustomerDirectoryPage = 1;
const CCW_CUSTOMERS_PER_PAGE = 5;

async function buscarClientesDirectorioAdmin() {
  const box = document.getElementById("ccw-customer-results");
  if (!box) return;
  const term = document.getElementById("ccw-customer-search").value.trim();
  box.innerHTML = "<p>Buscando clientes…</p>";
  try {
    const query = new URLSearchParams({ select: "id,full_name,phone,email,address,customer_vehicles(id,license_plate,vehicle_type)", order: "full_name.asc", limit: "100" });
    let rows;
    if (term) {
      query.set("or", `(full_name.ilike.*${term}*,phone.ilike.*${term}*,address.ilike.*${term}*)`);
      rows = await solicitudDirectorioAdmin(`customers?${query.toString()}`);
      const vehicleQuery = new URLSearchParams({ select: "customer_id", license_plate: `ilike.*${term}*`, limit: "100" });
      const vehicleMatches = await solicitudDirectorioAdmin(`customer_vehicles?${vehicleQuery.toString()}`);
      const ids = [...new Set((vehicleMatches || []).map(v => v.customer_id).filter(Boolean))];
      if (ids.length) {
        const byPlateQuery = new URLSearchParams({ select: "id,full_name,phone,email,address,customer_vehicles(id,license_plate,vehicle_type)", order: "full_name.asc", id: `in.(${ids.join(",")})` });
        const byPlate = await solicitudDirectorioAdmin(`customers?${byPlateQuery.toString()}`);
        const merged = new Map((rows || []).map(c => [c.id, c]));
        (byPlate || []).forEach(c => merged.set(c.id, c));
        rows = [...merged.values()].sort((a, b) => a.full_name.localeCompare(b.full_name));
      }
    } else {
      rows = await solicitudDirectorioAdmin(`customers?${query.toString()}`);
    }
    const list = Array.isArray(rows) ? rows : [];
    const totalPages = Math.max(1, Math.ceil(list.length / CCW_CUSTOMERS_PER_PAGE));
    ccwCustomerDirectoryPage = Math.min(Math.max(1, ccwCustomerDirectoryPage), totalPages);
    const pageStart = (ccwCustomerDirectoryPage - 1) * CCW_CUSTOMERS_PER_PAGE;
    const visibleCustomers = list.slice(pageStart, pageStart + CCW_CUSTOMERS_PER_PAGE);
    box.innerHTML = list.length ? visibleCustomers.map(c => {
      const vehicles = Array.isArray(c.customer_vehicles) ? c.customer_vehicles : [];
      const vehicleText = vehicles.map(v => [v.license_plate, v.vehicle_type].filter(Boolean).join(" · ")).join(" / ");
      return `<article style="background:white;border:1px solid #d7e1da;border-radius:10px;padding:12px;display:grid;gap:5px">
        <strong>${escaparHTML(c.full_name)}</strong><span>Teléfono: ${escaparHTML(c.phone)}</span>
        <span>Correo: ${escaparHTML(c.email || "No registrado")}</span><span>Dirección: ${escaparHTML(c.address)}</span>
        <span>Vehículos: ${escaparHTML(vehicleText || "No registrados")}</span>
        <div class="ccw-slide-card" style="background:linear-gradient(135deg,#f2f8f4,#e3f0e8);border:1px solid #c5ddce;border-radius:14px;padding:13px 16px 12px;display:grid;gap:8px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <label for="ccw-slide-booking-${escaparHTML(c.id)}" style="font-size:14px;font-weight:800;color:#174b35;letter-spacing:.1px">Crear reserva</label>
            <small style="font-size:11px;font-weight:700;color:#47745b">CONFIRMACIÓN SEGURA</small>
          </div>
          <div style="display:flex;align-items:center;gap:12px">
            <span aria-hidden="true" style="font-size:17px;font-weight:800;color:#18764e">DESLIZA</span>
            <input class="ccw-slide-range" id="ccw-slide-booking-${escaparHTML(c.id)}" type="range" min="0" max="100" value="0" step="1" data-create-booking="${escaparHTML(c.id)}" aria-valuetext="Desliza hacia la derecha para continuar" aria-label="Mantén presionado y desliza hasta el final para crear una reserva" style="--ccw-slide-progress:0%;flex:1;min-width:0;cursor:grab;touch-action:pan-y">
            <span aria-hidden="true" style="font-size:22px;font-weight:800;color:#18764e">›</span>
          </div>
          <small class="ccw-slide-hint" style="color:#526b5c;font-size:12px">Mantén presionado y desliza hasta el final para continuar.</small>
        </div>
        <button type="button" data-edit-customer="${escaparHTML(c.id)}" style="padding:9px">Editar ficha</button>
      </article>`;
    }).join("") : "<p>No se encontraron clientes registrados.</p>";
    if (list.length > CCW_CUSTOMERS_PER_PAGE) {
      box.insertAdjacentHTML("beforeend", `
        <nav aria-label="Paginación de agenda de clientes" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;background:#f2f7f3;border:1px solid #d5e3d9;border-radius:12px;padding:12px;margin-top:4px">
          <span style="font-size:13px;color:#52655a">Mostrando ${pageStart + 1}–${Math.min(pageStart + CCW_CUSTOMERS_PER_PAGE, list.length)} de ${list.length} clientes</span>
          <div style="display:flex;align-items:center;gap:8px">
            <button type="button" data-customer-page="prev" ${ccwCustomerDirectoryPage === 1 ? "disabled" : ""} style="padding:9px 12px;border:1px solid #b9cfc0;border-radius:8px;background:white;color:#174b35;font-weight:700;cursor:pointer">‹ Anterior</button>
            <strong style="font-size:13px;white-space:nowrap">${ccwCustomerDirectoryPage} / ${totalPages}</strong>
            <button type="button" data-customer-page="next" ${ccwCustomerDirectoryPage === totalPages ? "disabled" : ""} style="padding:9px 12px;border:1px solid #b9cfc0;border-radius:8px;background:white;color:#174b35;font-weight:700;cursor:pointer">Siguiente ›</button>
          </div>
        </nav>`);
      box.querySelectorAll("[data-customer-page]").forEach(button => button.addEventListener("click", () => {
        ccwCustomerDirectoryPage += button.dataset.customerPage === "next" ? 1 : -1;
        buscarClientesDirectorioAdmin();
      }));
    }
    box.querySelectorAll("[data-create-booking]").forEach(slider => {
      let startX = null;
      const hint = slider.closest(".ccw-slide-card")?.querySelector(".ccw-slide-hint");
      const reset = () => {
        slider.value = "0";
        slider.style.setProperty("--ccw-slide-progress", "0%");
        slider.setAttribute("aria-valuetext", "Desliza hacia la derecha para continuar");
        if (hint) hint.textContent = "Mantén presionado y desliza hasta el final para continuar.";
      };
      slider.addEventListener("pointerdown", event => {
        startX = event.clientX;
        slider.style.cursor = "grabbing";
        try { slider.setPointerCapture(event.pointerId); } catch {}
      });
      slider.addEventListener("input", () => {
        const progress = Math.max(0, Math.min(100, Number(slider.value) || 0));
        slider.style.setProperty("--ccw-slide-progress", progress + "%");
        slider.setAttribute("aria-valuetext", progress >= 98 ? "Listo para crear la reserva" : `Progreso ${Math.round(progress)} por ciento`);
        if (hint) hint.textContent = progress >= 98 ? "Suelta para abrir la reserva." : "Desliza hasta el extremo derecho.";
      });
      const finishSlide = event => {
        if (startX === null) return;
        const movedRight = event.clientX - startX;
        startX = null;
        slider.style.cursor = "grab";
        if (movedRight >= 70 && Number(slider.value) >= 98) {
          const customer = list.find(item => item.id === slider.dataset.createBooking);
          if (customer) { mostrarCliente(customer); return; }
        }
        reset();
      };
      slider.addEventListener("pointerup", finishSlide);
      slider.addEventListener("pointercancel", () => { startX = null; slider.style.cursor = "grab"; reset(); });
      slider.addEventListener("change", () => {
        // El teclado o un clic aislado no confirman la acción: solo un arrastre completo.
        if (startX === null) reset();
      });
    });
    box.querySelectorAll("[data-edit-customer]").forEach(btn => btn.onclick = () => {
      const c = list.find(item => item.id === btn.dataset.editCustomer);
      if (!c) return;
      document.getElementById("ccw-customer-id").value = c.id;
      document.getElementById("ccw-dir-name").value = c.full_name || "";
      document.getElementById("ccw-dir-phone").value = c.phone || "";
      document.getElementById("ccw-dir-email").value = c.email || "";
      document.getElementById("ccw-dir-address").value = c.address || "";
      document.getElementById("ccw-dir-vehicles").value = (c.customer_vehicles || []).map(v => [v.license_plate || "", v.vehicle_type || ""].join(" | ")).join("\n");
      document.getElementById("ccw-customer-form-title").textContent = "Editar cliente";
      document.getElementById("ccw-dir-name").focus();
    });
  } catch (error) { box.innerHTML = `<p role="alert">${escaparHTML(error.message)}</p>`; }
}

async function guardarClienteDirectorioAdmin(event) {
  event.preventDefault();
  const msg = document.getElementById("ccw-customer-message");
  const id = document.getElementById("ccw-customer-id").value;
  const customer = {
    full_name: document.getElementById("ccw-dir-name").value.trim(),
    phone: document.getElementById("ccw-dir-phone").value.trim(),
    email: document.getElementById("ccw-dir-email").value.trim() || null,
    address: document.getElementById("ccw-dir-address").value.trim()
  };
  const vehicleLines = document.getElementById("ccw-dir-vehicles").value.split("\n").map(line => line.trim()).filter(Boolean);
  const vehicles = vehicleLines.map(line => {
    const [license_plate = "", vehicle_type = ""] = line.split("|").map(value => value.trim());
    return { license_plate: license_plate || null, vehicle_type: vehicle_type || null };
  });
  const validTypes = ["", "sedan", "suv", "4x4", "pickup", "busito"];
  if (vehicles.some(v => !v.license_plate || !validTypes.includes(v.vehicle_type))) {
    msg.textContent = "Cada vehículo debe tener placa y un tipo válido: sedan, suv, 4x4, pickup o busito.";
    return;
  }
  try {
    msg.textContent = "Guardando ficha…";
    let customerId = id;
    if (id) {
      await solicitudDirectorioAdmin(`customers?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(customer) });
    } else {
      const created = await solicitudDirectorioAdmin("customers", { method: "POST", body: JSON.stringify(customer) });
      customerId = created?.[0]?.id;
      if (!customerId) throw new Error("El cliente se guardó, pero no se recibió su identificador.");
    }
    const existing = await solicitudDirectorioAdmin(`customer_vehicles?customer_id=eq.${encodeURIComponent(customerId)}&select=id`);
    if (existing.length) await solicitudDirectorioAdmin(`customer_vehicles?customer_id=eq.${encodeURIComponent(customerId)}`, { method: "DELETE" });
    if (vehicles.length) await solicitudDirectorioAdmin("customer_vehicles", { method: "POST", body: JSON.stringify(vehicles.map(v => ({ ...v, customer_id: customerId }))) });
    msg.textContent = "Ficha guardada correctamente.";
    limpiarFormularioClienteAdmin();
    await buscarClientesDirectorioAdmin();
  } catch (error) { msg.textContent = error.message; }
}


async function solicitudFinanzasAdmin(path, options = {}) {
  const token = sessionStorage.getItem("ccw_access_token");
  if (!token) throw new Error("La sesión administrativa venció. Inicia sesión nuevamente.");
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Prefer: options.method === "POST" ? "return=representation" : "return=minimal",
      ...(options.headers || {})
    }
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.message || body?.details || "No se pudo guardar o consultar el gasto.");
  return body;
}

const CCW_EXPENSE_CATEGORIES = {
  productos_quimicos: "Productos químicos",
  agua: "Agua",
  electricidad: "Electricidad",
  mantenimiento: "Mantenimiento",
  salarios: "Salarios",
  alquiler: "Alquiler",
  equipos: "Equipos",
  transporte: "Transporte",
  otros: "Otros"
};

function fechaHoyPanamaFinanzas() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Panama", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function fechaPanamaFinanzas(value) {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return String(value);
  return new Date(value).toLocaleDateString("en-CA", { timeZone: "America/Panama" });
}
function fechaDesdeDiaFinanzas(value) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day, 12, 0, 0);
}
function lunesSemanaFinanzas(dateString) {
  const date = fechaDesdeDiaFinanzas(dateString);
  const day = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - day);
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
}
function sumarFinanzas(rows, field) {
  return rows.reduce((sum, row) => sum + Number(row[field] || 0), 0);
}
async function cargarGastosFinanzasAdmin() {
  const list = document.getElementById("ccw-finance-expenses-list");
  const message = document.getElementById("ccw-finance-message");
  if (!list) return;
  message.textContent = "Consultando cobros, comisiones y gastos…";
  try {
    const [payments, commissions, expenses] = await Promise.all([
      solicitudFinanzasAdmin("appointment_payments?select=id,amount,payment_status,confirmed_at,recorded_at&payment_status=eq.confirmado&order=confirmed_at.asc&limit=5000"),
      solicitudFinanzasAdmin("washer_commissions?select=id,commission_amount,commission_home_amount,status,created_at,paid_at&order=created_at.asc&limit=5000"),
      solicitudFinanzasAdmin("finance_expenses?select=id,expense_date,category,description,vendor,amount,payment_method,reference,created_at&order=expense_date.desc&limit=5000")
    ]);
    const allPayments = Array.isArray(payments) ? payments : [];
    const allCommissions = Array.isArray(commissions) ? commissions : [];
    const allExpenses = Array.isArray(expenses) ? expenses : [];
    const from = document.getElementById("ccw-finance-from").value || "2026-10-17";
    const to = document.getElementById("ccw-finance-to").value || fechaHoyPanamaFinanzas();
    if (from > to) throw new Error("La fecha inicial no puede ser posterior a la fecha final.");
    const within = date => date && date >= from && date <= to;
    const paidPayments = allPayments.filter(p => within(fechaPanamaFinanzas(p.confirmed_at || p.recorded_at)));
    const paidCommissions = allCommissions.filter(c => c.status === "pagada" && within(fechaPanamaFinanzas(c.paid_at)));
    const pendingCommissions = allCommissions.filter(c => ["pendiente_revision","pendiente_pago_cliente","a_pagar"].includes(c.status));
    const rangeExpenses = allExpenses.filter(e => within(e.expense_date));
    const income = sumarFinanzas(paidPayments,"amount");
    const washerPaid = paidCommissions.reduce((sum,c) => sum + Number(c.commission_amount || 0) + Number(c.commission_home_amount || 0),0);
    const expenseTotal = sumarFinanzas(rangeExpenses,"amount");
    const pending = pendingCommissions.reduce((sum,c) => sum + Number(c.commission_amount || 0) + Number(c.commission_home_amount || 0),0);
    const net = income - washerPaid - expenseTotal;
    const money = value => formatoPrecio(Number(value) || 0);
    document.getElementById("ccw-finance-income").textContent = money(income);
    document.getElementById("ccw-finance-income-count").textContent = `${paidPayments.length} cobros confirmados`;
    document.getElementById("ccw-finance-washer-paid").textContent = money(washerPaid);
    document.getElementById("ccw-finance-washer-count").textContent = `${paidCommissions.length} comisiones pagadas`;
    document.getElementById("ccw-finance-expenses").textContent = money(expenseTotal);
    document.getElementById("ccw-finance-expense-count").textContent = `${rangeExpenses.length} gastos registrados`;
    document.getElementById("ccw-finance-net").textContent = money(net);
    document.getElementById("ccw-finance-pending").textContent = money(pending);
    document.getElementById("ccw-finance-pending-count").textContent = `${pendingCommissions.length} comisiones pendientes · no descontadas de caja`;
    const weeks = new Map();
    const add = (date, key, amount) => {
      if (!date) return;
      const monday = lunesSemanaFinanzas(date);
      if (!weeks.has(monday)) weeks.set(monday,{income:0,washer:0,expenses:0});
      weeks.get(monday)[key] += amount;
    };
    paidPayments.forEach(p => add(fechaPanamaFinanzas(p.confirmed_at || p.recorded_at),"income",Number(p.amount)||0));
    paidCommissions.forEach(c => add(fechaPanamaFinanzas(c.paid_at),"washer",Number(c.commission_amount||0)+Number(c.commission_home_amount||0)));
    rangeExpenses.forEach(e => add(e.expense_date,"expenses",Number(e.amount)||0));
    const weekly = [...weeks.entries()].sort((a,b)=>b[0].localeCompare(a[0]));
    document.getElementById("ccw-finance-weekly").innerHTML = weekly.map(([monday,v]) => {
      const end = fechaDesdeDiaFinanzas(monday); end.setDate(end.getDate()+6);
      const sunday = `${end.getFullYear()}-${String(end.getMonth()+1).padStart(2,"0")}-${String(end.getDate()).padStart(2,"0")}`;
      const balance = v.income-v.washer-v.expenses;
      return `<tr><td style="padding:9px;border-top:1px solid #e0e8e2">${escaparHTML(monday)} a ${escaparHTML(sunday)}</td><td style="padding:9px;border-top:1px solid #e0e8e2">${money(v.income)}</td><td style="padding:9px;border-top:1px solid #e0e8e2">${money(v.washer)}</td><td style="padding:9px;border-top:1px solid #e0e8e2">${money(v.expenses)}</td><td style="padding:9px;border-top:1px solid #e0e8e2;font-weight:bold">${money(balance)}</td></tr>`;
    }).join("") || '<tr><td colspan="5" style="padding:12px">No hay movimientos en este período.</td></tr>';
    const methodNames = {efectivo:"Efectivo",yappy:"Yappy",ach:"ACH",tarjeta:"Tarjeta",otro:"Otro"};
    list.innerHTML = rangeExpenses.map(row => `<article style="background:white;border:1px solid #d8e2dc;border-radius:9px;padding:12px;display:grid;gap:5px"><div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><strong>${escaparHTML(CCW_EXPENSE_CATEGORIES[row.category]||row.category)}</strong><strong>${money(row.amount)}</strong></div><div style="font-size:13px;color:#52655a">${escaparHTML(row.expense_date)} · ${escaparHTML(methodNames[row.payment_method]||row.payment_method||"")}</div><div>${escaparHTML(row.description||"")}</div>${row.vendor?`<div><strong>Proveedor:</strong> ${escaparHTML(row.vendor)}</div>`:""}${row.reference?`<div><strong>Referencia/comprobante:</strong> ${escaparHTML(row.reference)}</div>`:""}</article>`).join("") || "<p>Todavía no hay gastos registrados en este período.</p>";
    message.textContent = `Período ${from} a ${to}. Disponible calculado con movimientos reales: ${money(net)}.`;
  } catch (error) {
    message.textContent = error.message || "No se pudo cargar el resumen financiero.";
  }
}

async function guardarGastoFinanzasAdmin(event) {
  event.preventDefault();
  const form = document.getElementById("ccw-finance-expense-form");
  const button = document.getElementById("ccw-finance-save");
  const message = document.getElementById("ccw-finance-message");
  if (!form || !button || !message) return;
  const expense = {
    expense_date: document.getElementById("ccw-finance-date").value,
    category: document.getElementById("ccw-finance-category").value,
    description: document.getElementById("ccw-finance-description").value.trim(),
    vendor: document.getElementById("ccw-finance-vendor").value.trim() || null,
    amount: Number(document.getElementById("ccw-finance-amount").value),
    payment_method: document.getElementById("ccw-finance-method").value,
    reference: document.getElementById("ccw-finance-reference").value.trim() || null
  };
  if (!expense.expense_date || !expense.category || !expense.description || !Number.isFinite(expense.amount) || expense.amount <= 0 || !expense.payment_method) {
    message.textContent = "Completa fecha, categoría, descripción, importe y método de pago. El importe debe ser mayor que cero.";
    return;
  }
  button.disabled = true;
  message.textContent = "Guardando gasto…";
  try {
    const saved = await solicitudFinanzasAdmin("finance_expenses", {
      method: "POST",
      body: JSON.stringify(expense)
    });
    if (!Array.isArray(saved) || !saved[0]?.id) throw new Error("Supabase no confirmó el registro del gasto.");
    form.reset();
    document.getElementById("ccw-finance-date").value = fechaHoyPanamaFinanzas();
    message.textContent = "Gasto guardado correctamente.";
    await cargarGastosFinanzasAdmin();
  } catch (error) {
    message.textContent = error.message || "No se pudo guardar el gasto.";
  } finally {
    button.disabled = false;
  }
}

function mostrarPanelAdmin(profile) {
  window.ccwAdminProfileCache = profile;
  estiloBase();
  document.body.innerHTML = `
    ${cabecera("Panel administrativo")}
    <style>
      .ccw-admin-layout{width:calc(100% - 2 * (clamp(54px,7.5vw,132px) + 18px));max-width:1440px;box-sizing:border-box;margin:0 auto;padding:20px;display:grid;grid-template-columns:245px minmax(0,1fr);gap:20px;align-items:start}
      .ccw-admin-sidebar{position:sticky;top:12px;background:#10251d;color:white;border-radius:14px;padding:14px;display:grid;gap:7px}
      .ccw-admin-nav{display:flex;align-items:center;gap:10px;width:100%;text-align:left;padding:12px;border:0;border-radius:8px;background:transparent;color:white;font-size:14px;font-weight:700;cursor:pointer}
      .ccw-admin-nav[aria-current="page"]{background:#18764e}
      .ccw-admin-content{min-width:0;display:grid;gap:14px}
      .ccw-admin-section{min-width:0}
      @media(max-width:760px){.ccw-admin-layout{width:100%;max-width:none;margin:0 auto;grid-template-columns:1fr;padding:12px}.ccw-admin-sidebar{position:static}.ccw-admin-nav-wrap{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px}.ccw-admin-nav{font-size:12px;padding:10px 8px}.ccw-admin-content{gap:12px}}
      </style>
      <div class="ccw-admin-layout">
      <aside class="ccw-admin-sidebar"><strong style="padding:8px 10px;font-size:16px">MENÚ ADMINISTRATIVO</strong><nav class="ccw-admin-nav-wrap" style="display:grid;gap:5px">
      <button class="ccw-admin-nav" data-admin-section="reservas" aria-current="page">▦ Reservas de clientes</button>
      <button class="ccw-admin-nav" data-admin-section="clientes">♧ Agenda de clientes</button>
      <button class="ccw-admin-nav" data-admin-section="comisiones">＄ Comisiones</button>
      <button class="ccw-admin-nav" data-admin-section="finanzas">▤ Finanzas</button>
      <button class="ccw-admin-nav" data-admin-section="certificados">🎁 Certificados</button>
      <button class="ccw-admin-nav" data-admin-section="lavadores">♙ Registro de lavadores</button>
      <button class="ccw-admin-nav" data-admin-section="jornadas">◷ Jornada y disponibilidad</button>
      <button class="ccw-admin-nav" data-admin-section="pin">⚿ Generar PIN</button>
      <button class="ccw-admin-nav" data-admin-section="notificaciones">♧ Notificaciones</button>
      </nav><button id="ccw-logout" type="button" style="padding:11px;border:1px solid #739080;border-radius:8px;background:transparent;color:white;font-weight:bold;cursor:pointer">Cerrar sesión</button><button id="ccw-home" type="button" style="padding:11px;border:0;border-radius:8px;background:#e8f2ec;color:#183126;font-weight:bold;cursor:pointer">Volver al inicio</button></aside>
      <main class="ccw-admin-content">
      <header style="background:white;border:1px solid #d8e2dc;border-radius:12px;padding:16px"><h2 style="margin:0 0 6px">Bienvenida, ${escaparHTML(profile.full_name || "Administradora")}</h2><p style="margin:0">Sesión autenticada como administradora.</p></header>
      <section id="ccw-admin-notificaciones" class="ccw-admin-section" style="display:grid;gap:10px;background:#fff8e8;border-radius:12px;padding:16px">
        <h3 style="margin:0">Notificaciones en este teléfono</h3>
        <p style="margin:0">Activa las alertas de nuevas reservas y compras de certificados en este teléfono.</p>
        <button id="ccw-push-enable" type="button" style="padding:12px;background:#18764e;color:white;border:0;border-radius:8px;font-weight:bold">Activar notificaciones</button>
        <p id="ccw-push-message" role="status" style="margin:0"></p>
      </section>
      <section id="ccw-admin-comisiones" class="ccw-admin-section" style="display:grid;gap:10px;background:#fff;border:1px solid #d8e2dc;border-radius:12px;padding:16px">
        <h3 style="margin:0">Comisiones de lavadores · 40 %</h3>
        <p style="margin:0">Las comisiones se generan al terminar el servicio. Solo pasan a «A pagar» cuando el pago confirmado cubre el total de la reserva.</p>
        <button id="ccw-commissions-refresh" type="button" style="padding:12px;background:#18764e;color:white;border:0;border-radius:8px;font-weight:bold">Actualizar comisiones</button>
        <p id="ccw-commissions-message" role="status" style="margin:0"></p>
        <div id="ccw-commissions-summary" style="display:grid;gap:6px"></div>
        <div id="ccw-commissions-list" style="display:grid;gap:8px"></div>
      </section>
      <section id="ccw-admin-finanzas" class="ccw-admin-section" style="display:grid;gap:12px;background:#edf5ef;border-radius:12px;padding:16px">
        <h3 style="margin:0">Finanzas · EL CAIMÁN CAR WASH</h3>
        <p style="margin:0">Resumen de cobros confirmados, comisiones efectivamente pagadas a lavadores y gastos operativos registrados. Las comisiones pendientes se muestran por separado y no se descuentan de caja hasta pagarse.</p>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px">
          <article style="background:white;border:1px solid #d8e2dc;border-radius:10px;padding:14px"><small>Ingresos cobrados</small><strong id="ccw-finance-income" style="display:block;font-size:25px;color:#18764e">$0.00</strong><small id="ccw-finance-income-count"></small></article>
          <article style="background:white;border:1px solid #d8e2dc;border-radius:10px;padding:14px"><small>Pagos a lavadores</small><strong id="ccw-finance-washer-paid" style="display:block;font-size:25px">$0.00</strong><small id="ccw-finance-washer-count"></small></article>
          <article style="background:white;border:1px solid #d8e2dc;border-radius:10px;padding:14px"><small>Gastos operativos</small><strong id="ccw-finance-expenses" style="display:block;font-size:25px">$0.00</strong><small id="ccw-finance-expense-count"></small></article>
          <article style="background:#10251d;border:1px solid #10251d;border-radius:10px;padding:14px;color:white"><small>Disponible para la empresa</small><strong id="ccw-finance-net" style="display:block;font-size:25px;color:#bce8cb">$0.00</strong><small>Ingresos menos pagos y gastos</small></article>
        </div>
        <article style="background:#fff8e8;border:1px solid #ead9ad;border-radius:10px;padding:14px">
          <strong>Comisiones pendientes de pago</strong><strong id="ccw-finance-pending" style="display:block;font-size:23px">$0.00</strong>
          <small id="ccw-finance-pending-count">No se descuentan del disponible hasta registrar el pago.</small>
        </article>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;background:white;border:1px solid #d8e2dc;border-radius:10px;padding:12px">
          <label>Desde<input id="ccw-finance-from" type="date" value="2026-10-17" style="display:block;width:100%;box-sizing:border-box;padding:10px;margin-top:5px"></label>
          <label>Hasta<input id="ccw-finance-to" type="date" style="display:block;width:100%;box-sizing:border-box;padding:10px;margin-top:5px"></label>
          <button id="ccw-finance-refresh" type="button" style="align-self:end;padding:11px;background:#18764e;color:white;border:0;border-radius:8px;font-weight:bold">Actualizar resumen</button>
        </div>
        <p id="ccw-finance-message" role="status" style="margin:0">Consultando movimientos reales…</p>
        <h4 style="margin:4px 0">Resumen semanal · lunes a domingo</h4>
        <div style="overflow-x:auto;background:white;border:1px solid #d8e2dc;border-radius:10px">
          <table style="width:100%;border-collapse:collapse;min-width:690px">
            <thead><tr style="background:#eaf2ec;text-align:left"><th style="padding:9px">Semana</th><th style="padding:9px">Cobrado</th><th style="padding:9px">Lavadores pagados</th><th style="padding:9px">Gastos</th><th style="padding:9px">Disponible</th></tr></thead>
            <tbody id="ccw-finance-weekly"><tr><td colspan="5" style="padding:12px">Cargando…</td></tr></tbody>
          </table>
        </div>
        <h4 style="margin:4px 0">Registrar gasto operativo</h4>
        <form id="ccw-finance-expense-form" style="display:grid;gap:10px;background:white;border:1px solid #d8e2dc;border-radius:10px;padding:14px">
          <label>Fecha<input id="ccw-finance-date" type="date" required style="display:block;width:100%;box-sizing:border-box;padding:11px;margin-top:5px"></label>
          <label>Categoría<select id="ccw-finance-category" required style="display:block;width:100%;box-sizing:border-box;padding:11px;margin-top:5px">
            <option value="">Selecciona una categoría</option><option value="productos_quimicos">Productos químicos</option><option value="agua">Agua</option><option value="electricidad">Electricidad</option><option value="mantenimiento">Mantenimiento</option><option value="salarios">Salarios</option><option value="alquiler">Alquiler</option><option value="equipos">Equipos</option><option value="transporte">Transporte</option><option value="otros">Otros</option>
          </select></label>
          <label>Descripción<input id="ccw-finance-description" type="text" maxlength="500" required placeholder="Detalle del gasto" style="display:block;width:100%;box-sizing:border-box;padding:11px;margin-top:5px"></label>
          <label>Proveedor<input id="ccw-finance-vendor" type="text" maxlength="180" placeholder="Nombre del proveedor (opcional)" style="display:block;width:100%;box-sizing:border-box;padding:11px;margin-top:5px"></label>
          <label>Importe (USD)<input id="ccw-finance-amount" type="number" min="0.01" step="0.01" required placeholder="0.00" style="display:block;width:100%;box-sizing:border-box;padding:11px;margin-top:5px"></label>
          <label>Método de pago<select id="ccw-finance-method" required style="display:block;width:100%;box-sizing:border-box;padding:11px;margin-top:5px"><option value="">Selecciona un método</option><option value="yappy">Yappy</option><option value="ach">ACH</option><option value="efectivo">Efectivo</option><option value="tarjeta">Tarjeta</option><option value="otro">Otro</option></select></label>
          <label>Referencia o comprobante<input id="ccw-finance-reference" type="text" maxlength="500" placeholder="Número de transacción, folio o enlace (opcional)" style="display:block;width:100%;box-sizing:border-box;padding:11px;margin-top:5px"></label>
          <button id="ccw-finance-save" type="submit" style="padding:13px;background:#18764e;color:white;border:0;border-radius:8px;font-weight:bold">Guardar gasto</button>
        </form>
        <h4 style="margin:4px 0">Historial de gastos registrados</h4>
        <div id="ccw-finance-expenses-list" style="display:grid;gap:8px"><p>El historial se mostrará al consultar Finanzas.</p></div>
      </section>
      <section id="ccw-admin-certificados" class="ccw-admin-section" style="display:grid;gap:12px;background:#edf5ef;border-radius:12px;padding:16px">
        <h3 style="margin:0">Certificados de regalo</h3>
        <p style="margin:0">Revisa los comprobantes de Yappy, aprueba o rechaza pagos y canjea códigos válidos.</p>
        <button id="ccw-gift-refresh" type="button" style="padding:11px;background:#18764e;color:white;border:0;border-radius:8px;font-weight:bold">Actualizar certificados</button>
        <p id="ccw-gift-admin-message" role="status"></p>
        <div id="ccw-gift-admin-list" style="display:grid;gap:10px"></div>
        <hr style="width:100%;border:0;border-top:1px solid #d0ded5">
        <h4 style="margin:0">Canjear certificado</h4>
        <form id="ccw-gift-redeem-form" style="display:grid;gap:9px;background:white;padding:14px;border-radius:10px">
          <label>Código único<input id="ccw-gift-redeem-code" required placeholder="CAI-XXXXXXXXXX" style="display:block;width:100%;box-sizing:border-box;padding:11px;margin-top:5px"></label>
          <label>Servicio que se canjea<input id="ccw-gift-redeem-service" required placeholder="Ej. Lavada básica" style="display:block;width:100%;box-sizing:border-box;padding:11px;margin-top:5px"></label>
          <label>Tipo de vehículo<select id="ccw-gift-redeem-vehicle" required style="display:block;width:100%;box-sizing:border-box;padding:11px;margin-top:5px"><option value="">Selecciona</option><option value="sedan">Sedán</option><option value="suv">SUV</option><option value="4x4">4x4</option><option value="pickup">Pickup</option></select></label>
          <label>Observaciones<input id="ccw-gift-redeem-notes" placeholder="Opcional" style="display:block;width:100%;box-sizing:border-box;padding:11px;margin-top:5px"></label>
          <button type="submit" style="padding:12px;background:#18764e;color:white;border:0;border-radius:8px;font-weight:bold">Validar y canjear</button>
        </form>
      </section>
      <section id="ccw-admin-reservas" class="ccw-admin-section" style="display:grid;gap:12px;background:#edf5ef;border-radius:12px;padding:16px">
        <h3 style="margin:0">Reservas de clientes</h3>
        <p style="margin:0">Consulta los datos del cliente, el código, el servicio, el precio y el horario asignado.</p>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px">
          <input id="ccw-reservas-search" type="search" placeholder="Buscar código, cliente o placa" style="padding:11px;border:1px solid #b9c9bf;border-radius:8px;min-width:0">
          <select id="ccw-reservas-filter" style="padding:11px;border:1px solid #b9c9bf;border-radius:8px"><option value="todos">Todos los estados</option><option value="pendientes">Pendientes</option><option value="completadas">Completadas</option><option value="canceladas">Canceladas</option></select>
          <select id="ccw-reservas-page-size" style="padding:11px;border:1px solid #b9c9bf;border-radius:8px"><option value="10">10 por página</option><option value="20">20 por página</option><option value="50">50 por página</option></select>
        </div>
        <button id="ccw-reservas-refresh" type="button" style="padding:12px;background:#18764e;color:white;border:0;border-radius:8px;font-weight:bold">Actualizar reservas</button>
        <p id="ccw-reservas-message" role="status" style="margin:0">Pulsa Actualizar reservas para consultar las citas.</p>
        <div id="ccw-reservas-lista" style="display:grid;gap:10px"></div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap"><small id="ccw-reservas-pagination-info" role="status"></small><div style="display:flex;align-items:center;gap:8px"><button id="ccw-reservas-prev" type="button" style="padding:9px 12px" disabled>Anterior</button><strong id="ccw-reservas-page" style="font-size:12px">Página 1</strong><button id="ccw-reservas-next" type="button" style="padding:9px 12px">Siguiente</button></div></div>
      </section>
      <section id="ccw-admin-lavadores" class="ccw-admin-section" style="display:grid;gap:10px;background:#fff;border-radius:12px;padding:16px">
        <h3 style="margin:0">Registro de lavadores</h3>
        <label>Nombre completo<input id="ccw-new-washer-name" maxlength="120" style="display:block;width:100%;box-sizing:border-box;padding:10px;margin-top:5px"></label>
        <label>Fecha de ingreso<input id="ccw-new-washer-date" type="date" style="display:block;width:100%;box-sizing:border-box;padding:10px;margin-top:5px"></label>
        <label>Observaciones<textarea id="ccw-new-washer-notes" style="display:block;width:100%;box-sizing:border-box;padding:10px;margin-top:5px"></textarea></label>
        <button id="ccw-create-washer" type="button" style="padding:12px;background:#18764e;color:white;border:0;border-radius:8px;font-weight:bold">Registrar lavador</button>
        <button id="ccw-refresh-washers" type="button" style="padding:12px">Actualizar lista de lavadores</button>
        <p id="ccw-washers-message" role="status"></p><div id="ccw-washers-list" style="display:grid;gap:8px"></div>
      </section>
      <section id="ccw-admin-jornadas" class="ccw-admin-section" style="display:grid;gap:10px;background:#fff;border-radius:12px;padding:16px">
        <h3 style="margin:0">Jornadas y disponibilidad</h3>
        <label>Fecha de la jornada<input id="ccw-plan-date" type="date" style="display:block;width:100%;box-sizing:border-box;padding:10px;margin-top:5px"></label>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px"><label>Apertura<input id="ccw-plan-open" type="time" value="07:00" style="display:block;width:100%;box-sizing:border-box;padding:10px;margin-top:5px"></label><label>Cierre<input id="ccw-plan-close" type="time" value="18:00" style="display:block;width:100%;box-sizing:border-box;padding:10px;margin-top:5px"></label></div>
        <label>Notas<textarea id="ccw-plan-notes" style="display:block;width:100%;box-sizing:border-box;padding:10px;margin-top:5px"></textarea></label>
        <p>Marca los lavadores disponibles y establece su horario individual.</p><div id="ccw-plan-washer-list" style="display:grid;gap:10px"></div>
        <button id="ccw-publish-plan" type="button" style="padding:12px;background:#18764e;color:white;border:0;border-radius:8px;font-weight:bold">Publicar jornada</button>
        <p id="ccw-plan-message" role="status"></p>
        <div style="display:grid;gap:8px;background:#f1f6f2;border:1px solid #d8e4dc;border-radius:10px;padding:12px">
          <strong>Historial de jornadas publicadas</strong>
          <label for="ccw-plan-history-date">Consultar una fecha específica (opcional)
            <input id="ccw-plan-history-date" type="date" style="display:block;width:100%;box-sizing:border-box;padding:10px;margin-top:5px">
          </label>
          <button id="ccw-refresh-plans" type="button" style="padding:12px;background:#18764e;color:white;border:0;border-radius:8px;font-weight:700">Consultar jornadas publicadas</button>
          <small id="ccw-plans-hint" style="color:#52655a">El historial no se carga automáticamente. Al consultar, verás las últimas 3 jornadas o la fecha que selecciones.</small>
          <div id="ccw-plans-list" style="display:grid;gap:8px"><p style="margin:0">Pulsa «Consultar jornadas publicadas» para ver el historial.</p></div>
        </div>
      </section>
      <section id="ccw-admin-clientes" class="ccw-admin-section" style="display:grid;gap:12px;background:#edf5ef;border-radius:12px;padding:16px">
        <h3 style="margin:0">Agenda privada de clientes</h3>
        <p style="margin:0">Directorio interno de administración. Los datos no se muestran en la reserva pública.</p>
        <input id="ccw-customer-search" type="search" placeholder="Buscar por nombre, teléfono, dirección o placa" style="padding:12px">
        <button id="ccw-customer-import" type="button" style="padding:12px;background:#18764e;color:white;border:0;border-radius:8px;font-weight:700">Importar clientes de reservas anteriores</button>
        <p id="ccw-customer-import-message" role="status" style="margin:0"></p>
        <div id="ccw-customer-results" style="display:grid;gap:8px"><p>Consulta el directorio para comenzar.</p></div>
        <hr style="border:0;border-top:1px solid #d5e3d9;width:100%">
        <h4 id="ccw-customer-form-title" style="margin:0">Registrar cliente</h4>
        <form id="ccw-customer-form" style="display:grid;gap:10px">
          <input id="ccw-customer-id" type="hidden">
          <label>Nombre completo<input id="ccw-dir-name" required maxlength="120" style="display:block;width:100%;padding:11px"></label>
          <label>Teléfono<input id="ccw-dir-phone" required maxlength="30" style="display:block;width:100%;padding:11px"></label>
          <label>Correo electrónico<input id="ccw-dir-email" type="email" maxlength="254" style="display:block;width:100%;padding:11px"></label>
          <label>Dirección / número de casa<input id="ccw-dir-address" required maxlength="250" style="display:block;width:100%;padding:11px"></label>
          <fieldset style="display:grid;gap:8px;border:1px solid #d7e1da;padding:12px;border-radius:10px">
            <legend>Vehículo principal (opcional)</legend>
            <label>Vehículos (uno por línea: placa | tipo)<textarea id="ccw-dir-vehicles" rows="3" placeholder="ABC123 | sedan&#10;XYZ456 | suv" style="display:block;width:100%;padding:11px"></textarea></label>
          </fieldset>
          <div style="display:flex;gap:8px;flex-wrap:wrap"><button type="submit" style="flex:1;padding:12px;background:#18764e;color:white;border:0">Guardar cliente</button><button id="ccw-customer-clear" type="button" style="padding:12px">Limpiar</button></div>
        </form>
        <p id="ccw-customer-message" role="status"></p>
      </section>
      <section id="ccw-admin-pin" class="ccw-admin-section" style="display:grid;gap:10px;background:white;border:1px solid #d8e2dc;border-radius:12px;padding:16px"><h3 style="margin:0">Generar PIN</h3>
      <label for="ccw-washer">Seleccionar lavador</label>
      <select id="ccw-washer" style="padding:12px">
        <option value="">Cargando lavadores…</option>
      </select>
      <label for="ccw-pin-date">Fecha de la jornada para el PIN
        <input id="ccw-pin-date" type="date" required style="display:block;width:100%;box-sizing:border-box;padding:10px;margin-top:5px">
      </label>
      ${boton("Generar PIN para esta fecha", "ccw-generate-pin")}
      <button id="ccw-revoke-pin" type="button" style="padding:12px;background:#a52828;color:white;border:0;border-radius:8px;font-weight:bold">Revocar PIN de esta fecha</button>
      <p id="ccw-pin-message" role="status"></p></section>
      </main></div>`;

  const adminSectionIds = { reservas: "ccw-admin-reservas", clientes: "ccw-admin-clientes", comisiones: "ccw-admin-comisiones", finanzas: "ccw-admin-finanzas", certificados: "ccw-admin-certificados", lavadores: "ccw-admin-lavadores", jornadas: "ccw-admin-jornadas", pin: "ccw-admin-pin", notificaciones: "ccw-admin-notificaciones" };
  function seleccionarSeccionAdmin(key) {
    Object.entries(adminSectionIds).forEach(([name, id]) => { const section = document.getElementById(id); if (section) section.style.display = name === key ? "grid" : "none"; });
    document.querySelectorAll("[data-admin-section]").forEach(btn => { if (btn.dataset.adminSection === key) btn.setAttribute("aria-current", "page"); else btn.removeAttribute("aria-current"); });
  }
  document.querySelectorAll("[data-admin-section]").forEach(btn => btn.addEventListener("click", () => {
    seleccionarSeccionAdmin(btn.dataset.adminSection);
    if (btn.dataset.adminSection === "clientes") buscarClientesDirectorioAdmin();
    if (btn.dataset.adminSection === "finanzas") cargarGastosFinanzasAdmin();
    if (btn.dataset.adminSection === "certificados") cargarCertificadosAdmin();
  }));
  document.getElementById("ccw-reservas-search").addEventListener("input", () => { ccwReservasPagina = 1; mostrarReservasAdmin(ccwReservasCache); });
  document.getElementById("ccw-reservas-filter").addEventListener("change", () => { ccwReservasPagina = 1; mostrarReservasAdmin(ccwReservasCache); });
  document.getElementById("ccw-reservas-page-size").addEventListener("change", () => { ccwReservasPagina = 1; mostrarReservasAdmin(ccwReservasCache); });
  document.getElementById("ccw-reservas-prev").onclick = () => { ccwReservasPagina = Math.max(1, ccwReservasPagina - 1); mostrarReservasAdmin(ccwReservasCache); };
  document.getElementById("ccw-reservas-next").onclick = () => { ccwReservasPagina++; mostrarReservasAdmin(ccwReservasCache); };
  seleccionarSeccionAdmin("reservas");
  document.getElementById("ccw-finance-expense-form").addEventListener("submit", guardarGastoFinanzasAdmin);
  document.getElementById("ccw-finance-refresh").onclick = cargarGastosFinanzasAdmin;
  document.getElementById("ccw-gift-refresh").onclick = cargarCertificadosAdmin;
  document.getElementById("ccw-gift-redeem-form").addEventListener("submit", canjearCertificadoAdmin);
  document.getElementById("ccw-customer-search").addEventListener("input", () => { ccwCustomerDirectoryPage = 1; buscarClientesDirectorioAdmin(); });
  document.getElementById("ccw-customer-import").onclick = importarClientesDesdeReservasAdmin;
  document.getElementById("ccw-customer-form").addEventListener("submit", guardarClienteDirectorioAdmin);
  document.getElementById("ccw-customer-clear").onclick = limpiarFormularioClienteAdmin;


  const partesFechaPanama = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Panama", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date());
  const partesHoy = Object.fromEntries(partesFechaPanama.map(parte => [parte.type, parte.value]));
  const fechaLocal = `${partesHoy.year}-${partesHoy.month}-${partesHoy.day}`;
  document.getElementById("ccw-new-washer-date").value = fechaLocal;
  document.getElementById("ccw-plan-date").value = fechaLocal;
  document.getElementById("ccw-pin-date").value = fechaLocal;
  document.getElementById("ccw-finance-to").value = fechaLocal;
  document.getElementById("ccw-finance-date").value = fechaLocal;
  document.getElementById("ccw-create-washer").onclick = async () => {
    const msg = document.getElementById("ccw-washers-message");
    const name = document.getElementById("ccw-new-washer-name").value.trim();
    if (!name) { msg.textContent = "Escribe el nombre del lavador."; return; }
    try { await llamarAdminLavador({ action: "create_washer", full_name: name, hired_at: document.getElementById("ccw-new-washer-date").value || fechaLocal, notes: document.getElementById("ccw-new-washer-notes").value }); document.getElementById("ccw-new-washer-name").value = ""; document.getElementById("ccw-new-washer-notes").value = ""; msg.textContent = "Lavador registrado."; await cargarLavadoresAdmin(); } catch(e) { msg.textContent = e.message; }
  };
  document.getElementById("ccw-refresh-washers").onclick = cargarLavadoresAdmin;
  document.getElementById("ccw-publish-plan").onclick = publicarJornadaAdmin;
  document.getElementById("ccw-refresh-plans").onclick = cargarJornadasAdmin;
  document.getElementById("ccw-plan-date").addEventListener("change", cargarDisponibilidadJornadaAdmin);
  document.getElementById("ccw-plan-history-date").addEventListener("change", () => {
    const hint = document.getElementById("ccw-plans-hint");
    if (hint) hint.textContent = "Fecha seleccionada. Pulsa «Consultar jornadas publicadas» para buscar ese día.";
  });
  cargarLavadoresAdmin();

  document.getElementById("ccw-push-enable").onclick = activarNotificacionesAdmin;
  document.getElementById("ccw-reservas-refresh").onclick = actualizarReservasAdmin;
  document.getElementById("ccw-commissions-refresh").onclick = actualizarComisionesAdmin;
  actualizarComisionesAdmin();
  actualizarReservasAdmin();

  document.getElementById("ccw-generate-pin").onclick = async event => {
    const button = event.currentTarget;
    const message = document.getElementById("ccw-pin-message");
    button.disabled = true;
    message.textContent = "Solicitando PIN…";
    try {
      const planDate = document.getElementById("ccw-pin-date").value;
      if (!planDate) throw new Error("Selecciona la fecha para la que deseas generar el PIN.");
      const result = await generarPinLavador(document.getElementById("ccw-washer").value, planDate);
      message.textContent = result.pin
        ? `PIN generado para ${result.pin_date || planDate}: ${result.pin}. Entrégalo al lavador de forma privada.`
        : "La función no devolvió un PIN.";
    } catch (error) {
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };

  document.getElementById("ccw-revoke-pin").onclick = async event => {
    const button = event.currentTarget;
    const washerId = document.getElementById("ccw-washer").value;
    const selector = document.getElementById("ccw-washer");
    const washerName = selector.options[selector.selectedIndex]?.text || "el lavador seleccionado";
    const message = document.getElementById("ccw-pin-message");
    if (!washerId) {
      message.textContent = "Selecciona un lavador activo.";
      return;
    }
    const planDate = document.getElementById("ccw-pin-date").value;
    if (!planDate) {
      message.textContent = "Selecciona la fecha del PIN que deseas revocar.";
      return;
    }
    if (!confirm(`¿Revocar el PIN de ${washerName} para la fecha ${planDate}? También se cerrarán sus sesiones de esa fecha.`)) return;
    button.disabled = true;
    message.textContent = "Revocando PIN…";
    try {
      const result = await llamarAdminLavador({ action: "revoke_pin", washer_id: washerId, plan_date: planDate });
      message.textContent = result.message || `PIN de ${planDate} revocado. Para permitir otro acceso, genera un PIN nuevo para esa fecha.`;
    } catch (error) {
      message.textContent = error.message || "No se pudo revocar el PIN.";
    } finally {
      button.disabled = false;
    }
  };

  document.getElementById("ccw-logout").onclick = () => {
    cerrarSesion();
    mostrarInicio();
  };
  document.getElementById("ccw-home").onclick = () => mostrarInicio();
}

function guardarSesionLavador(token, expiresAt, name) {
  sessionStorage.setItem("ccw_washer_session", token);
  sessionStorage.setItem("ccw_washer_expiry", expiresAt);
  sessionStorage.setItem("ccw_washer_name", name || "Lavador");
}

function borrarSesionLavador() {
  sessionStorage.removeItem("ccw_washer_session");
  sessionStorage.removeItem("ccw_washer_expiry");
  sessionStorage.removeItem("ccw_washer_name");
}

function mostrarLoginLavador(message = "") {
  estiloBase();
  borrarSesionLavador();
  document.body.innerHTML = `
    ${cabecera("Acceso del lavador")}
    <main style="max-width:420px;margin:35px auto;padding:22px">
      <form id="ccw-pin-form" style="display:grid;gap:14px">
        <p>Introduce únicamente el PIN diario que te entregó la administración.</p>
        <label for="ccw-pin">PIN de 4 dígitos</label>
        <input id="ccw-pin" type="password" inputmode="numeric" pattern="[0-9]{4}"
          maxlength="4" autocomplete="one-time-code" required
          style="padding:14px;font-size:24px;letter-spacing:8px;text-align:center">
        <button type="submit" style="padding:13px;background:#18764e;color:white;border:0;border-radius:8px">Entrar</button>
        <p id="ccw-washer-message" role="status">${escaparHTML(message)}</p>
        <button id="ccw-washer-back" type="button">Volver al inicio</button>
      </form>
    </main>`;

  document.getElementById("ccw-washer-back").onclick = () => mostrarInicio();
  document.getElementById("ccw-pin-form").onsubmit = async event => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    const output = document.getElementById("ccw-washer-message");
    const pin = document.getElementById("ccw-pin").value.trim();
    if (!/^\d{4}$/.test(pin)) {
      output.textContent = "Introduce exactamente 4 dígitos.";
      return;
    }
    button.disabled = true;
    output.textContent = "Validando PIN…";
    try {
      const result = await llamarFuncion({ action: "validate_pin", pin });
      if (!result.session_token || !result.expires_at) {
        throw new Error("El servidor no devolvió una sesión válida.");
      }
      guardarSesionLavador(result.session_token, result.expires_at, result.washer_name);
      await cargarTrabajosLavador();
    } catch (error) {
      output.textContent = error.message || "No se pudo validar el PIN.";
    } finally {
      button.disabled = false;
    }
  };
}

function leerArchivoDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("No se pudo leer la fotografía."));
    reader.readAsDataURL(file);
  });
}

async function comprimirFoto(dataUrl) {
  const image = new Image();
  image.src = dataUrl;
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new Error("No se pudo abrir la fotografía."));
  });
  const maxSide = 1600;
  const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No se pudo preparar la fotografía.");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const compressed = canvas.toDataURL("image/jpeg", 0.78);
  if (compressed.length > 2_000_000) throw new Error("La fotografía sigue siendo demasiado grande. Toma otra con menor resolución.");
  return compressed;
}

async function cargarTrabajosLavador() {
  const token = sessionStorage.getItem("ccw_washer_session");
  const expiry = sessionStorage.getItem("ccw_washer_expiry");
  const name = sessionStorage.getItem("ccw_washer_name") || "Lavador";

  if (!token || !expiry || Date.parse(expiry) <= Date.now()) {
    borrarSesionLavador();
    mostrarLoginLavador("La sesión venció. Introduce el PIN diario nuevamente.");
    return;
  }

  estiloBase();
  document.body.innerHTML = `
    ${cabecera("Mis trabajos")}
    <main style="max-width:620px;margin:32px auto;padding:20px;display:grid;gap:14px">
      <h2>Hola, ${escaparHTML(name)}</h2>
      <p id="ccw-jobs-message" role="status">Consultando tus trabajos…</p>
      <section id="ccw-jobs" style="display:grid;gap:12px"></section>
      <h3>Mis comisiones</h3>
<section id="ccw-commissions" style="display:grid;gap:12px">
  <p>Consultando tus comisiones…</p>
</section>
<button id="ccw-refresh-commissions" type="button" style="padding:12px">
  Actualizar comisiones
</button>
      <button id="ccw-refresh-jobs" type="button" style="padding:12px">Actualizar trabajos</button>
      <button id="ccw-washer-logout" type="button" style="padding:12px">Cerrar sesión</button>
    </main>`;

  document.getElementById("ccw-refresh-jobs").onclick = cargarTrabajosLavador;

  // Conectar el botón después de crear el panel del lavador.
  const botonComisiones = document.getElementById("ccw-refresh-commissions");
  if (botonComisiones) botonComisiones.onclick = cargarComisionesLavador;
  // Consultar las comisiones al abrir o actualizar el panel.
  cargarComisionesLavador();

  document.getElementById("ccw-washer-logout").onclick = () => {
    borrarSesionLavador();
    mostrarInicio();
  };

  try {
    
    const result = await llamarFuncion({ action: "my_jobs", session_token: token });
    const jobs = Array.isArray(result.jobs) ? result.jobs : [];
    const container = document.getElementById("ccw-jobs");
    document.getElementById("ccw-jobs-message").textContent =
      jobs.length ? `Tienes ${jobs.length} trabajo(s) pendiente(s).`
                  : "No tienes trabajos pendientes. Los servicios terminados se conservan en el historial administrativo.";

    container.innerHTML = jobs.map(job => {
      const beforeUrl = job.before_photo_url || "";
      const afterUrl = job.after_photo_url || "";
      const beforeDone = Boolean(job.before_photo_path);
      const afterDone = Boolean(job.after_photo_path);
      const canComplete = beforeDone && afterDone;
      const assignmentId = escaparHTML(job.id);
      return `
      <article data-job-id="${assignmentId}" style="background:white;border:1px solid #d7e1da;border-radius:12px;padding:16px;display:grid;gap:10px">
        <strong style="font-size:18px">${escaparHTML(job.service_name || "Servicio asignado")}</strong>
        <p style="margin:0">Estado: <strong>${escaparHTML(job.status || "asignado")}</strong></p>
        <p style="margin:0">Inicio programado: ${escaparHTML(formatearHoraPanama(job.scheduled_start || "Pendiente"))}</p>
        <p style="margin:0">Fin programado: ${escaparHTML(formatearHoraPanama(job.scheduled_end || "Pendiente"))}</p>
        <div style="background:#f4f7f5;border-radius:8px;padding:12px;display:grid;gap:6px">
          <strong>Datos del cliente y ubicación</strong>
          <p style="margin:0"><strong>Cliente:</strong> ${escaparHTML(job.customer_name || "No registrado")}</p>
          <p style="margin:0"><strong>Dirección:</strong> ${escaparHTML(job.customer_address || "No registrada; consulta con administración antes de salir")}</p>
          <p style="margin:0"><strong>Teléfono:</strong> ${escaparHTML(job.customer_phone || "No registrado")}</p>
          <p style="margin:0"><strong>Servicio:</strong> ${escaparHTML(job.service_name || "Servicio")}</p>
          <p style="margin:0"><strong>Vehículo:</strong> ${escaparHTML([job.vehicle_type, job.make, job.model, job.color].filter(Boolean).join(" · ") || "No especificado")}</p>
          <p style="margin:0"><strong>Placa:</strong> ${escaparHTML(job.license_plate || "No registrada")}</p>
          ${job.booking_code ? `<p style="margin:0"><strong>Código de reserva:</strong> ${escaparHTML(job.booking_code)}</p>` : ""}
          ${job.customer_notes ? `<p style="margin:0"><strong>Indicaciones:</strong> ${escaparHTML(job.customer_notes)}</p>` : ""}
          ${job.customer_address ? `<a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(job.customer_address)}" target="_blank" rel="noopener" style="display:inline-block;padding:10px;background:#18764e;color:white;text-align:center;border-radius:7px;text-decoration:none;font-weight:bold">Abrir dirección en el mapa</a>` : ""}
        </div>
        <p style="font-size:12px;color:#52655a;margin:0">Referencia del servicio: ${escaparHTML(job.appointment_vehicle_id)}</p>
        <div style="border-top:1px solid #e2e9e4;padding-top:12px">
          <strong>Fotografías del servicio</strong>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;margin-top:10px">
            <section style="border:1px solid #d7e1da;border-radius:9px;padding:10px;display:grid;gap:8px">
              <strong>Antes del lavado ${beforeDone ? "✓" : "(obligatoria)"}</strong>
              ${beforeUrl ? `<a href="${escaparHTML(beforeUrl)}" target="_blank" rel="noopener"><img src="${escaparHTML(beforeUrl)}" alt="Fotografía antes del lavado" style="width:100%;max-height:220px;object-fit:contain;border-radius:6px"></a>` : `<p style="margin:0;color:#64756c;font-size:13px">Todavía no hay fotografía.</p>`}
              <input type="file" id="ccw-before-${assignmentId}" accept="image/*" capture="environment" aria-label="Tomar fotografía antes del lavado" style="display:none">
              <button type="button" data-open-camera="before" data-job-id="${assignmentId}" style="padding:10px;border:1px solid #b9c9bf;border-radius:7px;background:white;color:#183126">📷 Tomar foto del antes</button>
              <span id="ccw-before-file-${assignmentId}" style="font-size:12px;color:#52655a">En teléfono, este botón abre la cámara; en computadora permite elegir una imagen.</span>
              <button type="button" data-photo-type="before" data-job-id="${assignmentId}" style="padding:10px;border:0;border-radius:7px;background:#e9f2ec;color:#183126">${beforeDone ? "Cambiar foto del antes" : "Guardar foto del antes"}</button>
            </section>
            <section style="border:1px solid #d7e1da;border-radius:9px;padding:10px;display:grid;gap:8px">
              <strong>Después del lavado ${afterDone ? "✓" : "(obligatoria)"}</strong>
              ${afterUrl ? `<a href="${escaparHTML(afterUrl)}" target="_blank" rel="noopener"><img src="${escaparHTML(afterUrl)}" alt="Fotografía después del lavado" style="width:100%;max-height:220px;object-fit:contain;border-radius:6px"></a>` : `<p style="margin:0;color:#64756c;font-size:13px">Todavía no hay fotografía.</p>`}
              <input type="file" id="ccw-after-${assignmentId}" accept="image/*" capture="environment" aria-label="Tomar fotografía después del lavado" style="display:none">
              <button type="button" data-open-camera="after" data-job-id="${assignmentId}" style="padding:10px;border:1px solid #b9c9bf;border-radius:7px;background:white;color:#183126">📷 Tomar foto del después</button>
              <span id="ccw-after-file-${assignmentId}" style="font-size:12px;color:#52655a">En teléfono, este botón abre la cámara; en computadora permite elegir una imagen.</span>
              <button type="button" data-photo-type="after" data-job-id="${assignmentId}" style="padding:10px;border:0;border-radius:7px;background:#e9f2ec;color:#183126">${afterDone ? "Cambiar foto del después" : "Guardar foto del después"}</button>
            </section>
          </div>
        </div>
        <button type="button" data-complete-job="${assignmentId}" ${canComplete ? "" : "disabled"} style="padding:13px;border:0;border-radius:8px;background:${canComplete ? "#18764e" : "#aebbb3"};color:white;font-weight:bold;cursor:${canComplete ? "pointer" : "not-allowed"}">${canComplete ? "Marcar trabajo como terminado" : "Guarda las dos fotografías para finalizar"}</button>
        <p id="ccw-job-message-${assignmentId}" role="status" style="margin:0;font-size:13px"></p>
      </article>`;
    }).join("");

    container.querySelectorAll("button[data-open-camera]").forEach(button => {
      button.addEventListener("click", () => {
        const jobId = button.dataset.jobId;
        const type = button.dataset.openCamera;
        const input = document.getElementById(`ccw-${type}-${jobId}`);
        if (input) input.click();
      });
    });
    container.querySelectorAll('input[type="file"][id^="ccw-before-"], input[type="file"][id^="ccw-after-"]').forEach(input => {
      input.addEventListener("change", () => {
        const match = input.id.match(/^ccw-(before|after)-(.+)$/);
        if (!match) return;
        const [, type, jobId] = match;
        const label = document.getElementById(`ccw-${type}-file-${jobId}`);
        if (label) label.textContent = input.files?.[0]?.name ? `Seleccionada: ${input.files[0].name}` : "No se seleccionó fotografía.";
      });
    });

    container.querySelectorAll("button[data-photo-type]").forEach(button => {
      button.addEventListener("click", async () => {
        const jobId = button.dataset.jobId;
        const type = button.dataset.photoType;
        const input = document.getElementById(`ccw-${type}-${jobId}`);
        const message = document.getElementById(`ccw-job-message-${jobId}`);
        const file = input?.files?.[0];
        if (!file) { message.textContent = `Selecciona o toma primero la fotografía de ${type === "before" ? "antes" : "después"}.`; return; }
        if (!file.type.startsWith("image/")) { message.textContent = "El archivo debe ser una fotografía."; return; }
        button.disabled = true;
        message.textContent = "Preparando y guardando la fotografía…";
        try {
          const rawDataUrl = await leerArchivoDataUrl(file);
          const dataUrl = await comprimirFoto(rawDataUrl);
          await llamarFuncion({ action: "upload_job_photo", session_token: token, assignment_id: jobId, photo_type: type, photo_data_url: dataUrl });
          message.textContent = "Fotografía guardada correctamente.";
          await cargarTrabajosLavador();
        } catch (error) {
          message.textContent = error.message || "No se pudo guardar la fotografía.";
        } finally { button.disabled = false; }
      });
    });

    container.querySelectorAll("button[data-complete-job]").forEach(button => {
      button.addEventListener("click", async () => {
        const jobId = button.dataset.completeJob;
        const message = document.getElementById(`ccw-job-message-${jobId}`);
        if (!confirm("¿Confirmas que este servicio está terminado? Se retirará de pendientes y quedará conservado en el historial.")) return;
        button.disabled = true;
        message.textContent = "Registrando finalización…";
        try {
          await llamarFuncion({ action: "complete_job", session_token: token, assignment_id: jobId });
          await cargarTrabajosLavador();
        } catch (error) {
          message.textContent = error.message || "No se pudo finalizar el trabajo.";
          button.disabled = false;
        }
      });
    });
  } catch (error) {
    document.getElementById("ccw-jobs-message").textContent = error.message;
  }
}

async function cargarComisionesLavador() {
  const token = sessionStorage.getItem("ccw_washer_session");
  const container = document.getElementById("ccw-commissions");
  const button = document.getElementById("ccw-refresh-commissions");

  if (!container || !token) return;

  if (button) button.disabled = true;
  container.innerHTML = "<p>Consultando tus comisiones…</p>";

  try {
    const result = await llamarFuncion({
      action: "my_commissions",
      session_token: token
    });

    if (result.success !== true) {
      throw new Error(result.error || "No se pudieron consultar las comisiones.");
    }

    const resumen = result.resumen || {};
    const comisiones = Array.isArray(result.comisiones)
      ? result.comisiones
      : [];

    const dinero = valor => formatoPrecio(Number(valor) || 0);

    container.innerHTML = `
      <article style="background:#edf5ef;border-radius:10px;padding:14px;display:grid;gap:8px">
        <strong>Resumen de tus comisiones</strong>
        <div>Pendiente del pago del cliente: <strong>${dinero(resumen.pendiente_pago_cliente)}</strong></div>
        <div>Disponible para cobrar: <strong>${dinero(resumen.disponible)}</strong></div>
        <div>Total pagado históricamente: <strong>${dinero(resumen.pagado)}</strong></div>
      </article>
      <h4 style="margin:4px 0">Historial de comisiones</h4>
      ${
        comisiones.length
          ? comisiones.map(c => `
            <article style="background:white;border:1px solid #d7e1da;border-radius:10px;padding:12px;display:grid;gap:6px">
            <strong>Total ganado: ${dinero(Number(c.commission_amount || 0) + Number(c.commission_home_amount || 0))}</strong>
            <div>Base del servicio: ${dinero(c.service_price)}</div>
            <div>Porcentaje: ${Number(c.commission_rate) || 0}%</div>
            <div>Comisión normal: ${dinero(c.commission_amount)}</div>
            <div>Comisión por domicilio: ${dinero(c.commission_home_amount || 0)}</div>
              <div>Estado: ${
                ({
                  pendiente_revision: "Pendiente de revisión",
                  pendiente_pago_cliente: "Pendiente del pago del cliente",
                  a_pagar: "Disponible para cobrar",
                  pagada: "Pagada"
                })[c.status] || escaparHTML(c.status || "Sin estado")
              }</div>
              <div>Fecha: ${c.created_at
                ? escaparHTML(new Date(c.created_at).toLocaleString("es-PA", {
                    timeZone: "America/Panama"
                  }))
                : "No disponible"}</div>
              ${c.paid_at
                ? `<div>Pago registrado: ${escaparHTML(new Date(c.paid_at).toLocaleString("es-PA", {
                    timeZone: "America/Panama"
                  }))}</div>`
                : ""}
              ${c.payment_notes
                ? `<div>Nota: ${escaparHTML(c.payment_notes)}</div>`
                : ""}
            </article>
          `).join("")
          : "<p>Todavía no tienes comisiones registradas.</p>"
      }
    `;
  } catch (error) {
    container.innerHTML = `
      <p role="status">${escaparHTML(
        error.message || "No se pudieron consultar tus comisiones."
      )}</p>
    `;
  } finally {
    if (button) button.disabled = false;
  }
}

window.CCW = {
  iniciarSesion,
  comprobarPerfilAdmin,
  obtenerSesionAdmin,
  generarPinLavador,
  cerrarSesion,
  cargarTrabajosLavador
};

document.addEventListener("DOMContentLoaded", async () => {
  try {
    const session = await obtenerSesionAdmin();
    if (session) {
      mostrarInicio();
    } else if (sessionStorage.getItem("ccw_washer_session")) {
      await cargarTrabajosLavador();
    } else {
      mostrarInicio();
    }
  } catch (error) {
    cerrarSesion();
    console.error("No se pudo restaurar la sesión:", error.message);
    mostrarInicio();
  }
});

// CERTIFICADOS DE REGALO — compra pública y control administrativo.
const CCW_GIFT_URL = `${SUPABASE_URL}/functions/v1/certificados-regalo`;
const CCW_GIFT_PRICES = {
  basica:{sedan:16,suv:20,"4x4":24,pickup:28},
  premium:{sedan:40,suv:50,"4x4":60,pickup:60},
  premium_1:{sedan:20,suv:25,"4x4":30,pickup:30},
  interior:{sedan:60,suv:70,"4x4":90,pickup:80}
};
function mostrarCompraCertificado(){
  estiloBase();
  document.body.innerHTML=`
    ${cabecera("Certificados de regalo")}
    <main style="max-width:680px;margin:24px auto;padding:16px;display:grid;gap:14px">
      <section style="background:white;border-radius:14px;padding:20px;display:grid;gap:12px">
        <h2 style="margin:0">Regala una experiencia de limpieza</h2>
        <p style="margin:0;color:#52655a">Selecciona el certificado, realiza el pago por Yappy y adjunta el comprobante. Ana verificará el pago antes de emitir tu código.</p>
        <form id="ccw-gift-buy-form" style="display:grid;gap:12px">
          <label>Tipo de certificado<select id="ccw-gift-package" required style="display:block;width:100%;padding:12px;margin-top:5px">
            <option value="">Selecciona</option><option value="basica">Lavada básica · 2 lavadas</option><option value="premium_1">Lavada premium · 1 lavada</option><option value="premium">Lavada premium · 2 lavadas</option><option value="interior">Limpieza de interior · 1 servicio</option>
          </select></label>
          <label>Tipo de vehículo<select id="ccw-gift-vehicle" required style="display:block;width:100%;padding:12px;margin-top:5px">
            <option value="">Selecciona</option><option value="sedan">Sedán</option><option value="suv">SUV</option><option value="4x4">4x4</option><option value="pickup">Pickup</option>
          </select></label>
          <div id="ccw-gift-price" style="background:#edf5ef;padding:14px;border-radius:10px;font-size:22px;font-weight:bold">Total: —</div>
          <label>Nombre del comprador / destinatario<input id="ccw-gift-name" required maxlength="180" style="display:block;width:100%;padding:12px;box-sizing:border-box;margin-top:5px"></label>
          <label>Correo electrónico para recibir el certificado<input id="ccw-gift-email" type="email" required maxlength="254" style="display:block;width:100%;padding:12px;box-sizing:border-box;margin-top:5px"></label>
          <label>Teléfono (opcional)<input id="ccw-gift-phone" maxlength="40" style="display:block;width:100%;padding:12px;box-sizing:border-box;margin-top:5px"></label>
          <div style="border:1px solid #d8e2dc;border-radius:10px;padding:14px;background:#f8fbf8">
            <strong>Pago por Yappy</strong><p style="margin:8px 0 2px">Titular: <b>Ana Abedanck</b></p><p style="margin:2px 0;font-size:24px;font-weight:bold;color:#18764e">6279-4362</p>
            <p style="margin:8px 0 0;color:#52655a">Envía el monto exacto y adjunta el comprobante a continuación.</p>
          </div>
          <label>Adjuntar comprobante (JPG, PNG, WEBP o PDF · máximo 5 MB)<input id="ccw-gift-receipt" type="file" required accept="image/jpeg,image/png,image/webp,application/pdf" style="display:block;width:100%;padding:10px;margin-top:5px"></label>
          <button id="ccw-gift-submit" type="submit" style="padding:14px;background:#18764e;color:white;border:0;border-radius:8px;font-weight:bold">Enviar comprobante</button>
          <p id="ccw-gift-buy-message" role="status"></p>
        </form>
        <button id="ccw-gift-back" type="button" style="padding:12px;background:#e8f2ec;border:0;border-radius:8px;font-weight:bold">Volver al inicio</button>
      </section>
    </main>`;
  const pkg=document.getElementById("ccw-gift-package"), veh=document.getElementById("ccw-gift-vehicle"), price=document.getElementById("ccw-gift-price");
  const update=()=>{const amount=CCW_GIFT_PRICES[pkg.value]?.[veh.value];price.textContent=amount?("Total a pagar: "+formatoPrecio(amount)):"Total: —";};
  pkg.onchange=update;veh.onchange=update;
  document.getElementById("ccw-gift-back").onclick=()=>mostrarInicio();
  document.getElementById("ccw-gift-buy-form").onsubmit=async e=>{
    e.preventDefault();const msg=document.getElementById("ccw-gift-buy-message"),btn=document.getElementById("ccw-gift-submit");
    const amount=CCW_GIFT_PRICES[pkg.value]?.[veh.value];if(!amount){msg.textContent="Selecciona el certificado y vehículo.";return;}
    const file=document.getElementById("ccw-gift-receipt").files[0];if(!file){msg.textContent="Adjunta el comprobante de Yappy.";return;}
    const fd=new FormData();fd.append("customer_name",document.getElementById("ccw-gift-name").value);fd.append("customer_email",document.getElementById("ccw-gift-email").value);fd.append("customer_phone",document.getElementById("ccw-gift-phone").value);fd.append("package_type",pkg.value);fd.append("vehicle_type",veh.value);fd.append("receipt",file);
    btn.disabled=true;btn.textContent="Enviando…";msg.textContent="Registrando la solicitud y guardando el comprobante…";
    try{const r=await fetch(CCW_GIFT_URL,{method:"POST",headers:{apikey:SUPABASE_PUBLISHABLE_KEY},body:fd});const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||"No se pudo registrar el pago.");msg.innerHTML="Comprobante recibido. Tu solicitud está pendiente de verificación.<br><b>Referencia de solicitud: "+escaparHTML(d.code)+"</b><br>El código de canje llegará al correo cuando Ana apruebe el pago.";document.getElementById("ccw-gift-buy-form").reset();price.textContent="Total: —";}
    catch(err){msg.textContent=err.message||"No se pudo enviar el comprobante.";}
    finally{btn.disabled=false;btn.textContent="Enviar comprobante";}
  };
}
async function llamarCertificadosAdmin(body){
  const token=sessionStorage.getItem("ccw_access_token");if(!token)throw new Error("Inicia sesión como administradora.");
  const r=await fetch(CCW_GIFT_URL,{method:"POST",headers:{...headers,Authorization:"Bearer "+token},body:JSON.stringify(body)});
  const d=await r.json().catch(()=>({}));if(!r.ok||d.ok===false)throw new Error(d.error||"No se pudo completar la operación.");return d;
}
async function cargarCertificadosAdmin(){
  const msg=document.getElementById("ccw-gift-admin-message"),list=document.getElementById("ccw-gift-admin-list");if(!list)return;
  msg.textContent="Consultando certificados…";list.innerHTML="";
  try{const d=await llamarCertificadosAdmin({action:"listar"});msg.textContent="Certificados registrados: "+d.certificates.length;
    if(!d.certificates.length){list.innerHTML="<p>No hay certificados registrados todavía.</p>";return;}
    list.innerHTML=d.certificates.map(x=>`<article style="background:white;border:1px solid #d8e2dc;border-radius:10px;padding:14px;display:grid;gap:8px">
      <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><strong>${escaparHTML(x.code)}</strong><b>${formatoPrecio(Number(x.amount))}</b></div>
      <div>${escaparHTML(x.customer_name)} · ${escaparHTML(x.customer_email)} · ${escaparHTML(x.customer_phone||"Sin teléfono")}</div>
      <div>${escaparHTML(({basica:"Lavada básica (2)",premium:"Lavada premium (2)",premium_1:"Lavada premium (1)",interior:"Limpieza de interior (1)"})[x.package_type])} · ${escaparHTML(x.vehicle_type.toUpperCase())}</div>
      <div>Estado: <b>${escaparHTML(x.payment_status.toUpperCase())}</b> · Restantes: ${x.services_remaining}/${x.services_total}</div>
      <div>Fecha: ${new Date(x.created_at).toLocaleString("es-PA",{timeZone:"America/Panama"})}</div>
      ${x.receipt_url?`<a href="${escaparHTML(x.receipt_url)}" target="_blank" rel="noopener">Ver comprobante de Yappy</a>`:""}
      ${x.payment_status==="pendiente"?`<div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" data-gift-approve="${x.id}" style="padding:10px;background:#18764e;color:white;border:0;border-radius:7px">Aprobar y enviar certificado</button><button type="button" data-gift-reject="${x.id}" style="padding:10px;background:#a63b35;color:white;border:0;border-radius:7px">Rechazar</button></div>`:""}
      ${x.payment_status==="aprobado"?`<button type="button" data-gift-resend="${x.id}" style="padding:10px;background:#e8f2ec;border:0;border-radius:7px">Reenviar certificado por correo</button>`:""}
    </article>`).join("");
    list.querySelectorAll("[data-gift-approve]").forEach(b=>b.onclick=async()=>{if(!confirm("¿Confirmas que el pago Yappy fue verificado? Se enviará el certificado al correo del cliente."))return;try{const r=await llamarCertificadosAdmin({action:"aprobar",id:b.dataset.giftApprove});msg.textContent=r.message+(r.email_sent===false?" "+(r.email_error||""):"");await cargarCertificadosAdmin();}catch(e){msg.textContent=e.message;}});
    list.querySelectorAll("[data-gift-reject]").forEach(b=>b.onclick=async()=>{const reason=prompt("Motivo del rechazo (opcional):")||"Comprobante no validado.";try{const r=await llamarCertificadosAdmin({action:"rechazar",id:b.dataset.giftReject,reason});msg.textContent=r.message;await cargarCertificadosAdmin();}catch(e){msg.textContent=e.message;}});
    list.querySelectorAll("[data-gift-resend]").forEach(b=>b.onclick=async()=>{try{await llamarCertificadosAdmin({action:"reenviar",id:b.dataset.giftResend});msg.textContent="Certificado reenviado.";await cargarCertificadosAdmin();}catch(e){msg.textContent=e.message;}});
  }catch(e){msg.textContent=e.message;}
}
async function canjearCertificadoAdmin(e){
  e.preventDefault();const msg=document.getElementById("ccw-gift-admin-message");msg.textContent="Validando código…";
  try{const d=await llamarCertificadosAdmin({action:"canjear",code:document.getElementById("ccw-gift-redeem-code").value,service_description:document.getElementById("ccw-gift-redeem-service").value,vehicle_type:document.getElementById("ccw-gift-redeem-vehicle").value,notes:document.getElementById("ccw-gift-redeem-notes").value});msg.textContent="Canje registrado. Servicios restantes: "+d.remaining+" de "+d.total+".";document.getElementById("ccw-gift-redeem-form").reset();await cargarCertificadosAdmin();}
  catch(err){msg.textContent=err.message;}
}
