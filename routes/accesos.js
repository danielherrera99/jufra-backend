const express = require('express');
const router = express.Router();
const QRCode = require('qrcode');
const db = require('../db');
const { proteger, autorizarRoles } = require('../middleware/auth');
const { isSuperAdmin, isAllFilter, getUserFraternidadId } = require('../utils/multiTenantFilter');
const { registrarAuditoria, normalizeArea } = require('../utils/auditoria');

// Pendientes y Activos accesibles para Consejo y Administrador de cada fraternidad; Auditoría exclusiva SuperAdmin
router.use(proteger, autorizarRoles('admin', 'consejo'));

const ROLES_LOCALES = ['miembro', 'consejo', 'admin'];
const ROLES_CONSEJO_ASIGNABLES = ['miembro', 'consejo'];
const ROLES_NACIONALES = ['superadmin', 'admin_nacional'];

function isLocalOrNationalAdmin(usuario) {
    return isSuperAdmin(usuario) || String(usuario?.rol || '').toLowerCase() === 'admin';
}

function getAllowedRolesForCaller(usuario) {
    if (isSuperAdmin(usuario)) return [...ROLES_LOCALES, ...ROLES_NACIONALES];
    if (isLocalOrNationalAdmin(usuario)) return ROLES_LOCALES;
    return ROLES_CONSEJO_ASIGNABLES;
}

function resolveScopedFraternidadId(req) {
    if (isSuperAdmin(req.usuario)) {
        const raw = req.query?.fraternidadId || req.body?.fraternidadId || req.body?.fraternidad_id;
        return !isAllFilter(raw) ? raw : null;
    }
    return getUserFraternidadId(req.usuario);
}

function canAdminTouchUser(req, targetUser) {
    if (!targetUser) return false;
    if (isSuperAdmin(req.usuario)) return true;

    const targetRole = String(targetUser.rol || '').toLowerCase();
    if (ROLES_NACIONALES.includes(targetRole)) return false;
    if (!isLocalOrNationalAdmin(req.usuario) && targetRole === 'admin') return false;

    const adminFrat = getUserFraternidadId(req.usuario);
    const targetFrat = targetUser.fraternidad_id || targetUser.fraternidadId;
    if (!adminFrat) return false;
    if (!targetFrat) return true;
    return String(adminFrat) === String(targetFrat);
}

function canAdminTouchSolicitud(req, solicitud) {
    if (!solicitud) return false;
    if (isSuperAdmin(req.usuario)) return true;
    const adminFrat = getUserFraternidadId(req.usuario);
    const solFrat = solicitud.fraternidad_id || solicitud.fraternidadId;
    if (!adminFrat) return false;
    if (!solFrat) return true;
    return String(adminFrat) === String(solFrat);
}

function cleanDniStr(val) {
    return String(val || '').replace(/\D/g, '').trim();
}

function formatRolLabel(rol) {
    switch (String(rol || '').toLowerCase()) {
        case 'superadmin':
        case 'admin_nacional':
            return 'Admin. Nacional';
        case 'admin':
            return 'Administrador';
        case 'consejo':
            return 'Animador / Comisión';
        default:
            return 'Hermano (Miembro)';
    }
}

// @route   GET /api/accesos/resumen
// @desc    Listar cuentas pendientes, solicitudes web ("Únete") y cuentas activas por fraternidad
// @access  Private (Admin)
router.get('/resumen', async (req, res) => {
    try {
        const targetFratId = resolveScopedFraternidadId(req);

        // Cargar usuarios enriquecidos con su fraternidad y ficha en historial_hermanos
        let usersQuery = db('usuarios as u')
            .leftJoin('fraternidades as f', 'u.fraternidad_id', 'f.id')
            .leftJoin('historial_hermanos as h', 'u.persona_id', 'h.id')
            .select(
                'u.id',
                'u.nombre',
                'u.apellido',
                'u.username',
                'u.email',
                'u.telefono',
                'u.dni',
                'u.rol',
                'u.cargo',
                'u.etapa_formacion',
                'u.activo',
                'u.estado_acceso',
                'u.fraternidad_id',
                'u.persona_id',
                'u.created_at',
                'f.nombre as fraternidad_nombre',
                'h.id as padron_id',
                'h.dni as padron_dni',
                'h.etapa_actual as padron_etapa',
                'h.estado_actual as padron_estado',
                'h.fraternidad_id as padron_fraternidad_id'
            );

        if (targetFratId) {
            usersQuery = usersQuery.where('u.fraternidad_id', targetFratId);
        }

        const userRows = await usersQuery.orderBy('u.created_at', 'desc');

        // Cargar padrón por DNI para usuarios antiguos sin persona_id vinculado
        const dnisSinLink = userRows
            .filter((u) => !u.padron_id && cleanDniStr(u.dni))
            .map((u) => cleanDniStr(u.dni));

        const padronByDni = {};
        if (dnisSinLink.length > 0) {
            const padronRows = await db('historial_hermanos as h')
                .leftJoin('fraternidades as pf', 'h.fraternidad_id', 'pf.id')
                .whereIn('h.dni', [...new Set(dnisSinLink)])
                .select('h.id', 'h.dni', 'h.etapa_actual', 'h.estado_actual', 'pf.nombre as fraternidad_nombre');
            for (const p of padronRows) {
                padronByDni[cleanDniStr(p.dni)] = p;
            }
        }

        // Mapear fraternidad de padron si tiene padron_fraternidad_id
        const fratRows = await db('fraternidades').select('id', 'nombre');
        const fratNameMap = {};
        for (const f of fratRows) {
            fratNameMap[f.id] = f.nombre;
        }

        const mapUser = (u) => {
            const fallbackPadron = !u.padron_id && u.dni ? padronByDni[cleanDniStr(u.dni)] : null;
            const enPadron = Boolean(u.padron_id || fallbackPadron);
            const padronEtapa = u.padron_etapa || fallbackPadron?.etapa_actual || u.etapa_formacion || 'aspirante';
            const padronFratNombre = u.padron_fraternidad_id
                ? (fratNameMap[u.padron_fraternidad_id] || u.fraternidad_nombre)
                : (fallbackPadron?.fraternidad_nombre || u.fraternidad_nombre || 'JUFRA');

            return {
                id: u.id,
                tipoFuente: 'panel',
                nombre: u.nombre || '',
                apellido: u.apellido || '',
                nombreCompleto: `${u.nombre || ''} ${u.apellido || ''}`.trim() || u.username,
                username: u.username || '',
                email: u.email || '',
                telefono: u.telefono || '',
                dni: u.padron_dni || u.dni || '',
                rol: u.rol || 'miembro',
                cargo: u.cargo || 'ninguno',
                etapaFormacion: u.etapa_formacion || 'aspirante',
                activo: Boolean(u.activo),
                estadoAcceso: u.estado_acceso || (u.activo ? 'activo' : 'pendiente'),
                fraternidadId: u.fraternidad_id,
                fraternidadNombre: u.fraternidad_nombre || 'JUFRA',
                personaId: u.persona_id || fallbackPadron?.id || null,
                enPadron,
                padronEtapa,
                padronEstado: u.padron_estado || fallbackPadron?.estado_actual || 'activo',
                padronFraternidadNombre: padronFratNombre,
                createdAt: u.created_at
            };
        };

        const mappedUsers = userRows.map(mapUser);
        const pendientesPanel = mappedUsers.filter(
            (u) => !u.activo && !['revocado', 'rechazado'].includes(String(u.estadoAcceso).toLowerCase())
        );
        const activos = mappedUsers
            .filter((u) => u.activo)
            .sort((a, b) => a.nombreCompleto.localeCompare(b.nombreCompleto, 'es', { sensitivity: 'base' }));

        // Solicitudes web públicas pendientes ("Únete") filtradas por fraternidad
        let solQuery = db('solicitudes as s')
            .leftJoin('fraternidades as f', 's.fraternidad_id', 'f.id')
            .where('s.estado', 'pendiente')
            .select(
                's.id',
                's.nombre',
                's.edad',
                's.telefono',
                's.mensaje',
                's.estado',
                's.fraternidad_id',
                's.created_at',
                'f.nombre as fraternidad_nombre'
            );

        if (targetFratId) {
            solQuery = solQuery.where('s.fraternidad_id', targetFratId);
        }

        const solRows = await solQuery.orderBy('s.created_at', 'desc');
        const pendientesWeb = solRows.map((s) => ({
            id: s.id,
            tipoFuente: 'web',
            nombreCompleto: s.nombre || 'Visitante Web',
            edad: s.edad,
            telefono: s.telefono || '',
            mensaje: s.mensaje || '',
            estado: s.estado || 'pendiente',
            fraternidadId: s.fraternidad_id,
            fraternidadNombre: s.fraternidad_nombre || 'JUFRA Pomalca',
            enPadron: false,
            createdAt: s.created_at
        }));

        res.json({
            success: true,
            pendientesPanel,
            pendientesWeb,
            activos,
            counts: {
                pendientesPanel: pendientesPanel.length,
                pendientesWeb: pendientesWeb.length,
                pendientesTotal: pendientesPanel.length + pendientesWeb.length,
                activosTotal: activos.length
            }
        });
    } catch (error) {
        console.error('Error en GET /api/accesos/resumen:', error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener cuentas y solicitudes',
            error: error.message
        });
    }
});

// @route   PUT /api/accesos/usuarios/:id/aprobar
// @desc    Aprobar cuenta pendiente asignando rol
// @access  Private (Admin)
router.put('/usuarios/:id/aprobar', async (req, res) => {
    try {
        const target = await db('usuarios').where('id', req.params.id).first();
        if (!target) {
            return res.status(404).json({ success: false, message: 'Cuenta no encontrada.' });
        }
        if (!canAdminTouchUser(req, target)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso sobre usuarios de otra fraternidad.' });
        }

        const requestedRol = String(req.body?.rol || target.rol || 'miembro').toLowerCase().trim();
        const allowedRoles = getAllowedRolesForCaller(req.usuario);
        const finalRol = allowedRoles.includes(requestedRol) ? requestedRol : 'miembro';

        let codigoQr = target.codigo_qr;
        if (!codigoQr) {
            try {
                const qrPayload = JSON.stringify({
                    id: target.id,
                    nombre: `${target.nombre || ''} ${target.apellido || ''}`.trim() || target.username,
                    username: target.username
                });
                codigoQr = await QRCode.toDataURL(qrPayload);
            } catch (_) {
                codigoQr = target.codigo_qr;
            }
        }

        await db('usuarios')
            .where('id', target.id)
            .update({
                activo: true,
                estado_acceso: 'activo',
                rol: finalRol,
                codigo_qr: codigoQr,
                updated_at: new Date()
            });

        const targetNombre = `${target.nombre || ''} ${target.apellido || ''}`.trim() || target.username;
        await registrarAuditoria({
            usuario: req.usuario,
            accion: 'CUENTA APROBADA',
            area: 'accesos',
            modulo: 'Accesos',
            descripcion: `Aprobó el acceso al panel de ${targetNombre} con rol ${formatRolLabel(finalRol)}`,
            detalles: {
                usuarioAprobado: targetNombre,
                correo: target.email || null,
                dni: target.dni || null,
                rolAsignado: finalRol
            },
            fraternidadId: target.fraternidad_id
        });

        res.json({
            success: true,
            message: `Acceso aprobado para ${targetNombre} (${formatRolLabel(finalRol)}).`
        });
    } catch (error) {
        console.error('Error en PUT /api/accesos/usuarios/:id/aprobar:', error);
        res.status(500).json({ success: false, message: 'Error al aprobar cuenta.', error: error.message });
    }
});

// @route   PUT /api/accesos/usuarios/:id/rol
// @desc    Cambiar rol en vivo de una cuenta activa
// @access  Private (Admin)
router.put('/usuarios/:id/rol', async (req, res) => {
    try {
        const target = await db('usuarios').where('id', req.params.id).first();
        if (!target) {
            return res.status(404).json({ success: false, message: 'Usuario no encontrado.' });
        }
        if (!canAdminTouchUser(req, target)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para modificar usuarios de otra fraternidad.' });
        }

        const selfId = req.usuario._id || req.usuario.id;
        const nextRol = String(req.body?.rol || '').toLowerCase().trim();
        const allowedRoles = getAllowedRolesForCaller(req.usuario);

        if (!allowedRoles.includes(nextRol)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para asignar este rol.' });
        }
        if (String(target.id) === String(selfId) && nextRol !== String(target.rol).toLowerCase()) {
            return res.status(400).json({
                success: false,
                message: 'Por seguridad, no puedes cambiar o degradar tu propio rol de Administrador.'
            });
        }

        const prevRol = target.rol;
        await db('usuarios')
            .where('id', target.id)
            .update({ rol: nextRol, updated_at: new Date() });

        const targetNombre = `${target.nombre || ''} ${target.apellido || ''}`.trim() || target.username;
        await registrarAuditoria({
            usuario: req.usuario,
            accion: 'CAMBIO DE ROL',
            area: 'accesos',
            modulo: 'Accesos',
            descripcion: `Actualizó el rol de ${targetNombre} de ${formatRolLabel(prevRol)} a ${formatRolLabel(nextRol)}`,
            detalles: {
                usuario: targetNombre,
                dni: target.dni || null,
                rolAnterior: prevRol,
                rolNuevo: nextRol
            },
            fraternidadId: target.fraternidad_id
        });

        res.json({
            success: true,
            message: `Rol actualizado a ${formatRolLabel(nextRol)}.`
        });
    } catch (error) {
        console.error('Error en PUT /api/accesos/usuarios/:id/rol:', error);
        res.status(500).json({ success: false, message: 'Error al cambiar rol.', error: error.message });
    }
});

// Handler compartido para rechazar solicitud pendiente o revocar cuenta activa
async function handleRejectOrRevokeUser(req, res) {
    try {
        const target = await db('usuarios').where('id', req.params.id).first();
        if (!target) {
            return res.status(404).json({ success: false, message: 'Cuenta no encontrada.' });
        }
        if (!canAdminTouchUser(req, target)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso sobre usuarios de otra fraternidad.' });
        }

        const selfId = req.usuario._id || req.usuario.id;
        if (String(target.id) === String(selfId)) {
            return res.status(400).json({
                success: false,
                message: 'No puedes revocar ni eliminar tu propia cuenta de Administrador mientras estás conectado.'
            });
        }

        const targetNombre = `${target.nombre || ''} ${target.apellido || ''}`.trim() || target.username;
        const estabaActivo = Boolean(target.activo);

        if (!estabaActivo) {
            // Solicitud pendiente: eliminar registro físico (con fallback seguro si tiene FKs)
            try {
                await db('usuarios').where('id', target.id).del();
            } catch (_) {
                await db('usuarios')
                    .where('id', target.id)
                    .update({ activo: false, estado_acceso: 'rechazado', updated_at: new Date() });
            }

            await registrarAuditoria({
                usuario: req.usuario,
                accion: 'SOLICITUD RECHAZADA',
                area: 'accesos',
                modulo: 'Accesos',
                descripcion: `Rechazó y eliminó la solicitud de acceso de ${targetNombre}`,
                detalles: {
                    usuario: targetNombre,
                    correo: target.email || null,
                    dni: target.dni || null
                },
                fraternidadId: target.fraternidad_id
            });

            return res.json({
                success: true,
                message: `Solicitud de ${targetNombre} rechazada correctamente.`
            });
        }

        // Cuenta activa: revocar acceso manteniendo integridad de historial y padrón
        await db('usuarios')
            .where('id', target.id)
            .update({
                activo: false,
                estado_acceso: 'revocado',
                updated_at: new Date()
            });

        await registrarAuditoria({
            usuario: req.usuario,
            accion: 'ACCESO REVOCADO',
            area: 'accesos',
            modulo: 'Accesos',
            descripcion: `Revocó el acceso al sistema de ${targetNombre} (Rol previo: ${formatRolLabel(target.rol)})`,
            detalles: {
                usuario: targetNombre,
                correo: target.email || null,
                dni: target.dni || null,
                rolPrevio: target.rol
            },
            fraternidadId: target.fraternidad_id
        });

        res.json({
            success: true,
            message: `Acceso de ${targetNombre} revocado correctamente.`
        });
    } catch (error) {
        console.error('Error revocando/rechazando usuario:', error);
        res.status(500).json({ success: false, message: 'Error al procesar la acción.', error: error.message });
    }
}

router.put('/usuarios/:id/rechazar', handleRejectOrRevokeUser);
router.delete('/usuarios/:id', handleRejectOrRevokeUser);

// @route   PUT /api/accesos/solicitudes/:id/aprobar
// @desc    Aprobar / marcar como contactada una solicitud web pública ("Únete")
// @access  Private (Admin)
router.put('/solicitudes/:id/aprobar', async (req, res) => {
    try {
        const solicitud = await db('solicitudes').where('id', req.params.id).first();
        if (!solicitud) {
            return res.status(404).json({ success: false, message: 'Solicitud web no encontrada.' });
        }
        if (!canAdminTouchSolicitud(req, solicitud)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso sobre solicitudes de otra fraternidad.' });
        }

        await db('solicitudes')
            .where('id', solicitud.id)
            .update({ estado: 'contactado', updated_at: new Date() });

        await registrarAuditoria({
            usuario: req.usuario,
            accion: 'SOLICITUD WEB APROBADA',
            area: 'accesos',
            modulo: 'Solicitudes Web',
            descripcion: `Aprobó/marcó como contactada la solicitud web de ${solicitud.nombre}`,
            detalles: {
                nombre: solicitud.nombre,
                telefono: solicitud.telefono,
                edad: solicitud.edad
            },
            fraternidadId: solicitud.fraternidad_id
        });

        res.json({ success: true, message: `Solicitud de ${solicitud.nombre} marcada como contactada.` });
    } catch (error) {
        console.error('Error en PUT /api/accesos/solicitudes/:id/aprobar:', error);
        res.status(500).json({ success: false, message: 'Error al aprobar solicitud web.', error: error.message });
    }
});

// @route   PUT /api/accesos/solicitudes/:id/rechazar
// @desc    Rechazar / descartar una solicitud web pública ("Únete")
// @access  Private (Admin)
router.put('/solicitudes/:id/rechazar', async (req, res) => {
    try {
        const solicitud = await db('solicitudes').where('id', req.params.id).first();
        if (!solicitud) {
            return res.status(404).json({ success: false, message: 'Solicitud web no encontrada.' });
        }
        if (!canAdminTouchSolicitud(req, solicitud)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso sobre solicitudes de otra fraternidad.' });
        }

        await db('solicitudes')
            .where('id', solicitud.id)
            .update({ estado: 'descartado', updated_at: new Date() });

        await registrarAuditoria({
            usuario: req.usuario,
            accion: 'SOLICITUD WEB RECHAZADA',
            area: 'accesos',
            modulo: 'Solicitudes Web',
            descripcion: `Rechazó/descartó la solicitud web de ${solicitud.nombre}`,
            detalles: {
                nombre: solicitud.nombre,
                telefono: solicitud.telefono
            },
            fraternidadId: solicitud.fraternidad_id
        });

        res.json({ success: true, message: `Solicitud web de ${solicitud.nombre} rechazada.` });
    } catch (error) {
        console.error('Error en PUT /api/accesos/solicitudes/:id/rechazar:', error);
        res.status(500).json({ success: false, message: 'Error al rechazar solicitud web.', error: error.message });
    }
});

// @route   DELETE /api/accesos/solicitudes/:id
// @desc    Eliminar permanentemente una solicitud web pública
// @access  Private (Admin)
router.delete('/solicitudes/:id', async (req, res) => {
    try {
        const solicitud = await db('solicitudes').where('id', req.params.id).first();
        if (!solicitud) {
            return res.status(404).json({ success: false, message: 'Solicitud web no encontrada.' });
        }
        if (!canAdminTouchSolicitud(req, solicitud)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso sobre solicitudes de otra fraternidad.' });
        }

        await db('solicitudes').where('id', solicitud.id).del();

        await registrarAuditoria({
            usuario: req.usuario,
            accion: 'SOLICITUD WEB ELIMINADA',
            area: 'accesos',
            modulo: 'Solicitudes Web',
            descripcion: `Eliminó la solicitud web de ${solicitud.nombre}`,
            detalles: {
                nombre: solicitud.nombre,
                telefono: solicitud.telefono
            },
            fraternidadId: solicitud.fraternidad_id
        });

        res.json({ success: true, message: `Solicitud de ${solicitud.nombre} eliminada.` });
    } catch (error) {
        console.error('Error en DELETE /api/accesos/solicitudes/:id:', error);
        res.status(500).json({ success: false, message: 'Error al eliminar solicitud web.', error: error.message });
    }
});

// @route   GET /api/accesos/auditoria
// @desc    Consultar historial cronológico de auditoría filtrado por fraternidad y área
// @access  Private (Solo Super Admin Nacional)
router.get('/auditoria', async (req, res) => {
    try {
        if (!isSuperAdmin(req.usuario)) {
            return res.status(403).json({
                success: false,
                message: 'La sección de Auditoría es exclusiva de la Administración Nacional.'
            });
        }
        const targetFratId = resolveScopedFraternidadId(req);
        const areaParam = req.query?.area ? normalizeArea(req.query.area) : null;
        const limitVal = Math.min(Math.max(parseInt(req.query?.limit, 10) || 120, 10), 300);

        let query = db('auditoria_accesos as a')
            .leftJoin('fraternidades as f', 'a.fraternidad_id', 'f.id')
            .select(
                'a.id',
                'a.usuario_id',
                'a.actor_nombre',
                'a.actor_email',
                'a.accion',
                'a.area',
                'a.modulo',
                'a.descripcion',
                'a.detalles',
                'a.fraternidad_id',
                'a.created_at',
                'f.nombre as fraternidad_nombre'
            );

        if (targetFratId) {
            query = query.where('a.fraternidad_id', targetFratId);
        }
        if (areaParam) {
            query = query.where('a.area', areaParam);
        }

        const logs = await query.orderBy('a.created_at', 'desc').limit(limitVal);
        res.json({
            success: true,
            count: logs.length,
            logs
        });
    } catch (error) {
        console.error('Error en GET /api/accesos/auditoria:', error);
        res.status(500).json({ success: false, message: 'Error al obtener registros de auditoría.', error: error.message });
    }
});

// @route   DELETE /api/accesos/auditoria/limpiar
// @desc    Limpiar registros antiguos de auditoría (por defecto > 30 días)
// @access  Private (Solo Super Admin Nacional)
router.delete('/auditoria/limpiar', async (req, res) => {
    try {
        if (!isSuperAdmin(req.usuario)) {
            return res.status(403).json({
                success: false,
                message: 'La limpieza de Auditoría es exclusiva de la Administración Nacional.'
            });
        }
        const targetFratId = resolveScopedFraternidadId(req);
        const dias = req.query?.dias !== undefined ? parseInt(req.query.dias, 10) : 30;
        const safeDias = Number.isNaN(dias) || dias < 0 ? 30 : dias;

        let delQuery = db('auditoria_accesos');
        if (targetFratId) {
            delQuery = delQuery.where('fraternidad_id', targetFratId);
        }
        if (safeDias > 0) {
            const cutoff = new Date(Date.now() - safeDias * 24 * 60 * 60 * 1000);
            delQuery = delQuery.where('created_at', '<', cutoff);
        }

        const deletedCount = await delQuery.del();

        await registrarAuditoria({
            usuario: req.usuario,
            accion: 'LIMPIEZA DE AUDITORÍA',
            area: 'accesos',
            modulo: 'Accesos',
            descripcion: safeDias > 0
                ? `Limpió ${deletedCount} registro(s) de auditoría con más de ${safeDias} días de antigüedad`
                : `Limpió ${deletedCount} registro(s) del historial de auditoría`,
            detalles: { eliminados: deletedCount, diasAntiguedad: safeDias },
            fraternidadId: targetFratId || getUserFraternidadId(req.usuario)
        });

        res.json({
            success: true,
            deletedCount,
            message: deletedCount > 0
                ? `Se eliminaron ${deletedCount} registro(s) antiguos.`
                : `No hay registros con más de ${safeDias} días para limpiar.`
        });
    } catch (error) {
        console.error('Error en DELETE /api/accesos/auditoria/limpiar:', error);
        res.status(500).json({ success: false, message: 'Error al limpiar registros de auditoría.', error: error.message });
    }
});

module.exports = router;
