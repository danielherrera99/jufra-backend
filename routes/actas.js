const express = require('express');
const router = express.Router();
const db = require('../db');
const Acta = require('../models/Acta');
const { proteger, autorizarRoles } = require('../middleware/auth');
const {
    buildMultiTenantFilter,
    resolveTargetFraternidadId,
    parseEsNacional,
    canAccessItem,
    canModifyItem
} = require('../utils/multiTenantFilter');
const { uploadPdfToDrive } = require('../utils/drive');
const { generarActaPDF } = require('../utils/pdfGenerator');

// Constante de identificación oficial de Jufra Pomalca
const JUFRA_POMALCA_ID = '00000000-6a0f-b53a-d327-e42a6db2faf7';

// @route   POST /api/actas
// @desc    Crear nueva acta
// @access  Private (Admin/Consejo)
router.post('/', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const { titulo, fecha, tipoReunion, contenido, asistentes, acuerdos } = req.body;
        const targetFraternidadId = resolveTargetFraternidadId(req);

        const acta = await Acta.create({
            titulo,
            fecha: fecha || new Date(),
            tipoReunion,
            contenido,
            asistentes,
            acuerdos,
            creadoPor: req.usuario._id,
            fraternidadId: targetFraternidadId,
            esNacional: parseEsNacional(req),
            lecturas: 0
        });

        await acta.populate('asistentes', 'nombre apellido foto');
        await acta.populate('acuerdos.responsable', 'nombre apellido');
        await acta.populate('creadoPor', 'nombre apellido cargo');

        // --- Generar PDF y subir a Google Drive (EXCLUSIVO PARA JUFRA POMALCA) ---
        // IMPORTANTE: El Drive actual pertenece exclusivamente a la cuenta de Jufra Pomalca.
        // Las actas de otras fraternidades NO se subirán a este Drive hasta que configuren el suyo propio.
        try {
            const isPomalca = String(targetFraternidadId) === JUFRA_POMALCA_ID;

            if (isPomalca) {
                const pdfBuffer = await generarActaPDF(acta);
                // Nombre del archivo: Acta - [Fecha] - [Titulo]
                const fechaLimpia = new Date(acta.fecha).toISOString().split('T')[0];
                const safeTitle = acta.titulo.replace(/[^a-zA-Z0-9]/g, '_');
                const pdfFileName = `Acta_${fechaLimpia}_${safeTitle}.pdf`;
                
                const driveLink = await uploadPdfToDrive(pdfBuffer, pdfFileName, 'actas');
                
                // Actualizar el acta con el link
                acta.archivoPDF = driveLink;
                await acta.save();
            } else {
                console.log(`[Drive] ℹ️ Subida a Google Drive omitida: La fraternidad "${targetFraternidadId}" no tiene Drive propio configurado (el Drive actual es exclusivo de Jufra Pomalca).`);
            }
        } catch (uploadError) {
            console.error('Error al generar o subir PDF de acta:', uploadError);
            // No bloqueamos la respuesta, el acta se creo exitosamente de todas formas.
        }

        res.status(201).json({
            success: true,
            message: 'Acta creada exitosamente',
            acta
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al crear acta',
            error: error.message
        });
    }
});

// @route   GET /api/actas
// @desc    Obtener todas las actas
// @access  Private
router.get('/', proteger, async (req, res) => {
    try {
        const { tipoReunion, fechaInicio, fechaFin } = req.query;

        const baseFilter = {};
        if (tipoReunion) baseFilter.tipoReunion = tipoReunion;
        if (fechaInicio || fechaFin) {
            baseFilter.fecha = {};
            if (fechaInicio) baseFilter.fecha.$gte = new Date(fechaInicio);
            if (fechaFin) baseFilter.fecha.$lte = new Date(fechaFin);
        }

        const filtro = buildMultiTenantFilter(req, baseFilter, { allowNational: true });

        const actas = await Acta.find(filtro)
            .populate('asistentes', 'nombre apellido foto')
            .populate('acuerdos.responsable', 'nombre apellido')
            .populate('creadoPor', 'nombre apellido cargo')
            .sort({ fecha: -1 });

        res.status(200).json({
            success: true,
            count: actas.length,
            actas
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener actas',
            error: error.message
        });
    }
});

// @route   GET /api/actas/:id
// @desc    Obtener un acta por ID
// @access  Private
router.get('/:id', proteger, async (req, res) => {
    try {
        const actaPre = await Acta.findById(req.params.id);
        if (!actaPre) {
            return res.status(404).json({
                success: false,
                message: 'Acta no encontrada'
            });
        }
        if (!canAccessItem(req, actaPre, { allowNational: true })) {
            return res.status(403).json({
                success: false,
                message: 'No tienes permiso para ver esta acta'
            });
        }

        if (req.query.increment === 'true') {
            await db('actas').where('id', req.params.id).increment('lecturas', 1);
        }
        const acta = await Acta.findById(req.params.id)
            .populate('asistentes', 'nombre apellido foto')
            .populate('acuerdos.responsable', 'nombre apellido')
            .populate('creadoPor', 'nombre apellido cargo');

        res.status(200).json({
            success: true,
            acta
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener acta',
            error: error.message
        });
    }
});

// @route   PUT /api/actas/:id
// @desc    Actualizar acta
// @access  Private (Admin/Consejo)
router.put('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const existente = await Acta.findById(req.params.id);
        if (!existente) {
            return res.status(404).json({
                success: false,
                message: 'Acta no encontrada'
            });
        }
        if (!canModifyItem(req, existente)) {
            return res.status(403).json({
                success: false,
                message: 'No tienes permiso para editar esta acta'
            });
        }

        const datosActualizar = { ...req.body };
        if (req.body.esNacional !== undefined || req.body.es_nacional !== undefined) {
            datosActualizar.esNacional = parseEsNacional(req);
            delete datosActualizar.es_nacional;
        }

        const acta = await Acta.findByIdAndUpdate(
            req.params.id,
            datosActualizar,
            { new: true, runValidators: true }
        );

        if (acta.populate) {
            await acta.populate('asistentes', 'nombre apellido foto');
            await acta.populate('acuerdos.responsable', 'nombre apellido');
            await acta.populate('creadoPor', 'nombre apellido cargo');
        }

        // --- Regenerar PDF y subir a Google Drive (EXCLUSIVO PARA JUFRA POMALCA) ---
        try {
            const fratId = acta.fraternidadId || acta.fraternidad_id;
            if (String(fratId) === JUFRA_POMALCA_ID) {
                const pdfBuffer = await generarActaPDF(acta);
                const fechaLimpia = new Date(acta.fecha).toISOString().split('T')[0];
                const safeTitle = acta.titulo.replace(/[^a-zA-Z0-9]/g, '_');
                const pdfFileName = `Acta_Actualizada_${fechaLimpia}_${safeTitle}.pdf`;

                const driveLink = await uploadPdfToDrive(pdfBuffer, pdfFileName, 'actas');

                acta.archivoPDF = driveLink;
                await acta.save();
            }
        } catch (uploadError) {
            console.error('Error al re-generar o subir PDF actualizado de acta:', uploadError);
        }

        res.status(200).json({
            success: true,
            message: 'Acta actualizada exitosamente',
            acta
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al actualizar acta',
            error: error.message
        });
    }
});

// @route   PUT /api/actas/:id/acuerdos/:acuerdoId
// @desc    Marcar acuerdo como completado
// @access  Private
router.put('/:id/acuerdos/:acuerdoId', proteger, async (req, res) => {
    try {
        const acta = await Acta.findById(req.params.id);

        if (!acta) {
            return res.status(404).json({
                success: false,
                message: 'Acta no encontrada'
            });
        }

        const acuerdo = acta.acuerdos.id(req.params.acuerdoId);
        if (!acuerdo) {
            return res.status(404).json({
                success: false,
                message: 'Acuerdo no encontrado'
            });
        }

        acuerdo.completado = req.body.completado;
        await acta.save();

        await acta.populate('asistentes', 'nombre apellido foto');
        await acta.populate('acuerdos.responsable', 'nombre apellido');

        res.status(200).json({
            success: true,
            message: 'Acuerdo actualizado exitosamente',
            acta
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al actualizar acuerdo',
            error: error.message
        });
    }
});

// @route   DELETE /api/actas/:id
// @desc    Eliminar acta
// @access  Private (Admin/Consejo)
router.delete('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const existente = await Acta.findById(req.params.id);
        if (!existente) {
            return res.status(404).json({
                success: false,
                message: 'Acta no encontrada'
            });
        }
        if (!canModifyItem(req, existente)) {
            return res.status(403).json({
                success: false,
                message: 'No tienes permiso para eliminar esta acta'
            });
        }

        await Acta.findByIdAndDelete(req.params.id);

        res.status(200).json({
            success: true,
            message: 'Acta eliminada exitosamente'
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al eliminar acta',
            error: error.message
        });
    }
});

module.exports = router;
