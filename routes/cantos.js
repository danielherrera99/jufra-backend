const express = require('express');
const router = express.Router();
const Canto = require('../models/Canto');
const { proteger, autorizarRoles } = require('../middleware/auth');
const {
    buildMultiTenantFilter,
    resolveTargetFraternidadId,
    parseEsNacional,
    canModifyItem
} = require('../utils/multiTenantFilter');
const multer = require('multer');
const path = require('path');
const { uploadFileToDrive } = require('../utils/drive');

// Configurar almacenamiento en memoria
const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
    // Aceptar documentos y audios
    if (file.mimetype.startsWith('application/') || file.mimetype.startsWith('text/') || file.mimetype.startsWith('audio/')) {
        cb(null, true);
    } else {
        cb(new Error('Formato de archivo no soportado'), false);
    }
};

const upload = multer({
    storage: storage,
    limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
    fileFilter: fileFilter
});

// @route   GET /api/cantos
// @desc    Obtener todos los cantos
// @access  Private
router.get('/', proteger, async (req, res) => {
    try {
        const filtro = buildMultiTenantFilter(req, {}, { allowNational: true });
        const cantos = await Canto.find(filtro)
            .sort({ titulo: 1 });

        res.status(200).json({
            success: true,
            count: cantos.length,
            cantos
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener cantos'
        });
    }
});

// @route   POST /api/cantos
// @desc    Crear nuevo canto
// @access  Private (Admin/Consejo/Formador/Animador)
router.post('/', proteger, autorizarRoles('admin', 'consejo', 'animador', 'coordinador'), upload.single('archivo'), async (req, res) => {
    try {
        const { titulo, letra, categoria, autor, artista, tonalidad } = req.body;

        let archivoUrl = null;
        let archivoNombre = null;

        if (req.file) {
            const driveFile = await uploadFileToDrive(req.file.buffer, req.file.originalname, req.file.mimetype, 'cantos');
            archivoUrl = driveFile.webViewLink; // O usar directLink si se necesita
            archivoNombre = req.file.originalname;
        }

        const canto = await Canto.create({
            titulo,
            letra,
            categoria: categoria || 'franciscano',
            autor: autor !== undefined ? autor : (artista || ''),
            tonalidad: tonalidad ? String(tonalidad).trim() : null,
            creadoPor: req.usuario._id,
            archivoUrl,
            archivoNombre,
            fraternidadId: resolveTargetFraternidadId(req),
            esNacional: parseEsNacional(req)
        });

        res.status(201).json({
            success: true,
            message: 'Canto agregado exitosamente',
            canto
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al crear canto'
        });
    }
});

// @route   GET /api/cantos/:id
// @desc    Obtener un canto por ID
// @access  Private
router.get('/:id', proteger, async (req, res) => {
    try {
        const canto = await Canto.findById(req.params.id);

        if (!canto) {
            return res.status(404).json({ success: false, message: 'Canto no encontrado' });
        }

        res.status(200).json({
            success: true,
            canto
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener canto'
        });
    }
});

// @route   PUT /api/cantos/:id
// @desc    Actualizar canto
// @access  Private (Admin/Consejo/Formador/Animador)
router.put('/:id', proteger, autorizarRoles('admin', 'consejo', 'animador', 'coordinador'), upload.single('archivo'), async (req, res) => {
    try {
        const existente = await Canto.findById(req.params.id);
        if (!existente) {
            return res.status(404).json({ success: false, message: 'Canto no encontrado' });
        }
        if (!canModifyItem(req, existente)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para editar este canto' });
        }

        const datosActualizar = {};
        if (req.body.titulo !== undefined) datosActualizar.titulo = req.body.titulo;
        if (req.body.letra !== undefined) datosActualizar.letra = req.body.letra;
        if (req.body.categoria !== undefined) datosActualizar.categoria = req.body.categoria;
        if (req.body.autor !== undefined || req.body.artista !== undefined) {
            datosActualizar.autor = req.body.autor !== undefined ? req.body.autor : req.body.artista;
        }
        if (req.body.tonalidad !== undefined) {
            datosActualizar.tonalidad = req.body.tonalidad ? String(req.body.tonalidad).trim() : null;
        }
        if (req.body.esNacional !== undefined) {
            datosActualizar.esNacional = parseEsNacional(req);
        }

        if (req.file) {
            const driveFile = await uploadFileToDrive(req.file.buffer, req.file.originalname, req.file.mimetype, 'cantos');
            datosActualizar.archivoUrl = driveFile.webViewLink;
            datosActualizar.archivoNombre = req.file.originalname;
        }

        const canto = await Canto.findByIdAndUpdate(req.params.id, datosActualizar, {
            new: true,
            runValidators: true
        });

        if (!canto) {
            return res.status(404).json({ success: false, message: 'Canto no encontrado' });
        }

        res.status(200).json({
            success: true,
            message: 'Canto actualizado exitosamente',
            canto
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al actualizar canto'
        });
    }
});

// @route   DELETE /api/cantos/:id
// @desc    Eliminar canto
// @access  Private (Admin/Consejo/Formador/Animador)
router.delete('/:id', proteger, autorizarRoles('admin', 'consejo', 'animador', 'coordinador'), async (req, res) => {
    try {
        const existente = await Canto.findById(req.params.id);
        if (!existente) {
            return res.status(404).json({ success: false, message: 'Canto no encontrado' });
        }
        if (!canModifyItem(req, existente)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para eliminar este canto' });
        }

        await Canto.findByIdAndDelete(req.params.id);

        res.status(200).json({
            success: true,
            message: 'Canto eliminado exitosamente'
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al eliminar canto'
        });
    }
});

module.exports = router;
