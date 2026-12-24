const express = require('express');
const router = express.Router();
const db = require('../db');
const Documento = require('../models/Documento');
const { proteger, autorizarRoles } = require('../middleware/auth');
const {
    buildMultiTenantFilter,
    resolveTargetFraternidadId,
    parseEsNacional,
    canModifyItem
} = require('../utils/multiTenantFilter');

// @route   GET /api/documentos
// @desc    Obtener todos los documentos
// @access  Private
router.get('/', proteger, async (req, res) => {
    try {
        const filtro = buildMultiTenantFilter(req, {}, { allowNational: true });
        const documentos = await Documento.find(filtro)
            .populate('creadoPor', 'nombre apellido cargo')
            .sort({ titulo: 1 });

        res.status(200).json({
            success: true,
            count: documentos.length,
            documentos
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener documentos'
        });
    }
});

const multer = require('multer');
const path = require('path');
const { uploadFileToDrive } = require('../utils/drive');

// Configuración de Multer en memoria
const storage = multer.memoryStorage();

const upload = multer({
    storage: storage,
    limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
    fileFilter: function (req, file, cb) {
        const filetypes = /pdf|doc|docx|ppt|pptx|xls|xlsx|txt|jpg|jpeg|png/;
        const mimetype = filetypes.test(file.mimetype);
        const extname = filetypes.test(path.extname(file.originalname).toLowerCase());

        if (mimetype && extname) {
            return cb(null, true);
        }
        cb(new Error('Error: Tipo de archivo no soportado'));
    }
});

// @route   POST /api/documentos
// @desc    Crear nuevo documento
// @access  Private (Admin/Consejo)
router.post('/', proteger, autorizarRoles('admin', 'consejo'), upload.single('archivo'), async (req, res) => {
    try {
        const { titulo, descripcion, tipo, contenido } = req.body;

        // Validar que haya descripción/contenido O archivo
        if (!contenido && !descripcion && !req.file) {
            return res.status(400).json({
                success: false,
                message: 'Debe proporcionar una descripción/contenido o subir un archivo'
            });
        }

        const documentoData = {
            titulo,
            descripcion,
            tipo,
            contenido,
            lecturas: 0,
            creadoPor: req.usuario._id,
            fraternidadId: resolveTargetFraternidadId(req),
            esNacional: parseEsNacional(req)
        };

        if (req.file) {
            const driveFile = await uploadFileToDrive(req.file.buffer, req.file.originalname, req.file.mimetype, 'documentos');
            documentoData.archivoUrl = driveFile.webViewLink;
            documentoData.archivoNombre = req.file.originalname;
        }

        const documento = await Documento.create(documentoData);

        res.status(201).json({
            success: true,
            message: 'Documento creado exitosamente',
            documento
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al crear documento',
            error: error.message
        });
    }
});

// @route   GET /api/documentos/:id
// @desc    Obtener un documento por ID
// @access  Private
router.get('/:id', proteger, async (req, res) => {
    try {
        const { canAccessItem } = require('../utils/multiTenantFilter');
        const docPre = await Documento.findById(req.params.id);
        if (!docPre) {
            return res.status(404).json({ success: false, message: 'Documento no encontrado' });
        }
        if (!canAccessItem(req, docPre, { allowNational: true })) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para ver este documento' });
        }

        if (req.query.increment === 'true') {
            await db('documentos').where('id', req.params.id).increment('lecturas', 1);
        }
        const documento = await Documento.findById(req.params.id).populate('creadoPor', 'nombre apellido cargo');

        res.status(200).json({
            success: true,
            documento
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener documento'
        });
    }
});

// @route   PUT /api/documentos/:id
// @desc    Actualizar documento
// @access  Private (Admin/Consejo/Formador)
router.put('/:id', proteger, autorizarRoles('admin', 'consejo'), upload.single('archivo'), async (req, res) => {
    try {
        const existente = await Documento.findById(req.params.id);
        if (!existente) {
            return res.status(404).json({ success: false, message: 'Documento no encontrado' });
        }
        if (!canModifyItem(req, existente)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para editar este documento' });
        }

        const datosActualizar = {};
        if (req.body.titulo !== undefined) datosActualizar.titulo = req.body.titulo;
        if (req.body.descripcion !== undefined) datosActualizar.descripcion = req.body.descripcion;
        if (req.body.tipo !== undefined) datosActualizar.tipo = req.body.tipo;
        if (req.body.contenido !== undefined) datosActualizar.contenido = req.body.contenido;
        if (req.body.esNacional !== undefined || req.body.es_nacional !== undefined) {
            datosActualizar.esNacional = parseEsNacional(req);
        }

        if (req.body.quitarArchivo === 'true') {
            datosActualizar.archivoUrl = null;
            datosActualizar.archivoNombre = null;
        }

        if (req.file) {
            const driveFile = await uploadFileToDrive(req.file.buffer, req.file.originalname, req.file.mimetype, 'documentos');
            datosActualizar.archivoUrl = driveFile.webViewLink;
            datosActualizar.archivoNombre = req.file.originalname;
        }

        const documento = await Documento.findByIdAndUpdate(req.params.id, datosActualizar, {
            new: true,
            runValidators: true
        });

        if (!documento) {
            return res.status(404).json({ success: false, message: 'Documento no encontrado' });
        }

        res.status(200).json({
            success: true,
            message: 'Documento actualizado exitosamente',
            documento
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al actualizar documento'
        });
    }
});

// @route   DELETE /api/documentos/:id
// @desc    Eliminar documento
// @access  Private (Admin/Consejo/Formador)
router.delete('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const existente = await Documento.findById(req.params.id);
        if (!existente) {
            return res.status(404).json({ success: false, message: 'Documento no encontrado' });
        }
        if (!canModifyItem(req, existente)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para eliminar este documento' });
        }

        await Documento.findByIdAndDelete(req.params.id);

        res.status(200).json({
            success: true,
            message: 'Documento eliminado exitosamente'
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al eliminar documento'
        });
    }
});

module.exports = router;
