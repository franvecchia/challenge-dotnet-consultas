using System.ComponentModel.DataAnnotations;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ConsultasPlan.Data;
using ConsultasPlan.Helpers;
using ConsultasPlan.Models;
using ConsultasPlan.Services;

namespace ConsultasPlan.Controllers;

[ApiController]
[Route("[controller]")]
public class ConsultasController : ControllerBase
{
    private readonly AppDbContext _context;
    private readonly CupoNutricion _cupoNutricion;

    public ConsultasController(AppDbContext context, CupoNutricion cupoNutricion)
    {
        _context = context;
        _cupoNutricion = cupoNutricion;
    }

    [HttpGet]
    public async Task<IActionResult> GetAll()
    {
        var consultas = await _context.Consultas
            .Include(c => c.Afiliado)
            .Include(c => c.Profesional)
            .ToListAsync();
        return Ok(consultas);
    }

    [HttpGet("{id}")]
    public async Task<IActionResult> GetById(int id)
    {
        var consulta = await _context.Consultas
            .Include(c => c.Afiliado)
            .Include(c => c.Profesional)
            .FirstOrDefaultAsync(c => c.Id == id);
        if (consulta == null) return NotFound();
        return Ok(consulta);
    }

    [HttpPost]
    public async Task<IActionResult> CrearConsulta([FromBody] CrearConsultaRequest request, CancellationToken cancellationToken)
    {
        // La transacción de escritura de SQLite mantiene el conteo y el alta en una sola operación.
        await using var transaction = await _context.Database.BeginTransactionAsync(cancellationToken);
        var afiliado = await _context.Afiliados.FindAsync([request.AfiliadoId], cancellationToken);
        if (afiliado == null)
            return NotFound(new { mensaje = "Afiliado no encontrado." });

        if (afiliado.Bloqueado)
            return BadRequest(new { mensaje = "El afiliado se encuentra bloqueado para agendar consultas." });

        var especialidad = await BuscarEspecialidadAsync(request.ProfesionalId, cancellationToken);
        if (especialidad is null)
            return NotFound(new { mensaje = "Profesional no encontrado." });

        var consulta = new Consulta
        {
            AfiliadoId = request.AfiliadoId,
            ProfesionalId = request.ProfesionalId,
            FechaHora = request.FechaHora!.Value,
            Modalidad = request.Modalidad!.Value,
            Motivo = request.Motivo ?? string.Empty,
            FechaCreacion = DateTime.UtcNow,
            Estado = EstadoConsulta.Pendiente
        };

        var consultaConflicto = await _context.Consultas.AnyAsync(c =>
            c.ProfesionalId == consulta.ProfesionalId &&
            c.FechaHora == consulta.FechaHora &&
            c.Estado != EstadoConsulta.Cancelado, cancellationToken);
        if (consultaConflicto)
            return BadRequest(new { mensaje = "El profesional ya tiene una consulta en ese horario." });

        var conflictoCupo = await _cupoNutricion.VerificarAsync(consulta, especialidad, cancellationToken);
        if (conflictoCupo is not null)
            return Conflict(conflictoCupo);

        _context.Consultas.Add(consulta);
        await _context.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return CreatedAtAction(nameof(GetById), new { id = consulta.Id }, consulta);
    }

    [HttpGet("cancelar/{id}")]
    public Task<IActionResult> CancelarConsulta(int id, CancellationToken cancellationToken) =>
        CambiarEstadoAsync(id, EstadoConsulta.Cancelado, cancellationToken, consulta =>
            consulta.FechaHora - DateTime.Now < TimeSpan.FromHours(24)
                ? "No se puede cancelar con menos de 24 horas de anticipación."
                : null);

    [HttpPost("{id}/inasistencia")]
    public Task<IActionResult> MarcarInasistencia(int id, CancellationToken cancellationToken) =>
        CambiarEstadoAsync(id, EstadoConsulta.Inasistencia, cancellationToken, consulta =>
            consulta.FechaHora > DateTime.Now
                ? "No se puede registrar una inasistencia sobre una consulta futura."
                : null);

    [HttpPost("{id}/atencion")]
    public Task<IActionResult> RegistrarAtencion(int id, CancellationToken cancellationToken) =>
        CambiarEstadoAsync(id, EstadoConsulta.Atendido, cancellationToken, consulta =>
            consulta.FechaHora.IsInCurrentYear()
                ? null
                : "Solo se pueden registrar atenciones de consultas del año en curso.");

    [HttpPut("{id}/estado")]
    public Task<IActionResult> ActualizarEstado(int id, [FromBody] ActualizarEstadoRequest request, CancellationToken cancellationToken) =>
        CambiarEstadoAsync(id, request.Estado!.Value, cancellationToken);

    private async Task<IActionResult> CambiarEstadoAsync(
        int id,
        EstadoConsulta estado,
        CancellationToken cancellationToken,
        Func<Consulta, string?>? validar = null)
    {
        await using var transaction = await _context.Database.BeginTransactionAsync(cancellationToken);
        var consulta = await _context.Consultas.FindAsync([id], cancellationToken);
        if (consulta == null) return NotFound();

        var error = validar?.Invoke(consulta);
        if (error is not null)
            return BadRequest(new { mensaje = error });

        if (consulta.Estado == EstadoConsulta.Cancelado && estado != EstadoConsulta.Cancelado)
        {
            var especialidad = await BuscarEspecialidadAsync(consulta.ProfesionalId, cancellationToken);
            var conflictoCupo = await _cupoNutricion.VerificarAsync(consulta, especialidad, cancellationToken);
            if (conflictoCupo is not null)
                return Conflict(conflictoCupo);
        }

        consulta.Estado = estado;
        await _context.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return Ok(consulta);
    }

    private Task<string?> BuscarEspecialidadAsync(int profesionalId, CancellationToken cancellationToken) =>
        _context.Profesionales.Where(p => p.Id == profesionalId)
            .Select(p => p.Especialidad)
            .FirstOrDefaultAsync(cancellationToken);
}

public class ActualizarEstadoRequest
{
    [Required, EnumDataType(typeof(EstadoConsulta))]
    public EstadoConsulta? Estado { get; set; }
}
