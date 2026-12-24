const express = require('express');
const router = express.Router();
const db = require('../db');
const Solicitud = require('../models/Solicitud');
const Fraternidad = require('../models/Fraternidad');
const Usuario = require('../models/Usuario');
const { proteger, autorizarRoles } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/security');
const { enviarNotificacionGrupal } = require('../utils/expoPush');

const publicSolicitudLimiter = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 10,
    keyPrefix: 'public-solicitudes',
    message: 'Has enviado demasiadas solicitudes recientemente. Por favor intenta más tarde o escribe por WhatsApp.'
});
const { buildMultiTenantFilter, canModifyItem, isSuperAdmin, isAllFilter, getUserFraternidadId } = require('../utils/multiTenantFilter');
const { registrarAuditoria } = require('../utils/auditoria');

// @route   POST /api/solicitudes
// @desc    Crear una nueva solicitud (Público, desde la web)
// @access  Public
router.post('/', publicSolicitudLimiter, async (req, res) => {
    try {
        const { nombre, edad, telefono, mensaje } = req.body;
        
        if (!nombre || !edad || !telefono) {
            return res.status(400).json({ success: false, message: 'Faltan datos obligatorios' });
        }

        let targetFratId = req.body.fraternidadId || req.body.fraternidad_id || null;
        if (isAllFilter(targetFratId)) {
            targetFratId = null;
        }
        if (!targetFratId) {
            const pomalca = await db('fraternidades')
                .whereRaw('UPPER(nombre) LIKE ?', ['%POMALCA%'])
                .first();
            if (pomalca) targetFratId = pomalca.id;
        }

        const nuevaSolicitud = await Solicitud.create({
            nombre,
            edad,
            telefono,
            mensaje: mensaje || '',
            fraternidadId: targetFratId
        });

        await registrarAuditoria({
            actorNombre: nombre,
            actorEmail: telefono,
            accion: 'SOLICITUD WEB',
            area: 'accesos',
            modulo: 'Solicitudes Web',
            descripcion: `Nueva solicitud desde la web pública ("Únete") de ${nombre}`,
            detalles: { nombre, edad, telefono },
            fraternidadId: targetFratId
        });

        // Notificar a los administradores y consejo de la fraternidad destino
        try {
            const queryAdmins = {
                activo: true,
                expoPushToken: { $ne: null },
                rol: { $in: ['admin', 'consejo', 'superadmin', 'admin_nacional'] }
            };
            const admins = await Usuario.find(queryAdmins);
            const targetAdmins = admins.filter((u) => {
                if (isSuperAdmin(u)) return true;
                if (!targetFratId) return true;
                const uFrat = getUserFraternidadId(u);
                return !uFrat || String(uFrat) === String(targetFratId);
            });
            const tokens = targetAdmins.map(u => u.expoPushToken);
            if (tokens.length > 0) {
                await enviarNotificacionGrupal(
                    tokens,
                    '👋 Nueva Solicitud de Ingreso',
                    `${nombre} quiere unirse a JUFRA. ¡Revisa las solicitudes!`,
                    { id: nuevaSolicitud._id, tipo: 'solicitud' }
                );
            }
        } catch (pushErr) {
            console.error('Error enviando notificaciones para nueva solicitud:', pushErr);
        }

        res.status(201).json({ success: true, data: nuevaSolicitud });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al crear la solicitud' });
    }
});

// @route   GET /api/solicitudes
// @desc    Obtener todas las solicitudes (filtradas por fraternidad)
// @access  Private (Admin/Consejo)
router.get('/', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const filtro = buildMultiTenantFilter(req, {}, { allowNational: false });
        const solicitudes = await Solicitud.find(filtro).sort({ createdAt: -1 });
        res.json({ success: true, solicitudes });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al obtener solicitudes' });
    }
});

// @route   PUT /api/solicitudes/:id
// @desc    Actualizar el estado de la solicitud
// @access  Private (Admin/Consejo)
router.put('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const { estado } = req.body;
        
        let solicitud = await Solicitud.findById(req.params.id);
        if (!solicitud) {
            return res.status(404).json({ success: false, message: 'Solicitud no encontrada' });
        }
        if (!canModifyItem(req, solicitud)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso sobre solicitudes de otra fraternidad' });
        }

        if (estado) solicitud.estado = estado;
        await solicitud.save();

        await registrarAuditoria({
            usuario: req.usuario,
            accion: estado === 'contactado' ? 'SOLICITUD WEB APROBADA' : estado === 'descartado' ? 'SOLICITUD WEB RECHAZADA' : 'SOLICITUD WEB ACTUALIZADA',
            area: 'accesos',
            modulo: 'Solicitudes Web',
            descripcion: `Actualizó solicitud web de ${solicitud.nombre} a "${estado || solicitud.estado}"`,
            detalles: { nombre: solicitud.nombre, telefono: solicitud.telefono, estado: estado || solicitud.estado },
            fraternidadId: solicitud.fraternidadId || solicitud.fraternidad_id
        });

        res.json({ success: true, data: solicitud });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al actualizar la solicitud' });
    }
});

// @route   DELETE /api/solicitudes/:id
// @desc    Eliminar una solicitud
// @access  Private (Admin/Consejo)
router.delete('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const solicitud = await Solicitud.findById(req.params.id);
        if (!solicitud) {
            return res.status(404).json({ success: false, message: 'Solicitud no encontrada' });
        }
        if (!canModifyItem(req, solicitud)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso sobre solicitudes de otra fraternidad' });
        }

        const fratId = solicitud.fraternidadId || solicitud.fraternidad_id;
        const nombreSol = solicitud.nombre;
        await solicitud.deleteOne();

        await registrarAuditoria({
            usuario: req.usuario,
            accion: 'SOLICITUD WEB ELIMINADA',
            area: 'accesos',
            modulo: 'Solicitudes Web',
            descripcion: `Eliminó la solicitud web de ${nombreSol}`,
            detalles: { nombre: nombreSol, telefono: solicitud.telefono },
            fraternidadId: fratId
        });

        res.json({ success: true, data: {} });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al eliminar la solicitud' });
    }
});

module.exports = router;
