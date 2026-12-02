const BaseModel = require('./BaseModel');

const mappings = {
    apellidoPaterno: 'apellido_paterno',
    apellidoMaterno: 'apellido_materno',
    fechaNacimiento: 'fecha_nacimiento',
    tallaPolo: 'talla_polo',
    tipoSangre: 'tipo_sangre',
    condicionesMedicas: 'condiciones_medicas',
    nombreContactoEmergencia: 'nombre_contacto_emergencia',
    contactoEmergencia: 'contacto_emergencia',
    parentescoContactoEmergencia: 'parentesco_contacto_emergencia',
    fraternidadId: 'fraternidad_id',
    anioNifra: 'anio_nifra',
    anioAdofra: 'anio_adofra',
    fechaIngreso: 'fecha_ingreso',
    fechaIniciacion: 'fecha_iniciacion',
    fechaAceptacion: 'fecha_aceptacion',
    fechaComprometido: 'fecha_comprometido',
    fechaRenovacion: 'fecha_renovacion',
    etapaActual: 'etapa_actual',
    ministeriosTalentos: 'ministerios_talentos',
    estadoActual: 'estado_actual',
    fraternidadAnterior: 'fraternidad_anterior',
    fechaEgresoMotivo: 'fecha_egreso_motivo',
    origenRegistro: 'origen_registro',
    createdAt: 'created_at',
    updatedAt: 'updated_at'
};

module.exports = new BaseModel('historial_hermanos', mappings);
