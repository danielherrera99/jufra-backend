const db = require('../db');

const ETAPAS_VALIDAS = ['aspirante', 'iniciado', 'en_formacion', 'promesado'];

function calcularEdad(fechaNacimiento) {
    if (!fechaNacimiento) return null;
    const match = String(fechaNacimiento).match(/^(\d{4})-(\d{2})-(\d{2})/);
    const d = match ? new Date(`${match[1]}-${match[2]}-${match[3]}T12:00:00`) : new Date(fechaNacimiento);
    if (Number.isNaN(d.getTime())) return null;

    const hoy = new Date();
    let edad = hoy.getFullYear() - d.getFullYear();
    const mDiff = hoy.getMonth() - d.getMonth();
    if (mDiff < 0 || (mDiff === 0 && hoy.getDate() < d.getDate())) {
        edad--;
    }
    return edad >= 0 ? edad : null;
}

function joinApellidos(paterno = '', materno = '') {
    return `${String(paterno || '').trim()} ${String(materno || '').trim()}`.trim();
}

function splitApellidos(apellidoCompleto = '') {
    const clean = String(apellidoCompleto || '').trim();
    if (!clean) return { apellidoPaterno: '', apellidoMaterno: '' };
    const parts = clean.split(/\s+/);
    if (parts.length === 1) {
        return { apellidoPaterno: parts[0], apellidoMaterno: '' };
    }
    return {
        apellidoPaterno: parts[0],
        apellidoMaterno: parts.slice(1).join(' ')
    };
}

function cleanDni(dni) {
    return String(dni || '').replace(/\s+/g, '').trim();
}

function sanitizeDateField(val) {
    if (val === undefined) return undefined;
    if (val === null || String(val).trim() === '') return null;
    if (val instanceof Date) {
        if (Number.isNaN(val.getTime())) return null;
        const y = val.getFullYear();
        const m = String(val.getMonth() + 1).padStart(2, '0');
        const d = String(val.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    const str = String(val).trim();
    const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
    // Reject truncated/invalid date strings (e.g. "Fri Oct 01") instead of sending invalid SQL date
    if (/^[A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}$/.test(str)) return null;
    const parsed = new Date(str);
    if (!Number.isNaN(parsed.getTime()) && parsed.getFullYear() >= 1900) {
        return parsed.toISOString().slice(0, 10);
    }
    return null;
}

/**
 * Sincroniza campos compartidos desde historial_hermanos -> usuarios (si tiene usuario vinculado).
 */
async function syncHistorialToUsuario(historialRow) {
    if (!historialRow?.id) return;
    try {
        const user = await db('usuarios').where('persona_id', historialRow.id).first();
        if (!user) return;

        const updates = {
            nombre: historialRow.nombres || user.nombre,
            apellido: joinApellidos(historialRow.apellido_paterno, historialRow.apellido_materno) || user.apellido,
            dni: historialRow.dni || user.dni,
            telefono: historialRow.telefono !== undefined ? (historialRow.telefono || '') : user.telefono,
            fecha_nacimiento: historialRow.fecha_nacimiento !== undefined ? historialRow.fecha_nacimiento : user.fecha_nacimiento,
            fraternidad_id: historialRow.fraternidad_id !== undefined ? historialRow.fraternidad_id : user.fraternidad_id,
            nombre_contacto_emergencia: historialRow.nombre_contacto_emergencia !== undefined ? (historialRow.nombre_contacto_emergencia || '') : user.nombre_contacto_emergencia,
            contacto_emergencia: historialRow.contacto_emergencia !== undefined ? (historialRow.contacto_emergencia || '') : user.contacto_emergencia,
            updated_at: new Date()
        };

        if (historialRow.etapa_actual && ETAPAS_VALIDAS.includes(historialRow.etapa_actual)) {
            updates.etapa_formacion = historialRow.etapa_actual;
        }
        if (historialRow.fecha_ingreso !== undefined) {
            updates.fecha_ingreso = historialRow.fecha_ingreso;
        }
        if (historialRow.fecha_comprometido !== undefined) {
            updates.fecha_promesa = historialRow.fecha_comprometido;
        }
        if (historialRow.email && historialRow.email.trim()) {
            const cleanEmail = historialRow.email.trim().toLowerCase();
            const collision = await db('usuarios')
                .whereRaw('LOWER(email) = ?', [cleanEmail])
                .whereNot('id', user.id)
                .first();
            if (!collision) {
                updates.email = historialRow.email.trim();
            }
        }

        await db('usuarios').where('id', user.id).update(updates);
    } catch (err) {
        console.warn('⚠️ Error sincronizando historial -> usuario:', err.message);
    }
}

/**
 * Sincroniza campos compartidos desde usuarios -> historial_hermanos (si tiene persona_id).
 */
async function syncUsuarioToHistorial(usuario) {
    const personaId = usuario?.persona_id || usuario?.personaId;
    if (!personaId) return;

    try {
        const hist = await db('historial_hermanos').where('id', personaId).first();
        if (!hist) return;

        const updates = {
            updated_at: new Date()
        };

        if (usuario.nombre) updates.nombres = String(usuario.nombre).trim();

        // Actualizar apellidos solo si cambió respecto a la concatenación actual
        const currentJoined = joinApellidos(hist.apellido_paterno, hist.apellido_materno);
        if (usuario.apellido && String(usuario.apellido).trim() !== currentJoined) {
            const { apellidoPaterno, apellidoMaterno } = splitApellidos(usuario.apellido);
            if (apellidoPaterno) {
                updates.apellido_paterno = apellidoPaterno;
                updates.apellido_materno = apellidoMaterno;
            }
        }

        if (usuario.email !== undefined) updates.email = usuario.email || null;
        if (usuario.telefono !== undefined) updates.telefono = usuario.telefono || null;
        if (usuario.fechaNacimiento !== undefined || usuario.fecha_nacimiento !== undefined) {
            updates.fecha_nacimiento = sanitizeDateField(usuario.fechaNacimiento ?? usuario.fecha_nacimiento);
        }
        if (usuario.fechaIngreso !== undefined || usuario.fecha_ingreso !== undefined) {
            updates.fecha_ingreso = sanitizeDateField(usuario.fechaIngreso ?? usuario.fecha_ingreso);
        }
        if (usuario.fechaPromesa !== undefined || usuario.fecha_promesa !== undefined) {
            updates.fecha_comprometido = sanitizeDateField(usuario.fechaPromesa ?? usuario.fecha_promesa);
        }
        if (usuario.fraternidadId !== undefined || usuario.fraternidad_id !== undefined) {
            updates.fraternidad_id = usuario.fraternidadId ?? usuario.fraternidad_id;
        }
        const etapa = usuario.etapaFormacion ?? usuario.etapa_formacion;
        if (etapa && ETAPAS_VALIDAS.includes(etapa)) {
            updates.etapa_actual = etapa;
        }
        if (usuario.nombreContactoEmergencia !== undefined || usuario.nombre_contacto_emergencia !== undefined) {
            updates.nombre_contacto_emergencia = usuario.nombreContactoEmergencia ?? usuario.nombre_contacto_emergencia ?? null;
        }
        if (usuario.contactoEmergencia !== undefined || usuario.contacto_emergencia !== undefined) {
            updates.contacto_emergencia = usuario.contactoEmergencia ?? usuario.contacto_emergencia ?? null;
        }

        await db('historial_hermanos').where('id', personaId).update(updates);
    } catch (err) {
        console.warn('⚠️ Error sincronizando usuario -> historial:', err.message);
    }
}

module.exports = {
    ETAPAS_VALIDAS,
    calcularEdad,
    joinApellidos,
    splitApellidos,
    cleanDni,
    sanitizeDateField,
    syncHistorialToUsuario,
    syncUsuarioToHistorial
};
