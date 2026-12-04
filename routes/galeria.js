const express = require('express');
const router = express.Router();
const db = require('../db');
const Galeria = require('../models/Galeria');
const { proteger, autorizarRoles } = require('../middleware/auth');
const {
    buildMultiTenantFilter,
    resolveTargetFraternidadId,
    parseEsNacional,
    canModifyItem
} = require('../utils/multiTenantFilter');
const { sanitizeDateField } = require('../utils/syncHermanoUsuario');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const { CloudinaryStorage } = require('multer-storage-cloudinary');

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

// Configurar almacenamiento de archivos en Cloudinary
const storage = new CloudinaryStorage({
  cloudinary: cloudinary,
  params: {
    folder: 'jufra_galeria',
    resource_type: 'auto', // Permite imágenes y videos
    public_id: (req, file) => `galeria-${Date.now()}`,
  },
});

const fileFilter = (req, file, cb) => {
    if (file.mimetype.startsWith('image/') || file.mimetype.startsWith('video/')) {
        cb(null, true);
    } else {
        cb(new Error('Formato de archivo no soportado. Solo imágenes y videos.'), false);
    }
};

const upload = multer({
    storage: storage,
    limits: { fileSize: 50 * 1024 * 1024 }, // 50MB limit for videos
    fileFilter: fileFilter
});

// @route   GET /api/galeria
// @desc    Obtener toda la galería
// @access  Public
router.get('/', async (req, res) => {
    try {
        const filtro = buildMultiTenantFilter(req, {}, { allowNational: true });
        const galeria = await Galeria.find(filtro)
            .sort({ fecha: -1, created_at: -1 })
            .populate('subidoPor', 'nombre apellido');

        res.status(200).json({
            success: true,
            count: galeria.length,
            galeria
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener galería'
        });
    }
});

// @route   POST /api/galeria
// @desc    Subir foto, video o recuerdo con portada franciscana
// @access  Private (Admin/Consejo)
router.post('/', proteger, autorizarRoles('admin', 'consejo'), upload.single('archivo'), async (req, res) => {
    try {
        const { titulo, descripcion, fecha, categoria } = req.body;
        if (!titulo || !titulo.trim()) {
            return res.status(400).json({
                success: false,
                message: 'El título del recuerdo es obligatorio'
            });
        }

        const hasFile = Boolean(req.file);
        const tipoArchivo = hasFile
            ? (req.file.mimetype.startsWith('video/') ? 'video' : 'imagen')
            : 'portada';
        const archivoUrl = hasFile ? req.file.path : null;
        const parsedFecha = fecha ? (sanitizeDateField(fecha) || new Date()) : new Date();

        const item = await Galeria.create({
            titulo: titulo.trim(),
            descripcion: descripcion || '',
            fecha: parsedFecha,
            categoria: categoria || 'general',
            archivoUrl,
            tipoArchivo,
            vistas: 0,
            subidoPor: req.usuario.id || req.usuario._id,
            fraternidadId: resolveTargetFraternidadId(req),
            esNacional: parseEsNacional(req)
        });

        res.status(201).json({
            success: true,
            message: 'Recuerdo guardado correctamente',
            item
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al guardar recuerdo'
        });
    }
});

// @route   PUT /api/galeria/:id
// @desc    Actualizar un recuerdo de la galería
// @access  Private (Admin/Consejo)
router.put('/:id', proteger, autorizarRoles('admin', 'consejo'), upload.single('archivo'), async (req, res) => {
    try {
        const existente = await Galeria.findById(req.params.id);
        if (!existente) {
            return res.status(404).json({ success: false, message: 'Recuerdo no encontrado' });
        }
        if (!canModifyItem(req, existente)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para editar este recuerdo' });
        }

        const datosActualizar = {
            updatedAt: new Date()
        };
        if (req.body.titulo !== undefined && req.body.titulo.trim()) {
            datosActualizar.titulo = req.body.titulo.trim();
        }
        if (req.body.descripcion !== undefined) datosActualizar.descripcion = req.body.descripcion;
        if (req.body.categoria !== undefined) datosActualizar.categoria = req.body.categoria;
        if (req.body.fecha !== undefined) {
            datosActualizar.fecha = sanitizeDateField(req.body.fecha) || existente.fecha;
        }
        if (req.body.esNacional !== undefined || req.body.es_nacional !== undefined) {
            datosActualizar.esNacional = parseEsNacional(req);
        }

        if (req.body.quitarArchivo === 'true') {
            datosActualizar.archivoUrl = null;
            datosActualizar.tipoArchivo = 'portada';
        }

        if (req.file) {
            datosActualizar.archivoUrl = req.file.path;
            datosActualizar.tipoArchivo = req.file.mimetype.startsWith('video/') ? 'video' : 'imagen';
        }

        const item = await Galeria.findByIdAndUpdate(req.params.id, datosActualizar);
        res.status(200).json({
            success: true,
            message: 'Recuerdo actualizado correctamente',
            item
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al actualizar recuerdo'
        });
    }
});

// @route   POST /api/galeria/:id/vista
// @desc    Incrementar contador de vistas de un recuerdo
// @access  Private
router.post('/:id/vista', proteger, async (req, res) => {
    try {
        const updated = await db('galeria')
            .where('id', req.params.id)
            .increment('vistas', 1)
            .returning(['id', 'vistas']);

        if (!updated || updated.length === 0) {
            return res.status(404).json({ success: false, message: 'Recuerdo no encontrado' });
        }

        res.status(200).json({
            success: true,
            vistas: updated[0].vistas
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al registrar vista' });
    }
});

// @route   DELETE /api/galeria/:id
// @desc    Eliminar item de galería
// @access  Private (Admin/Consejo)
router.delete('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const item = await Galeria.findById(req.params.id);

        if (!item) {
            return res.status(404).json({ success: false, message: 'Item no encontrado' });
        }
        if (!canModifyItem(req, item)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para eliminar este archivo' });
        }

        await item.deleteOne();

        res.status(200).json({
            success: true,
            message: 'Item eliminado correctamente'
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al eliminar item'
        });
    }
});

module.exports = router;
