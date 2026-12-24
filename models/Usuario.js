const BaseModel = require('./BaseModel');

const mappings = {
    contactoEmergencia: 'contacto_emergencia',
    nombreContactoEmergencia: 'nombre_contacto_emergencia',
    fechaNacimiento: 'fecha_nacimiento',
    fechaIngreso: 'fecha_ingreso',
    fechaPromesa: 'fecha_promesa',
    foto: 'foto_url',
    codigoQR: 'codigo_qr',
    expoPushToken: 'expo_push_token',
    resetPasswordCode: 'reset_password_code',
    resetPasswordExpire: 'reset_password_expire',
    resetPasswordAttempts: 'reset_password_attempts',
    fraternidadId: 'fraternidad_id',
    etapaFormacion: 'etapa_formacion',
    personaId: 'persona_id',
    estadoAcceso: 'estado_acceso'
};

module.exports = new BaseModel('usuarios', mappings);
