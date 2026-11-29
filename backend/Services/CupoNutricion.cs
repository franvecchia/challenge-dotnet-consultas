using Microsoft.EntityFrameworkCore;
using ConsultasPlan.Data;
using ConsultasPlan.Models;

namespace ConsultasPlan.Services;

public sealed class CupoNutricion(AppDbContext context)
{
    private const string Nutricion = "Nutrición";
    private const int LimiteAnual = 6;

    public async Task<ConflictoCupo?> VerificarAsync(
        Consulta consulta,
        string? especialidad,
        CancellationToken cancellationToken)
    {
        if (consulta.AfiliadoId is not int afiliadoId ||
            consulta.Modalidad != ModalidadConsulta.Presencial || especialidad != Nutricion)
            return null;

        var anio = consulta.FechaHora.Year;
        var mes = consulta.FechaHora.Month;
        var ocupacionMensual = await context.Consultas
            .Where(c => c.AfiliadoId == afiliadoId &&
                        c.Modalidad == ModalidadConsulta.Presencial &&
                        c.Estado != EstadoConsulta.Cancelado &&
                        c.Profesional!.Especialidad == Nutricion &&
                        c.FechaHora.Year == anio)
            .GroupBy(c => c.FechaHora.Month)
            .Select(g => new { Mes = g.Key, Cantidad = g.Count() })
            .ToListAsync(cancellationToken);

        if (ocupacionMensual.Any(c => c.Mes == mes))
            return new("cupo_nutricion_mensual", "El afiliado ya tiene una consulta presencial de nutrición en ese mes.");

        if (ocupacionMensual.Sum(c => c.Cantidad) >= LimiteAnual)
            return new("cupo_nutricion_anual", "El afiliado alcanzó el límite de 6 consultas presenciales de nutrición en ese año.");

        return null;
    }
}

public sealed record ConflictoCupo(string Codigo, string Mensaje);
