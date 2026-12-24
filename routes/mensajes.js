const express = require('express');
const router = express.Router();
const db = require('../db');
const Mensaje = require('../models/Mensaje');
const Usuario = require('../models/Usuario');
const { proteger, autorizarRoles } = require('../middleware/auth');
const { isSuperAdmin, getUserFraternidadId } = require('../utils/multiTenantFilter');

// @route   GET /api/mensajes/conversaciones
// @desc    Obtener lista de usuarios con los que tengo conversaciones y conteo de no leidos
// @access  Private
router.get('/conversaciones', proteger, async (req, res) => {
    try {
        const userId = String(req.usuario._id || req.usuario.id);

        const mensajes = await Mensaje.find({
            $or: [{ remitente: userId }, { destinatario: userId }]
        }).sort({ createdAt: -1 });

        const usuariosMap = new Map();

        for (const msg of mensajes) {
            const remId = String(msg.remitente_id || msg.remitente);
            const destId = String(msg.destinatario_id || msg.destinatario);
            const otroUsuarioId = remId === userId ? destId : remId;

            if (!usuariosMap.has(otroUsuarioId)) {
                usuariosMap.set(otroUsuarioId, {
                    ultimoMensaje: msg,
                    unreadCount: (!msg.leido && destId === userId) ? 1 : 0
                });
            } else if (!msg.leido && destId === userId) {
                usuariosMap.get(otroUsuarioId).unreadCount += 1;
            }
        }

        const otroIds = Array.from(usuariosMap.keys());
        const userMap = new Map();
        if (otroIds.length > 0) {
            const users = await db('usuarios')
                .whereIn('id', otroIds)
                .select('id', 'nombre', 'apellido', 'foto_url', 'cargo', 'fraternidad_id', 'rol');
            for (const u of users) {
                userMap.set(String(u.id), {
                    _id: u.id,
                    id: u.id,
                    nombre: u.nombre,
                    apellido: u.apellido,
                    foto: u.foto_url,
                    cargo: u.cargo,
                    fraternidadId: u.fraternidad_id,
                    rol: u.rol
                });
            }
        }

        const conversaciones = [];
        for (const [id, data] of usuariosMap) {
            const usuario = userMap.get(String(id));
            if (usuario) {
                conversaciones.push({
                    usuario,
                    ultimoMensaje: data.ultimoMensaje,
                    unreadCount: data.unreadCount
                });
            }
        }

        res.json({ success: true, conversaciones });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al obtener conversaciones' });
    }
});

// @route   GET /api/mensajes/admin/todas
// @desc    Obtener TODAS las conversaciones del sistema (Admin solamente)
// @access  Private (Admin/Consejo)
router.get('/admin/todas', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const esSuper = isSuperAdmin(req.usuario);
        const qFrat = req.query?.fraternidadId;
        const targetFratId = esSuper
            ? (qFrat && qFrat !== 'all-peru' && qFrat !== 'all' ? qFrat : null)
            : getUserFraternidadId(req.usuario);

        const mensajes = await Mensaje.find()
            .sort({ createdAt: -1 })
            .populate('remitente', 'nombre apellido foto cargo rol fraternidadId')
            .populate('destinatario', 'nombre apellido foto cargo rol fraternidadId');

        const conversacionesMap = new Map();

        for (const msg of mensajes) {
            if (!msg.remitente || !msg.destinatario) continue;

            if (targetFratId) {
                const remFrat = msg.remitente.fraternidadId;
                const destFrat = msg.destinatario.fraternidadId;
                const msgFrat = msg.fraternidadId || msg.fraternidad_id;
                const pertenece =
                    String(remFrat) === String(targetFratId) ||
                    String(destFrat) === String(targetFratId) ||
                    String(msgFrat) === String(targetFratId);
                if (!pertenece) continue;
            }

            const ids = [msg.remitente._id.toString(), msg.destinatario._id.toString()].sort();
            const key = ids.join('-');

            if (!conversacionesMap.has(key)) {
                conversacionesMap.set(key, {
                    usuario1: msg.remitente,
                    usuario2: msg.destinatario,
                    ultimoMensaje: msg,
                    count: 1
                });
            } else {
                conversacionesMap.get(key).count++;
            }
        }

        const conversaciones = Array.from(conversacionesMap.values());
        res.json({ success: true, conversaciones });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al obtener todas las conversaciones' });
    }
});

// @route   GET /api/mensajes/admin/chat/:user1Id/:user2Id
// @desc    Obtener mensajes entre dos usuarios cualesquiera (Admin solamente)
// @access  Private (Admin/Consejo)
router.get('/admin/chat/:user1Id/:user2Id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const { user1Id, user2Id } = req.params;
        const esSuper = isSuperAdmin(req.usuario);
        const userFrat = getUserFraternidadId(req.usuario);

        if (!esSuper) {
            const participants = await db('usuarios')
                .whereIn('id', [user1Id, user2Id])
                .select('id', 'fraternidad_id', 'rol');
            const belongs =
                participants.length === 2 &&
                participants.every((u) => {
                    if (['superadmin', 'admin_nacional'].includes(String(u.rol || '').toLowerCase())) {
                        return false;
                    }
                    return !userFrat || !u.fraternidad_id || String(u.fraternidad_id) === String(userFrat);
                });
            if (!belongs) {
                return res.status(403).json({
                    success: false,
                    message: 'No tienes permiso para leer conversaciones de otra fraternidad.'
                });
            }
        }

        const mensajes = await Mensaje.find({
            $or: [
                { remitente: user1Id, destinatario: user2Id },
                { remitente: user2Id, destinatario: user1Id }
            ]
        })
            .sort({ createdAt: 1 })
            .populate('remitente', 'nombre apellido')
            .populate('destinatario', 'nombre apellido');

        res.json({ success: true, mensajes });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al obtener mensajes de la conversación' });
    }
});

// @route   GET /api/mensajes/:usuarioId
// @desc    Obtener mensajes con un usuario específico
// @access  Private
router.get('/:usuarioId', proteger, async (req, res) => {
    try {
        const miId = req.usuario._id;
        const otroId = req.params.usuarioId;

        if (!isSuperAdmin(req.usuario)) {
            const userFrat = getUserFraternidadId(req.usuario);
            const otro = await db('usuarios').where('id', otroId).select('id', 'fraternidad_id').first();
            if (otro && userFrat && otro.fraternidad_id && String(otro.fraternidad_id) !== String(userFrat)) {
                return res.status(403).json({
                    success: false,
                    message: 'No tienes permiso para acceder a mensajes de otra fraternidad'
                });
            }
        }

        const mensajes = await Mensaje.find({
            $or: [
                { remitente: miId, destinatario: otroId },
                { remitente: otroId, destinatario: miId }
            ]
        })
            .sort({ createdAt: 1 })
            .populate('remitente', 'nombre apellido')
            .populate('destinatario', 'nombre apellido');

        // Marcar como leídos los mensajes recibidos
        await Mensaje.updateMany(
            { remitente: otroId, destinatario: miId, leido: false },
            { leido: true }
        );

        res.json({ success: true, mensajes });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al obtener mensajes' });
    }
});

// @route   POST /api/mensajes
// @desc    Enviar un mensaje
// @access  Private
router.post('/', proteger, async (req, res) => {
    try {
        const { destinatarioId, contenido } = req.body;
        if (!destinatarioId || !String(contenido || '').trim()) {
            return res.status(400).json({ success: false, message: 'Destinatario y contenido son requeridos' });
        }

        const destinatario = await Usuario.findById(destinatarioId);
        if (!destinatario || !destinatario.activo) {
            return res.status(404).json({ success: false, message: 'Destinatario no encontrado o inactivo' });
        }

        if (!isSuperAdmin(req.usuario)) {
            const userFrat = getUserFraternidadId(req.usuario);
            const destFrat = destinatario.fraternidadId || destinatario.fraternidad_id;
            if (userFrat && destFrat && String(userFrat) !== String(destFrat)) {
                return res.status(403).json({ success: false, message: 'No puedes enviar mensajes a otra fraternidad' });
            }
        }

        const mensaje = await Mensaje.create({
            remitente: req.usuario._id,
            destinatario: destinatarioId,
            contenido: String(contenido).trim(),
            fraternidadId: getUserFraternidadId(req.usuario)
        });

        const mensajePoblado = await Mensaje.findById(mensaje._id)
            .populate('remitente', 'nombre apellido')
            .populate('destinatario', 'nombre apellido');

        res.status(201).json({ success: true, mensaje: mensajePoblado });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al enviar mensaje' });
    }
});

module.exports = router;
