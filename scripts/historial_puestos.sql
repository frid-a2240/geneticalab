-- Historial de puestos por empleado (ingreso + cada cambio de puesto).
-- Ejecutar completo en Supabase Dashboard -> SQL Editor -> Run. Se puede correr más de una vez.
--
-- Cada renglón es una "etapa": el periodo en que el empleado ocupó un puesto. Ahí viven
-- la apertura/cierre de matriz y la calificación de 90 días de ESE puesto, para que un
-- cambio de puesto ya no sobrescriba los datos del puesto anterior.
-- Las calificaciones anuales siguen en la tabla `calificaciones`.
--
-- Las columnas viejas calificaciones.cierre_matriz / fecha_entrega_90dias / fecha_real_90dias
-- NO se borran (quedan como respaldo); la app ya no las usa.

create table if not exists puestos_historial (
  id uuid primary key default gen_random_uuid(),
  emp_clave text not null references empleados(clave) on delete cascade,
  puesto text,
  depto text,
  fecha_inicio date,            -- fecha de ingreso o de cambio de puesto
  apertura_matriz date,
  cierre_matriz date,
  fecha_entrega_90dias date,    -- se calcula en la app: fecha_inicio + 90 días
  fecha_real_90dias date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists puestos_historial_emp_idx on puestos_historial(emp_clave, fecha_inicio);

-- Igual que calificaciones: la app usa la anon key.
alter table puestos_historial disable row level security;

-- Siembra inicial a partir de los datos actuales (solo empleados que aún no tienen historial).
-- * Etapa actual: puesto/depto actuales, inicia en F. cambio de puesto (o F. ingreso si no hay).
-- * Si hubo cambio de puesto posterior al ingreso, se agrega una etapa de ingreso con el
--   puesto sin registrar (RH lo puede completar desde la app).
-- * Si el cierre de matriz o la fecha real de 90 días son ANTERIORES al cambio de puesto,
--   pertenecen al puesto anterior y se pasan a la etapa de ingreso.
-- empleados.fec_ingreso es texto: se convierte a date solo si trae formato AAAA-MM-DD.
with emp as (
  select e.clave, e.puesto, e.depto,
         case when e.fec_ingreso::text ~ '^\d{4}-\d{2}-\d{2}'
              then left(e.fec_ingreso::text, 10)::date end as fec_ingreso,
         case when e.fec_cambio_puesto::text ~ '^\d{4}-\d{2}-\d{2}'
              then left(e.fec_cambio_puesto::text, 10)::date end as fec_cambio_puesto
  from empleados e
  where not exists (select 1 from puestos_historial h where h.emp_clave = e.clave)
),
base as (
  select e.clave, e.puesto, e.depto, e.fec_ingreso,
         coalesce(e.fec_cambio_puesto, e.fec_ingreso) as inicio,
         coalesce(e.fec_cambio_puesto > e.fec_ingreso, false) as hubo_cambio,
         c.cierre_matriz, c.fecha_entrega_90dias, c.fecha_real_90dias
  from emp e
  left join calificaciones c on c.emp_clave = e.clave
)
insert into puestos_historial
  (emp_clave, puesto, depto, fecha_inicio, cierre_matriz, fecha_entrega_90dias, fecha_real_90dias)
select clave, null, null, fec_ingreso,
       case when cierre_matriz < inicio then cierre_matriz end,
       null,
       case when fecha_real_90dias < inicio then fecha_real_90dias end
from base
where hubo_cambio
union all
select clave, puesto, depto, inicio,
       case when hubo_cambio and cierre_matriz < inicio then null else cierre_matriz end,
       fecha_entrega_90dias,
       case when hubo_cambio and fecha_real_90dias < inicio then null else fecha_real_90dias end
from base;
