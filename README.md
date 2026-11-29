# Consultas de Afiliados

Sistema de gestión de consultas médicas para los afiliados de un plan de salud. Permite registrar afiliados, asignar consultas con profesionales de distintas especialidades y hacer seguimiento del estado de cada consulta.

## Requisitos

- [.NET 8 SDK](https://dotnet.microsoft.com/download)
- [Node.js 18+](https://nodejs.org/)

---

## Backend

```bash
cd backend
dotnet run
```

El servidor levanta en **http://localhost:5000**.

La base de datos SQLite (`consultas.db`) se crea automáticamente en la primera ejecución junto con los datos iniciales.

**Swagger:** http://localhost:5000/swagger

---

## Frontend

```bash
cd frontend
npm ci
npm run dev
```

El cliente levanta en **http://localhost:5173**.

---

## Estructura del proyecto

```
/
├── backend/     # API REST (.NET 8 · EF Core · SQLite)
└── frontend/    # SPA (Vue 3 · Vite)
```

## Cupo de nutrición

Por afiliado, se permite una consulta presencial de nutrición por mes y seis por año calendario. El cupo se calcula según la fecha de la consulta. Las consultas canceladas liberan el cupo. Las pendientes, confirmadas, atendidas y las inasistencias lo ocupan.

Si se supera un límite, la API devuelve HTTP `409` con `codigo` y `mensaje`. El formulario y el detalle de la consulta muestran el motivo del rechazo.

## Pruebas de integración

Desde la raíz del repositorio:

```bash
dotnet build backend/ConsultasPlan.sln
node --test tests/consultas.test.mjs
```

Las pruebas levantan la API en un puerto local y usan una base SQLite temporal.
