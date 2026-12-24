const db = require('../db');

const AREA_ALIASES = {
    todas: null,
    all: null,
    accesos: 'accesos',
    padron: 'padron',
    documentos: 'documentos',
    web: 'web',
    finanzas: 'finanzas',
    inventario: 'inventario'
};

function normalizeArea(area) {
    const key = String(area || 'accesos').toLowerCase().trim();
    if (Object.prototype.hasOwnProperty.call(AREA_ALIASES, key)) {
        return AREA_ALIASES[key];
    }
    return key || 'accesos';
}

/**
 * Registra una acción de trazabilidad o seguridad en `auditoria_accesos`.
 * Nunca lanza excepciones para no interrumpir la operación principal.
 */
async function registrarAuditoria({
    usuario = null,
    actorNombre = '',
    actorEmail = '',
    accion,
    area = 'accesos',
    modulo = 'Accesos',
    descripcion,
    detalles = null,
    fraternidadId = null
}) {
    try {
        const userId = usuario?._id || usuario?.id || null;
        const resolvedName = String(
            actorNombre ||
            usuario?.nombreCompleto ||
            `${usuario?.nombre || ''} ${usuario?.apellido || ''}`.trim() ||
            usuario?.username ||
            'Sistema'
        ).trim().slice(0, 180);

        const resolvedEmail = String(actorEmail || usuario?.email || '').trim().slice(0, 180);
        const resolvedFratId = fraternidadId || usuario?.fraternidadId || usuario?.fraternidad_id || null;

        let detallesPayload = null;
        if (detalles !== null && detalles !== undefined) {
            detallesPayload = typeof detalles === 'string' ? detalles : JSON.stringify(detalles);
        }

        await db('auditoria_accesos').insert({
            usuario_id: userId,
            actor_nombre: resolvedName,
            actor_email: resolvedEmail,
            accion: String(accion || 'ACCIÓN').toUpperCase().slice(0, 80),
            area: normalizeArea(area),
            modulo: String(modulo || 'Accesos').slice(0, 100),
            descripcion: String(descripcion || accion || 'Acción registrada'),
            detalles: detallesPayload,
            fraternidad_id: resolvedFratId
        });
    } catch (err) {
        console.warn('⚠️ No se pudo registrar auditoría:', err.message);
    }
}

module.exports = {
    registrarAuditoria,
    normalizeArea
};
