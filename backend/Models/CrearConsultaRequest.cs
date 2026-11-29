using System.ComponentModel.DataAnnotations;

namespace ConsultasPlan.Models;

public sealed class CrearConsultaRequest
{
    [Range(1, int.MaxValue)]
    public int AfiliadoId { get; set; }

    [Range(1, int.MaxValue)]
    public int ProfesionalId { get; set; }

    [Required]
    public DateTime? FechaHora { get; set; }

    [Required, EnumDataType(typeof(ModalidadConsulta))]
    public ModalidadConsulta? Modalidad { get; set; }

    public string? Motivo { get; set; }
}
