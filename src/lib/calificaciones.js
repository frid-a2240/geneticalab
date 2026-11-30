// src/lib/calificaciones.js
// Reglas compartidas de vencimiento de calificaciones (tabla, calendario y notificaciones).
import { supabase } from "./supabaseClient.js";

// Calificaciones anuales (tabla `calificaciones`, 1 fila por empleado).
// La de 90 días vive en `puestos_historial`, una por cada puesto que ha tenido el empleado.
export const PERIODOS_ANUALES = [
  { key: "2025", label: "Anual 2025", entrega: "entrega_2025", real: "fecha_real_2025" },
  { key: "2026", label: "Anual 2026", entrega: "entrega_2026", real: "fecha_real_2026" },
  { key: "2027", label: "Anual 2027", entrega: "entrega_2027", real: "fecha_real_2027" },
];

export const DIAS_AVISO = 30;
export const DIAS_EVALUACION = 90;

// Fecha local de hoy en formato YYYY-MM-DD (no UTC, para que no cambie de día en la tarde)
export function hoyISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Días entre hoy y una fecha ISO (negativo = ya pasó)
export function diasRestantes(fechaISO) {
  const hoy = new Date(hoyISO() + "T00:00:00");
  const fecha = new Date(fechaISO + "T00:00:00");
  return Math.round((fecha - hoy) / 86400000);
}

export function sumarDias(fechaISO, dias) {
  if (!fechaISO) return null;
  const d = new Date(fechaISO + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

// YYYY-MM-DD -> dd/mm/aaaa
export function fmtFecha(fechaISO) {
  if (!fechaISO) return "—";
  const [y, m, d] = fechaISO.split("-");
  return `${d}/${m}/${y}`;
}

// Estatus de una fecha de entrega: E (entregada) / P (próxima a vencer) / V (vencida) / null (sin dato/vigente)
export function calcularEstatus(entregaISO, realISO) {
  if (realISO) return "E";
  if (!entregaISO) return null;
  const diffDias = diasRestantes(entregaISO);
  if (diffDias < 0) return "V";
  if (diffDias <= DIAS_AVISO) return "P";
  return null;
}

export const ESTATUS_INFO = {
  E: { label: "Entregada",        color: "#10b981", bg: "#ecfdf5", border: "#a7f3d0" },
  P: { label: "Próxima a Vencer", color: "#f59e0b", bg: "#fffbeb", border: "#fde68a" },
  V: { label: "Vencida",          color: "#ef4444", bg: "#fef2f2", border: "#fecaca" },
  // Fecha de entrega futura, fuera de la ventana de aviso
  F: { label: "Programada",       color: "#7c3aed", bg: "#f5f3ff", border: "#ddd6fe" },
};

// ── Historial de puestos ────────────────────────────────────────────────────

// Etapas de más antigua a más reciente (sin fecha de inicio van al final: recién capturadas)
export function ordenarEtapas(etapas) {
  return [...(etapas || [])].sort((a, b) => {
    const fa = a.fecha_inicio || "9999-12-31";
    const fb = b.fecha_inicio || "9999-12-31";
    if (fa !== fb) return fa.localeCompare(fb);
    return String(a.created_at || "").localeCompare(String(b.created_at || ""));
  });
}

// Puesto vigente = la etapa más reciente
export function etapaActual(etapas) {
  const orden = ordenarEtapas(etapas);
  return orden.length ? orden[orden.length - 1] : null;
}

// Etapa (puesto) que ocupaba el empleado en una fecha dada
export function etapaEnFecha(etapas, fechaISO) {
  if (!fechaISO) return null;
  let encontrada = null;
  for (const e of ordenarEtapas(etapas)) {
    if (e.fecha_inicio && e.fecha_inicio <= fechaISO) encontrada = e;
  }
  return encontrada;
}

// Estatus de la calificación de 90 días de una etapa. Solo el puesto actual puede estar
// vencido / próximo; en puestos anteriores sin fecha real no se genera alerta.
export function estatus90(etapa, esActual) {
  if (!etapa) return null;
  if (etapa.fecha_real_90dias) return "E";
  if (!esActual) return null;
  return calcularEstatus(etapa.fecha_entrega_90dias, null);
}

export async function cargarHistorialPorEmpleado() {
  const { data, error } = await supabase.from("puestos_historial").select("*");
  if (error) throw error;
  const porClave = new Map();
  for (const h of data || []) {
    if (!porClave.has(h.emp_clave)) porClave.set(h.emp_clave, []);
    porClave.get(h.emp_clave).push(h);
  }
  for (const [k, v] of porClave) porClave.set(k, ordenarEtapas(v));
  return porClave;
}

// Carga empleados + calificaciones + historial y los convierte en una lista plana de vencimientos
// (un evento por empleado y periodo que tenga fecha de entrega).
export async function cargarVencimientos() {
  const [{ data: empleados, error: errEmp }, { data: califs, error: errCalif }, historial] = await Promise.all([
    supabase.from("empleados").select("clave, nombre, puesto, depto"),
    supabase.from("calificaciones").select("*"),
    cargarHistorialPorEmpleado(),
  ]);
  if (errEmp || errCalif) throw errEmp || errCalif;

  const empByClave = new Map((empleados || []).map((e) => [e.clave, e]));
  const eventos = [];
  const agregar = (emp, key, periodo, fecha, fechaReal) => {
    eventos.push({
      id: `${emp.clave}-${key}`,
      clave: emp.clave,
      nombre: emp.nombre,
      puesto: emp.puesto,
      depto: emp.depto,
      periodo,
      fecha,
      fechaReal: fechaReal || null,
      estatus: calcularEstatus(fecha, fechaReal || null) || "F",
      dias: diasRestantes(fecha),
    });
  };

  // 90 días: solo la del puesto actual
  for (const [clave, etapas] of historial) {
    const emp = empByClave.get(clave);
    const actual = etapaActual(etapas);
    if (!emp || !actual?.fecha_entrega_90dias) continue;
    agregar(emp, `90dias-${actual.id}`, "90 días", actual.fecha_entrega_90dias, actual.fecha_real_90dias);
  }

  for (const c of califs || []) {
    const emp = empByClave.get(c.emp_clave);
    if (!emp) continue;
    for (const p of PERIODOS_ANUALES) {
      if (c[p.entrega]) agregar(emp, p.key, p.label, c[p.entrega], c[p.real]);
    }
  }
  eventos.sort((a, b) => a.fecha.localeCompare(b.fecha));
  return eventos;
}
