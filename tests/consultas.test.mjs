import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const apiDll = fileURLToPath(new URL('../backend/bin/Debug/net8.0/ConsultasPlan.dll', import.meta.url))
const mensual = 'cupo_nutricion_mensual'
const anual = 'cupo_nutricion_anual'
const anioActual = new Date().getFullYear()
const anioFuturo = anioActual + 2

const fecha = (anio, mes, dia) =>
  [anio, mes, dia].map(valor => String(valor).padStart(2, '0')).join('-') + 'T13:00:00'

const fechaLocal = instante =>
  new Date(instante.getTime() - instante.getTimezoneOffset() * 60_000).toISOString().slice(0, 19)

function esperarServidor(proceso) {
  return new Promise((resolve, reject) => {
    let salida = ''
    const tiempo = setTimeout(() => reject(new Error('La API no inició.\n' + salida)), 20_000)
    const leer = datos => {
      salida += datos
      const url = salida.match(/Now listening on: (http:\/\/127\.0\.0\.1:\d+)/)?.[1]
      if (url) {
        clearTimeout(tiempo)
        resolve(url)
      }
    }
    proceso.stdout.on('data', leer)
    proceso.stderr.on('data', leer)
    proceso.once('error', error => {
      clearTimeout(tiempo)
      reject(error)
    })
    proceso.once('exit', codigo => {
      clearTimeout(tiempo)
      reject(new Error('La API terminó con código ' + codigo + '.\n' + salida))
    })
  })
}

test('Consultas y cupo de nutrición con SQLite', { timeout: 60_000 }, async t => {
  const directorio = await mkdtemp(join(tmpdir(), 'challenge-consultas-'))
  const proceso = spawn(process.env.DOTNET_HOST_PATH || 'dotnet', [apiDll, '--urls', 'http://127.0.0.1:0'], {
    cwd: directorio,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const cerrado = once(proceso, 'close').catch(() => {})
  t.after(async () => {
    if (proceso.exitCode === null && proceso.signalCode === null) proceso.kill()
    await cerrado
    for (const archivo of ['consultas.db', 'consultas.db-wal', 'consultas.db-shm', 'consultas.db-journal']) {
      await rm(join(directorio, archivo), { force: true })
    }
    await rmdir(directorio)
  })
  const baseUrl = await esperarServidor(proceso)

  const api = async (ruta, metodo = 'GET', datos) => {
    const respuesta = await fetch(baseUrl + ruta, {
      method: metodo,
      headers: datos === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: datos === undefined ? undefined : JSON.stringify(datos)
    })
    const texto = await respuesta.text()
    return { estado: respuesta.status, datos: texto ? JSON.parse(texto) : undefined }
  }
  const profesionales = (await api('/profesionales')).datos
  const [nutri1, nutri2] = profesionales.filter(p => p.especialidad === 'Nutrición')
  const clinica = profesionales.find(p => p.especialidad === 'Clínica Médica')

  const altaAfiliado = async nombre => {
    const alta = await api('/afiliados', 'POST', { nombreCompleto: nombre })
    assert.equal(alta.estado, 201)
    return alta.datos.id
  }
  const agendar = (afiliadoId, fechaHora, profesional = nutri1, modalidad = 'Presencial') =>
    api('/consultas', 'POST', { afiliadoId, profesionalId: profesional.id, modalidad, fechaHora })
  const cambiarEstado = (id, estado) => api('/consultas/' + id + '/estado', 'PUT', { estado })
  const cancelar = id => api('/consultas/cancelar/' + id)
  const verificarCupo = (respuesta, codigo) => {
    assert.equal(respuesta.estado, 409, JSON.stringify(respuesta.datos))
    assert.equal(respuesta.datos.codigo, codigo)
    assert.ok(respuesta.datos.mensaje)
  }

  await t.test('Una presencial por mes por afiliado, incluso con otro profesional', async () => {
    const afiliado = await altaAfiliado('Prueba mensual')
    const otro = await altaAfiliado('Otro afiliado')
    assert.equal((await agendar(afiliado, fecha(anioFuturo, 3, 5))).estado, 201)
    verificarCupo(await agendar(afiliado, fecha(anioFuturo, 3, 6), nutri2), mensual)
    assert.equal((await agendar(otro, fecha(anioFuturo, 3, 6), nutri2)).estado, 201)
  })

  await t.test('Acepta la sexta, rechaza la séptima en otro mes y reinicia en enero', async () => {
    const afiliado = await altaAfiliado('Prueba anual')
    for (let mes = 1; mes <= 6; mes++) {
      assert.equal((await agendar(afiliado, fecha(anioFuturo, mes, 11))).estado, 201)
    }
    verificarCupo(await agendar(afiliado, fecha(anioFuturo, 12, 11)), anual)
    assert.equal((await agendar(afiliado, fecha(anioFuturo + 1, 1, 11))).estado, 201)
  })

  await t.test('Nutrición virtual y otras especialidades quedan fuera del cupo', async () => {
    const afiliado = await altaAfiliado('Prueba exclusiones')
    assert.equal((await agendar(afiliado, fecha(anioFuturo, 8, 2), nutri1, 'Virtual')).estado, 201)
    assert.equal((await agendar(afiliado, fecha(anioFuturo, 8, 3), clinica)).estado, 201)
    assert.equal((await agendar(afiliado, fecha(anioFuturo, 8, 4))).estado, 201)
    assert.equal((await agendar(afiliado, fecha(anioFuturo, 8, 5), nutri1, 'Virtual')).estado, 201)
  })

  await t.test('Cancelar libera el cupo y reactivar vuelve a validarlo', async () => {
    const afiliado = await altaAfiliado('Prueba cancelación')
    const primera = await agendar(afiliado, fecha(anioFuturo, 10, 15))
    assert.equal(primera.estado, 201)
    assert.equal((await cancelar(primera.datos.id)).datos.estado, 'Cancelado')
    const reemplazo = await agendar(afiliado, fecha(anioFuturo, 10, 16))
    assert.equal(reemplazo.estado, 201)
    verificarCupo(await cambiarEstado(primera.datos.id, 'Confirmado'), mensual)
    assert.equal((await api('/consultas/' + primera.datos.id)).datos.estado, 'Cancelado')
    assert.equal((await cancelar(reemplazo.datos.id)).estado, 200)
    assert.equal((await cambiarEstado(primera.datos.id, 'Confirmado')).datos.estado, 'Confirmado')
  })

  await t.test('Una inasistencia ocupa cupo y su endpoint valida la reactivación', async () => {
    const afiliado = await altaAfiliado('Prueba inasistencia')
    const primera = await agendar(afiliado, fecha(anioActual - 2, 7, 11))
    assert.equal(primera.estado, 201)
    const inasistencia = '/consultas/' + primera.datos.id + '/inasistencia'
    assert.equal((await api(inasistencia, 'POST')).datos.estado, 'Inasistencia')
    verificarCupo(await agendar(afiliado, fecha(anioActual - 2, 7, 12)), mensual)
    assert.equal((await cambiarEstado(primera.datos.id, 'Cancelado')).estado, 200)
    assert.equal((await agendar(afiliado, fecha(anioActual - 2, 7, 12))).estado, 201)
    verificarCupo(await api(inasistencia, 'POST'), mensual)
  })

  await t.test('Las altas simultáneas respetan el cupo mensual y anual', async () => {
    const afiliado = await altaAfiliado('Prueba simultánea mensual')
    const solicitudes = await Promise.all([
      agendar(afiliado, fecha(anioFuturo, 9, 15)),
      agendar(afiliado, fecha(anioFuturo, 9, 16), nutri2)
    ])
    assert.deepEqual(solicitudes.map(r => r.estado).sort(), [201, 409])
    verificarCupo(solicitudes.find(r => r.estado === 409), mensual)

    const otro = await altaAfiliado('Prueba simultánea anual')
    for (let mes = 1; mes <= 5; mes++) {
      assert.equal((await agendar(otro, fecha(anioFuturo, mes, 22))).estado, 201)
    }
    const ultimas = await Promise.all([
      agendar(otro, fecha(anioFuturo, 6, 22)),
      agendar(otro, fecha(anioFuturo, 7, 22), nutri2)
    ])
    assert.deepEqual(ultimas.map(r => r.estado).sort(), [201, 409])
    verificarCupo(ultimas.find(r => r.estado === 409), anual)
  })

  await t.test('Cuenta las atenciones preexistentes del año', async () => {
    const afiliados = (await api('/afiliados')).datos
    const afiliado = afiliados.find(a => a.consultasUsadas === 6)
    verificarCupo(await agendar(afiliado.id, fecha(anioActual, 12, 29)), anual)
  })

  await t.test('Valida fecha, modalidad y estado al recibir la solicitud', async () => {
    const afiliado = await altaAfiliado('Prueba validación')
    assert.equal((await agendar(afiliado, undefined)).estado, 400)
    assert.equal((await agendar(afiliado, fecha(anioFuturo, 11, 1), nutri1, 200)).estado, 400)
    const consulta = await agendar(afiliado, fecha(anioFuturo, 11, 1))
    assert.equal(consulta.estado, 201)
    assert.equal((await cambiarEstado(consulta.datos.id, 200)).estado, 400)
  })

  await t.test('Editar afiliado persiste el nombre y cancelar exige 24 horas', async () => {
    const afiliado = await altaAfiliado('Prueba regresiones')
    const edicion = await api('/afiliados/' + afiliado, 'PUT', { nombreCompleto: 'Nombre actualizado' })
    assert.equal(edicion.datos.nombreCompleto, 'Nombre actualizado')
    assert.equal((await api('/afiliados/' + afiliado)).datos.nombreCompleto, 'Nombre actualizado')

    const dentro = fechaLocal(new Date(Date.now() + 23.5 * 60 * 60 * 1000))
    const consulta = await agendar(afiliado, dentro, clinica)
    assert.equal(consulta.estado, 201)
    assert.equal((await cancelar(consulta.datos.id)).estado, 400)
    assert.equal((await api('/consultas/' + consulta.datos.id)).datos.estado, 'Pendiente')
  })
})
