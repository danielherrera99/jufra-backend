const express = require('express');
const router = express.Router();
const db = require('../db');
const Peticion = require('../models/Peticion');
const { proteger } = require('../middleware/auth');
const {
    buildMultiTenantFilter,
    resolveTargetFraternidadId,
    parseEsNacional,
    canModifyItem,
    isSuperAdmin
} = require('../utils/multiTenantFilter');

async function attachOraciones(peticiones) {
    const list = Array.isArray(peticiones) ? peticiones : [peticiones];
    const ids = list.map(p => p?.id).filter(Boolean);
    if (ids.length === 0) {
        list.forEach(p => { if (p) p.oraciones = []; });
        return;
    }

    const rows = await db('peticion_oraciones')
        .whereIn('peticion_id', ids)
        .orderBy('fecha', 'desc');

    const map = new Map();
    for (const r of rows) {
        if (!map.has(r.peticion_id)) map.set(r.peticion_id, []);
        map.get(r.peticion_id).push({ usuario: r.usuario_id, fecha: r.fecha });
    }

    for (const p of list) {
        if (p) p.oraciones = map.get(p.id) || [];
    }
}

// @route   GET /api/peticiones
// @desc    Obtener todas las peticiones recientes
// @access  Private
router.get('/', proteger, async (req, res) => {
    try {
        const filtro = buildMultiTenantFilter(req, {}, { allowNational: true });
        const peticiones = await Peticion.find(filtro)
            .sort({ createdAt: -1 })
            .populate('autor', 'nombre apellido foto')
            .limit(100);

        await attachOraciones(peticiones);

        res.status(200).json({
            success: true,
            count: peticiones.length,
            peticiones
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener peticiones'
        });
    }
});

// @route   POST /api/peticiones
// @desc    Crear nueva petición
// @access  Private
router.post('/', proteger, async (req, res) => {
    try {
        const { contenido, anonimo, motivo, atendida } = req.body;

        const peticion = await Peticion.create({
            contenido,
            anonimo: Boolean(anonimo),
            motivo: motivo ? String(motivo).trim() : 'General',
            atendida: Boolean(atendida),
            autor: req.usuario._id,
            fraternidadId: resolveTargetFraternidadId(req),
            esNacional: parseEsNacional(req)
        });

        await peticion.populate('autor', 'nombre apellido foto');
        peticion.oraciones = [];

        res.status(201).json({
            success: true,
            message: 'Petición creada exitosamente',
            peticion
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al crear petición'
        });
    }
});

// @route   PUT /api/peticiones/:id/orar
// @desc    Agregar o quitar oración a una petición (toggle)
// @access  Private
router.put('/:id/orar', proteger, async (req, res) => {
    try {
        const peticion = await Peticion.findById(req.params.id);

        if (!peticion) {
            return res.status(404).json({ success: false, message: 'Petición no encontrada' });
        }

        const existing = await db('peticion_oraciones')
            .where({ peticion_id: peticion.id, usuario_id: req.usuario._id })
            .first();

        if (existing) {
            await db('peticion_oraciones')
                .where({ peticion_id: peticion.id, usuario_id: req.usuario._id })
                .del();
        } else {
            await db('peticion_oraciones').insert({
                peticion_id: peticion.id,
                usuario_id: req.usuario._id
            });
        }

        const rows = await db('peticion_oraciones')
            .where('peticion_id', peticion.id)
            .orderBy('fecha', 'desc');

        res.status(200).json({
            success: true,
            oraciones: rows.map(r => ({ usuario: r.usuario_id, fecha: r.fecha }))
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al registrar oración'
        });
    }
});

// @route   PUT /api/peticiones/:id/atender
// @desc    Marcar/desmarcar petición como atendida
// @access  Private (Autor/Admin/Consejo)
router.put('/:id/atender', proteger, async (req, res) => {
    try {
        let peticion = await Peticion.findById(req.params.id);

        if (!peticion) {
            return res.status(404).json({ success: false, message: 'Petición no encontrada' });
        }

        const esAutor = String(peticion.autor_id || peticion.autor) === String(req.usuario._id);
        const esAdminLocal = ['admin', 'consejo'].includes(req.usuario.rol) && canModifyItem(req, peticion);
        if (!esAutor && !esAdminLocal && !isSuperAdmin(req.usuario)) {
            return res.status(401).json({ success: false, message: 'No autorizado' });
        }

        const nuevoEstado = req.body.atendida !== undefined ? Boolean(req.body.atendida) : !Boolean(peticion.atendida);

        peticion = await Peticion.findByIdAndUpdate(
            req.params.id,
            { atendida: nuevoEstado },
            { new: true, runValidators: true }
        );

        await peticion.populate('autor', 'nombre apellido foto');
        await attachOraciones(peticion);

        res.status(200).json({
            success: true,
            peticion
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al actualizar estado de petición'
        });
    }
});

// @route   PUT /api/peticiones/:id
// @desc    Actualizar petición
// @access  Private (Autor/Admin/Consejo)
router.put('/:id', proteger, async (req, res) => {
    try {
        let peticion = await Peticion.findById(req.params.id);

        if (!peticion) {
            return res.status(404).json({ success: false, message: 'Petición no encontrada' });
        }

        // Verificar si es el autor o admin/consejo de la misma fraternidad (o superadmin)
        const esAutor = String(peticion.autor_id || peticion.autor) === String(req.usuario._id);
        const esAdminLocal = ['admin', 'consejo'].includes(req.usuario.rol) && canModifyItem(req, peticion);
        if (!esAutor && !esAdminLocal && !isSuperAdmin(req.usuario)) {
            return res.status(401).json({ success: false, message: 'No autorizado' });
        }

        const datosActualizar = {};
        if (req.body.contenido !== undefined) datosActualizar.contenido = req.body.contenido;
        if (req.body.anonimo !== undefined) datosActualizar.anonimo = Boolean(req.body.anonimo);
        if (req.body.motivo !== undefined) datosActualizar.motivo = String(req.body.motivo).trim() || 'General';
        if (req.body.atendida !== undefined) datosActualizar.atendida = Boolean(req.body.atendida);
        if (req.body.esNacional !== undefined) datosActualizar.esNacional = parseEsNacional(req);

        peticion = await Peticion.findByIdAndUpdate(req.params.id, datosActualizar, {
            new: true,
            runValidators: true
        });

        await peticion.populate('autor', 'nombre apellido foto');
        await attachOraciones(peticion);

        res.status(200).json({
            success: true,
            message: 'Petición actualizada exitosamente',
            peticion
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al actualizar petición'
        });
    }
});

// @route   DELETE /api/peticiones/:id
// @desc    Eliminar petición
// @access  Private (Autor/Admin/Consejo)
router.delete('/:id', proteger, async (req, res) => {
    try {
        const peticion = await Peticion.findById(req.params.id);

        if (!peticion) {
            return res.status(404).json({ success: false, message: 'Petición no encontrada' });
        }

        // Verificar si es el autor o admin/consejo de la misma fraternidad (o superadmin)
        const esAutor = String(peticion.autor_id || peticion.autor) === String(req.usuario._id);
        const esAdminLocal = ['admin', 'consejo'].includes(req.usuario.rol) && canModifyItem(req, peticion);
        if (!esAutor && !esAdminLocal && !isSuperAdmin(req.usuario)) {
            return res.status(401).json({ success: false, message: 'No autorizado' });
        }

        await db('peticion_oraciones').where('peticion_id', peticion.id).del();
        await peticion.deleteOne();

        res.status(200).json({
            success: true,
            message: 'Petición eliminada exitosamente'
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al eliminar petición'
        });
    }
});

module.exports = router;
