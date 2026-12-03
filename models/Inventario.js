const BaseModel = require('./BaseModel');

const mappings = {
    fraternidadId: 'fraternidad_id',
    foto: 'foto_url',
    creadoPor: 'creado_por',
    esNacional: 'es_nacional'
};

module.exports = new BaseModel('inventario', mappings);
